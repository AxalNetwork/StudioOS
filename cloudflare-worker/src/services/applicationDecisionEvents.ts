/**
 * D10429 (#10429) — the append-only decision events of LP and cohort
 * applications: the statements each status write adds to its own D1 batch,
 * and the read of each application's FIRST decision that `approvalAge.ts`
 * times.
 *
 * WHY EVENTS. `lp_applications.reviewed_at` is rewritten on every review
 * write and `cohort_applicants.decided_at` on every move, so neither column
 * can say when an application was first decided. Each move is now one row of
 * `application_decision_events` (migration
 * `202612151158_10429_approval_decision_events.sql`), never updated or
 * deleted.
 *
 * ONE BATCH. Every statement here is built to sit in the same `DB.batch` as
 * the status write it records (a D1 batch is one transaction): when the event
 * cannot be written, the status does not change either.
 *   - "after" statements follow a guarded UPDATE whose previous status the
 *     caller knows exactly (`WHERE status = ?`), and write only when that
 *     UPDATE changed the row (`changes() = 1`).
 *   - "before" statements precede an UPDATE whose guard admits several
 *     previous statuses; they carry the same guard and read the status the
 *     UPDATE is about to replace.
 *
 * WHAT IS MEASURED. A cohort application is `spinout_applications.id`, which
 * stays the same when the scheduler or an admin rolls it to another cohort,
 * so the rolled row's new `created_at` never shortens its age. Its request
 * time is the application's own `created_at`.
 */
import type { D1Database } from '@cloudflare/workers-types';
import type { Env } from '../types';

export const LP_LANE = 'lp_applications' as const;
export const COHORT_LANE = 'cohort_applications' as const;
export type ApplicationLane = typeof LP_LANE | typeof COHORT_LANE;

/**
 * The day the events began (the migration's day, UTC). A decision before it
 * has no event, so its age is "not recorded before" this day.
 */
export const APPLICATION_DECISION_SINCE = '2026-12-15';

/** The statuses that are a decision on each lane: the first move to one is the decision timed. */
export const DECISION_STATUSES: Record<ApplicationLane, readonly string[]> = {
  [LP_LANE]: ['approved', 'declined'],
  [COHORT_LANE]: ['approved', 'rejected', 'waitlisted'],
};

/**
 * Statuses that mean a decision had ALREADY been made. An application whose
 * first recorded move starts from one of these was decided before its events
 * began, so its first decision is not recorded and it is not timed.
 */
const DECIDED_BEFORE: Record<ApplicationLane, readonly string[]> = {
  [LP_LANE]: ['approved', 'declined'],
  [COHORT_LANE]: ['approved', 'rejected', 'waitlisted', 'activated'],
};

const INSERT_EVENT =
  'INSERT INTO application_decision_events (lane, item_id, row_id, requested_at, from_status, to_status, decided_by) ';

/** A cohort row's request time: its application's, or (no application row) the earliest row of it. */
const COHORT_REQUESTED_AT =
  'COALESCE((SELECT sa.created_at FROM spinout_applications sa WHERE sa.id = ca.application_id), '
  + '(SELECT MIN(x.created_at) FROM cohort_applicants x WHERE x.application_id = ca.application_id))';

/**
 * After the LP review UPDATE (guarded on `status = from`): one event when the
 * row changed AND the status moved. A note saved with no change of status
 * writes none.
 */
export function lpReviewEvent(db: D1Database, a: { id: number; from: string; to: string; actor: string }) {
  return db.prepare(
    INSERT_EVENT
    + "SELECT 'lp_applications', a.id, a.id, a.created_at, ?, a.status, ? FROM lp_applications a "
    + 'WHERE a.id = ? AND changes() = 1 AND a.status = ? AND ? <> ?',
  ).bind(a.from, a.actor, a.id, a.to, a.from, a.to);
}

/**
 * After a cohort UPDATE of one row guarded on `status = from`: one event, to
 * the status the row now holds, when that UPDATE changed it.
 */
export function cohortEventAfterUpdate(db: D1Database, a: { rowId: number; from: string; actor: string }) {
  return db.prepare(
    INSERT_EVENT
    + "SELECT 'cohort_applications', ca.application_id, ca.id, " + COHORT_REQUESTED_AT + ', ?, ca.status, ? '
    + 'FROM cohort_applicants ca WHERE ca.id = ? AND changes() = 1 AND ca.status <> ?',
  ).bind(a.from, a.actor, a.rowId, a.from);
}

/**
 * Before the scheduler's roll of one row to the next cohort (guarded on
 * `status != 'rolled_forward'`): the event of that move, from the status the
 * row holds now.
 */
export function cohortRollEvent(db: D1Database, a: { rowId: number; actor: string }) {
  return db.prepare(
    INSERT_EVENT
    + "SELECT 'cohort_applications', ca.application_id, ca.id, " + COHORT_REQUESTED_AT + ", ca.status, 'rolled_forward', ? "
    + "FROM cohort_applicants ca WHERE ca.id = ? AND ca.status != 'rolled_forward'",
  ).bind(a.actor, a.rowId);
}

