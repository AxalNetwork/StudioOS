/**
 * D9282 (#9282) — what the Eadwyn panel's Teams tab and a team room draw, as pure functions a Node test imports.
 *
 * WHICH ROOMS (D9274 Q1, owner answer A). The open project's room and, when that project belongs to the active
 * company, the company's room, listed together; with no project open, the company's room alone. Each room is its
 * space's (D9277): it opens in that space, and its draft and its being open are kept under that space's key, so
 * switching to another project and back finds them as they were.
 *
 * WHAT A ROOM READ SAYS. `GET /api/team-rooms` (#9281) answers the room (or `room: null` before anyone opens it) with
 * its audience. A 404 means the member is not on that team now, which is also what a former member gets: the room
 * leaves the list. Any other failure is "could not be read" and is never drawn as an empty list or an empty room.
 */
import { companyTeamPath, projectTeamPath } from '../../lib/settingsScope.js';

const positive = (v) => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};

/** `project:41` or `company:901`. */
export const spaceKeyOf = (space) => (space && positive(space.id) ? `${space.scope}:${positive(space.id)}` : null);

/**
 * The spaces whose rooms the Teams tab lists, in order: the project, then its company. `project` is
 * `useActiveProject()`'s `{ id, name, company: { uid, name } | null }`; `company` is the active company
 * (`useActiveCompany().company`, `{ id, uid, company_name }`).
 */
export function teamSpaces(project, company) {
  const out = [];
  const projectId = positive(project?.id);
  const companyId = positive(company?.id);
  const companySpace = () => ({
    key: `company:${companyId}`, scope: 'company', id: companyId, name: String(company?.company_name || '').trim() || null, uid: company?.uid || null,
  });
  if (projectId) {
    out.push({ key: `project:${projectId}`, scope: 'project', id: projectId, name: String(project?.name || '').trim() || null });
    // A standalone project has no company room; a project of another company than the active one is not listed
    // under this one's room.
    if (companyId && project?.company?.uid && project.company.uid === company?.uid) out.push(companySpace());
  } else if (companyId) {
    out.push(companySpace());
  }
  return out;
}

/**
 * The space's own Team page, at a tab when one is named. Never `/team`: that is Axal's public "Meet the team" page.
 * Null when the space cannot be addressed, and then no link is drawn.
 */
export function teamPageOf(space, tab = null) {
  const path = space?.scope === 'project' && positive(space.id) ? projectTeamPath(space.id)
    : space?.scope === 'company' && space.uid ? companyTeamPath(space.uid) : null;
  return path && (tab ? `${path}?tab=${tab}` : path);
}

/** The space the chat is in now: the project when one is open, else the company. */
export const currentSpaceKey = (project, company) => teamSpaces(project, company)[0]?.key ?? null;

/** "Everyone in Project Atlas"; a space without a recorded name says which kind it is. */
export function roomTitle(space, room) {
  if (room?.name) return room.name;
  if (space?.name) return `Everyone in ${space.name}`;
  return space?.scope === 'company' ? 'Everyone in this company' : 'Everyone in this project';
}

/** "3 people, 1 agent · project". */
export function roomRowLine(audience, scope) {
  const line = audience?.line || null;
  const kind = scope === 'company' ? 'company' : 'project';
  return line ? `${line} · ${kind}` : kind;
}

/** A settled room read as one of `ok`, `gone` (404: not on this team now) or `unreadable`. */
export function roomRead(outcome) {
  if (outcome?.status === 'fulfilled') {
    const v = outcome.value || {};
    return { state: 'ok', room: v.room || null, audience: v.audience || null, space: v.space || null };
  }
  const e = outcome?.reason;
  if (e?.status === 404) return { state: 'gone' };
  return { state: 'unreadable', message: e?.message || null };
}

/**
 * The Teams list's room section: `loading`, `unreadable` (any listed space could not be read: the list is not
 * drawn as if it were complete), `nospace` (no company or project is open), `none` (no room to list) or `rooms`.
 */
