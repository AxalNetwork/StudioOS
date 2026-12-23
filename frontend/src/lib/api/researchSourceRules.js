// D7755 (#7755) — Research source imports: the console's client for the column rules at
// `/api/research-source-imports/rules` (D7747). Every method is a route mounted by
// `cloudflare-worker/src/routes/research_source_rules.ts`. Reads are `requireSuperAdmin`; writes are
// `requireSuperAdminWriteBar`, so a lapsed step-up answers 403 `step_up_required` and `request` asks for it again.
// The one query carries a source key. Column names, a list name and kinds travel only in POST bodies, and no route
// here returns a record's value.
import { request } from '../api.js';

const post = (body) => ({ method: 'POST', body: JSON.stringify(body) });

export const researchSourceRulesApi = {
  /** GET /rules/vocabulary — the destinations, roles, promotable kinds and computed flag codes. */
  vocabulary: () => request('/research-source-imports/rules/vocabulary'),
  /** GET /rules?source= — one source: publication, columns, columns held privately, flag counts, kinds it may not promote. */
  source: (sourceKey) => request(`/research-source-imports/rules?${new URLSearchParams({ source: sourceKey })}`),
  /** POST /rules/column — `{ source_key, column, role?, destination?, serve? }`. */
  setColumn: (body) => request('/research-source-imports/rules/column', post(body)),
  /** POST /rules/source — `{ source_key, source_name?, allowed_kinds? }`. */
  setSource: (body) => request('/research-source-imports/rules/source', post(body)),
  /** POST /rules/flags/recompute — `{ source_key }`. Never writes a flag twice. */
  recomputeFlags: (body) => request('/research-source-imports/rules/flags/recompute', post(body)),
};
