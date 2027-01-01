/**
 * D10647 part 2 (#10647): a raise round's numbered revisions, readiness gaps and scenario comparison, on
 * cloudflare-worker/src/routes/round_revisions.ts at /api/round-revisions/:projectId. The war-room at
 * /raise/status draws it (part 3, pages/raise/round/).
 * Part 4 draws compare, returnTo and the term states. A side of `compare` is `revision:<uid>`, `scenario:<uid>` or `return:<uid>`.
 * Part 5 draws `verdict`, which only the named reviewer of `/reviews/:uid` can send, and `issue`.
 */
import { request } from '../api.js';

const c = encodeURIComponent;
const at = (project, path = '') => `/round-revisions/${c(project)}${path}`;
const send = (method, url, body) => request(url, { method, body: JSON.stringify(body) });

export const roundRevisionsApi = {
  overview: (project) => request(at(project)),
  compare: (project, a, b) => request(at(project, `/compare?a=${c(a)}&b=${c(b)}`)),
  revision: (project, uid) => request(at(project, `/revisions/${c(uid)}`)),
  save: (project, body) => send('POST', at(project, '/revisions'), body),
  returnTo: (project, uid, body) => send('POST', at(project, `/revisions/${c(uid)}/return`), body),
  review: (project, uid, body) => send('POST', at(project, `/revisions/${c(uid)}/review`), body),
  verdict: (project, uid, body) => send('POST', at(project, `/reviews/${c(uid)}/verdict`), body),
  issue: (project, uid, body) => send('POST', at(project, `/revisions/${c(uid)}/issue`), body),
  addGap: (project, uid, body) => send('POST', at(project, `/revisions/${c(uid)}/gaps`), body),
  updateGap: (project, uid, body) => send('PATCH', at(project, `/gaps/${c(uid)}`), body),
};
