// D10622 part 1 (#10622) — Research source imports: the client for the field review routes at
// `/api/research-source-imports/fields`. Every method is a route mounted by
// `cloudflare-worker/src/routes/research_source_fields.ts`; the response shapes are in
// `documentation/architecture/decisions/D10622-p1.md`. Reads are `requireSuperAdmin`; `parse`, `decide`, `applyColumn`,
// `recheck`, `setRight`, `setReader` and `restrict` are `requireSuperAdminWriteBar`, so a lapsed step-up answers 403
// `step_up_required` and `request` asks for it again. Every write sends the `revision` it was read at and answers the
// next one. Record ids travel only in POST bodies.
import { request } from '../api.js';

const FIELD_FILTERS = Object.freeze(['run', 'source', 'state', 'reason', 'column']);

/** `?run=…&source=…&offset=…` from the filters the Worker accepts; anything else is left out. */
export function fieldQuery(filters = {}) {
  const q = new URLSearchParams();
  for (const k of FIELD_FILTERS) {
    const v = filters?.[k];
    if (typeof v === 'string' && v) q.set(k, v);
  }
  const offset = filters?.offset;
  if (Number.isSafeInteger(offset) && offset > 0) q.set('offset', String(offset));
  const s = q.toString();
  return s ? `?${s}` : '';
}

export const researchSourceFieldsApi = {
  /** GET /fields/vocabulary — the states, reasons, destinations, units and limits. */
  vocabulary: () => request('/research-source-imports/fields/vocabulary'),
  /** GET /fields — reconciled counts and 100 fields a page: `run`, and `source`, `state`, `reason`, `column`, `offset`. */
  list: (filters) => request(`/research-source-imports/fields${fieldQuery(filters)}`),
  /** POST /fields/record — `{ record_id, column }`: one field and its stored versions. */
  record: (body) => request('/research-source-imports/fields/record', { method: 'POST', body: JSON.stringify(body) }),
  /** POST /fields/parse — `{ run_uid, source_key, revision }`: one page of records; repeat until none remain. */
  parse: (body) => request('/research-source-imports/fields/parse', { method: 'POST', body: JSON.stringify(body) }),
  /** POST /fields/decide — `{ source_key, revision, decision: 'accept' | 'exclude' | 'reopen', fields }`. */
  decide: (body) => request('/research-source-imports/fields/decide', { method: 'POST', body: JSON.stringify(body) }),
  /** POST /fields/column/preview — `{ source_key, column, rule: { currency, unit } }`. Writes nothing. */
  previewColumn: (body) => request('/research-source-imports/fields/column/preview', { method: 'POST', body: JSON.stringify(body) }),
  /** POST /fields/column/apply — the preview's body with `revision` and `preview_digest`. */
  applyColumn: (body) => request('/research-source-imports/fields/column/apply', { method: 'POST', body: JSON.stringify(body) }),
  /** POST /fields/recheck — `{ run_uid, source_key, revision }`: one page of held fields; repeat until none remain. */
  recheck: (body) => request('/research-source-imports/fields/recheck', { method: 'POST', body: JSON.stringify(body) }),
  /** GET /fields/rights — one source's rights, restriction, readers and column rules. */
  rights: (source) => request(`/research-source-imports/fields/rights?source=${encodeURIComponent(source)}`),
  /** POST /fields/rights — `{ source_key, revision, destination, allowed, terms_date }`. */
  setRight: (body) => request('/research-source-imports/fields/rights', { method: 'POST', body: JSON.stringify(body) }),
  /** POST /fields/readers — `{ source_key, revision, action: 'grant' | 'revoke', reader_id }`. */
  setReader: (body) => request('/research-source-imports/fields/readers', { method: 'POST', body: JSON.stringify(body) }),
  /** POST /fields/restrict — `{ source_key, revision }`: marks the source restricted. No route lifts it. */
  restrict: (body) => request('/research-source-imports/fields/restrict', { method: 'POST', body: JSON.stringify(body) }),
};
