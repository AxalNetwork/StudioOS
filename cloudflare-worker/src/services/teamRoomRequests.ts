/**
 * #9283 (D9283 part 2) — a person in a team room asks one of the team's agents for something, one named person decides
 * what the agent proposes, and the approved answer comes back to the room.
 *
 * The owner's answers on #9283 (2026-12-10), and where each lives:
 *   Q1  the asker names ONE approver, from the room's audience, who may decide the agent's proposals (the agent's
 *       sponsor or a manager of the space). Only that person decides: `roomDecisionRefusal`, read by `decideRailAs`,
 *       so the approvals queue and the member's own route obey the same rule.
 *   Q2  a run asked for in a room reads only what every person in the room may open: `roomReads`. What was left out
 *       is stored and the reply names it.
 *   Q3  a request is a `scope_tasks` row (`source_ref` `team_room_message:<uid>`) admitted through the engine's seam
 *       under the sponsor's allowance. Nothing here runs a model.
 *   Q4  `team_room_agent_requests` (migration 9283) links the message, the task and the approver.
 *   Q5  an agent whose rule book names a read with no reader (Research's library) says so and starts no run.
 *
 * ONE MESSAGE, ONE TASK, ONE RUN. The asker's `request_key` is unique per room, the task's uid is the message's uid,
 * and the run's uid is derived from it. So a repeated send, or one retried after a crash part way, finds what the
 * first made.
 *
 * THE LIMIT FOLLOWS THE TASK, not its text: the row names the task before the task exists, so a run is known as a
 * room run from its first step, and editing the task does not lift it.
 */
import type { Env, User } from '../types';
import { runByUid } from '../agents/engine';
import type { AgentRuntime, ScopeRef } from '../agents/runtime';
import { moduleOf, optionsIn } from './agents/catalogue';
import { personaOf } from './agents/personas';
import { isWithheld, readOne, READERS, userAsCaller, type ReadContext } from './agents/reads';
import { sha256Hex } from './agents/skillCaseIdentity';
import { insertTask, taskByUid } from './agents/tasks';
import { canManage, canRead, effectiveBook, scopeOfAgent, type AgentRow, type Scope } from './agents/teams';
import { canAccessProject } from './projectAccess';
import type { Space } from './eadwynSpace';
import { agentReadiness } from './teamRoomAgents';
import { MESSAGE_BODY_MAX, isRoomMember, readAudience, type Audience, type Cite, type RoomRow } from './teamRooms';

export const REQUEST_REFUSALS = Object.freeze({
  mention_invalid: 'Name one agent and the person who may approve its answer.',
  request_key_required: 'Send a key of 8 to 64 letters, digits, - or _ with a request to an agent, so a repeated send asks once.',
  agent_not_in_room: 'That agent is not on this team.',
  agent_ambiguous: 'More than one agent here has that name. Pick one from the list.',
  approver_not_allowed: 'Pick an approver who is in this room and is the agent\'s sponsor or a manager of this team.',
  action_not_allowed: 'That agent does not do this. Pick one of its own actions.',
  request_key_reused: 'This was already sent with other words, or to another agent or approver. Send it again as a new message.',
});
export type RequestRefusalCode = keyof typeof REQUEST_REFUSALS;

const KEY_RE = /^[A-Za-z0-9_-]{8,64}$/;
const TITLE_TEXT_MAX = 120;

type RequestRow = {
  id: number; room_id: number; message_id: number; request_key: string; requested_by_user_id: number | null; approver_user_id: number | null;
  agent_id: number | null; module: string; option: string; task_uid: string; refusal_code: string | null; refusal_message: string | null;
  reads_json: string; left_out_json: string; reply_message_id: number | null; created_at: string;
};

/** A database from before this table, or from before agents had tasks at all, holds no request. Any other failure is thrown. */
const noTable = (e: unknown) => /no such table: (?:main\.)?(?:team_room|scope_tasks)/i.test(String((e as Error)?.message ?? e));
const list = (s: string | null | undefined): string[] => {
  try { const v = JSON.parse(s || '[]'); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; } catch { return []; }
};
/** The run a message starts, and the only one whose answer is posted: a run started by hand on the task has another uid. */
const runUidOf = async (taskUid: string) => `wf-${(await sha256Hex(`team_room_message:${taskUid}`)).slice(0, 40)}`;
const scopeRef = (space: Pick<Space, 'scope' | 'id'>): ScopeRef => ({ kind: space.scope, id: space.id });
const nameOf = (a: Pick<AgentRow, 'first_name' | 'last_name' | 'persona_key'>) =>
  [a.first_name, a.last_name].filter(Boolean).join(' ') || personaOf(a.persona_key)?.name || 'Agent';

