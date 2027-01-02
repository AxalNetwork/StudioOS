// D10640 (#10640) — who does what in an operating partner's firm, on Firm Settings, and Axal HQ's choice of a firm's main account.
// Worker: routes/partner_firm_access.ts.
import { request } from '../api.js';

const id = encodeURIComponent;
const put = (fields) => ({ method: 'PUT', body: JSON.stringify(fields) });

export const partnerFirmApi = {
  // { can_set, functions, set_by, note, people }. Only the main account reads its colleagues; anyone else reads their own row.
  people: () => request('/partner/firm/people'),
  // Sets exactly these functions. An empty list ends them all. Answers like `people`.
  setFunctions: (userId, functions) => request(`/partner/firm/people/${id(userId)}`, put({ functions })),
  // Axal HQ: { partner_id, main_user_id, settled_by: 'firm_email' | 'hq' | null, accounts }.
  mainAccount: (partnerId) => request(`/admin/partners/firms/${id(partnerId)}/main-account`),
  // `userId` null clears HQ's choice. Refused while an active account has the firm's own email.
  chooseMain: (partnerId, userId) => request(`/admin/partners/firms/${id(partnerId)}/main-account`, put({ user_id: userId })),
};
