/**
 * D11056 (#11056): how many requests one cold load of the founder's /network sends, in the built app at 1440 and 390.
 *
 *   · the page's nine reads are one request, and the whole load stays within LIMIT;
 *   · one source failing leaves the others drawn, and Retry asks for that source and nothing else.
 *
 * Every read is answered here; every name and figure is made up. The measured counts on the real local Worker, with
 * the request lists, are in D11056.
 */
import { expect, test } from '@playwright/test';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';
import { NETWORK_PATHS, networkLines } from '../../test/_network_sources.mjs';

/** Exactly what this fixture's load sends today. A new read on this page raises it on purpose, or not at all. */
const LIMIT = 16;
const user = { id: 11056, email: 'founder@example.test', name: 'Synthetic Founder', role: 'founder', is_active: true, email_verified: true, kyc_status: 'approved', subscription_tier: 'pro' };
const LOG = { sent: [], received: [], totals: { sent: 0, received: 0, sent_pending: 2, received_pending: 0 } };
const BODIES = {
  book: { total: 142, contacts: [] }, summary: { sharing: { opted_in: true, teams_shared: 1, teams_total: 1 }, requests: { received_pending: 1, made_90d: 0 }, recording: {} },
  pending: LOG, accepted: LOG, made: LOG, propositions: { propositions: [], credits: { balance: 1 } }, contacts: { items: [] }, activity: { events: [], sources: {}, complete: true },
  followUps: { total: 7, items: [] },
};
const OWN = Object.values(NETWORK_PATHS).map((p) => `GET ${p.split('?')[0]}`);

for (const [name, width, height] of [['1440-light', 1440, 900], ['390-light', 390, 844]]) {
  test(`${name} one cold load, its nine reads in one request`, async ({ page }, testInfo) => {
    const asked = [];
    let down = true;
    await page.setViewportSize({ width, height });
    await page.addInitScript(({ user, consent }) => {
      localStorage.setItem('token', 'synthetic-network-reads');
      localStorage.setItem('user', JSON.stringify(user));
      localStorage.setItem('viewMode', 'founder');
      localStorage.setItem('axal_appearance_v1', JSON.stringify({ theme: 'light' }));
      localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version: consent, decided: true, categories: { essential: true } }));
    }, { user, consent: CONSENT_VERSION });
    await page.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort('blockedbyclient'));
    await page.route('**/api/**', async (route) => {
      const { pathname, search } = new URL(route.request().url());
      // An error report is not a read: this fixture fails most sources on purpose.
      if (pathname !== '/api/client-error') asked.push(`${route.request().method()} ${pathname}${pathname.startsWith('/api/network-overview') ? search : ''}`);
      const send = (json, status = 200) => route.fulfill({ json, status });
      if (pathname === '/api/auth/me') return send({ ...user, shell: { settings: { theme: 'light', dismissed: [] }, progress: { flow: 'founder', completed_at: '2026-12-01' }, persona: { primary: null } } });
      if (pathname === '/api/settings/appearance') return send({ theme: 'light' });
      if (pathname === '/api/onboarding/progress') return send({ flow: 'founder', completed_at: '2026-12-01' });
      const lines = await networkLines(route.request().url(), (path) => {
        const key = Object.keys(NETWORK_PATHS).find((k) => NETWORK_PATHS[k] === path);
        return key === 'followUps' && down ? { status: 503, body: { error: 'unavailable' } } : { status: 200, body: BODIES[key] };
      });
      if (lines !== null) return route.fulfill({ status: 200, contentType: 'application/x-ndjson', body: lines });
      return send({ error: 'unavailable' }, 503);
    });
    await page.goto('/network');
    await expect(page.getByTestId('tile-network-connections')).toContainText('142');
    await expect(page.getByTestId('tile-network-attention')).toContainText('Could not be read');
    await page.waitForLoadState('networkidle');

    expect(asked.filter((r) => r.startsWith('GET /api/network-overview/sources'))).toEqual([`GET /api/network-overview/sources?keys=${Object.keys(NETWORK_PATHS).join(',')}`]);
    expect(asked.filter((r) => OWN.includes(r)), 'no source is also read on its own').toEqual([]);
    expect(asked.length, asked.join('\n')).toBeLessThanOrEqual(LIMIT);
    await page.screenshot({ path: testInfo.outputPath(`${name}.png`), fullPage: true });

    asked.length = 0;
    down = false;
    await page.getByTestId('button-retry-tile-attention').click();
    await expect(page.getByTestId('tile-network-attention')).toContainText('7');
    await page.waitForLoadState('networkidle');
    expect(asked, 'Retry asks only for what failed').toEqual(['GET /api/network-overview/sources?keys=followUps']);
    await expect(page.getByTestId('tile-network-connections')).toContainText('142');
  });
}
