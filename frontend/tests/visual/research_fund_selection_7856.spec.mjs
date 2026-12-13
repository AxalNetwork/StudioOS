/**
 * D7856 (#7856, canvas D7809-p4 boards RCF05, RCF05B, RCF05C, RCF06B, RCF07D, RCF08B): the fund directory's
 * selection at a desk and a phone, light and dark. Ticks on two pages are kept, the bar counts them, Review lists
 * them, and one bulk save sends both with one request id: first a withdrawn record (nothing saved, Remove it and save
 * again), then a save. The directory and the shortlist save are answered here; every name is made up.
 *
 *   npm run build   (repo root)
 *   cd frontend && npx --no-install playwright test -c tests/visual/playwright.config.mjs research_fund_selection_7856.spec.mjs
 */
import { test, expect } from '@playwright/test';
import { prepare } from './_editor.mjs';
test.setTimeout(120_000);

const SRC = '[Sample list]';
const row = (n) => ({
  uid: `sample-fund-${n}`, name: `[Sample Fund ${n}]`, fund_number: null, fund_size_cents: null, size_currency: null, size_reason: 'Not recorded',
  fund_year: null, hq: null, sector_focus: null, notable_lps: null, eif: null, eifo: null, kind: 'vehicle',
  source_name: SRC, source_url: 'https://list.example/', as_of: '2026-12-01', website: null, linkedin: null,
});
const ALL = Array.from({ length: 30 }, (_, i) => row(i + 1));
const answer = (url) => {
  const limit = Number(url.searchParams.get('limit') || 25);
  const offset = Number(url.searchParams.get('offset') || 0);
  return {
    items: ALL.slice(offset, offset + limit), total: ALL.length, limit, offset, sort: 'name', size_currency: 'EUR',
    coverage: { total: ALL.length, as_of: '2026-12-01', fields: {} },
    sources: [{ name: SRC, title: SRC, rows: ALL.length, size_currency: 'EUR', as_of: '2026-12-01' }],
    facets: { hq_country: [], focus: [], vintage: [], size_band: [], size_not_comparable: 0, eif: { backed: 0, not_backed: 0, unknown: 30 }, eifo: { backed: 0, not_backed: 0, unknown: 30 } },
  };
};

for (const width of [1440, 390]) {
  for (const theme of ['light', 'dark']) {
    test(`fund selection at ${width}px in ${theme}: kept across pages, reviewed, refused, then saved once`, async ({ page, request }, testInfo) => {
      await prepare(page, request);
      await page.setViewportSize({ width, height: 900 });
      if (theme === 'dark') await page.route('**/api/settings/appearance', (r) => (r.request().method() === 'GET' ? r.fulfill({ json: { theme: 'dark' } }) : r.continue()));
      await page.route(/\/api\/research\/fund-directory(\?|$)/, (r) => r.fulfill({ json: answer(new URL(r.request().url())) }));
      const posts = [];
      await page.route('**/api/research/fund-shortlist', (r) => {
        const body = JSON.parse(r.request().postData());
        posts.push(body);
        if (posts.length === 1) {
          return r.fulfill({ status: 410, json: { error: 'source_withdrawn', code: 'source_withdrawn', message: 'Withdrawn.',
            withdrawals: [{ ids: ['sample-fund-27'], removed: { title: '[Withdrawn list]' } }] } });
        }
        return r.fulfill({ status: 201, json: { state: 'saved', request_id: body.request_id, repeat: false,
          saved: [{ id: 1, uid: 'fund-own-1', name: '[Sample Fund 2]', state: 'saved' }], already_saved: [] } });
      });
      await page.goto('/research/funds?view=directory');
      await expect(page.locator('#fd-results')).toBeVisible({ timeout: 60_000 });
      if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/);
      await expect(page.getByTestId('fund-selection-hint')).toContainText('Save to shortlist takes up to 50 at a time');

      const box = (n) => page.locator(`[data-testid="fund-select-sample-fund-${n}"]:visible`);
      await box(2).check();
      await page.getByRole('button', { name: '2', exact: true }).click();
      await expect(box(27)).toBeVisible();
      await box(27).check();
      const bar = page.getByTestId('fund-selection');
      await expect(bar).toContainText('2 selected · 1 on this page, 1 on other pages');
      await expect(bar).toContainText('Kept across pages and filters · up to 50');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      for (const b of await bar.getByRole('button').all()) expect((await b.boundingBox()).height).toBeGreaterThanOrEqual(width < 640 ? 44 : 32);
      await page.screenshot({ path: testInfo.outputPath(`selection-${width}-${theme}.png`), fullPage: false });

      await page.getByTestId('button-fund-selection-review').click();
      const sheet = page.getByRole('dialog', { name: 'Your selection · 2' });
      await expect(sheet).toContainText('[Sample Fund 2]');
      await expect(sheet).toContainText('page 2');
      await page.screenshot({ path: testInfo.outputPath(`review-${width}-${theme}.png`) });
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('button-fund-selection-review')).toBeFocused();

      await page.getByTestId('button-fund-selection-save').click();
      const outcome = page.getByTestId('fund-selection-outcome');
      await expect(outcome).toContainText('Nothing was saved. [Sample Fund 27] was withdrawn from the list “[Withdrawn list]”.');
      await expect(outcome).toContainText('Your selection of 2 is kept.');
      expect(posts[0].catalogue_ids.sort()).toEqual(['sample-fund-2', 'sample-fund-27']);
      await page.screenshot({ path: testInfo.outputPath(`withdrawn-${width}-${theme}.png`) });

      await page.getByTestId('button-fund-selection-remove-save').click();
      await expect(outcome).toContainText('Saved 1 to your shortlist.');
      await expect(outcome).toContainText('Open My funds →');
      expect(posts[1].catalogue_ids).toEqual(['sample-fund-2']);
      expect(posts[1].request_id).not.toBe(posts[0].request_id);
      await expect(bar).toHaveCount(0);
      await page.screenshot({ path: testInfo.outputPath(`saved-${width}-${theme}.png`) });
    });
  }
}
