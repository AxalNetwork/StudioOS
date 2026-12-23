/**
 * #10717 — the two-step prompt is ready without waiting for the shell's optional widgets.
 *
 * `App.jsx` once mounted `StepUpModal` in one `<Suspense>` with the install prompt, the palette and the
 * shortcuts overlay, so it listened only when all of them had loaded, and a 403 `step_up_required` before
 * then opened nothing. Here the install prompt never loads at all.
 */
import { expect, test } from '@playwright/test';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';

const root = { id: 101, name: 'Synthetic Admin', role: 'admin', is_super_admin: 1, kyc_status: 'approved', email_verified: true };
const grants = '/api/intro-requests/operator/grants';

test('the authenticator prompt opens while an optional shell widget is still loading', async ({ page }) => {
  const origin = test.info().project.use.baseURL;
  await page.addInitScript(({ user, consent }) => {
    localStorage.setItem('token', 'synthetic-step-up-session');
    localStorage.setItem('user', JSON.stringify(user));
    localStorage.setItem('hqView', '1');
    localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version: consent, decided: true, categories: { essential: true } }));
    const add = window.addEventListener;
    window.addEventListener = function listen(type, ...rest) {
      if (type === 'studioos:step_up_required') window.stepUpListening = true;
      return add.call(this, type, ...rest);
    };
  }, { user: root, consent: CONSENT_VERSION });
  await page.routeWebSocket(() => true, (ws) => ws.close());
  await page.route((u) => u.origin !== new URL(origin).origin, (forward) => forward.abort());
  await page.route((u) => u.pathname.startsWith('/api/'), (forward) => {
    const respond = (json, status = 200) => forward.fulfill({ json, status });
    const p = new URL(forward.request().url()).pathname;
    if (p === '/api/auth/me' || p === '/api/me') return respond(root);
    if (p === '/api/admin/hq/admins') return respond({ items: [{ user_id: 102, name: 'Synthetic Holder', is_active: 1, branch: null }] });
    if (p === grants && forward.request().method() === 'GET') return respond({ grants: [] });
    if (p.startsWith(grants)) return respond({ code: 'step_up_required', error: 'Step-up required' }, 403);
    return respond({ error: 'Synthetic route unavailable' }, 404);
  });
  let held = 0;
  await page.route('**/assets/InstallPrompt-*.js', () => { held += 1; });

  await page.goto(new URL('/hq/network/access', origin).href);
  await expect.poll(() => held).toBe(1);
  await expect.poll(() => page.evaluate(() => window.stepUpListening === true)).toBe(true);

  await page.getByRole('button', { name: /grant access/i }).first().click();
  const sheet = page.getByRole('dialog', { name: 'Grant access' });
  await sheet.getByRole('radio', { name: 'Synthetic Holder' }).check();
  await sheet.getByLabel('Reason (required)').fill('Handle incoming cases.');
  await sheet.getByRole('button', { name: 'Continue to review' }).click();
  await page.getByRole('dialog', { name: 'Review the grant' }).getByRole('button', { name: 'Grant access' }).click();
  await expect(page.getByRole('dialog', { name: "Confirm it's you" }).getByLabel('Authenticator code')).toBeFocused();
});
