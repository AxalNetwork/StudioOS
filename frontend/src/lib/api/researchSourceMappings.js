// D7753 part 2 (#7753) — Research source imports: the console's client for the mapping routes at
// `/api/research-source-imports/mappings` (D7746). Every method is a route mounted by
// `cloudflare-worker/src/routes/research_source_mappings.ts`. Reads are `requireSuperAdmin`; `decide` and `bulkApply`
// are `requireSuperAdminWriteBar`, so a lapsed step-up answers 403 `step_up_required` and `request` asks for it again.
// Record ids, notes and lists travel only in POST bodies: the one query here carries filter codes, a source key and a
// page offset, built by `mappingQuery` below from those alone (anything else is dropped, never sent). Only `record`
// returns field values, and the Worker writes one audit row for each such read.
import { request } from '../api.js';

/** The list's filters the Worker accepts, each a code or a source key. No free-text parameter exists. */
export const MAPPING_FILTERS = Object.freeze(['source', 'kind', 'decision', 'outcome', 'flag']);
const SOURCE_KEY = /^[a-z][a-z0-9_.-]{0,99}$/;
const CODE = /^[a-z][a-z0-9_]{0,79}$/;

/** `?source=…&kind=…&offset=…` from codes alone: a value that is not a code or a source key is left out. */
export function mappingQuery(filters = {}) {
  const q = new URLSearchParams();
  for (const k of MAPPING_FILTERS) {
    const v = filters?.[k];
    if (typeof v === 'string' && (k === 'source' ? SOURCE_KEY : CODE).test(v)) q.set(k, v);
  }
  const offset = filters?.offset;
  if (Number.isSafeInteger(offset) && offset > 0) q.set('offset', String(offset));
  const s = q.toString();
  return s ? `?${s}` : '';
}

const offsetOf = (offset) => (Number.isSafeInteger(offset) && offset > 0 ? `?offset=${offset}` : '');

export const researchSourceMappingsApi = {
  /** GET /mappings — staged records, 100 a page, filtered by `source`, `kind`, `decision`, `outcome`, `flag`. */
  list: (filters) => request(`/research-source-imports/mappings${mappingQuery(filters)}`),
  /** GET /mappings/report — the counts-only summary, then per-record lines 1,000 a page. */
  report: (offset) => request(`/research-source-imports/mappings/report${offsetOf(offset)}`),
  /** POST /mappings/record — `{ source_key, provider_record_id }`: one record in full. Audited by the Worker. */
  record: (body) => request('/research-source-imports/mappings/record', { method: 'POST', body: JSON.stringify(body) }),
  /** POST /mappings/decide — one decision: kind, decision, ground, target, reason, note. */
  decide: (body) => request('/research-source-imports/mappings/decide', { method: 'POST', body: JSON.stringify(body) }),
  /** POST /mappings/bulk/preview — `{ entries }`: checks a list, writes nothing, answers its digest. */
  bulkPreview: (body) => request('/research-source-imports/mappings/bulk/preview', { method: 'POST', body: JSON.stringify(body) }),
  /** POST /mappings/bulk/apply — `{ entries, preview_digest }`: applies a previewed list in one batch. */
  bulkApply: (body) => request('/research-source-imports/mappings/bulk/apply', { method: 'POST', body: JSON.stringify(body) }),
};
