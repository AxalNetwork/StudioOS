// D7755 (#7755) — Research source imports: the console's client for promotion at
// `/api/research-source-imports/promotions` (D7751). Every method is a route mounted by
// `cloudflare-worker/src/routes/research_source_promotions.ts`. Reads are `requireSuperAdmin`; writes are
// `requireSuperAdminWriteBar`. A query carries a source key and a page offset only: record ids and request keys
// travel in POST bodies, so the history route's `record` filter is left out on purpose. `preview` writes nothing.
import { request } from '../api.js';

const post = (body) => ({ method: 'POST', body: JSON.stringify(body) });
const sourceQuery = (sourceKey, offset) => {
  const q = new URLSearchParams({ source: sourceKey });
  if (Number.isSafeInteger(offset) && offset > 0) q.set('offset', String(offset));
  return q;
};

export const researchSourcePromotionsApi = {
  /** GET /promotions/vocabulary — refusal codes, cell skips, withdrawal reasons and the bounds of one request. */
  vocabulary: () => request('/research-source-imports/promotions/vocabulary'),
  /** GET /promotions/preview — what each staged record would do, 100 a page. Writes nothing. */
  preview: (sourceKey, offset) => request(`/research-source-imports/promotions/preview?${sourceQuery(sourceKey, offset)}`),
  /** GET /promotions/history — the source's trail, newest first. */
  history: (sourceKey) => request(`/research-source-imports/promotions/history?${sourceQuery(sourceKey)}`),
  /** POST /promotions — `{ source_key, provider_record_ids, idempotency_key }`; the same key again writes nothing new. */
  promote: (body) => request('/research-source-imports/promotions', post(body)),
  /** POST /promotions/undo — `{ source_key, provider_record_id }`. */
  undo: (body) => request('/research-source-imports/promotions/undo', post(body)),
  /** POST /promotions/withdraw — `{ source_key, reason_code }`. Deletes nothing. */
  withdraw: (body) => request('/research-source-imports/promotions/withdraw', post(body)),
};
