// D10615 (#10615): the Accepted work view of HQ Analytics. Worker: routes/admin_hq.ts over services/acceptedWork.ts
// (Super Admin only), and the Follow-up answers page over services/followUpAnswers.ts, which names accounts.
//   read({ cutoff, cohorts })   GET /admin/hq/analytics?view=accepted-work
//       cutoff: a UTC day, today when left out. cohorts: one or two week ids from the read's own list.
//       → { view, accepted_work: { available, snapshot, cohorts, any_mature, compared, revisions, … } }, or
//         accepted_work.available false with `unreadable` and `reason`. 400 bad_cutoff or bad_cohorts, 403 for others.
//         `follow_ups.to_answer`: accounts past day 14 with no yes or no, or null when that could not be read.
//   followUps()                 GET /admin/hq/analytics/follow-ups → { next_snapshot, can_record, to_answer, cohorts }
//   followUp(id)                GET /admin/hq/analytics/follow-ups/:id → { account, cohort, answers, next_snapshot, can_record }
//   recordFollowUp({ account_user_id, answer })  POST /admin/hq/analytics/follow-ups → { recorded, answer }
//   draftFollowUp(id, { estimate? })  POST /admin/hq/analytics/follow-ups/:id/draft → { estimate } | { draft: { text } }
import { request } from '../api.js';

export const hqAcceptedWorkApi = {
  read: ({ cutoff, cohorts = [] } = {}) => {
    const q = new URLSearchParams({ view: 'accepted-work', ...(cutoff ? { cutoff } : {}), ...(cohorts.length ? { cohorts: cohorts.join(',') } : {}) });
    return request(`/admin/hq/analytics?${q}`);
  },
  followUps: () => request('/admin/hq/analytics/follow-ups'),
  followUp: (id) => request(`/admin/hq/analytics/follow-ups/${encodeURIComponent(id)}`),
  recordFollowUp: ({ account_user_id, answer }) => request('/admin/hq/analytics/follow-ups', { method: 'POST', body: JSON.stringify({ account_user_id, answer }) }),
  draftFollowUp: (id, { estimate } = {}) => request(`/admin/hq/analytics/follow-ups/${encodeURIComponent(id)}/draft`, { method: 'POST', timeoutMs: 60_000, body: JSON.stringify(estimate ? { estimate: true } : {}) }),
};
