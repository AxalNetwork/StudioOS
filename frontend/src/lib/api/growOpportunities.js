// D10640 (#10640) — a venture's customer opportunities on Grow › Customers › Pipeline.
// Worker: routes/grow_opportunities.ts (`/grow/opportunities`). Nothing here sends a message to a customer.
import { request } from '../api.js';

const base = '/grow/opportunities';
const post = (path, projectId, body) => request(`${base}${path}`, { method: 'POST', body: JSON.stringify({ ...body, project: projectId }) });

export const growOpportunitiesApi = {
  // One page of up to 100, by next action date: { items, total, next_offset, can_write, members }.
  list: (projectId, offset = 0) => request(`${base}?${new URLSearchParams({ project: String(projectId), ...(offset ? { offset: String(offset) } : {}) })}`),
  add: (projectId, body) => post('', projectId, body),
  // Up to 200 rows: { read, created, matched, conflicts, refused, messages_sent, rows: [{ row, outcome, reason }] }.
  importRows: (projectId, system, rows) => post('/import', projectId, { system, rows }),
};
