/**
 * D9281 (#9281) — team rooms: one room per company and one per project, where the space's people and agents talk.
 *
 * MEMBERSHIP IS DERIVED, NEVER STORED PER ROOM. Every request re-reads it from the space's own records:
 *   people   company  a `user_company_links` row of an active account, for a company that is not archived;
 *            project  the project's owner (the active accounts whose `founder_id` is the project's) and its accepted
 *                     `project_members`, for a project that is not in Trash.
 *   agents   the space's `team_agents` that are not removed (712), of exactly that scope.
 * A person reads a room when `resolveSpace` (D9277, `services/eadwynSpace.ts`) lets them into the space AND they are
 * one of its people. The second test is what keeps staff out: `canAccessProject` lets an admin read any project,
 * but an admin who is not on a project's team is not in its room. There is no inheritance either way: a project's
 * people are not in its company's room, and a company's people are not in its projects' rooms.
 *
 * A former member, a stranger and a uid that does not exist all read the same: `null` here, 404 at the route.
 *
 * HISTORY (owner, #9281 answers 3 and 5). A member reads the room from its first message. A message keeps its
 * author's name as it was when posted; `on_team` is read now, so a removed person's or agent's message is marked
 * "no longer on this team" and keeps its meaning. A member deletes their own message: the body is cleared and the
 * row stays, so the thread keeps its order.
 *
 * NO AGENT REPLIES HERE (#9283). `postAgentMessage` is the one way an agent's words enter a room, for #9283 to call;
 * it refuses an agent of any other space. A mention selects an agent of the room and grants it nothing.
 */
import type { Env, User } from '../types';
import { resolveSpace, publicSpace, type Space, type SpaceRef } from './eadwynSpace';

type Member = Pick<User, 'id' | 'role' | 'founder_id'>;

/** Longest message, in characters (the table's CHECK holds the same). */
export const MESSAGE_MAX = 4000;
export const ROOM_NAME_MAX = 80;
/** A page of messages: the default and the most a request may ask for. */
export const PAGE_DEFAULT = 50;
export const PAGE_MAX = 100;
/** Posting limit: this many messages per person per minute, across every room. */
export const POSTS_PER_MINUTE = 20;
/** Most agents one message may mention. */
export const MENTIONS_MAX = 5;

export const ROOM_REFUSALS = Object.freeze({
  room_not_found: 'That room does not exist, or you are not on its team.',
  message_not_found: 'That message does not exist in this room.',
  message_not_yours: 'You can delete only your own messages.',
  message_empty: 'Write a message first.',
  message_too_long: `A message holds at most ${MESSAGE_MAX.toLocaleString('en-US')} characters.`,
  room_name_invalid: `A room name holds 1 to ${ROOM_NAME_MAX} characters.`,
  mention_not_in_room: 'You can mention only an agent that works in this company or project.',
  mentions_invalid: `Mention at most ${MENTIONS_MAX} agents, by their id.`,
  room_rate_limited: `You can post ${POSTS_PER_MINUTE} messages a minute. Wait a moment and send it again.`,
  before_invalid: 'That page cursor is not a message in this room.',
  support_session_refused: 'A support session can read a room but cannot write in it.',
  agent_not_in_room: 'That agent does not work in this company or project, so nothing was posted.',
});

export const NO_LONGER_ON_TEAM = 'no longer on this team';

export interface RoomRow {
  id: number;
  uid: string;
  scope_kind: string;
  company_id: number | null;
  project_id: number | null;
  name: string;
  created_at: string;
  archived_at: string | null;
}

export interface MessageRow {
  id: number;
  uid: string;
  author_kind: 'human' | 'agent' | 'system';
  author_user_id: number | null;
  author_agent_id: number | null;
  author_name: string | null;
  body: string | null;
  cites_json: string;
  mentions_json: string;
  created_at: string;
  deleted_at: string | null;
}

export interface Team {
  /** The people's account ids, now. */
  people: Set<number>;
  /** The agents that are not removed, now: id → uid. */
  agents: Map<number, { uid: string; status: string; name: string }>;
}

