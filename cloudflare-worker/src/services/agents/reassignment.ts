/**
 * D10630 part 2 (#10630) — handing an agent, and the work it holds, to a new sponsor.
 *
 * An agent runs on its sponsor's authority and tokens, so the new sponsor accepts before either moves:
 *
 *   impact    what a change would touch: read only, for a manager or the person asked
 *   request   a manager names the new sponsor; the agent pauses (`handoff`) and stays with its present sponsor
 *   accept    only the person asked, with their own monthly cap; sponsor, cap and revision change together
 *   decline   only the person asked, with a reason; the agent stays paused
 *   cancel    a manager; the agent resumes if the request was what paused it
 *
 * ONE REVISION, ONE WINNER. A request names the `assignment_revision` it was made against and every write checks it in
 * its own statement, so two leads, two tabs, or a direct sponsor change in between leave one outcome and one refusal.
 * The new sponsor's access is read before the write, and the write also requires that their `agent_authz_revisions`
 * row has not moved since: a seat or role lost in between refuses the accept.
 *
 * A RUN KEEPS ITS PAYER. One still going when the sponsor changes ends (`sponsor_changed`) in the same batch and its
 * task opens again, so a retry never charges the new sponsor for work begun on the old one's tokens.
 *
 * WHAT DOES NOT MOVE. A hold already taken stays with the person it was taken from. Tools on the old sponsor's own
 * servers are dropped. The old sponsor's drafts, sessions and private notes are not copied or named here. A proposal
 * made for the old sponsor can be discarded, never approved (`agentProposalStale`, `services/railProposals.ts`).
 */
import type { Env, User } from '../../types';
import { newUid } from '../../routes/_t13t14t15_helpers';
import { sponsorRefusal, type SponsorRefusal } from './sponsor';
import { closedProjects, monthSpend, onTeam, scopeOfAgent, type AgentRow, type Scope } from './teams';
import { sessionSchedule, sessionTaskProject, type SessionRow } from './sessions';

export const HANDOFF_PAUSE = 'handoff';
export const IMPACT_TASKS_MAX = 200;
export type Assigned = AgentRow & { assignment_revision: number };
export type Refused = { ok: false; status: number; code: string; message: string };
export type ReassignmentRow = {
  id: number; uid: string; agent_id: number; base_revision: number; from_user_id: number; to_user_id: number;
  requested_by: number; reason: string; tools_dropped: number; was_active: number; status: string;
  accepted_cap_microusd: number | null; decline_reason: string | null; decided_at: string | null; created_at: string;
};
type TokensLeft = (env: Env, userId: number) => Promise<boolean | null>;

const no = (status: number, code: string, message: string): Refused => ({ ok: false, status, code, message });
const refusedBy = (r: SponsorRefusal): Refused => ({ ok: false, ...r });
const SUPPORT = () => no(403, 'support_read_only', 'A support session can read this request and cannot answer it.');
const STALE = () => no(409, 'revision_stale', 'This agent changed hands since you opened it. Reload it and try again.');
const NOT_FOUND = () => no(404, 'not_found', 'There is no such request.');

export const grantCount = (a: Pick<AgentRow, 'tool_grants_json'>): number => {
  try { const g = JSON.parse(a.tool_grants_json || '[]'); return Array.isArray(g) ? g.length : 0; } catch { return 0; }
};
const freshAgent = (env: Env, id: number) => env.DB.prepare('SELECT * FROM team_agents WHERE id = ?').bind(id).first<Assigned>();
const rowByUid = (env: Env, uid: string) => env.DB.prepare('SELECT * FROM agent_reassignments WHERE uid = ?').bind(uid).first<ReassignmentRow>();
export const openRequest = (env: Env, agentId: number) =>
  env.DB.prepare("SELECT * FROM agent_reassignments WHERE agent_id = ? AND status = 'pending'").bind(agentId).first<ReassignmentRow>();
