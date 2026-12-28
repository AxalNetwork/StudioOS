/**
 * D7855 (#7855, RCF-01, RCF-03, RCF-07 to RCF-09): the organization page in
 * the real SPA at 1440, 768 and 390, light and dark, reached from a vehicle's
 * "Managed by" link. Every read is answered with an invented organization.
 * Checks the link, Back, the vehicle menu by keyboard, the statements Sheet
 * with Escape and focus return, 44px targets on a phone, no page-wide
 * horizontal scroll, one h1, and a failed record beside the ones that read.
 * Screenshots go to the test's output folder only; no baseline is committed.
 */
import { test, expect } from '@playwright/test';
import { prepare } from './_editor.mjs';
test.setTimeout(90_000);

const prov = (publisher, reported_on) => ({ list_name: `${publisher} list`, list_title: `${publisher} · invented list`, publisher, published_url: 'https://list.example/invented', reported_on, imported_on: '2026-10-02', reviewed_on: '2026-10-05', verdict: 'cite only' });
const A = prov('Sample Source A', '2025-07-09');
const B = prov('Sample Source B', '2026-03-02');
const st = (wording, provenance, o = {}) => ({ wording, terms: [], old: false, provenance, ...o });
const rec = (...statements) => ({ status: 'recorded', statements, past_statements: [], tied: false, old: false });
const NR = (reason) => ({ status: 'not_recorded', reason, statements: [], past_statements: [], tied: false, old: null });
const fund = (uid, name, record_kind, proposed, o = {}) => ({
  item: { uid, name, record_kind, hq: 'Nowhere City', fund_year: record_kind === 'vehicle' ? 2023 : null, fund_size_cents: record_kind === 'vehicle' ? 9_000_000_000 : null, size_currency: 'EUR', sector_focus: null, provenance: A,
    proposed: { manager_name: NR('No source names a manager.'), investment_stage: NR('No source states a stage for this record.'), investment_geography: NR('No source states a geography for this record.'), initial_cheque: NR('No source states a cheque.'), lead_preference: NR('No source states a lead preference.'), traction_requirement: NR('No source states a traction requirement.'), interests: NR('No source states interests.'), manager_aum: NR('No source states AUM.'), ...proposed }, ...o },
  history: { manager: null, vehicles_status: 'not_recorded', vehicles_reason: 'None', vehicles: [], observations: [], observations_status: 'ok', unlabelled_reports: 0 }, reports: [], reports_status: 'ok', source_boundary: 'Reported snapshots only.',
});
const FUNDS = {
  'inv-v1': fund('inv-v1', 'Invented Fund II', 'vehicle', {
    manager_name: { status: 'recorded', value: 'Invented Partners', provenance: A, statements: [st('Invented Partners', A)], past_statements: [] },
    investment_stage: rec(st('Seed only', B), st('Seed and Series A', A)), lead_preference: rec(st('Leads or co-leads the round', B)) }),
  'inv-m': fund('inv-m', 'Invented Partners', 'manager', { manager_aum: rec(st('$610m across four funds', B, { qualifier: 'as_stated', currency: null, currency_basis: 'symbol_only', currency_verified: false })) }),
};
const rel = (relation, direction, uid, name, records = []) => ({ relation, direction, organization: { uid, name, records }, source_url: 'https://list.example/x', source_locator: 'row 214 of the 2025 list', stated_on: '2025-10-20' });
const V = (uid, name) => [{ type: 'fund', uid, name, record_kind: 'vehicle' }];
const ORG = {
  uid: 'inv-org', name: 'Invented Partners',
  roles: [{ role: 'fund_manager', source_name: 'Sample Source B', source_url: 'https://list.example/b', stated_on: '2025-10-20' }, { role: 'registered_investment_adviser', source_name: 'Sample Register', source_url: 'https://register.example/8', stated_on: '2026-11-03', note: 'Registration is not evidence of a venture mandate.' }],
  records: [{ type: 'company', uid: 'inv-co', name: 'Invented Partners LLP' }, { type: 'fund', uid: 'inv-m', name: 'Invented Partners', record_kind: 'manager' }],
  relationships: [rel('manages', 'outgoing', 'org-v1', 'Invented Fund II', V('inv-v1', 'Invented Fund II')), rel('manages', 'outgoing', 'org-v2', 'Invented Fund III', V('inv-v2', 'Invented Fund III')), rel('advises', 'incoming', 'org-k', 'Invented Advisory')],
};

