// D6143 (#6143) — an IC decision's voting roster. Worker: routes/ic.ts.
//
// The person who opened the decision, or an Admin, picks who votes, from the
// firm's Investor licence holders (Q4 A of the #6153 brief). A decision with
// no roster has no eligible count: the read says null with its reason, never
// 0. A roster can also be sent when opening, as `voter_user_ids` on
// `api.icCreate`.
import { request } from '../api.js';

export const icRosterApi = {
  /**
   * {roster: {available, eligible, voted, recused, to_vote, counted, not_voted, off_roster, members, reason?},
   * may_edit, closed, candidates: [{user_id, name}] | null, candidates_total, candidates_cut, no_longer_eligible: [user_id] | null}.
   * The last four are only for whoever may set the roster. `candidates_cut` is true when the list stops short of
   * `candidates_total`; `closed` is true once the decision is recorded, and then nobody may edit it (D10798 part 3); `no_longer_eligible` names roster members who could not be picked today (D10798).
   */
  get: (uid) => request(`/ic/${encodeURIComponent(uid)}/roster`),
  /**
   * Replaces the roster. Refusals: roster_invalid, roster_needs_firm, roster_voter_not_eligible (never for someone who has
   * voted or recused), roster_omits_voter, roster_closed.
   */
  set: (uid, userIds) => request(`/ic/${encodeURIComponent(uid)}/roster`, {
    method: 'PUT',
    body: JSON.stringify({ user_ids: userIds }),
  }),
};
