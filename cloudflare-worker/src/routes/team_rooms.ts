/**
 * /api/team-rooms — team rooms (D9281, #9281): one room per company and one per project, where the space's people
 * and agents talk. Membership is re-read on every request (`services/teamRooms.ts`); nothing is stored per room.
 *
 *   GET    /?scope=&id=                     the space's room (an empty list until someone opens it), with its audience
 *   POST   /                                { scope, id, name? } open the space's room; the existing one if it has one
 *   GET    /:uid/messages?before=&limit=    one page of messages, oldest first within the page, from the first message
 *   POST   /:uid/messages                   { body, mentions? } post as yourself; at most 20 a minute
 *   DELETE /:uid/messages/:messageUid       delete your own message (its body is cleared, its place kept)
 *
 * A room uid answers 404 `room_not_found` to a stranger, a former member and a uid that does not exist alike. A space
 * the caller is not in answers 403 `space_not_member` on the list and the open, as `/api/eadwyn` does (D9277); that
 * names only the caller's own claim. A support session reads but never writes. Every answer that shows a room
 * carries its audience line ("3 people, 1 agent"). No agent replies here (#9283).
 */
import { Hono } from 'hono';
import type { Context } from 'hono';
import type { Env, User } from '../types';
import { requireAuth, selectJwt } from '../auth';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';
import { parseSpaceRef, publicSpace, SPACE_REFUSALS } from '../services/eadwynSpace';
import {
  checkMentions,
  authorName,
  insertMessage,
  memberSpace,
  MESSAGE_MAX,
  openRoom,
  PAGE_DEFAULT,
  PAGE_MAX,
  pageMessages,
  publicAudience,
  POSTS_PER_MINUTE,
  publicMessage,
  publicRoom,
  recentPosts,
  ROOM_NAME_MAX,
  ROOM_REFUSALS,
  roomForMember,
  roomOfSpace,
} from '../services/teamRooms';

const teamRooms = new Hono<{ Bindings: Env }>();

async function writeRefusal(c: Context<{ Bindings: Env }>): Promise<Response | null> {
  if ((await selectJwt(c))?.payload?.impersonated_by) {
    return refuse(c, 403, { code: 'support_session_refused', message: ROOM_REFUSALS.support_session_refused });
  }
  return null;
}

const notFound = (c: Context<{ Bindings: Env }>) => refuse(c, 404, { code: 'room_not_found', message: ROOM_REFUSALS.room_not_found });

teamRooms.get('/', async (c) => {
  const user: User = await requireAuth(c);
  const ref = parseSpaceRef(c.req.query('scope'), c.req.query('id'));
  if (!ref) return refuse(c, 400, { code: 'space_invalid', message: SPACE_REFUSALS.space_invalid });
  const found = await memberSpace(c.env, user, ref);
  if (!found) return refuse(c, 403, { code: 'space_not_member', message: SPACE_REFUSALS.space_not_member });
  const room = await roomOfSpace(c.env, ref);
  return c.json({
    rooms: room ? [publicRoom(room, found.space, found.team)] : [],
    space: publicSpace(found.space),
    audience: publicAudience(found.team),
  });
});

teamRooms.post('/', async (c) => {
  const user: User = await requireAuth(c);
  const refused = await writeRefusal(c);
  if (refused) return refused;
  const body = (await c.req.json().catch(() => ({}))) as { scope?: unknown; id?: unknown; name?: unknown };
  const ref = parseSpaceRef(body.scope, body.id);
  if (!ref) return refuse(c, 400, { code: 'space_invalid', message: SPACE_REFUSALS.space_invalid });
  let name: string | null = null;
  if (body.name !== undefined && body.name !== null) {
    name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name || name.length > ROOM_NAME_MAX) return refuse(c, 400, { code: 'room_name_invalid', message: ROOM_REFUSALS.room_name_invalid });
  }
  const found = await memberSpace(c.env, user, ref);
  if (!found) return refuse(c, 403, { code: 'space_not_member', message: SPACE_REFUSALS.space_not_member });
  const { room, created } = await openRoom(c.env, user, found.space, name);
  return c.json({ room: publicRoom(room, found.space, found.team), created }, created ? 201 : 200);
});

