// D5585 part 23 (#5585, #8608): the WorkGraph release administration client — HQ › Platform › Releases. Super Admin
// reads and writes under /api/admin/work-graph/releases (Worker: routes/admin_work_graph_releases.ts). Every route answers
// 404 `release_admin_off` unless WORK_GRAPH_RELEASE_ADMIN=on; writes need a TOTP session and a recent step-up, which
// `request()` asks for. Every call names its scope: { tenantId, companyId }. Ids, digests and names only.
import { request } from '../api.js';

const BASE = '/admin/work-graph/releases';
const q = ({ tenantId, companyId }, extra = {}) => {
  const p = new URLSearchParams({ tenant_id: String(tenantId), company_id: String(companyId) });
  for (const [k, v] of Object.entries(extra)) if (v != null && v !== '') p.set(k, String(v));
  return p.toString();
};
const body = ({ tenantId, companyId }, rest) => JSON.stringify({ tenant_id: tenantId, company_id: companyId, ...rest });
const enc = encodeURIComponent;

export const releaseAdminApi = {
  /** { switches: { admin, delivery, sites } } — booleans only (part 11). */
  status: () => request(`${BASE}/status`),
  /** Every tenant and company with release lines: { scopes: [{ tenantId, companyId, companyName, archived, lines }] }. */
  scopes: () => request(`${BASE}/scopes`),
  /** The scope's lines, newest first, each with what its pointer names, its name and its project's name. */
  lines: (scope, limit) => request(`${BASE}/lines?${q(scope, { limit })}`),
  /** One line: its name, the published release (evaluated), served or withheld, and its releases newest first. */
  line: (scope, lineUid) => request(`${BASE}/lines/${enc(lineUid)}?${q(scope)}`),
  /** Part 23: the company's own projects a new line may name. */
  projects: (scope) => request(`${BASE}/projects?${q(scope)}`),
  /** Part 22: register a line. `name` and `projectId` are optional; the audience never changes. */
  registerLine: (scope, { audience, projectId = null, name = null, idempotencyKey }) => request(`${BASE}/lines`, {
    method: 'POST', body: body(scope, { audience, project_id: projectId, name, idempotency_key: idempotencyKey }),
  }),
  /** Part 16: name or rename a line from the name seq seen (`stale_line_name` otherwise). */
  renameLine: (scope, lineUid, { name, expectedSeq, idempotencyKey }) => request(`${BASE}/lines/${enc(lineUid)}/name`, {
    method: 'PUT', body: body(scope, { name, expected_seq: expectedSeq, idempotency_key: idempotencyKey }),
  }),
  /**
   * Part 24: one release, evaluated: every pinned piece, what it owes and what it lacks, the decisions, the takedowns,
   * the targets it may publish to, and the authorities that may take it down (`takedown.yours`: the ones you hold here).
   */
  release: (scope, manifestUid) => request(`${BASE}/manifests/${enc(manifestUid)}?${q(scope)}`),
  /** Part 24: the company's signed-webhook destinations, for the Publish sheet's external distribution targets. */
  webhooks: (scope) => request(`${BASE}/webhooks?${q(scope)}`),
  /** Part 27: register (or re-register) a named webhook, from the seq seen for that name (0 for a new one). */
  registerWebhook: (scope, { name, url, audiences, expectedSeq, idempotencyKey }) => request(`${BASE}/webhooks`, {
    method: 'POST', body: body(scope, { op: 'register', name, url, audiences, expected_seq: expectedSeq, idempotency_key: idempotencyKey }),
  }),
  /** Part 27: disable a webhook, from the seq seen. */
  disableWebhook: (scope, { name, expectedSeq, idempotencyKey }) => request(`${BASE}/webhooks`, {
    method: 'POST', body: body(scope, { op: 'disable', name, expected_seq: expectedSeq, idempotency_key: idempotencyKey }),
  }),
  /** Part 27: the origins whose browsers may read the company's site records, the list seq, and its history. */
  siteOrigins: (scope) => request(`${BASE}/site-origins?${q(scope)}`),
  /** Part 27: allow or remove one origin, from the list seq seen (`stale_site_origins` otherwise). */
  changeSiteOrigin: (scope, { op, origin, expectedSeq, idempotencyKey }) => request(`${BASE}/site-origins`, {
    method: 'POST', body: body(scope, { op, origin, expected_seq: expectedSeq, idempotency_key: idempotencyKey }),
  }),
  /** Publish a release at the digest reviewed, from the pointer expected (`stale_approval` / `stale_revision` otherwise). */
  publish: (scope, manifestUid, { digest, expectedManifestUid, effects, idempotencyKey }) => request(`${BASE}/manifests/${enc(manifestUid)}/publish`, {
    method: 'POST', body: body(scope, { digest, expected_manifest_uid: expectedManifestUid, effects, idempotency_key: idempotencyKey }),
  }),
  /** Take down a release, or one pinned piece at its digest, under an authority you hold here. Permanent. */
  takedown: (scope, manifestUid, { digest, component = null, reasonCode, evidenceRef, authority, idempotencyKey }) => request(`${BASE}/manifests/${enc(manifestUid)}/takedown`, {
    method: 'POST',
    body: body(scope, {
      digest, component: component ? { revision_uid: component.revisionUid, digest: component.digest } : null,
      reason_code: reasonCode, evidence_ref: evidenceRef, authority, idempotency_key: idempotencyKey,
    }),
  }),
  /**
   * Part 25: the company's release outbox, newest first (at most 100): each effect's state, attempts and last error, and
   * its delivery result once applied. `manifest` narrows it to one release.
   */
  deliveries: (scope, { manifest = null, limit = null } = {}) => request(`${BASE}/deliveries?${q(scope, { manifest, limit })}`),
  /** Part 25: one bounded drain (at most 25 effects) across every company's outbox on this deployment. */
  drain: () => request(`${BASE}/drain`, { method: 'POST', body: JSON.stringify({}) }),
  /**
   * Part 26: who holds which release authority in the company now (`holders`), the vocabulary (`authorities`), and with
   * `history` the grant and revoke events newest first (at most 100).
   */
  authorities: (scope, { history = false } = {}) => request(`${BASE}/authorities?${q(scope, { history: history ? 1 : null })}`),
  /** Part 26: the company's linked people a grant may name, with what each holds and each key's seq. */
  candidates: (scope) => request(`${BASE}/authorities/candidates?${q(scope)}`),
  /** Part 26: grant one authority to one linked person, from the seq seen (`stale_revision` with `current` otherwise). */
  grantAuthority: (scope, { userId, authority, reason, expectedSeq, idempotencyKey }) => request(`${BASE}/authorities/grant`, {
    method: 'POST', body: body(scope, { user_id: userId, authority, reason, expected_seq: expectedSeq, idempotency_key: idempotencyKey }),
  }),
  /** Part 26: revoke one authority from one person, from the seq seen. It takes effect at once. */
  revokeAuthority: (scope, { userId, authority, reason, expectedSeq, idempotencyKey }) => request(`${BASE}/authorities/revoke`, {
    method: 'POST', body: body(scope, { user_id: userId, authority, reason, expected_seq: expectedSeq, idempotency_key: idempotencyKey }),
  }),
  /** Re-pin an earlier published release as a new release, from the head seen (`stale_revision` otherwise). */
  repin: (scope, lineUid, { targetManifestUid, expectedManifestUid, idempotencyKey }) => request(`${BASE}/lines/${enc(lineUid)}/repin`, {
    method: 'POST', body: body(scope, { target_manifest_uid: targetManifestUid, expected_manifest_uid: expectedManifestUid, idempotency_key: idempotencyKey }),
  }),
};
