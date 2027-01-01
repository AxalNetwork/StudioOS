/**
 * #9071 (D9071): the Network organization directory and one organization's people, at 1440 and 390, light and
 * dark, over the built app with the directory reads answered from fixtures. Each run checks the page never
 * scrolls sideways, the directory shows the Worker's total and its distinct-person counts (an organization the
 * counts leave out is never 0), and an organization opens on its people with Request introduction as a link
 * naming it. It writes one screenshot per case to the test's output folder (no baseline: evidence, not a pixel
 * comparison). Part 6 adds an old link to a merged-away organization, with its name and without one.
 *
 *   cd frontend && npx playwright test -c tests/visual/playwright.config.mjs network_organizations_9071
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';
test.setTimeout(60_000);
// Evidence for people to read, so drawn at device scale 2; no baseline is compared.
test.use({ deviceScaleFactor: 2 });

const O = (uid, name) => ({ uid, kind: 'organization', name, website: null, geography: 'Example City', sectors: ['Climate'], stages: ['Seed'], verification: 'unverified_source_claim', source: { name: 'Synthetic list', observed_at: '2026-10-12T12:00:00Z' } });
const ORGS = [O('org-1', 'Alpha Example Ventures'), O('org-2', 'Beta Example Capital')];
const COUNTS = { counts: { 'org-1': { people: 3, current: 1, former: 1, unknown: 1 } } };
const ENTRY = {
  entry: ORGS[0],
  affiliations: [
    { person: { uid: 'p-1', name: 'Ada Example' }, title: 'Partner', current: 'current', start_date: null, end_date: null, verification: 'unverified_source_claim', observed_at: '2026-10-12' },
    { person: { uid: 'p-2', name: 'Bo Example' }, title: 'Principal', current: 'former', start_date: '2019-01', end_date: '2024-06', verification: 'unverified_source_claim', observed_at: '2026-09-30' },
    { person: { uid: 'p-3', name: 'Cy Example' }, title: null, current: 'unknown', start_date: null, end_date: null, verification: 'unverified_source_claim', observed_at: '2026-09-30' },
  ],
};

async function open(page, request, { width, dark }) {
  await prepare(page, request);
  await page.setViewportSize({ width, height: 900 });
  if (dark) await page.route(/\/api\/settings\/appearance/, (route) => route.fulfill({ status: 200, json: { theme: 'dark' } }));
  await page.route(/\/api\/network\/directory\/organizations\/people-counts/, (route) => route.fulfill({ status: 200, json: COUNTS }));
  await page.route(/\/api\/network\/directory\/entries\/org-1\/overlay/, (route) => route.fulfill({ status: 200, json: { overlay: null } }));
  await page.route(/\/api\/network\/directory\/entries\/org-1(\?|$)/, (route) => route.fulfill({ status: 200, json: ENTRY }));
  await page.route(/\/api\/network\/directory\/entries(\?|$)/, (route) => route.fulfill({ status: 200, json: { entries: ORGS, total: 1284, next_cursor: null } }));
}

const fits = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

for (const width of [1440, 390]) {
  for (const dark of [false, true]) {
    const tag = `${width}${dark ? '-dark' : ''}`;
    test(`the organization directory at ${width}px${dark ? ', dark' : ''}`, async ({ page, request }, testInfo) => {
      await open(page, request, { width, dark });
      await page.goto('/network/organizations');
      await expect(page.getByText('Alpha Example Ventures').first()).toBeVisible();
      if (dark) await expect(page.locator('html')).toHaveClass(/dark/);
      await expect(page.getByText(/1,284 organizations in the shared directory/)).toBeVisible();
      await expect(page.getByText(/3 people · 1 current · 1 former/).first()).toBeVisible();
      await expect(page.locator('[data-people-count="unavailable"]')).toHaveCount(1);
      expect(await fits(page)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`org-directory-${tag}.png`), fullPage: true });
    });

    test(`one organization's people at ${width}px${dark ? ', dark' : ''}`, async ({ page, request }, testInfo) => {
      await open(page, request, { width, dark });
      await page.goto('/network/organizations/org-1');
      await expect(page.getByText('Ada Example').first()).toBeVisible();
      if (dark) await expect(page.locator('html')).toHaveClass(/dark/);
      await expect(page.getByText(/3 people · 1 current · 1 former · 1 status not recorded/).first()).toBeVisible();
      await expect(page.getByRole('link', { name: 'Request introduction' })).toHaveAttribute('href', '/network/introductions/requests/new?org=org-1');
      expect(await fits(page)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`org-detail-${tag}.png`), fullPage: true });
    });

    for (const [kind, merged, words] of [
      ['named', { uid: 'org-old', name: 'Old Example Partners', merged_on: '2026-11-15' }, 'Old Example Partners was merged into Alpha Example Ventures on 2026-11-15.'],
      ['unnamed', { uid: 'org-old', name: null, merged_on: '2026-11-15' }, 'An earlier record was merged into Alpha Example Ventures on 2026-11-15.'],
    ]) {
      test(`an old link to a merged organization, ${kind}, at ${width}px${dark ? ', dark' : ''}`, async ({ page, request }, testInfo) => {
        await open(page, request, { width, dark });
        await page.route(/\/api\/network\/directory\/entries\/org-old(\?|$)/, (route) => route.fulfill({ status: 200, json: { ...ENTRY, redirected_from: 'org-old', merged_from: merged } }));
        await page.goto('/network/organizations/org-old');
        await expect(page).toHaveURL(/\/network\/organizations\/org-1$/);
        const banner = page.locator('[data-org-merged-from="org-old"]');
        await expect(banner).toContainText(words);
        if (dark) await expect(page.locator('html')).toHaveClass(/dark/);
        const axe = await new AxeBuilder({ page }).include('[data-org-merged-from]').analyze();
        expect(axe.violations).toEqual([]);
        expect(await fits(page)).toBe(true);
        await page.screenshot({ path: testInfo.outputPath(`org-merged-${kind}-${tag}.png`), fullPage: true });
        // A direct visit in a new tab carries no history state, so it says nothing about a merge.
        const direct = await page.context().newPage();
        await open(direct, request, { width, dark });
        await direct.goto('/network/organizations/org-1');
        await expect(direct.getByText('Ada Example').first()).toBeVisible();
        await expect(direct.locator('[data-org-merged-from]')).toHaveCount(0);
      });
    }
  }
}
