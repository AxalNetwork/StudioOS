/**
 * D11055 (#11055): how many requests one cold load of the investor's /studio sends, in the built app at 1440 and 390.
 *
 *   · the page's nine record reads are one request, and the whole load stays within LIMIT;
 *   · one source failing leaves the others drawn, and Try again asks that source's own read and nothing else.
 *
 * Every read is answered here; every name and figure is made up. The measured counts on the real local Worker, with
 * the request lists, are in D11055.
 */
import { expect, test } from '@playwright/test';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';

/**
 * Exactly what this fixture's load sends today. A new read on this page raises it on purpose, or not at all.
 * 21 when built; 23 since #8683, whose sidebar fund rows read `funds` and `spinout-lab/lp-application` on every investor page.
 */
const LIMIT = 23;
const user = { id: 11055, email: 'investor@example.test', name: 'Synthetic Investor', role: 'investor', is_active: true, email_verified: true, kyc_status: 'approved', investor_tier: 'professional' };
const LINES = [
  { source: 'inbox', status: 200, body: { count: 0 } },
  { source: 'updates', status: 503, body: { error: 'unavailable', message: 'Updates are unavailable' } },
  { source: 'portfolio', status: 503, body: { error: 'unavailable', message: 'The portfolio is unavailable' } },
  { source: 'fund', status: 200, body: { lp_holdings: [] } },
  { source: 'notices', status: 200, body: { notices: [] } },
  { source: 'trust', status: 200, body: { obligations: [] } },
  { source: 'booklet', status: 404, body: { error: 'not_found' } },
  { source: 'events', status: 200, body: { events: [], sources: [] } },
  { source: 'deals', status: 200, body: { flow: { items: [{ deal_id: 41, venture: 'Synthetic Harbor', sector: 'Energy', stage: 'screening', ask: null, can_open: true }] }, fit: { items: [] } } },
];
const OWN = ['/api/positions/analytics', '/api/calendar/events', '/api/funds/lp-portal', '/api/fund-notices/mine', '/api/trust/me', '/api/fund-booklets/mine', '/api/portfolio-updates/latest', '/api/deals/flow', '/api/deals/fit'];

for (const [name, width, height] of [['1440-light', 1440, 900], ['390-light', 390, 844]]) {
  test(`${name} one cold load, its nine reads in one request`, async ({ page }, testInfo) => {
    const asked = [];
    await page.setViewportSize({ width, height });
    await page.addInitScript(({ user, consent }) => {
      localStorage.setItem('token', 'synthetic-investor-reads');
      localStorage.setItem('user', JSON.stringify(user));
      localStorage.setItem('viewMode', 'investor');
      localStorage.setItem('axal_appearance_v1', JSON.stringify({ theme: 'light' }));
      localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version: consent, decided: true, categories: { essential: true } }));
    }, { user, consent: CONSENT_VERSION });
    await page.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort('blockedbyclient'));
    await page.route('**/api/**', async (route) => {
      const { pathname } = new URL(route.request().url());
      // An error report is not a read: this fixture fails most sources on purpose.
      if (pathname !== '/api/client-error') asked.push(`${route.request().method()} ${pathname}`);
      const send = (json, status = 200) => route.fulfill({ json, status });
      if (pathname === '/api/auth/me') return send({ ...user, shell: { settings: { theme: 'light', dismissed: [] }, progress: { flow: 'investor', completed_at: '2026-12-01' }, persona: { primary: null } } });
      if (pathname === '/api/settings/appearance') return send({ theme: 'light' });
      if (pathname === '/api/onboarding/progress') return send({ flow: 'investor', completed_at: '2026-12-01' });
      if (pathname === '/api/investor-studio/sources') {
        return route.fulfill({ status: 200, contentType: 'application/x-ndjson', body: LINES.map((l) => `${JSON.stringify(l)}\n`).join('') });
      }
      if (pathname === '/api/positions/analytics') return send({ positions: [], totals: {} });
      return send({ error: 'unavailable' }, 503);
    });
    await page.goto('/studio');
    await expect(page.getByTestId('investor-studio-home')).toBeVisible();
    await expect(page.getByText('Synthetic Harbor')).toBeVisible();
    await page.waitForLoadState('networkidle');

    expect(asked.filter((r) => r === 'GET /api/investor-studio/sources')).toHaveLength(1);
    expect(asked.filter((r) => OWN.includes(r.slice(4))), 'no source is also read on its own').toEqual([]);
    const loaded = asked.length;
    expect(loaded, asked.join('\n')).toBeLessThanOrEqual(LIMIT);

    const returns = page.locator('[data-module="returns"], [data-testid="studio-tile-returns"]').first();
    await expect(returns).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true });
    asked.length = 0;
    await returns.getByRole('button', { name: /try again|retry/i }).click();
    await expect.poll(() => asked.filter((r) => r === 'GET /api/positions/analytics').length).toBe(1);
    await page.waitForLoadState('networkidle');
    expect(asked, 'Try again asks only for what failed').toEqual(['GET /api/positions/analytics']);
    await expect(page.getByText('Synthetic Harbor')).toBeVisible();
  });
}
