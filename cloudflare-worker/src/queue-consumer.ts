/**
 * Cloudflare Queues consumer for the StudioOS job queue.
 *
 * Reuses `handleJob()` from queueWorker.ts so dispatch behavior is
 * identical to the legacy D1 cron drain.
 *
 * Production-safety guards:
 *   1. Idempotency dedup — CF Queues is at-least-once. Each delivery claims
 *      its `idempotency_key` with one SQL insert into `job_idempotency`
 *      (`claimDelivery`), so one of two concurrent deliveries runs the job.
 *      A claim belongs to its delivery for 16 minutes (CLAIM_LEASE_SECONDS);
 *      one older than that with no result is a delivery that died, and the
 *      next delivery takes it over. The completion record (`result_json`) is
 *      best-effort, so the claim is not a ledger of effects: a job can run
 *      again after the lease, and each handler guards its own state. A key
 *      claimed with a different payload digest is a conflict: acked, not run,
 *      logged (D10434). Claim rows have no retention: nothing deletes them.
 *   2. AI budget enforcement — mirrors `MAX_AI_PER_DRAIN` from the cron
 *      drain. With max_batch_size=25 and AI workers being expensive,
 *      we cap concurrent AI work via a per-minute KV counter; over-budget
 *      messages are deferred (see `defer` below).
 *
 * D9172 (#9172) — a deferral is not a failure. An over-budget job and a
 * delivery whose claim is still in flight are sent again with a delay and the
 * original is acked, as `agents/agentQueue.ts` does for a throttled run, so a
 * deferral never spends one of the message's `max_retries` and a burst of AI
 * jobs waits instead of dead-lettering. Only when that send fails does the
 * delivery fall back to `message.retry({ delaySeconds })`.
 *
 * Retry semantics: each message is handled inside its own try/catch, so a
 * throw on one message (a short D1 or KV error in the claim or the budget
 * gate) releases that message's claim and retries only it; the rest of the
 * batch is unaffected. A failure retries with `retryDelaySeconds(attempts)`
 * (30s, 60s, 120s…), and `retry_delay` on the job queue consumer in
 * wrangler.toml covers anything that still escapes. The platform tracks
 * attempts against `max_retries` and forwards exhausted messages to
 * `studioos-job-queue-dlq`.
 */
import type { Env, JobMessage } from './types';
import { digestsConflict, recordKeyConflict } from './models/jobs';
import { handleJob } from './services/queueWorker';
import { FLOW_STEP_JOB, runFlowStep } from './services/flows';
import { DECK_GEN_JOB, driveQueuedSlice } from './services/decks/queueRuntime';

// Mirrors AI_JOB_TYPES in services/queueWorker.ts, which says why
// `interview_process` is not in it: a deferral below spends one of the
// message's Cloudflare retries.
export const AI_JOB_TYPES = new Set([
  'interview_output',
  'ai_scoring',
  'traction_review',
  'liquidity_valuation',
  'liquidity_matching',
  'lpa_generation',
]);
export const AI_BUDGET_PER_MIN = 5;
/** D9172: how long an over-budget job waits before it is sent again. */
export const AI_BUDGET_DEFER_SECONDS = 60;
/** D9172: a failed delivery's backoff, doubling per attempt from the base, never past the cap. */
export const JOB_RETRY_BASE_SECONDS = 30;
export const JOB_RETRY_MAX_SECONDS = 300;

export function retryDelaySeconds(attempts: number | undefined): number {
  const n = Number.isFinite(attempts) && (attempts as number) >= 1 ? Math.floor(attempts as number) : 1;
  return Math.min(JOB_RETRY_MAX_SECONDS, JOB_RETRY_BASE_SECONDS * 2 ** Math.min(n - 1, 10));
}

/** D9172: injectable for tests; production reads the wall clock and runs `handleJob`. */
export interface QueueConsumerDeps { now?: () => Date; handleJob?: typeof handleJob }

