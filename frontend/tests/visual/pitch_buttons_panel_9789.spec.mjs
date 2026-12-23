/**
 * D9789 (#9789, canvas D4839-p2 PS-18 A and B, PS-19, PS-20 B, PS-21 D and G, PS-22): Button presses on Share &
 * analytics at a desk and a phone, light and dark, in four states: rows (a deleted button, presses above visits), the
 * measured zero, No buttons in this version, and Unavailable. The deck is the visual seed's; its cards are given two
 * invented buttons here, and the clicks read is answered here. Every label and count is made up.
 *
 *   npm run build   (repo root)
 *   cd frontend && npx --no-install playwright test -c tests/visual/playwright.config.mjs pitch_buttons_panel_9789.spec.mjs
 */
import { test, expect } from '@playwright/test';
import { prepare } from './_editor.mjs';

// #10424 (as #7247): a handler here awaits `route.fetch()`; if the test ends while that request is in flight, the await
// throws "route.fetch: Test ended" and fails a passing test. Unrouting with `ignoreErrors` stops waiting on that handler and drops what it throws.
test.afterEach(async ({ page }) => {
  // A test that closed its own tab has no routes left to wait for.
  if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' });
});
test.setTimeout(120_000);
// #10195: a deck read can still be in route.fetch when a test ends; without this its callback
// throws "Test ended" into whichever test this worker runs next (run 151203042154).
test.afterEach(async ({ page }) => { if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' }); });

const ROWS = (cards) => [
  { card_uid: cards[1], block_id: 'btn-call', clicks: 7, viewers: 3 },
  { card_uid: cards[0], block_id: 'btn-pilot', clicks: 4, viewers: 4 },
  { card_uid: 'card-removed', block_id: 'btn-old', clicks: 2, viewers: 2 },
];

for (const width of [1440, 390]) {
  for (const theme of ['light', 'dark']) {
    for (const kind of ['rows', 'zero', 'none', 'unreadable']) {
      test(`buttons panel at ${width}px in ${theme}: ${kind}`, async ({ page, request }, testInfo) => {
        const m = await prepare(page, request);
        const projectId = m.matrix[0].projectId;
        await page.setViewportSize({ width, height: 900 });
        if (theme === 'dark') await page.route('**/api/settings/appearance', (r) => (r.request().method() === 'GET' ? r.fulfill({ json: { theme: 'dark' } }) : r.continue()));
        let cards = [];
        // The version's own read: the seed's cards, two of them given a button (none for "No buttons in this version").
        await page.route(/\/api\/decks\/\d+$/, async (route) => {
          if (route.request().method() !== 'GET') return route.continue();
          const res = await route.fetch();
          const body = await res.json();
          const deck = body.deck || body;
          const slides = (deck.slides || []).map((s) => ({ ...s, blocks: [...(s.blocks || [])] }));
          cards = slides.map((s) => s.uid);
          if (kind !== 'none' && slides.length > 1) {
            slides[0].blocks.push({ id: 'btn-pilot', kind: 'button', label: '[See the pilot results]', url: 'https://example.com/', grid: { c1: 1, c2: 3, r1: 1, r2: 1 } });
            slides[1].blocks.push({ id: 'btn-call', kind: 'button', label: '[Book a call]', url: 'https://example.com/', grid: { c1: 1, c2: 3, r1: 1, r2: 1 } });
          }
          const next = body.deck ? { ...body, deck: { ...deck, slides } } : { ...deck, slides };
          return route.fulfill({ response: res, json: next });
        });
        await page.route(/\/api\/decks\/\d+\/button-clicks$/, (route) => {
          if (kind === 'unreadable') return route.fulfill({ status: 503, json: { error: 'clicks_unreadable', code: 'clicks_unreadable', message: 'Button clicks could not be read. Try again.' } });
          return route.fulfill({ json: { buttons: kind === 'rows' ? ROWS(cards) : [] } });
        });
        await page.goto(`/raise/pitch/share?project_id=${projectId}`);
        const panel = page.getByTestId('buttons-panel');
        await expect(panel).toBeVisible({ timeout: 60_000 });
        if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/);
        const want = { rows: 'rows', zero: 'zero', none: 'no-buttons', unreadable: 'clicks-unreadable' }[kind];
        await expect(panel).toHaveAttribute('data-state', want);
        if (kind === 'rows') {
          await expect(panel).toContainText('[Book a call]');
          await expect(panel).toContainText('A button no longer in this version');
          await expect(panel.locator(width < 640 ? '[data-testid="buttons-cards"]' : '[data-testid="buttons-table"]')).toBeVisible();
          await expect(panel.locator(width < 640 ? '[data-testid="buttons-table"]' : '[data-testid="buttons-cards"]')).toBeHidden();
        }
        if (kind === 'zero') await expect(panel).toContainText('2 buttons in this version, no presses yet.');
        if (kind === 'none') {
          await expect(panel).toContainText('No buttons in this version');
          const open = panel.getByTestId('buttons-open-editor');
          if (width < 640) expect((await open.boundingBox()).height).toBeGreaterThanOrEqual(44);
        }
        if (kind === 'unreadable') {
          await expect(panel).toContainText('Button clicks could not be read.');
          await expect(panel.getByRole('button', { name: /Try again/ })).toBeVisible();
          await expect(panel).not.toContainText('no presses yet');
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        await panel.scrollIntoViewIfNeeded();
        await panel.screenshot({ path: testInfo.outputPath(`buttons-${kind}-${width}-${theme}.png`) });
      });
    }
  }
}
