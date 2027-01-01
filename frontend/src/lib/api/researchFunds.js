// D535 (#1081) — the fund directory, searched, filtered, sorted and paged on
// the Worker. `list` takes q, hq_country, focus, size_min, size_max,
// size_band, vintage, vintage_from, vintage_to, eif, eifo, sort, limit and
// offset (`none` is a value for hq_country, focus and vintage: the field is
// empty), and answers { items, total, limit, offset, sort, size_basis,
// coverage, sources, facets, facets_unmapped, facets_basis }. A bad filter is
// a 400 with `detail`; a failed read is a 503 "Unreadable", never an empty
// list. `get` answers { item, reports, reports_status } and a 404 for no fund.
// D597 (#1232): every item carries `source` (its list's name, publisher, link
// and terms verdict), the list answer adds `removed_sources`, and `get` answers
// 410 { detail, reason, removed } for a fund whose list was taken down.
// D7167 (#7167): `get`'s item also carries `provenance` and `proposed`, the
// answer a vehicle-labelled `history`, and its 410 names `error: 'source_withdrawn'`.
// D7749/D7756 (#7756): `list` also takes stage (a term or none), invests_in (a
// country code, a region, global or none) and cheque (a whole amount, sent only
// with cheque_currency, or worded or none), and answers them echoed with
// mandate_status, mandate_basis, facets.stage, facets.invests_in, facets.cheque
// { currencies, worded, none }, facets.cheque_not_comparable, facets_unmapped
// stage and invests_in, coverage.mandate, and a `mandate` block on every item;
// a mandate filter over statements that cannot be read is a 503.
// D7744/D7750 (read by #7758): `list` also takes kind (vehicle, manager,
// accelerator, resource or none) and sort=reported / -reported, and answers
// kind, facets.kind, coverage.kinds, record_kind and record_kind_reason on
// every item, a `reported` block on every item ({ status: dated | undated |
// unavailable, date }), reported_undated, reported_basis, coverage.hq_regions
// (where the manager is based, never where funds invest) and
// coverage.reported_years; a reported sort over statements that cannot be read
// is a 503.
// D10427: `list` also answers `snapshot: true`: `total`, `reported_undated` and
// `items` were read from one state of the directory. The facets and coverage
// are separate reads.
// Read by pages/research/FundDirectory.jsx and FundCatalogProfile.jsx.
import { request } from '../api.js';

export const researchFundsApi = {
  list: (params = {}) => {
    const qs = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString();
    return request(`/research/fund-directory${qs ? `?${qs}` : ''}`);
  },
  get: (uid) => request(`/research/fund-directory/${encodeURIComponent(uid)}`),
};