async function meter(env: Env, jobType: string, status: 'completed' | 'failed' | 'deferred' | 'duplicate' | 'conflict', latency: number) {
  try {
    await env.DB.prepare(
      `INSERT INTO system_metrics (metric_name, value, labels) VALUES (?, ?, ?)`
    ).bind('job', 1, JSON.stringify({ job_type: jobType, status, latency_ms: latency, transport: 'cf_queue' })).run();
  } catch {}
}

/**
 * Per-minute AI budget gate. Returns true if the job may proceed; false if
 * over budget (caller should defer via message.retry({delaySeconds})).
 *
 * Race: KV get-then-put is not atomic, so under heavy concurrency we may
 * over-shoot the budget by a small amount. Acceptable trade-off vs. a true
 * distributed counter — overshoot risk is bounded by consumer concurrency.
 */
async function reserveAiBudget(env: Env, jobType: string, now: Date): Promise<boolean> {
  if (!AI_JOB_TYPES.has(jobType)) return true;
  const minute = now.toISOString().slice(0, 16); // YYYY-MM-DDTHH:MM
  const key = `ai:budget:${minute}`;
  const cur = parseInt((await env.RATE_LIMITS.get(key)) || '0', 10);
  if (cur >= AI_BUDGET_PER_MIN) return false;
  await env.RATE_LIMITS.put(key, String(cur + 1), { expirationTtl: 120 });
  return true;
}

/**
 * D8533 (#8533): how long a delivery's claim belongs to the delivery that took
 * it. A consumer invocation runs for at most 15 minutes (Cloudflare's limit),
 * and dispatch lags by up to a minute, so a claim older than this with no
 * result is one whose delivery died: the isolate was stopped after the claim
 * landed and before the job finished (or before its failure released the
 * claim). Until D8533 the redelivery found that claim and ack-skipped the
 * message as a duplicate, so the job never ran: a paid incorporation stayed at
 * `paid` and an email stayed `queued`, with nothing recorded anywhere.
 */
export const CLAIM_LEASE_SECONDS = 16 * 60;

/**
 * Atomic idempotency claim. `owned`: this delivery runs the job. `done`: an
 * earlier delivery completed it (ack-skip). `in_flight`: an earlier delivery
 * holds a claim younger than the lease, so it may still be running; the
 * message comes back after the lease, when the claim is either done or taken
 * over (D8533). `conflict`: the key is claimed for a different payload, whatever
 * state that claim is in (D10434). A claim or a message without a digest is
 * never a conflict.
 *
 * Implementation note: previous code used `RATE_LIMITS.get` then `.put`,
 * which is NOT atomic — two concurrent CF Queue redeliveries of the same
 * message both pass the `get` check before either writes, so both run the
 * job and we double-charge LPs. SQL `INSERT OR IGNORE` is atomic by
 * construction: SQLite's PRIMARY KEY constraint serialises the writes and
 * exactly one INSERT reports `meta.changes === 1`. The takeover of a stale
 * claim is one conditional UPDATE, so two redeliveries cannot both take it.
 *
 * `result_json` is set by the consumer on successful completion (see
 * queueConsumer below); it is what tells a finished job from a dead one.
 * It is best-effort, so a job whose result write failed can run again after
 * the lease: each handler's own state guards against a second effect (a
 * formation case not at `paid` does not move, a `sent` email is not resent).
 */
async function claimDelivery(env: Env, idempotencyKey: string, digest: string | null): Promise<'owned' | 'done' | 'in_flight' | 'conflict'> {
  if (!idempotencyKey) return 'owned'; // see queueConsumer — missing key short-circuits to ack.
  const r = await env.DB.prepare(
    `INSERT OR IGNORE INTO job_idempotency (idempotency_key, payload_digest) VALUES (?, ?)`,
  ).bind(idempotencyKey, digest).run();
  // D1 exposes meta.changes for INSERT OR IGNORE — 1 means we owned the row.
  if ((r.meta?.changes ?? 0) > 0) return 'owned';
  const stale = await env.DB.prepare(
    `UPDATE job_idempotency SET first_seen_at = datetime('now'), payload_digest = COALESCE(payload_digest, ?1)
      WHERE idempotency_key = ?2 AND result_json IS NULL AND datetime(first_seen_at) <= datetime('now', ?3)
        AND (payload_digest IS NULL OR ?1 IS NULL OR payload_digest = ?1)`,
  ).bind(digest, idempotencyKey, `-${CLAIM_LEASE_SECONDS} seconds`).run();
  if ((stale.meta?.changes ?? 0) > 0) return 'owned';
  const row = await env.DB.prepare(`SELECT result_json, payload_digest FROM job_idempotency WHERE idempotency_key = ?`)
    .bind(idempotencyKey).first<{ result_json: string | null; payload_digest: string | null }>();
  if (row && digestsConflict(row.payload_digest, digest)) return 'conflict';
  return row && row.result_json === null ? 'in_flight' : 'done';
}

