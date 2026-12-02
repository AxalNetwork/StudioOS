/** D9069 (#9069): the operator and reviewer side of introduction requests through Axal — the queue, a case, assignment, moves, the recorded contact and readiness decisions — on /api/intro-requests/operator (D7673, gated by D9067's grants). */
import { request } from '../api.js';

// cloudflare-worker/src/routes/intro_requests.ts, mounted at /api/intro-requests. Every route here is an HQ admin's
// with a Super Admin's named grant (D9067): `operator` works requests, `reviewer` decides readiness and reads the
// request side. The Worker answers who may do what by refusing (403 network_staff_required, operator_grant_required,
// reviewer_entitlement_required, support_session_read_only); this client decides nothing about roles.
//   queue({ state, next_actor, mine, cursor, limit }) GET /operator/queue → { total, items, next_cursor } (operator projection)
//   get(uid)                        GET   /operator/requests/:uid → { request } (operatorView: never the requester's private notes)
//   assign(uid, revision)           POST  /operator/requests/:uid/assign { expected_revision } → { request } (assigns the caller)
//   move(uid, body)                 POST  /operator/requests/:uid/move { expected_revision, to, question?, outcome_note? } → { request }
//   setRecipient(uid, revision, entryUid) POST /operator/requests/:uid/recipient { expected_revision, entry_uid } → { request }
//   recordContact(uid, body)        POST  /operator/requests/:uid/contact-attempts { expected_revision, channel, idempotency_key }
//                                         → 201 { attempt, replayed: false } (200 and replayed: true for a key already used).
//                                         The route records contact a person made; it sends nothing.
//   reconcile(attemptUid, body)     POST  /operator/contact-attempts/:attemptUid/reconcile { delivery_state, provider_ref? } → { ok }
//   readinessQueue()                GET   /operator/readiness → { total, items: [{ user_id, requirement_key, value, has_evidence_ref, updated_at }] }
//   decideReadiness(userId, key, decision) POST /operator/readiness/:userId/:key { decision: approved | rejected } → { ok }
//                                         Compare-and-set on the row still being submitted: a competing decision is
//                                         refused 409 readiness_not_awaiting_review.
// Assignment, moves, recipient and contact send the revision they read and are refused 409 revision_conflict when the
// request changed since.
const id = (v) => encodeURIComponent(String(v));
const send = (path, body) => request(path, { method: 'POST', body: JSON.stringify(body ?? {}) });
const query = (params) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) if (v != null && v !== '') q.set(k, String(v));
  return q.size ? `?${q}` : '';
};

export const introOperatorApi = {
  queue: ({ state, next_actor, mine, cursor, limit } = {}) => request(`/intro-requests/operator/queue${query({ state, next_actor, mine, cursor, limit })}`),
  get: (uid) => request(`/intro-requests/operator/requests/${id(uid)}`),
  assign: (uid, revision) => send(`/intro-requests/operator/requests/${id(uid)}/assign`, { expected_revision: revision }),
  move: (uid, body) => send(`/intro-requests/operator/requests/${id(uid)}/move`, body),
  setRecipient: (uid, revision, entryUid) => send(`/intro-requests/operator/requests/${id(uid)}/recipient`, { expected_revision: revision, entry_uid: entryUid }),
  recordContact: (uid, body) => send(`/intro-requests/operator/requests/${id(uid)}/contact-attempts`, body),
  reconcile: (attemptUid, body) => send(`/intro-requests/operator/contact-attempts/${id(attemptUid)}/reconcile`, body),
  readinessQueue: () => request('/intro-requests/operator/readiness'),
  decideReadiness: (userId, key, decision) => send(`/intro-requests/operator/readiness/${id(userId)}/${id(key)}`, { decision }),
};
