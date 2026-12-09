/**
 * D8687 (#8687): the Email me a sign-in link step waits for the verification check, says who has to act, and
 * recovers when the check stalls. Canvas EML-00 to EML-11; owner answers D8687-p2 (Q1 A, Q2 A).
 *
 * WHAT RUNS. Chromium on the built SPA that `server.ts` serves, on the desktop card at 1440×900 and the phone sheet at
 * 390×844 (the Pixel 7 descriptor resized, Chromium, not a real device).
 *
 * WHAT IS MOCKED. `window.turnstile` is a stand-in whose callbacks this file fires on cue (`fire`). It is not Cloudflare,
 * so these runs prove how the page reads each callback, never that Cloudflare sends them in this order. The live run
 * with Cloudflare's test site keys is not this file: this suite blocks every host but 127.0.0.1. `/api/auth/magic/start`
 * is answered here and counted, so "one press, one request" is the count of those requests.
 *
 *   npm run build                      (repo root)
 *   cd frontend && npx playwright test -c tests/visual/playwright.config.mjs email_link_readiness_8687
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
const EMAIL = 'synthetic.8687@example.test';

test.afterEach(async ({ page }) => {
  if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' });
});

/** The page's network and a Turnstile stand-in. `turnstile: false` leaves the script missing, as a blocker would. */
async function wire(page, { turnstile = true } = {}) {
  const sends = [];
  await page.addInitScript(({ consentVersion, turnstile }) => {
    try {
      localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version: consentVersion, decided: true, updatedAt: '2026-12-09T00:00:00Z', categories: { essential: true } }));
    } catch { /* storage off: the first check fails loudly */ }
    if (!turnstile) return;
    window.__ts = { renders: 0, cfg: null };
    window.turnstile = {
      render(el, cfg) { window.__ts.renders += 1; window.__ts.cfg = cfg; el.dataset.fixtureRendered = String(window.__ts.renders); return `w${window.__ts.renders}`; },
      remove() {},
      reset() {},
    };
  }, { consentVersion: CONSENT_VERSION, turnstile });
  await page.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort('blockedbyclient'));
  const json = (route, status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  await page.route('**/api/auth/apple/config', (route) => json(route, 200, { configured: false }));
  await page.route('**/api/auth/google/config*', (route) => json(route, 200, {}));
  await page.route('**/api/auth/magic/start', (route) => { sends.push(route.request().postDataJSON()); return json(route, 200, { ok: true }); });
  return { sends };
}

/** Fire one Turnstile callback, as Cloudflare would. */
const fire = (page, name, arg) => page.evaluate(([n, a]) => window.__ts.cfg[n](a), [name, arg]);

const surface = (page) => page.getByTestId('signin-surface');
const heading = (page) => surface(page).getByRole('heading', { level: 1 });
const send = (page) => surface(page).getByRole('button', { name: 'Send sign-in link' });
const polite = (page) => surface(page).locator('.signin-sr[role="status"][aria-live="polite"]');
const line = (page) => surface(page).locator('#signin-readiness');
/**
 * A press on Send while it is off. Playwright treats aria-disabled as disabled and would wait for it to turn on, but a
 * person can still reach and press it, which is the point of aria-disabled (Q1 A): focus it and press Enter.
 */
async function pressOff(page) {
  await send(page).focus();
  await page.keyboard.press('Enter');
}

async function openLink(page) {
  await page.goto('/login?step=link');
  await expect(heading(page)).toHaveText('Email me a sign-in link');
  await surface(page).getByLabel('Email', { exact: true }).fill(EMAIL);
}