// ── What a room's run may read (Q2) ─────────────────────────────────────────

/**
 * Read by everyone who is in the room at all: the venture's own page, the team list and its activity lines. In a
 * company's room a run can be about one of its projects, and being in the company does not open a project: there, all
 * but the team list also need every person in the room to be able to open that project.
 */
const OPEN_READS: ReadonlySet<string> = new Set([
  'project.summary', 'team.roster', 'validate.records', 'build.records', 'raise.records', 'grow.records',
]);
/** Reads whose own gate says who may open them. The gate is asked once per person, never copied here. */
const GATED_READS: ReadonlySet<string> = new Set([
  'mercury.balances', 'cap_table.read', 'grow.burn', 'grow.board_metrics', 'raise.pipeline', 'raise.diligence', 'validate.transcripts',
  'data_room.index',
]);
/** Asking a gate once per person is bounded: a larger room gets the open reads only. */
export const GATED_AUDIENCE_MAX = 25;

export const READ_WORDS: Readonly<Record<string, string>> = Object.freeze({
  'project.summary': 'the project summary', 'company.profile': 'the company profile', 'team.roster': 'the team list',
  'validate.records': 'Validate activity', 'build.records': 'Build activity', 'raise.records': 'Raise activity', 'grow.records': 'Grow activity',
  'cap_table.read': 'the cap table', 'data_room.index': 'the data room', 'research.library': 'the research library',
  'network.relationships': 'shared relationships', 'compliance.calendar': 'the compliance calendar', 'mercury.balances': 'cash balances',
  'stripe.revenue': 'revenue', 'github.repos': 'GitHub', 'vercel.deployments': 'Vercel', 'grow.burn': 'burn', 'raise.pipeline': 'the raise pipeline',
  'validate.transcripts': 'interview transcripts', 'raise.diligence': 'diligence requests', 'grow.board_metrics': 'board metrics',
  'fund.performance': 'fund performance',
});
const words = (keys: string[]) => keys.map((k) => READ_WORDS[k] ?? k).join(', ');

export type RoomReads = { reads: string[]; left_out: string[] };

/**
 * Of `keys`, those every person in the room may open now. A read is kept only when that is known: an open read, or
 * one whose own gate lets each of them in. Everything else is left out, a read with no gate of its own included
 * (revenue, shared relationships, a fund's figures).
 */
export async function roomReads(env: Env, scope: Scope, agent: AgentRow, keys: readonly string[], projectId: number | null, readers = READERS): Promise<RoomReads> {
  const audience = await readAudience(env, { scope: scope.kind, id: scope.id } as Space);
  const people = [...audience.people];
  const reads: string[] = [];
  const left_out: string[] = [];
  const projectOpen = scope.kind !== 'company' || projectId == null || await everyoneOpensProject(env, scope, projectId, people);
  for (const key of keys) {
    if (!projectOpen && key !== 'team.roster' && key !== 'company.profile') { left_out.push(key); continue; }
    let ok = people.length > 0 && (OPEN_READS.has(key) || (key === 'company.profile' && scope.kind === 'company'));
    if (!ok && people.length > 0 && people.length <= GATED_AUDIENCE_MAX) {
      if (key === 'company.profile') ok = await everyoneReadsCompany(env, scope, people);
      else if (GATED_READS.has(key)) ok = await everyonePasses(env, key, { scope, agent, projectId }, people, readers);
    }
    (ok ? reads : left_out).push(key);
  }
  return { reads, left_out };
}

/** Whether every person in the room can open this project of the company. A larger room, or one that cannot be checked, is a no. */
async function everyoneOpensProject(env: Env, scope: Scope, projectId: number, people: number[]): Promise<boolean> {
  if (!people.length || people.length > GATED_AUDIENCE_MAX) return false;
  const p = await env.DB.prepare('SELECT id, founder_id, company_id FROM projects WHERE id = ? AND company_id = ?').bind(projectId, scope.id)
    .first<{ id: number; founder_id: number | null; company_id: number | null }>();
  if (!p) return false;
  for (const id of people) {
    const u = await userAsCaller(env, id);
    if (!u || !(await canAccessProject(env, u as User, p))) return false;
  }
  return true;
}

async function everyoneReadsCompany(env: Env, scope: Scope, people: number[]): Promise<boolean> {
  const companyId = scope.kind === 'project' ? scope.company_id : scope.id;
  if (companyId == null) return true; // no company: the read answers nothing
  for (const id of people) {
    const u = await userAsCaller(env, id);
    if (!u || !(await canRead(env, { kind: 'company', id: companyId, uid: '', name: '' }, u as User))) return false;
  }
  return true;
}

