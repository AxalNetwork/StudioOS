/**
 * D9281 (#9281) — `/api/team-rooms`: the shared room of a company or a project, where its people and agents talk.
 *
 *   GET    /api/team-rooms?scope=&id=                       the space's room (`room: null` before anyone opens it)
 *   POST   /api/team-rooms                                  { scope, id, name? } open the space's room (one per space)
 *   GET    /api/team-rooms/:uid/messages?before=            the history, newest first, 50 a page, from the start
 *   POST   /api/team-rooms/:uid/messages                    { body, cites? } post as yourself, rate-limited
 *                                                           with { mention: { agent, approver, module?, option? }, request_key } the
 *                                                           message asks that agent (#9283): one task and one run, or the reason not
 *   GET    /api/team-rooms/:uid/agents                      who can be asked: this space's agents, whether each is ready, its
 *                                                           actions and who may approve
 *   DELETE /api/team-rooms/:uid/messages/:messageUid        delete your own message (its place and author stay)
 *
 * Membership is the space's, re-read on every request (`resolveSpace`, D9277) and narrowed to its audience: a room
 * never stores who is in it, so a former member, or an admin who is not on the team, gets 404 as a stranger does. Every answer carries the audience line ("3 people, 1 agent"). An agent
 * speaks here only when a person asked it and the approver they named kept its answer (`services/teamRoomRequests.ts`). A personal Eadwyn chat or an interview never moves into a room.
 */
import { Hono } from 'hono';
import type { Env } from '../types';
import { onSupportSession, requireAuth } from '../auth';
import { refuse } from '../util/refusal';
import { readJsonObjectOrNull } from '../util/jsonBody';
import type { RouteMount } from '../util/routeRegistry';
import { agentRuntime, type AgentRuntime } from '../agents/runtime';
import { REQUEST_REFUSALS, SUPPORT_REFUSAL, askInRoom, requestsOf, roomAgents, withdrawRequest } from '../services/teamRoomRequests';
import { parseSpaceRef, publicSpace, resolveSpace, spaceColumns, spaceRefOfRow, type Space } from '../services/eadwynSpace';
import {
  MESSAGE_BODY_MAX,
  MESSAGE_PAGE,
  POSTS_PER_MINUTE,
  ROOM_NAME_MAX,
  ROOM_REFUSALS,
  isRoomMember,
  parseCites,
  publicAudience,
  publicMessage,
  readAudience,
  roomByUid,
  roomOfSpace,
  type MessageRow,
  type RoomRow,
} from '../services/teamRooms';

/** The runtime a request is admitted through; tests pass their own. */
let runtime: (env: Env) => Promise<AgentRuntime> = agentRuntime;
/** Tests only. */
export function __setTeamRoomRuntime(r: typeof runtime | null) { runtime = r ?? agentRuntime; }

const teamRooms = new Hono<{ Bindings: Env }>();

type Code = keyof typeof ROOM_REFUSALS;
const no = (c: any, status: number, code: Code) => refuse(c, status, { code, message: ROOM_REFUSALS[code] });

function newUid(): string {
  return crypto.randomUUID().replace(/-/g, '');
}

function publicRoom(room: RoomRow, space: Space) {
  return { uid: room.uid, name: room.name, space: publicSpace(space), created_at: room.created_at, archived: !!room.archived_at };
}

/** The space, with its audience, if the caller is on its team now: able to read it AND in its audience. */
async function requireTeamAccess(c: any, user: any, ref: Parameters<typeof resolveSpace>[2]) {
  const space = await resolveSpace(c.env, user, ref);
  if (!space) return null;
  const audience = await readAudience(c.env, space);
  return isRoomMember(audience, Number(user.id)) ? { space, audience } : null;
}

/** The room named by `:uid`, with its space and audience, if the caller is on its team now. */
async function requireRoomAccess(c: any, user: any) {
  const room = await roomByUid(c.env, c.req.param('uid'));
  if (!room) return null;
  const team = await requireTeamAccess(c, user, spaceRefOfRow(room));
  return team ? { room, ...team } : null;
}

