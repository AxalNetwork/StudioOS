/** D4652 part 2 (#4652): "What pays for your first AI run?" on each audience tab at 1440 and 390, from the real
 * Worker catalogue with synthetic prices. No payment or external request is made.
 */
import { test, expect } from '@playwright/test';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';

test.afterEach(async ({ page }) => {
  if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' });
});

// Every paid plan is sold monthly and yearly, except founder:growth, sold monthly only: its yearly row says Not recorded.
const MONTH_ONLY = 'founder:growth';
const priced = (licence) => ['month', 'year'].filter((i) => i === 'month' || licence !== MONTH_ONLY).map((interval) => ({
  price_id: `price_synthetic${licence.replace(/[^a-z]/g, '')}${interval}`, unit_amount: interval === 'month' ? 8000 : 80000,
  currency: 'usd', interval, interval_count: 1, allowance_microusd: interval === 'month' ? 20_000_000 : 16_660_000,
}));

const TABS = [
  ['founder', ['free', 'growth', 'studio']],
  ['investor', ['free', 'plus', 'professional', 'institutional']],
  ['advisor', ['free', 'pro']],
  ['operating-partner', ['free', 'pro']],
];

for (const width of [1440, 390]) {
  test(`What pays for your first AI run, on all four tabs at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript((version) => localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({
      version, decided: true, updatedAt: '2026-12-09T00:00:00Z', categories: { essential: true },
    })), CONSENT_VERSION);
    await page.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort('blockedbyclient'));
    await page.route('**/api/auth/me', (route) => route.fulfill({ status: 401, json: { detail: 'Unauthorized' } }));
    await page.route('**/api/public/plans-and-packs', async (route) => {
      const read = await route.fetch();
      const body = await read.json();
      for (const plan of body.plans) {
        if (plan.free || /institutional/.test(plan.licence_key)) continue;
        plan.prices = priced(plan.licence_key);
        plan.monthly = { unit_amount: 8000, currency: 'usd', allowance_microusd: 20_000_000 };
        plan.yearly = plan.licence_key === MONTH_ONLY ? null : { unit_amount: 80000, currency: 'usd', allowance_microusd: 16_660_000 };
      }
      await route.fulfill({ response: read, json: body });
    });
    for (const [tab, ids] of TABS) {
      await page.goto(`/pricing?for=${tab}`);
      const section = page.getByTestId('pricing-first-run');
      await expect(section.getByRole('heading', { name: 'What pays for your first AI run?' })).toBeVisible();
      await expect(section).toContainText('Free includes no AI allowance: AI runs there use AI tokens you buy.');
      await expect(section).toContainText('Allowances reset at 00:00 UTC on the 1st');
      for (const id of ids) await expect(page.getByTestId(`pricing-first-run-${id}`)).toBeVisible();
      await expect(page.getByTestId('pricing-first-run-free')).toContainText('AI tokens you buy. No allowance is included.');
      await expect(section).not.toContainText('$0 monthly AI allowance');
      if (tab === 'founder') {
        await expect(page.getByTestId('pricing-first-run-growth')).toContainText('Billed monthly: $20 monthly AI allowance');
        await expect(page.getByTestId('pricing-first-run-growth')).toContainText('Billed yearly: Not recorded');
        await expect(page.getByTestId('pricing-first-run-studio')).toContainText('Billed yearly: $16.66 monthly AI allowance');
      }
      if (tab === 'investor') await expect(page.getByTestId('pricing-first-run-institutional')).toContainText('Agreed with Axal VC.');
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, 'no horizontal scroll').toBeLessThanOrEqual(0);
      await section.scrollIntoViewIfNeeded();
      await section.screenshot({ path: testInfo.outputPath(`first-run-${tab}-${width}.png`) });
    }
  });
}
