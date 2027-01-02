/** D6712 (#6712): what each filing on a partner firm's case still needs before Submitted (`/api/partner/formation/cases/:uid/filing-gates`). */
import { request } from '../api.js';

export const partnerFormationGatesApi = {
  read: (caseUid) => request(`/partner/formation/cases/${encodeURIComponent(caseUid)}/filing-gates`),
};
