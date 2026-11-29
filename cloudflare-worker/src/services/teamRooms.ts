/**
 * D9281 (#9281) — team rooms: the one shared room of a company or a project, its audience derived on every read,
 * and its messages with their authors kept after they leave.
 *
 * A room belongs to exactly one space, the D9277 shape (`services/eadwynSpace.ts`): who may read or post is the
 * space's own membership, re-read on every request through `resolveSpace`, and never stored per room. So a person
 * removed from the company or the project gets the same 404 as a stranger on their next request.
 *
 * The audience is what the room answers with each time ("3 people, 1 agent"):
 *   company  every member linked to the company (`user_company_links`).
 *   project  the venture's founder-owner (`users.founder_id = projects.founder_id`) and every accepted
 *            `project_members` row.
 *   agents   the space's own `team_agents` with status 'active'. An agent of a sibling project, or of the project's
 *            company, is in a different space and is not counted.
 * An admin who reads a room through their role is not in its audience: they are not a member of the space.
 *
 * An author who is no longer on the team stays named (the owner's decision 5): a message keeps the name it was
 * written under, and each read marks it `on_team: false` when that person or agent is no longer in the audience.
 */
import type { Env } from '../types';
import type { Space, SpaceRef } from './eadwynSpace';

export const ROOM_NAME_MAX = 120;
export const MESSAGE_BODY_MAX = 4000;
export const MESSAGE_PAGE = 50;
export const CITES_MAX = 10;
/** Posting is limited per person across every room: this many messages in a rolling minute. */
export const POSTS_PER_MINUTE = 20;

export const ROOM_REFUSALS = Object.freeze({
  space_invalid: 'Name one company or one project for this room.',
  not_found: 'There is no such room, or you are not on its team.',
  room_archived: 'This room is archived, so nothing was posted.',
  body_required: 'Write a message first.',
  body_too_long: `A message is at most ${MESSAGE_BODY_MAX} characters.`,
  name_too_long: `A room name is at most ${ROOM_NAME_MAX} characters.`,
  cites_invalid: `A message cites at most ${CITES_MAX} records, each as a kind and an id.`,
  before_invalid: 'That page marker is not one this room gave.',
  rate_limited: 'You are posting faster than a room allows. Wait a minute and try again.',
  not_your_message: 'Only the person who wrote a message can delete it.',
});

export interface RoomRow {
  id: number;
  uid: string;
  scope_kind: string;
  company_id: number | null;
  project_id: number | null;
  name: string;
  created_by: number | null;
  created_at: string;
  archived_at: string | null;
}

export interface Audience {
  people: Set<number>;
  agents: Set<number>;
  line: string;
}

export interface Cite {
  kind: string;
  id: string;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function audienceLine(people: number, agents: number): string {
  return `${plural(people, 'person', 'people')}, ${plural(agents, 'agent', 'agents')}`;
}

/** The space's people and active agents, read now. */
export async function readAudience(env: Env, space: Space): Promise<Audience> {
  const people = new Set<number>();
  const agents = new Set<number>();
  if (space.scope === 'company') {
    const rows = await env.DB.prepare('SELECT DISTINCT user_id FROM user_company_links WHERE company_id = ?')
      .bind(space.id).all<{ user_id: number }>();
    for (const r of rows.results ?? []) people.add(Number(r.user_id));
    const ag = await env.DB.prepare(
      "SELECT id FROM team_agents WHERE scope_kind = 'company' AND company_id = ? AND status = 'active'",
    ).bind(space.id).all<{ id: number }>();
    for (const r of ag.results ?? []) agents.add(Number(r.id));
  } else {
    const owners = await env.DB.prepare(
      `SELECT u.id FROM projects p JOIN users u ON u.founder_id = p.founder_id
        WHERE p.id = ? AND p.founder_id IS NOT NULL`,
    ).bind(space.id).all<{ id: number }>();
    for (const r of owners.results ?? []) people.add(Number(r.id));
    const members = await env.DB.prepare(
      "SELECT DISTINCT user_id FROM project_members WHERE project_id = ? AND status = 'accepted'",
    ).bind(space.id).all<{ user_id: number }>();
    for (const r of members.results ?? []) people.add(Number(r.user_id));
    const ag = await env.DB.prepare(
      "SELECT id FROM team_agents WHERE scope_kind = 'project' AND project_id = ? AND status = 'active'",
    ).bind(space.id).all<{ id: number }>();
    for (const r of ag.results ?? []) agents.add(Number(r.id));
  }
  return { people, agents, line: audienceLine(people.size, agents.size) };
}

export function publicAudience(a: Audience): { people: number; agents: number; line: string } {
  return { people: a.people.size, agents: a.agents.size, line: a.line };
}

/** The room of a space, or null when none has been opened yet. */
export async function roomOfSpace(env: Env, ref: SpaceRef): Promise<RoomRow | null> {
  const sql = ref.scope === 'company'
    ? "SELECT * FROM team_rooms WHERE scope_kind = 'company' AND company_id = ? LIMIT 1"
    : "SELECT * FROM team_rooms WHERE scope_kind = 'project' AND project_id = ? LIMIT 1";
  return (await env.DB.prepare(sql).bind(ref.id).first<RoomRow>()) ?? null;
}

export async function roomByUid(env: Env, uid: string): Promise<RoomRow | null> {
  if (typeof uid !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(uid)) return null;
  return (await env.DB.prepare('SELECT * FROM team_rooms WHERE uid = ?').bind(uid).first<RoomRow>()) ?? null;
}

/** The records a message cites, shape-checked: at most CITES_MAX `{ kind, id }`. A citation grants nothing. */
export function parseCites(raw: unknown): Cite[] | null {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > CITES_MAX) return null;
  const out: Cite[] = [];
  for (const c of raw) {
    const kind = (c as any)?.kind;
    const id = (c as any)?.id;
    if (typeof kind !== 'string' || !/^[a-z][a-z0-9_]{0,39}$/.test(kind)) return null;
    const idText = typeof id === 'number' && Number.isSafeInteger(id) ? String(id) : id;
    if (typeof idText !== 'string' || !/^[A-Za-z0-9_:.-]{1,64}$/.test(idText)) return null;
    out.push({ kind, id: idText });
  }
  return out;
}

export interface MessageRow {
  id: number;
  uid: string;
  author_kind: 'human' | 'agent' | 'system';
  author_user_id: number | null;
  author_agent_id: number | null;
  author_name: string | null;
  body: string;
  cites_json: string;
  created_at: string;
  deleted_at: string | null;
}

/** What a reader sees of one message. A deleted message keeps its place and author, with no body. */
export function publicMessage(m: MessageRow, audience: Audience, viewerId: number) {
  const onTeam = m.author_kind === 'human'
    ? m.author_user_id != null && audience.people.has(Number(m.author_user_id))
    : m.author_kind === 'agent'
      ? m.author_agent_id != null && audience.agents.has(Number(m.author_agent_id))
      : true;
  let cites: Cite[] = [];
  try { cites = m.deleted_at ? [] : (parseCites(JSON.parse(m.cites_json || '[]')) ?? []); } catch { cites = []; }
  return {
    uid: m.uid,
    author: {
      kind: m.author_kind,
      name: m.author_name ?? (m.author_kind === 'system' ? 'Axal' : null),
      on_team: onTeam,
      note: onTeam ? null : 'no longer on this team',
    },
    body: m.deleted_at ? null : m.body,
    deleted: !!m.deleted_at,
    cites,
    created_at: m.created_at,
    mine: m.author_kind === 'human' && m.author_user_id != null && Number(m.author_user_id) === viewerId,
  };
}
