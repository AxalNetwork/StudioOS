/**
 * D10617 (#10617): one capacity reservation for one AI operation, taken before the member's token hold and before any
 * provider call. `aiRouter.run()` is its caller, so a queue job, an agent step and a member's press pass the same check.
 *
 * TWO LEDGERS, TWO QUESTIONS. `ai_budget_reservations` (D629, D844) answers "can this member pay"; it is unchanged and is
 * asked on every run, whether this guard is on or off. `ai_admissions` answers "is there room for this work now", over
 * three nested limits for one time window: the platform, the kind of work, and the tenant.
 *
 * AUTHORITY. The row's own insert carries the limits, so two deliveries that race are decided by D1, one at a time.
 * Nothing here reads KV. If D1 or the limits cannot be read, the run is refused.
 *
 * ONE OPERATION, ONE ROW. The operation id is the caller's idempotency key under its member, and a digest of the input is
 * kept with it. The same id and digest is a redelivery and reuses the row; the same id with another digest is refused.
 *
 *   deferred   no room; nothing is held. Asking again may admit it.
 *   held       room is taken; no provider was called. It can be cancelled, and it lapses to `released`.
 *   attempted  a provider may have been called. It can be settled, or released only when every attempt is known to have failed.
 *   reconcile  the outcome is not known. It keeps its room until `reconcileAdmission` says what happened.
 *   settled    finished, at its recorded units. Nothing gives those units back.
 *   released   finished, with nothing used.
 *
 * No prompt, answer, name or address is stored. OFF unless `AI_ADMISSION` is `on`; off, nothing here is read or written.
 */
import type { Env } from '../types';

export type AdmissionStatus = 'deferred' | 'held' | 'attempted' | 'reconcile' | 'settled' | 'released';
/** Waiting can help with the first group and never with the second. */
export type DeferReason = 'platform_cap' | 'workload_cap' | 'tenant_cap';
export type RefuseReason = 'rates_missing' | 'authority_unavailable' | 'no_allowance' | 'too_large' | 'intent_changed';
export interface AdmissionLimits { window_s: number; platform_microusd: number; tenant_microusd: number; workloads: Record<string, number> }
export interface AdmissionInput {
  operationId: string; digest: string; tenant: string; workload: string;
  /** The run's upper bound in whole micro-USD, or null when it cannot be priced. */
  units: number | null; rateRevision: string;
  /** False when the caller cannot ask again under this id: a deferral is then recorded but keeps no place. */
  waits?: boolean;
}
export type Admission =
  | { ok: true; operationId: string; replayed: boolean; status: AdmissionStatus }
  | { ok: false; kind: 'defer'; reason: DeferReason; retryAfterSec: number }
  | { ok: false; kind: 'refuse'; reason: RefuseReason };

/** How long a hold, or an attempt nobody finished, keeps its state before a later call reads it as lapsed. */
export const ADMISSION_TTL_S = 300;
/** A deferred operation not asked for again within this long stops keeping its place. */
export const WAITING_TTL_S = 900;
/** Finished rows are kept this long for the report, then removed a few at a time. */
export const ADMISSION_KEEP_S = 35 * 86_400;
const ID = /^[A-Za-z0-9._:-]{1,240}$/;
const NAME = /^[a-z0-9_:.-]{1,80}$/;
const whole = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;

type Vars = Pick<Env, 'DB'> & { AI_ADMISSION?: string; AI_ADMISSION_LIMITS?: string };
export const admissionOn = (env: unknown): boolean => String((env as Vars).AI_ADMISSION ?? '').trim() === 'on';

/** The limits, from `AI_ADMISSION_LIMITS` (JSON). Anything missing or malformed is null: no limits is not "no limit". */
export function admissionLimits(env: unknown): AdmissionLimits | null {
  let v: any;
  try { v = JSON.parse(String((env as Vars).AI_ADMISSION_LIMITS ?? '')); } catch { return null; }
  if (!v || typeof v !== 'object' || !whole(v.window_s) || v.window_s < 60 || v.window_s > 86_400) return null;
  if (!whole(v.platform_microusd) || !whole(v.tenant_microusd)) return null;
  const workloads = v.workloads ?? {};
  if (typeof workloads !== 'object' || Array.isArray(workloads) || !Object.entries(workloads).every(([k, n]) => NAME.test(k) && whole(n))) return null;
  return { window_s: v.window_s, platform_microusd: v.platform_microusd, tenant_microusd: v.tenant_microusd, workloads: { ...workloads } };
}

