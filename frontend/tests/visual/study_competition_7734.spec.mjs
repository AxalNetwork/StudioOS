/**
 * D7734 (#7734, canvas D7703-p3 boards RST-23, RST-24, RST-31 D/E/F, RST-32 C/D/PE): Competition and pricing at a
 * desk and a phone, in light and dark. The project and its study are real (the Worker on SQLite); the comparison, the
 * study's references and the analysis's hints are answered here. No page is wider than the screen. Every name and
 * figure is made up.
 *
 *   npm run build   (repo root)
 *   cd frontend && npx --no-install playwright test -c tests/visual/playwright.config.mjs study_competition_7734.spec.mjs
 */
import { test, expect } from '@playwright/test';
import { prepare } from './_editor.mjs';
test.setTimeout(120_000);

const terms = (over) => ({ charge_type: 'subscription', pricing_unit: 'per_seat', unit_quantity: null, unit_label: null,
  billing_period: 'monthly', contract_term: 'no_commitment', currency: 'EUR', ...over });
const price = (ref, over) => ({ alternative_uid: 'alt-a', alternative_uids: ['alt-a'], ref_uid: ref, competitor_name: 'Sample Rival',
  product: 'Booking', plan: 'Starter', amount: '49', region: 'europe', captured_on: '2026-11-03', source_kind: 'official_page',
  source_url: 'https://rival.example/pricing', ...over });
const field = (value, support = 'unsupported', evidence = []) => ({ value, support, evidence });
const COMPARISON = {
  alternatives: [
    { uid: 'alt-a', kind: 'direct_competitor', name: 'Sample Rival', segment_uid: null, revision: 2,
      fields: { target_customer: field('Practices with one or two dentists', 'supported', [{ link_uid: 'l1', ref_uid: 'r9', kind: 'market_observation', state: 'ok', label: 'Sample practice census' }]),
        distribution: field('Self-serve sign-up online'), differentiation_claim: field('Reminder messages', 'not_readable', [{ link_uid: 'l2', ref_uid: 'r8', kind: 'competitor_analysis', state: 'unreadable' }]) },
      prices: [{ link_uid: 'lp1', ref_uid: 'p1', state: 'ok', pinned: { withdrawn: false } }, { link_uid: 'lp3', ref_uid: 'p3', state: 'withheld' },
        { link_uid: 'lp4', ref_uid: 'p4', state: 'ok', pinned: { product: 'Booking', plan: 'Group', withdrawn: true, withdrawn_reason: 'The list was for another region.' } }],
      revenue: [{ link_uid: 'l5', ref_uid: 'r5', kind: 'market_observation', state: 'ok', label: 'Sample company accounts, 2025' }], market_share: [],
      willingness_to_pay: { state: 'no_references', listed: [] } },
    { uid: 'alt-b', kind: 'adjacent_product', name: 'Sample Suite', segment_uid: null, revision: 1, fields: { buying_process: field('Annual contract through a dealer') },
      prices: [], revenue: [], market_share: [], willingness_to_pay: { state: 'read', listed: [{ ref_uid: 'w2' }] } },
    { uid: 'alt-c', kind: 'status_quo', name: 'Paper diary and phone', segment_uid: null, revision: 1, fields: {}, prices: [], revenue: [], market_share: [],
      willingness_to_pay: { state: 'no_references', listed: [] } },
  ],
  price_comparison: {
    lines: [{ terms: terms(), prices: [price('p1'), price('p5', { plan: 'Practice', amount: '89' }), price('p6', { plan: 'Free', amount: '0' })] }],
    not_comparable: [{ ...price('p2', { alternative_uid: 'alt-b', alternative_uids: ['alt-b'], competitor_name: 'Sample Suite', product: 'Scheduling', plan: 'Module', amount: '1200', region: 'europe', captured_on: '2026-10-30' }),
      terms: terms({ billing_period: 'annual', contract_term: 'annual', currency: 'USD' }), reason: 'terms_differ', differs_on: ['billing_period', 'contract_term', 'currency'], nearest_ref_uid: 'p1' },
    { ...price('p7', { alternative_uid: 'alt-b', alternative_uids: ['alt-b'], competitor_name: 'Sample Suite', product: 'Scheduling', plan: 'Enterprise', amount: null, captured_on: '2026-10-30' }),
      terms: terms({ charge_type: 'quote', billing_period: 'not_stated', contract_term: 'not_stated' }), reason: 'term_not_stated', differs_on: ['billing_period', 'contract_term'], nearest_ref_uid: null }],
  },
  withheld: { prices: 2, willingness_to_pay: 0 },
  willingness_to_pay: { state: 'read', omitted: { no_amount: 0, no_period: 0 }, withheld: { count: 0, refs: [] }, not_read: { count: 0, refs: [] }, listed: [
    { ref_uid: 'w1', kind: 'would_pay', status: 'to_confirm', amount_cents: 4900, currency: 'EUR', period: 'month', date: '2026-10-21' },
    { ref_uid: 'w2', kind: 'loi', status: 'confirmed', amount_cents: 58800, currency: 'EUR', period: 'year', date: '2026-11-02' }] },
};
const REFS = [
  { uid: 'ref-an', kind: 'competitor_analysis', state: 'ok', source_label: 'Sample scheduling competitors', pinned: { analysis_id: 'an-7734', saved_at: '2026-10-28T09:00:00Z' } },
  { uid: 'ref-other', kind: 'competitor_analysis', state: 'refused' },
  { uid: 'ref-reading', kind: 'market_reading', state: 'ok', pinned: { price_label: 'Service-engagement price in US dollars, not a competitor’s product price',
    metric: 'Sample onboarding service', scope: 'one practice, setup and staff training', range_low_cents: 150000, range_high_cents: 300000, comparable_count: 6, ran_at: '2026-11-05T10:00:00Z' } },
];
const PROPOSALS = { analysis_id: 'an-7734', project_id: null, saved: false, proposals: [{ candidate_id: 'c1', competitor_name: 'Sample Rival', competitor_domain: 'rival.example',
  hints: [{ hint_text: 'Starter from €49/mo per practice, Practice €89; free tier for one dentist' }],
  pages: [{ url: 'https://rival.example/pricing', kind: 'pricing', title: 'pricing page', fetched_at: '2026-11-03T10:00:00Z' }] }] };

