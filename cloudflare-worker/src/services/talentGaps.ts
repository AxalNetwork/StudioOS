/**
 * D10637-p1 (#10637, HG01) — the responsibilities nobody fully covers, for
 * Grow › Talent, and a lead's decision to defer one. The route is
 * routes/grow_talent_gaps.ts, which checks who may read and who may decide.
 *
 * READ from Team › Coverage (`company_function_coverage`, migration 326): the
 * rows that are `gap` or `thin`, each with its current deferral. A company
 * with no coverage list has recorded nothing; that is not "all covered", so
 * `tracked` is null then.
 *
 * NO "SINCE". Each save of the coverage list rewrites every row, so a row's
 * timestamps say when the list was last saved, never when a gap opened.
 *
 * A DEFERRAL is a row of `company_function_deferrals`: a day after today and a
 * reason. The latest row of a function is its current one; earlier ones stay.
 * It never changes coverage, and a function that is covered cannot be deferred.
 * It ends when a coverage save covers the function or takes it off the list
 * (`closeDeferrals`): a gap that opens again later is a new one nobody deferred.
 */
import type { Env } from '../types';

export const DEFER_REASON_MAX = 500;

export interface Deferral { uid: string; until: string; reason: string; decided_by: string | null; decided_at: string; ended: boolean }
export interface Gap { function_name: string; state: 'gap' | 'thin'; covered_by: string | null; deferral: Deferral | null }
export interface TalentGaps { tracked: number | null; covered: number; gaps: Gap[]; coverage_saved_at: string | null }

/** `v` as a calendar day that exists, or null. */
export function calendarDay(v: unknown): string | null {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : null;
}
const dayOf = (now: Date) => now.toISOString().slice(0, 10);

export async function readTalentGaps(env: Env, companyId: number, now = new Date()): Promise<TalentGaps> {
  const rows = (await env.DB.prepare(
    `SELECT c.function_name, c.state, c.owner_note, c.updated_at,
            d.uid, d.deferred_until, d.reason, d.decided_at, u.name AS decided_by
       FROM company_function_coverage c
       LEFT JOIN company_function_deferrals d ON d.id = (
         SELECT MAX(x.id) FROM company_function_deferrals x WHERE x.company_id = c.company_id AND x.function_name = c.function_name COLLATE NOCASE AND x.closed_at IS NULL)
       LEFT JOIN users u ON u.id = d.decided_by
      WHERE c.company_id = ? ORDER BY CASE c.state WHEN 'gap' THEN 0 ELSE 1 END, c.id`,
  ).bind(companyId).all<any>()).results || [];
  const today = dayOf(now);
  return {
    tracked: rows.length || null,
    covered: rows.filter((r) => r.state === 'covered').length,
    coverage_saved_at: rows.reduce<string | null>((max, r) => (max == null || String(r.updated_at) > max ? String(r.updated_at) : max), null),
    gaps: rows.filter((r) => r.state === 'gap' || r.state === 'thin').map((r) => ({
      function_name: r.function_name, state: r.state, covered_by: r.owner_note || null,
      deferral: r.uid ? {
        uid: r.uid, until: r.deferred_until, reason: r.reason, decided_by: r.decided_by ?? null, decided_at: r.decided_at,
        ended: String(r.deferred_until) <= today,
      } : null,
    })),
  };
}

/** The last statement of a coverage save's batch: ends the deferral of every function that is no longer a gap. */
export function closeDeferrals(env: Env, companyId: number, at: string): D1PreparedStatement {
  return env.DB.prepare(
    `UPDATE company_function_deferrals SET closed_at = ? WHERE company_id = ? AND closed_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM company_function_coverage c WHERE c.company_id = company_function_deferrals.company_id
              AND c.function_name = company_function_deferrals.function_name COLLATE NOCASE AND c.state IN ('gap', 'thin'))`,
  ).bind(at, companyId);
}

export type DeferRefusal = { ok: false; status: 400 | 404 | 409; error: string };
const fail = (status: DeferRefusal['status'], error: string): DeferRefusal => ({ ok: false, status, error });

/**
 * Defer one gap. `replaces` is the uid of the deferral the lead was looking at,
 * or null for none: when another decision landed since, this one is refused
 * rather than written over it. The same decision sent twice is one row.
 */
export async function deferGap(env: Env, companyId: number, userId: number, body: Record<string, unknown>, now = new Date()): Promise<{ ok: true } | DeferRefusal> {
  const name = typeof body.function_name === 'string' ? body.function_name.trim() : '';
  if (!name || name.length > 80) return fail(400, 'function_required');
  const until = calendarDay(body.until);
  if (!until) return fail(400, 'date_invalid');
  if (until <= dayOf(now)) return fail(400, 'date_not_future');
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (!reason) return fail(400, 'reason_required');
  if (reason.length > DEFER_REASON_MAX) return fail(400, 'reason_too_long');
  if (body.replaces != null && typeof body.replaces !== 'string') return fail(400, 'replaces_invalid');
  const replaces = body.replaces ?? null;

  const wrote = await env.DB.prepare(
    `INSERT INTO company_function_deferrals (uid, company_id, function_name, coverage_state, deferred_until, reason, decided_by)
     SELECT lower(hex(randomblob(16))), c.company_id, c.function_name, c.state, ?, ?, ? FROM company_function_coverage c
      WHERE c.company_id = ? AND c.function_name = ? COLLATE NOCASE AND c.state IN ('gap', 'thin')
        AND (SELECT d.uid FROM company_function_deferrals d WHERE d.company_id = c.company_id AND d.function_name = c.function_name COLLATE NOCASE AND d.closed_at IS NULL
              ORDER BY d.id DESC LIMIT 1) IS ?`,
  ).bind(until, reason, userId, companyId, name, replaces).run();
  if (Number(wrote.meta?.changes ?? 0) > 0) return { ok: true };

  const gap = (await readTalentGaps(env, companyId, now)).gaps.find((g) => g.function_name.toLowerCase() === name.toLowerCase());
  if (!gap) return fail(404, 'gap_not_found');
  // A retry after a lost answer: this person's same decision is already the current one.
  const mine = await env.DB.prepare('SELECT 1 AS n FROM company_function_deferrals WHERE uid = ? AND decided_by = ? AND deferred_until = ? AND reason = ?')
    .bind(gap.deferral?.uid ?? '', userId, until, reason).first();
  return mine ? { ok: true } : fail(409, 'deferral_changed');
}