/** The reader, asked as each person would ask it: any one of them refused, or one read that fails, and nobody's run has it. */
async function everyonePasses(env: Env, key: string, c: ReadContext, people: number[], readers: typeof READERS): Promise<boolean> {
  for (const id of people) {
    try {
      const r = await readOne(env, key, { ...c, agent: { ...c.agent, sponsor_user_id: id } }, readers);
      if (r.incomplete || isWithheld(r.data)) return false;
    } catch { return false; }
  }
  return true;
}

/** The room request a task was made by, or null, and whether its message has since been deleted. Found by the task alone, so an edited task is still a room's. */
export async function requestOfTask(env: Env, taskUid: string): Promise<{ id: number; withdrawn: number } | null> {
  try {
    return await env.DB.prepare(`SELECT q.id, m.deleted_at IS NOT NULL AS withdrawn FROM team_room_agent_requests q
      JOIN team_room_messages m ON m.id = q.message_id WHERE q.task_uid = ?`).bind(taskUid).first<{ id: number; withdrawn: number }>();
  } catch (e) {
    if (noTable(e)) return null; // before the migration no room could ask anything
    throw e;
  }
}

/** What a run of this request read, added to what its earlier runs read; and what this one left out. */
export async function recordRoomReads(env: Env, requestId: number, r: RoomReads): Promise<void> {
  const row = await env.DB.prepare('SELECT reads_json FROM team_room_agent_requests WHERE id = ?').bind(requestId).first<{ reads_json: string }>();
  const reads = [...new Set([...list(row?.reads_json), ...r.reads])];
  await env.DB.prepare('UPDATE team_room_agent_requests SET reads_json = ?, left_out_json = ? WHERE id = ?')
    .bind(JSON.stringify(reads), JSON.stringify(r.left_out), requestId).run();
}

/** The prompt's own line for what a room's run may not read; '' when nothing was left out. */
export const roomPromptLine = (r: RoomReads) => (r.left_out.length
  ? `This was asked in a shared team room. Not read, because it is not known to be open to everyone there: ${words(r.left_out)}. Do not guess at it.`
  : 'This was asked in a shared team room.');

// ── Who can be asked, and who may approve (Q1) ──────────────────────────────

export type RoomAction = { module: string; label: string; option: string };

/** What the agent's rule book lets it propose, as the pairs a request may name. */
export async function actionsOf(env: Env, scope: Scope, a: AgentRow): Promise<RoomAction[]> {
  const { rules } = await effectiveBook(env, scope, a.role_key);
  return rules.works_in.flatMap((m) => optionsIn(m).filter((o) => rules.may_propose.includes(o))
    .map((option) => ({ module: m, label: moduleOf(m)?.label ?? m, option })));
}

/** Whether this person may decide this agent's proposals: active, still reading the space, and its sponsor or a manager. */
async function mayApprove(env: Env, scope: Scope, a: Pick<AgentRow, 'sponsor_user_id'>, userId: number | null): Promise<boolean> {
  const u = userId == null ? null : await userAsCaller(env, Number(userId)) as User | null;
  if (!u || !(await canRead(env, scope, u))) return false;
  return Number(a.sponsor_user_id) === Number(u.id) || canManage(env, scope, u);
}

async function agentsOfSpace(env: Env, s: ScopeRef): Promise<AgentRow[]> {
  const r = await env.DB.prepare(
    `SELECT * FROM team_agents WHERE scope_kind = ? AND IFNULL(company_id, 0) = ? AND IFNULL(project_id, 0) = ? AND status <> 'removed'
      ORDER BY id LIMIT 50`,
  ).bind(s.kind, s.kind === 'company' ? s.id : 0, s.kind === 'project' ? s.id : 0).all<AgentRow>();
  return r.results ?? [];
}

/** The agent's readiness for a room, with Q5's own words for a read that has no reader. */
async function readiness(env: Env, s: ScopeRef, a: AgentRow, module: string | null, by: number) {
  if (env.TEAM_AGENTS_ENABLED !== 'true') {
    return { ready: false, stopped: { code: 'agents_off', message: 'Team agents are not switched on here. Nothing was started.' } };
  }
  const r = await agentReadiness(env, s, a.uid, { module, by });
  if (r.stopped?.code !== 'read_unavailable') return r;
  const { rules } = await effectiveBook(env, (await scopeOfAgent(env, a))!, a.role_key);
  const missing = rules.reads.filter((k) => typeof READERS[k] !== 'function');
  const message = missing.includes('research.library') ? `${nameOf(a)} can't read its library yet. Nothing was started.`
    : `${nameOf(a)} can't read ${words(missing)} yet. Nothing was started.`;
  return { ready: false, stopped: { code: 'read_unavailable', message } };
}