async function recordResult(env: Env, idempotencyKey: string, result: unknown): Promise<void> {
  if (!idempotencyKey) return;
  try {
    await env.DB.prepare(
      `UPDATE job_idempotency SET result_json = ? WHERE idempotency_key = ?`,
    ).bind(JSON.stringify(result ?? null), idempotencyKey).run();
  } catch {/* best-effort cache */}
}

/**
 * D9034 (#9034): the job DLQ consumer's own retries. `studioos-job-queue-dlq`
 * has `max_retries = 3`, `retry_delay = JOB_DLQ_RETRY_SECONDS` and no dead
 * letter queue of its own (wrangler.toml, every environment), so a message
 * whose mirror keeps failing is deleted by the platform. The delayed retry
 * rides out a short D1 outage; the final attempt (counted as the agent DLQ's
 * `DLQ_FINAL_ATTEMPT` is, so a fourth delivery the platform may make is also
 * final) writes an `error_logs` row naming the job type and message id before
 * it acks, so a lost dead letter is never only a `console.error`.
 */
export const JOB_DLQ_FINAL_ATTEMPT = 3;
export const JOB_DLQ_RETRY_SECONDS = 60;

/** The last-attempt record: job type and message id, never the payload. Best-effort. */
async function recordLostDeadLetter(env: Env, message: Message<JobMessage>, jobType: string): Promise<void> {
  try {
    await env.DB.prepare(
      `INSERT INTO error_logs (level, source, message, details) VALUES ('ERROR', 'dlq-consumer', ?, ?)`,
    ).bind(
      'job dead letter not mirrored after the final attempt',
      JSON.stringify({ job_type: jobType, message_id: message.id ?? null, attempts: message.attempts ?? null }),
    ).run();
  } catch {
    console.error('[dlq-consumer] lost dead letter could not be recorded', jobType, message.id);
  }
}

export async function dlqConsumer(
  batch: MessageBatch<JobMessage>,
  env: Env,
  _ctx: ExecutionContext,
): Promise<void> {
  for (const message of batch.messages) {
    const body = message.body || ({} as JobMessage);
    try {
      // D9034: one row per message. A retried delivery (a later step threw)
      // finds the row already there and adds nothing (idx_cf_dlq_message).
      await env.DB.prepare(
        `INSERT OR IGNORE INTO cf_dlq_mirror (message_id, job_type, payload, attempts, error, received_at, idempotency_key)
         VALUES (?, ?, ?, ?, ?, datetime('now'), ?)`
      ).bind(
        message.id || crypto.randomUUID(),
        body.job_type || 'unknown',
        JSON.stringify(body.payload ?? {}),
        message.attempts ?? 0,
        `CF DLQ message; timestamp=${message.timestamp}`,
        typeof body.idempotency_key === 'string' && body.idempotency_key ? body.idempotency_key : null,
      ).run();
      // D8533 — an email whose job ran out of retries reads `dlq` until it is replayed.
      if (body.job_type === 'email_send') {
        const { markEmailDeadLettered } = await import('./services/email/send');
        await markEmailDeadLettered(env, body.payload ?? {});
      }
      // D1490 — a listing whose job ran out of retries reads `failed`, keeping its last reason.
      if (body.job_type === 'event_syndication') {
        const { markSyndicationDead } = await import('./services/eventSyndication/jobs');
        await markSyndicationDead(env, body.payload ?? {}).catch(() => console.warn('[dlq-consumer] syndication_mark_failed'));
      }
      message.ack();
    } catch (e: any) {
      console.error('[dlq-consumer] mirror failed:', e?.message || e);
      if (Number(message.attempts ?? 1) >= JOB_DLQ_FINAL_ATTEMPT) {
        await recordLostDeadLetter(env, message, body.job_type || 'unknown');
        message.ack();
      } else {
        message.retry({ delaySeconds: JOB_DLQ_RETRY_SECONDS });
      }
    }
  }
}