teamRooms.get('/', async (c) => {
  const user = await requireAuth(c);
  const ref = parseSpaceRef(c.req.query('scope'), c.req.query('id'));
  if (!ref) return no(c, 400, 'space_invalid');
  const team = await requireTeamAccess(c, user, ref);
  if (!team) return no(c, 404, 'not_found');
  const { space, audience } = team;
  const room = await roomOfSpace(c.env, ref);
  return c.json({ room: room ? publicRoom(room, space) : null, space: publicSpace(space), audience: publicAudience(audience) });
});

teamRooms.post('/', async (c) => {
  const user = await requireAuth(c);
  const body = await readJsonObjectOrNull<{ scope?: unknown; id?: unknown; name?: unknown }>(c);
  const ref = parseSpaceRef(body?.scope, body?.id);
  if (!ref) return no(c, 400, 'space_invalid');
  const team = await requireTeamAccess(c, user, ref);
  if (!team) return no(c, 404, 'not_found');
  const { space, audience } = team;
  const existing = await roomOfSpace(c.env, ref);
  if (existing) return c.json({ room: publicRoom(existing, space), audience: publicAudience(audience), created: false });
  const given = typeof body?.name === 'string' ? body.name.trim() : '';
  if (given.length > ROOM_NAME_MAX) return no(c, 400, 'name_too_long');
  const name = (given || `Everyone in ${space.name || (space.scope === 'company' ? 'this company' : 'this project')}`).slice(0, ROOM_NAME_MAX);
  const cols = spaceColumns(ref);
  // One room per space: the unique index holds it, so a second opener racing this one reads the first's room.
  await c.env.DB.prepare(
    `INSERT OR IGNORE INTO team_rooms (uid, scope_kind, company_id, project_id, name, created_by) VALUES (?, ?, ?, ?, ?, ?)`,
  ).bind(newUid(), cols.scope_kind, cols.company_id, cols.project_id, name, Number(user.id)).run();
  const room = (await roomOfSpace(c.env, ref))!;
  return c.json({ room: publicRoom(room, space), audience: publicAudience(audience), created: true }, 201);
});

teamRooms.get('/:uid/messages', async (c) => {
  const user = await requireAuth(c);
  const open = await requireRoomAccess(c, user);
  if (!open) return no(c, 404, 'not_found');
  const beforeUid = c.req.query('before');
  let beforeId: number | null = null;
  if (beforeUid) {
    const at = await c.env.DB.prepare('SELECT id FROM team_room_messages WHERE uid = ? AND room_id = ?')
      .bind(beforeUid, open.room.id).first<{ id: number }>();
    if (!at) return no(c, 400, 'before_invalid');
    beforeId = Number(at.id);
  }
  // Full history (the owner's decision 3): a new member reads the room from its first message.
  const rows = await c.env.DB.prepare(
    `SELECT id, uid, author_kind, author_user_id, author_agent_id, author_name, body, cites_json, created_at, deleted_at
       FROM team_room_messages WHERE room_id = ? AND (? IS NULL OR id < ?)
      ORDER BY id DESC LIMIT ?`,
  ).bind(open.room.id, beforeId, beforeId, MESSAGE_PAGE + 1).all<MessageRow>();
  const list = rows.results ?? [];
  const page = list.slice(0, MESSAGE_PAGE);
  const audience = open.audience;
  const asked = await requestsOf(c.env, page.map((m) => m.id));
  return c.json({
    room: publicRoom(open.room, open.space),
    audience: publicAudience(audience),
    messages: page.map((m) => ({ ...publicMessage(m, audience, Number(user.id)), ...(asked.get(m.id) ?? { request: null, reply: null }) })),
    next_before: list.length > MESSAGE_PAGE ? page[page.length - 1].uid : null,
  });
});

teamRooms.get('/:uid/agents', async (c) => {
  const user = await requireAuth(c);
  const open = await requireRoomAccess(c, user);
  if (!open) return no(c, 404, 'not_found');
  return c.json({ agents: await roomAgents(c.env, open.space, open.audience, Number(user.id)), audience: publicAudience(open.audience) });
});

