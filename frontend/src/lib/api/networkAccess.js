/** D10717 (#10717): Super Admin management of HQ's named Network grants. The existing request client handles step-up. */
import { api, request } from '../api.js';

const grantsPath = '/intro-requests/operator/grants';
const holderPath = (id) => `${grantsPath}/${encodeURIComponent(id)}`;

// The request client throws a status-less Error when the session has already ended.
// Mark that as 401 so the console can refuse without reading the raw sentence.
function grantsRequest(path, options) {
  return request(path, options).catch((error) => {
    if (error?.status == null && error?.message === 'Session expired') error.status = 401;
    throw error;
  });
}

export const networkAccessApi = {
  grants: () => grantsRequest(grantsPath),
  admins: () => api.hqAdmins(),
  grant: (id, kind, reason) => grantsRequest(holderPath(id), { method: 'POST', body: JSON.stringify({ kind, reason }) }),
  revoke: (id, kind, reason) => grantsRequest(`${holderPath(id)}/${encodeURIComponent(kind)}`, {
    method: 'DELETE', body: JSON.stringify({ reason }),
  }),
};
