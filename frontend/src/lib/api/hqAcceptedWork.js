// D10615 (#10615): the Accepted work view of HQ Analytics. Worker: routes/admin_hq.ts over services/acceptedWork.ts
// (Super Admin only). Follow-up answers are recorded by POST /admin/hq/analytics/follow-ups, which has no screen yet.
//   read({ cutoff, cohorts })   GET /admin/hq/analytics?view=accepted-work
//       cutoff: a UTC day, today when left out. cohorts: one or two week ids from the read's own list.
//       → { view, accepted_work: { available, snapshot, cohorts, any_mature, compared, revisions, … } }, or
//         accepted_work.available false with `unreadable` and `reason`. 400 bad_cutoff or bad_cohorts, 403 for others.
import { request } from '../api.js';

export const hqAcceptedWorkApi = {
  read: ({ cutoff, cohorts = [] } = {}) => {
    const q = new URLSearchParams({ view: 'accepted-work', ...(cutoff ? { cutoff } : {}), ...(cohorts.length ? { cohorts: cohorts.join(',') } : {}) });
    return request(`/admin/hq/analytics?${q}`);
  },
};
