import { request } from '../api.js';

/**
 * D10637-p1 (#10637, HG01) — routes/grow_talent_gaps.ts, mounted at /api/grow/talent-gaps.
 *   read(projectId)            the venture's company's functions that are a gap or thin, each with its deferral
 *   defer(projectId, decision) { function_name, until, reason, replaces }; answers the list again
 */
export const growTalentGapsApi = {
  read: (projectId) => request(`/grow/talent-gaps?project=${encodeURIComponent(projectId)}`),
  defer: (projectId, decision) => request('/grow/talent-gaps/defer', { method: 'POST', body: JSON.stringify({ project: projectId, ...decision }) }),
};
