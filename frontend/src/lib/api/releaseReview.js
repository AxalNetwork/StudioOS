// D5585 part 28 (#5585, #8608): the WorkGraph release reviewer client — a member's "Releases to review" page at
// /account/portfolio/:uid/releases. Signed-in reads and writes under /api/work-graph/releases (Worker:
// routes/release_reviews.ts), off until WORK_GRAPH_RELEASE_ADMIN=on (404 `release_review_off`). A decision asks for a
// recent step-up, which `request()` handles. Every call but `mine` names its scope: { tenantId, companyId }.
import { request } from '../api.js';

const BASE = '/work-graph/releases';
const q = ({ tenantId, companyId }) => new URLSearchParams({ tenant_id: String(tenantId), company_id: String(companyId) }).toString();
const enc = encodeURIComponent;

export const releaseReviewApi = {
  /**
   * The reader's linked companies with release records, each in its release tenant: their authorities there, and how
   * many releases and render approvals wait for them (`{ companies, truncated }`).
   */
  mine: () => request(`${BASE}/mine`),
  /** The releases awaiting the reader's decision in one company (`pending`), and the render approvals asked (`renderPending`). */
  pending: (scope) => request(`${BASE}/pending?${q(scope)}`),
  /** One release, read-only, with `mine`: the reader's authorities, the profiles they can decide, whether they cut it, their decisions. */
  release: (scope, manifestUid) => request(`${BASE}/manifests/${enc(manifestUid)}?${q(scope)}`),
  /** Record the reader's own publish decision at the digest and audience reviewed. Asks for a recent step-up. */
  decide: (scope, manifestUid, { digest, audience, profile, authority, decision, approvalRef = null, citations = [], disclosureRef = null, rightsRef = null, idempotencyKey }) =>
    request(`${BASE}/manifests/${enc(manifestUid)}/decisions`, {
      method: 'POST',
      body: JSON.stringify({
        tenant_id: scope.tenantId, company_id: scope.companyId, digest, audience, profile, authority, decision,
        ...(approvalRef ? { approval_ref: approvalRef } : {}), citations, disclosure_ref: disclosureRef, rights_ref: rightsRef, idempotency_key: idempotencyKey,
      }),
    }),
};