const authzRevision = async (env: Env, userId: number) =>
  Number((await env.DB.prepare('SELECT revision FROM agent_authz_revisions WHERE member_id = ?').bind(userId).first<{ revision: number }>())?.revision ?? 1);

/**
 * For the batch that changes `agentId`'s sponsor: its unfinished runs end and their tasks open again, the column with
 * them as `moveTask` does. They act only once the agent is with `to.sponsor` at `to.revision` and, for an accept, only when
 * the request carries this batch's `to.decision`: a change that lost ends nothing. The last statement returns the runs
 * it ended, for `forgetRuns`.
 */
export function endRunsStatements(env: Env, agentId: number, to: { sponsor: number; revision: number; decision: string | null }): D1PreparedStatement[] {
  const won = [agentId, to.sponsor, to.revision, to.decision, to.decision] as const;
  return [
    env.DB.prepare(
      `UPDATE scope_tasks SET status = 'open', board_column = CASE WHEN board_column IS NULL THEN NULL ELSE 'ready' END,
              close_reason = NULL, blocked_reason = NULL, updated_at = CURRENT_TIMESTAMP
        WHERE status = 'in_progress' AND id IN (SELECT task_id FROM agent_task_runs WHERE agent_id = ? AND status IN ('admitted', 'running'))
          AND EXISTS (SELECT 1 FROM team_agents a WHERE a.id = ? AND a.sponsor_user_id = ? AND a.assignment_revision = ?)
          AND (? IS NULL OR EXISTS (SELECT 1 FROM agent_reassignments x WHERE x.decision_uid = ? AND x.status = 'accepted'))`,
    ).bind(agentId, ...won),
    env.DB.prepare(
      `UPDATE agent_task_runs SET status = 'cancelled', refusal = 'sponsor_changed', ended_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP,
              steps_json = json_insert(steps_json, '$[#]', json_object('name', COALESCE(step, 'load'), 'at', CURRENT_TIMESTAMP, 'status', 'refused', 'summary', 'The agent’s sponsor changed.'))
        WHERE agent_id = ? AND status IN ('admitted', 'running')
          AND EXISTS (SELECT 1 FROM team_agents a WHERE a.id = ? AND a.sponsor_user_id = ? AND a.assignment_revision = ?)
          AND (? IS NULL OR EXISTS (SELECT 1 FROM agent_reassignments x WHERE x.decision_uid = ? AND x.status = 'accepted'))
        RETURNING uid`,
    ).bind(agentId, ...won),
  ];
}
/** The ended runs leave the live board, and any compute job of theirs stops. Best effort: the runs have ended either way. */
export async function forgetRuns(env: Env, a: AgentRow, ended: D1Result | undefined): Promise<void> {
  for (const { uid } of (ended?.results ?? []) as { uid: string }[]) {
    try {
      const { scopeOfRow } = await import('../../agents/engine');
      await (await import('../../agents/doRuntime')).trackRun(env, scopeOfRow(a), { run_uid: uid, agent_id: a.id, task_id: 0, status: 'cancelled' });
      await (await import('./computeBridge')).cancelComputeRun(env, uid);
    } catch { console.warn('[agents] sponsor_change_run_cleanup_failed'); }
  }
}

/** The agent's active schedule: every slot is paid work the new sponsor takes on. The project is a company session's record's. */
async function scheduleOf(env: Env, a: Assigned): Promise<{ row: SessionRow; project: number | null }[]> {
  const rows = (await env.DB.prepare("SELECT * FROM agent_duties WHERE agent_id = ? AND status = 'active' ORDER BY id").bind(a.id).all<SessionRow>()).results ?? [];
  return Promise.all(rows.map(async (row) => ({ row, project: await sessionTaskProject(env, row, { kind: a.scope_kind }) })));
}

