/**
 * D7757 (#7757, FND-P12 to FND-P17, FND-P20 to FND-P22): the fund profile with
 * statements, in the real SPA at 1440 and 390, light and dark. The fund read
 * is answered with an invented fund (no fund, source, wording or amount here
 * comes from a list the platform holds); the shortlist read answers empty.
 * Checks the record kind, two disagreeing sources, the "N sources" button
 * (named, 44px on a phone), the statements Sheet with Escape and focus
 * return, no page-wide horizontal scroll, and that no contact value is drawn.
 * Screenshots go to the test's output folder only; no baseline is committed.
 */
import { test, expect } from '@playwright/test';
import { prepare } from './_editor.mjs';
test.setTimeout(90_000);

const prov = (publisher, reported_on) => ({
  list_name: `${publisher} list`, list_title: `${publisher} · invented list`, publisher, published_url: 'https://list.example/invented',
  reported_on, imported_on: '2026-10-02', reviewed_on: '2026-10-05', verdict: 'cite only',
});
const st = (wording, p, o = {}) => ({ wording, terms: [], old: false, provenance: p, contact_email: 'pat@person.example', ...o });
const money = (wording, p, o = {}) => st(wording, p, { qualifier: 'as_stated', currency: null, currency_basis: 'not_stated', currency_verified: false, review_flags: null, ...o });
const rec = (statements, o = {}) => ({ status: 'recorded', statements, past_statements: [], tied: false, old: false, ...o });
const A = prov('Sample Source A', '2025-07-09');
const B = prov('Sample Source B', '2026-03-02');
const FUND = {
  item: {
    uid: 'invented-fund-ii', name: 'Invented Fund II', record_kind: 'vehicle', website: 'https://invented.example', linkedin: null,
    hq: 'Nowhere City', fund_number: 'II', fund_size_cents: 9_000_000_000, size_currency: 'USD', fund_date: '2025-10-20', fund_year: 2025,
    sector_focus: 'Invented software', notable_lps: null, eif: null, eifo: null, source_name: 'Sample Source A list', as_of: '2026-10-02',
    provenance: prov('Sample Source A', '2025-10-20'), contact_name: 'Pat Invented', phone: '+00 0000 000000',
    proposed: {
      manager_name: { status: 'recorded', value: 'Invented Partners', provenance: A, statements: [st('Invented Partners', A)], past_statements: [], tied: false, old: false },
      investment_stage: rec([st('Seed only', B), st('Seed and Series A', A)], { value: 'Seed only', provenance: B }),
      investment_geography: rec([st('Nordics', A), st('Nordics', B)]),
      initial_cheque: rec([money('average first cheque €2.2m', B, { qualifier: 'average_first', point_cents: 220_000_000, currency: 'EUR', currency_basis: 'stated', currency_verified: true })], {
        value: null, provenance: null,
        past_statements: [money('€2m to €6m', prov('Sample Source A', '2021-01-11'), { qualifier: 'range', min_cents: 200_000_000, max_cents: 600_000_000, currency: 'EUR', currency_basis: 'stated', currency_verified: true, period_start: '2019-01-01', period_end: '2021-12-31', old: true })],
      }),
      stated_fund_capital: rec([money('€150m target, first close at €140m', B)]),
      manager_aum: rec([money('$610m across four funds', B, { currency_basis: 'symbol_only' })]),
      revenue_threshold: rec([money('ARR above $500k', B, { qualifier: 'lower_bound', min_cents: 50_000_000, currency_basis: 'symbol_only' })]),
      traction_requirement: { status: 'not_recorded', reason: 'No source states a traction requirement for this vehicle.', statements: [], past_statements: [], tied: false, old: null },
      lead_preference: rec([st('Leads or co-leads the round', B)]),
      interests: { status: 'unavailable', reason: 'Unavailable' },
      description: rec([st('A second invented fund. Write to partners@invented.example for more.', B)]),
      date_last_raised: rec([st('September 2025', B)]),
    },
  },
  history: { manager: 'Invented Partners', vehicles_status: 'ok', observations_status: 'ok', unlabelled_reports: 0,
    vehicles: [{ uid: 'invented-fund-ii', label: 'II', fund_size_cents: 9_000_000_000, size_currency: 'USD', current: true, provenance: prov('Sample Source A', '2025-10-20') }], observations: [] },
  reports: [], reports_status: 'ok', source_boundary: 'Reported snapshots only.',
};

for (const width of [1440, 390]) {
  for (const theme of ['light', 'dark']) {
    test(`fund profile statements at ${width}px, ${theme}`, async ({ page, request }, testInfo) => {
      await prepare(page, request);
      await page.setViewportSize({ width, height: 900 });
      if (theme === 'dark') await page.route('**/api/settings/appearance', (route) => (route.request().method() === 'GET' ? route.fulfill({ json: { theme } }) : route.continue()));
      await page.route('**/api/research/fund-directory/invented-fund-ii', (route) => route.fulfill({ json: FUND }));
      await page.route('**/api/research/funds?*', (route) => route.fulfill({ json: { items: [], total: 0, limit: 1, offset: 0 } }));
      await page.goto('/research/funds/catalog/invented-fund-ii');
      const profile = page.getByTestId('fund-catalog-profile');
      await expect(profile).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId('fund-record-kind')).toHaveText('Fund vehicle · public directory');
      await expect(profile).toContainText('Sources disagree · the latest reported leads');
      await expect(profile).toContainText('Average first cheque');
      const button = page.getByRole('button', { name: '2 sources state the investment stage. Open the statements' });
      await expect(button).toBeVisible();
      if (width === 390) expect((await button.boundingBox()).height).toBeGreaterThanOrEqual(44);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`fund-profile-${width}-${theme}.png`), fullPage: true });
      // The page body scrolls inside the shell, so the lower cards are drawn one view at a time.
      for (const id of ['fund-other-statements', 'fund-money', 'fund-past-statements']) {
        await page.getByTestId(id).scrollIntoViewIfNeeded();
        await page.screenshot({ path: testInfo.outputPath(`${id}-${width}-${theme}.png`) });
      }
      await button.scrollIntoViewIfNeeded();
      await button.click();
      const sheet = page.getByTestId('fund-statements-sheet');
      await expect(sheet).toBeVisible();
      await expect(sheet).toContainText('Investment stage · 2 sources');
      await expect(sheet).toContainText('Latest · leads');
      await page.screenshot({ path: testInfo.outputPath(`fund-statements-${width}-${theme}.png`) });
      await page.keyboard.press('Escape');
      await expect(sheet).toHaveCount(0);
      await expect(button).toBeFocused();
      const html = await page.content();
      for (const v of ['pat@person.example', 'Pat Invented', '+00 0000 000000']) expect(html.includes(v)).toBe(false);
      if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/);
    });
  }
}
