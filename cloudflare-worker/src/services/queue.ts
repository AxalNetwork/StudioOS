/**
 * Typed producer for the StudioOS job queue.
 *
 * Behavior is controlled by the USE_CF_QUEUE feature flag in wrangler.toml:
 *   - "true" + JOB_QUEUE binding present → enqueue onto the native CF Queue.
 *   - else                               → enqueue into the legacy D1 queue.
 *
 * Each enqueue gets an `idempotency_key` (UUID) embedded in the message
 * body. The consumer uses it to dedupe redeliveries (CF Queues guarantees
 * at-least-once delivery, so the same message can land twice — e.g. a
 * consumer crash after side effects but before ack).
 *
 * D10434 (#10434): one key names one operation on either transport. A key the
 * caller gives is stored on the D1 row (`Jobs.enqueueKeyed`) and travels in the
 * CF message with a digest of the job type and payload. The same key and
 * payload again runs nothing new; the same key with a different payload is a
 * conflict and is not run. On D1 the caller sees it here, as `outcome`. On CF
 * only the consumer can see it, so `outcome` is `queued` and the consumer logs
 * and acks the conflict. A generated key is never reused, so a D1 row for a
 * caller that gave none stores none.
 *
 * Retry/DLQ semantics on CF transport are governed by wrangler.toml's
 * [[queues.consumers]] block (max_retries=5, dead_letter_queue=...).
 * The legacy `max_retries` option is honored on the D1 path only and
 * documented as such in the EnqueueOptions type.
 *
 * Failure policy: if env.JOB_QUEUE.send() throws we re-throw rather than
 * silently falling back to D1, because dual-writes (CF accepts but client
 * times out, then we also insert into D1) would cause duplicate execution
 * across two transports — most job handlers are NOT idempotent on the
 * D1-table side. Callers can decide to retry the producer call.
 */
import type { Env, JobMessage } from '../types';
import { Jobs, payloadDigest, recordKeyConflict, type JobType, type KeyedEnqueue, type QueueJob } from '../models/jobs';

export interface EnqueueOptions {
  /** Honored on D1 transport only. CF retry count is set in wrangler.toml. */
  max_retries?: number;
  /** Per-message delay in seconds (CF transport only; D1 enqueues run on next cron tick). */
  delay_seconds?: number;
  /** Optional caller-provided dedupe key. If omitted we generate a UUID. */
  idempotency_key?: string;
}

export interface EnqueueResult {
  transport: 'cf_queue' | 'd1';
  /** `conflict`: the key already names a different operation and nothing was queued (D10434). Always `queued` on cf_queue. */
  outcome: KeyedEnqueue['outcome'];
  /** D1 row when transport=='d1' (the key's existing row on `duplicate` and `conflict`); null for cf_queue (CF .send() returns no id). */
  job: QueueJob | null;
  idempotency_key: string;
}

export function cfQueueEnabled(env: Env): boolean {
  return env.USE_CF_QUEUE === 'true' && !!env.JOB_QUEUE;
}

export async function enqueueJob(
  env: Env,
  jobType: JobType,
  payload: any,
  opts?: EnqueueOptions,
): Promise<EnqueueResult> {
  const idempotency_key = opts?.idempotency_key ?? crypto.randomUUID();

  if (cfQueueEnabled(env)) {
    const body: JobMessage = {
      job_type: jobType,
      payload: payload ?? {},
      idempotency_key,
      payload_digest: await payloadDigest(jobType, payload),
    };
    // No fallback to D1 on send failure — see file header for rationale.
    await env.JOB_QUEUE!.send(
      body,
      opts?.delay_seconds ? { delaySeconds: opts.delay_seconds } : undefined,
    );
    return { transport: 'cf_queue', outcome: 'queued', job: null, idempotency_key };
  }

  if (opts?.idempotency_key) {
    const { outcome, job } = await Jobs.enqueueKeyed(env, jobType, payload, idempotency_key, { max_retries: opts.max_retries });
    if (outcome === 'conflict') await recordKeyConflict(env, 'queue-producer', jobType);
    return { transport: 'd1', outcome, job, idempotency_key };
  }
  const job = await Jobs.enqueue(env, jobType, payload, { max_retries: opts?.max_retries });
  return { transport: 'd1', outcome: 'queued', job, idempotency_key };
}
