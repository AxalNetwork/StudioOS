// D534 (#1079) — the company directory, searched, filtered, sorted and paged
// on the Worker (services/researchCompanyDirectory.ts).
//
// `list` takes q, country, country_code, sector_label (`none` for no label),
// founded_from, founded_to, has, sort, limit and offset, and answers
// { items, total, snapshot, limit, offset, sort, coverage, facets }. `get` answers one
// company with its metrics, evidence, tracked sector and peers. A bad filter
// is a 400 with `detail` and `field`; a failed read is a 503 "Unreadable",
// never an empty list.
// D10427: `snapshot` is true when `total` and `items` were read from one state
// of the directory, and false with no filter, where `total` is the stored
// summary's. The facets and coverage are always separate reads.
// D7830: each item carries `review_status` ('not_recorded' or 'admitted') and
// `review_reason`, with the names and values `get` uses. A held record is
// never in the list; it still opens by `get`, which says 'held'.
import { request } from '../api.js';

const qs = (params = {}) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') p.set(k, String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : '';
};

export const researchCompaniesApi = {
  list: (params) => request(`/research/company-directory${qs(params)}`),
  get: (uid) => request(`/research/company-directory/${encodeURIComponent(uid)}`),
  // D7180: one evidence collection on its own (`funding_rounds`, `employment`,
  // `financials` or `sources`), so its Retry does not re-read the company.
  part: (uid, part) => request(`/research/company-directory/${encodeURIComponent(uid)}${qs({ part })}`),
};