async function open(page, request, width, theme) {
  const m = await prepare(page, request);
  const made = await request.post('/api/research/projects/with-study', { headers: { Authorization: `Bearer ${m.token}` },
    data: { project: { question: 'Which scheduling tools do sample practices use instead?' }, study: { product: 'Sample scheduling software' }, request_id: `visual-7734-${width}-${theme}` } });
  expect(made.ok(), await made.text()).toBe(true);
  const uid = (await made.json()).project.uid;
  await page.setViewportSize({ width, height: 900 });
  if (theme === 'dark') await page.route('**/api/settings/appearance', (route) => (route.request().method() === 'GET' ? route.fulfill({ json: { theme: 'dark' } }) : route.continue()));
  await page.route(`**/api/research/projects/${uid}/study/alternatives`, (route) => route.fulfill({ json: COMPARISON }));
  await page.route(`**/api/research/projects/${uid}/study/refs*`, (route) => route.fulfill({ json: { refs: REFS, total: REFS.length, limit: 100, offset: 0 } }));
  await page.route('**/api/competitor-prices/proposals*', (route) => route.fulfill({ json: PROPOSALS }));
  await page.route('**/api/competitor-prices/series*', (route) => route.fulfill({ json: { project_id: null, series: [] } }));
  await page.goto(`/research/projects/${uid}/study/competition`);
  await expect(page.getByTestId('study-competition')).toBeVisible();
  await expect(page.getByTestId('alternatives')).toContainText('Sample Rival');
  await expect(page.getByTestId('proposals')).toContainText('Starter from €49/mo');
  if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/);
}

const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

for (const width of [1440, 390]) {
  for (const theme of ['light', 'dark']) {
    test(`competition and pricing at ${width}px in ${theme}`, async ({ page, request }, testInfo) => {
      await open(page, request, width, theme);
      await expect(page.getByTestId('price-line')).toContainText('3 prices');
      await expect(page.getByTestId('price-not-comparable')).toContainText('The source did not state its billing period and contract term');
      await expect(page.getByTestId('withheld')).toContainText('2 prices withheld');
      await expect(page.getByTestId('readings-block')).toContainText('USD 1,500');
      expect(await noSideScroll(page)).toBe(true);
      // The study scrolls inside the workspace: a tall window draws the whole section for the picture, then the real height returns.
      await page.setViewportSize({ width, height: 5200 });
      await page.getByTestId('study-competition').screenshot({ path: testInfo.outputPath(`competition-${width}-${theme}.png`) });
      await page.setViewportSize({ width, height: 900 });
      await page.getByRole('button', { name: 'Add a price from this hint…' }).click();
      await expect(page.getByRole('button', { name: 'Save price' })).toBeDisabled();
      expect(await noSideScroll(page)).toBe(true);
      await page.setViewportSize({ width, height: 5200 });
      await page.getByTestId('proposals').screenshot({ path: testInfo.outputPath(`add-price-${width}-${theme}.png`) });
      await page.setViewportSize({ width, height: 900 });
    });
  }
}
