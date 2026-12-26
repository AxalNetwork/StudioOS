/**
 * D11104 part 2 (#11104): one provider switched off, as HQ and a member see it, at 1440 and 390, light and dark, with
 * axe and no page wider than the screen. The reads are answered here; every name and reason is made up.
 *
 *   npm run build   (repo root)
 *   cd frontend && npx --no-install playwright test -c tests/visual/playwright.config.mjs provider_pause_11104.spec.mjs
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';

const PEOPLE = {
  hq: { id: 11104, name: 'Sample operator', role: 'admin', is_super_admin: 1 },
  member: { id: 11105, name: 'Sample founder', role: 'founder', subscription_tier: 'studio' },
};
const NOTE = 'Axal has paused HubSpot for every customer. Nothing is wrong with your connection, and nothing was deleted.';
const provider = (key, name, thrown = false) => ({
  key: `provider_off:${key}`, label: `${name} off`, state: thrown ? 'on' : 'off', set_by: 'operator', writable: true,
  effect: `No customer's ${name} connection is used, and nobody can connect it. Connections are kept.`,
  operator: { available: true, thrown, reason: thrown ? 'HubSpot reported a breach this morning.' : null, set_by_user_id: thrown ? 1 : null, set_by_name: thrown ? 'Sample operator' : null, set_at: thrown ? '2026-12-25 10:00:00' : null, revision: thrown ? 1 : 0 },
  emergency: { bound: true, readable: true, thrown, recorded: true, set_at: null },
});
const SWITCHES = {
  available: true, items: [], providers: [provider('hubspot', 'HubSpot', true), provider('slack', 'Slack'), provider('stripe', 'Stripe')],
  reach: 'A switch thrown here reaches HQ only.', providers_reach: 'A switch thrown here stops the provider on HQ\'s own deployment. Nothing is revoked at the provider.', reason_min: 10, propagation_seconds: 30,
};
const HUBSPOT = { key: 'hubspot', display_name: 'HubSpot', integration_type: 'crm', auth_type: 'oauth2', status: 'available', available: true, configured: true, capabilities: ['contacts'], pulls: ['Contacts'], sends: [], tier: 'free', locked: false };
const CONNECTION = { uid: 'u1', provider_key: 'hubspot', display_name: 'HubSpot', status: 'active', auth_type: 'oauth2', capabilities: ['contacts'], scopes: [], config: {}, external_account_name: 'Sample workspace', last_synced_at: '2026-12-24 09:00:00', last_error: null, company_ids: [], paused_by_axal: true, paused_message: NOTE };

async function open(page, who, path, { width, theme }) {
  await page.setViewportSize({ width, height: 900 });
  await page.addInitScript(({ user, consentVersion, hq }) => {
    localStorage.setItem('token', 'synthetic-session');
    localStorage.setItem('user', JSON.stringify(user));
    if (hq) localStorage.setItem('hqView', '1');
    localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version: consentVersion, decided: true, categories: { essential: true } }));
  }, { user: PEOPLE[who], consentVersion: CONSENT_VERSION, hq: who === 'hq' });
  await page.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort());
  await page.route('**/api/**', (route) => {
    const p = new URL(route.request().url()).pathname;
    const answers = {
      '/api/auth/me': PEOPLE[who], '/api/me': PEOPLE[who], '/api/settings': {}, '/api/settings/appearance': { theme },
      '/api/onboarding/progress': { completed_at: '2026-12-01T00:00:00Z' }, '/api/admin/platform/switches': SWITCHES,
      '/api/connectors': { ok: true, items: [CONNECTION] }, '/api/connectors/available': { ok: true, items: [HUBSPOT], first_party: [] },
    };
    return answers[p] ? route.fulfill({ json: answers[p] }) : route.fulfill({ status: 503, json: { error: 'unavailable' } });
  });
  await page.goto(path);
}
async function good(page, scope) {
  const found = await new AxeBuilder({ page }).include(scope).analyze();
  expect(found.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}
const shoot = (page, name) => page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true });

for (const width of [1440, 390]) {
  for (const theme of ['light', 'dark']) {
    test(`HQ sees the provider that is off and can pick another at ${width}px in ${theme}`, async ({ page }) => {
      await open(page, 'hq', '/admin/platform/switches', { width, theme });
      const list = page.getByTestId('hq-provider-switches');
      await expect(list.getByTestId('hq-provider-count')).toHaveText('1 of 3 switched off.');
      await expect(list.getByTestId('hq-switch-card')).toHaveCount(1);
      await list.getByTestId('hq-provider-pick').selectOption('provider_off:slack');
      await expect(list.getByTestId('hq-switch-card')).toHaveCount(2);
      await expect(list).toContainText("every customer's Slack connection");
      await good(page, '[data-testid="hq-provider-switches"]');
      await shoot(page, `hq-${width}-${theme}`);
    });

    test(`a member sees the pause, no Reconnect, and what Disconnect leaves at ${width}px in ${theme}`, async ({ page }) => {
      await open(page, 'member', '/account/connectors/hubspot', { width, theme });
      await expect(page.getByTestId('connector-page-paused')).toHaveText(NOTE);
      await expect(page.getByTestId('connector-page-sync')).toHaveCount(0);
      await expect(page.getByRole('button', { name: /reconnect/i })).toHaveCount(0);
      await good(page, '[data-testid="connector-page-connection"]');
      await shoot(page, `member-${width}-${theme}`);
    });
  }
}
