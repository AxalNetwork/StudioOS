/**
 * D1496 part 3 (#3843, of #3727) — the approvals queue: every proposal a team
 * agent made, in its scope, for a person to decide once.
 *
 * An agent's proposal is an `ai_rail_proposals` row with `agent_id`, under its
 * sponsor's `user_id` (part 2). The queue reads those rows by the agent's
 * scope, never by the caller's `user_id`, so the whole team sees what its
 * agents wait on. The member route (`/api/ai/rail/proposals`) is unchanged:
 * it binds `user_id`, so an agent's proposal shows there only to its sponsor.
 *
 * WHO DECIDES. The scope's manager (`canManage`, part 1's gate) or the
 * agent's sponsor. The press goes through `decideRailAs`, the one decide the
 * member route also uses: once only, atomically, the never-fill check, and
 * `decided_by_user_id`. A `proposal_decided` event follows.
 *
 * A proposal asked for in a team room (#9283) is decided by the one person
 * named there, checked in `decideRailAs` for both routes.
 *
 * NEVER AN EMAIL, NEVER A NUMERIC USER ID: a person is `{ uid, name }`. A
 * cost or a count that cannot be read is `{ available: false }`, never 0.
 *
 * D9602 PART 3. A company agent's proposal from a run of a task about a project
 * is for the people who can open that project, as the run is (part 2): it is
 * closed by the project the run was admitted about or the one its task is about
 * now. Closed means left out of the list and the count, and 404 `not_found` on
 * a read or a press. A project agent's proposals are not touched: its scope is
 * the project, and TM1e's include=projects rule stands.
 */
import type { Env, User } from '../../types';
import { chargedFor } from './agentRun';
import { disclaimerKeyForRole } from './disclaimers';
import { moduleOf } from './catalogue';
import { personaDto, personaOf } from './personas';
import { SUPPORT_REFUSAL, askedInRoom, roomDecisionRefusal } from '../teamRoomRequests';
import { NeverFillRefusal, agentProposalStale, STALE_WORDS, decideRailAs, type RailDecision, type RailProposal, type RailProposalStatus } from '../railProposals';
import { canManage, canRead, closedProjects, logEvent, scopeCols, scopeOfAgent, type AgentRow, type Scope, type Spend } from './teams';

export const QUEUE_PAGE = 25;
export const QUEUE_STATUSES: readonly RailProposalStatus[] = ['proposed', 'accepted', 'edited', 'discarded', 'withdrawn'];
const HEADLINE_MAX = 120;

type Person = { uid: string; name: string };

export type QueueItem = {
  uid: string;
  disclaimer_key?: string;
  kind: string;
  option: string;
  module: string | null;
  headline: string;
  payload: Record<string, unknown>;
  status: RailProposalStatus;
  can_decide: boolean;
  /** #9283 part 2: asked for in a team room and this reader is not the person named to decide it: who is, or null when that account is gone. */
  approver?: Person | null;
  // D4117: who the agent is (its persona); no job title reaches the client.
  agent: { uid: string; role_key: string; persona: ReturnType<typeof personaDto> | null; first_name: string | null; last_name: string | null };
  sponsor: Person | null;
  cost: Spend;
  created_at: string;
  decided_by: Person | null;
  decided_at: string | null;
};

type QueueRow = {
  id: number; uid: string; user_id: number; kind: string; rail_option: string; record_ref: string | null;
  payload_json: string; decided_payload_json: string | null; status: RailProposalStatus; created_at: string; decided_at: string | null;
  usage_log_id: number | null; agent_id: number;
  agent_uid: string; role_key: string; persona_key: string | null; first_name: string | null; last_name: string | null; sponsor_user_id: number;
  scope_kind: 'company' | 'project'; company_id: number | null; project_id: number | null;
  sponsor_uid: string | null; sponsor_name: string | null; decider_uid: string | null; decider_name: string | null;
  module: string | null; run_usage_log_id: number | null;
};