/** The mention list: this space's own agents, whether each can take a request now, what each does, and who may approve. */
export async function roomAgents(env: Env, space: Space, audience: Audience, by: number) {
  const s = scopeRef(space);
  const people: { id: number; uid: string; name: string }[] = [];
  for (const id of audience.people) {
    const p = await env.DB.prepare('SELECT id, uid, COALESCE(display_name, name) AS name FROM users WHERE id = ? AND is_active = 1')
      .bind(id).first<{ id: number; uid: string; name: string | null }>();
    if (p) people.push({ id: Number(p.id), uid: p.uid, name: p.name ?? '' });
  }
  const out = [];
  const manages = new Map<number, boolean>();
  for (const a of await agentsOfSpace(env, s)) {
    const scope = await scopeOfAgent(env, a);
    if (!scope) continue;
    const actions = await actionsOf(env, scope, a);
    const r = await readiness(env, s, a, actions[0]?.module ?? null, by);
    const approvers = [];
    for (const p of people) {
      if (!manages.has(p.id)) manages.set(p.id, await mayApprove(env, scope, { sponsor_user_id: -1 }, p.id));
      if (manages.get(p.id) || (p.id === Number(a.sponsor_user_id) && await mayApprove(env, scope, a, p.id))) approvers.push({ uid: p.uid, name: p.name });
    }
    out.push({
      uid: a.uid, role_key: a.role_key, name: nameOf(a), ready: r.ready && actions.length > 0,
      stopped: r.stopped ? { code: r.stopped.code, message: r.stopped.message } : actions.length ? null
        : { code: 'action_not_allowed', message: 'This agent\'s rule book lets it propose nothing.' },
      actions, approvers,
    });
  }
  return out;
}

// ── Asking ──────────────────────────────────────────────────────────────────

export type Mention = { agent?: unknown; approver?: unknown; module?: unknown; option?: unknown };
export type AskInput = {
  room: RoomRow; space: Space; audience: Audience; userId: number; authorName: string | null;
  text: string; cites: Cite[]; mention: unknown; requestKey: unknown;
};
type Ask = { ok: true; messageUid: string; created: boolean } | { ok: false; status: number; code: RequestRefusalCode };
const no = (status: number, code: RequestRefusalCode): Ask => ({ ok: false, status, code });

/** Whether a mention's words are this agent's own name or its persona's. */
const answersTo = (a: AgentRow, v: string): boolean => {
  const want = v.trim().replace(/^@/, '').toLowerCase();
  return !!want && [nameOf(a), a.first_name, personaOf(a.persona_key)?.name].some((n) => n && n.toLowerCase() === want);
};

/** The space's agent a mention names: by its uid, else by its own name or its persona's. */
async function mentioned(env: Env, s: ScopeRef, v: string): Promise<AgentRow | 'ambiguous' | null> {
  const agents = await agentsOfSpace(env, s);
  const byUid = agents.find((a) => a.uid === v);
  if (byUid) return byUid;
  const named = agents.filter((a) => answersTo(a, v));
  return named.length > 1 ? 'ambiguous' : named[0] ?? null;
}

type Prior = RequestRow & { message_uid: string; message_body: string; message_deleted_at: string | null };

/** Whether a repeated key repeats the same request: its words, agent and approver, and its action when it names one. */
async function sameRequest(env: Env, before: Prior, i: AskInput, m: Mention): Promise<boolean> {
  if (before.message_body !== i.text) return false;
  if ((m.module !== undefined && m.module !== before.module) || (m.option !== undefined && m.option !== before.option)) return false;
  // An agent or approver since erased is unlinked, and cannot be compared.
  if (before.agent_id != null) {
    const a = await env.DB.prepare('SELECT * FROM team_agents WHERE id = ?').bind(before.agent_id).first<AgentRow>();
    if (a && a.uid !== m.agent && !answersTo(a, m.agent as string)) return false;
  }
  if (before.approver_user_id == null) return true;
  const approver = await env.DB.prepare('SELECT id FROM users WHERE uid = ?').bind(m.approver).first<{ id: number }>();
  return Number(approver?.id) === Number(before.approver_user_id);
}

async function priorRequest(env: Env, i: Pick<AskInput, 'room' | 'userId'>, key: string) {
  return env.DB.prepare(
    `SELECT r.*, m.uid AS message_uid, m.body AS message_body, m.deleted_at AS message_deleted_at FROM team_room_agent_requests r JOIN team_room_messages m ON m.id = r.message_id
      WHERE r.room_id = ? AND r.requested_by_user_id = ? AND r.request_key = ?`,
  ).bind(i.room.id, i.userId, key).first<Prior>();
}

