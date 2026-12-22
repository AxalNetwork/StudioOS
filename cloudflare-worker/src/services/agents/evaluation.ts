/**
 * #3851 (E7 of #3742, under D1528) — the agent engine's cost reads and its
 * evaluation board (TM14).
 *
 * COSTS. Every sum is a `Spend`: `{ available: true, value_microusd }` or
 * `{ available: false }`. A read that fails, or a run whose charge is not
 * recorded (`ai_usage_logs.charged_microusd` NULL, or the log row gone), makes
 * the sum unknown — "Not recorded" on the page — never smaller and never 0.
 * No `COALESCE(…, 0)`: a sum is taken only over rows whose charge is known,
 * after checking that every row's is.
 *   · per task:  its runs (`agent_task_runs.usage_log_id`) — `runCostReader`,
 *                E1's `CostReader` seam (`tasks.ts`).
 *   · per goal:  the sum of its tasks' (`scope_tasks.goal_id`), which
 *                `goalDto` (`goals.ts`) adds up from `runCostReader`'s.
 *   · per agent: its usage logs (`ai_usage_logs.agent_id`), over a window.
 * A task with no run has spent nothing: 0, read and known.
 *
 * THE BOARD, live from `ai_rail_proposals` joined to `team_agents`, one row
 * per role in the scope, over 30 or 90 days. Read-only: it never changes an
 * agent's autonomy, cap or status.
 *   decided            accepted + edited + discarded (a withdrawn proposal is
 *                      no one's decision and is left out)
 *   acceptance         (accepted + edited) / decided — an edit is an acceptance
 *   edit, discard      edited / decided, discarded / decided
 *   median_decision_h  hours from proposal to decision, the median
 *   open_past_3d       still proposed, three days or more after it was made
 *   expired            runs that ended `decision_expired` (no decision in 7 days)
 *   cost_per_accepted  the role's charges in the window / (accepted + edited)
 *   refused            runs refused, by reason
 * Under 10 decisions the rates are null and the row says "Too few decisions
 * to rate (n)".
 *
 * D10406: every count and charge is a SQL aggregate over the whole window, so
 * nothing past a row cap goes missing. Only the median needs rows; its read
 * stops at `MEDIAN_ROWS_MAX`, and a role whose decisions were not all read gets
 * `{ available: false, reason: 'row_cap_reached' }` for it, never a median of a
 * sample. `coverage` says what was read: proposals and runs each
 * `{ complete, observed, total }`. Cost per accepted is two populations (the
 * window's run charges over the window's accepted and edited proposals) and is
 * withheld with `reason: 'incomplete'` while either is not complete.
 *
 * D10410: four more figures per role (`RoleYield`), each with its own denominator; `acceptance` keeps its meaning.
 *   accepted_unchanged  accepted with no edit, and its task not reopened since / decided proposals
 *   editing_effort      the median share of words changed (`editingEffort`), over the edited proposals it could read
 *   task_yield          tasks with an accepted or edited proposal / the role's tasks that ended. A refused, failed,
 *                       cancelled or decision-expired task is in the denominator; a pending one is counted apart
 *   reopened            the role's tasks a person took back from done (`scope_task_events`)
 * A proposal belongs to a task by a recorded link only (`task_id`, or `run_key` = `agent:` + the run's uid); one with
 * none is counted as `unlinked_proposals`. No proposal text leaves this file.
 *
 * A LIVE READ. The board is computed on every request and no reading is stored, so a decision or a reopening made
 * later changes the next reading of the same days. `as_of`, `window_from` and `window_to` tell two readings apart.
 *
 * Bound SQL only.
 */
import type { Env } from '../../types';
import type { Scope, Spend } from './teams';
import type { CostReader } from './tasks';

export const EVALUATION_DAYS = [30, 90] as const;
export type EvaluationDays = (typeof EVALUATION_DAYS)[number];
/** Fewer decisions than this and a role is not rated. */
export const MIN_DECISIONS = 10;
/** A proposal still open this many days counts as waiting too long. */
export const OPEN_TOO_LONG_DAYS = 3;
/** The most decided proposals the median read takes per window (D10406); counts are not capped. */
export const MEDIAN_ROWS_MAX = 5000;

export const sqlTime = (d: Date) => d.toISOString().slice(0, 19).replace('T', ' ');
const daysBefore = (now: Date, days: number) => sqlTime(new Date(now.getTime() - days * 86_400_000));

