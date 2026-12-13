// D9825 (#9825) — account-scoped reads and explicit lifecycle changes on existing D5058 user licences.
import { request } from '../api.js';

const post = (path, body) => request(path, { method: 'POST', body: JSON.stringify(body) });

export const userLicencesApi = {
  forAccount: (id) => request(`/admin/accounts/${encodeURIComponent(id)}/user-licences`),
  status: (uid, body) => post(`/admin/user-licences/${encodeURIComponent(uid)}/status`, body),
  renew: (uid, body) => post(`/admin/user-licences/${encodeURIComponent(uid)}/renew`, body),
};