export function roomListState(spaces, reads) {
  if (!spaces.length) return { state: 'nospace' };
  if (!reads) return { state: 'loading' };
  const listed = [];
  for (const s of spaces) {
    const r = reads[s.key];
    if (!r) return { state: 'loading' };
    if (r.state === 'unreadable') return { state: 'unreadable' };
    if (r.state === 'ok') listed.push({ ...r, space: s });
  }
  if (!listed.length) return { state: 'none', spaces };
  return { state: 'rooms', rooms: listed };
}

/** True when the member is the only person on the team and it has no agent: there is nobody to talk to yet. */
export const aloneOnTeam = (audience) => !!audience && Number(audience.people) <= 1 && Number(audience.agents) === 0;

/** The empty room's sentence: who is on the team, and what opens it. */
export function emptyTeamSentence(space, audience) {
  const name = space?.name || (space?.scope === 'company' ? 'this company' : 'this project');
  if (aloneOnTeam(audience)) {
    return `You are the only person on ${name}’s team, and it has no agent. Add people or an agent in Team, and the room opens for everyone on it.`;
  }
  return `${audience?.line || 'The team'} ${Number(audience?.people) === 1 && Number(audience?.agents) === 0 ? 'is' : 'are'} on ${name}’s team. Nobody has written here yet.`;
}

/** Two letters for a person's mark. */
export function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  const first = parts[0][0] || '';
  const last = parts.length > 1 ? parts[parts.length - 1][0] : '';
  return `${first}${last}`.toUpperCase();
}

/**
 * How a message's author is drawn. People get initials in a round mark, agents a bot in a square mark and the
 * "AI agent" tag, Axal's own lines the Axal name. Someone no longer on the team keeps their name and says so; a
 * person whose name was erased reads "Former member" (the Worker's word).
 */
export function authorView(message) {
  const a = message?.author || {};
  const kind = a.kind === 'agent' ? 'agent' : a.kind === 'system' ? 'system' : 'person';
  const name = String(a.name || '').trim() || (kind === 'agent' ? 'An agent' : kind === 'system' ? 'Axal' : 'Former member');
  return {
    kind,
    name,
    mark: kind === 'person' ? initials(name) : null,
    gone: a.on_team === false,
    note: a.on_team === false ? (a.note || 'no longer on this team') : null,
  };
}

/** The messages in reading order (oldest first) from pages read newest first, with no message twice. */
export function threadOrder(pages) {
  const seen = new Set();
  const out = [];
  for (const page of pages) {
    for (const m of page || []) {
      if (!m?.uid || seen.has(m.uid)) continue;
      seen.add(m.uid);
      out.push(m);
    }
  }
  return out.reverse();
}

/** The open room of the space the chat is in, if it is still one the list offers. */
/**
 * The room's draft once a post has landed (#9911 review, finding 1). The post clears the box only while it still
 * holds the text that was sent, so a post that lands after the room closed still clears that room's draft, and
 * anything typed while it was sending stays.
 */
export const draftAfterPost = (current, sent) => (String(current ?? '') === String(sent ?? '') ? '' : String(current ?? ''));

export function openRoomOf(openBySpace, spaceKey, spaces) {
  const key = spaceKey ? openBySpace?.[spaceKey] : null;
  return key && spaces.some((s) => s.key === key) ? key : null;
}

/** The "Who reads this" line for an agent: active, or paused and why (the Team page's own words). */
export function agentStatusLine(agent, pause) {
  if (agent?.status === 'paused') return `Paused · ${pause?.reason || 'Paused'}`;
  return 'Active';
}

const pad = (n) => String(n).padStart(2, '0');

/** "14:40" today, "3 Dec 14:40" another day, by the viewer's clock; null when the time does not parse. */
export function messageTime(date, now = new Date()) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return null;
  const hm = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const same = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
  if (same) return hm;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const day = `${date.getDate()} ${months[date.getMonth()]}${date.getFullYear() === now.getFullYear() ? '' : ` ${date.getFullYear()}`}`;
  return `${day} ${hm}`;
}

/** The audience beside Send: "Project Atlas team · 3 people, 1 agent". */
export function audienceBesideSend(space, audience) {
  const who = space?.name ? `${space.name} team` : (space?.scope === 'company' ? 'This company’s team' : 'This project’s team');
  return audience?.line ? `${who} · ${audience.line}` : who;
}
