/** D6711 part 3 (#6711): a partner firm's requests to the founder on a case: read them with their answers, then accept, return or cancel one (`/api/partner/formation/cases/:uid/requests`). */
import { request } from '../api.js';

const base = (caseUid) => `/partner/formation/cases/${encodeURIComponent(caseUid)}/requests`;
const decide = (caseUid, requestUid, decision, body) =>
  request(`${base(caseUid)}/${encodeURIComponent(requestUid)}/${decision}`, { method: 'POST', body: JSON.stringify(body || {}) });

export const partnerFormationRequestsApi = {
  list: (caseUid) => request(base(caseUid)),
  accept: (caseUid, requestUid, partnerReference) =>
    decide(caseUid, requestUid, 'accept', partnerReference == null ? {} : { partner_reference: partnerReference }),
  sendBack: (caseUid, requestUid, reason) => decide(caseUid, requestUid, 'return', { reason }),
  cancel: (caseUid, requestUid) => decide(caseUid, requestUid, 'cancel', {}),
};
