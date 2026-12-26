/**
 * D10615 part 3 (#10615): what Accepted work keeps. One snapshot a week, the corrections recorded against it later, and
 * the follow-up answers about coming back. `services/acceptedWork.ts` counts; this file stores and reads.
 *
 * A stored snapshot is never rewritten. The daily step counts each one again, from today's rows at its own cutoff, and
 * a figure that has moved is one new correction row with its reason. The answer the snapshot gave stays as it was.
 */
import type { Env } from '../types';
import { packetFactsBetween, sha256Hex } from './researchPackets';
import { mondayOf } from './personaSegments';
import { msOf } from './firstOutputCohort';
import { COHORT_WEEKS, FOLLOW_UP_DAYS, RULES_VERSION, figuresOf, foldAcceptedWork, windowStart, type CohortFigures, type Figure, type FollowUpFact } from './acceptedWork';

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const midnight = (day: string) => Date.parse(`${day}T00:00:00Z`);
const all = async <T>(stmt: D1PreparedStatement) => ((await stmt.all<T>()).results ?? []) as T[];

type SnapshotRow = { id: number; cutoff: string; cohorts_json: string; sha256: string; stored_at: string };
type Why = 'reopened' | 'follow_up' | 'accounts' | 'both' | 'restored';
type CorrectionRow = { snapshot_id: number; cutoff: string; cohort: string; measure: string; was_value: number | null; was_of: number | null;
  now_value: number | null; now_of: number | null; why: Why; recorded_on: string };

export const WHY: Record<Why, string> = {
  reopened: 'A verdict was reopened after this snapshot.',
  follow_up: 'A follow-up answer was recorded after this snapshot.',
  accounts: 'An account changed role or was deleted after this snapshot.',
  both: 'A later verdict or answer, and an account that changed role or was deleted.',
  restored: 'The figure is back to what this snapshot held.',
};

/** Every follow-up answer, oldest first. The newest one before a moment is the one that counts at it. */
export const followUps = (env: Env) => all<FollowUpFact>(env.DB.prepare('SELECT account_user_id AS account_id, answer, recorded_at FROM hq_account_follow_ups ORDER BY id'));

/** The cohorts a stored snapshot holds, or null when they no longer match the fingerprint they were stored with. */
async function cohortsIn(s: SnapshotRow): Promise<CohortFigures[] | null> {
  return (await sha256Hex(s.cohorts_json)) === s.sha256 ? JSON.parse(s.cohorts_json) as CohortFigures[] : null;
}

/** The snapshot stored for this cutoff under today's rules, or null when none was. Throws when it cannot be trusted. */
export async function storedSnapshot(env: Env, cutoff: string): Promise<{ cohorts: CohortFigures[]; stored_at: string } | null> {
  const row = await env.DB.prepare('SELECT id, cutoff, cohorts_json, sha256, stored_at FROM hq_accepted_work_snapshots WHERE cutoff = ? AND rules_version = ?')
    .bind(cutoff, RULES_VERSION).first<SnapshotRow>();
  if (!row) return null;
  const cohorts = await cohortsIn(row);
  if (!cohorts) throw new Error('accepted_work_snapshot_changed');
  return { cohorts, stored_at: row.stored_at };
}

/** The newest cutoff stored at or before `cutoff`. */
export const latestStored = async (env: Env, cutoff: string) => (await env.DB.prepare(
  'SELECT MAX(cutoff) AS cutoff FROM hq_accepted_work_snapshots WHERE rules_version = ? AND cutoff <= ?').bind(RULES_VERSION, cutoff).first<{ cutoff: string | null }>())?.cutoff ?? null;

/** Corrections against every snapshot up to `cutoff`, that one included, newest first. */
export const corrections = (env: Env, cutoff: string) => all<CorrectionRow>(env.DB.prepare(`SELECT c.snapshot_id, s.cutoff, c.cohort, c.measure, c.was_value, c.was_of,
    c.now_value, c.now_of, c.why, c.recorded_on FROM hq_accepted_work_corrections c JOIN hq_accepted_work_snapshots s ON s.id = c.snapshot_id
   WHERE s.rules_version = ? AND s.cutoff <= ? ORDER BY c.id DESC`).bind(RULES_VERSION, cutoff));

const same = (a: Figure, b: Figure) => a.value === b.value && a.of === b.of;

/** Why a figure differs from its snapshot. `then` counts today's rows without anything recorded after the cutoff. */
function whyOf(measure: string, original: Figure, then: Figure, now: Figure): Why {
  if (same(now, original)) return 'restored';
  const rows = !same(then, original);
  const later = !same(now, then);
  return rows && later ? 'both' : rows ? 'accounts' : measure.startsWith('Came back') ? 'follow_up' : 'reopened';
}

/**
 * The daily step: stores every Monday missing since the newest stored snapshot (the first run stores the latest), then
 * checks every snapshot of the last `COHORT_WEEKS` weeks and records what has moved. A second run on the same day writes nothing.
 */