for (const width of [1440, 768, 390]) {
  for (const theme of ['light', 'dark']) {
    test(`organization page at ${width}px, ${theme}`, async ({ page, request }, testInfo) => {
      await prepare(page, request);
      await page.setViewportSize({ width, height: 900 });
      if (theme === 'dark') await page.route('**/api/settings/appearance', (route) => (route.request().method() === 'GET' ? route.fulfill({ json: { theme } }) : route.continue()));
      await page.route('**/api/research/fund-directory/*', (route) => {
        const uid = new URL(route.request().url()).pathname.split('/').pop();
        return FUNDS[uid] ? route.fulfill({ json: FUNDS[uid] }) : route.fulfill({ status: 503, json: { detail: 'Unreadable' } });
      });
      await page.route('**/api/research/funds?*', (route) => route.fulfill({ json: { items: [], total: 0, limit: 1, offset: 0 } }));
      await page.route('**/api/research/organizations/inv-org', (route) => route.fulfill({ json: ORG }));
      await page.route('**/api/research/organizations/record/fund/inv-v1', (route) => route.fulfill({ json: { organization: { uid: 'org-v1', name: 'Invented Fund II', roles: [], records: [], relationships: [rel('manages', 'incoming', 'inv-org', 'Invented Partners')] } } }));

      await page.goto('/research/funds/catalog/inv-v1');
      const link = page.getByTestId('fund-manager-link');
      await expect(link).toBeVisible({ timeout: 60_000 });
      if (width === 390) expect((await link.boundingBox()).height).toBeGreaterThanOrEqual(44);
      await page.screenshot({ path: testInfo.outputPath(`fund-manager-link-${width}-${theme}.png`) });
      await link.focus();
      await page.keyboard.press('Enter');

      const profile = page.getByTestId('organization-profile');
      await expect(profile).toBeVisible();
      await expect(page).toHaveURL(/\/research\/funds\/organizations\/inv-org$/);
      await expect(page.getByTestId('organization-back')).toHaveText('Back to Invented Fund II');
      await expect(page.locator('h1')).toHaveCount(1);
      await expect(page.getByTestId('organization-mandate-inv-v1')).toContainText('Seed only');
      await expect(page.getByTestId('organization-mandate-inv-v2')).toContainText('could not be read');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const sideways = await profile.evaluate((el) => [...el.querySelectorAll('*')].filter((n) => !n.closest('.sr-only') && n.getBoundingClientRect().right > innerWidth + 1).map((n) => n.textContent.slice(0, 60)));
      expect(sideways).toEqual([]);
      if (width < 1024) {
        const small = await profile.evaluate((el) => [...el.querySelectorAll('a, button')].filter((n) => !n.closest('dl') && n.getBoundingClientRect().height < 43.5).map((n) => `${n.textContent} ${n.getBoundingClientRect().height}`));
        expect(small).toEqual([]);
      }
      // The page scrolls inside the shell, so a tall window shows all of it at once.
      await page.setViewportSize({ width, height: 3200 });
      await page.screenshot({ path: testInfo.outputPath(`organization-${width}-${theme}.png`) });
      await page.setViewportSize({ width, height: 900 });

      const menuButton = page.getByRole('button', { name: 'Open a vehicle' });
      await menuButton.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('menuitem', { name: 'Invented Fund II', exact: true })).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(page.getByRole('menuitem', { name: 'Invented Fund III' })).toBeFocused();
      await page.screenshot({ path: testInfo.outputPath(`organization-menu-${width}-${theme}.png`) });
      await page.keyboard.press('Escape');
      await expect(page.getByRole('menu')).toHaveCount(0);
      await expect(menuButton).toBeFocused();

      const sources = page.getByRole('button', { name: '2 sources state the investment stage. Open the statements' });
      await sources.focus();
      await page.keyboard.press('Enter');
      const sheet = page.getByTestId('fund-statements-sheet');
      await expect(sheet).toContainText('Latest · leads');
      await page.keyboard.press('Escape');
      await expect(sheet).toHaveCount(0);
      await expect(sources).toBeFocused();
      const more = page.getByTestId('organization-mandate-inv-v1').getByRole('button', { name: /more read Not recorded/ });
      await expect(more).toHaveAttribute('aria-expanded', 'false');
      await more.click();
      await expect(page.getByTestId('organization-mandate-inv-v1')).toContainText('No source states interests.');

      if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/);
      await page.getByTestId('organization-back').click();
      await expect(page.getByTestId('fund-catalog-profile')).toBeVisible();
    });
  }
}