/** Best-effort: drop this delivery's claim so the next delivery of the message runs the job. */
async function releaseClaim(env: Env, idempotencyKey: string): Promise<void> {
  try {
    await env.DB.prepare(`DELETE FROM job_idempotency WHERE idempotency_key = ?`).bind(idempotencyKey).run();
  } catch {/* best-effort */}
}

/**
 * D9172: defer a message without spending a delivery. The same body is sent
 * again with the delay and the original is acked; if the send fails (the
 * binding is missing or the queue refused it), the delivery is retried with
 * the same delay instead, which does spend one.
 */
async function defer(env: Env, message: Message<JobMessage>, body: JobMessage, delaySeconds: number): Promise<void> {
  try {
    if (!env.JOB_QUEUE) throw new Error('job_queue_unbound');
    await env.JOB_QUEUE.send(body, { delaySeconds });
    message.ack();
  } catch (e: any) {
    console.warn('[queue-consumer] deferral resend failed, retrying instead', body.job_type, e?.message || e);
    message.retry({ delaySeconds });
  }
}

export async function queueConsumer(
  batch: MessageBatch<JobMessage>,
  env: Env,
  _ctx: ExecutionContext,
  deps: QueueConsumerDeps = {},
): Promise<void> {
  const now = deps.now ?? (() => new Date());
  const run = deps.handleJob ?? handleJob;
  for (const message of batch.messages) {
    const body = message.body || ({} as JobMessage);
    const t0 = Date.now();
    // D9172: whatever throws for this message stays with this message. `owned`
    // is set the moment this delivery owns the claim, so the catch knows
    // whether the claim is this delivery's to release.
    const owned = { claim: false };
    try {
      await handleMessage(env, message, body, t0, now, run, owned);
    } catch (e: any) {
      console.error('[queue-consumer] message failed', { job: body.job_type, attempt: message.attempts }, e?.message || e);
      if (owned.claim) await releaseClaim(env, body.idempotency_key);
      await meter(env, body.job_type, 'failed', Date.now() - t0);
      message.retry({ delaySeconds: retryDelaySeconds(message.attempts) });
    }
  }
}