/** A digest of what the operation asks for, bound to its id so equal requests under two ids do not match. */
export async function inputDigest(operationId: string, parts: readonly unknown[]): Promise<string> {
  const enc = new TextEncoder();
  const hex = async (b: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', b as BufferSource))].map((x) => x.toString(16).padStart(2, '0')).join('');
  const one = async (p: unknown) => (p instanceof Uint8Array ? hex(p) : p instanceof ArrayBuffer ? hex(new Uint8Array(p)) : hex(enc.encode(JSON.stringify(p) ?? 'null')));
  return hex(enc.encode([operationId, ...(await Promise.all(parts.map(one)))].join('\n')));
}

const seconds = (now: Date) => Math.floor(now.getTime() / 1000);
// Shared by the queries below: ?1 window start, ?2 tenant, ?3 workload, ?4 first asked (ms), ?5 oldest place still kept (s).
/** What a row takes of a window: its units while it is open, whatever window it began in; its settled units in its own. */
const USED = `SELECT COALESCE(SUM(CASE WHEN status = 'settled' THEN settled_microusd ELSE units_microusd END), 0) FROM ai_admissions
  WHERE (status IN ('held', 'attempted', 'reconcile') OR (status = 'settled' AND window_start = ?1))`;
/**
 * Room kept for other tenants that asked first: each one's oldest operation waiting on the same limit. Without it a busy
 * tenant could take every freed unit; with it, a waiting tenant is passed by at most the work already admitted.
 */
const waiting = (on: string) => `SELECT COALESCE(SUM(units_microusd), 0) FROM (SELECT units_microusd, MIN(first_seen_at) FROM ai_admissions
  WHERE status = 'deferred' AND ${on} AND tenant <> ?2 AND first_seen_at < ?4 AND last_seen_at >= ?5 GROUP BY tenant)`;
const WORK = `((${USED} AND workload = ?3) + (${waiting("defer_reason = 'workload_cap' AND workload = ?3")}))`;
const MINE = `(${USED} AND tenant = ?2)`;

/** Lapses what nobody finished: a hold goes back, an attempt waits for reconciliation. Then removes a few old rows. */
async function sweep(env: Vars, now: number) {
  const r = await env.DB.batch([
    env.DB.prepare("UPDATE ai_admissions SET status = 'released', settled_microusd = 0, updated_at = ?1 WHERE status = 'held' AND expires_at <= ?1").bind(now),
    env.DB.prepare("UPDATE ai_admissions SET status = 'reconcile', updated_at = ?1 WHERE status = 'attempted' AND expires_at <= ?1").bind(now),
    env.DB.prepare("DELETE FROM ai_admissions WHERE operation_id IN (SELECT operation_id FROM ai_admissions WHERE status IN ('settled', 'released', 'deferred') AND updated_at < ?1 LIMIT 100)")
      .bind(now - ADMISSION_KEEP_S),
  ]);
  if (r.some((x) => x.success !== true)) throw new Error('admission unreadable');
}
type Row = { input_digest: string; status: AdmissionStatus; first_seen_at: number };
const rowOf = (env: Vars, id: string) => env.DB.prepare('SELECT input_digest, status, first_seen_at FROM ai_admissions WHERE operation_id = ?').bind(id).first<Row>();

export async function admitAi(env: unknown, input: AdmissionInput, now = new Date()): Promise<Admission> {
  const refuse = (reason: RefuseReason): Admission => ({ ok: false, kind: 'refuse', reason });
  const limits = admissionLimits(env);
  if (!limits || !ID.test(input.operationId) || !NAME.test(input.tenant) || !NAME.test(input.workload)) return refuse('authority_unavailable');
  if (!whole(input.units) || !input.rateRevision) return refuse('rates_missing');
  const e = env as Vars;
  const units = input.units;
  const at = seconds(now);
  const windowStart = at - (at % limits.window_s);
  const workloadCap = limits.workloads[input.workload] ?? limits.platform_microusd;
  try {
    await sweep(e, at);
    const before = await rowOf(e, input.operationId);
    if (before && before.input_digest !== input.digest) return refuse('intent_changed');
    if (before && before.status !== 'deferred') return { ok: true, operationId: input.operationId, replayed: true, status: before.status };
    const smallest = Math.min(limits.platform_microusd, workloadCap, limits.tenant_microusd);
    if (smallest === 0) return refuse('no_allowance');
    if (units > smallest) return refuse('too_large');
    const first = before?.first_seen_at ?? now.getTime();
    const shared = [windowStart, input.tenant, input.workload, first, at - WAITING_TTL_S];
    // The limits are the insert's own conditions, so two calls that race cannot both take the last room.
    const taken = await e.DB.prepare(`INSERT INTO ai_admissions (operation_id, input_digest, tenant, workload, window_start, units_microusd, status,
        rate_revision, first_seen_at, last_seen_at, admitted_at, expires_at, updated_at)
      SELECT ?6, ?7, ?2, ?3, ?1, ?8, 'held', ?9, ?4, ?10, ?10, ?11, ?10
      WHERE (${USED}) + (${waiting("defer_reason = 'platform_cap'")}) + ?8 <= ?12
        AND ${WORK} + ?8 <= ?13
        AND ${MINE} + ?8 <= ?14
      ON CONFLICT (operation_id) DO UPDATE SET status = 'held', window_start = excluded.window_start, units_microusd = excluded.units_microusd,
        rate_revision = excluded.rate_revision, defer_reason = NULL, last_seen_at = excluded.last_seen_at, admitted_at = excluded.admitted_at,
        expires_at = excluded.expires_at, updated_at = excluded.updated_at
        WHERE ai_admissions.status = 'deferred' AND ai_admissions.input_digest = excluded.input_digest`)
      .bind(...shared, input.operationId, input.digest, units, input.rateRevision, at, at + ADMISSION_TTL_S, limits.platform_microusd, workloadCap, limits.tenant_microusd).run();
    if (taken.success !== true) return refuse('authority_unavailable');
    if (taken.meta.changes) return { ok: true, operationId: input.operationId, replayed: false, status: 'held' };
    // Not taken: another delivery of this operation got there first, or there is no room. Which limit is read only for the reason.
    const raced = await rowOf(e, input.operationId);
    if (raced && raced.input_digest !== input.digest) return refuse('intent_changed');
    if (raced && raced.status !== 'deferred') return { ok: true, operationId: input.operationId, replayed: true, status: raced.status };
    const used = await e.DB.prepare(`SELECT ${WORK} AS workload, ${MINE} AS tenant`)
      .bind(...shared).first<{ workload: number; tenant: number }>();
    if (!used) return refuse('authority_unavailable');
    const reason: DeferReason = used.tenant + units > limits.tenant_microusd ? 'tenant_cap' : limits.workloads[input.workload] != null && used.workload + units > workloadCap ? 'workload_cap' : 'platform_cap';
    await e.DB.prepare(`INSERT INTO ai_admissions (operation_id, input_digest, tenant, workload, window_start, units_microusd, status, rate_revision,
        defer_reason, defers, first_seen_at, last_seen_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'deferred', ?, ?, 1, ?, ?, ?)
      ON CONFLICT (operation_id) DO UPDATE SET defer_reason = excluded.defer_reason, last_seen_at = excluded.last_seen_at, updated_at = excluded.updated_at,
        units_microusd = excluded.units_microusd, rate_revision = excluded.rate_revision, defers = ai_admissions.defers + 1
        WHERE ai_admissions.status = 'deferred' AND ai_admissions.input_digest = excluded.input_digest`)
      .bind(input.operationId, input.digest, input.tenant, input.workload, windowStart, units, input.rateRevision, reason, first, input.waits === false ? 0 : at, at).run();
    return { ok: false, kind: 'defer', reason, retryAfterSec: Math.max(1, windowStart + limits.window_s - at) };
  } catch (err) {
    console.warn('[ai-admission] not readable:', (err as Error)?.name ?? 'Error');
    return refuse('authority_unavailable');
  }
}

/** One state change, made only from the states named; false when the row is in another one. */
async function move(env: unknown, operationId: string, from: readonly AdmissionStatus[], set: string, values: unknown[]): Promise<boolean> {
  const r = await (env as Vars).DB.prepare(`UPDATE ai_admissions SET ${set} WHERE operation_id = ? AND status IN (SELECT value FROM json_each(?))`)
    .bind(...values, operationId, JSON.stringify(from)).run();
  if (r.success !== true) throw new Error('admission unreadable');
  return r.meta.changes === 1;
}

/**
 * Called right before the first provider call. False means the hold lapsed or was cancelled: nothing may be called. The
 * expiry is a condition of the write itself, so a hold past its time cannot begin even when no sweep has run since.
 */
export async function markAttempted(env: unknown, id: string, reservationUid: string | null, now = new Date()): Promise<boolean> {
  const at = seconds(now);
  const r = await (env as Vars).DB.prepare("UPDATE ai_admissions SET status = 'attempted', reservation_uid = ?, expires_at = ?, updated_at = ? WHERE operation_id = ? AND status = 'held' AND expires_at > ?")
    .bind(reservationUid, at + ADMISSION_TTL_S, at, id, at).run();
  if (r.success !== true) throw new Error('admission unreadable');
  return r.meta.changes === 1;
}

/** The work finished at `units`. An overage is recorded as it was, never cut to the hold. */
export async function settleAdmission(env: unknown, id: string, units: number, now = new Date()): Promise<boolean> {
  if (!whole(units)) throw new Error('admission units unreadable');
  return move(env, id, ['attempted', 'reconcile'], "status = 'settled', settled_microusd = ?, updated_at = ?", [units, seconds(now)]);
}

/** Every attempt is known to have failed without use. */
export const releaseAdmission = (env: unknown, id: string, now = new Date()) =>
  move(env, id, ['held', 'attempted'], "status = 'released', settled_microusd = 0, updated_at = ?", [seconds(now)]);

/** The caller gave up. Only work no provider was asked for can be cancelled. */
export const cancelAdmission = (env: unknown, id: string, now = new Date()) =>
  move(env, id, ['deferred', 'held'], "status = 'released', defer_reason = NULL, settled_microusd = 0, updated_at = ?", [seconds(now)]);

/** The member's own budget refused the run: the room goes back, and the same operation may ask again. */
export const returnAdmission = (env: unknown, id: string, now = new Date()) =>
  move(env, id, ['held'], "status = 'deferred', defer_reason = 'member_budget', admitted_at = NULL, expires_at = NULL, updated_at = ?", [seconds(now)]);

/** The outcome is not known: the room stays taken until someone says what happened. */
export const markUnknown = (env: unknown, id: string, now = new Date()) => move(env, id, ['attempted'], "status = 'reconcile', updated_at = ?", [seconds(now)]);

/** Closes an unknown outcome at the units found, 0 when the provider did nothing. */
export async function reconcileAdmission(env: unknown, id: string, units: number, now = new Date()): Promise<boolean> {
  if (!whole(units)) throw new Error('admission units unreadable');
  return move(env, id, ['reconcile'], "status = ?, settled_microusd = ?, updated_at = ?", [units > 0 ? 'settled' : 'released', units, seconds(now)]);
}

/** Totals only: no operation id, tenant or digest. `oldest_wait_s` is the longest any tenant is waiting on the platform now. */
export async function admissionReport(env: unknown, now = new Date()) {
  const db = (env as Vars).DB;
  const at = seconds(now);
  const [rows, wait] = await db.batch<any>([
    db.prepare(`SELECT workload, status, defer_reason, rate_revision, COUNT(*) AS operations, SUM(units_microusd) AS authorized_microusd,
      SUM(CASE WHEN status IN ('held', 'attempted', 'reconcile') THEN units_microusd ELSE 0 END) AS held_microusd,
      SUM(CASE WHEN status = 'settled' THEN settled_microusd ELSE 0 END) AS settled_microusd,
      SUM(CASE WHEN status = 'released' THEN units_microusd WHEN status = 'settled' THEN MAX(0, units_microusd - settled_microusd) ELSE 0 END) AS released_microusd,
      SUM(CASE WHEN status = 'settled' THEN MAX(0, settled_microusd - units_microusd) ELSE 0 END) AS over_microusd, SUM(defers) AS defers
      FROM ai_admissions GROUP BY workload, status, defer_reason, rate_revision ORDER BY workload, status, defer_reason, rate_revision`),
    db.prepare("SELECT MIN(first_seen_at) AS first FROM ai_admissions WHERE status = 'deferred' AND defer_reason <> 'member_budget' AND last_seen_at >= ?").bind(at - WAITING_TTL_S),
  ]);
  const first = wait.results[0]?.first;
  return { groups: rows.results, oldest_wait_s: first == null ? null : Math.max(0, at - Math.floor(Number(first) / 1000)) };
}