/**
 * What a change of sponsor touches. Every open task the agent holds pauses with it; one with an undecided proposal
 * also needs a new approval, and one being worked on has its run ended. The active schedule goes on for the new sponsor.
 * `viewer` never learns the title of a task or a schedule about a project they cannot open: those are counted in
 * `hidden` and `duties_hidden`. `to` marks the work about a project the new sponsor cannot open.
 */
export async function impactOf(env: Env, a: Assigned, viewer: User, to: User | null) {
  const [tasks, approvals, held, schedule, spend] = await Promise.all([
    env.DB.prepare(
      `SELECT t.uid, t.title, t.status, t.context_project_id,
              EXISTS (SELECT 1 FROM ai_rail_proposals p WHERE p.agent_id = t.assignee_agent_id AND p.task_id = t.id AND p.status = 'proposed') AS waiting,
              EXISTS (SELECT 1 FROM agent_task_runs r WHERE r.agent_id = t.assignee_agent_id AND r.task_id = t.id AND r.status IN ('admitted', 'running')) AS running
         FROM scope_tasks t
        WHERE t.assignee_kind = 'agent' AND t.assignee_agent_id = ? AND t.status NOT IN ('done', 'cancelled')
        ORDER BY t.id LIMIT ?`,
    ).bind(a.id, IMPACT_TASKS_MAX + 1).all<{ uid: string; title: string; status: string; context_project_id: number | null; waiting: number; running: number }>(),
    env.DB.prepare("SELECT COUNT(*) AS n FROM ai_rail_proposals WHERE agent_id = ? AND status = 'proposed'").bind(a.id).first<{ n: number }>(),
    env.DB.prepare(
      `SELECT u.uid, u.name, SUM(h.included_microusd + h.topup_microusd) AS held
         FROM ai_budget_reservations h JOIN agent_task_runs r ON r.uid = h.execution_id JOIN users u ON u.id = h.user_id
        WHERE r.agent_id = ? AND h.status IN ('pending', 'review') GROUP BY h.user_id ORDER BY h.user_id`,
    ).bind(a.id).all<{ uid: string; name: string; held: number }>(),
    scheduleOf(env, a),
    monthSpend(env, a.id),
  ]);
  const all = tasks.results ?? [];
  const rows = all.slice(0, IMPACT_TASKS_MAX);
  const about = [...rows.map((t) => t.context_project_id), ...schedule.map((d) => d.project)];
  const hidden = await closedProjects(env, viewer, about);
  const closedToNew = to ? await closedProjects(env, to, about) : new Set<number>();
  const shown = rows.filter((t) => t.context_project_id == null || !hidden.has(t.context_project_id));
  const duties = schedule.filter((d) => d.project == null || !hidden.has(d.project));
  const opens = (project: number | null) => (to ? project == null || !closedToNew.has(project) : null);
  return {
    revision: a.assignment_revision,
    tasks: shown.map((t) => ({
      uid: t.uid, title: t.title, status: t.status, effect: t.waiting ? 'approval_stale' : t.running ? 'run_ends' : 'pauses',
      new_sponsor_can_open: opens(t.context_project_id),
    })),
    hidden: rows.length - shown.length,
    more: all.length > IMPACT_TASKS_MAX,
    duties: duties.map(({ row, project }) => {
      const at = sessionSchedule(row);
      return {
        uid: row.uid, title: row.title, cadence: at.cadence, weekday: at.weekday, day_of_month: at.day_of_month, time: at.local_time, zone: at.zone,
        next_due_at: row.next_due_at, new_sponsor_can_open: opens(project),
      };
    }),
    duties_hidden: schedule.length - duties.length,
    approvals_open: Number(approvals?.n ?? 0),
    held: (held.results ?? []).map((h) => ({ payer: { uid: h.uid, name: h.name }, held_microusd: Number(h.held) })),
    // Counted against the cap the new sponsor accepts. Unreadable is `{ available: false }`, never 0.
    month_spend: spend,
    tools_dropped: grantCount(a),
    not_shared: ['drafts', 'sessions', 'private_notes'],
  };
}