/**
 * Post a message that asks an agent. A request that names no agent, approver or action of this space posts nothing.
 * One that does is posted either way: when the agent cannot take it now, the message carries the reason and no task
 * or run is made.
 */
export async function askInRoom(env: Env, i: AskInput, runtime: (env: Env) => Promise<AgentRuntime>): Promise<Ask> {
  const m = i.mention as Mention | null;
  if (!m || typeof m !== 'object' || typeof m.agent !== 'string' || typeof m.approver !== 'string') return no(400, 'mention_invalid');
  if (typeof i.requestKey !== 'string' || !KEY_RE.test(i.requestKey)) return no(400, 'request_key_required');
  const s = scopeRef(i.space);
  const before = await priorRequest(env, i, i.requestKey);
  if (before) {
    if (before.message_deleted_at) return { ok: true, messageUid: before.message_uid, created: false }; // withdrawn: nothing starts again
    if (!(await sameRequest(env, before, i, m))) return no(409, 'request_key_reused');
    await start(env, s, before.task_uid, before.message_body, i.userId, runtime);
    return { ok: true, messageUid: before.message_uid, created: false };
  }

  const a = await mentioned(env, s, m.agent);
  if (a === 'ambiguous') return no(422, 'agent_ambiguous');
  const scope = a && await scopeOfAgent(env, a);
  if (!a || !scope) return no(422, 'agent_not_in_room');
  const actions = await actionsOf(env, scope, a);
  const action = m.module === undefined && m.option === undefined ? actions[0]
    : actions.find((x) => x.module === m.module && (m.option === undefined || x.option === m.option));
  if (!action) return no(422, 'action_not_allowed');
  const approver = await env.DB.prepare('SELECT id FROM users WHERE uid = ? AND is_active = 1').bind(m.approver).first<{ id: number }>();
  if (!approver || !isRoomMember(i.audience, approver.id) || !(await mayApprove(env, scope, a, approver.id))) return no(422, 'approver_not_allowed');

  const r = await readiness(env, s, a, action.module, i.userId);
  const uid = crypto.randomUUID().replace(/-/g, '');
  try {
    // One batch, so a message never stands without its request, nor a request without its message.
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO team_room_messages (uid, room_id, author_kind, author_user_id, author_name, body, cites_json)
         VALUES (?, ?, 'human', ?, ?, ?, ?)`,
      ).bind(uid, i.room.id, i.userId, i.authorName, i.text, JSON.stringify(i.cites)),
      env.DB.prepare(
        `INSERT INTO team_room_agent_requests
           (room_id, message_id, request_key, requested_by_user_id, approver_user_id, agent_id, module, option, task_uid, refusal_code, refusal_message)
         VALUES (?, (SELECT id FROM team_room_messages WHERE uid = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(i.room.id, uid, i.requestKey, i.userId, approver.id, a.id, action.module, action.option, uid, r.stopped?.code ?? null, r.stopped?.message ?? null),
    ]);
  } catch (e) {
    const first = /UNIQUE/i.test(String((e as Error)?.message)) ? await priorRequest(env, i, i.requestKey) : null;
    if (!first) throw e;
    if (!first.message_deleted_at && !(await sameRequest(env, first, i, m))) return no(409, 'request_key_reused');
    return { ok: true, messageUid: first.message_uid, created: false };
  }
  await start(env, s, uid, i.text, i.userId, runtime);
  return { ok: true, messageUid: uid, created: true };
}

/**
 * The request's task and its first run. Both are named by the message, so calling this again changes nothing: the
 * task is found, and admission answers with the run it admitted. A run admission refuses leaves no open task behind.
 */
