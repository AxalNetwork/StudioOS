/**
 * D9757 (#9757) — the receipt store for a confirmed distribution execution,
 * and the one batch that records it with the money writes it starts.
 *
 * `POST /api/funds/distributions/execute` writes, in ONE D1 batch (one
 * transaction): the execution row, the placeholder liquidity event when the
 * caller named none, and the `returns_distribution` job that later writes the
 * LPs' `fund_distributions` rows. Every statement lands or none does.
 *
 * The execution row's `idempotency_key` is UNIQUE. A retry of the same
 * confirmed distribution — after a timeout, a dropped connection, or two taps
 * racing — fails the batch on that row, so it rolls back with nothing written,
 * and the route answers with the receipt the first request recorded. A key
 * already used for a different request (another fund, amount, event,
 * subsidiary or person) is refused, never replayed.
 */
import type { Env } from '../types';
import { EVENT_ALREADY_DISTRIBUTED, type CarryRefusal } from './fundDistributionSplit';

export type ExecutionRequest = {
  fundId: number;
  proceedsCents: number;
  /** The liquidity event the caller named, or null for a placeholder. */
  liquidityEventId: number | null;
  subsidiaryId: number | null;
  actorId: number;
  /** Null for a keyless admin run: recorded, with no replay protection. */
  idempotencyKey: string | null;
};

export type ExecutionRow = {
  id: number;
  uid: string;
  fund_id: number;
  idempotency_key: string | null;
  request_fingerprint: string;
  proceeds_cents: number;
  subsidiary_id: number | null;
  liquidity_event_id: number | null;
  job_id: number | null;
  executed_by: number;
  executed_at: string;
};

/** The receipt the screen shows: what was recorded, by whom, when. Never changes once written. */
export type ExecutionReceipt = {
  uid: string;
  act: 'distribution.execute';
  fund_id: number;
  proceeds_cents: number;
  liquidity_event_id: number | null;
  subsidiary_id: number | null;
  job_id: number | null;
  idempotency_key: string | null;
  executed_by: number;
  executed_at: string;
};

/** A client key: 16 to 128 characters of letters, digits, `-` and `_` (a UUID fits). */
export const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_-]{16,128}$/;

/** What the key was first used for. The same key with any other value here is a different request. */
export function executionFingerprint(r: ExecutionRequest): string {
  return JSON.stringify({
    fund_id: r.fundId, proceeds_cents: r.proceedsCents,
    liquidity_event_id: r.liquidityEventId, subsidiary_id: r.subsidiaryId, actor: r.actorId,
  });
}

export function receiptOf(row: ExecutionRow): ExecutionReceipt {
  return {
    uid: String(row.uid),
    act: 'distribution.execute',
    fund_id: Number(row.fund_id),
    proceeds_cents: Number(row.proceeds_cents),
    liquidity_event_id: row.liquidity_event_id == null ? null : Number(row.liquidity_event_id),
    subsidiary_id: row.subsidiary_id == null ? null : Number(row.subsidiary_id),
    job_id: row.job_id == null ? null : Number(row.job_id),
    idempotency_key: row.idempotency_key ?? null,
    executed_by: Number(row.executed_by),
    executed_at: String(row.executed_at),
  };
}

export async function executionByKey(env: Env, key: string): Promise<ExecutionRow | null> {
  return await env.DB.prepare(
    `SELECT id, uid, fund_id, idempotency_key, request_fingerprint, proceeds_cents, subsidiary_id,
            liquidity_event_id, job_id, executed_by, executed_at
       FROM fund_distribution_executions WHERE idempotency_key = ?`,
  ).bind(key).first<ExecutionRow>();
}

async function executionByUid(env: Env, uid: string): Promise<ExecutionRow | null> {
  return await env.DB.prepare(
    `SELECT id, uid, fund_id, idempotency_key, request_fingerprint, proceeds_cents, subsidiary_id,
            liquidity_event_id, job_id, executed_by, executed_at
       FROM fund_distribution_executions WHERE uid = ?`,
  ).bind(uid).first<ExecutionRow>();
}

export type ExecuteOutcome =
  | { kind: 'recorded'; row: ExecutionRow }
  | { kind: 'replay'; row: ExecutionRow }
  | { kind: 'key_reused'; row: ExecutionRow }
  | { kind: 'refused'; refusal: CarryRefusal };

