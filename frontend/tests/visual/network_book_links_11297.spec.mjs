/**
 * #11297 (D11297): My relationships and the Person Sheet's "In your book" area at 1440 and 390, light and dark,
 * over the built app with the directory reads answered from fixtures. Each run checks the page never scrolls
 * sideways, passes axe on the new parts, and writes one screenshot per case (no baseline: evidence only).
 *
 *   cd frontend && npx playwright test -c tests/visual/playwright.config.mjs network_book_links_11297
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';
test.setTimeout(60_000);
test.use({ deviceScaleFactor: 2 });

const P = (uid, name) => ({ uid, kind: 'person', name, website: null, geography: 'Example City', sectors: ['Climate'], stages: ['Seed'], verification: 'unverified_source_claim', source: { name: 'Synthetic list', observed_at: '2026-10-12T12:00:00Z' } });
const C = (id, name, organization, extra = {}) => ({ book_kind: 'network_connections', book_record_id: id, name, organization, linked_at: '2026-12-26T10:00:00Z', open_follow_ups: 0, next_due_on: null, last_activity_at: null, ...extra });
const ADA = [C('1', 'Ada E.', 'Alpha Example Ventures', { open_follow_ups: 2, next_due_on: '2026-12-02', last_activity_at: '2026-10-28 09:00:00' }), C('2', 'Ada (old card)', null)];
const MINE = { entries: [{ ...P('p-1', 'Ada Example'), contacts: ADA }, { ...P('p-2', 'Bo Example'), contacts: [C('3', 'Bo', 'Beta Example Capital')] }], total: 2, next_cursor: null, unavailable: { total: 1, contacts: [C('4', 'Cy E.', null)] } };
const PICK = { contacts: [{ ...C('5', 'Ada at the summit', 'Gamma Example'), linked: null }, { ...C('3', 'Bo', 'Beta Example Capital'), linked: { available: true, uid: 'p-2', name: 'Bo Example' } }], total: 2 };

async function open(page, request, { width, dark }) {
  await prepare(page, request);
  await page.setViewportSize({ width, height: 900 });
  if (dark) await page.route(/\/api\/settings\/appearance/, (r) => r.fulfill({ status: 200, json: { theme: 'dark' } }));
  await page.route(/\/api\/network\/directory\/entries(\?|$)/, (r) => r.fulfill({ status: 200, json: { entries: [P('p-1', 'Ada Example')], total: 1284, next_cursor: null } }));
  await page.route(/\/api\/network\/directory\/entries\/p-1(\?|$)/, (r) => r.fulfill({ status: 200, json: { entry: P('p-1', 'Ada Example'), affiliations: [] } }));
  await page.route(/\/api\/network\/directory\/entries\/p-1\/overlay/, (r) => r.fulfill({ status: 200, json: { overlay: null } }));
  await page.route(/\/api\/network\/directory\/book-links(\?|$)/, (r) => r.fulfill({ status: 200, json: MINE }));
  await page.route(/\/api\/network\/directory\/book-links\/contacts/, (r) => r.fulfill({ status: 200, json: PICK }));
  await page.route(/\/api\/network\/directory\/book-links\/people\/p-1/, (r) => r.fulfill({ status: 200, json: { person_uid: 'p-1', contacts: ADA } }));
}
const fits = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const axe = async (page, selector) => (await new AxeBuilder({ page }).include(selector).analyze()).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(', ')}`);

for (const width of [1440, 390]) {
  for (const dark of [false, true]) {
    const tag = `${width}${dark ? '-dark' : ''}`;
    test(`My relationships at ${width}px${dark ? ', dark' : ''}`, async ({ page, request }, testInfo) => {
      await open(page, request, { width, dark });
      await page.goto('/network/people?scope=mine');
      await expect(page.getByText(/2 people you linked/)).toBeVisible();
      if (dark) await expect(page.locator('html')).toHaveClass(/dark/);
      await expect(page.getByRole('button', { name: /Discoverable people 1,284/ })).toBeVisible();
      await expect(page.locator('[data-unavailable-links="1"]')).toBeVisible();
      expect(await fits(page)).toBe(true);
      expect(await axe(page, '[data-network-people]')).toEqual([]);
      await page.screenshot({ path: testInfo.outputPath(`my-relationships-${tag}.png`), fullPage: true });
    });
    test(`linking a contact in the sheet at ${width}px${dark ? ', dark' : ''}`, async ({ page, request }, testInfo) => {
      await open(page, request, { width, dark });
      await page.goto('/network/people/p-1');
      const area = page.locator('[data-person-links]');
      await area.getByRole('button', { name: 'Link a contact' }).click();
      await expect(area.getByText('2 of 2 contacts')).toBeVisible();
      await area.screenshot({ path: testInfo.outputPath(`pick-contact-${tag}.png`) });
      await area.getByRole('button', { name: 'Choose Ada at the summit' }).click();
      await expect(area.getByRole('button', { name: 'Yes, link them' })).toBeVisible();
      expect(await fits(page)).toBe(true);
      expect(await axe(page, '[data-person-links]')).toEqual([]);
      await page.screenshot({ path: testInfo.outputPath(`confirm-link-${tag}.png`) });
    });
  }
}
