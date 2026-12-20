/**
 * D8687 (#8687): "If initialization fails or expires, provide a working retry and an alternate method." The retry is
 * covered by email_link_readiness_8687.spec.mjs; this file covers the alternate method. From the Unavailable state,
 * Use a different method must reach the method list, send nothing on the way, put focus where the person can act, keep
 * the address, and leave every other method reachable. Choosing the link again must start a fresh check that sends
 * exactly once.
 *
 * WHAT RUNS. Chromium on the built SPA that `server.ts` serves, at 1440×900 and the phone sheet at 390×844 (the Pixel 7
 * descriptor resized, Chromium, not a real device). `window.turnstile` is the same stand-in as the readiness spec: this
 * file fires its callbacks, so it proves how the page reads them, never Cloudflare's order. Every host but 127.0.0.1 is
 * blocked; `/api/auth/magic/start` and `/api/auth/login` are answered here and counted.
 *
 *   npm run build                      (repo root)
 *   cd frontend && npx playwright test -c tests/visual/playwright.config.mjs email_link_alternate_method_8687
 */
import { test, expect, devices } from '@playwright/test';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';

const LAYOUTS = [
  { id: 'desktop-1440', use: { viewport: { width: 1440, height: 900 } } },
  (() => {
    const { defaultBrowserType, ...rest } = devices['Pixel 7'];
    return { id: 'phone-390', use: { ...rest, viewport: { width: 390, height: 844 }, screen: { width: 390, height: 844 } } };
  })(),
];
const EMAIL = 'synthetic.alternate.8687@example.test';

test.afterEach(async ({ page }) => {
  if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' });
});

/** The page's network and a Turnstile stand-in; every sign-in request is counted. */
async function wire(page) {
  const sends = [];
  const logins = [];
  await page.addInitScript(({ consentVersion }) => {
    try {
      localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version: consentVersion, decided: true, updatedAt: '2026-12-09T00:00:00Z', categories: { essential: true } }));
    } catch { /* storage off: the first check fails loudly */ }
    window.__ts = { renders: 0, cfg: null };
    window.turnstile = {
      render(el, cfg) { window.__ts.renders += 1; window.__ts.cfg = cfg; return `w${window.__ts.renders}`; },
      remove() {},
      reset() {},
    };
  }, { consentVersion: CONSENT_VERSION });
  await page.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort('blockedbyclient'));
  const json = (route, status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route('**/api/auth/apple/config', (route) => json(route, 200, { configured: false }));
  await page.route('**/api/auth/google/config*', (route) => json(route, 200, {}));
  await page.route('**/api/auth/magic/start', (route) => { sends.push(route.request().postDataJSON()); return json(route, 200, { ok: true }); });
  await page.route('**/api/auth/login', (route) => { logins.push(route.request().postDataJSON()); return json(route, 401, { error: 'Invalid TOTP code' }); });
  return { sends, logins };
}

/** Fire one Turnstile callback, as Cloudflare would. */
const fire = (page, name, arg) => page.evaluate(([n, a]) => window.__ts.cfg[n](a), [name, arg]);
const renders = (page) => page.evaluate(() => window.__ts.renders);

const surface = (page) => page.getByTestId('signin-surface');
const heading = (page) => surface(page).getByRole('heading', { level: 1 });
const email = (page) => surface(page).getByLabel('Email', { exact: true });
// The Unavailable block's own way out (the code step also has one in its footer).
const other = (page) => surface(page).locator('#signin-readiness').getByRole('button', { name: 'Use a different method' });
const methods = (page) => surface(page).getByRole('list', { name: 'Email sign-in methods' });
const linkMethod = (page) => methods(page).getByRole('button', { name: /Email me a sign-in link/ });
const codeMethod = (page) => methods(page).getByRole('button', { name: /Use an authenticator code/ });
const send = (page) => surface(page).getByRole('button', { name: 'Send sign-in link' });
const unavailable = (page) => surface(page).getByRole('alert');

