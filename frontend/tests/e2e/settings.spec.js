import { test as base, expect } from '@playwright/test';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';
import { localWorkerTest, signInAs } from './_helpers.js';

// #9042: served the built SPA by the local Worker (`localWorkerTest`, _helpers.js), signed in as a synthetic founder by
// cookie, so CI runs this with no preview and no account. `/api/settings` is this spec's own store; every other read
// gets the local Worker's signed-in `{}`. It proves what the Settings page does with these answers; the Worker's
// settings routes are proved by its own tests.
const test = localWorkerTest(base);

function settingsStore() {
  const account = { name: 'Synthetic Founder', email: 'founder-9042@example.test', role: 'founder', profile: {} };
  const writes = [];
  const handle = ({ method, path, body }) => {
    if (path !== '/api/settings') return null;
    if (method === 'GET') return { json: account };
    if (method === 'PATCH') { writes.push(body); Object.assign(account, body || {}); return { json: account }; }
    return null;
  };
  return { account, writes, handle };
}

test.describe('Settings (post-AO verification)', () => {
  test.beforeEach(async ({ context, localWorker }) => { await signInAs(context, localWorker, 'founder', CONSENT_VERSION); });

  for (const section of ['profile', 'account', 'notifications']) {
    test(`/account/${section} mounts AND content area is non-empty`, async ({ page, answers }) => {
      answers(settingsStore().handle);
      await page.goto(`/account/${section}`);
      const root = page.getByTestId('settings-page');
      await expect(root).toBeVisible();
      // SettingsPage clamps `safeActive` to a section the role can see.
      await expect(root).toHaveAttribute('data-active-section', /.+/);
      // The right-hand content area must actually render at least one
      // form control or heading — a blank section is a regression.
      await expect.poll(() => root.locator('input, button, select, textarea, h2, h3').count()).toBeGreaterThan(0);
    });
  }

  // The display-name input this test once looked for is gone: the account's name is edited in Personal details
  // (AccountProfile.jsx `PersonalDetailsCard`), which saves it with PATCH /api/settings. The round trip is that card's.
  test('full-name save round-trips (PATCH /api/settings → GET reflects it after a reload)', async ({ page, answers }) => {
    const store = settingsStore();
    answers(store.handle);
    await page.goto('/account/profile');
    const card = page.getByTestId('card-personal-details');
    await expect(card.getByTestId('value-full-name')).toHaveText('Synthetic Founder');
    await card.getByTestId('button-edit-personal').click();
    const next = 'Synthetic Founder Renamed';
    await card.locator('#ac-name').fill(next);
    const saved = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/settings' && r.request().method() === 'PATCH');
    await card.getByRole('button', { name: /^Save/ }).click();
    expect((await saved).status()).toBeLessThan(400);
    expect(store.writes).toEqual([{ name: next }]);
    // Reload and assert the value persisted.
    await page.reload();
    await expect(page.getByTestId('card-personal-details').getByTestId('value-full-name')).toHaveText(next);
  });
});
