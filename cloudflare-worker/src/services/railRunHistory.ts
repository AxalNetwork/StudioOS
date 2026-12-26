/**
 * D9667 (#9667, part of #5130): one member's recent Eadwyn runs on one rail page, newest first. Read only.
 *
 * The rail's "Recent on this page" (ERL-04) will read this. No route is mounted here yet; D9667.md names the seam.
 *
 * A run is one `ai_usage_logs` row a run left: a refusal and a cached answer are rows too. The guard's own rows
 * are not runs. They name the run they checked in `guard_for`, and when that run's row could not be written they
 * name nothing, so they are left out by their task as well.
 *
 * WHOSE. `userId` is the signed-in member and is bound in both reads. The query has no other selector for a person
 * or a company. A team agent's run belongs to its sponsor, as its proposals do (`listRail`), and says `by_agent`.
 *
 * WHAT IT NEVER DOES. It writes nothing, starts no model, decides nothing, and never reads what a run was asked or
 * what it wrote. A read that fails is `runs_unreadable`, never an empty list.
 */
import type { Env } from '../types';
import { railPageKey } from './aiRouter';
import type { RailProposalKind, RailProposalStatus } from './railProposals';
import { encodeQueryCursor, readQueryCursor, trimPage, type CursorQuery, type QueryCursorRefusal } from '../util/keyset';

export const RAIL_RUNS_DEFAULT = 10;
export const RAIL_RUNS_MAX = 50;
/** The proposals one run lists; `proposals_total` counts them all. */
export const RUN_PROPOSALS_MAX = 10;

export interface RailRun {
  /** The usage row's id: the same number a proposal carries as `usage_log_id`. */
  id: number;
  /** UTC, as stored: `YYYY-MM-DD HH:MM:SS`. */
  created_at: string;
  task: string;
  model: string;
  /** Null when the run recorded no option or no record. */
  rail_option: string | null;
  record_ref: string | null;
  /** Why the run was refused, as the router recorded it. Null says only that no refusal was recorded. */
  refusal: string | null;
  cached: boolean;
  by_agent: boolean;
  proposals: { uid: string; kind: RailProposalKind; status: RailProposalStatus }[];
  proposals_total: number;
}

export type RailRunsAnswer =
  | { ok: true; page: string; runs: RailRun[]; next_cursor: string | null }
  | { ok: false; status: 400; code: 'invalid_page' | 'invalid_limit' | QueryCursorRefusal['error']; message: string; restart: boolean }
  | { ok: false; status: 503; code: 'runs_unreadable'; message: string; restart: false };

export interface RailRunsQuery { page: unknown; cursor?: string | null; limit?: number | null }

type UsageRow = {
  id: number; created_at: string; task: string; model: string; rail_option: string | null; record_ref: string | null;
  refusal: string | null; cached: number; agent_id: number | null;
};
type ProposalRow = { uid: string; kind: RailProposalKind; status: RailProposalStatus; usage_log_id: number; total: number };

/** Past every row, so the first page and the ones after it are one statement and one index walk. */
const FROM_THE_START: [string, number] = ['9999-12-31 23:59:59', Number.MAX_SAFE_INTEGER];
const STAMP_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

const refuse = (code: 'invalid_page' | 'invalid_limit' | QueryCursorRefusal['error'], message: string, restart = false): RailRunsAnswer =>
  ({ ok: false, status: 400, code, message, restart });

/** `userId` comes from the session, never from the request. */
export async function recentRailRuns(env: Pick<Env, 'DB'>, userId: number, q: RailRunsQuery): Promise<RailRunsAnswer> {
  if (!Number.isSafeInteger(userId) || userId <= 0) throw new TypeError('recentRailRuns takes the signed-in member');
  const page = railPageKey(q.page);
  if (!page) return refuse('invalid_page', 'Name the page to read its recent runs.');
  const limit = q.limit ?? RAIL_RUNS_DEFAULT;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > RAIL_RUNS_MAX) return refuse('invalid_limit', `limit is a whole number from 1 to ${RAIL_RUNS_MAX}.`);

  // The cursor works for this member and page only. It grants nothing: both reads below bind the member again.
  const query: CursorQuery = { terms: null, filters: { page }, sort: 'created_at,id desc', scope: { userId } };
  const cursor = await readQueryCursor(q.cursor, query, 2);
  if (!cursor.ok) return refuse(cursor.refusal.error, cursor.refusal.detail, cursor.refusal.restart);
  const [at, id] = cursor.keys ?? FROM_THE_START;
  if (typeof at !== 'string' || !STAMP_RE.test(at) || !Number.isSafeInteger(id) || Number(id) <= 0) {
    return refuse('cursor_malformed', 'That page cursor is not valid.');
  }

  try {
    const read = await env.DB.prepare(
      `SELECT id, created_at, task, model, rail_option, record_ref, refusal, cached, agent_id
         FROM ai_usage_logs
        WHERE user_id = ? AND rail_page = ? AND (created_at, id) < (?, ?)
          AND guard_for IS NULL AND task <> 'safety'
        ORDER BY created_at DESC, id DESC LIMIT ?`,
    ).bind(userId, page, at, id, limit + 1).all<UsageRow>();
    const { rows, hasMore } = trimPage(read.results, limit);

    // By run, not by page: "Word the plan" records its run under one page's name and its proposal under another's.
    const proposed = new Map<number, ProposalRow[]>();
    if (rows.length) {
      const found = await env.DB.prepare(
        `SELECT uid, kind, status, usage_log_id, total FROM (
           SELECT id, uid, kind, status, usage_log_id,
                  ROW_NUMBER() OVER (PARTITION BY usage_log_id ORDER BY id DESC) AS place,
                  COUNT(*) OVER (PARTITION BY usage_log_id) AS total
             FROM ai_rail_proposals
            WHERE user_id = ? AND usage_log_id IN (SELECT value FROM json_each(?)))
          WHERE place <= ? ORDER BY id DESC`,
      ).bind(userId, JSON.stringify(rows.map((r) => r.id)), RUN_PROPOSALS_MAX).all<ProposalRow>();
      for (const p of found.results) proposed.set(p.usage_log_id, [...(proposed.get(p.usage_log_id) ?? []), p]);
    }

    const last = rows.at(-1);
    return {
      ok: true, page,
      runs: rows.map((r) => {
        const own = proposed.get(r.id) ?? [];
        return {
          id: r.id, created_at: r.created_at, task: r.task, model: r.model, rail_option: r.rail_option, record_ref: r.record_ref,
          refusal: r.refusal, cached: Number(r.cached) === 1, by_agent: r.agent_id != null,
          proposals: own.map(({ uid, kind, status }) => ({ uid, kind, status })), proposals_total: Number(own[0]?.total ?? 0),
        };
      }),
      next_cursor: hasMore && last ? await encodeQueryCursor(query, [last.created_at, last.id]) : null,
    };
  } catch {
    // A code, never the error's text.
    console.warn('[rail] recent_runs_unreadable');
    return { ok: false, status: 503, code: 'runs_unreadable', message: 'The recent runs could not be read. Try again.', restart: false };
  }
}
