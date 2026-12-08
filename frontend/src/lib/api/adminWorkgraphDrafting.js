// D5582 part 6 (#5582): the WorkGraph drafting client — HQ › Platform › WorkGraph › Drafting (D5580-p6's canvas).
// Super Admin reads and writes under two mounted Worker routers, unchanged by this client:
//   /api/admin/workgraph/drafting-assets  (routes/admin_workgraph_drafting_assets.ts: list, register, adopt, freeze)
//   /api/admin/workgraph/drafting         (routes/admin_workgraph_drafting.ts: read, candidates, confirm, clause leases)
// Both answer 404 `drafting_unavailable` unless the deployment is HQ preview with WORK_GRAPH_DRAFTING=preview. Every
// write needs a TOTP session and a recent step-up, which `request()` asks for. The company is the caller's selected
// company (X-Company-Id, sent by `request()`), which the Worker verifies; nothing here names a company or a tenant
// beyond the one field registration takes. Every write names the head (and, where the route takes one, the digest)
// the person saw, and carries one idempotency key per opened sheet.
import { request } from '../api.js';

const ASSETS = '/admin/workgraph/drafting-assets';
const DRAFT = '/admin/workgraph/drafting';
const enc = encodeURIComponent;
const post = (body) => ({ method: 'POST', body: JSON.stringify(body) });
const query = (pairs) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(pairs)) if (v != null && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};

export const adminWorkgraphDraftingApi = {
  /** The selected company's drafting assets, newest first (at most 50): ids, kind, access class, head seq, digest, source. */
  assets: ({ kind = null, limit = null } = {}) => request(`${ASSETS}${query({ kind, limit })}`),
  /** Register a deck, template or offer by its domain id and adopt its current row as head 1. One asset per record. */
  register: ({ tenantId, kind, sourceId, accessClass }) => request(ASSETS, post({ tenantId, kind, sourceId, accessClass })),
  /** Adopt the domain's current row from the head seen (`stale_revision` with `currentHead` otherwise). */
  adopt: (assetUid, { headRevisionUid, idempotencyKey }) => request(`${ASSETS}/${enc(assetUid)}/adopt`, post({ headRevisionUid, idempotencyKey })),
  /**
   * Freeze the approved head into a release manifest on a line of this company. A deck's embedded media revisions
   * are pinned beside it (D5582-p5) and come back in `media`. Freezing publishes and signs nothing.
   */
  freeze: (assetUid, { headRevisionUid, approvedDigest, lineAssetUid, role, profile, partial, idempotencyKey }) => request(
    `${ASSETS}/${enc(assetUid)}/freeze`,
    post({ headRevisionUid, approvedDigest, lineAssetUid, role, ...(profile ? { profile } : {}), partial, idempotencyKey }),
  ),
  /**
   * D5582 part 7 (WG-15): from a domain screen's record (a deck, template or quote id of the selected company), its
   * asset and head, if registered, and the saved version's id and digest that Confirm publication approves. Reads only.
   */
  domain: (kind, sourceId) => request(`${ASSETS}/domain/${enc(kind)}/${enc(sourceId)}`),
  /** One asset: its head, digest and the domain row's units, only while that row still reads as the head (409 otherwise). */
  asset: (assetUid) => request(`${DRAFT}/${enc(assetUid)}`),
  /** Two drafts against the head seen. A conflict is a 409 carrying the reviewable plan; nothing is stored then. */
  propose: (assetUid, { headRevisionUid, ours, theirs, contributors, jurisdiction, fences, idempotencyKey }) => request(
    `${DRAFT}/${enc(assetUid)}/candidates`,
    post({ headRevisionUid, ours, theirs, contributors, ...(jurisdiction ? { jurisdiction } : {}), fences: fences || {}, idempotencyKey }),
  ),
  /** Confirm a saved domain version as the head, at the digest the person approved (`stale_approval` otherwise). */
  confirm: (assetUid, { headRevisionUid, approvedDigest, publishedId, fences, idempotencyKey }) => request(
    `${DRAFT}/${enc(assetUid)}/confirm-publication`,
    post({ headRevisionUid, approvedDigest, publishedId, fences: fences || {}, idempotencyKey }),
  ),
  /** Counsel's clause reservation on a template: { op: 'acquire', ttlMs } · { op: 'renew', fence, ttlMs } · { op: 'release', fence }. */
  lease: (assetUid, clauseId, body) => request(`${DRAFT}/${enc(assetUid)}/clauses/${enc(clauseId)}/lease`, post(body)),
};
