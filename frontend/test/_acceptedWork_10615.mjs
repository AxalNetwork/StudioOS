// #10615: one Accepted work read, as `services/acceptedWork.ts` answers it. The Node test holds its shape to the
// Worker's; the browser spec serves it. Every count here is made up.
const NO_MINUTES = 'No record holds how long a reviewer spent.';
const FOLLOW_UP = 'No record holds a follow-up answer.';
const measure = (from, to, numerator, denominator, immature = 0, first_mature_on = null) => ({ window_days: [from, to], numerator, denominator, immature, first_mature_on });
const cohort = (id, accounts, over) => ({
  id, population: 'founder', accounts, excluded: 1, accepted_packets: 9, resubmissions_collapsed: 2, window_open: false,
  first_acceptance: measure(0, 7, 4, 8), different_packet: measure(7, 14, 3, 8),
  verdict: { within_days: 7, completed: 7, mature_requests: 7, immature: 0 },
  review: { open: 3, reviews: 7, rework: 2, median_human_min: null, human_missing: 7, human_reason: NO_MINUTES, median_machine_min: null, machine_reason: 'No record ties machine time to a packet.' },
  continuation: { recorded: false, reason: FOLLOW_UP },
  exclusions: [
    { reason: 'staff', label: 'Staff account', count: 1, note: 'Counted by the admin role.' },
    { reason: 'not_founder', label: 'Not a founder account', count: 0, note: 'Investors, partners and advisors.' },
    { reason: 'withdrew', label: 'Withdrew before a first request', count: null, note: 'No record names one.' },
    { reason: 'institutional', label: 'Institutional buyer, counted under Purchase decisions', count: null, note: 'No record marks one.' },
  ],
  ...over,
});
export const OLDER = cohort('2026-11-23', 8);
export const NEWER = cohort('2026-12-07', 8, {
  accepted_packets: 3, resubmissions_collapsed: 1, window_open: true,
  first_acceptance: measure(0, 7, 2, 5, 3, '2026-12-17'), different_packet: measure(7, 14, 0, 0, 8, '2026-12-22'),
  verdict: { within_days: 7, completed: 4, mature_requests: 6, immature: 3 },
});
export const accepted = (over = {}) => ({
  available: true,
  snapshot: { id: 'AW1-2026-12-15', cutoff_utc: '2026-12-15T00:00:00.000Z', rules_version: 1, stored_at: null, stale: false, latest: { id: 'AW1-2026-12-15', cutoff: '2026-12-15' }, latest_stored: { id: 'AW1-2026-12-14', cutoff: '2026-12-14' } },
  cohorts: [NEWER, OLDER].map(({ id, population, accounts }) => ({ id, population, accounts })),
  compared: [NEWER, OLDER],
  revisions: [{ recorded_on: '2026-12-10', cohort: OLDER.id, measure: 'First acceptance', snapshot: 'AW1-2026-12-07', cutoff: '2026-12-07', was: { value: 5, of: 8 }, now: { value: 4, of: 8 }, why: 'A verdict was reopened after this snapshot.' }],
  follow_up_window: { days: [14, 42] },
  purchases: { recorded: false, population: 'institutional', reason: 'No record holds what an institutional buyer was offered and decided.' },
  limits: ['This deployment\'s own database only.'],
  ...over,
});
export const followedUp = (yes, no, asked) => ({ recorded: true, yes, no, unknown: asked - yes - no, answered: yes + no, asked, window_closes_utc: '2027-01-12T00:00:00.000Z', rate: yes + no === asked ? { numerator: yes, denominator: asked } : null });
