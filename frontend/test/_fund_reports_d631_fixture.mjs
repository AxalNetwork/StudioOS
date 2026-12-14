// D631 fund page and reporting-period fixtures, moved out of fund_reports_d631.test.mjs by
// #10257 so fund_page_handoffs_6247 can reuse them without re-running d631's tests.
// Synthetic records only; nothing here registers a test.
export const page = { currency: 'USD', can_manage: true, periods: [], fund: { id: 10, name: 'Recorded Fund', status: 'investing', vintage_year: 2026, size_cents: 1000000, lp_count: 2,
  gp: { name: 'Recorded GP', title: null, entity: 'GP entity', email: 'gp@example.test' }, providers: { fund_admin: 'Recorded administrator', auditor: null, legal_counsel: null, custodian: null, valuation_policy: null } },
  totals: { committed_cents: 200000, invested_cents: 22222, invested_reason: null }, lpa: { status: 'signed', version: 3, updated_at: '2026-07-01' } };
export const period = { id: 1, period: 'Q2 2026', period_start: '2026-04-01', period_end: '2026-06-30', status: 'draft', revision: 'receipt', corrects_period_id: null,
  narrative: { letter: ['Recorded letter.'], developments: [{ date: '2026-05-12', title: 'Milestone', body: 'Recorded development.' }], outlook: ['Next quarter.'], subsequent: [{ d: '2026-07-08', e: 'Recorded event.' }] } };
