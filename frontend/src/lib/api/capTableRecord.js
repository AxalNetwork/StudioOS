// D1017 — a venture's cap table record: what was issued (by holder, by class,
// outstanding, fully diluted), its proposals, history, share classes and
// currency, apart from the model a scenario computes. Worker: the
// `/record/:projectId` section of routes/captable.ts.
//
// D1021 — part 6: a close's proposals (one per investor, the same row the
// Closing room decides) and Eadwyn's read of a signed document, which drafts
// non-money terms only.
import { api, request } from '../api.js';

const base = (projectId) => `/captable/record/${encodeURIComponent(projectId)}`;
const post = (path, body) => request(path, { method: 'POST', body: JSON.stringify(body || {}) });

export const capTableRecordApi = {
  read: (projectId) => request(base(projectId)),
  // D1025 — `section` ('record' or 'changes') reads one of History's two blocks,
  // each paged on its own; `filters` narrow the record's timeline (q, kind,
  // source, has_document, from, to). Without a section it is D1017's read.
  history: (projectId, { page = 1, pageSize, section, filters = {} } = {}) => {
    const q = new URLSearchParams({ page: String(page) });
    if (pageSize) q.set('page_size', String(pageSize));
    if (section) q.set('section', section);
    for (const [k, v] of Object.entries(filters || {})) if (v != null && v !== '') q.set(k, String(v));
    return request(`${base(projectId)}/history?${q}`);
  },
  propose: (projectId, body) => post(`${base(projectId)}/proposals`, body),
  accept: (projectId, uid, body) => post(`${base(projectId)}/proposals/${encodeURIComponent(uid)}/accept`, body),
  dismiss: (projectId, uid, body) => post(`${base(projectId)}/proposals/${encodeURIComponent(uid)}/dismiss`, body),
  record: (projectId, body) => post(`${base(projectId)}/issuances`, body),
  void: (projectId, uid, reason) => post(`${base(projectId)}/issuances/${encodeURIComponent(uid)}/void`, { reason }),
  // D1026 — a spreadsheet's rows as proposals (origin 'import'), never on the record.
  importRows: (projectId, body) => post(`${base(projectId)}/proposals/import`, body),
  // D1026 — the record and its history as one spreadsheet (CSV), audited on the Worker.
  exportCsv: (projectId) => api._downloadCsv(`${base(projectId)}/export.csv`, 'cap-table-record.csv'),
  createClass: (projectId, body) => post(`${base(projectId)}/classes`, body),
  // D9795: `body.updated_at` is the class's updated_at as read; an edit made since answers 409 `class_changed`.
  updateClass: (projectId, uid, body) => request(`${base(projectId)}/classes/${encodeURIComponent(uid)}`, {
    method: 'PATCH',
    body: JSON.stringify(body || {}),
  }),
  // D9795: Remove a class nothing refers to; one an issuance names answers 409 `class_in_use`.
  removeClass: (projectId, uid, reason) => request(`${base(projectId)}/classes/${encodeURIComponent(uid)}`, {
    method: 'DELETE',
    body: JSON.stringify(reason ? { reason } : {}),
  }),
  close: (projectId, closeUid) => request(`${base(projectId)}/closes/${encodeURIComponent(closeUid)}`),
  proposeFromClose: (projectId, closeUid, body) => post(`${base(projectId)}/closes/${encodeURIComponent(closeUid)}/proposals`, body),
  readDocument: (projectId, documentRef) => post(`${base(projectId)}/document-read`, { document_ref: documentRef }),
  setCurrency: (projectId, currency, reason) => request(`${base(projectId)}/currency`, {
    method: 'PUT',
    body: JSON.stringify(reason ? { currency, reason } : { currency }),
  }),
};
