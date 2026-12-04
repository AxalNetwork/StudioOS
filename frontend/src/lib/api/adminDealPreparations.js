// D5456 (#5456, ADP-02) — private deal preparations for platform admins: the queue, one draft's authoring view,
// its revision list, create and versioned save. Worker: routes/admin_deal_preparations.ts. Create and save are on
// since D5456 part 2; the Draft Deal dialog (pages/investor/dealflow/StudioParts.jsx) uses them. Every save names the
// revision it started from and an operation key; retry a lost response with the SAME key to learn its outcome.
// D5456 part 3: the project and lead pickers, searched and keyset-paged on the server (a failed read answers 503
// `picker_unavailable`, never an empty page).
// D5457 part 2: one draft's package preflight (`readiness`) and its issuer project's selectable sources (`sources`),
// from routes/admin_deal_package.ts. Both are read only; a failed read answers 503, never a pass or an empty page.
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
};
