/**
 * D9454 (#9454, part of #7078) — the engine read's `live` block and HQ's count
 * of teams that ran at the elastic ceiling. Reads only: nothing here creates a
 * run, takes a hold or moves a task.
 *
 *   liveBlock(env, scope, by)    `GET /api/teams/:scope/:id/engine` `live`:
 *     runs_now       the team's runs in `admitted` or `running`;
 *     next_blocked   the admission code that would refuse the team's next ready
 *                    task now, or null when one would be admitted or none is
 *                    ready. Asked of `agents/engine.ts` `admissionCheck`, the
 *                    function admission itself runs before its insert, with the
 *                    reader as the one starting it, so the read and admission
 *                    share every rule;
 *     agents         per agent of the team (not removed): its live runs and
 *                    `reserved_microusd`, the holds those runs still have
 *                    pending (`ai_budget_reservations` by `execution_id`, the
 *                    run's uid). A live run with no hold yet holds 0; an
 *                    unreadable hold table is null, never 0.
 *     The block is null when its own reads fail.
 *
 *   elasticCeilingTeams(env)     `GET /api/admin/ai-agents/policy` `elastic_ceiling`
 *     (Super Admin): each team that ran at HQ's elastic ceiling in the last 30
 *     UTC days, how many times and on how many days, from
 *     `agent_elastic_ceiling_days` (migration 202611291607_9454). Null when the
 *     table cannot be read.
 */
import type { Env } from '../../types';
import type { ScopeRef } from '../../agents/runtime';
import { LIVE_STATUSES, admissionCheck } from '../../agents/engine';

/** At most this many agents' next ready tasks are asked; the first that would be admitted answers null. */
export const NEXT_CANDIDATES_MAX = 10;
/** Codes that say the discovery query and admission disagree on readiness, not that the team is held. */
const NOT_A_HOLD = new Set(['not_ready', 'agent_not_live']);
export const CEILING_DAYS = 30;

export type LiveAgent = { uid: string; runs_now: number; reserved_microusd: number | null };
export type LiveBlock = { runs_now: number; next_blocked: string | null; agents: LiveAgent[] };

const binds = (s: ScopeRef): [string, number, number] => [s.kind, s.kind === 'company' ? s.id : 0, s.kind === 'project' ? s.id : 0];

/**
 * The next ready task per active agent of the team, in the sweep's order
 * (agent id, then priority and id), by the same readiness rule: open, on the
 * ready column or none, every dependency done.
 */
async function nextReady(env: Env, s: ScopeRef): Promise<Array<{ agent_id: number; task_id: number }>> {
  const r = await env.DB.prepare(
    `SELECT agent_id, task_id FROM (
       SELECT a.id AS agent_id, t.id AS task_id, ROW_NUMBER() OVER (PARTITION BY a.id ORDER BY t.priority DESC, t.id) AS n
         FROM team_agents a
         JOIN scope_tasks t ON t.assignee_kind = 'agent' AND t.assignee_agent_id = a.id
        WHERE a.scope_kind = ? AND IFNULL(a.company_id, 0) = ? AND IFNULL(a.project_id, 0) = ? AND a.status = 'active'
          AND t.status = 'open' AND (t.board_column IS NULL OR t.board_column = 'ready')
          AND NOT EXISTS (SELECT 1 FROM scope_task_deps d JOIN scope_tasks dep ON dep.id = d.depends_on_task_id
                           WHERE d.task_id = t.id AND dep.status <> 'done')
     ) WHERE n = 1 ORDER BY agent_id LIMIT ?`,
  ).bind(...binds(s), NEXT_CANDIDATES_MAX).all<{ agent_id: number; task_id: number }>();
  return r.results ?? [];
}

/** The code admission would refuse the team's next ready task with now; null when one would start or none is ready. */
export async function nextBlocked(env: Env, s: ScopeRef, by: number | null): Promise<string | null> {
  let first: string | null = null;
  for (const c of await nextReady(env, s)) {
    const r = await admissionCheck(env, s, { agentId: Number(c.agent_id), taskId: Number(c.task_id), by });
    if (r.ok) return null;
    if (!NOT_A_HOLD.has(r.code) && first == null) first = r.code;
  }
  return first;
}