/** One message: acked, deferred or retried by the time it returns. A throw reaches `queueConsumer`'s catch. */
async function handleMessage(
  env: Env,
  message: Message<JobMessage>,
  body: JobMessage,
  t0: number,
  now: () => Date,
  run: typeof handleJob,
  owned: { claim: boolean },
): Promise<void> {
  // D853: a connector flow step dedupes on its own row's lease, not on
  // `job_idempotency`, and schedules its own retries; the runner says
  // whether to ack or redeliver (a step still leased, a settlement pending).
  // A throw from the runner reaches the per-message catch (backoff retry).
  if (body.job_type === FLOW_STEP_JOB) {
    const d = await runFlowStep(env, body.payload);
    if (d.kind === 'retry') message.retry({ delaySeconds: d.delaySeconds });
    else message.ack();
    await meter(env, body.job_type, d.kind === 'retry' ? 'deferred' : 'completed', Date.now() - t0);
    return;
  }

  // D1536 (#3785): a deck run's slice. The run's own rows dedupe it (a step
  // that is done never runs again, and `rebuild` repeats nothing), so it skips
  // `job_idempotency`. A slice that throws is redelivered (per-message catch);
  // the next slice is a new message, so a long run never spends this one's retries.
  if (body.job_type === DECK_GEN_JOB) {
    await driveQueuedSlice(env, body.payload ?? {});
    message.ack();
    await meter(env, body.job_type, 'completed', Date.now() - t0);
    return;
  }

  // Defensive: a producer that bypassed `enqueueJob()` could ship a
  // message without an idempotency_key. Such a message can't be deduped
  // safely — ack it and surface the bug in error_logs rather than
  // running it (and possibly re-running it forever on redelivery).
  if (!body.idempotency_key) {
    console.error(`[queue-consumer] missing idempotency_key job_type=${body.job_type} — ack-dropping`);
    try {
      await env.DB.prepare(
        `INSERT INTO error_logs (level, source, message, details) VALUES ('ERROR','queue-consumer',?,?)`,
      ).bind(
        'queue message missing idempotency_key',
        JSON.stringify({ job_type: body.job_type, attempts: message.attempts }),
      ).run();
    } catch {}
    message.ack();
    await meter(env, body.job_type, 'duplicate', Date.now() - t0);
    return;
  }

  // Atomic dedup BEFORE side effects (SQL PRIMARY KEY race-free, unlike
  // the previous KV get-then-put). A throw here leaves no claim of this
  // delivery's to release: claimDelivery returns as soon as it owns one.
  const claim = await claimDelivery(env, body.idempotency_key, body.payload_digest || null);
  if (claim === 'conflict') {
    // D10434: redelivering it would answer the same for ever, so it is acked and recorded.
    await recordKeyConflict(env, 'queue-consumer', body.job_type);
    message.ack();
    await meter(env, body.job_type, 'conflict', Date.now() - t0);
    return;
  }
  if (claim === 'in_flight') {
    // D8533: an earlier delivery holds the claim and has not finished. Come
    // back once its lease has passed: the job is then done (ack-skip) or the
    // claim is stale and this delivery takes it over. D9172: sent again, not
    // retried, so the wait spends no delivery.
    console.info(`[queue-consumer] claim in flight, deferring job_type=${body.job_type} key=${body.idempotency_key}`);
    await defer(env, message, body, CLAIM_LEASE_SECONDS);
    await meter(env, body.job_type, 'deferred', Date.now() - t0);
    return;
  }
  if (claim === 'done') {
    // Epic 11 — `console.info` (vs `console.log`) keeps the CI grep that
    // bans `console.log` from worker source happy. Wrangler tail surfaces
    // both at the same level.
    console.info(`[queue-consumer] dedup skip job_type=${body.job_type} key=${body.idempotency_key}`);
    message.ack();
    await meter(env, body.job_type, 'duplicate', Date.now() - t0);
    return;
  }
  owned.claim = true;

  // AI budget gate. A KV error here reaches the per-message catch, which
  // releases the claim taken above and retries this message only.
  if (!(await reserveAiBudget(env, body.job_type, now()))) {
    console.info(`[queue-consumer] ai budget exhausted, deferring job_type=${body.job_type}`);
    // CRITICAL: release the idempotency claim BEFORE the deferral. The claim
    // was taken above for race-free dedup of *executions*, but a defer is not
    // an execution — leaving the row in place would make the next delivery
    // wait out the lease as `in_flight`. Mirror the failure-path release.
    await releaseClaim(env, body.idempotency_key);
    owned.claim = false;
    await defer(env, message, body, AI_BUDGET_DEFER_SECONDS);
    await meter(env, body.job_type, 'deferred', Date.now() - t0);
    return;
  }

  // A handler that throws reaches the per-message catch: the claim is
  // released so the retry re-runs the handler instead of being dedup-skipped,
  // and the retry backs off by attempt.
  await run(env, {
    id: 0,
    job_type: body.job_type as any,
    payload: JSON.stringify(body.payload ?? {}),
    status: 'processing',
    attempts: message.attempts ?? 1,
    max_retries: 5, // CF controls real retry count; this is a display value.
    error: null,
    created_at: new Date(message.timestamp).toISOString(),
    updated_at: new Date().toISOString(),
    started_at: new Date().toISOString(),
    completed_at: null,
    dead_at: null,
    idempotency_key: body.idempotency_key, // D11108 part 4: the handler's name for this job, on every delivery
  });
  message.ack();
  owned.claim = false; // done: a later throw (the metric) must not release a finished job's claim
  await recordResult(env, body.idempotency_key, { status: 'completed', at: new Date().toISOString() });
  await meter(env, body.job_type, 'completed', Date.now() - t0);
}
