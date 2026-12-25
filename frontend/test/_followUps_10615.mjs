// #10615 part 5: the Follow-up answers reads, as `services/followUpAnswers.ts` answers them. The Node test holds their
// shape to the Worker's; the browser spec serves them. Every person, venture, date and count is invented.
export const said = (answer, recorded_at, over = {}) => ({ answer, recorded_at, by: 'Sample operator', by_you: true, ...over });
const account = (id, day, over = {}) => {
  const first = Date.parse(`${day}T09:00:00Z`);
  return { id, name: `Sample founder ${id}`, ventures: [`Sample venture ${id}`], first_request_at: new Date(first).toISOString(), day14_at: new Date(first + 14 * 86_400_000).toISOString(), reached: true, packets_since: 0, latest_packet_at: null, latest: null, ...over };
};
const cohort = (id, accounts, over = {}) => {
  const asked = accounts.filter((a) => a.reached);
  return { id, window_closes_utc: '2027-01-05T00:00:00.000Z', closed: false, asked: asked.length, answered: asked.filter((a) => a.latest && a.latest.answer !== 'unknown').length, accounts, ...over };
};
export const WAITING = account(4, '2026-12-08', { reached: false });
export const list = (over = {}) => ({
  as_of: '2026-12-15T12:00:00.000Z', next_snapshot: '2026-12-21', can_record: true, to_answer: 3,
  cohorts: [
    cohort('2026-12-07', [WAITING], { window_closes_utc: null }),
    cohort('2026-11-23', [
      account(1, '2026-11-24', { packets_since: 2, latest_packet_at: '2026-12-11T10:00:00.000Z' }),
      account(2, '2026-11-25', { ventures: [], latest: said('unknown', '2026-12-10T10:00:00.000Z', { by: 'Second operator', by_you: false }) }),
      account(3, '2026-11-26', { packets_since: 1, latest_packet_at: '2026-12-12T10:00:00.000Z', latest: said('yes', '2026-12-13T10:00:00.000Z') }),
    ]),
    cohort('2026-10-26', [account(5, '2026-10-27')], { window_closes_utc: '2026-12-09T00:00:00.000Z', closed: true }),
  ],
  ...over,
});
export const one = (over = {}) => ({
  as_of: '2026-12-15T12:00:00.000Z', next_snapshot: '2026-12-21', can_record: true, cohort: '2026-11-23', first_accepted_at: '2026-11-26T10:00:00.000Z',
  account: account(1, '2026-11-24', { packets_since: 2, latest_packet_at: '2026-12-11T10:00:00.000Z', latest: said('no', '2026-12-15T10:00:00.000Z') }),
  answers: [
    { ...said('no', '2026-12-15T10:00:00.000Z'), counts: { first: '2026-12-21', last: null } },
    { ...said('unknown', '2026-12-09T10:00:00.000Z', { by: null, by_you: false }), counts: { first: '2026-12-14', last: '2026-12-14' } },
    { ...said('yes', '2026-12-08T10:00:00.000Z', { by: 'Second operator', by_you: false }), counts: null },
  ],
  ...over,
});
