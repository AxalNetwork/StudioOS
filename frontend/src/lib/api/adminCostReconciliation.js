// D10664 part 2 (#10664). What one scope's agent tasks cost per accepted result, for Super Admins. No screen calls it
// yet. Worker: routes/admin_agent_cost_reconciliation.ts (reads, never writes).
//   read({ scope, id, from, to, cutoff })
//       scope: 'company' or 'project'. from, to: UTC days, both included. cutoff: 'YYYY-MM-DDTHH:MM:SSZ', now when left out.
//       Money is in whole micro-USD. A figure that cannot be given is { available: false, reason } or
//       { recorded: false, reason }, never 0. 400 invalid_scope, invalid_window, invalid_cutoff; 404 scope_not_found;
//       409 mixed_scope; 422 cohort_too_large; 503 reconciliation_unavailable.
import { request } from '../api.js';

export const adminCostReconciliationApi = {
  read: ({ scope, id, from, to, cutoff } = {}) => {
    const q = new URLSearchParams({ scope, id: String(id), from, to, ...(cutoff ? { cutoff } : {}) });
    return request(`/admin/ai-agents/cost-reconciliation?${q}`);
  },
};
