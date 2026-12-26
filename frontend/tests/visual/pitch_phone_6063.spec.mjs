/**
 * D6063 (#6063, canvas D4839 PS-09 and PS-10): the Pitch pages and the sheets they open at 390, light and dark, on the
 * real Worker with the visual seed's deck. Nothing scrolls sideways, every control is at least 44px, the open tab is in
 * view, and axe finds no serious problem (contrast included). The editor's recovery, conflict and card editing are
 * #6058's and #6059's, so the editor is held here to size and width only.
 *
 *   npm run build   (repo root)
 *   cd frontend && npx --no-install playwright test -c tests/visual/playwright.config.mjs pitch_phone_6063.spec.mjs
 */
import AxeBuilder from '@axe-core/playwright';
import { test, expect } from '@playwright/test';
import { prepare } from './_editor.mjs';

test.afterEach(async ({ page }) => { if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' }); });

/** What a thumb meets inside `selector`: the page's own width, boxes that scroll sideways, and controls under 44px. */
const measure = (page, selector) => page.evaluate((sel) => {
  const root = document.querySelector(sel);
  const name = (e) => (e.getAttribute('data-testid') || e.getAttribute('aria-label') || e.textContent || e.tagName).trim().slice(0, 48);
  const seen = (e) => { const r = e.getBoundingClientRect(); return r.width > 1 && r.height > 1 && getComputedStyle(e).visibility !== 'hidden'; };
  // A link inside a sentence is text (WCAG 2.5.8's inline exception); a slide is a picture of the deck.
  const counted = (e) => seen(e) && !e.closest('[data-aspect]') && !(e.tagName === 'A' && getComputedStyle(e).display === 'inline');
  const box = (e) => (['checkbox', 'radio'].includes(e.type) && e.closest('label') ? e.closest('label') : e).getBoundingClientRect();
  return {
    width: document.documentElement.scrollWidth,
    // The tab strip and chip rows are meant to scroll; a table or a block of text is not.
    sideways: [...root.querySelectorAll('*')].filter((e) => seen(e) && e.tagName !== 'NAV' && /auto|scroll/.test(getComputedStyle(e).overflowX) && e.scrollWidth > e.clientWidth + 1 && !e.closest('[data-aspect]')).map(name),
    // A control whose words are wider than itself is squeezed, and overlaps the next one.
    squeezed: [...root.querySelectorAll('button, a[href]')].filter(counted).filter((e) => e.scrollWidth > e.clientWidth + 1 && !/hidden|clip/.test(getComputedStyle(e).overflowX)).map(name),
    small: [...root.querySelectorAll('button, a[href], input, select, textarea, summary')].filter(counted)
      .filter((e) => { const r = box(e); return r.width < 43.5 || r.height < 43.5; }).map((e) => `${name(e)} ${Math.round(box(e).width)}x${Math.round(box(e).height)}`),
  };
}, selector);

const serious = async (page, selector) => (await new AxeBuilder({ page }).include(selector).analyze()).violations
  .filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).slice(0, 4).join(' | ')}`);

async function fits(page, selector, { axe = true } = {}) {
  expect(await measure(page, selector), page.url()).toEqual({ width: 390, sideways: [], squeezed: [], small: [] });
  if (axe) expect(await serious(page, selector), page.url()).toEqual([]);
}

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
