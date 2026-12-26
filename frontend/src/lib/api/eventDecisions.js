/**
 * D10645 part 2 (#10645): a member's private event briefs, field notes and follow-ups, on
 * cloudflare-worker/src/routes/event_decisions.ts at /api/event-decisions. My events draws it (parts 3 and 4).
 */
import { request } from '../api.js';

const c = encodeURIComponent;
const send = (method, path, body = {}) => request(`/event-decisions${path}`, { method, body: JSON.stringify(body) });

export const eventDecisionsApi = {
  briefs: () => request('/event-decisions/briefs'),
  brief: (uid) => request(`/event-decisions/briefs/${c(uid)}`),
  review: (uid) => request(`/event-decisions/briefs/${c(uid)}/review`),
  create: (body) => send('POST', '/briefs', body),
  update: (uid, body) => send('PUT', `/briefs/${c(uid)}`, body),
  decide: (uid, body) => send('POST', `/briefs/${c(uid)}/decision`, body),
  packets: () => request('/event-decisions/packets'),
  linkAnswer: (uid, question, body) => send('PUT', `/briefs/${c(uid)}/answers/${c(question)}`, body),
  unlinkAnswer: (uid, question) => request(`/event-decisions/briefs/${c(uid)}/answers/${c(question)}`, { method: 'DELETE' }),
  addNote: (uid, body) => send('POST', `/briefs/${c(uid)}/notes`, body),
  addFollowup: (uid, body) => send('POST', `/briefs/${c(uid)}/followups`, body),
  merge: (uid, body) => send('POST', `/briefs/${c(uid)}/merge`, body),
  shareNote: (uid, projectId) => send('POST', `/notes/${c(uid)}/share`, { project_id: projectId }),
  revokeNote: (uid) => send('POST', `/notes/${c(uid)}/revoke`),
  deleteNote: (uid) => request(`/event-decisions/notes/${c(uid)}`, { method: 'DELETE' }),
  shared: (projectId) => request(`/event-decisions/shared?project_id=${c(projectId)}`),
  followups: () => request('/event-decisions/followups'),
  closeFollowup: (uid, body) => send('POST', `/followups/${c(uid)}/close`, body),
};
