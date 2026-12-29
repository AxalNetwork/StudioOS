/**
 * D10630 part 2 (#10630) — handing an agent to a new sponsor, under /api/teams.
 *
 * MANAGERS
 *   GET    /agents/:uid/reassignment?to=   what the change touches, and the open request
 *   POST   /agents/:uid/reassignment       { sponsor_uid, revision, reason, drop_tools? } asks them; the agent pauses
 *   DELETE /agents/:uid/reassignment       withdraws the open request
 * THE PERSON ASKED
 *   GET    /reassignments                  the requests waiting for the caller
 *   GET    /reassignments/:uid             one of them, with what it touches
 *   POST   /reassignments/:uid/accept      { revision, accept_scope: true, monthly_cap_microusd }
 *   POST   /reassignments/:uid/decline     { reason }
 *
 * The rules are `services/agents/reassignment.ts`. Someone who was not asked is told there is no such request. A
 * response names people by uid and name, never by email or numeric id.
 */
import { Hono, type Context } from 'hono';
import type { Env, User } from '../types';
import { requireAuth } from '../auth';
import {
  acceptReassignment, askedOf, cancelReassignment, declineReassignment, impactOf, openRequest, requestReassignment, waitingFor,
  type Assigned, type ReassignmentRow, type Refused,
} from '../services/agents/reassignment';
import { personaOf } from '../services/agents/personas';
import { agentByUid, canManage, canRead, onTeam, scopeOfAgent, type Scope } from '../services/agents/teams';
import { notify } from '../services/notify';
import { readJsonObject } from '../util/jsonBody';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';
import { mapError } from './_t13t14t15_helpers';

type C = Context<{ Bindings: Env }>;
const r = new Hono<{ Bindings: Env }>();
const REASON_MIN = 10, REASON_MAX = 500;
const USER_UID = /^[A-Za-z0-9_-]{1,64}$/;

r.use('/agents/:uid/reassignment', gate);
r.use('/reassignments/*', gate);
async function gate(c: C, next: () => Promise<void>) {
  if (c.env.TEAM_AGENTS_ENABLED !== 'true') return c.json({ error: 'team_agents_off' }, 404);
  await next();
}
const say = (c: C, status: number, code: string, message: string) => refuse(c, status, { code, message });
const answer = (c: C, x: Refused) => say(c, x.status, x.code, x.message);
const unreadable = (c: C) => say(c, 503, 'impact_unreadable', 'What this change touches could not be read. Nothing was changed. Try again shortly.');
const person = (env: Env, id: number) => env.DB.prepare('SELECT uid, name FROM users WHERE id = ?').bind(id).first<{ uid: string; name: string }>();
const nameOf = (a: Assigned) => personaOf(a.persona_key)?.name || [a.first_name, a.last_name].filter(Boolean).join(' ') || 'An agent';
const revisionOf = (v: unknown): number | null => (Number.isSafeInteger(v) && Number(v) >= 1 ? Number(v) : null);

async function dto(env: Env, x: ReassignmentRow) {
  return {
    uid: x.uid, status: x.status, revision: x.base_revision, reason: x.reason, tools_dropped: x.tools_dropped,
    from: await person(env, x.from_user_id), to: await person(env, x.to_user_id), requested_by: await person(env, x.requested_by),
    accepted_cap_microusd: x.accepted_cap_microusd, decline_reason: x.decline_reason, created_at: x.created_at, decided_at: x.decided_at,
  };
}
const agentDto = async (env: Env, a: Assigned, s: Scope) => ({
  uid: a.uid, name: nameOf(a), status: a.status, paused_reason: a.paused_reason, revision: a.assignment_revision,
  monthly_cap_microusd: a.monthly_cap_microusd, sponsor: await person(env, a.sponsor_user_id), team: { kind: s.kind, name: s.name },
});

/** The agent and its team for one of its managers; a person outside the team gets the answer a missing agent gets. */
async function managed(c: C, user: User): Promise<{ agent: Assigned; scope: Scope } | { refusal: Response }> {
  const a = await agentByUid(c.env, c.req.param('uid') ?? '') as Assigned | null;
  const s = a && await scopeOfAgent(c.env, a);
  if (!a || !s || !(await canRead(c.env, s, user))) return { refusal: say(c, 404, 'not_found', 'There is no such agent.') };
  if (!(await canManage(c.env, s, user, { agentRoster: true }))) return { refusal: say(c, 403, 'not_manager', 'Only the team’s editors can change who sponsors an agent.') };
  if (a.status === 'removed') return { refusal: say(c, 409, 'removed', 'This agent was removed.') };
  return { agent: a, scope: s };
}
const userByUid = (env: Env, uid: unknown) => (typeof uid === 'string' && USER_UID.test(uid)
  ? env.DB.prepare('SELECT * FROM users WHERE uid = ? AND is_active = 1').bind(uid).first<User>() : Promise.resolve(null));

async function tell(env: Env, userId: number, by: number, title: string, body: string) {
  if (userId === by) return;
  try { await notify(env, { userId, type: 'agent_sponsor', channels: ['in_app'], category: 'proactive_nudges', link: null, title, body }); }
  catch { console.warn('[agents] reassignment_notice_failed'); }
}

