/**
 * D7755 (#7755, canvas D7738 boards FND-I10 to FND-I12): the console's columns, promotion and report, at a desk and a
 * phone, light and dark. Signed in as the security scenario's Super Admin; every /api/research-source-imports call is
 * answered by the in-memory stand-in `_research_promotions_7755.mjs` over invented records. No baseline is committed:
 * the pictures are test output.
 *
 *   npm run build   (repo root)
 *   cd frontend && npx --no-install playwright test -c tests/visual/playwright.config.mjs research_source_promotions_7755.spec.mjs
 */
import { test, expect } from '@playwright/test';
import { prepare } from './_editor.mjs';
import { createStandIn, refusal } from './_research_promotions_7755.mjs';

test.setTimeout(180_000);
const HOME = '/research/source-imports';
const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const seen = (locator) => locator.filter({ visible: true });

async function open(page, request, width, theme) {
  await prepare(page, request, { as: 'security' });
  await page.setViewportSize({ width, height: 900 });
  if (theme === 'dark') await page.route('**/api/settings/appearance', (route) => (route.request().method() === 'GET' ? route.fulfill({ json: { theme: 'dark' } }) : route.continue()));
  const worker = createStandIn();
  await page.route(/\/api\/research-source-imports\//, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const { status, json } = worker.answer(req.method(), url.pathname.replace('/api/research-source-imports', ''), Object.fromEntries(url.searchParams), req.method() === 'POST' ? JSON.parse(req.postData() || '{}') : null);
    await route.fulfill({ status, json });
  });
  return worker;
}

