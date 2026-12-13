/**
 * #10090 (D10090): Admin › Network sources › Sources and coverage, with NSI-01's runs board on the import-run read,
 * at 1440 and 390, light and dark, over the built app, signed in as the seeded Super Admin, with the read answered
 * from fixtures. Each run checks that the page never scrolls sideways, that a complete, a partial and a fresh run
 * each show what the Worker stores, and that unstored fields say Not recorded. It writes one screenshot per case to
 * the test's output folder (no baseline: evidence, not a pixel comparison).
 *
 *   cd frontend && npx playwright test -c tests/visual/playwright.config.mjs network_sources_runs_10090
 */
import { test, expect } from '@playwright/test';
import { prepare } from './_editor.mjs';
test.setTimeout(60_000);
// Evidence for people to read, so drawn at device scale 2; no baseline is compared.
test.use({ deviceScaleFactor: 2 });

const run = (uid, status, started, planned, applied, sources, completed = null) => ({
  uid, status, mapping_version: 'network-directory-plan-v3', input_hash: 'synthetic', started_at: started, completed_at: completed,
  planned, applied, sources, snapshot_version: null,
  not_recorded: ['snapshot_version', ...(completed ? [] : ['completed_at']), ...(sources ? [] : ['sources'])],
});
const RUNS = {
  runs: [
    run('run_synthetic_fresh_0003', 'planned', '2026-12-03 09:00:00', { input: 3, accepted: 3, review: 0, skipped: 0 }, { rows: 0, accepted: 0, review: 0, skipped: 0 }, null),
    run('run_synthetic_partial_0002', 'planned', '2026-12-02 09:00:00', { input: 5, accepted: 3, review: 0, skipped: 2 }, { rows: 2, accepted: 2, review: 0, skipped: 0 },
      [{ uid: 'src_a', name: 'Synthetic list A', rows: 2 }]),
    run('run_synthetic_done_0001', 'complete', '2026-12-01 10:00:00', { input: 4, accepted: 2, review: 1, skipped: 1 }, { rows: 4, accepted: 2, review: 1, skipped: 1 },
      [{ uid: 'src_a', name: 'Synthetic list A', rows: 2 }, { uid: 'src_b', name: 'Synthetic list B', rows: 2 }], '2026-12-01 10:05:00'),
  ],
  total: 3, next_after: null,
};

const fits = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

for (const width of [1440, 390]) {
  for (const dark of [false, true]) {
    const tag = `${width}${dark ? '-dark' : ''}`;
    test(`the runs board at ${width}px${dark ? ', dark' : ''}`, async ({ page, request }, testInfo) => {
      await prepare(page, request, { as: 'security' });
      await page.setViewportSize({ width, height: 900 });
      if (dark) await page.route(/\/api\/settings\/appearance/, (route) => route.fulfill({ status: 200, json: { theme: 'dark' } }));
      await page.route(/\/api\/network\/directory\/admin\/import-runs/, (route) => route.fulfill({ status: 200, json: RUNS }));
      await page.goto('/admin/network-sources/coverage');
      const board = page.getByTestId('nsrc-runs');
      await expect(board.getByText('3 of 3 · newest first')).toBeVisible();
      if (dark) await expect(page.locator('html')).toHaveClass(/dark/);
      await expect(board.getByText('2 of 5 rows checkpointed so far').filter({ visible: true }).first()).toBeVisible();
      await expect(board.getByText(/Synthetic list A · Synthetic list B/).filter({ visible: true }).first()).toBeVisible();
      await expect(board.getByText('Complete and read back').filter({ visible: true }).first()).toBeVisible();
      if (width === 390) await expect(board.getByText(/Sources not recorded/).filter({ visible: true }).first()).toBeVisible();
      else await expect(board.getByText('Not recorded').filter({ visible: true }).first()).toBeVisible();
      await expect(page.getByTestId('nsrc-coverage')).toBeVisible();
      expect(await fits(page)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`network-sources-runs-${tag}.png`), fullPage: true });
    });
  }
}
