/**
 * Team rooms (D9281, #9281): one room per company and one per project, where the space's people and agents talk.
 * Every call is checked against the caller's membership of the space on the Worker (`routes/team_rooms.ts`).
 */
import { request } from '../api.js';

const q = (params) => {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') s.set(k, String(v));
  const t = s.toString();
  return t ? `?${t}` : '';
};

export const teamRoomsApi = {
  /** The space's room (an empty list until someone opens it) and its audience. */
  list: (scope, id) => request(`/team-rooms${q({ scope, id })}`),
  /** Open the space's room: the existing one if it has one. */
  open: (scope, id, name) => request('/team-rooms', { method: 'POST', body: JSON.stringify({ scope, id, ...(name ? { name } : {}) }) }),
  /** One page of messages, oldest first within the page; pass `next_before` for the page before. */
  messages: (uid, { before, limit } = {}) => request(`/team-rooms/${encodeURIComponent(uid)}/messages${q({ before, limit })}`),
  /** Post as yourself. `mentions` are agent uids of the room's own agents. */
  post: (uid, body, mentions) => request(`/team-rooms/${encodeURIComponent(uid)}/messages`, {
    method: 'POST', body: JSON.stringify({ body, ...(mentions && mentions.length ? { mentions } : {}) }),
  }),
  /** Delete your own message. */
  remove: (uid, messageUid) => request(`/team-rooms/${encodeURIComponent(uid)}/messages/${encodeURIComponent(messageUid)}`, { method: 'DELETE' }),
};