type SumRow = { id: number; runs: number; charged: number | null; unknown: number | null };

/** Rows of (id, runs, charged over known rows, unknown count) to known sums; an id with an unknown charge is left out. */
function knownSums(rows: SumRow[]): Map<number, number> {
  const out = new Map<number, number>();
  for (const r of rows) {
    if (Number(r.unknown) > 0) continue;
    const v = Number(r.runs) > 0 ? Number(r.charged) : 0;
    if (Number.isSafeInteger(v) && v >= 0) out.set(Number(r.id), v);
  }
  return out;
}

/**
 * E1's `CostReader`, filled: each task's charges, the sum over its runs' usage
 * logs. A task with no run is 0; a task with any unrecorded charge is left out
 * (so `taskCosts` keeps it `{ available: false }`).
 */
export const runCostReader: CostReader = async (env, taskIds) => {
  if (!taskIds.length) return new Map();
  const rows = (await env.DB.prepare(
    `SELECT t.value AS id, COUNT(r.id) AS runs,
            SUM(CASE WHEN l.charged_microusd IS NOT NULL THEN l.charged_microusd END) AS charged,
            SUM(CASE WHEN r.usage_log_id IS NOT NULL AND (l.id IS NULL OR l.charged_microusd IS NULL) THEN 1 ELSE 0 END) AS unknown
       FROM json_each(?) t
       LEFT JOIN agent_task_runs r ON r.task_id = t.value
       LEFT JOIN ai_usage_logs l ON l.id = r.usage_log_id
      GROUP BY t.value`,
  ).bind(JSON.stringify(taskIds)).all<SumRow>()).results ?? [];
  return knownSums(rows);
};

/** Each agent's charges since `since` (all time when null), from its usage logs. */
export async function agentCosts(env: Env, agentIds: number[], since: string | null = null): Promise<Map<number, Spend>> {
  const out = new Map<number, Spend>(agentIds.map((id) => [id, { available: false }]));
  if (!agentIds.length) return out;
  try {
    const rows = (await env.DB.prepare(
      `SELECT a.value AS id, COUNT(l.id) AS runs,
              SUM(CASE WHEN l.charged_microusd IS NOT NULL THEN l.charged_microusd END) AS charged,
              SUM(CASE WHEN l.id IS NOT NULL AND l.charged_microusd IS NULL THEN 1 ELSE 0 END) AS unknown
         FROM json_each(?) a
         LEFT JOIN ai_usage_logs l ON l.agent_id = a.value AND (? IS NULL OR l.created_at >= ?)
        GROUP BY a.value`,
    ).bind(JSON.stringify(agentIds), since, since).all<SumRow>()).results ?? [];
    for (const [id, v] of knownSums(rows)) out.set(id, { available: true, value_microusd: v });
  } catch { /* unknown, never 0 */ }
  return out;
}

// ── The board ────────────────────────────────────────────────────────────────

/** D10410: a rate with the count it is over; null under the floor, and `n` still says how many there were. */
export type Rate<Of extends string> = { rate: number | null; n: number; of: Of };
export type EditingEffort =
  | { available: true; median: number; n: number; not_read: number }
  | { available: false; reason: 'too_few_decisions' | 'no_edited_proposals' | 'payload_not_recorded' | 'row_cap_reached'; n: number; not_read: number };
export type RoleYield = {
  accepted_unchanged: Rate<'decided_proposals'>;
  /** `n`: edited proposals measured. `not_read`: edited proposals whose payload is missing or unreadable. */
  editing_effort: EditingEffort;
  /** Tasks, never proposals, on both sides. `pending` tasks have not ended and are not in `n`. */
  task_yield: Rate<'ended_tasks'> & { accepted: number; pending: number };
  /** Of the role's tasks, how many were taken back from done; `n` is all of them, pending ones too. */
  reopened: { count: number; n: number };
  /** Proposals in the window with no recorded link to one task. In the proposal figures, in no task figure. */
  unlinked_proposals: number;
};

/** The most edited proposals measured per window, read `EFFORT_PAGE` at a time. */
export const EFFORT_ROWS_MAX = 2000;
export const EFFORT_PAGE = 100;