const newUid = () => crypto.randomUUID().replace(/-/g, '');

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** "3 people, 1 agent". */
export function audienceLine(people: number, agents: number): string {
  return `${plural(people, 'person', 'people')}, ${plural(agents, 'agent', 'agents')}`;
}

export function agentName(a: { first_name?: string | null; last_name?: string | null; role_key?: string | null }): string {
  const full = [a.first_name, a.last_name].map((s) => String(s ?? '').trim()).filter(Boolean).join(' ');
  return full || String(a.role_key ?? 'Agent');
}

/** The space's people and agents, read now. */
export async function readTeam(env: Env, space: SpaceRef): Promise<Team> {
  const people = new Set<number>();
  if (space.scope === 'company') {
    const rows = await env.DB.prepare(
      `SELECT l.user_id AS id FROM user_company_links l JOIN users u ON u.id = l.user_id
        WHERE l.company_id = ? AND u.is_active = 1`,
    ).bind(space.id).all<{ id: number }>();
    for (const r of rows.results ?? []) people.add(Number(r.id));
  } else {
    const rows = await env.DB.prepare(
      `SELECT u.id AS id FROM projects p JOIN users u ON u.founder_id = p.founder_id
        WHERE p.id = ? AND p.founder_id IS NOT NULL AND u.is_active = 1
       UNION
       SELECT m.user_id AS id FROM project_members m JOIN users u ON u.id = m.user_id
        WHERE m.project_id = ? AND m.status = 'accepted' AND u.is_active = 1`,
    ).bind(space.id, space.id).all<{ id: number }>();
    for (const r of rows.results ?? []) people.add(Number(r.id));
  }
  const agentRows = await env.DB.prepare(
    `SELECT id, uid, status, first_name, last_name, role_key FROM team_agents
      WHERE scope_kind = ? AND (CASE WHEN scope_kind = 'company' THEN company_id ELSE project_id END) = ?
        AND status <> 'removed'`,
  ).bind(space.scope, space.id).all<{ id: number; uid: string; status: string; first_name: string | null; last_name: string | null; role_key: string }>();
  const agents = new Map<number, { uid: string; status: string; name: string }>();
  for (const a of agentRows.results ?? []) agents.set(Number(a.id), { uid: a.uid, status: a.status, name: agentName(a) });
  return { people, agents };
}

/** The space, if the caller is one of its people now; null otherwise. Also returns the team it read. */
export async function memberSpace(env: Env, user: Member, ref: SpaceRef | null): Promise<{ space: Space; team: Team } | null> {
  if (!ref || typeof user?.id !== 'number') return null;
  const space = await resolveSpace(env, user, ref);
  if (!space) return null;
  const team = await readTeam(env, ref);
  if (!team.people.has(user.id)) return null;
  return { space, team };
}

function roomRef(room: Pick<RoomRow, 'scope_kind' | 'company_id' | 'project_id'>): SpaceRef | null {
  if (room.scope_kind === 'company' && room.company_id != null) return { scope: 'company', id: Number(room.company_id) };
  if (room.scope_kind === 'project' && room.project_id != null) return { scope: 'project', id: Number(room.project_id) };
  return null;
}

/** The space's live room, or null when it has none yet. */
export async function roomOfSpace(env: Env, ref: SpaceRef): Promise<RoomRow | null> {
  return (await env.DB.prepare(
    `SELECT id, uid, scope_kind, company_id, project_id, name, created_at, archived_at FROM team_rooms
      WHERE scope_kind = ? AND (CASE WHEN scope_kind = 'company' THEN company_id ELSE project_id END) = ?
        AND archived_at IS NULL LIMIT 1`,
  ).bind(ref.scope, ref.id).first<RoomRow>()) ?? null;
}

