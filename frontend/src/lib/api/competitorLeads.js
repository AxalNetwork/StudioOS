/**
 * D7836 (#7836): a competitor analysis's leads, the names a run could not resolve or read (`routes/competitors.ts`).
 *
 * `resolve` is the hand-add with a lead: the lead becomes that competitor, with its id kept. Send either the directory
 * company the member picked (`{ directory_uid }`) or the site they typed (`{ url }`), never both. Both calls answer the
 * whole analysis.
 */
import { request } from '../api.js';

const at = (analysisId) => `/competitors/${encodeURIComponent(analysisId)}`;

export const competitorLeadsApi = {
  remove: (analysisId, leadId) => request(`${at(analysisId)}/leads/${encodeURIComponent(leadId)}`, { method: 'DELETE' }),
  resolve: (analysisId, leadId, body) => request(`${at(analysisId)}/candidates`, { method: 'POST', body: JSON.stringify({ ...body, lead_id: leadId }) }),
};