for (const layout of LAYOUTS) {
  test.describe(layout.id, () => {
    test.use(layout.use);

    test('checking: Send is off but focusable, described by the line; an early press sends nothing and says why', async ({ page }) => {
      const { sends } = await wire(page);
      await openLink(page);
      await expect(line(page)).toHaveText('Checking · An automatic check is running. Nothing for you to do.');
      await expect(send(page)).toHaveAttribute('aria-disabled', 'true');
      await expect(send(page)).not.toHaveAttribute('disabled', /.*/);
      await send(page).focus();
      await expect(send(page), 'Send stays in the tab order while off').toBeFocused();
      await expect(send(page)).toHaveAccessibleDescription(/Checking · An automatic check is running/);
      // Fast submission: Enter in the field, then a press, before the token.
      await surface(page).getByLabel('Email', { exact: true }).press('Enter');
      await pressOff(page);
      await expect(polite(page)).toHaveText('Still checking this browser. You can send in a moment.');
      await expect(line(page)).toHaveText('Checking · Still checking this browser. You can send in a moment.');
      await expect(surface(page)).not.toContainText(/complete the verification challenge/i);
      expect(sends).toEqual([]);
      // The check passes: Send turns on where it is, and because the visitor tried, it is announced.
      await fire(page, 'callback', 'synthetic-token');
      await expect(line(page)).toHaveText('Ready · Check passed. You can send the link.');
      await expect(send(page)).not.toHaveAttribute('aria-disabled', 'true');
      await expect(polite(page)).toHaveText('Ready. You can send the sign-in link.');
      // One press, one request; the busy button ignores a second press.
      await send(page).click();
      await expect(heading(page)).toHaveText('Check your email');
      await expect(heading(page)).toBeFocused();
      expect(sends).toEqual([{ email: EMAIL }]);
    });

    test('a quick pass with no early press is silent; a double press still sends once', async ({ page }) => {
      const { sends } = await wire(page);
      await openLink(page);
      await fire(page, 'callback', 'synthetic-token');
      await expect(line(page)).toHaveText('Ready · Check passed. You can send the link.');
      await expect(polite(page)).toHaveText('');
      await send(page).dblclick();
      await expect(heading(page)).toHaveText('Check your email');
      expect(sends).toEqual([{ email: EMAIL }]);
    });

    test('your turn: the challenge is a named group, a press takes focus to it, and a pass moves focus to Send', async ({ page }) => {
      const { sends } = await wire(page);
      await openLink(page);
      await fire(page, 'before-interactive-callback');
      const group = surface(page).getByRole('group', { name: 'Your turn · Cloudflare needs you to confirm you’re human.' });
      await expect(group).toBeVisible();
      await expect(send(page)).toHaveAttribute('aria-disabled', 'true');
      await pressOff(page);
      await expect(group).toBeFocused();
      await expect(polite(page)).toHaveText('Cloudflare needs you to confirm you’re human. The check is after the email field.');
      expect(sends).toEqual([]);
      await fire(page, 'after-interactive-callback');
      await fire(page, 'callback', 'synthetic-token');
      await expect(line(page)).toHaveText('Ready · Verified. You can send the link.');
      await expect(send(page)).toBeFocused();
      await expect(polite(page)).toHaveText('Verified. You can send the link.');
      await page.keyboard.press('Enter');
      await expect(heading(page)).toHaveText('Check your email');
      expect(sends).toEqual([{ email: EMAIL }]);
    });

    test('a widget error is Unavailable: the link stays gated, the address is kept, and Try the check again recovers', async ({ page }) => {
      const { sends } = await wire(page);
      await openLink(page);
      await fire(page, 'error-callback', '300030');
      await expect(surface(page).getByRole('alert')).toHaveText('The automatic check didn’t finish. Try it again, or use a different method.');
      await expect(surface(page).getByRole('alert')).toHaveCount(1);
      await expect(line(page)).toContainText('Unavailable · The automatic check didn’t finish. This isn’t something you did.');
      await expect(surface(page).getByRole('button', { name: 'Use a different method' })).toHaveCount(1);
      await expect(send(page)).toHaveAttribute('aria-disabled', 'true');
      await pressOff(page);
      const retry = surface(page).getByRole('button', { name: 'Try the check again' });
      await expect(retry).toBeFocused();
      expect(sends, 'a failed check never falls through to a send (Q2 A)').toEqual([]);
      await retry.click();
      await expect.poll(() => page.evaluate(() => window.__ts.renders)).toBe(2);
      await expect(send(page)).toBeFocused();
      await expect(polite(page)).toHaveText('Checking again.');
      await expect(line(page)).toHaveText('Checking · An automatic check is running. Nothing for you to do.');
      await expect(surface(page).getByLabel('Email', { exact: true })).toHaveValue(EMAIL);
      await fire(page, 'callback', 'synthetic-token');
      await send(page).click();
      await expect(heading(page)).toHaveText('Check your email');
      expect(sends).toEqual([{ email: EMAIL }]);
    });

    test('a check with no answer for 15 s is Unavailable, not an endless wait', async ({ page }) => {
      await page.clock.install();
      const { sends } = await wire(page);
      await openLink(page);
      await page.clock.runFor(14_000);
      await expect(line(page)).toHaveText('Checking · An automatic check is running. Nothing for you to do.');
      await page.clock.runFor(1_500);
      await expect(surface(page).getByRole('alert')).toHaveText('The automatic check didn’t finish. Try it again, or use a different method.');
      await expect(send(page)).toHaveAttribute('aria-disabled', 'true');
      expect(sends).toEqual([]);
    });

    test('an expired token turns Send off until the check renews, and says so', async ({ page }) => {
      const { sends } = await wire(page);
      await openLink(page);
      await fire(page, 'callback', 'synthetic-token');
      await expect(send(page)).not.toHaveAttribute('aria-disabled', 'true');
      await fire(page, 'expired-callback');
      await expect(line(page)).toHaveText('Checking again · The last check expired after 5 minutes. Nothing for you to do.');
      await expect(polite(page)).toHaveText('The check expired, so it is running again.');
      await expect(send(page)).toHaveAttribute('aria-disabled', 'true');
      await pressOff(page);
      await expect(polite(page)).toHaveText('Still checking this browser. You can send in a moment.');
      expect(sends).toEqual([]);
      await fire(page, 'callback', 'synthetic-token-2');
      await send(page).click();
      await expect(heading(page)).toHaveText('Check your email');
      expect(sends).toEqual([{ email: EMAIL }]);
    });

    test('a script that never loads keeps main’s rule: Send stays on, and the link is the recovery path', async ({ page }) => {
      await page.clock.install();
      const { sends } = await wire(page, { turnstile: false });
      await openLink(page);
      await page.clock.runFor(11_000);
      await expect(surface(page).getByText('Human verification couldn’t load. You can still send a sign-in link.')).toBeVisible();
      await expect(send(page)).not.toHaveAttribute('aria-disabled', 'true');
      await send(page).click();
      await expect(heading(page)).toHaveText('Check your email');
      expect(sends).toEqual([{ email: EMAIL }]);
    });

    test('slow verification: a pass after more than 3 s is announced, though nobody pressed Send (EML-03)', async ({ page }) => {
      await page.clock.install();
      const { sends } = await wire(page);
      await openLink(page);
      await page.clock.runFor(4_000);
      await fire(page, 'callback', 'synthetic-token');
      await expect(polite(page)).toHaveText('Ready. You can send the sign-in link.');
      await expect(send(page)).not.toHaveAttribute('aria-disabled', 'true');
      expect(sends).toEqual([]);
    });

    for (const callback of ['timeout-callback', 'unsupported-callback']) {
      test(`${callback} is Unavailable, as an error is, and the link stays gated (Q2 A)`, async ({ page }) => {
        const { sends } = await wire(page);
        await openLink(page);
        await fire(page, callback);
        await expect(surface(page).getByRole('alert')).toHaveText('The automatic check didn’t finish. Try it again, or use a different method.');
        await expect(send(page)).toHaveAttribute('aria-disabled', 'true');
        await pressOff(page);
        await expect(surface(page).getByRole('button', { name: 'Try the check again' })).toBeFocused();
        expect(sends).toEqual([]);
      });
    }

    test('recovery after a stall: Try the check again renders a fresh widget, and its pass sends exactly once', async ({ page }) => {
      await page.clock.install();
      const { sends } = await wire(page);
      await openLink(page);
      await page.clock.runFor(15_500);
      await expect(surface(page).getByRole('alert')).toHaveCount(1);
      await surface(page).getByRole('button', { name: 'Try the check again' }).click();
      await expect.poll(() => page.evaluate(() => window.__ts.renders)).toBe(2);
      await expect(surface(page).getByRole('alert')).toHaveCount(0);
      // The fresh check gets its own 15 s: it is not Unavailable at once.
      await page.clock.runFor(10_000);
      await expect(line(page)).toHaveText('Checking · An automatic check is running. Nothing for you to do.');
      await fire(page, 'callback', 'synthetic-token');
      await send(page).click();
      await expect(heading(page)).toHaveText('Check your email');
      expect(sends).toEqual([{ email: EMAIL }]);
    });

    test('an error while it is your turn is Unavailable, and a retry returns to an automatic check', async ({ page }) => {
      const { sends } = await wire(page);
      await openLink(page);
      await fire(page, 'before-interactive-callback');
      await expect(surface(page).getByRole('group', { name: /Your turn/ })).toBeVisible();
      await fire(page, 'error-callback', '600010');
      await expect(surface(page).getByRole('group', { name: /Your turn/ })).toHaveCount(0);
      await expect(surface(page).getByRole('alert')).toHaveCount(1);
      await surface(page).getByRole('button', { name: 'Try the check again' }).click();
      await expect(line(page)).toHaveText('Checking · An automatic check is running. Nothing for you to do.');
      await fire(page, 'callback', 'synthetic-token');
      await send(page).click();
      expect(sends).toEqual([{ email: EMAIL }]);
    });

    test('the code step shares the gate: an early Sign in sends nothing, and the passed check sends the token', async ({ page }) => {
      const { sends } = await wire(page);
      const logins = [];
      await page.route('**/api/auth/login', (route) => { logins.push(route.request().postDataJSON()); return route.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"Invalid TOTP code"}' }); });
      await page.goto('/login?step=code');
      await expect(heading(page)).toHaveText('Use an authenticator code');
      await surface(page).getByLabel('Email', { exact: true }).fill(EMAIL);
      await surface(page).getByLabel('6-digit code').fill('482913');
      const signIn = surface(page).getByRole('button', { name: 'Sign in' });
      await expect(signIn).toHaveAttribute('aria-disabled', 'true');
      await signIn.focus();
      await page.keyboard.press('Enter');
      await expect(polite(page)).toHaveText('Still checking this browser. You can send in a moment.');
      expect(logins).toEqual([]);
      await fire(page, 'callback', 'synthetic-token');
      await signIn.click();
      await expect.poll(() => logins.length).toBe(1);
      expect(logins[0]).toMatchObject({ email: EMAIL, totp_code: '482913', turnstileToken: 'synthetic-token' });
      // A refused code remounts the single-use widget and gates Sign in again until the new token.
      await expect.poll(() => page.evaluate(() => window.__ts.renders)).toBe(2);
      await expect(signIn).toHaveAttribute('aria-disabled', 'true');
      expect(sends).toEqual([]);
    });

    test('no page is wider than the viewport in any state', async ({ page }) => {
      await wire(page);
      await openLink(page);
      const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
      expect(await fits()).toBe(true);
      await fire(page, 'before-interactive-callback');
      expect(await fits()).toBe(true);
      await fire(page, 'error-callback', '300030');
      await expect(surface(page).getByRole('alert')).toHaveCount(1);
      expect(await fits()).toBe(true);
    });
  });
}