/** A room by uid, if the caller is on its team now. Null for a stranger, a former member and a missing uid alike. */
export async function roomForMember(env: Env, user: Member, uid: string): Promise<{ room: RoomRow; space: Space; team: Team } | null> {
  if (typeof uid !== 'string' || !/^[0-9a-f]{32}$/.test(uid)) return null;
  const room = await env.DB.prepare(`SELECT id, uid, scope_kind, company_id, project_id, name, created_at, archived_at FROM team_rooms WHERE uid = ? AND archived_at IS NULL`)
    .bind(uid).first<RoomRow>();
  if (!room) return null;
  const found = await memberSpace(env, user, roomRef(room));
  return found ? { room, ...found } : null;
}

/** Who reads the space's room now: `{ people, agents, line }`. */
export function publicAudience(team: Team) {
  return { people: team.people.size, agents: team.agents.size, line: audienceLine(team.people.size, team.agents.size) };
}

export function publicRoom(room: RoomRow, space: Space, team: Team) {
  return { uid: room.uid, name: room.name, space: publicSpace(space), created_at: room.created_at, audience: publicAudience(team) };
}

/** The space's room, created on first use. `created` is false when it already existed (one room per space). */
export async function openRoom(env: Env, user: Member, space: Space, name: string | null): Promise<{ room: RoomRow; created: boolean }> {
  const existing = await roomOfSpace(env, space);
  if (existing) return { room: existing, created: false };
  const roomName = name ?? `Everyone in ${space.name ?? (space.scope === 'company' ? 'this company' : 'this project')}`.slice(0, ROOM_NAME_MAX);
  const uid = newUid();
  // The partial unique index holds one live room per space; a race loses here and reads the winner.
  await env.DB.prepare(
    `INSERT OR IGNORE INTO team_rooms (uid, scope_kind, company_id, project_id, name, created_by) VALUES (?, ?, ?, ?, ?, ?)`,
  ).bind(uid, space.scope, space.scope === 'company' ? space.id : null, space.scope === 'project' ? space.id : null, roomName, user.id).run();
  const room = await roomOfSpace(env, space);
  if (!room) throw new Error('team_room_not_written');
  return { room, created: room.uid === uid };
}