async function start(env: Env, s: ScopeRef, taskUid: string, text: string, by: number, runtime: (env: Env) => Promise<AgentRuntime>): Promise<void> {
  const q = await env.DB.prepare('SELECT * FROM team_room_agent_requests WHERE task_uid = ?').bind(taskUid).first<RequestRow>();
  if (!q || q.refusal_code) return;
  const runUid = await runUidOf(taskUid);
  if (await runByUid(env, runUid)) return;
  const a = await env.DB.prepare('SELECT * FROM team_agents WHERE id = ?').bind(q.agent_id).first<AgentRow>();
  const scope = a && await scopeOfAgent(env, a);
  if (!a || !scope) return refuseRequest(env, q.id, taskUid, 'agent_not_on_team', 'That agent is not on this team.');
  let task = await taskByUid(env, taskUid);
  if (!task) {
    const line = text.split('\n').map((l) => l.trim()).find(Boolean) ?? '';
    try {
      task = await insertTask(env, scope, {
        title: `Room request: ${line.length > TITLE_TEXT_MAX ? `${line.slice(0, TITLE_TEXT_MAX - 1)}…` : line}`, detail: text,
        module: q.module, option: q.option, assignee_kind: 'agent', assignee_agent_id: a.id,
        source_kind: 'manual', source_ref: `team_room_message:${taskUid}`,
      }, by, taskUid);
    } catch (e) {
      task = await taskByUid(env, taskUid); // the same send, a moment earlier
      if (!task) throw e;
    }
  }
  try {
    const r = await (await runtime(env)).admit(s, { agentId: a.id, taskId: task.id, by, source: 'person', runUid });
    if (!r.ok) await refuseRequest(env, q.id, taskUid, r.code, r.message);
  } catch {
    console.warn('[rooms] agent_admit_failed');
    await refuseRequest(env, q.id, taskUid, 'start_failed', 'The agent could not be started. Ask again.');
  }
}

/** Record why nothing runs, and cancel the task, unless a run of it was admitted after all. */
async function refuseRequest(env: Env, requestId: number, taskUid: string, code: string, message: string): Promise<void> {
  const ran = await env.DB.prepare('SELECT 1 AS ok FROM agent_task_runs r JOIN scope_tasks t ON t.id = r.task_id WHERE t.uid = ? LIMIT 1')
    .bind(taskUid).first<{ ok: number }>();
  if (ran) return;
  await env.DB.batch([
    env.DB.prepare("UPDATE scope_tasks SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP WHERE uid = ? AND status = 'open'").bind(taskUid),
    env.DB.prepare('UPDATE team_room_agent_requests SET refusal_code = ?, refusal_message = ? WHERE id = ? AND refusal_code IS NULL')
      .bind(code.slice(0, 64), message.slice(0, 300), requestId),
  ]);
}

/**
 * The asker deleted their message: its words leave the task they were copied to, a task not yet started is cancelled,
 * and a run that has not read them yet ends (`buildContext`). Nothing is posted for it afterwards (`replyInRoom`).
 */
export async function withdrawRequest(env: Env, messageId: number): Promise<void> {
  try {
    await env.DB.prepare(`UPDATE scope_tasks SET title = 'Room request (message deleted)', detail = NULL,
        status = CASE WHEN status = 'open' THEN 'cancelled' ELSE status END, updated_at = CURRENT_TIMESTAMP
      WHERE uid = (SELECT task_uid FROM team_room_agent_requests WHERE message_id = ?)`).bind(messageId).run();
  } catch (e) {
    if (!noTable(e)) throw e;
  }
}

// ── Deciding (Q1) ───────────────────────────────────────────────────────────

/** Whether a team room asked for this proposal. The room names who approved it, so a support session may not press for them. */
export async function askedInRoom(env: Env, proposalUid: string): Promise<boolean> {
  try {
    return !!(await env.DB.prepare(`SELECT 1 AS ok FROM ai_rail_proposals p JOIN scope_tasks t ON t.id = p.task_id
      JOIN team_room_agent_requests q ON q.task_uid = t.uid WHERE p.uid = ?`).bind(proposalUid).first<{ ok: number }>());
  } catch (e) {
    if (noTable(e)) return false;
    throw e;
  }
}
export const SUPPORT_REFUSAL = Object.freeze({
  code: 'support_session_refused', message: 'A support session cannot write in a team room or decide for the person named there.',
});

export type RoomDecisionRefusal = { code: 'named_approver_only'; message: string; approver: { uid: string; name: string } | null };

/**
 * Why `actorId` may not decide this proposal, or null. A proposal no room asked for is never refused here. Only the
 * named approver decides, and only while they still may: being named is not enough once they left the team or lost the
 * right, on whichever route they press. Then anyone who still reads the space and the route lets decide may discard it,
 * so it does not wait for ever, and nobody may approve it.
 */
