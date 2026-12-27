// D10633 (#10633): review cases, where one named reviewer accepts, returns or reassigns a shortlist or a diligence
// request. Worker: routes/review_cases.ts, mounted at /api/review-cases. A refusal carries a `code`, and its extra
// fields sit beside it.
//   GET  /review-cases                    the caller's cases: waiting on them, and every other one they may see
//   GET  /review-cases/source             what sending a shortlist or a request would send, and to whom (its owner)
//   POST /review-cases                    send a revision; the same `request_id` always answers with the same case
//   GET  /review-cases/:case              ?rev=n, the current case, compared with revision n
//   POST /review-cases/:case/read         record that the reviewer opened a revision; it never moves the case
//   POST /review-cases/:case/decision     one decision per revision, idempotent by `request_id`
//   POST /review-cases/:case/reassign     another reviewer
//   POST /review-cases/:case/effect       apply a recorded decision again after it was not applied
import { request } from '../api.js';

const casePath = (uid) => `/review-cases/${encodeURIComponent(uid)}`;

export const reviewCasesApi = {
  listReviewCases: () => request('/review-cases'),
  /** `{ kind: 'shortlist', project }` or `{ kind: 'diligence', venture, request, file? }`. */
  reviewCaseSource: (query) => request(`/review-cases/source?${new URLSearchParams(query).toString()}`),
  sendReviewCase: (body) => request('/review-cases', { method: 'POST', body: JSON.stringify(body) }),
  openReviewCase: (uid, rev) => request(`${casePath(uid)}${rev ? `?rev=${encodeURIComponent(rev)}` : ''}`),
  readReviewCase: (uid, body) => request(`${casePath(uid)}/read`, { method: 'POST', body: JSON.stringify(body) }),
  decideReviewCase: (uid, body) => request(`${casePath(uid)}/decision`, { method: 'POST', body: JSON.stringify(body) }),
  reassignReviewCase: (uid, body) => request(`${casePath(uid)}/reassign`, { method: 'POST', body: JSON.stringify(body) }),
  retryReviewCaseEffect: (uid, body) => request(`${casePath(uid)}/effect`, { method: 'POST', body: JSON.stringify(body) }),
};
