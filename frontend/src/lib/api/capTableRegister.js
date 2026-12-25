// D1020/D1026 — a venture's recorded register: the CSV export and the PDF
// snapshot filed to the data room. Each writes its own audit row on the Worker.
// Worker: routes/captable.ts (`/register/:projectId/…`).
import { api, request } from '../api.js';

const exportBase = (projectId) => `/captable/register/${encodeURIComponent(projectId)}/export`;

export const capTableRegisterApi = {
  // D10628: what the CSV holds, then the CSV and its manifest together. The Worker reads the access and the data
  // again at download, and refuses a preview that matches neither.
  exportPreview: (projectId, { signal } = {}) => request(`${exportBase(projectId)}/preview`, { signal }),
  exportDownload: (projectId, preview, { signal } = {}) => request(`${exportBase(projectId)}/download?preview=${encodeURIComponent(preview)}`, { signal }),
  exportCsv: (projectId) => api._downloadCsv(`/captable/register/${encodeURIComponent(projectId)}/export.csv`, 'cap-table.csv'),
  snapshot: (projectId) => request(`/captable/register/${encodeURIComponent(projectId)}/snapshot`, { method: 'POST' }),
  // The venture's register read, with Carta's connection state for it (D1020 §3).
  live: (projectId) => request(`/captable/live?project_id=${encodeURIComponent(projectId)}`),
  // Name the venture a founder's Carta connection is the record for; null makes its rows account-level again.
  cartaVenture: (projectId) => request('/captable/carta/venture', { method: 'PUT', body: JSON.stringify({ project_id: projectId }) }),
};
