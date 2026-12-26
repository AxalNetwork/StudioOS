/**
 * D10898 (#10898, the follow-up D10393 names) — finished queue-job claims keep 30 days, pruned every night at 03:00
 * in bounded batches.
 *
 * WHAT IT PRUNES. `job_idempotency` rows whose job finished (`result_json` set) and whose `first_seen_at` is more
 * than 30 days old. A finished claim answers a redelivery as done; Cloudflare Queue redeliveries and Stripe's webhook
 * retries (up to three days) fall well inside that.
 *
 * WHAT IT NEVER PRUNES.
 *   - An unfinished claim (`result_json IS NULL`), whatever its age: it may be the only evidence that a job ran.
 *   - A once-only marker (`NON_CLAIM_KEY_PATTERNS`, services/unresolvedOperations.ts). Markers never get a result, so
 *     the first rule already keeps them; they are excluded by name too, so a marker that is given one is still kept.
 *
 *   - A job an operator sent (`OPERATOR_KEY_PREFIX`). A person may type the same key again months later, and their key
 *     is all that stops a second `capital_call`.
 *
 * AFTER THE PRUNE a job sent again under the same key runs again. No other producer relies on the claim for longer than
 * the window: a key is either fresh per request, or the handler checks its own row first (D10898 lists them).
 *
 * It is separate from the log prune (services/logRetention.ts) because these rows are evidence, not logs: the manual
 * `POST /api/monitoring/cleanup` does not touch them. The batch size, the cap, the cutoff's format and the two-term
 * comparison are the log prune's (D9033, D124).
 */
import type { Env } from '../types';
import { LOG_PRUNE_BATCH_ROWS, LOG_PRUNE_MAX_BATCHES, logCutoff, type LogPruneTasks } from './logRetention';
import { NON_CLAIM_KEY_PATTERNS } from './unresolvedOperations';

export const JOB_CLAIM_RETENTION_DAYS = 30;
/** What `POST /api/infra/enqueue` puts before the key an operator typed (routes/infra.ts). */
export const OPERATOR_KEY_PREFIX = 'operator:';
export const JOB_CLAIM_PRUNE_TASK = 'job claim prune';

/** One batch, found through `idx_job_idem_first_seen`. Exported so a test can read its query plan. */
export const JOB_CLAIM_DELETE = `DELETE FROM job_idempotency WHERE rowid IN (
  SELECT rowid FROM job_idempotency
   WHERE first_seen_at < ?1 AND datetime(first_seen_at) < datetime(?1) AND result_json IS NOT NULL
     AND idempotency_key NOT LIKE ?2 AND idempotency_key NOT LIKE ?3 AND idempotency_key NOT LIKE '${OPERATOR_KEY_PREFIX}%'
   LIMIT ?4)`;

export interface JobClaimPrune {
  deleted: number;
  batches: number;
  /** True when the run stopped at maxBatches: finished claims may remain for the next night. */
  capped: boolean;
}

export async function pruneJobClaims(env: Env, opts?: { now?: Date; batchRows?: number; maxBatches?: number }): Promise<JobClaimPrune> {
  const cutoff = logCutoff(opts?.now ?? new Date(), JOB_CLAIM_RETENTION_DAYS);
  const batchRows = opts?.batchRows ?? LOG_PRUNE_BATCH_ROWS;
  const maxBatches = opts?.maxBatches ?? LOG_PRUNE_MAX_BATCHES;
  const out: JobClaimPrune = { deleted: 0, batches: 0, capped: false };
  while (out.batches < maxBatches) {
    const res = await env.DB.prepare(JOB_CLAIM_DELETE)
      .bind(cutoff, ...NON_CLAIM_KEY_PATTERNS, batchRows).run();
    const n = Number(res.meta?.changes ?? 0);
    out.batches += 1;
    out.deleted += n;
    if (n < batchRows) return out;
  }
  out.capped = true;
  return out;
}

/** The 03:00 cron's call: one sub-task, done with its count or failed. It never throws, so the tick goes on. */
export async function runJobClaimPrune(env: Env, now: Date, tasks: LogPruneTasks): Promise<void> {
  try {
    const r = await pruneJobClaims(env, { now });
    tasks.done(JOB_CLAIM_PRUNE_TASK, `deleted=${r.deleted} batches=${r.batches}${r.capped ? ' capped' : ''}`);
  } catch (e) {
    tasks.failed(JOB_CLAIM_PRUNE_TASK, e);
  }
}
