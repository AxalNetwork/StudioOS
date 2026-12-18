// D5456 (#5456, ADP-02) — private deal preparations for platform admins: the queue, one draft's authoring view,
// its revision list, create and versioned save. Worker: routes/admin_deal_preparations.ts. Create and save are on
// since D5456 part 2; the Draft Deal dialog (pages/investor/dealflow/StudioParts.jsx) uses them. Every save names the
// revision it started from and an operation key; retry a lost response with the SAME key to learn its outcome.
// D5456 part 3: the project and lead pickers, searched and keyset-paged on the server (a failed read answers 503
// `picker_unavailable`, never an empty page).
// D5457 part 2: one draft's package preflight (`readiness`) and its issuer project's selectable sources (`sources`),
// from routes/admin_deal_package.ts. Both are read only; a failed read answers 503, never a pass or an empty page.
// D5457 part 3: `queueReadiness` reads the queue's release checks for up to 25 listed preparations in one request,
// each the same evaluator's answer as `readiness`; one row's failed read is that row's `unreadable`, never a pass.
// D5460-p2 (#5460, ADP-05): the reviewed release, from D5458-p3 (#5458). Submit, review, reopen, publish, withdraw or
// archive, and retry notices each send an operation key; resend the SAME key after a lost or ambiguous answer to learn
// what happened, never a new one. `reviews` is the review, release and delivery record; `preview` is the server's
// side-effect-free, simulated audience view of the live release or the candidate under review.
// #10167 (part of #5460): `pickInvestors`, active investors an invited audience can name, id and name only, paged
// like the other pickers; it decides no eligibility (readiness and publication re-read every recipient). With `ids`
// (#10167 part 2, at most 25) it answers which of those saved recipients the picker would list.
import { request } from '../api.js';

const qs = (params) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params || {})) if (v != null && v !== '') q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : '';
};

export const adminDealPreparationsApi = {
  queue: ({ state, limit, cursor } = {}) => request(`/admin/deals${qs({ state, limit, cursor })}`),
  pickProjects: ({ q, cursor, limit } = {}) => request(`/admin/deals/pickers/projects${qs({ q, cursor, limit })}`),
  pickLeads: ({ q, cursor, limit } = {}) => request(`/admin/deals/pickers/leads${qs({ q, cursor, limit })}`),
  pickInvestors: ({ q, cursor, limit, ids } = {}) => request(`/admin/deals/pickers/investors${qs({ q, cursor, limit, ids: Array.isArray(ids) ? ids.join(',') : undefined })}`),
  queueReadiness: (uids = []) => request(`/admin/deals/queue/readiness${qs({ uids: uids.join(',') })}`),
  readiness: (uid, { pointer } = {}) => request(`/admin/deals/${encodeURIComponent(uid)}/readiness${qs({ pointer })}`),
  sources: (uid, kind, { q, cursor, limit } = {}) => request(`/admin/deals/${encodeURIComponent(uid)}/sources/${encodeURIComponent(kind)}${qs({ q, cursor, limit })}`),
  get: (uid) => request(`/admin/deals/${encodeURIComponent(uid)}`),
  revisions: (uid, { before, limit } = {}) => request(`/admin/deals/${encodeURIComponent(uid)}/revisions${qs({ before, limit })}`),
  create: ({ companyId, projectId, operationKey, newRound, content } = {}) => request('/admin/deals', {
    method: 'POST',
    body: JSON.stringify({ company_id: companyId, project_id: projectId, operation_key: operationKey, new_round: newRound, content }),
  }),
  save: (uid, { expectedRevision, operationKey, changes } = {}) => request(`/admin/deals/${encodeURIComponent(uid)}`, {
    method: 'PATCH',
    body: JSON.stringify({ expected_revision: expectedRevision, operation_key: operationKey, changes }),
  }),
  submit: (uid, { expectedRevision, operationKey } = {}) => request(`/admin/deals/${encodeURIComponent(uid)}/submit`, { method: 'POST', body: JSON.stringify({ expected_revision: expectedRevision, operation_key: operationKey }) }),
  review: (uid, { decision, revisionUid, reason, operationKey } = {}) => request(`/admin/deals/${encodeURIComponent(uid)}/review`, { method: 'POST', body: JSON.stringify({ decision, revision_uid: revisionUid, reason, operation_key: operationKey }) }),
  reopen: (uid, { revisionUid, reason, operationKey } = {}) => request(`/admin/deals/${encodeURIComponent(uid)}/reopen`, { method: 'POST', body: JSON.stringify({ revision_uid: revisionUid, reason, operation_key: operationKey }) }),
  publish: (uid, { revisionUid, operationKey } = {}) => request(`/admin/deals/${encodeURIComponent(uid)}/publish`, { method: 'POST', body: JSON.stringify({ revision_uid: revisionUid, operation_key: operationKey }) }),
  end: (uid, { action, releaseUid, reason, operationKey } = {}) => request(`/admin/deals/${encodeURIComponent(uid)}/end`, { method: 'POST', body: JSON.stringify({ action, release_uid: releaseUid, reason, operation_key: operationKey }) }),
  dispatchNotices: (uid, { retryUnknown } = {}) => request(`/admin/deals/${encodeURIComponent(uid)}/notices/dispatch`, { method: 'POST', body: JSON.stringify({ retry_unknown: !!retryUnknown }) }),
  reviews: (uid) => request(`/admin/deals/${encodeURIComponent(uid)}/reviews`),
  preview: (uid, { audience, which } = {}) => request(`/admin/deals/${encodeURIComponent(uid)}/preview${qs({ audience, which })}`),
};
