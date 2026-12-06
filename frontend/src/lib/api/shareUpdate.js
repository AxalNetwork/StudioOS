// D654 (#1466) — Grow › Share an update, on the founder's `portfolio_updates`
// row (Worker: routes/portfolio_updates.ts, migration 437).
//   create     POST /portfolio-updates             a draft update for the project
//   context    GET  /portfolio-updates/share/context   metrics (each with source
//              and date; a missing one is null, "Not recorded"), open roles,
//              audience counts, ask kinds
//   draftLines POST /portfolio-updates/share/draft-lines  Eadwyn's highlights and
//              lowlights, each citing its source; { status: 'nothing' } when the
//              period holds nothing new
//   save       PUT  /portfolio-updates/:uid/share  the sheet's steps on the draft
//   send       POST /portfolio-updates/:uid/send   sent once, through notifications
//   page       GET  /portfolio-updates/:uid/page   the sent update; a recipient sees
//              what their audience may read
//   reply      POST /portfolio-updates/asks/:askUid/replies
//   askAgain   POST /portfolio-updates/asks/:askUid/ask-again   a reminder round
//              (D4645-p2); `{ request_key }` lets a repeat of a lost press find
//              its round, `{ reminder_uid }` resumes and reconciles a round,
//              `{ resend_ambiguous: true }` re-sends the unconfirmed ones
// D9797 (#9797, GR-51 to GR-57) — correcting a sent update (D4636's lifecycle):
//   detail     GET  /portfolio-updates/:uid           title, body, period, KPI values and
//              the published `version`; the author and the readers it was sent to
//   versions   GET  /portfolio-updates/:uid/versions  each published version: who, when, why
//   correct    PUT  /portfolio-updates/:uid           a published update becomes its next
//              version (`correction_reason` up to 280, `expected_version`); 409
//              `changed_since_open` when another version landed first
//   submit     POST /portfolio-updates/:uid/submit    publishes version 1 once
import { request } from '../api.js';

const enc = encodeURIComponent;

export const shareUpdateApi = {
  create: (projectId, title) => request('/portfolio-updates', {
    method: 'POST', body: JSON.stringify({ project_id: projectId, title, status: 'draft' }),
  }),
  context: (projectId, start, end) => request(
    `/portfolio-updates/share/context?project_id=${enc(projectId)}&period_start=${enc(start)}&period_end=${enc(end)}`,
  ),
  draftLines: (projectId, start, end) => request('/portfolio-updates/share/draft-lines', {
    method: 'POST', body: JSON.stringify({ project_id: projectId, period_start: start, period_end: end }),
  }),
  save: (uid, data) => request(`/portfolio-updates/${enc(uid)}/share`, { method: 'PUT', body: JSON.stringify(data) }),
  send: (uid) => request(`/portfolio-updates/${enc(uid)}/send`, { method: 'POST' }),
  page: (uid) => request(`/portfolio-updates/${enc(uid)}/page`),
  detail: (uid) => request(`/portfolio-updates/${enc(uid)}`),
  versions: (uid) => request(`/portfolio-updates/${enc(uid)}/versions`),
  correct: (uid, data) => request(`/portfolio-updates/${enc(uid)}`, { method: 'PUT', body: JSON.stringify(data) }),
  submit: (uid) => request(`/portfolio-updates/${enc(uid)}/submit`, { method: 'POST' }),
  reply: (askUid, data) => request(`/portfolio-updates/asks/${enc(askUid)}/replies`, { method: 'POST', body: JSON.stringify(data) }),
  askAgain: (askUid, body = {}) => request(`/portfolio-updates/asks/${enc(askUid)}/ask-again`, { method: 'POST', body: JSON.stringify(body) }),
};