/** A manager asks `to` to sponsor the agent. The caller has checked that the user manages `s`. */
export async function requestReassignment(env: Env, a: Assigned, s: Scope, by: User, to: User,
  o: { revision: number; reason: string; dropTools: boolean }, tokensLeft?: TokensLeft): Promise<{ ok: true; row: ReassignmentRow } | Refused> {
  if (a.source === 'mcp_client') return no(409, 'outside_assistant', 'Connect the outside assistant again as its new sponsor. Its current connection cannot be transferred.');
  if (a.assignment_revision !== o.revision) return STALE();
  if (to.id === a.sponsor_user_id) return no(409, 'same_sponsor', 'That person already sponsors this agent.');
  const refusal = await sponsorRefusal(env, s, to, tokensLeft);
  if (refusal) return refusedBy(refusal);
  const tools = grantCount(a);
  if (tools && !o.dropTools) {
    return no(422, 'sponsor_tools', `This agent reads through ${tools === 1 ? 'a tool' : `${tools} tools`} on its present sponsor’s own servers. Confirm that the new sponsor starts without ${tools === 1 ? 'it' : 'them'}.`);
  }
  const uid = newUid();
  const mine = "EXISTS (SELECT 1 FROM agent_reassignments x WHERE x.uid = ? AND x.status = 'pending' AND x.was_active = 1)";
  const done = await env.DB.batch([
    // A request the agent has moved past can never be accepted: it makes way for this one.
    env.DB.prepare(
      `UPDATE agent_reassignments SET status = 'superseded', decided_at = CURRENT_TIMESTAMP
        WHERE agent_id = ? AND status = 'pending' AND base_revision <> (SELECT assignment_revision FROM team_agents WHERE id = agent_id)`,
    ).bind(a.id),
    env.DB.prepare(
      `INSERT INTO agent_reassignments (uid, agent_id, base_revision, from_user_id, to_user_id, requested_by, reason, tools_dropped, was_active)
       SELECT ?, a.id, a.assignment_revision, a.sponsor_user_id, ?, ?, ?, ?, a.status = 'active' FROM team_agents a
        WHERE a.id = ? AND a.assignment_revision = ? AND a.status <> 'removed'
       ON CONFLICT DO NOTHING`,
    ).bind(uid, to.id, by.id, o.reason, tools, a.id, o.revision),
    env.DB.prepare(
      `UPDATE team_agents SET status = 'paused', paused_reason = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'active' AND ${mine}`,
    ).bind(HANDOFF_PAUSE, a.id, uid),
    env.DB.prepare(
      `INSERT INTO team_agent_events (agent_id, actor_user_id, kind, detail_json) SELECT ?, ?, 'paused', ? WHERE ${mine}`,
    ).bind(a.id, by.id, JSON.stringify({ reason: HANDOFF_PAUSE, reassignment: uid }), uid),
  ]);
  if (!done[1]?.meta?.changes) {
    const now = await freshAgent(env, a.id);
    return !now || now.status === 'removed' || now.assignment_revision !== o.revision
      ? STALE() : no(409, 'handoff_open', 'This agent is already waiting for someone to accept it. Cancel that request first.');
  }
  return { ok: true, row: (await rowByUid(env, uid))! };
}

/** The person asked, still on the team, their request and its agent; anyone else is told there is no such request. */
export async function askedOf(env: Env, user: User, uid: string): Promise<{ ok: true; row: ReassignmentRow; agent: Assigned; scope: Scope } | Refused> {
  const row = await rowByUid(env, uid);
  if (!row || row.to_user_id !== user.id) return NOT_FOUND();
  const agent = await freshAgent(env, row.agent_id);
  const scope = agent && await scopeOfAgent(env, agent);
  if (!agent || !scope || !(await onTeam(env, scope, user.id))) return NOT_FOUND();
  return { ok: true, row, agent, scope };
}
const notOpen = (r: ReassignmentRow | null) => no(409, 'not_open', `This request is no longer open${r?.status === 'accepted' ? ': it was accepted' : r?.status === 'cancelled' ? ': it was cancelled' : ''}.`);

