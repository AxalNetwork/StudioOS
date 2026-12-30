// D10640 (#10640) — an operating partner's opportunities on Pipeline › Leads, and what they add to Delivery › Deliverables.
// Worker: routes/partner_opportunities.ts (`/partner/opportunities`). Nothing here sends a message to a client.
import { request } from '../api.js';

const id = encodeURIComponent;
const send = (method, fields) => ({ method, body: JSON.stringify(fields) });

export const partnerOpportunitiesApi = {
  // One page of up to 100, by next action date: { items, next_offset, read_at, people }.
  list: (offset = 0) => request(`/partner/opportunities?${new URLSearchParams(offset ? { offset: String(offset) } : {})}`),
  // One opportunity: { opportunity, people, closed, scope_text, versions, deliverables, handoff }. `handoff` is why it cannot go to Delivery yet, or null.
  read: (needId) => request(`/partner/opportunities/${id(needId)}`),
  // Each names the revision it was opened at, and is refused with 409 when someone else saved first.
  save: (needId, fields) => request(`/partner/opportunities/${id(needId)}`, send('PUT', fields)),
  handOff: (needId, fields) => request(`/partner/opportunities/${id(needId)}/handoff`, send('POST', fields)),
  // Due date, who delivers it and the client's disputes, for up to 300 deliverables: { items }.
  deliveryFacts: (ids) => request(`/partner/opportunities/deliverables?${new URLSearchParams({ ids: ids.join(',') })}`),
  recordDispute: (deliverableId, fields) => request(`/partner/opportunities/deliverables/${id(deliverableId)}/disputes`, send('POST', fields)),
  answerDispute: (deliverableId, dispute, fields) => request(`/partner/opportunities/deliverables/${id(deliverableId)}/disputes/${id(dispute)}/answer`, send('POST', fields)),
};