teamRooms.get('/:uid/messages', async (c) => {
  const user: User = await requireAuth(c);
  const found = await roomForMember(c.env, user, c.req.param('uid'));
  if (!found) return notFound(c);
  const raw = Number(c.req.query('limit') ?? PAGE_DEFAULT);
  const limit = Number.isInteger(raw) && raw >= 1 ? Math.min(raw, PAGE_MAX) : PAGE_DEFAULT;
  const page = await pageMessages(c.env, found.room.id, c.req.query('before') || null, limit);
  if (page === 'before_invalid') return refuse(c, 400, { code: 'before_invalid', message: ROOM_REFUSALS.before_invalid });
  return c.json({
    room: publicRoom(found.room, found.space, found.team),
    messages: page.rows.map((m) => publicMessage(m, found.team, user.id)),
    next_before: page.next_before,
  });
});

teamRooms.post('/:uid/messages', async (c) => {
  const user: User = await requireAuth(c);
  const refused = await writeRefusal(c);
  if (refused) return refused;
  const found = await roomForMember(c.env, user, c.req.param('uid'));
  if (!found) return notFound(c);
  const body = (await c.req.json().catch(() => ({}))) as { body?: unknown; mentions?: unknown };
  const text = typeof body.body === 'string' ? body.body.trim() : '';
  if (!text) return refuse(c, 400, { code: 'message_empty', message: ROOM_REFUSALS.message_empty });
  if (text.length > MESSAGE_MAX) return refuse(c, 400, { code: 'message_too_long', message: ROOM_REFUSALS.message_too_long });
  const mentions = checkMentions(body.mentions, found.team);
  if (typeof mentions === 'string') return refuse(c, 400, { code: mentions, message: ROOM_REFUSALS[mentions] });
  if ((await recentPosts(c.env, user.id)) >= POSTS_PER_MINUTE) {
    c.header('Retry-After', '60');
    return refuse(c, 429, { code: 'room_rate_limited', message: ROOM_REFUSALS.room_rate_limited });
  }
  const row = await insertMessage(c.env, found.room.id, {
    kind: 'human', userId: user.id, name: await authorName(c.env, user.id), body: text, mentions,
  });
  return c.json({ room: publicRoom(found.room, found.space, found.team), message: publicMessage(row, found.team, user.id) }, 201);
});

teamRooms.delete('/:uid/messages/:messageUid', async (c) => {
  const user: User = await requireAuth(c);
  const refused = await writeRefusal(c);
  if (refused) return refused;
  const found = await roomForMember(c.env, user, c.req.param('uid'));
  if (!found) return notFound(c);
  const msg = await c.env.DB.prepare(
    'SELECT id, author_kind, author_user_id, deleted_at FROM team_room_messages WHERE uid = ? AND room_id = ?',
  ).bind(c.req.param('messageUid'), found.room.id).first<{ id: number; author_kind: string; author_user_id: number | null; deleted_at: string | null }>();
  if (!msg) return refuse(c, 404, { code: 'message_not_found', message: ROOM_REFUSALS.message_not_found });
  if (msg.author_kind !== 'human' || Number(msg.author_user_id) !== user.id) {
    return refuse(c, 403, { code: 'message_not_yours', message: ROOM_REFUSALS.message_not_yours });
  }
  if (msg.deleted_at == null) {
    await c.env.DB.prepare(
      "UPDATE team_room_messages SET body = NULL, cites_json = '[]', mentions_json = '[]', deleted_at = datetime('now') WHERE id = ? AND author_user_id = ?",
    ).bind(msg.id, user.id).run();
  }
  return c.json({ deleted: true });
});

export default teamRooms;

export const mount: RouteMount = { path: '/api/team-rooms', router: teamRooms };
