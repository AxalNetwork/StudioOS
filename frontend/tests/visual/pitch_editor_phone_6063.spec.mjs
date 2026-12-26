/**
 * D6063 part 2 (#6063, canvas D4839 PS-09 D and E, PS-10): the Pitch editor's recovery, failed save, offline and conflict
 * states at 390, light and dark, on the real Worker with the synthetic draft deck. #6058 decides what each state says and
 * does; this holds how it fits a phone: nothing scrolls sideways, each control is at least 44px, the choices are full-width
 * and one under another, both versions are read by scrolling the page, and axe finds no serious problem.
 *
 *   npm run build   (repo root)
 *   cd frontend && npx --no-install playwright test -c tests/visual/playwright.config.mjs pitch_editor_phone_6063.spec.mjs
 */
import { test, expect } from '@playwright/test';
import { prepare } from './_editor.mjs';
import { fits } from './_phone.mjs';

test.afterEach(async ({ page }) => { if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' }); });

const FRAME = '.pitch-page-frame';
const card = 'draft-one';

for (const theme of ['light', 'dark']) {
  test.describe(`the Pitch editor's states at 390 in ${theme}`, () => {
    const shot = (page, name) => (process.env.SHOTS ? page.screenshot({ path: `${process.env.SHOTS}/${theme}-${name}.png`, fullPage: true }) : null);
    const notes = (page) => page.getByTestId('pitch-editor-phone-notes');
    /** The choices stand one under another, each as wide as its panel, in this order. */
    async function stacked(page, panel, ids) {
      const outer = await page.getByTestId(panel).boundingBox();
      const boxes = [];
      for (const id of ids) boxes.push(await page.getByTestId(id).boundingBox());
      for (const [i, b] of boxes.entries()) {
        expect(b.height, ids[i]).toBeGreaterThanOrEqual(48);
        expect(b.width, ids[i]).toBeGreaterThan(outer.width - 40);
        if (i) expect(b.y, `${ids[i]} is under ${ids[i - 1]}`).toBeGreaterThanOrEqual(boxes[i - 1].y + boxes[i - 1].height);
      }
    }
    async function open(page, deck) {
      await page.goto(`/raise/pitch/edit?project_id=${deck.projectId}`);
      await expect(page.getByTestId('pitch-editor-phone')).toBeVisible();
      await expect(page.locator('html')).toHaveClass(theme === 'dark' ? /dark/ : /^(?!.*\bdark\b)/);
      await page.waitForLoadState('networkidle');
    }
    let deck;
    test.beforeEach(async ({ page, request }) => {
      const m = await prepare(page, request);
      deck = m.draftRecovery;
      expect((await request.delete(`/api/decks/${deck.deckId}/draft`, { headers: { Authorization: `Bearer ${m.token}` } })).ok()).toBe(true);
      if (theme === 'dark') await page.route('**/api/settings/appearance', (r) => (r.request().method() === 'GET' ? r.fulfill({ json: { theme: 'dark' } }) : r.continue()));
      await page.setViewportSize({ width: 390, height: 844 });
      await open(page, deck);
    });

    test('unsaved changes: the choices and the comparison fit', async ({ page }) => {
      const saved = page.waitForResponse((r) => r.request().method() === 'PATCH' && r.url().endsWith(`/cards/${card}`) && r.ok());
      await notes(page).fill('Synthetic phone notes');
      await saved;
      await open(page, deck);
      await expect(page.getByTestId('pitch-restore')).toBeVisible();
      await fits(page, FRAME);
      await stacked(page, 'pitch-restore', ['pitch-restore-compare', 'pitch-restore-discard', 'pitch-restore-run']);
      await shot(page, 'restore');
      await page.getByTestId('pitch-restore-compare').click();
      await expect(page.getByTestId('pitch-restore-card-1')).toContainText('Synthetic phone notes');
      await fits(page, FRAME);
      const both = page.getByTestId('pitch-restore-both');
      expect(await both.evaluate((e) => e.scrollHeight - e.clientHeight), 'the comparison is not a box that scrolls inside the page').toBeLessThanOrEqual(1);
      await shot(page, 'compare');
    });

    test('a save the Worker refuses: the reason and Try again fit', async ({ page }) => {
      await page.route(`**/api/decks/${deck.deckId}/cards/**`, (r) => r.fulfill({ status: 503, json: { error: 'The deck could not be saved.' } }));
      await notes(page).fill('Synthetic refused notes');
      await expect(page.getByTestId('pitch-sync-error')).toBeVisible({ timeout: 20_000 });
      await fits(page, FRAME);
      await stacked(page, 'pitch-sync-error', ['pitch-sync-retry']);
      await shot(page, 'failed');
    });

    test('offline: the line fits', async ({ page }) => {
      await page.route(`**/api/decks/${deck.deckId}/cards/**`, (r) => r.abort('internetdisconnected'));
      await notes(page).fill('Synthetic offline notes');
      await expect(page.getByTestId('pitch-sync-offline')).toContainText('saved on this device');
      await fits(page, FRAME);
      await shot(page, 'offline');
    });

    test('a card changed elsewhere: both versions and the three choices fit', async ({ page }) => {
      const url = `/api/decks/${deck.deckId}/cards/${card}`;
      await page.route(`**${url}`, async (r) => {
        const body = r.request().postDataJSON();
        expect((await r.fetch({ postData: { ...body, card: { ...body.card, notes: 'Synthetic other tab' } } })).ok()).toBe(true);
        await r.continue();
      }, { times: 1 });
      await notes(page).fill('Synthetic edit here');
      await expect(page.getByTestId('pitch-conflict')).toBeVisible();
      await fits(page, FRAME);
      await stacked(page, 'pitch-conflict', ['pitch-conflict-mine-keep', 'pitch-conflict-theirs-keep', 'pitch-conflict-copy']);
      const mine = await page.getByTestId('pitch-conflict-mine').boundingBox(), theirs = await page.getByTestId('pitch-conflict-theirs').boundingBox();
      expect(theirs.y, 'one version is under the other').toBeGreaterThanOrEqual(mine.y + mine.height);
      await shot(page, 'conflict');
    });
  });
}
