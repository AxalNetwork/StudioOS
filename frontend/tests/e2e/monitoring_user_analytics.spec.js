import { test as base, expect } from '@playwright/test';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';
import { localWorkerTest, signInAs } from './_helpers.js';

// #9042: served the built SPA by the local Worker (`localWorkerTest`, _helpers.js), signed in as a synthetic admin by
// cookie, so CI runs this with no preview and no account. Every monitoring read gets the local Worker's signed-in
// answer (`{}`, 200); the analytics reads that fail get a RetryCard, which is what this spec watches for. The Worker's
// analytics routes are proved by its own tests.
const test = localWorkerTest(base);

test.describe('Monitoring > User Analytics (post-AO verification)', () => {
  test('analytics panel mounts with no RetryCard error', async ({ page, context, localWorker }) => {
    await signInAs(context, localWorker, 'admin', CONSENT_VERSION);
    await page.goto('/monitoring?tab=analytics');
    await expect(page.getByTestId('monitoring-page')).toBeVisible();
    for (const id of ['overview', 'analytics', 'integrity', 'infra']) {
      await expect(page.getByTestId(`monitoring-tab-${id}`)).toBeVisible();
    }
    const panel = page.getByTestId('monitoring-analytics-panel');
    await expect(panel).toBeVisible();
    // The panel's own reads must have been made, or "no error card" proves nothing.
    await expect.poll(() => localWorker.requests.some((r) => r.path.startsWith('/api/monitoring/analytics/')), { timeout: 10_000 }).toBeTruthy();
    // …and must have settled: "no error card" is true at once while a read is still loading (a failed read is
    // retried once after a second before its card shows), so wait until no section is still loading.
    await expect(panel.getByText('Loading…')).toHaveCount(0, { timeout: 10_000 });
    // AnalyticsTab renders a `RetryCard` headline like "Couldn't load <tab>"
    // on any backend error — assert that no such card is visible after mount.
    await expect(panel.getByText(/Couldn't load/i)).toHaveCount(0, { timeout: 10_000 });
  });
});
