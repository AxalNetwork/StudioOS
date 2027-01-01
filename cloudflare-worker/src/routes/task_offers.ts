/**
 * D10630 part 3 (#10630) — offering a project task to a person, who has it only once they accept, under /api/teams.
 *
 * PROJECT EDITORS
 *   GET    /tasks/:uid/offer            the open offer and the task's past ones, newest first
 *   POST   /tasks/:uid/offer            { person_uid, version, note? } asks them; the task stays where it is
 *   DELETE /tasks/:uid/offer            withdraws the open offer
 * THE PERSON ASKED
 *   GET    /task-offers                 the offers waiting for the caller
 *   GET    /task-offers/:uid            one of them, with the task as it stands
 *   POST   /task-offers/:uid/accept     { version }: the task version they read
 *   POST   /task-offers/:uid/decline    { reason? }
 *
 * The rules are `services/agents/taskOffers.ts`. Someone who was not asked is told there is no such offer. A response
 * names people by uid and name, never by email or numeric id. Notices are in-app only.
 */
import { Hono, type Context } from 'hono';
import type { Env, User } from '../types';
import { requireAuth } from '../auth';
import {
  acceptOffer, askedOf, cancelOffer, declineOffer, editorsTask, offerTask, offersOf, waitingFor, OFFER_TEXT_MAX, type OfferRow, type Refused,
} from '../services/agents/taskOffers';
import { personaOf } from '../services/agents/personas';
import { onTeam } from '../services/agents/teams';
import { workCards, type WorkTask } from '../services/agents/workBoard';
import { notify } from '../services/notify';
import { readJsonObject } from '../util/jsonBody';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';
import { mapError } from './_t13t14t15_helpers';
import { agentEngineEnabled } from './agent_engine';

type C = Context<{ Bindings: Env }>;
const r = new Hono<{ Bindings: Env }>();
const USER_UID = /^[A-Za-z0-9_-]{1,64}$/;

// The board's own switch: with no board there is no task to offer.
async function gate(c: C, next: () => Promise<void>) {
  if (!agentEngineEnabled(c.env)) return c.json({ error: 'agent_engine_off' }, 404);
  await next();
}
r.use('/tasks/:uid/offer', gate);
r.use('/task-offers', gate);
r.use('/task-offers/*', gate);

const say = (c: C, status: number, code: string, message: string) => refuse(c, status, { code, message });
const answer = (c: C, x: Refused) => say(c, x.status, x.code, x.message);
const person = (env: Env, id: number | null) => (id === null ? Promise.resolve(null)
  : env.DB.prepare('SELECT uid, name FROM users WHERE id = ?').bind(id).first<{ uid: string; name: string | null }>());
const card = async (env: Env, t: WorkTask) => (await workCards(env, [t]))[0];
const versionOf = (v: unknown): number | null => (Number.isSafeInteger(v) && Number(v) >= 0 ? Number(v) : null);

async function holder(env: Env, x: OfferRow) {
  if (x.from_kind === 'person') return { kind: 'person', person: await person(env, x.from_user_id) };
  if (x.from_kind === 'none') return { kind: 'none' };
  const a = await env.DB.prepare('SELECT uid, persona_key, first_name, last_name FROM team_agents WHERE id = ?').bind(x.from_agent_id)
    .first<{ uid: string; persona_key: string | null; first_name: string | null; last_name: string | null }>();
  return { kind: 'agent', agent: a ? { uid: a.uid, name: personaOf(a.persona_key)?.name || [a.first_name, a.last_name].filter(Boolean).join(' ') || null } : null };
}
async function dto(env: Env, x: OfferRow) {
  return {
    uid: x.uid, status: x.status, note: x.note, to: await person(env, x.to_user_id), offered_by: await person(env, x.offered_by),
    from: await holder(env, x), decline_reason: x.decline_reason, created_at: x.created_at, decided_at: x.decided_at,
  };
}
/** Text the caller may leave out: null when absent or blank, false when it is not text or too long. */
function optional(v: unknown): string | null | false {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string' || v.trim().length > OFFER_TEXT_MAX) return false;
  return v.trim() || null;
}
async function tell(env: Env, userId: number, by: number, title: string, t: WorkTask, uid: string) {
  if (userId === by) return;
  try {
    await notify(env, { userId, type: 'task_offer', title, body: t.title, link: `/projects/${t.project_id}/work?item=${t.uid}`,
      channels: ['in_app'], category: 'proactive_nudges', payload: { task_uid: t.uid, offer_uid: uid } });
  } catch { console.warn('[teams] task_offer_notice_failed'); }
}

