import { request } from '../api.js';

export const adminAiAgentsComputeApi = {
  overview: () => request('/admin/ai-agents/compute'),
  lease: (uid) => request(`/admin/ai-agents/compute/leases/${encodeURIComponent(uid)}`),
};