teamRooms.post('/:uid/messages', async (c) => {
  const user = await requireAuth(c);
  const open = await requireRoomAccess(c, user);
  if (!open) return no(c, 404, 'not_found');
  if (await onSupportSession(c, Number(user.id))) return refuse(c, 403, SUPPORT_REFUSAL); // the message would carry the member's name
  if (open.room.archived_at) return no(c, 409, 'room_archived');
  const body = await readJsonObjectOrNull<{ body?: unknown; cites?: unknown; mention?: unknown; request_key?: unknown }>(c);
  const text = typeof body?.body === 'string' ? body.body.trim() : '';
  if (!text) return no(c, 400, 'body_required');
  if (text.length > MESSAGE_BODY_MAX) return no(c, 400, 'body_too_long');
  const cites = parseCites(body?.cites);
  if (!cites) return no(c, 400, 'cites_invalid');
  const recent = await c.env.DB.prepare(
    `SELECT COUNT(*) AS n FROM team_room_messages
      WHERE author_user_id = ? AND datetime(created_at) > datetime('now', '-60 seconds')`,
  ).bind(Number(user.id)).first<{ n: number }>();
  if (Number(recent?.n ?? 0) >= POSTS_PER_MINUTE) return no(c, 429, 'rate_limited');
  const me = await c.env.DB.prepare('SELECT COALESCE(display_name, name) AS name FROM users WHERE id = ?')
    .bind(Number(user.id)).first<{ name: string | null }>();
  const authorName = (me?.name ?? '').slice(0, 120) || null;
  let uid = newUid();
  let created = true;
  if (body?.mention != null) {
    const asked = await askInRoom(c.env, {
      room: open.room, space: open.space, audience: open.audience, userId: Number(user.id), authorName, text, cites,
      mention: body.mention, requestKey: body.request_key,
    }, runtime);
    if (!asked.ok) return refuse(c, asked.status, { code: asked.code, message: REQUEST_REFUSALS[asked.code] });
    uid = asked.messageUid;
    created = asked.created;
  } else {
    await c.env.DB.prepare(
      `INSERT INTO team_room_messages (uid, room_id, author_kind, author_user_id, author_name, body, cites_json)
       VALUES (?, ?, 'human', ?, ?, ?, ?)`,
    ).bind(uid, open.room.id, Number(user.id), authorName, text, JSON.stringify(cites)).run();
  }
  const row = (await c.env.DB.prepare(
    `SELECT id, uid, author_kind, author_user_id, author_agent_id, author_name, body, cites_json, created_at, deleted_at
       FROM team_room_messages WHERE uid = ?`,
  ).bind(uid).first<MessageRow>())!;
  const audience = open.audience;
  const info = body?.mention != null ? (await requestsOf(c.env, [row.id])).get(row.id) : null;
  return c.json({ message: { ...publicMessage(row, audience, Number(user.id)), ...(info ?? { request: null, reply: null }) }, audience: publicAudience(audience) }, created ? 201 : 200);
});

teamRooms.delete('/:uid/messages/:messageUid', async (c) => {
  const user = await requireAuth(c);
  const open = await requireRoomAccess(c, user);
  if (!open) return no(c, 404, 'not_found');
  const m = await c.env.DB.prepare(
    'SELECT id, author_kind, author_user_id, deleted_at FROM team_room_messages WHERE uid = ? AND room_id = ?',
  ).bind(c.req.param('messageUid'), open.room.id).first<{ id: number; author_kind: string; author_user_id: number | null; deleted_at: string | null }>();
  if (!m) return no(c, 404, 'not_found');
  if (m.author_kind !== 'human' || Number(m.author_user_id) !== Number(user.id)) return no(c, 403, 'not_your_message');
  if (!m.deleted_at) {
    await c.env.DB.prepare(
      "UPDATE team_room_messages SET body = '', cites_json = '[]', deleted_at = datetime('now') WHERE id = ? AND deleted_at IS NULL",
    ).bind(m.id).run();
  }
  await withdrawRequest(c.env, m.id); // #9283: also after a delete that stopped before this line
  const audience = open.audience;
  return c.json({ deleted: true, audience: publicAudience(audience) });
});

export default teamRooms;

export const mount: RouteMount = { path: '/api/team-rooms', router: teamRooms };