for (const layout of LAYOUTS) {
  test.describe(layout.id, () => {
    test.use(layout.use);

    test('from a failed check on the link step, Use a different method opens the methods, sends nothing and moves focus to the heading', async ({ page }) => {
      const { sends, logins } = await wire(page);
      await page.goto('/login?step=link');
      await expect(heading(page)).toHaveText('Email me a sign-in link');
      await email(page).fill(EMAIL);
      await fire(page, 'error-callback', '300030');
      await expect(unavailable(page)).toHaveCount(1);
      await other(page).click();
      await expect(heading(page)).toHaveText('Sign in with email');
      await expect(heading(page)).toBeFocused();
      await expect(linkMethod(page)).toBeVisible();
      await expect(codeMethod(page)).toBeVisible();
      await expect(surface(page).getByRole('alert')).toHaveCount(0);
      expect(sends, 'leaving a failed check sends no link').toEqual([]);
      expect(logins).toEqual([]);
    });

    test('choosing the link again starts a fresh check, keeps the address, and the pass sends exactly once', async ({ page }) => {
      const { sends } = await wire(page);
      await page.goto('/login?step=link');
      await email(page).fill(EMAIL);
      await fire(page, 'error-callback', '300030');
      await other(page).click();
      await expect(heading(page)).toHaveText('Sign in with email');
      const before = await renders(page);
      await linkMethod(page).click();
      await expect(heading(page)).toHaveText('Email me a sign-in link');
      await expect(email(page)).toHaveValue(EMAIL);
      await expect.poll(() => renders(page), { message: 'a fresh widget: a token is single-use' }).toBe(before + 1);
      await expect(unavailable(page)).toHaveCount(0);
      await expect(send(page)).toHaveAttribute('aria-disabled', 'true');
      await fire(page, 'callback', 'synthetic-token');
      await send(page).click();
      await expect(heading(page)).toHaveText('Check your email');
      expect(sends).toEqual([{ email: EMAIL }]);
    });

    test('opened from the methods, Use a different method goes back to them with focus on the method that was chosen', async ({ page }) => {
      const { sends } = await wire(page);
      await page.goto('/login?step=email');
      await expect(heading(page)).toHaveText('Sign in with email');
      await linkMethod(page).click();
      await expect(heading(page)).toHaveText('Email me a sign-in link');
      await email(page).fill(EMAIL);
      await fire(page, 'error-callback', '300030');
      await other(page).click();
      await expect(heading(page)).toHaveText('Sign in with email');
      await expect(linkMethod(page)).toBeFocused();
      expect(sends).toEqual([]);
    });

    test('a failed check on the code step offers the same way out, and no code is sent', async ({ page }) => {
      const { sends, logins } = await wire(page);
      await page.goto('/login?step=code');
      await expect(heading(page)).toHaveText('Use an authenticator code');
      await email(page).fill(EMAIL);
      await surface(page).getByLabel('6-digit code').fill('482913');
      await fire(page, 'error-callback', '300030');
      await expect(unavailable(page)).toHaveCount(1);
      await other(page).click();
      await expect(heading(page)).toHaveText('Sign in with email');
      await expect(linkMethod(page)).toBeVisible();
      expect(logins, 'leaving a failed check sends no code').toEqual([]);
      expect(sends).toEqual([]);
    });

    test('the Unavailable state and the methods it leads to fit the viewport', async ({ page }) => {
      await wire(page);
      await page.goto('/login?step=link');
      await email(page).fill(EMAIL);
      await fire(page, 'error-callback', '300030');
      const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
      await expect(other(page)).toBeVisible();
      expect(await fits()).toBe(true);
      const box = await other(page).boundingBox();
      expect(box && box.x >= 0 && box.x + box.width <= page.viewportSize().width).toBe(true);
      await other(page).click();
      await expect(methods(page)).toBeVisible();
      expect(await fits()).toBe(true);
    });
  });
}
