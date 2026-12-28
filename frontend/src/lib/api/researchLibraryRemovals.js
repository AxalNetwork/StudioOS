// D10614 part 5 (#10614): withdrawn Library sources and what is still to be removed, for a Super Admin. Worker:
// `cloudflare-worker/src/routes/research_library_removals.ts`.
import { request } from '../api.js';

const BASE = '/research-library-removals';
const post = (uid, action, body) => request(`${BASE}/${encodeURIComponent(uid)}/${action}`, { method: 'POST', ...(body ? { body: JSON.stringify(body) } : {}) });

export const researchLibraryRemovalsApi = {
  /** `state` is `incomplete` or `complete`. `{ state, incomplete, index_owed, items, next_cursor }`. */
  list: (state, cursor) => request(`${BASE}?state=${encodeURIComponent(state)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`),
  /** Try the index removal again. Answers `{ item }`. */
  retry: (uid) => post(uid, 'retry'),
  /** Record what shows the outside copies were removed. Answers `{ item }`. */
  evidence: (uid, evidence) => post(uid, 'evidence', { evidence }),
};
