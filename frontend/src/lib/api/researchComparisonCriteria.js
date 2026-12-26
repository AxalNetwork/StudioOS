// D7841 (#7841) — a comparison's chosen rows and its table.
// Worker: routes/research_project_comparison_criteria.ts (`/api/research/projects/:uid/comparisons/:comparisonUid/…`), owner-scoped.
import { request } from '../api.js';

const at = (uid, comparisonUid, part) => `/research/projects/${encodeURIComponent(uid)}/comparisons/${encodeURIComponent(comparisonUid)}/${part}`;

export const researchComparisonCriteriaApi = {
  /** `{ comparison, chosen, offered, limit, retired? }`: the keys chosen, in order, and the rows on offer with their groups. */
  read: (uid, comparisonUid) => request(at(uid, comparisonUid, 'criteria')),
  /** Replaces the whole choice, in the order given; an empty list goes back to the fixed rows. */
  replace: (uid, comparisonUid, keys) => request(at(uid, comparisonUid, 'criteria'), { method: 'PUT', body: JSON.stringify({ criteria: keys }) }),
  /** `{ comparison, chosen, rows, directory, members, retired? }`: one cell per row in each listed member's `values`. */
  table: (uid, comparisonUid) => request(at(uid, comparisonUid, 'table')),
};