export async function roomDecisionRefusal(env: Env, proposalUid: string, actorId: number, decision: 'accept' | 'edit' | 'discard'): Promise<RoomDecisionRefusal | null> {
  let r: { approver_user_id: number | null; agent_id: number | null; uid: string | null; name: string | null } | null;
  try {
    r = await env.DB.prepare(
      `SELECT q.approver_user_id, p.agent_id, u.uid, COALESCE(u.display_name, u.name) AS name
         FROM ai_rail_proposals p JOIN scope_tasks t ON t.id = p.task_id JOIN team_room_agent_requests q ON q.task_uid = t.uid
         LEFT JOIN users u ON u.id = q.approver_user_id
        WHERE p.uid = ?`,
    ).bind(proposalUid).first();
  } catch (e) {
    if (noTable(e)) return null;
    throw e;
  }
  if (!r) return null;
  const a = await env.DB.prepare('SELECT * FROM team_agents WHERE id = ?').bind(r.agent_id).first<AgentRow>();
  const scope = a && await scopeOfAgent(env, a);
  const able = !!a && !!scope && await mayApprove(env, scope, a, r.approver_user_id);
  if (able && Number(r.approver_user_id) === Number(actorId)) return null;
  if (!able && decision === 'discard') {
    const actor = await userAsCaller(env, Number(actorId)) as User | null;
    if (!scope || (actor && await canRead(env, scope, actor))) return null;
  }
  const who = r.uid ? { uid: r.uid, name: r.name ?? '' } : null;
  return {
    code: 'named_approver_only', approver: who,
    message: able ? `Only ${who?.name || 'the person named in the room'} can decide this: they were named when it was asked for in the room.`
      : 'The person named to approve this can no longer decide it. You can discard it and ask again in the room.',
  };
}

// ── The answer, back in the room ────────────────────────────────────────────

/** The agent's words, without a handoff line meant for the platform. */
const replyText = (payload: string | null): string => {
  try {
    const p = JSON.parse(payload || '{}');
    const t = typeof p?.text === 'string' ? p.text : typeof p?.value === 'string' ? p.value : '';
    const at = t.lastIndexOf('{"handoff"');
    return (at >= 0 ? t.slice(0, at) : t).trim();
  } catch { return ''; }
};

/**
 * Post an approved answer in the room it was asked in, once (its uid is the proposal's). Called after the decision by
 * `decideRailAs` and again by the loop's last step. Only a run of the request's own task is posted, since only its
 * reads are on record: a handoff it asked for, a run a person started by hand and a compute job's file are not. When something the run read is no longer open to everyone in the
 * room, the words stay in Approvals and the room is told so.
 */