function parseList(raw: string | null | undefined): unknown[] {
  try {
    const v = JSON.parse(raw ?? '[]');
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/** One message as a member reads it. */
export function publicMessage(m: MessageRow, team: Team, viewerId: number) {
  let onTeam: boolean;
  if (m.author_kind === 'human') onTeam = m.author_user_id != null && team.people.has(Number(m.author_user_id));
  else if (m.author_kind === 'agent') onTeam = m.author_agent_id != null && team.agents.has(Number(m.author_agent_id));
  else onTeam = true;
  const deleted = m.deleted_at != null;
  return {
    uid: m.uid,
    author: {
      kind: m.author_kind,
      name: m.author_kind === 'system' ? null : m.author_name,
      on_team: onTeam,
      note: onTeam ? null : NO_LONGER_ON_TEAM,
      is_you: m.author_kind === 'human' && Number(m.author_user_id) === viewerId,
    },
    body: deleted ? null : m.body,
    deleted,
    cites: deleted ? [] : parseList(m.cites_json),
    mentions: deleted ? [] : parseList(m.mentions_json),
    created_at: m.created_at,
  };
}

/**
 * One page of a room's messages, oldest first within the page. `before` is a message uid in this room; the page is
 * the messages just older than it. `next_before` names the page after, or null at the room's first message.
 */
export async function pageMessages(env: Env, roomId: number, before: string | null, limit: number): Promise<{ rows: MessageRow[]; next_before: string | null } | 'before_invalid'> {
  let beforeId: number | null = null;
  if (before) {
    const b = await env.DB.prepare('SELECT id FROM team_room_messages WHERE uid = ? AND room_id = ?').bind(before, roomId).first<{ id: number }>();
    if (!b) return 'before_invalid';
    beforeId = Number(b.id);
  }
  const rows = (await env.DB.prepare(
    `SELECT id, uid, author_kind, author_user_id, author_agent_id, author_name, body, cites_json, mentions_json, created_at, deleted_at FROM team_room_messages WHERE room_id = ? AND (? IS NULL OR id < ?) ORDER BY id DESC LIMIT ?`,
  ).bind(roomId, beforeId, beforeId, limit + 1).all<MessageRow>()).results ?? [];
  const more = rows.length > limit;
  const page = rows.slice(0, limit).reverse();
  return { rows: page, next_before: more && page.length ? page[0].uid : null };
}

/** How many messages the person posted in the last minute, in any room. */
export async function recentPosts(env: Env, userId: number): Promise<number> {
  const r = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM team_room_messages
      WHERE author_user_id = ? AND author_kind = 'human' AND datetime(created_at) > datetime('now', '-1 minute')`,
  ).bind(userId).first<{ n: number }>();
  return Number(r?.n ?? 0);
}

export async function authorName(env: Env, userId: number): Promise<string> {
  const u = await env.DB.prepare('SELECT display_name, name FROM users WHERE id = ?').bind(userId).first<{ display_name: string | null; name: string | null }>();
  return String(u?.display_name || u?.name || 'Member').slice(0, 120);
}

/** Mentions: agent uids of the room's own active agents, or the refusal code. */
export function checkMentions(raw: unknown, team: Team): string[] | 'mentions_invalid' | 'mention_not_in_room' {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > MENTIONS_MAX || raw.some((x) => typeof x !== 'string')) return 'mentions_invalid';
  const active = new Set([...team.agents.values()].filter((a) => a.status === 'active').map((a) => a.uid));
  const uids = [...new Set(raw as string[])];
  return uids.every((u) => active.has(u)) ? uids : 'mention_not_in_room';
}

export async function insertMessage(env: Env, roomId: number, m: {
  kind: 'human' | 'agent' | 'system'; userId?: number | null; agentId?: number | null; name: string | null;
  body: string; cites?: unknown[]; mentions?: string[];
}): Promise<MessageRow> {
  const uid = newUid();
  await env.DB.prepare(
    `INSERT INTO team_room_messages (uid, room_id, author_kind, author_user_id, author_agent_id, author_name, body, cites_json, mentions_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(uid, roomId, m.kind, m.userId ?? null, m.agentId ?? null, m.name, m.body, JSON.stringify(m.cites ?? []), JSON.stringify(m.mentions ?? [])).run();
  const row = await env.DB.prepare(`SELECT id, uid, author_kind, author_user_id, author_agent_id, author_name, body, cites_json, mentions_json, created_at, deleted_at FROM team_room_messages WHERE uid = ?`).bind(uid).first<MessageRow>();
  if (!row) throw new Error('team_room_message_not_written');
  return row;
}

/**
 * For #9283: an agent's words in a room. The agent must be a live agent of the room's own space, read now; an agent
 * of a sibling project, of the company above a project, or one that was removed posts nothing.
 */
export async function postAgentMessage(env: Env, roomUid: string, agentId: number, body: string, cites: unknown[] = []): Promise<{ ok: true; message: MessageRow } | { ok: false; code: 'room_not_found' | 'agent_not_in_room' | 'message_empty' | 'message_too_long' }> {
  const room = await env.DB.prepare(`SELECT id, uid, scope_kind, company_id, project_id, name, created_at, archived_at FROM team_rooms WHERE uid = ? AND archived_at IS NULL`).bind(roomUid).first<RoomRow>();
  const ref = room ? roomRef(room) : null;
  if (!room || !ref) return { ok: false, code: 'room_not_found' };
  const text = String(body ?? '').trim();
  if (!text) return { ok: false, code: 'message_empty' };
  if (text.length > MESSAGE_MAX) return { ok: false, code: 'message_too_long' };
  const team = await readTeam(env, ref);
  const agent = team.agents.get(Number(agentId));
  if (!agent || agent.status !== 'active') return { ok: false, code: 'agent_not_in_room' };
  const message = await insertMessage(env, room.id, { kind: 'agent', agentId: Number(agentId), name: agent.name, body: text, cites });
  return { ok: true, message };
}