/** The requests waiting for this person, on teams they are still on. */
export async function waitingFor(env: Env, user: User) {
  const rows = (await env.DB.prepare(
    `SELECT x.* FROM agent_reassignments x JOIN team_agents a ON a.id = x.agent_id
      WHERE x.to_user_id = ? AND x.status = 'pending' AND a.status <> 'removed' AND a.assignment_revision = x.base_revision ORDER BY x.id LIMIT 50`,
  ).bind(user.id).all<ReassignmentRow>()).results ?? [];
  const out = [];
  for (const r of rows) { const got = await askedOf(env, user, r.uid); if (got.ok) out.push(got); }
  return out;
}

/** The person asked accepts, with the monthly cap they agree to pay: at most the agent's present one. */
export async function acceptReassignment(env: Env, user: User, uid: string, o: { revision: number; cap: number }, tokensLeft?: TokensLeft): Promise<{ ok: true; row: ReassignmentRow } | Refused> {
  const got = await askedOf(env, user, uid);
  if (!got.ok) return got;
  const { row, agent, scope } = got;
  if (row.status !== 'pending') return notOpen(row);
  if (row.base_revision !== o.revision || agent.assignment_revision !== o.revision || agent.status === 'removed') return STALE();
  if (o.cap > agent.monthly_cap_microusd) return no(422, 'cap_above_agent', 'Accept a monthly cap at or below the agent’s present one. A higher cap is set on the agent afterwards.');
  if (grantCount(agent) > row.tools_dropped) return no(409, 'tools_changed', 'The agent was given another tool since this was asked. Ask for a new request.');
  const authz = await authzRevision(env, user.id);
  const refusal = await sponsorRefusal(env, scope, user, tokensLeft);
  if (refusal) return refusedBy(refusal);
  const decision = newUid();
  const mine = "EXISTS (SELECT 1 FROM agent_reassignments x WHERE x.uid = ? AND x.decision_uid = ? AND x.status = 'accepted')";
  const names = (await env.DB.prepare('SELECT uid, name FROM users WHERE id = ?').bind(row.from_user_id).first<{ uid: string; name: string }>()) ?? null;
  const resumes = agent.status === 'paused' && (agent.paused_reason === HANDOFF_PAUSE || agent.paused_reason === 'sponsor_left');
  const event = (kind: string, detail: unknown) => env.DB.prepare(
    `INSERT INTO team_agent_events (agent_id, actor_user_id, kind, detail_json) SELECT ?, ?, ?, ? WHERE ${mine}`,
  ).bind(agent.id, user.id, kind, JSON.stringify(detail), uid, decision);
  const done = await env.DB.batch([
    env.DB.prepare(
      `UPDATE agent_reassignments SET status = 'accepted', accepted_cap_microusd = ?, decision_uid = ?, decided_at = CURRENT_TIMESTAMP
        WHERE uid = ? AND status = 'pending' AND to_user_id = ? AND base_revision = ?
          AND EXISTS (SELECT 1 FROM team_agents a WHERE a.id = agent_id AND a.assignment_revision = base_revision
                         AND a.paused_reason IS ? AND a.monthly_cap_microusd >= ? AND a.tool_grants_json IS ?)
          AND COALESCE((SELECT revision FROM agent_authz_revisions WHERE member_id = to_user_id), 1) = ?`,
    ).bind(o.cap, decision, uid, user.id, o.revision, agent.paused_reason, o.cap, agent.tool_grants_json, authz),
    env.DB.prepare(
      `UPDATE team_agents SET sponsor_user_id = ?, monthly_cap_microusd = ?, tool_grants_json = '[]',
              status = CASE WHEN ? = 1 THEN 'active' ELSE status END, paused_reason = CASE WHEN ? = 1 THEN NULL ELSE paused_reason END,
              updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND assignment_revision = ? AND ${mine}`,
    ).bind(user.id, o.cap, resumes ? 1 : 0, resumes ? 1 : 0, agent.id, o.revision, uid, decision),
    ...endRunsStatements(env, agent.id, { sponsor: user.id, revision: o.revision + 1, decision }),
    event('sponsor_changed', { from: names, to: { uid: user.uid, name: user.name }, reason: row.reason, reassignment: uid, ...(row.tools_dropped ? { tools_dropped: row.tools_dropped } : {}) }),
    ...(o.cap === agent.monthly_cap_microusd ? [] : [event('cap_changed', { from_microusd: agent.monthly_cap_microusd, to_microusd: o.cap })]),
    ...(resumes ? [event('resumed', { reason: 'sponsor_changed' })] : []),
  ]);
  if (!done[0]?.meta?.changes) {
    const now = await rowByUid(env, uid);
    return now?.status === 'pending' ? STALE() : notOpen(now);
  }
  await forgetRuns(env, agent, done[3]);
  return { ok: true, row: (await rowByUid(env, uid))! };
}

