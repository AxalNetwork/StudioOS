/** D6711 (#6711): a partner firm's formation offers, its answer to one, its cases and one case read (`/api/partner/formation`). */
import { request } from '../api.js';

const offer = (uid, answer, body) =>
  request(`/partner/formation/offers/${encodeURIComponent(uid)}/${answer}`, { method: 'POST', body: JSON.stringify(body || {}) });

export const partnerFormationApi = {
  offers: () => request('/partner/formation/offers'),
  accept: (uid) => offer(uid, 'accept', {}),
  decline: (uid, reason) => offer(uid, 'decline', { reason }),
  cases: () => request('/partner/formation/cases'),
  getCase: (uid) => request(`/partner/formation/cases/${encodeURIComponent(uid)}`),
};