/** Before an approved row is activated at the cohort's start (guarded on `status = 'approved'`). */
export function cohortActivationEvent(db: D1Database, a: { rowId: number }) {
  return db.prepare(
    INSERT_EVENT
    + "SELECT 'cohort_applications', ca.application_id, ca.id, " + COHORT_REQUESTED_AT + ", ca.status, 'activated', 'system' "
    + "FROM cohort_applicants ca WHERE ca.id = ? AND ca.status = 'approved'",
  ).bind(a.rowId);
}

/**
 * Before the founder's withdrawal marks the application's waiting rows
 * withdrawn: the same guard as that UPDATE, so one event per row it changes.
 */
export function cohortWithdrawEvents(db: D1Database, a: { applicationId: number; actor: string }) {
  return db.prepare(
    INSERT_EVENT
    + "SELECT 'cohort_applications', ca.application_id, ca.id, " + COHORT_REQUESTED_AT + ", ca.status, 'withdrawn', ? "
    + "FROM cohort_applicants ca WHERE ca.application_id = ? AND ca.status IN ('pending', 'waitlisted') "
    + "AND (SELECT status FROM spinout_applications WHERE id = ?) = 'withdrawn'",
  ).bind(a.actor, a.applicationId, a.applicationId);
}

/**
 * After an admission with no application inserts its approved row: the event
 * of that decision, from no status. It is kept as history and not timed:
 * there was no request to time it from.
 */
export function cohortAdmitEvent(db: D1Database, a: { actor: string }) {
  return db.prepare(
    INSERT_EVENT
    + "SELECT 'cohort_applications', ca.application_id, ca.id, " + COHORT_REQUESTED_AT + ', NULL, ca.status, ? '
    + 'FROM cohort_applicants ca WHERE ca.id = last_insert_rowid() AND changes() = 1',
  ).bind(a.actor);
}

/** `YYYY-MM-DD HH:MM:SS` or ISO, UTC, to milliseconds. */
function ms(raw: unknown): number {
  const s = String(raw ?? '').trim();
  if (!s) return NaN;
  return s.includes('T') ? Date.parse(s) : Date.parse(`${s.replace(' ', 'T')}Z`);
}

export type EventRow = {
  id: number; item_id: number; requested_at: string | null;
  from_status: string | null; to_status: string; created_at: string;
};

/**
 * Each item's first decision as a span, from the events alone. An item is not
 * timed (counted in `notTimed`) when its first recorded move starts from a
 * decided status (decided before the events began) or from none (admitted
 * without an application). Never reads `reviewed_at` or `decided_at`.
 */
export function firstDecisions(lane: ApplicationLane, rows: readonly EventRow[]): {
  spans: Map<number, { from: number; to: number }>; notTimed: Set<number>;
} {
  const decision = new Set(DECISION_STATUSES[lane]);
  const decidedBefore = new Set(DECIDED_BEFORE[lane]);
  const byItem = new Map<number, EventRow[]>();
  for (const r of rows) {
    const id = Number(r.item_id);
    const list = byItem.get(id) || [];
    list.push(r);
    byItem.set(id, list);
  }
  const spans = new Map<number, { from: number; to: number }>();
  const notTimed = new Set<number>();
  for (const [item, list] of byItem) {
    list.sort((x, y) => Number(x.id) - Number(y.id));
    const first = list[0];
    if (first.from_status == null || decidedBefore.has(first.from_status)) {
      if (list.some((e) => decision.has(e.to_status))) notTimed.add(item);
      continue;
    }
    const hit = list.find((e) => decision.has(e.to_status));
    if (!hit) continue;
    const from = ms(hit.requested_at);
    const to = ms(hit.created_at);
    // A decision stamped before its request is corrupt, not fast.
    if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) continue;
    spans.set(item, { from, to });
  }
  return { spans, notTimed };
}

/**
 * The lane's first decisions made inside the window and on or after
 * `APPLICATION_DECISION_SINCE`. Throws when the events cannot be read: the
 * caller says so rather than reading a missing table as "nothing decided".
 */
export async function applicationDecisionSpans(env: Env, lane: ApplicationLane, windowStartMs: number): Promise<{
  spans: Array<{ from: number; to: number }>; notTimed: number;
}> {
  const sinceMs = ms(`${APPLICATION_DECISION_SINCE} 00:00:00`);
  const startMs = Math.max(windowStartMs, sinceMs);
  const start = new Date(startMs).toISOString().replace('T', ' ').slice(0, 19);
  const q = await env.DB.prepare(
    `SELECT id, item_id, requested_at, from_status, to_status, created_at
       FROM application_decision_events
      WHERE lane = ? AND item_id IN (
        SELECT item_id FROM application_decision_events WHERE lane = ? AND datetime(created_at) >= datetime(?))`,
  ).bind(lane, lane, start).all<EventRow>();
  const rows = q.results || [];
  const { spans, notTimed } = firstDecisions(lane, rows);
  // The FIRST decision must itself fall in the window: an item decided last
  // month and reversed this week has an event here and no first decision here.
  const inWindow = [...spans.values()].filter((s) => s.to >= startMs);
  const decidedHere = new Set(rows.filter((r) => ms(r.created_at) >= startMs).map((r) => Number(r.item_id)));
  return { spans: inWindow, notTimed: [...notTimed].filter((i) => decidedHere.has(i)).length };
}