export async function keepAcceptedWork(env: Env, nowMs: number): Promise<{ stored: number; corrected: number; unreadable: number }> {
  const monday = mondayOf(nowMs);
  const oldest = iso(midnight(monday) - COHORT_WEEKS * 7 * DAY).slice(0, 10);
  const today = iso(nowMs).slice(0, 10);
  const [facts, answers] = await Promise.all([packetFactsBetween(env, iso(windowStart(midnight(oldest))), iso(nowMs)), followUps(env)]);
  const at = (cutoff: string, known: number) => foldAcceptedWork(facts, midnight(cutoff), known, answers).filter((c) => midnight(c.id) >= windowStart(midnight(cutoff)));

  const result = { stored: 0, corrected: 0, unreadable: 0 };
  const newest = await latestStored(env, monday);
  const from = newest === null ? midnight(monday) : Math.max(midnight(newest) + 7 * DAY, midnight(oldest));
  for (let ms = from; ms <= midnight(monday); ms += 7 * DAY) {
    const cutoff = iso(ms).slice(0, 10);
    const text = JSON.stringify(at(cutoff, ms));
    const wrote = await env.DB.prepare('INSERT INTO hq_accepted_work_snapshots (cutoff, rules_version, cohorts_json, sha256) VALUES (?, ?, ?, ?) ON CONFLICT (cutoff, rules_version) DO NOTHING')
      .bind(cutoff, RULES_VERSION, text, await sha256Hex(text)).run();
    if (wrote.meta.changes > 0) result.stored += 1;
  }

  const snapshots = await all<SnapshotRow>(env.DB.prepare('SELECT id, cutoff, cohorts_json, sha256, stored_at FROM hq_accepted_work_snapshots WHERE rules_version = ? AND cutoff >= ? ORDER BY cutoff')
    .bind(RULES_VERSION, oldest));
  const last = new Map<string, Figure>();
  for (const c of (await corrections(env, monday)).reverse()) last.set(`${c.snapshot_id}/${c.cohort}/${c.measure}`, { value: c.now_value, of: c.now_of });
  const writes: D1PreparedStatement[] = [];
  for (const s of snapshots) {
    const held = await cohortsIn(s);
    if (!held) { result.unreadable += 1; continue; }
    const then = new Map(at(s.cutoff, midnight(s.cutoff)).map((c) => [c.id, c]));
    const now = new Map(at(s.cutoff, nowMs).map((c) => [c.id, c]));
    for (const cohort of held) {
      const [original, before, after] = [figuresOf(cohort), figuresOf(then.get(cohort.id)), figuresOf(now.get(cohort.id))];
      for (const [measure, figure] of Object.entries(original)) {
        const was = last.get(`${s.id}/${cohort.id}/${measure}`) ?? figure;
        if (same(was, after[measure])) continue;
        writes.push(env.DB.prepare(`INSERT INTO hq_accepted_work_corrections (snapshot_id, cohort, measure, was_value, was_of, now_value, now_of, why, recorded_on)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (snapshot_id, cohort, measure, recorded_on) DO NOTHING`)
          .bind(s.id, cohort.id, measure, was.value, was.of, after[measure].value, after[measure].of, whyOf(measure, figure, before[measure], after[measure]), today));
      }
    }
  }
  // D1 takes a bounded batch, and each row stands on its own: what one run leaves, the next day's writes.
  for (let i = 0; i < writes.length; i += 50) {
    for (const r of await env.DB.batch(writes.slice(i, i + 50))) if (r.meta.changes > 0) result.corrected += 1;
  }
  return result;
}

export type Answer = 'yes' | 'no' | 'unknown';
export const isAnswer = (v: unknown): v is Answer => v === 'yes' || v === 'no' || v === 'unknown';

/**
 * One answer about one founder's account, once day 14 has passed since its first request. The same answer sent again
 * writes nothing. `missing`: no founder with a request has this id. `early`: day 14 has not passed.
 */
export async function recordFollowUp(env: Env, accountId: number, answer: Answer, by: number, nowMs: number): Promise<'recorded' | 'unchanged' | 'missing' | 'early'> {
  const first = await env.DB.prepare(`SELECT MIN(datetime(v.frozen_at)) AS at FROM research_packet_versions v JOIN research_packets k ON k.id = v.packet_id
      JOIN research_projects p ON p.id = k.project_id JOIN users u ON u.id = p.owner_user_id AND u.role = 'founder' WHERE p.owner_user_id = ?`).bind(accountId).first<{ at: string | null }>();
  if (!first?.at) return 'missing';
  if (msOf(first.at) + FOLLOW_UP_DAYS[0] * DAY > nowMs) return 'early';
  const r = await env.DB.prepare(`INSERT INTO hq_account_follow_ups (account_user_id, answer, recorded_by, recorded_at) SELECT u.id, ?, ?, ? FROM users u
     WHERE u.id = ? AND (SELECT f.answer FROM hq_account_follow_ups f WHERE f.account_user_id = u.id ORDER BY f.id DESC LIMIT 1) IS NOT ?`)
    .bind(answer, by, iso(nowMs).slice(0, 19).replace('T', ' '), accountId, answer).run();
  return r.meta.changes > 0 ? 'recorded' : 'unchanged';
}
