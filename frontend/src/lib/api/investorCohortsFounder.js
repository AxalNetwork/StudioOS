// D9814 (#9814) — the founder's client for Investor cohort access (D959, #2792):
// Account › Privacy › Investors and your cohort (D4955-p2, boards AC-12 to AC-19).
// Worker: routes/investor_cohorts.ts, mounted at /api/investor-cohorts, every
// route `requireAuth`; the founder is the signed-in user.
//   GET  /founder/access                      the investors who can or could see them → { items }
//   PUT  /founder/access/:investorUserId      { visible } hides from one investor, or shows again → { items }
//   GET  /founder/intros                      the requests made to them, newest first → { items }
//   POST /founder/intros/:uid/decide          { accepted } decides once → { intro } (409 already_decided, 404 intro_not_found)
// The investor's email address arrives only on an accepted request; the
// founder's own address is never sent to the investor by these routes.
import { request } from '../api.js';

const enc = encodeURIComponent;
const BASE = '/investor-cohorts/founder';

export const founderCohortAccessApi = {
  access: () => request(`${BASE}/access`),
  setVisible: (investorUserId, visible) => request(`${BASE}/access/${enc(investorUserId)}`, {
    method: 'PUT', body: JSON.stringify({ visible: !!visible }),
  }),
  intros: () => request(`${BASE}/intros`),
  decide: (uid, accepted) => request(`${BASE}/intros/${enc(uid)}/decide`, {
    method: 'POST', body: JSON.stringify({ accepted: !!accepted }),
  }),
};