r.get('/tasks/:uid/offer', async (c) => {
  try {
    const user = await requireAuth(c);
    const got = await editorsTask(c.env, user, c.req.param('uid'));
    if (!got.ok) return answer(c, got);
    const rows = await offersOf(c.env, got.task.id);
    const open = rows.find((x) => x.status === 'pending');
    return c.json({
      version: got.task.work_version,
      // `to_on_team`: false when the person asked has left since, so the editor knows to cancel and ask someone else.
      open: open ? { ...(await dto(c.env, open)), to_on_team: await onTeam(c.env, got.scope, open.to_user_id) } : null,
      history: await Promise.all(rows.filter((x) => x.status !== 'pending').map((x) => dto(c.env, x))),
    });
  } catch (e) { return mapError(c, e); }
});

r.post('/tasks/:uid/offer', async (c) => {
  try {
    const user = await requireAuth(c);
    const b = await readJsonObject(c);
    if (b instanceof Response) return b;
    const version = versionOf(b.version);
    if (version === null) return say(c, 400, 'version_required', 'Reload the task and try again.');
    const note = optional(b.note);
    if (note === false) return say(c, 400, 'invalid_note', `A note is at most ${OFFER_TEXT_MAX} characters.`);
    const to = typeof b.person_uid === 'string' && USER_UID.test(b.person_uid)
      ? await c.env.DB.prepare('SELECT * FROM users WHERE uid = ? AND is_active = 1').bind(b.person_uid).first<User>() : null;
    const done = await offerTask(c.env, user, c.req.param('uid'), to, { version, note });
    if (!done.ok) return answer(c, done);
    await tell(c.env, done.row.to_user_id, user.id, 'You were offered a task', done.task, done.row.uid);
    return c.json({ offer: await dto(c.env, done.row) }, 201);
  } catch (e) { return mapError(c, e); }
});

r.delete('/tasks/:uid/offer', async (c) => {
  try {
    const user = await requireAuth(c);
    const done = await cancelOffer(c.env, user, c.req.param('uid'));
    return done.ok ? c.json({ offer: await dto(c.env, done.row) }) : answer(c, done);
  } catch (e) { return mapError(c, e); }
});

r.get('/task-offers', async (c) => {
  try {
    const user = await requireAuth(c);
    const waiting = await waitingFor(c.env, user);
    const items = [];
    for (const g of waiting.items) items.push({ offer: await dto(c.env, g.row), project: { id: g.scope.id, name: g.scope.name }, task: await card(c.env, g.task) });
    return c.json({ items, more: waiting.more });
  } catch (e) { return mapError(c, e); }
});

r.get('/task-offers/:uid', async (c) => {
  try {
    const user = await requireAuth(c);
    const got = await askedOf(c.env, user, c.req.param('uid'));
    if (!got.ok) return answer(c, got);
    return c.json({ offer: await dto(c.env, got.row), project: { id: got.scope.id, name: got.scope.name }, task: await card(c.env, got.task) });
  } catch (e) { return mapError(c, e); }
});

r.post('/task-offers/:uid/accept', async (c) => {
  try {
    const user = await requireAuth(c);
    const b = await readJsonObject(c);
    if (b instanceof Response) return b;
    const version = versionOf(b.version);
    if (version === null) return say(c, 400, 'version_required', 'Read the task again, then accept.');
    const done = await acceptOffer(c.env, user, c.req.param('uid'), version);
    if (!done.ok) return answer(c, done);
    await tell(c.env, done.row.offered_by, user.id, `${user.name || 'The person you asked'} accepted a task`, done.task, done.row.uid);
    return c.json({ offer: await dto(c.env, done.row), task: await card(c.env, done.task) });
  } catch (e) { return mapError(c, e); }
});

r.post('/task-offers/:uid/decline', async (c) => {
  try {
    const user = await requireAuth(c);
    const b = await readJsonObject(c);
    if (b instanceof Response) return b;
    const reason = optional(b.reason);
    if (reason === false) return say(c, 400, 'invalid_reason', `A reason is at most ${OFFER_TEXT_MAX} characters.`);
    const done = await declineOffer(c.env, user, c.req.param('uid'), reason);
    if (!done.ok) return answer(c, done);
    await tell(c.env, done.row.offered_by, user.id, `${user.name || 'The person you asked'} declined a task`, done.task, done.row.uid);
    return c.json({ offer: await dto(c.env, done.row) });
  } catch (e) { return mapError(c, e); }
});

export const mount: RouteMount = { path: '/api/teams', router: r };
export default r;
