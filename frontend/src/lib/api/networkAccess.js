/** D10717 (#10717): Super Admin management of HQ's named Network grants. The existing request client handles step-up. */
import { api, request } from '../api.js';

const grantsPath = '/intro-requests/operator/grants';
const holderPath = (id) => `${grantsPath}/${encodeURIComponent(id)}`;

export const networkAccessApi = {
  grants: () => request(grantsPath),
  admins: () => api.hqAdmins(),
  grant: (id, kind, reason) => request(holderPath(id), { method: 'POST', body: JSON.stringify({ kind, reason }) }),
  revoke: (id, kind, reason) => request(`${holderPath(id)}/${encodeURIComponent(kind)}`, {
    method: 'DELETE', body: JSON.stringify({ reason }),
  }),
};
