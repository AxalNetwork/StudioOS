// D10614 part 4 (#10614): asking a reviewer to look at a changed or withdrawn source of an Ask answer, and the Super
// Admin's list of those requests. Worker: `cloudflare-worker/src/routes/research_review_requests.ts`.
import { request } from '../api.js';

const BASE = '/research-review-requests';

export const researchReviewRequestsApi = {
  /** `{ answer_uid, n, note }` about your own answer. Answers `{ reviews }`, that answer's requests as they stand now. */
  send: (body) => request(BASE, { method: 'POST', body: JSON.stringify(body) }),
  /** A Super Admin's list: `state` is `open` or `reviewed`. `{ state, open, items, next_cursor }`. */
  list: (state, cursor) => request(`${BASE}?state=${encodeURIComponent(state)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`),
  /** Mark one request reviewed. Answers `{ item }`. */
  reviewed: (uid) => request(`${BASE}/${encodeURIComponent(uid)}/reviewed`, { method: 'POST' }),
};
