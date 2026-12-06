// D9813 (#9813): the investor's own side of Investor cohort access (D959, #2792).
// Worker: routes/investor_cohorts.ts, mounted at /api/investor-cohorts. Every read
// checks, every time, a verified investor, the program (`memberProgramRefusal`), an
// open grant and its signed NDA. The admin routes are `investorCohorts.js`.
//   GET  /me                          { items: [{ uid, cohort: { id, label }, state, nda_state, scope, granted_at, ends_at }] }
//   GET  /me/:cycleId/ventures        { cohort, scope, ventures: [{ founder_user_id, founder_name, venture?, weeks?, intro }] }
//   POST /me/:cycleId/intros          { founder_user_id, message? } → 201 { intro: { uid, founder_user_id, state } }
// Refusals: 403 not_verified · program_entitlement_required · not_assigned · nda_required;
// 503 program_entitlement_unavailable; 400 bad_cycle_id · message_too_long; 404 founder_not_in_cohort;
// 409 already_requested. No reply carries a founder's email, and a founder who hid is left out.
import { request } from '../api.js';

const enc = encodeURIComponent;
const BASE = '/investor-cohorts/me';

export const investorCohortsMeApi = {
  grants: () => request(BASE),
  ventures: (cycleId) => request(`${BASE}/${enc(String(cycleId))}/ventures`),
  askIntro: (cycleId, founderUserId, message = '') => {
    const text = String(message || '').trim();
    return request(`${BASE}/${enc(String(cycleId))}/intros`, {
      method: 'POST',
      body: JSON.stringify(text ? { founder_user_id: founderUserId, message: text } : { founder_user_id: founderUserId }),
    });
  },
};
