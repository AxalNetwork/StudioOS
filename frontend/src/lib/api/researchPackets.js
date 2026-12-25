// D10613 (#10613): the decision packet on a Market study. Worker: routes/research_packets.ts.
// Producer, under /api/research/projects (the study's owner only). Every write sends the `revision` it read and answers
// with the whole packet; 409 `packet_changed` means someone saved first.
//   GET  /research/projects/:uid/study/packets                     the packets, and who can be named
//   POST /research/projects/:uid/study/packets                     create one
//   GET  /research/projects/:uid/study/packets/:packet             with its draft, notes and the recipient's preview
//   PUT  /research/projects/:uid/study/packets/:packet/details     purpose and recipient
//   PUT  /research/projects/:uid/study/packets/:packet/draft       the next version's draft
//   PUT  /research/projects/:uid/study/packets/:packet/notes       the producer's own notes
//   POST /research/projects/:uid/study/packets/:packet/versions    freeze the saved draft
//   POST /research/projects/:uid/study/packets/:packet/reviewer    name another reviewer
//   POST /research/projects/:uid/study/packets/:packet/reopen      reopen an accepted or declined version
// The named reviewer and recipient, under /api/research/packets:
//   GET  /research/packets                      the packets that name the caller
//   GET  /research/packets/:packet              the latest version, or the recipient's part
//   GET  /research/packets/:packet/compare      ?with=n (reviewer)
//   GET  /research/packets/:packet/recipient    the summary the recipient receives
//   POST /research/packets/:packet/decision     one decision, with the reviewer's own `review_minutes` when they
//                                               wrote them; the same `request_id` always answers with the same receipt
import { request } from '../api.js';

const listPath = (uid) => `/research/projects/${encodeURIComponent(uid)}/study/packets`;
const studyPath = (uid, packet) => `/research/projects/${encodeURIComponent(uid)}/study/packets/${encodeURIComponent(packet)}`;
const packetPath = (packet) => `/research/packets/${encodeURIComponent(packet)}`;

export const researchPacketsApi = {
  list: (uid) => request(listPath(uid)),
  create: (uid, packet) => request(listPath(uid), { method: 'POST', body: JSON.stringify(packet) }),
  open: (uid, packet) => request(studyPath(uid, packet)),
  saveDetails: (uid, packet, revision, details) =>
    request(`${studyPath(uid, packet)}/details`, { method: 'PUT', body: JSON.stringify({ ...details, expected_revision: revision }) }),
  saveDraft: (uid, packet, revision, draft) =>
    request(`${studyPath(uid, packet)}/draft`, { method: 'PUT', body: JSON.stringify({ draft, expected_revision: revision }) }),
  saveNotes: (uid, packet, revision, notes) =>
    request(`${studyPath(uid, packet)}/notes`, { method: 'PUT', body: JSON.stringify({ notes, expected_revision: revision }) }),
  freeze: (uid, packet, revision) =>
    request(`${studyPath(uid, packet)}/versions`, { method: 'POST', body: JSON.stringify({ expected_revision: revision }) }),
  nameReviewer: (uid, packet, revision, reviewerUserId) =>
    request(`${studyPath(uid, packet)}/reviewer`, { method: 'POST', body: JSON.stringify({ reviewer_user_id: reviewerUserId, expected_revision: revision }) }),
  reopen: (uid, packet, revision, reason) =>
    request(`${studyPath(uid, packet)}/reopen`, { method: 'POST', body: JSON.stringify({ reason, expected_revision: revision }) }),
  naming: () => request('/research/packets'),
  packet: (packet) => request(packetPath(packet)),
  compare: (packet, version) => request(`${packetPath(packet)}/compare?with=${encodeURIComponent(version)}`),
  recipientSummary: (packet) => request(`${packetPath(packet)}/recipient`),
  /** 201 a new receipt, 200 `{ replay: true }` the one this request already made. */
  decide: (packet, decision) => request(`${packetPath(packet)}/decision`, { method: 'POST', body: JSON.stringify(decision) }),
};