/** An existing row for this key: the original receipt when it is the same request, else a refusal. */
function settle(existing: ExecutionRow, fingerprint: string): ExecuteOutcome {
  return existing.request_fingerprint === fingerprint
    ? { kind: 'replay', row: existing }
    : { kind: 'key_reused', row: existing };
}

/**
 * Record one execution and start its job, or answer a retry with the first
 * request's row. The caller has already passed every gate. D10900: `refusal`
 * says why the fund cannot be split now; it is asked only for a new execution,
 * so a retry still gets its receipt whatever has changed since.
 *
 * D10900: `refusal` cannot see an execution whose job has not run yet, so the
 * insert itself refuses a named event that another execution is still to pay,
 * or that was paid meanwhile, with other proceeds. A job that died or wrote
 * nothing is not in the way: the amount can then be corrected.
 */
export async function recordExecution(env: Env, r: ExecutionRequest, refusal: () => Promise<CarryRefusal | null>): Promise<ExecuteOutcome> {
  const fingerprint = executionFingerprint(r);
  if (r.idempotencyKey) {
    const existing = await executionByKey(env, r.idempotencyKey);
    if (existing) return settle(existing, fingerprint);
  }
  const refused = await refusal();
  if (refused) return { kind: 'refused', refusal: refused };
  const uid = `dx_${crypto.randomUUID()}`;
  const stmts = [
    env.DB.prepare(
      `INSERT INTO fund_distribution_executions
         (uid, fund_id, idempotency_key, request_fingerprint, proceeds_cents, subsidiary_id, liquidity_event_id, executed_by)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8
        WHERE NOT EXISTS (
          SELECT 1 FROM fund_distribution_executions x JOIN queue_jobs j ON j.id = x.job_id
           WHERE x.fund_id = ?2 AND x.liquidity_event_id = ?7 AND x.proceeds_cents <> ?5 AND j.status IN ('pending', 'processing'))
          AND NOT EXISTS (
          SELECT 1 FROM fund_carry_events e WHERE e.fund_id = ?2 AND e.liquidity_event_id = ?7 AND e.proceeds_cents <> ?5)`,
    ).bind(uid, r.fundId, r.idempotencyKey, fingerprint, r.proceedsCents, r.subsidiaryId, r.liquidityEventId, r.actorId),
  ];
  if (r.liquidityEventId == null) {
    // A manual run without a real liquidity event gets a placeholder, so
    // source_liquidity_event_id is never null and the payout stays auditable.
    stmts.push(
      env.DB.prepare(
        `INSERT INTO liquidity_events (subsidiary_id, event_type, status, valuation_cents, shares_offered, executed_price_cents, executed_at)
         VALUES (?, 'distribution', 'executed', ?, 0, ?, datetime('now'))`,
      ).bind(r.subsidiaryId, r.proceedsCents, r.proceedsCents),
      env.DB.prepare(
        `UPDATE fund_distribution_executions SET liquidity_event_id = last_insert_rowid() WHERE uid = ?`,
      ).bind(uid),
    );
  }
  stmts.push(
    env.DB.prepare(
      `INSERT INTO queue_jobs (job_type, payload, status, attempts, max_retries)
       SELECT 'returns_distribution',
              json_object('liquidity_event_id', liquidity_event_id, 'fund_id', fund_id,
                          'proceeds_cents', proceeds_cents, 'subsidiary_id', subsidiary_id),
              'pending', 0, 3
         FROM fund_distribution_executions WHERE uid = ?`,
    ).bind(uid),
    env.DB.prepare(
      `UPDATE fund_distribution_executions SET job_id = last_insert_rowid() WHERE uid = ?`,
    ).bind(uid),
  );
  try {
    // Every later statement reads this row by its uid, so a refused insert starts no job.
    const [inserted] = await env.DB.batch(stmts);
    if (!inserted.meta.changes) {
      // The same key may have been recorded between the first read and here.
      const existing = r.idempotencyKey ? await executionByKey(env, r.idempotencyKey) : null;
      return existing ? settle(existing, fingerprint) : { kind: 'refused', refusal: EVENT_ALREADY_DISTRIBUTED };
    }
  } catch (e) {
    // The batch rolled back. A concurrent request with the same key that
    // committed first is the one case to answer from the store; anything
    // else is a real failure and propagates.
    if (r.idempotencyKey) {
      const existing = await executionByKey(env, r.idempotencyKey);
      if (existing) return settle(existing, fingerprint);
    }
    throw e;
  }
  const row = await executionByUid(env, uid);
  if (!row) throw new Error('distribution execution row missing after commit');
  return { kind: 'recorded', row };
}
