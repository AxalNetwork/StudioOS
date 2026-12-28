// D9281 (#9281) — team rooms: the one shared room of a company or a project. Worker:
// routes/team_rooms.ts, mounted at /api/team-rooms. Who may read or post is the space's
// membership, re-read by the Worker on every call; each answer carries
// `audience: { people, agents, line }` ("3 people, 1 agent").
import { request } from '../api.js';

const enc = encodeURIComponent;

export const teamRoomsApi = {
  // The space's room, `{ room: null }` before anyone opens it. `space` is `{ scope, id }`.
  room: (space) => request(`/team-rooms?scope=${enc(space.scope)}&id=${enc(space.id)}`),
  // Open the space's room (one per space); answers the existing room when it is already open.
  open: (space, name) => request('/team-rooms', {
    method: 'POST',
    body: JSON.stringify({ scope: space.scope, id: space.id, ...(name ? { name } : {}) }),
  }),
  // The history, newest first; pass the previous page's `next_before` for the page before it.
  messages: (roomUid, before) => request(`/team-rooms/${enc(roomUid)}/messages${before ? `?before=${enc(before)}` : ''}`),
  // #9283: with `ask`, `{ mention: { agent, approver, module, option }, key }`, the message asks that agent. The same
  // key sent again finds the first message, so a retry never asks twice.
  post: (roomUid, body, cites, ask = null) => request(`/team-rooms/${enc(roomUid)}/messages`, {
    method: 'POST',
    body: JSON.stringify({ body, ...(cites ? { cites } : {}), ...(ask ? { mention: ask.mention, request_key: ask.key } : {}) }),
  }),
  // Who can be asked here: this room's agents, whether each is ready and why not, what each does, and who may approve.
  agents: (roomUid) => request(`/team-rooms/${enc(roomUid)}/agents`),
  // Delete your own message: its place and author stay, its text goes.
  deleteMessage: (roomUid, messageUid) => request(`/team-rooms/${enc(roomUid)}/messages/${enc(messageUid)}`, { method: 'DELETE' }),
};
