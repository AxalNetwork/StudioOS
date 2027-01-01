/**
 * #11295 (D11295): Request introduction in the Person Sheet at 1440 and 390, light and dark, over the built app
 * with the reads answered from fixtures. The link opens the request page with the same person chosen, nothing is
 * written on the way, the page never scrolls sideways and the sheet's footer passes axe. One screenshot per case
 * (no baseline: evidence only).
 *
 *   cd frontend && npx playwright test -c tests/visual/playwright.config.mjs network_person_request_11295
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';
test.setTimeout(60_000);
test.use({ deviceScaleFactor: 2 });

const ADA = { uid: 'p-1', kind: 'person', name: 'Ada Example', website: null, geography: 'Example City', sectors: ['Climate'], stages: [], verification: 'unverified_source_claim', source: { name: 'Synthetic list', observed_at: '2026-10-12T12:00:00Z' } };
const fits = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

for (const width of [1440, 390]) {
  for (const dark of [false, true]) {
    const tag = `${width}${dark ? '-dark' : ''}`;
    test(`Request introduction from the Person Sheet at ${width}px${dark ? ', dark' : ''}`, async ({ page, request }, testInfo) => {
      await prepare(page, request);
      await page.setViewportSize({ width, height: 900 });
      if (dark) await page.route(/\/api\/settings\/appearance/, (r) => r.fulfill({ status: 200, json: { theme: 'dark' } }));
      await page.route(/\/api\/network\/directory\/entries(\?|$)/, (r) => r.fulfill({ status: 200, json: { entries: [ADA], total: 1, next_cursor: null } }));
      await page.route(/\/api\/network\/directory\/entries\/p-1(\?|$)/, (r) => r.fulfill({ status: 200, json: { entry: ADA, affiliations: [] } }));
      await page.route(/\/api\/network\/directory\/entries\/p-1\/overlay/, (r) => r.fulfill({ status: 200, json: { overlay: null } }));
      await page.route(/\/api\/network\/directory\/book-links\/people\/p-1/, (r) => r.fulfill({ status: 200, json: { person_uid: 'p-1', contacts: [] } }));
      const writes = [];
      page.on('request', (r) => { if (r.method() !== 'GET' && /\/api\/(network|intro-requests)/.test(r.url())) writes.push(`${r.method()} ${r.url()}`); });
      await page.goto('/network/people/p-1');
      const ask = page.getByRole('link', { name: 'Request introduction' });
      await expect(ask).toBeVisible();
      if (dark) await expect(page.locator('html')).toHaveClass(/dark/);
      expect(await fits(page)).toBe(true);
      const axe = await new AxeBuilder({ page }).include('[data-testid="person-sheet-footer"]').analyze();
      expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(', ')}`)).toEqual([]);
      await page.screenshot({ path: testInfo.outputPath(`person-request-${tag}.png`) });
      await ask.click();
      await expect(page).toHaveURL(/\/network\/introductions\/requests\/new\?person=p-1$/);
      await expect(page.getByRole('list', { name: 'Chosen' }).getByRole('button', { name: /Ada Example/ })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Continue' })).toBeEnabled();
      expect(await fits(page)).toBe(true);
      expect(writes).toEqual([]);
      await page.screenshot({ path: testInfo.outputPath(`request-opened-${tag}.png`) });
    });
  }
}
