// D10640 (#10640) — a venture's customer opportunities on Grow › Customers › Pipeline.
// Worker: routes/grow_opportunities.ts (`/grow/opportunities`). Nothing here sends a message to a customer.
import { request } from '../api.js';

// Each path is written out, so `check-api-drift` matches every call to its Worker route.
const id = encodeURIComponent;
const body = (projectId, fields) => JSON.stringify({ ...fields, project: projectId });

export const growOpportunitiesApi = {
  // One page of up to 100, by next action date: { items, total, next_offset, can_write, members }.
  list: (projectId, offset = 0) => request(`/grow/opportunities?${new URLSearchParams({ project: String(projectId), ...(offset ? { offset: String(offset) } : {}) })}`),
  add: (projectId, fields) => request('/grow/opportunities', { method: 'POST', body: body(projectId, fields) }),
  // Up to 200 rows: { read, created, matched, conflicts, refused, messages_sent, rows: [{ row, outcome, reason }] }.
  importRows: (projectId, system, rows) => request('/grow/opportunities/import', { method: 'POST', body: body(projectId, { system, rows }) }),
  // One opportunity whole: { opportunity, proposals, deliverables, invoices, cash_events, renewals, reviews, history, grants, members, can_write }. A part this person may not see is null, with its reason on `opportunity`.
  read: (projectId, uid) => request(`/grow/opportunities/${id(uid)}?${new URLSearchParams({ project: String(projectId) })}`),
  // Every change names the revision or version it was opened at, and is refused with 409 when someone else saved first.
  change: (projectId, uid, fields) => request(`/grow/opportunities/${id(uid)}`, { method: 'PATCH', body: body(projectId, fields) }),
  addProposal: (projectId, uid, fields) => request(`/grow/opportunities/${id(uid)}/proposals`, { method: 'POST', body: body(projectId, fields) }),
  decideProposal: (projectId, uid, proposal, fields) => request(`/grow/opportunities/${id(uid)}/proposals/${id(proposal)}`, { method: 'PATCH', body: body(projectId, fields) }),
  addDeliverable: (projectId, uid, fields) => request(`/grow/opportunities/${id(uid)}/deliverables`, { method: 'POST', body: body(projectId, fields) }),
  recordDelivery: (projectId, uid, deliverable, fields) => request(`/grow/opportunities/${id(uid)}/deliverables/${id(deliverable)}/events`, { method: 'POST', body: body(projectId, fields) }),
};
