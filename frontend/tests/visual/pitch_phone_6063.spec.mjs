/**
 * D6063 (#6063, canvas D4839 PS-09 and PS-10): the Pitch pages and the sheets they open at 390, light and dark, on the
 * real Worker with the visual seed's deck. Nothing scrolls sideways, every control is at least 44px, the open tab is in
 * view, and axe finds no serious problem (contrast included). The editor is held here to size and width only; its
 * recovery and conflict states are in `pitch_editor_phone_6063.spec.mjs`.
 *
 *   npm run build   (repo root)
 *   cd frontend && npx --no-install playwright test -c tests/visual/playwright.config.mjs pitch_phone_6063.spec.mjs
 */
import { test, expect } from '@playwright/test';
import { prepare } from './_editor.mjs';
import { fits } from './_phone.mjs';

test.afterEach(async ({ page }) => { if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' }); });

const PAGES = [
  ['', 'pitch-overview', 'overview'], ['/decks', 'pitch-studio-home', 'decks'], ['/script', 'pitch-studio-script', 'script'],
  ['/review', 'pitch-review-figures', 'review'], ['/share', 'pitch-studio-links', 'analytics'], ['/notes', 'pitch-studio-notes', 'notes'],
  ['/new', 'pitch-new', null], ['/templates', 'pitch-templates', null], ['/edit', 'pitch-editor-phone', null],
];

for (const theme of ['light', 'dark']) {
  test.describe(`Pitch at 390 in ${theme}`, () => {
    let m;
    test.beforeEach(async ({ page, request }) => {
      m = await prepare(page, request);
      if (theme === 'dark') await page.route('**/api/settings/appearance', (r) => (r.request().method() === 'GET' ? r.fulfill({ json: { theme: 'dark' } }) : r.continue()));
      await page.setViewportSize({ width: 390, height: 844 });
    });
    const go = async (page, path, ready, project) => {
      await page.goto(`/raise/pitch${path}?project_id=${project}`);
      await expect(page.getByTestId(ready)).toBeVisible();
      await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /^(?!.*\bdark\b)/);
      await page.waitForLoadState('networkidle');
    };

    for (const [path, ready, tab] of PAGES) {
      test(`the ${path || '/'} page fits`, async ({ page }) => {
        await go(page, path, ready, m.oneClick.projectId);
        if (tab) {
          const box = await page.getByTestId(`pitch-studio-tab-${tab}`).boundingBox();
          expect(box.x, 'the open tab is in view').toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(390);
          expect(await page.evaluate(() => window.scrollY), 'the page did not move').toBe(0);
        }
        await fits(page, '.pitch-page-frame', { axe: path !== '/edit' });
        if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${theme}${path.replace('/', '-') || '-overview'}.png`, fullPage: true });
      });
    }

    test('one investor link: its row, the Share sheet and that investor’s visits fit', async ({ page, request }) => {
      const { projectId, deckId } = m.matrix[1];
      const made = await request.post(`/api/decks/${deckId}/investor-links`, { headers: { Authorization: `Bearer ${m.token}` }, data: { expires_days: 14, investor_label: `Synthetic reader ${theme}` } });
      expect(made.ok(), await made.text()).toBe(true);
      await go(page, '/share', 'pitch-studio-links', projectId);
      const row = page.getByTestId(/^pitch-studio-link-\d+$/).first();
      await expect(row).toBeVisible();
      await expect(page.getByRole('table').first()).toBeVisible();
      await fits(page, '.pitch-page-frame');
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${theme}-link.png`, fullPage: true });
      await page.getByTestId('pitch-studio-new-link').click();
      const sheet = page.getByRole('dialog');
      await expect(sheet).toBeVisible();
      await page.waitForLoadState('networkidle');
      await fits(page, '[role="dialog"]');
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${theme}-sharesheet.png` });
      await sheet.getByRole('button', { name: /^Investor links/ }).click();
      await expect(sheet.getByRole('table')).toBeVisible();
      await fits(page, '[role="dialog"]');
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${theme}-sharelinks.png` });
      const visits = sheet.getByTestId(/^investor-link-analytics-/).first();
      await visits.scrollIntoViewIfNeeded();
      await visits.click();
      await expect(page.getByRole('dialog')).toHaveCount(2);
      await page.waitForLoadState('networkidle');
      await fits(page, '[role="dialog"]:last-of-type');
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${theme}-visits.png` });
    });
  });
}