/** The words of a payload's values (never its keys), counted. Null when it is missing or is not JSON. */
function wordCounts(json: string | null): Map<string, number> | null {
  if (json == null) return null;
  let v: unknown;
  try { v = JSON.parse(json); } catch { return null; }
  if (v == null || typeof v !== 'object') return null;
  const out = new Map<string, number>();
  const walk = (x: unknown) => {
    if (x == null) return;
    if (typeof x === 'object') { for (const y of Object.values(x)) walk(y); return; }
    for (const w of String(x).split(/\s+/)) if (w) out.set(w, (out.get(w) ?? 0) + 1);
  };
  walk(v);
  return out;
}

/**
 * How much of a proposal an edit changed: 1 − 2 × (words in both) / (words before + words after), from 0 (the same
 * words) to 1 (none kept). Words are compared exactly and by count, not by place, so moving a paragraph is not an edit
 * here. Unavailable, never 0, when either payload is missing or unreadable.
 */
export function editingEffort(payload: string | null, decided: string | null): { available: true; value: number } | { available: false; reason: 'payload_not_recorded' } {
  const a = wordCounts(payload); const b = wordCounts(decided);
  if (!a || !b) return { available: false, reason: 'payload_not_recorded' };
  const total = (m: Map<string, number>) => [...m.values()].reduce((n, x) => n + x, 0);
  const all = total(a) + total(b);
  let both = 0;
  for (const [w, n] of a) both += Math.min(n, b.get(w) ?? 0);
  return { available: true, value: all ? 1 - (2 * both) / all : 0 };
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** What a role's `RoleYield` is computed from. */
export type YieldCounts = {
  decided: number; unchanged: number; edited: number; unlinked: number;
  efforts: number[]; effortNotRead: number;
  tasks: { ended: number; accepted: number; pending: number; reopened: number };
};
export function yieldOf(c: YieldCounts): RoleYield {
  const rate = (n: number, of: number) => (of >= MIN_DECISIONS ? round3(n / of) : null);
  const e = [...c.efforts].sort((a, b) => a - b);
  const seen = { n: e.length, not_read: c.effortNotRead };
  const mid = e.length % 2 ? e[(e.length - 1) / 2] : (e[e.length / 2 - 1] + e[e.length / 2]) / 2;
  return {
    accepted_unchanged: { rate: rate(c.unchanged, c.decided), n: c.decided, of: 'decided_proposals' },
    editing_effort: c.decided < MIN_DECISIONS ? { available: false, reason: 'too_few_decisions', ...seen }
      : c.edited === 0 ? { available: false, reason: 'no_edited_proposals', ...seen }
        : e.length + c.effortNotRead < c.edited ? { available: false, reason: 'row_cap_reached', ...seen }
          : e.length === 0 ? { available: false, reason: 'payload_not_recorded', ...seen }
            : { available: true, median: round3(mid), ...seen },
    task_yield: { rate: rate(c.tasks.accepted, c.tasks.ended), n: c.tasks.ended, of: 'ended_tasks', accepted: c.tasks.accepted, pending: c.tasks.pending },
    reopened: { count: c.tasks.reopened, n: c.tasks.ended + c.tasks.pending },
    unlinked_proposals: c.unlinked,
  };
}

export type RoleEvaluation = {
  role_key: string;
  decided: number;
  rated: boolean;
  /** "Too few decisions to rate (n)" when not rated; null when rated. */
  note: string | null;
  acceptance: number | null;
  edit: number | null;
  discard: number | null;
  /** null: no decision timed in the window; unavailable when its rows were not all read (D10406). */
  median_decision_h: number | null | Unavailable;
  open_past_3d: number;
  expired: number;
  /** `reason: 'incomplete'` when a population it divides was not read in full (D10406). */
  cost_per_accepted: Spend | { available: false; reason: 'incomplete' };
  refused: { reason: string; n: number }[];
};

/** A figure that could not be computed exactly (D10406). Never 0. */
export type Unavailable = { available: false; reason: 'row_cap_reached' };

/** What a role's row is computed from: exact counts over the window (D10406). */
export type RoleCounts = {
  accepted: number; edited: number; discarded: number; open_past_3d: number; expired: number;
  refused: { reason: string; n: number }[];
  /** Sum of the known charges of the window's runs; `unknown` counts runs whose charge is not recorded. */
  charged: number; unknown: number;
};

/** The median of the decided proposals' hours to decide, to 0.1 h; null when there are none. */
export function medianHours(p: { status: string; created_at: string; decided_at: string | null }[]): number | null {
  const hours = p
    .filter((x) => ['accepted', 'edited', 'discarded'].includes(x.status) && x.decided_at)
    .map((x) => (Date.parse(`${x.decided_at!.replace(' ', 'T')}Z`) - Date.parse(`${x.created_at.replace(' ', 'T')}Z`)) / 3_600_000)
    .filter((h) => Number.isFinite(h) && h >= 0)
    .sort((a, b) => a - b);
  return hours.length
    ? Math.round((hours.length % 2 ? hours[(hours.length - 1) / 2] : (hours[hours.length / 2 - 1] + hours[hours.length / 2]) / 2) * 10) / 10
    : null;
}

/** The rule as one function, so the page and the tests read the same numbers: every rate is derived here. */
export function rateCounts(role_key: string, c: RoleCounts, median: number | null | Unavailable, complete = true): RoleEvaluation {
  const decided = c.accepted + c.edited + c.discarded;
  const rated = decided >= MIN_DECISIONS;
  const rate = (n: number) => (rated ? Math.round((n / decided) * 1000) / 1000 : null);
  const kept = c.accepted + c.edited;
  return {
    role_key,
    decided,
    rated,
    note: rated ? null : `Too few decisions to rate (${decided})`,
    acceptance: rate(kept),
    edit: rate(c.edited),
    discard: rate(c.discarded),
    median_decision_h: median,
    open_past_3d: c.open_past_3d,
    expired: c.expired,
    // The window's charges, known only when every run's charge is, over a population read in full.
    cost_per_accepted: !complete ? { available: false, reason: 'incomplete' }
      : c.unknown > 0 || kept === 0 || !Number.isSafeInteger(c.charged) ? { available: false }
        : { available: true, value_microusd: Math.round(c.charged / kept) },
    refused: [...c.refused].sort((a, b) => b.n - a.n || a.reason.localeCompare(b.reason)),
  };
}

/** `rateCounts` over rows already read: the counts taken from them. */
export function rateRole(role_key: string, p: { status: string; created_at: string; decided_at: string | null }[],
  runs: { status: string; refusal: string | null; usage_log_id: number | null; log_id: number | null; charged: number | null }[],
  now: Date): RoleEvaluation {
  const tooLong = sqlTime(new Date(now.getTime() - OPEN_TOO_LONG_DAYS * 86_400_000));
  const refusedBy = new Map<string, number>();
  for (const r of runs) if (r.status === 'refused') refusedBy.set(r.refusal ?? 'unknown', (refusedBy.get(r.refusal ?? 'unknown') ?? 0) + 1);
  return rateCounts(role_key, {
    accepted: p.filter((x) => x.status === 'accepted').length,
    edited: p.filter((x) => x.status === 'edited').length,
    discarded: p.filter((x) => x.status === 'discarded').length,
    open_past_3d: p.filter((x) => x.status === 'proposed' && x.created_at <= tooLong).length,
    expired: runs.filter((r) => r.refusal === 'decision_expired').length,
    refused: [...refusedBy].map(([reason, n]) => ({ reason, n })),
    charged: runs.reduce((s, r) => s + (r.charged == null ? 0 : Number(r.charged)), 0),
    unknown: runs.filter((r) => r.usage_log_id != null && (r.log_id == null || r.charged == null)).length,
  }, medianHours(p));
}

/** What the board read (D10406): each population's window, time basis and whether every row was counted. */
export type Coverage = {
  as_of: string;
  since: string;
  basis: { proposals: 'ai_rail_proposals.created_at'; runs: 'agent_task_runs.created_at' };
  proposals: { complete: boolean; observed: number; total: number };
  runs: { complete: boolean; observed: number; total: number };
  median_rows_max: number;
  cost_per_accepted: 'window_run_charges_over_window_accepted_and_edited';
};

/** The scope's agents, bound in each query as `a.scope_kind = ?` and its company or project id `= ?`. */
const scopeArgs = (s: Scope): [string, number] => [s.kind, s.id];

/**
 * D9602 part 5 (#9602): the projects a company's runs and tasks are about, for `closedProjects` to ask which the
 * reader cannot open. A project's board needs none: everything on it is the project's.
 */
export async function evaluationProjects(env: Env, s: Scope): Promise<number[]> {
  if (s.kind !== 'company') return [];
  const rows = (await env.DB.prepare(
    `SELECT r.context_project_id AS p FROM agent_task_runs r JOIN team_agents a ON a.id = r.agent_id
      WHERE a.scope_kind = 'company' AND a.company_id = ? AND r.context_project_id IS NOT NULL
     UNION SELECT t.context_project_id FROM scope_tasks t WHERE t.scope_kind = 'company' AND t.company_id = ? AND t.context_project_id IS NOT NULL`,
  ).bind(s.id, s.id).all<{ p: number }>()).results ?? [];
  return rows.map((r) => Number(r.p));
}

/**
 * TM14: the scope's roles over the last `days` days. `hidden` (D9602 part 5): projects the reader cannot open. A
 * proposal or run about one, by its run's project or its task's, is not counted, as part 2 leaves such a task out
 * of a goal's progress. D10406: the counts and charges are aggregates over the whole window; only the median's
 * read is capped, and `coverage` says whether it reached its cap.
 */
export async function evaluateScope(env: Env, s: Scope, days: EvaluationDays, now = new Date(), hidden: Iterable<number> = []): Promise<{
  days: EvaluationDays; roles: (RoleEvaluation & RoleYield)[]; coverage: Coverage; as_of: string; window_from: string; window_to: string;
}> {
  const [kind, id] = scopeArgs(s);
  const since = daysBefore(now, days);
  const tooLong = sqlTime(new Date(now.getTime() - OPEN_TOO_LONG_DAYS * 86_400_000));
  const shut = JSON.stringify([...hidden]);
  const roles = (await env.DB.prepare(
    `SELECT DISTINCT a.role_key FROM team_agents a WHERE a.scope_kind = ? AND (CASE a.scope_kind WHEN 'company' THEN a.company_id ELSE a.project_id END) = ? AND a.status != 'removed' ORDER BY a.role_key`,
  ).bind(kind, id).all<{ role_key: string }>()).results ?? [];
  // The same scope, window and hidden-project predicates for every proposal read, and for every run read.
  const proposalsWhere = `FROM ai_rail_proposals p JOIN team_agents a ON a.id = p.agent_id
      WHERE a.scope_kind = ? AND (CASE a.scope_kind WHEN 'company' THEN a.company_id ELSE a.project_id END) = ? AND p.created_at >= ?
        AND NOT EXISTS (SELECT 1 FROM scope_tasks t JOIN json_each(?) j ON j.value = t.context_project_id WHERE t.id = p.task_id)
        AND NOT EXISTS (SELECT 1 FROM agent_task_runs r JOIN json_each(?) j ON j.value = r.context_project_id
                         WHERE substr(p.run_key, 1, 6) = 'agent:' AND r.uid = substr(p.run_key, 7))`;
  const runsWhere = `FROM agent_task_runs r JOIN team_agents a ON a.id = r.agent_id
       LEFT JOIN ai_usage_logs l ON l.id = r.usage_log_id
      WHERE a.scope_kind = ? AND (CASE a.scope_kind WHEN 'company' THEN a.company_id ELSE a.project_id END) = ? AND r.created_at >= ?
        AND NOT EXISTS (SELECT 1 FROM json_each(?) j WHERE j.value = r.context_project_id)
        AND NOT EXISTS (SELECT 1 FROM scope_tasks t JOIN json_each(?) j ON j.value = t.context_project_id WHERE t.id = r.task_id)`;
  const where = [kind, id, since, shut, shut] as const;
  const decidedTimed = `p.status IN ('accepted', 'edited', 'discarded') AND p.decided_at IS NOT NULL`;
  type PCount = { role_key: string; total: number; accepted: number; edited: number; discarded: number; timed: number; open_long: number };
  const pCounts = (await env.DB.prepare(
    `SELECT a.role_key, COUNT(*) AS total,
            SUM(CASE WHEN p.status = 'accepted' THEN 1 ELSE 0 END) AS accepted,
            SUM(CASE WHEN p.status = 'edited' THEN 1 ELSE 0 END) AS edited,
            SUM(CASE WHEN p.status = 'discarded' THEN 1 ELSE 0 END) AS discarded,
            SUM(CASE WHEN ${decidedTimed} THEN 1 ELSE 0 END) AS timed,
            SUM(CASE WHEN p.status = 'proposed' AND p.created_at <= ? THEN 1 ELSE 0 END) AS open_long
       ${proposalsWhere}
      GROUP BY a.role_key`,
  ).bind(tooLong, ...where).all<PCount>()).results ?? [];
  type RCount = { role_key: string; total: number; expired: number; charged: number | null; unknown: number };
  const rCounts = (await env.DB.prepare(
    `SELECT a.role_key, COUNT(*) AS total,
            SUM(CASE WHEN r.refusal = 'decision_expired' THEN 1 ELSE 0 END) AS expired,
            SUM(CASE WHEN l.charged_microusd IS NOT NULL THEN l.charged_microusd END) AS charged,
            SUM(CASE WHEN r.usage_log_id IS NOT NULL AND (l.id IS NULL OR l.charged_microusd IS NULL) THEN 1 ELSE 0 END) AS unknown
       ${runsWhere}
      GROUP BY a.role_key`,
  ).bind(...where).all<RCount>()).results ?? [];
  const refusals = (await env.DB.prepare(
    `SELECT a.role_key, CASE WHEN r.refusal IS NULL THEN 'unknown' ELSE r.refusal END AS reason, COUNT(*) AS n
       ${runsWhere} AND r.status = 'refused'
      GROUP BY a.role_key, reason`,
  ).bind(...where).all<{ role_key: string; reason: string; n: number }>()).results ?? [];
  // The median needs rows: the newest decided proposals, up to the cap.
  const timed = (await env.DB.prepare(
    `SELECT a.role_key, p.status, p.created_at, p.decided_at
       ${proposalsWhere} AND ${decidedTimed}
      ORDER BY p.id DESC LIMIT ?`,
  ).bind(...where, MEDIAN_ROWS_MAX).all<{ role_key: string; status: string; created_at: string; decided_at: string | null }>()).results ?? [];

  // D10410. A proposal's task is the one its recorded links name; NULL when there is none, or they name two.
  // Every writer that takes a task out of done writes a `status` event (`tasks.ts`, `workBoard.ts`); the run loop never does.
  // `proposalsWhere` is written out here, not interpolated, so the index check (#4568) can plan the statement. Keep them the same.
  type LCount = { role_key: string; unlinked: number; undone: number };
  const linkCounts = (await env.DB.prepare(
    `SELECT role_key, SUM(CASE WHEN task IS NULL THEN 1 ELSE 0 END) AS unlinked,
            SUM(CASE WHEN status = 'accepted' AND EXISTS (SELECT 1 FROM scope_task_events e WHERE e.task_id = task AND e.kind = 'status' AND json_valid(e.detail_json) AND json_extract(e.detail_json, '$.from') = 'done'
                       AND json_extract(e.detail_json, '$.to') IN ('open', 'in_progress', 'waiting_decision', 'blocked')
                       AND datetime(e.created_at) >= datetime(decided_at)) THEN 1 ELSE 0 END) AS undone
       FROM (SELECT a.role_key, p.status, p.decided_at, (SELECT CASE WHEN p.task_id IS NOT NULL AND lr.task_id IS NOT NULL AND lr.task_id <> p.task_id THEN NULL
                            WHEN p.task_id IS NOT NULL THEN p.task_id ELSE lr.task_id END
                       FROM (SELECT 1) LEFT JOIN agent_task_runs lr ON substr(p.run_key, 1, 6) = 'agent:' AND lr.uid = substr(p.run_key, 7)) AS task
              FROM ai_rail_proposals p JOIN team_agents a ON a.id = p.agent_id
             WHERE a.scope_kind = ? AND (CASE a.scope_kind WHEN 'company' THEN a.company_id ELSE a.project_id END) = ? AND p.created_at >= ?
               AND NOT EXISTS (SELECT 1 FROM scope_tasks t JOIN json_each(?) j ON j.value = t.context_project_id WHERE t.id = p.task_id)
               AND NOT EXISTS (SELECT 1 FROM agent_task_runs r JOIN json_each(?) j ON j.value = r.context_project_id
                                WHERE substr(p.run_key, 1, 6) = 'agent:' AND r.uid = substr(p.run_key, 7)))
      GROUP BY role_key`,
  ).bind(...where).all<LCount>()).results ?? [];
  // The role's tasks: given to its agent and made in the window, or run by its agent in the window. One row per role
  // and task, however many attempts and proposals it has.
  type TCount = { role_key: string; tasks: number; kept: number; pending: number; reopened: number };
  const taskCounts = (await env.DB.prepare(
    `WITH mine AS (SELECT a.id, a.role_key FROM team_agents a WHERE a.scope_kind = ? AND (CASE a.scope_kind WHEN 'company' THEN a.company_id ELSE a.project_id END) = ?),
     named AS (
       SELECT m.role_key, t.id AS task_id FROM mine m JOIN scope_tasks t ON t.assignee_agent_id = m.id WHERE t.created_at >= ?
       UNION SELECT m.role_key, r.task_id FROM mine m JOIN agent_task_runs r ON r.agent_id = m.id WHERE r.created_at >= ?),
     pop AS (
       SELECT n.role_key, t.id AS task_id, t.status FROM named n JOIN scope_tasks t ON t.id = n.task_id
        WHERE NOT EXISTS (SELECT 1 FROM json_each(?) j WHERE j.value = t.context_project_id)
          AND NOT EXISTS (SELECT 1 FROM agent_task_runs r JOIN json_each(?) j ON j.value = r.context_project_id WHERE r.task_id = t.id)),
     made AS (SELECT m.role_key, p.status, (SELECT CASE WHEN p.task_id IS NOT NULL AND lr.task_id IS NOT NULL AND lr.task_id <> p.task_id THEN NULL
                            WHEN p.task_id IS NOT NULL THEN p.task_id ELSE lr.task_id END
                       FROM (SELECT 1) LEFT JOIN agent_task_runs lr ON substr(p.run_key, 1, 6) = 'agent:' AND lr.uid = substr(p.run_key, 7)) AS task_id FROM mine m JOIN ai_rail_proposals p ON p.agent_id = m.id),
     outcome AS (SELECT role_key, task_id, MAX(CASE WHEN status IN ('accepted', 'edited') THEN 1 ELSE 0 END) AS kept,
                        MAX(CASE WHEN status = 'proposed' THEN 1 ELSE 0 END) AS open
                   FROM made WHERE task_id IS NOT NULL GROUP BY role_key, task_id),
     last_run AS (
       SELECT m.role_key, r.task_id, r.status, r.refusal, ROW_NUMBER() OVER (PARTITION BY m.role_key, r.task_id ORDER BY r.attempt DESC, r.id DESC) AS k
         FROM mine m JOIN agent_task_runs r ON r.agent_id = m.id)
     SELECT role_key, COUNT(*) AS tasks, SUM(kept) AS kept, SUM(CASE WHEN kept = 0 AND ended = 0 THEN 1 ELSE 0 END) AS pending, SUM(reopened) AS reopened
       FROM (SELECT x.role_key, CASE WHEN o.kept = 1 THEN 1 ELSE 0 END AS kept,
                    CASE WHEN x.status IN ('done', 'cancelled') THEN 1
                         WHEN l.status IN ('admitted', 'running') THEN 0
                         WHEN l.status = 'waiting_decision' THEN CASE WHEN l.refusal = 'decision_expired' THEN 1 ELSE 0 END
                         WHEN l.status IS NOT NULL THEN 1
                         WHEN o.task_id IS NOT NULL AND o.open = 0 THEN 1
                         ELSE 0 END AS ended,
                    CASE WHEN EXISTS (SELECT 1 FROM scope_task_events e WHERE e.task_id = x.task_id AND e.kind = 'status' AND json_valid(e.detail_json) AND json_extract(e.detail_json, '$.from') = 'done'
                       AND json_extract(e.detail_json, '$.to') IN ('open', 'in_progress', 'waiting_decision', 'blocked')) THEN 1 ELSE 0 END AS reopened
               FROM pop x LEFT JOIN outcome o ON o.role_key = x.role_key AND o.task_id = x.task_id
               LEFT JOIN last_run l ON l.role_key = x.role_key AND l.task_id = x.task_id AND l.k = 1)
      GROUP BY role_key`,
  ).bind(kind, id, since, since, shut, shut).all<TCount>()).results ?? [];
  // The edited proposals' payloads, a page at a time; only the measure is kept.
  const efforts = new Map<string, { values: number[]; notRead: number }>();
  for (let before = Number.MAX_SAFE_INTEGER, read = 0; read < EFFORT_ROWS_MAX;) {
    const page = (await env.DB.prepare(
      `SELECT p.id, a.role_key, p.payload_json, p.decided_payload_json ${proposalsWhere} AND p.status = 'edited' AND p.id < ? ORDER BY p.id DESC LIMIT ?`,
    ).bind(...where, before, EFFORT_PAGE).all<{ id: number; role_key: string; payload_json: string | null; decided_payload_json: string | null }>()).results ?? [];
    for (const x of page) {
      const at = efforts.get(x.role_key) ?? { values: [], notRead: 0 };
      const e = editingEffort(x.payload_json, x.decided_payload_json);
      if (e.available) at.values.push(e.value); else at.notRead += 1;
      efforts.set(x.role_key, at);
    }
    read += page.length;
    if (page.length < EFFORT_PAGE) break;
    before = Number(page[page.length - 1].id);
  }
  const lBy = new Map(linkCounts.map((r) => [r.role_key, r]));
  const tBy = new Map(taskCounts.map((r) => [r.role_key, r]));

  const pBy = new Map(pCounts.map((r) => [r.role_key, r]));
  const rBy = new Map(rCounts.map((r) => [r.role_key, r]));
  const keys = new Set<string>([...roles.map((r) => r.role_key), ...pBy.keys(), ...rBy.keys(), ...tBy.keys()]);
  // A role's median is exact only when every one of its timed decisions was read.
  const short = new Map<string, number>();
  for (const k of keys) {
    const read = timed.filter((x) => x.role_key === k).length;
    const want = Number(pBy.get(k)?.timed ?? 0);
    if (read < want) short.set(k, want - read);
  }
  const pTotal = pCounts.reduce((n, r) => n + Number(r.total), 0);
  const rTotal = rCounts.reduce((n, r) => n + Number(r.total), 0);
  const missed = [...short.values()].reduce((n, v) => n + v, 0);
  const coverage: Coverage = {
    as_of: sqlTime(now),
    since,
    basis: { proposals: 'ai_rail_proposals.created_at', runs: 'agent_task_runs.created_at' },
    proposals: { complete: missed === 0, observed: pTotal - missed, total: pTotal },
    runs: { complete: true, observed: rTotal, total: rTotal },
    median_rows_max: MEDIAN_ROWS_MAX,
    cost_per_accepted: 'window_run_charges_over_window_accepted_and_edited',
  };
  const complete = coverage.proposals.complete && coverage.runs.complete;
  return {
    days,
    // To the millisecond, so two readings of the same days are told apart.
    as_of: now.toISOString(), window_from: since, window_to: sqlTime(now),
    roles: [...keys].sort().map((k) => {
      const p = pBy.get(k); const r = rBy.get(k);
      const accepted = Number(p?.accepted ?? 0); const edited = Number(p?.edited ?? 0); const discarded = Number(p?.discarded ?? 0);
      const t = tBy.get(k); const pending = Number(t?.pending ?? 0);
      return { ...rateCounts(k, {
        accepted, edited, discarded,
        open_past_3d: Number(p?.open_long ?? 0), expired: Number(r?.expired ?? 0),
        refused: refusals.filter((x) => x.role_key === k).map((x) => ({ reason: x.reason, n: Number(x.n) })),
        charged: r?.charged == null ? 0 : Number(r.charged), unknown: Number(r?.unknown ?? 0),
      }, short.has(k) ? { available: false, reason: 'row_cap_reached' } : medianHours(timed.filter((x) => x.role_key === k)), complete),
      ...yieldOf({
        decided: accepted + edited + discarded, unchanged: accepted - Number(lBy.get(k)?.undone ?? 0), edited, unlinked: Number(lBy.get(k)?.unlinked ?? 0),
        efforts: efforts.get(k)?.values ?? [], effortNotRead: efforts.get(k)?.notRead ?? 0,
        tasks: { ended: Number(t?.tasks ?? 0) - pending, accepted: Number(t?.kept ?? 0), pending, reopened: Number(t?.reopened ?? 0) },
      }) };
    }),
    coverage,
  };
}

/** `?days=` as a window: absent is 30; anything but 30 or 90 is null (400 `invalid_days`). */
export function daysOf(v: string | undefined | null): EvaluationDays | null {
  if (v == null || v === '') return 30;
  return v === '30' ? 30 : v === '90' ? 90 : null;
}