r.get('/agents/:uid/reassignment', async (c) => {
  try {
    const user = await requireAuth(c);
    const got = await managed(c, user);
    if ('refusal' in got) return got.refusal;
    // Someone who is not on this team is named to nobody: the same answer as an unknown person.
    const to = c.req.query('to') ? await userByUid(c.env, c.req.query('to')) : null;
    if (c.req.query('to') && !(to && await onTeam(c.env, got.scope, to.id))) return say(c, 422, 'sponsor_not_member', 'That person is not on this team. A sponsor must be a member of it.');
    const open = await openRequest(c.env, got.agent.id);
    let impact;
    try { impact = await impactOf(c.env, got.agent, user, to); } catch { return unreadable(c); }
    return c.json({ agent: await agentDto(c.env, got.agent, got.scope), impact, request: open ? await dto(c.env, open) : null });
  } catch (e) { return mapError(c, e); }
});

r.post('/agents/:uid/reassignment', async (c) => {
  try {
    const user = await requireAuth(c);
    const got = await managed(c, user);
    if ('refusal' in got) return got.refusal;
    const b = await readJsonObject(c);
    if (b instanceof Response) return b;
    const revision = revisionOf(b.revision);
    if (!revision) return say(c, 400, 'revision_required', 'Reload the agent and try again.');
    const reason = typeof b.reason === 'string' ? b.reason.trim() : '';
    if (reason.length < REASON_MIN || reason.length > REASON_MAX) return say(c, 400, 'reason_required', `Say why the sponsor changes, in ${REASON_MIN} to ${REASON_MAX} characters. The person you ask reads it.`);
    const to = await userByUid(c.env, b.sponsor_uid);
    if (!to) return say(c, 422, 'sponsor_not_member', 'That person is not on this team. A sponsor must be a member of it.');
    const done = await requestReassignment(c.env, got.agent, got.scope, user, to, { revision, reason, dropTools: b.drop_tools === true });
    if (!done.ok) return answer(c, done);
    await tell(c.env, to.id, user.id, `You were asked to sponsor ${nameOf(got.agent)}`,
      `${user.name || 'An editor'} asks you to sponsor ${nameOf(got.agent)} on ${got.scope.name}. Nothing changes, and nothing is charged to you, unless you accept.`);
    return c.json({ request: await dto(c.env, done.row) }, 201);
  } catch (e) { return mapError(c, e); }
});

r.delete('/agents/:uid/reassignment', async (c) => {
  try {
    const user = await requireAuth(c);
    const got = await managed(c, user);
    if ('refusal' in got) return got.refusal;
    const done = await cancelReassignment(c.env, got.agent, user);
    return done.ok ? c.json({ request: await dto(c.env, done.row) }) : answer(c, done);
  } catch (e) { return mapError(c, e); }
});

r.get('/reassignments', async (c) => {
  try {
    const user = await requireAuth(c);
    const items = [];
    for (const g of await waitingFor(c.env, user)) items.push({ request: await dto(c.env, g.row), agent: await agentDto(c.env, g.agent, g.scope) });
    return c.json({ items });
  } catch (e) { return mapError(c, e); }
});

r.get('/reassignments/:uid', async (c) => {
  try {
    const user = await requireAuth(c);
    const got = await askedOf(c.env, user, c.req.param('uid'));
    if (!got.ok) return answer(c, got);
    let impact;
    try { impact = await impactOf(c.env, got.agent, user, user); } catch { return unreadable(c); }
    return c.json({ request: await dto(c.env, got.row), agent: await agentDto(c.env, got.agent, got.scope), impact });
  } catch (e) { return mapError(c, e); }
});

r.post('/reassignments/:uid/accept', async (c) => {
  try {
    const user = await requireAuth(c);
    const b = await readJsonObject(c);
    if (b instanceof Response) return b;
    const revision = revisionOf(b.revision);
    if (!revision) return say(c, 400, 'revision_required', 'Reload the request and try again.');
    if (b.accept_scope !== true) return say(c, 400, 'scope_not_accepted', 'Accept what the agent works on before you take it.');
    const cap = b.monthly_cap_microusd;
    if (!Number.isSafeInteger(cap) || Number(cap) <= 0) return say(c, 400, 'invalid_cap', 'Choose the most you will pay for this agent each month.');
    const done = await acceptReassignment(c.env, user, c.req.param('uid'), { revision, cap: Number(cap) });
    if (!done.ok) return answer(c, done);
    await tell(c.env, done.row.requested_by, user.id, 'Your sponsor request was accepted', `${user.name || 'The person you asked'} now sponsors the agent.`);
    return c.json({ request: await dto(c.env, done.row) });
  } catch (e) { return mapError(c, e); }
});

r.post('/reassignments/:uid/decline', async (c) => {
  try {
    const user = await requireAuth(c);
    const b = await readJsonObject(c);
    if (b instanceof Response) return b;
    const reason = typeof b.reason === 'string' ? b.reason.trim() : '';
    if (!reason || reason.length > REASON_MAX) return say(c, 400, 'reason_required', `Say why, in at most ${REASON_MAX} characters.`);
    const done = await declineReassignment(c.env, user, c.req.param('uid'), reason);
    if (!done.ok) return answer(c, done);
    await tell(c.env, done.row.requested_by, user.id, 'Your sponsor request was declined', `${user.name || 'The person you asked'} declined. The agent stays paused with its present sponsor.`);
    return c.json({ request: await dto(c.env, done.row) });
  } catch (e) { return mapError(c, e); }
});

export const mount: RouteMount = { path: '/api/teams', router: r };
export default r;