export async function replyInRoom(env: Env, proposalUid: string): Promise<void> {
  type Row = RequestRow & { run_uid: string; withdrawn: number; status: string; payload_json: string; decided_payload_json: string | null; context_project_id: number | null; archived_at: string | null };
  let q: Row | null;
  try {
    q = await env.DB.prepare(
      `SELECT q.*, r.uid AS run_uid, asked.deleted_at IS NOT NULL AS withdrawn, p.status, p.payload_json, p.decided_payload_json, r.context_project_id, room.archived_at
         FROM ai_rail_proposals p JOIN scope_tasks t ON t.id = p.task_id JOIN team_room_agent_requests q ON q.task_uid = t.uid
         JOIN team_rooms room ON room.id = q.room_id JOIN team_room_messages asked ON asked.id = q.message_id
         JOIN agent_task_runs r ON r.task_id = t.id AND p.run_key = 'agent:' || r.uid
        WHERE p.uid = ? AND NOT EXISTS (SELECT 1 FROM agent_compute_run_requests c WHERE c.run_uid = r.uid) AND p.status IN ('accepted', 'edited')`,
    ).bind(proposalUid).first<Row>();
  } catch (e) {
    if (noTable(e)) return;
    throw e;
  }
  if (!q || q.reply_message_id != null || q.archived_at || q.withdrawn || q.run_uid !== await runUidOf(q.task_uid)) return;
  const a = await env.DB.prepare('SELECT * FROM team_agents WHERE id = ?').bind(q.agent_id).first<AgentRow>();
  const scope = a && await scopeOfAgent(env, a);
  if (!a || !scope) return;
  const used = list(q.reads_json);
  const open = await roomReads(env, scope, a, used, scope.kind === 'project' ? scope.id : q.context_project_id);
  const left = list(q.left_out_json);
  const text = replyText(q.status === 'edited' ? q.decided_payload_json : q.payload_json);
  let body: string;
  if (open.left_out.length) body = `This was approved, but it uses ${words(open.left_out)}, which not everyone in this room may open now. Read it in Approvals.`;
  else if (!text) body = 'This was approved. Read it in Approvals.';
  else {
    const note = left.length ? `\n\nNot read, because it is not known to be open to everyone in this room: ${words(left)}.` : '';
    const cut = '… The rest is in Approvals.';
    const room = MESSAGE_BODY_MAX - note.length;
    body = (text.length <= room ? text : `${text.slice(0, room - cut.length)}${cut}`) + note;
  }
  const uid = (await sha256Hex(`team_room_reply:${proposalUid}`)).slice(0, 32);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT OR IGNORE INTO team_room_messages (uid, room_id, author_kind, author_agent_id, author_name, body, cites_json)
       VALUES (?, ?, 'agent', ?, ?, ?, '[]')`,
    ).bind(uid, q.room_id, a.id, nameOf(a).slice(0, 120), body),
    env.DB.prepare('UPDATE team_room_agent_requests SET reply_message_id = (SELECT id FROM team_room_messages WHERE uid = ?) WHERE id = ? AND reply_message_id IS NULL')
      .bind(uid, q.id),
  ]);
}

// ── What the room shows of a request ────────────────────────────────────────

export type RequestState = 'refused' | 'starting' | 'working' | 'waiting' | 'approved' | 'declined' | 'ended';
export type PublicRequest = {
  agent: string | null; requested_by: string; approver: string; state: RequestState;
  stopped: { code: string; message: string } | null; left_out: string[];
};
export type RoomRequestInfo = { request: PublicRequest | null; reply: { requested_by: string; approved_by: string } | null };

type InfoRow = {
  message_id: number; reply_message_id: number | null; refusal_code: string | null; refusal_message: string | null; left_out_json: string;
  first_name: string | null; last_name: string | null; persona_key: string | null; requested_by: string | null; approver: string | null;
  proposal: string | null; proposal_run: string | null; run_status: string | null; run_uid: string | null; run_refusal: string | null;
};
const LIVE = ['admitted', 'running'];

function stateOf(r: InfoRow): RequestState {
  if (r.refusal_code) return 'refused';
  if (r.proposal === 'accepted' || r.proposal === 'edited') return 'approved';
  if (r.run_status && LIVE.includes(r.run_status)) return 'working';
  if (r.proposal === 'proposed') return 'waiting';
  // The latest run is the one whose proposal was discarded, or a later one that ended with none.
  if (r.proposal === 'discarded' && r.proposal_run === `agent:${r.run_uid}`) return 'declined';
  return r.run_status ? 'ended' : 'starting';
}

/** For a page of messages (by row id): the request each asks, or the one it answers. Its run is the task's first; a later one was started by hand. */
export async function requestsOf(env: Env, messageIds: number[]): Promise<Map<number, RoomRequestInfo>> {
  const out = new Map<number, RoomRequestInfo>();
  if (!messageIds.length) return out;
  const ids = JSON.stringify(messageIds);
  let rows: InfoRow[];
  try {
    rows = (await env.DB.prepare(
      `SELECT q.message_id, q.reply_message_id, q.refusal_code, q.refusal_message, q.left_out_json,
              a.first_name, a.last_name, a.persona_key,
              COALESCE(ru.display_name, ru.name) AS requested_by, COALESCE(au.display_name, au.name) AS approver,
              p.status AS proposal, p.run_key AS proposal_run, r.status AS run_status, r.uid AS run_uid, r.refusal AS run_refusal
         FROM team_room_agent_requests q
         LEFT JOIN team_agents a ON a.id = q.agent_id
         LEFT JOIN users ru ON ru.id = q.requested_by_user_id
         LEFT JOIN users au ON au.id = q.approver_user_id
         LEFT JOIN scope_tasks t ON t.uid = q.task_uid
         LEFT JOIN agent_task_runs r ON r.id = (SELECT MIN(y.id) FROM agent_task_runs y WHERE y.task_id = t.id)
         LEFT JOIN ai_rail_proposals p ON p.id = (SELECT MAX(x.id) FROM ai_rail_proposals x WHERE x.run_key = 'agent:' || r.uid AND x.rail_option <> 'propose:handoff')
        WHERE q.message_id IN (SELECT value FROM json_each(?)) OR q.reply_message_id IN (SELECT value FROM json_each(?))`,
    ).bind(ids, ids).all<InfoRow>()).results ?? [];
  } catch (e) {
    if (noTable(e)) return out;
    throw e;
  }
  for (const r of rows) {
    const who = (name: string | null) => name ?? 'Former member'; // as a message's own author reads once erased
    const state = stateOf(r);
    out.set(Number(r.message_id), {
      reply: null,
      request: {
        agent: nameOf(r), requested_by: who(r.requested_by), approver: who(r.approver), state,
        stopped: state === 'refused' ? { code: r.refusal_code!, message: r.refusal_message ?? 'Nothing was started.' }
          : state === 'ended' ? { code: r.run_refusal ?? r.run_status ?? 'ended', message: 'The agent stopped before it wrote an answer.' } : null,
        left_out: list(r.left_out_json).map((k) => READ_WORDS[k] ?? k),
      },
    });
    if (r.reply_message_id != null) out.set(Number(r.reply_message_id), { request: null, reply: { requested_by: who(r.requested_by), approved_by: who(r.approver) } });
  }
  return out;
}