/** Pending holds of each agent's live runs, by agent id; null when the holds cannot be read. */
async function reservedByAgent(env: Env, s: ScopeRef): Promise<Map<number, number> | null> {
  try {
    const r = await env.DB.prepare(
      `SELECT r.agent_id, SUM(b.included_microusd + b.topup_microusd) AS held
         FROM agent_task_runs r
         JOIN team_agents a ON a.id = r.agent_id
         JOIN ai_budget_reservations b ON b.execution_id IS NOT NULL AND b.execution_id = r.uid AND b.status IN ('pending', 'review')
        WHERE a.scope_kind = ? AND IFNULL(a.company_id, 0) = ? AND IFNULL(a.project_id, 0) = ?
          AND r.status IN (SELECT value FROM json_each(?))
        GROUP BY r.agent_id`,
    ).bind(...binds(s), JSON.stringify(LIVE_STATUSES)).all<{ agent_id: number; held: number | null }>();
    return new Map((r.results ?? []).map((x) => [Number(x.agent_id), Number(x.held ?? 0)]));
  } catch {
    return null;
  }
}

export async function liveBlock(env: Env, s: ScopeRef, by: number | null): Promise<LiveBlock | null> {
  try {
    const agents = (await env.DB.prepare(
      `SELECT a.id, a.uid,
              (SELECT COUNT(*) FROM agent_task_runs r WHERE r.agent_id = a.id AND r.status IN (SELECT value FROM json_each(?))) AS live
         FROM team_agents a
        WHERE a.scope_kind = ? AND IFNULL(a.company_id, 0) = ? AND IFNULL(a.project_id, 0) = ? AND a.status <> 'removed'
        ORDER BY a.id`,
    ).bind(JSON.stringify(LIVE_STATUSES), ...binds(s)).all<{ id: number; uid: string; live: number }>()).results ?? [];
    // The team's total counts every run of its agents, a removed agent's included, as admission's `scope_busy` does.
    const total = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM agent_task_runs r JOIN team_agents a ON a.id = r.agent_id
        WHERE a.scope_kind = ? AND IFNULL(a.company_id, 0) = ? AND IFNULL(a.project_id, 0) = ?
          AND r.status IN (SELECT value FROM json_each(?))`,
    ).bind(...binds(s), JSON.stringify(LIVE_STATUSES)).first<{ n: number }>();
    const reserved = await reservedByAgent(env, s);
    return {
      runs_now: Number(total?.n ?? 0),
      next_blocked: await nextBlocked(env, s, by),
      agents: agents.map((a) => ({ uid: a.uid, runs_now: Number(a.live), reserved_microusd: reserved ? reserved.get(Number(a.id)) ?? 0 : null })),
    };
  } catch {
    return null;
  }
}

export type CeilingTeam = {
  scope_kind: 'company' | 'project'; scope_id: number; scope_name: string | null;
  times: number; days: number; last_day: string; ceiling: number | null;
};

/** Teams that ran at HQ's elastic ceiling in the last `CEILING_DAYS` UTC days, most often first; null when unreadable. */
export async function elasticCeilingTeams(env: Env, now = new Date()): Promise<{ days: number; teams: CeilingTeam[] } | null> {
  try {
    const r = await env.DB.prepare(
      `SELECT d.scope_kind, d.scope_id, SUM(d.times_at_ceiling) AS times, COUNT(*) AS days, MAX(d.day_key) AS last_day,
              (SELECT x.ceiling FROM agent_elastic_ceiling_days x WHERE x.scope_kind = d.scope_kind AND x.scope_id = d.scope_id
                ORDER BY x.day_key DESC LIMIT 1) AS ceiling,
              CASE WHEN d.scope_kind = 'company' THEN cp.company_name ELSE p.name END AS scope_name
         FROM agent_elastic_ceiling_days d
         LEFT JOIN company_profiles cp ON d.scope_kind = 'company' AND cp.id = d.scope_id
         LEFT JOIN projects p ON d.scope_kind = 'project' AND p.id = d.scope_id
        WHERE d.times_at_ceiling > 0 AND d.day_key >= ?
        GROUP BY d.scope_kind, d.scope_id
        ORDER BY times DESC, last_day DESC, d.scope_kind, d.scope_id
        LIMIT 100`,
    ).bind(new Date(now.getTime() - (CEILING_DAYS - 1) * 86_400_000).toISOString().slice(0, 10)).all<{ scope_kind: 'company' | 'project'; scope_id: number; times: number; days: number; last_day: string; ceiling: number | null; scope_name: string | null }>();
    return {
      days: CEILING_DAYS,
      teams: (r.results ?? []).map((x) => ({
        scope_kind: x.scope_kind, scope_id: Number(x.scope_id), scope_name: x.scope_name ?? null,
        times: Number(x.times), days: Number(x.days), last_day: x.last_day, ceiling: x.ceiling == null ? null : Number(x.ceiling),
      })),
    };
  } catch {
    return null;
  }
}
