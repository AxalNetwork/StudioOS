// D5570 part 3. Read-only HQ Compute overview and lease detail for Super Admins.
import { request } from '../api.js';

export const adminAiAgentsComputeApi = {
  overview: () => request('/admin/ai-agents/compute'),
  lease: (uid) => request(`/admin/ai-agents/compute/leases/${encodeURIComponent(uid)}`),
};