const parse = (s: string | null): Record<string, unknown> | null => {
  if (!s) return null;
  try { const v = JSON.parse(s); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; }
};

/** A line a person can scan: the payload's own headline, else its text's first line. */
export function headlineOf(payload: Record<string, unknown>): string {
  const own = typeof payload.headline === 'string' ? payload.headline : typeof payload.title === 'string' ? payload.title : null;
  const text = own ?? (typeof payload.text === 'string' ? payload.text : typeof payload.value === 'string' ? payload.value : '');
  const line = text.split('\n').map((l) => l.replace(/^[#>*\-\s]+/, '').trim()).find(Boolean) ?? '';
  if (!line) return 'A proposal';
  return line.length > HEADLINE_MAX ? `${line.slice(0, HEADLINE_MAX - 1)}…` : line;
}

async function toItem(env: Env, r: QueueRow, mayDecide = false): Promise<QueueItem> {
  const payload = (r.status === 'edited' ? parse(r.decided_payload_json) : null) ?? parse(r.payload_json) ?? {};
  return {
    uid: r.uid,
    ...(disclaimerKeyForRole(r.role_key) ? { disclaimer_key: disclaimerKeyForRole(r.role_key) } : {}),
    kind: r.kind,
    option: r.rail_option,
    module: r.module ?? null,
    headline: headlineOf(parse(r.payload_json) ?? {}),
    payload,
    status: r.status,
    can_decide: r.status === 'proposed' && mayDecide,
    agent: { uid: r.agent_uid, role_key: r.role_key, persona: (() => { const p = personaOf(r.persona_key); return p ? personaDto(p) : null; })(), first_name: r.first_name, last_name: r.last_name },
    sponsor: r.sponsor_uid ? { uid: r.sponsor_uid, name: r.sponsor_name ?? '' } : null,
    cost: await chargedFor(env, r.run_usage_log_id ?? r.usage_log_id ?? null),
    created_at: r.created_at,
    decided_by: r.decider_uid ? { uid: r.decider_uid, name: r.decider_name ?? '' } : null,
    decided_at: r.decided_at,
  };
}

/** The item as this reader may act on it: a room's proposal is offered only to the person named there (`discard` alone may be open to others). */
async function itemFor(env: Env, r: QueueRow, user: User, mayDecide: boolean): Promise<QueueItem> {
  const named = r.status === 'proposed' && mayDecide ? await roomDecisionRefusal(env, r.uid, user.id, 'discard') : null;
  return { ...(await toItem(env, r, mayDecide && !named)), ...(named ? { approver: named.approver } : {}) };
}

export type QueueFilter = { role?: string | null; module?: string | null; option?: string | null; status?: RailProposalStatus | null; cursor?: number | null; includeProjects?: boolean };

/**
 * The scope's own agents' proposals, newest first. `includeProjects` (a
 * company's editors only, the caller checks) adds the agents of the projects
 * inside the company (owner authority rule, #3697).
 */
// The scope filter (written out in each statement, so the SQL guard reads it whole) binds five values:
// kind, company, project, then (include flag, company) for the projects inside it.

function scopeBinds(s: Scope, includeProjects: boolean): (string | number)[] {
  const [companyId, projectId] = scopeCols(s);
  return [s.kind, companyId ?? 0, projectId ?? 0, includeProjects && s.kind === 'company' ? 1 : 0, s.kind === 'company' ? s.id : 0];
}

// D9602 part 3: a proposal names its task (`task_id`) and its run (`run_key` is `agent:<run uid>`) from the moment it
// is written, so the projects that close it are read through those, never through the run's later `proposal_uid`.
// Both statements below write that join out in full.
// D9602 part 8: a handoff's own proposal is keyed `agent:ho-<run uid>` (`handoffs.ts` `proposeHandoff`), naming the run
// that asked for the handoff, so the run is read past the `ho-` too (the `CASE` in each join below). Without it the rule found such a proposal by its
// task alone, and a run about a project whose task is about none left it open to the whole company.
type ProposalProjects = { task_project: number | null; run_project: number | null };

/**
 * D9602 part 3: the projects, among those this company's agents' proposals were made about (their run's project or
 * their task's project now), that `user` cannot open, as a JSON list for `json_each`. A project scope has no company
 * agents: `[]`.
 */
async function closedProposalProjects(env: Env, s: Scope, user: User): Promise<string> {
  if (s.kind !== 'company') return '[]';
  const rows = (await env.DB.prepare(
    `SELECT DISTINCT t.context_project_id AS task_project, r.context_project_id AS run_project
       FROM ai_rail_proposals p
       JOIN team_agents a ON a.id = p.agent_id
       LEFT JOIN scope_tasks t ON t.id = p.task_id
       LEFT JOIN agent_task_runs r ON substr(p.run_key, 1, 6) = 'agent:' AND r.uid = CASE WHEN substr(p.run_key, 7, 3) = 'ho-' THEN substr(p.run_key, 10) ELSE substr(p.run_key, 7) END
      WHERE a.scope_kind = 'company' AND a.company_id = ?
        AND (t.context_project_id IS NOT NULL OR r.context_project_id IS NOT NULL)`,
  ).bind(s.id).all<ProposalProjects>()).results ?? [];
  if (!rows.length) return '[]';
  return JSON.stringify([...await closedProjects(env, user, rows.flatMap((r) => [r.task_project, r.run_project]))]);
}

/** D9602 part 3: one proposal is closed to `user` when it is a company agent's and its run's or its task's project is one they cannot open. */
async function closedProposal(env: Env, r: QueueRow, user: User): Promise<boolean> {
  if (r.scope_kind !== 'company') return false;
  const row = await env.DB.prepare(
    `SELECT t.context_project_id AS task_project, r.context_project_id AS run_project
       FROM ai_rail_proposals p
       LEFT JOIN scope_tasks t ON t.id = p.task_id
       LEFT JOIN agent_task_runs r ON substr(p.run_key, 1, 6) = 'agent:' AND r.uid = CASE WHEN substr(p.run_key, 7, 3) = 'ho-' THEN substr(p.run_key, 10) ELSE substr(p.run_key, 7) END
      WHERE p.uid = ?`,
  ).bind(r.uid).first<ProposalProjects>();
  if (!row || (row.task_project == null && row.run_project == null)) return false;
  return (await closedProjects(env, user, [row.task_project, row.run_project])).size > 0;
}

export async function queueList(env: Env, s: Scope, f: QueueFilter, user: User): Promise<{ items: QueueItem[]; next_cursor: string | null }> {
  const role = f.role || null; const option = f.option || null; const status = f.status || null; const module = f.module || null;
  const cursor = f.cursor ?? null;
  const closed = await closedProposalProjects(env, s, user);
  const r = await env.DB.prepare(
    `SELECT p.id, p.uid, p.user_id, p.kind, p.rail_option, p.record_ref, p.payload_json, p.decided_payload_json, p.status,
         p.created_at, p.decided_at, p.usage_log_id, p.agent_id,
         a.uid AS agent_uid, a.role_key, a.persona_key, a.first_name, a.last_name, a.sponsor_user_id, a.scope_kind, a.company_id, a.project_id,
         su.uid AS sponsor_uid, su.name AS sponsor_name, du.uid AS decider_uid, du.name AS decider_name,
         (SELECT json_extract(e.detail_json, '$.module') FROM team_agent_events e
           WHERE e.agent_id = p.agent_id AND e.proposal_uid = p.uid AND e.kind = 'run' ORDER BY e.id LIMIT 1) AS module,
         (SELECT e.usage_log_id FROM team_agent_events e
           WHERE e.agent_id = p.agent_id AND e.proposal_uid = p.uid AND e.kind = 'run' ORDER BY e.id LIMIT 1) AS run_usage_log_id
    FROM ai_rail_proposals p
    JOIN team_agents a ON a.id = p.agent_id
    LEFT JOIN users su ON su.id = a.sponsor_user_id
    LEFT JOIN users du ON du.id = p.decided_by_user_id
      WHERE p.agent_id IS NOT NULL AND ((a.scope_kind = ? AND IFNULL(a.company_id, 0) = ? AND IFNULL(a.project_id, 0) = ?)
         OR (? = 1 AND a.scope_kind = 'project' AND a.project_id IN (SELECT id FROM projects WHERE company_id = ?)))
        AND (? IS NULL OR a.role_key = ?)
        AND (? IS NULL OR p.rail_option = ?)
        AND (? IS NULL OR p.status = ?)
        AND (? IS NULL OR (SELECT json_extract(e.detail_json, '$.module') FROM team_agent_events e
                            WHERE e.agent_id = p.agent_id AND e.proposal_uid = p.uid AND e.kind = 'run' ORDER BY e.id LIMIT 1) = ?)
        AND (? IS NULL OR p.id < ?)
        AND (a.scope_kind <> 'company' OR (
              NOT EXISTS (SELECT 1 FROM scope_tasks t WHERE t.id = p.task_id AND t.context_project_id IN (SELECT value FROM json_each(?)))
          AND NOT EXISTS (SELECT 1 FROM agent_task_runs r WHERE substr(p.run_key, 1, 6) = 'agent:' AND r.uid = CASE WHEN substr(p.run_key, 7, 3) = 'ho-' THEN substr(p.run_key, 10) ELSE substr(p.run_key, 7) END
                            AND r.context_project_id IN (SELECT value FROM json_each(?)))))
      ORDER BY p.id DESC LIMIT ?`,
  ).bind(...scopeBinds(s, !!f.includeProjects), role, role, option, option, status, status, module, module, cursor, cursor, closed, closed, QUEUE_PAGE + 1).all<QueueRow>();
  const rows = r.results ?? [];
  const page = rows.slice(0, QUEUE_PAGE);
  const items: QueueItem[] = [];
  // Permissions come from the same live gates as queueDecide, never a UID
  // inferred from the browser's sign-in cache. Cache by scope for this page.
  const grants = new Map<string, { read: boolean; manage: boolean }>();
  for (const row of page) {
    const key = `${row.scope_kind}:${row.company_id ?? ''}:${row.project_id ?? ''}`;
    let grant = grants.get(key);
    if (!grant) {
      const same = row.scope_kind === s.kind && (s.kind === 'company' ? row.company_id === s.id : row.project_id === s.id);
      const scope = same ? s : await scopeOfAgent(env, agentPart(row));
      const read = Boolean(scope && (same || await canRead(env, scope, user)));
      grant = { read, manage: Boolean(read && scope && await canManage(env, scope, user)) };
      grants.set(key, grant);
    }
    items.push(await itemFor(env, row, user, grant.read && (grant.manage || row.sponsor_user_id === user.id)));
  }
  return { items, next_cursor: rows.length > QUEUE_PAGE ? String(page[page.length - 1].id) : null };
}

/** The "Approvals [n]" badge and the Ask "[n] waiting" chip: the open ones under the same filter. Unreadable is never 0. */
export async function queueCount(env: Env, s: Scope, f: QueueFilter, user: User): Promise<{ available: false } | { available: true; value: number }> {
  try {
    const role = f.role || null; const option = f.option || null; const module = f.module || null;
    const closed = await closedProposalProjects(env, s, user);
    const row = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM ai_rail_proposals p JOIN team_agents a ON a.id = p.agent_id
        WHERE p.status = 'proposed' AND ((a.scope_kind = ? AND IFNULL(a.company_id, 0) = ? AND IFNULL(a.project_id, 0) = ?)
         OR (? = 1 AND a.scope_kind = 'project' AND a.project_id IN (SELECT id FROM projects WHERE company_id = ?)))
          AND (? IS NULL OR a.role_key = ?)
          AND (? IS NULL OR p.rail_option = ?)
          AND (? IS NULL OR (SELECT json_extract(e.detail_json, '$.module') FROM team_agent_events e
                              WHERE e.agent_id = p.agent_id AND e.proposal_uid = p.uid AND e.kind = 'run' ORDER BY e.id LIMIT 1) = ?)
          AND (a.scope_kind <> 'company' OR (
                NOT EXISTS (SELECT 1 FROM scope_tasks t WHERE t.id = p.task_id AND t.context_project_id IN (SELECT value FROM json_each(?)))
            AND NOT EXISTS (SELECT 1 FROM agent_task_runs r WHERE substr(p.run_key, 1, 6) = 'agent:' AND r.uid = CASE WHEN substr(p.run_key, 7, 3) = 'ho-' THEN substr(p.run_key, 10) ELSE substr(p.run_key, 7) END
                              AND r.context_project_id IN (SELECT value FROM json_each(?)))))`,
    ).bind(...scopeBinds(s, !!f.includeProjects), role, role, option, option, module, module, closed, closed).first<{ n: number }>();
    if (!row || row.n == null) return { available: false };
    return { available: true, value: Number(row.n) };
  } catch {
    return { available: false };
  }
}

async function rowByUid(env: Env, uid: string): Promise<QueueRow | null> {
  if (typeof uid !== 'string' || !uid || uid.length > 64) return null;
  return env.DB.prepare(`SELECT p.id, p.uid, p.user_id, p.kind, p.rail_option, p.record_ref, p.payload_json, p.decided_payload_json, p.status,
         p.created_at, p.decided_at, p.usage_log_id, p.agent_id,
         a.uid AS agent_uid, a.role_key, a.persona_key, a.first_name, a.last_name, a.sponsor_user_id, a.scope_kind, a.company_id, a.project_id,
         su.uid AS sponsor_uid, su.name AS sponsor_name, du.uid AS decider_uid, du.name AS decider_name,
         (SELECT json_extract(e.detail_json, '$.module') FROM team_agent_events e
           WHERE e.agent_id = p.agent_id AND e.proposal_uid = p.uid AND e.kind = 'run' ORDER BY e.id LIMIT 1) AS module,
         (SELECT e.usage_log_id FROM team_agent_events e
           WHERE e.agent_id = p.agent_id AND e.proposal_uid = p.uid AND e.kind = 'run' ORDER BY e.id LIMIT 1) AS run_usage_log_id
    FROM ai_rail_proposals p
    JOIN team_agents a ON a.id = p.agent_id
    LEFT JOIN users su ON su.id = a.sponsor_user_id
    LEFT JOIN users du ON du.id = p.decided_by_user_id
    WHERE p.uid = ? AND p.agent_id IS NOT NULL`).bind(uid).first<QueueRow>();
}

const agentPart = (r: QueueRow): Pick<AgentRow, 'scope_kind' | 'company_id' | 'project_id'> => ({ scope_kind: r.scope_kind, company_id: r.company_id, project_id: r.project_id });

export type QueueRefusal = { ok: false; status: number; code: string; message: string; extra?: Record<string, unknown> };
const no = (status: number, code: string, message: string, extra?: Record<string, unknown>): QueueRefusal => ({ ok: false, status, code, message, ...(extra ? { extra } : {}) });
const missing = () => no(404, 'not_found', 'There is no such proposal.');

/** What the agent read for it: read-only, named. Part 2 reads no record; part 5 adds its tool reads. */
function inputsOf(r: QueueRow): { source: string; read_only: true; summary: string }[] {
  const out: { source: string; read_only: true; summary: string }[] = [];
  const m = r.module ? moduleOf(r.module) : null;
  out.push({ source: 'request', read_only: true, summary: 'What its sponsor asked it to work on.' });
  if (m) out.push({ source: `module:${m.key}`, read_only: true, summary: `Its rule book for ${m.label}.` });
  if (r.record_ref) out.push({ source: `record:${r.record_ref}`, read_only: true, summary: `The record it was asked about (${r.record_ref}).` });
  return out;
}

/** One proposal, for anyone who can read its agent's scope. */
export async function queueItem(env: Env, user: User, uid: string): Promise<{ ok: true; item: QueueItem; inputs: ReturnType<typeof inputsOf> } | QueueRefusal> {
  const r = await rowByUid(env, uid);
  const s = r && await scopeOfAgent(env, agentPart(r));
  if (!r || !s) return missing();
  if (!(await canRead(env, s, user))) return no(403, 'not_member', 'Only the team can see its approvals.');
  if (await closedProposal(env, r, user)) return missing();
  return { ok: true, item: await itemFor(env, r, user, r.sponsor_user_id === user.id || await canManage(env, s, user)), inputs: inputsOf(r) };
}

/**
 * The press from the queue: the scope's manager or the agent's sponsor, once.
 * Throws `NeverFillRefusal` (from `decideRailAs`) for a field Eadwyn never fills. `support` says whether the press comes
 * from a support session; it is asked only for a room's proposal, which only the named person may decide.
 */
export async function queueDecide(env: Env, user: User, uid: string, decision: RailDecision, payload: Record<string, unknown> | null, support: () => Promise<boolean>): Promise<{ ok: true; item: QueueItem } | QueueRefusal> {
  const r = await rowByUid(env, uid);
  const s = r && await scopeOfAgent(env, agentPart(r));
  if (!r || !s) return missing();
  if (!(await canRead(env, s, user))) return no(403, 'not_member', 'Only the team can see its approvals.');
  if (await closedProposal(env, r, user)) return missing();
  const sponsor = r.sponsor_user_id === user.id;
  if (!sponsor && !(await canManage(env, s, user))) return no(403, 'not_manager', 'Only the team’s editors, or the person who added this agent, can decide its proposals.');
  if (r.status !== 'proposed') return closed(env, r);
  // #9283 part 2: asked for in a team room, it is decided by the person named there.
  if (await askedInRoom(env, r.uid) && await support()) return no(403, SUPPORT_REFUSAL.code, SUPPORT_REFUSAL.message);
  const named = await roomDecisionRefusal(env, r.uid, user.id, decision);
  if (named) return no(403, named.code, named.message, { approver: named.approver });
  if (decision !== 'discard' && await agentProposalStale(env, r.uid)) return stale();
  let decided: RailProposal | null;
  try {
    decided = await decideRailAs(env, { ownerId: r.user_id, deciderId: user.id }, r.uid, decision, payload);
  } catch (e) {
    // A stored never-fill field is discarded by the press: that is still a decision, so it is logged.
    if (e instanceof NeverFillRefusal && e.discarded) {
      await logEvent(env, r.agent_id, user.id, 'proposal_decided', { decision, status: 'discarded', never_fill: true }, { proposalUid: r.uid, usageLogId: r.run_usage_log_id ?? r.usage_log_id ?? null });
    }
    throw e;
  }
  if (!decided) {
    const now = await rowByUid(env, uid);
    if (now && now.status !== 'proposed') return closed(env, now);
    return decision !== 'discard' && await agentProposalStale(env, r.uid) ? stale() : no(409, 'not_open', 'That proposal could not be decided.');
  }
  await logEvent(env, r.agent_id, user.id, 'proposal_decided', { decision, status: decided.status }, { proposalUid: r.uid, usageLogId: r.run_usage_log_id ?? r.usage_log_id ?? null });
  const fresh = await rowByUid(env, uid);
  return { ok: true, item: await toItem(env, fresh!) };
}

/** D10630 part 2: made for a sponsor who has since been replaced. */
function stale(): QueueRefusal {
  return no(409, 'approval_stale', STALE_WORDS);
}

/** 409 `not_open`, naming who decided it and when (or that the platform withdrew it). */
function closed(_env: Env, r: QueueRow): QueueRefusal {
  return no(409, 'not_open', r.status === 'withdrawn' ? 'That proposal was withdrawn.' : 'Someone already decided that proposal.', {
    status: r.status,
    decided_by: r.decider_uid ? { uid: r.decider_uid, name: r.decider_name ?? '' } : null,
    decided_at: r.decided_at,
  });
}