for (const width of [1440, 390]) {
  for (const theme of ['light', 'dark']) {
    test(`columns, promote and report at ${width}px in ${theme}`, async ({ page, request }, testInfo) => {
      const worker = await open(page, request, width, theme);
      const shot = async (name) => {
        expect(await noSideScroll(page), `${name} scrolls sideways`).toBe(true);
        // The app scrolls inside its shell, so a page is drawn whole only in a tall window.
        const whole = !(await page.getByRole('dialog').count());
        if (whole) await page.setViewportSize({ width, height: width < 640 ? 7600 : 3600 });
        await page.screenshot({ path: testInfo.outputPath(`${name}-${width}-${theme}.png`) });
        if (whole) await page.setViewportSize({ width, height: 900 });
      };

      // FND-I10: a cite-only source, one column's rule, and a source with no review.
      await page.goto(`${HOME}/columns/invented_funds`);
      const table = page.getByTestId('source-import-columns-table');
      await expect(table).toContainText('Never offered', { timeout: 60_000 });
      if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/);
      await expect(page.getByTestId('source-import-columns-terms')).toContainText('cite only');
      await shot('columns');
      await seen(page.getByRole('button', { name: 'Change Description' })).click();
      const sheet = page.getByTestId('source-import-column-sheet');
      await expect(page.getByTestId('source-import-column-serve-off')).toContainText('terms do not allow it');
      await expect(page.getByTestId('source-import-column-serve')).toHaveCount(0);
      await sheet.getByRole('button', { name: 'Cancel' }).click();
      await seen(page.getByRole('button', { name: 'Change Ticket' })).click();
      await page.getByTestId('source-import-column-serve').check();
      await shot('column-sheet');
      await page.getByTestId('source-import-column-save').click();
      await expect(page.getByTestId('source-import-columns-saved')).toContainText('Saved Ticket');
      await expect(page.getByTestId('source-import-columns-saved')).toBeFocused();
      await page.getByRole('link', { name: 'invented_rounds' }).click();
      await expect(page.getByTestId('source-import-columns-no-review')).toBeVisible();
      await shot('columns-no-review');

      // FND-I11: preview, a batch whose answer is lost and then settled, undo, a refused undo.
      await page.goto(`${HOME}/promote`);
      await page.getByRole('button', { name: 'invented_funds' }).click();
      await expect(page.getByTestId('source-import-promote-counts')).toContainText('Rows to create', { timeout: 60_000 });
      await shot('promote-preview');
      await page.getByRole('button', { name: 'Choose the first 20 on this page' }).click();
      await page.getByTestId('source-import-promote-open').click();
      await shot('promote-review');
      worker.fail = (method, path) => (method === 'POST' && path === '/promotions' ? 'after' : null);
      await page.getByTestId('source-import-promote-send').click();
      await expect(page.getByTestId('source-import-promote-failure')).toContainText('Outcome not known');
      await expect(page.getByTestId('source-import-promote-result')).toHaveCount(0);
      await shot('promote-unknown');
      worker.fail = null;
      await page.getByTestId('source-import-promote-send').click();
      await expect(page.getByTestId('source-import-promote-result')).toContainText('Already written by the first request');
      const sent = worker.calls.filter((c) => c.method === 'POST' && c.path === '/promotions');
      expect(sent[1].body).toEqual(sent[0].body);
      await shot('promote-result');
      await page.getByTestId('source-import-promote-sheet').getByRole('button', { name: 'Close' }).last().click();
      await expect(page.getByRole('heading', { name: 'Source invented_funds' })).toBeFocused();
      const trail = page.getByTestId('source-import-promote-trail');
      await seen(trail.getByRole('button', { name: 'Undo fun-0001' })).click();
      await page.getByTestId('source-import-undo-send').click();
      await expect(page.getByTestId('source-import-undo-failure')).toContainText('3 saved funds');
      await shot('undo-refused');
      await page.getByTestId('source-import-undo-sheet').getByRole('button', { name: 'Cancel' }).click();
      await seen(trail.getByRole('button', { name: 'Undo fun-0002' })).click();
      await page.getByTestId('source-import-undo-send').click();
      await expect(page.getByTestId('source-import-undo-result')).toContainText('Undone');
      await page.getByTestId('source-import-undo-sheet').getByRole('button', { name: 'Close' }).last().click();

      // An all-refused preview, a source held by a person, a source with no review, and a failed read.
      await page.getByRole('button', { name: 'invented_kept' }).click();
      await expect(page.getByTestId('source-import-promote-nothing')).toContainText('an answer, not a fault');
      await expect(page.getByTestId('source-import-promote-open')).toHaveCount(0);
      await shot('promote-nothing');
      await page.getByRole('button', { name: 'invented_held' }).click();
      await expect(page.getByTestId('source-import-promote-held')).toContainText('the publisher asked');
      await shot('promote-held');
      await page.getByRole('button', { name: 'invented_rounds' }).click();
      await expect(page.getByTestId('source-import-promote-no-review')).toBeVisible();
      await expect(page.getByTestId('source-import-promote-not-offered')).toContainText('This source has no list name');
      await shot('promote-no-review');
      worker.fail = (method, path) => (path === '/rules' || path === '/promotions/preview' ? refusal(503, 'storage_unavailable') : null);
      await page.getByRole('button', { name: 'invented_held' }).click();
      await expect(page.getByTestId('source-import-promote-terms-unavailable')).toBeVisible();
      await expect(page.getByTestId('source-import-promote-held')).toHaveCount(0);
      await shot('promote-unavailable');
      worker.fail = null;

      // Withdraw behind the typed words.
      await page.getByRole('button', { name: 'invented_funds' }).click();
      await page.getByRole('button', { name: 'Withdraw this source' }).click();
      await page.getByTestId('source-import-withdraw-reason').selectOption('data_quality');
      await expect(page.getByTestId('source-import-withdraw-send')).toHaveAttribute('aria-disabled', 'true');
      await page.getByTestId('source-import-withdraw-typed').fill('withdraw source invented_funds');
      await shot('withdraw');
      await page.getByTestId('source-import-withdraw-send').click();
      await expect(page.getByTestId('source-import-withdraw-result')).toContainText('Withdrawn');
      await page.getByTestId('source-import-withdraw-sheet').getByRole('button', { name: 'Close' }).last().click();
      await expect(page.getByTestId('source-import-promote-held')).toContainText('not reliable enough');

      // FND-I12: the five outcomes, held columns, flags and what the run declared it left out.
      await page.goto(`${HOME}/report`);
      const funds = page.getByTestId('source-import-report-invented_funds');
      await expect(funds).toContainText('Contact email', { timeout: 60_000 });
      await expect(page.getByTestId('source-import-report-left-out-invented_funds')).toContainText('7');
      await expect(page.getByTestId('source-import-report-left-out-invented_kept')).toContainText('cannot be put down to records left out');
      await shot('report');
    });
  }
}
