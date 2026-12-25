/**
 * D10649 part 2 (#10649) — HQ's findings on one formation case document. `get` answers the six parts for each purpose
 * and every finding; `record` adds one, with the `sha256` of the document that was read (null when it has none).
 */
import { request } from '../api.js';

const path = (uid, doc) => `/admin/formation/cases/${encodeURIComponent(uid)}/documents/${encodeURIComponent(doc)}/findings`;

export const adminFormationDocumentFindingsApi = {
  get: (uid, doc) => request(path(uid, doc)),
  record: (uid, doc, body) => request(path(uid, doc), { method: 'POST', body: JSON.stringify(body || {}) }),
};
