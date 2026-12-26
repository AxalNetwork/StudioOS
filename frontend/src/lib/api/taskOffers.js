// D10630 part 3 (#10630) — a project task offered to a person, who has it only once they accept.
// Worker: routes/task_offers.ts, under /api/teams. Every route answers 404 `agent_engine_off` until AGENT_ENGINE is on.
//   GET    /teams/tasks/:uid/offer          → { version, open: offer & { to_on_team } | null, history: [offer] }   editors only
//   POST   /teams/tasks/:uid/offer          { person_uid, version, note? } → 201 { offer }
//   DELETE /teams/tasks/:uid/offer          → { offer }
//   GET    /teams/task-offers               → { items: [{ offer, project, task }], more }   the caller's own
//   GET    /teams/task-offers/:uid          → { offer, project, task }
//   POST   /teams/task-offers/:uid/accept   { version } → { offer, task }   `version` is `task.version` as read
//   POST   /teams/task-offers/:uid/decline  { reason? } → { offer }
// An offer is { uid, status, note, to, offered_by, from, decline_reason, created_at, decided_at }; a person is { uid, name }.
// Refusals to word: 409 offer_open, task_changed, offer_stale, offer_lapsed, access_changed, not_open, agent_working,
// task_closed, already_theirs; 403 not_manager, support_read_only; 422 assignee_not_member, read_only_admin; 404 not_found.
import { request } from '../api.js';

const enc = encodeURIComponent;
const post = (path, body) => request(path, { method: 'POST', body: JSON.stringify(body) });

export const taskOffersApi = {
  forTask: (taskUid) => request(`/teams/tasks/${enc(taskUid)}/offer`),
  offer: (taskUid, { personUid, version, note }) => post(`/teams/tasks/${enc(taskUid)}/offer`, { person_uid: personUid, version, ...(note ? { note } : {}) }),
  cancel: (taskUid) => request(`/teams/tasks/${enc(taskUid)}/offer`, { method: 'DELETE' }),
  waiting: () => request('/teams/task-offers'),
  read: (uid) => request(`/teams/task-offers/${enc(uid)}`),
  accept: (uid, version) => post(`/teams/task-offers/${enc(uid)}/accept`, { version }),
  decline: (uid, reason) => post(`/teams/task-offers/${enc(uid)}/decline`, reason ? { reason } : {}),
};