/** The person asked says no. The agent stays paused with its present sponsor. */
export async function declineReassignment(env: Env, user: User, uid: string, reason: string): Promise<{ ok: true; row: ReassignmentRow } | Refused> {
  const got = await askedOf(env, user, uid);
  if (!got.ok) return got;
  if (user.support_session) return SUPPORT();
  const u = await env.DB.prepare(
    "UPDATE agent_reassignments SET status = 'declined', decline_reason = ?, decided_at = CURRENT_TIMESTAMP WHERE uid = ? AND to_user_id = ? AND status = 'pending'",
  ).bind(reason, uid, user.id).run();
  const now = await rowByUid(env, uid);
  return u.meta?.changes ? { ok: true, row: now! } : notOpen(now);
}

/** A manager withdraws the open request. The agent resumes only if the request paused it and nothing else has since. */
export async function cancelReassignment(env: Env, a: Assigned, by: User): Promise<{ ok: true; row: ReassignmentRow } | Refused> {
  const open = await openRequest(env, a.id);
  if (!open) return no(409, 'not_open', 'No one is being asked to take this agent.');
  const decision = newUid();
  const mine = "EXISTS (SELECT 1 FROM agent_reassignments x WHERE x.uid = ? AND x.decision_uid = ? AND x.was_active = 1)";
  const paused = 'EXISTS (SELECT 1 FROM team_agents a WHERE a.id = ? AND a.status = \'paused\' AND a.paused_reason = ?)';
  const done = await env.DB.batch([
    env.DB.prepare("UPDATE agent_reassignments SET status = 'cancelled', decision_uid = ?, decided_at = CURRENT_TIMESTAMP WHERE uid = ? AND status = 'pending'")
      .bind(decision, open.uid),
    env.DB.prepare(`INSERT INTO team_agent_events (agent_id, actor_user_id, kind, detail_json) SELECT ?, ?, 'resumed', ? WHERE ${mine} AND ${paused}`)
      .bind(a.id, by.id, JSON.stringify({ reason: 'handoff_cancelled', reassignment: open.uid }), open.uid, decision, a.id, HANDOFF_PAUSE),
    env.DB.prepare(`UPDATE team_agents SET status = 'active', paused_reason = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'paused' AND paused_reason = ? AND ${mine}`)
      .bind(a.id, HANDOFF_PAUSE, open.uid, decision),
  ]);
  const now = await rowByUid(env, open.uid);
  return done[0]?.meta?.changes ? { ok: true, row: now! } : notOpen(now);
}
