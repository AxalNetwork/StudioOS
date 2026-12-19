/**
 * D8687 (#8687): an early, repeated or recovered press on Email me a sign-in link delivers exactly one message, counted
 * where the Worker puts it: the visual server's outbox (D8529), not a stubbed `/api/auth/magic/start`.
 *
 * WHAT RUNS. Chromium on the built SPA at 1440×900 and 390×844. `/api/auth/magic/start` is the Worker's own route
 * (`server.ts` mounts it over a local SQLite D1, with no rate limits), so the token row, the send log and the mailer
 * all run; the message lands in `/__visual/outbox` and no email leaves.
 *
 * WHAT IS MOCKED. `window.turnstile` is a stand-in whose callbacks this file fires on cue, as in
 * `email_link_readiness_8687.spec.mjs`. It proves how the page reads each callback, never that Cloudflare sends them in
 * this order: the run with Cloudflare's test site keys is a separate, preview-side check (D8687-p3).
 *
 *   npm run build                      (repo root)
 *   cd frontend && npx playwright test -c tests/visual/playwright.config.mjs email_readiness_outbox_8687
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

test.afterEach(async ({ page }) => {
  if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' });
});

/** Consent decided and a held Turnstile stand-in; requests to `/api/auth/magic/start` are counted, never answered here. */
async function wire(page) {
  const starts = [];
  await page.addInitScript((consentVersion) => {
    try {
      localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version: consentVersion, decided: true, updatedAt: '2026-12-14T00:00:00Z', categories: { essential: true } }));
    } catch { /* storage off: the first check fails loudly */ }
    window.__ts = { renders: 0, cfg: null };
    window.turnstile = {
      render(el, cfg) { window.__ts.renders += 1; window.__ts.cfg = cfg; return `w${window.__ts.renders}`; },
      remove() {},
      reset() {},
    };
  }, CONSENT_VERSION);
  await page.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort('blockedbyclient'));
  page.on('request', (req) => { if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/auth/magic/start') starts.push(req.postDataJSON()); });
  return { starts };
}

const fire = (page, name, arg) => page.evaluate(([n, a]) => window.__ts.cfg[n](a), [name, arg]);
const surface = (page) => page.getByTestId('signin-surface');
const heading = (page) => surface(page).getByRole('heading', { level: 1 });
const send = (page) => surface(page).getByRole('button', { name: 'Send sign-in link' });
const line = (page) => surface(page).locator('#signin-readiness');
const outbox = async (request, email) => (await (await request.get(`/__visual/outbox?to=${encodeURIComponent(email)}`)).json())
  .filter((m) => m.to.toLowerCase() === email);
/** A press on Send while it is `aria-disabled`: focus it and press Enter, as a person can. */
async function pressOff(page) {
  await send(page).focus();
  await page.keyboard.press('Enter');
}

let n = 0;
for (const layout of LAYOUTS) {
  test.describe(layout.id, () => {
    test.use(layout.use);

    test('fast submission: presses before the check send nothing to the Worker, and the pass sends one message', async ({ page, request }) => {
      const email = `outbox.fast.${layout.id}.${++n}@example.test`;
      const { starts } = await wire(page);
      await page.goto('/login?step=link');
      await expect(heading(page)).toHaveText('Email me a sign-in link');
      await surface(page).getByLabel('Email', { exact: true }).fill(email);
      await expect(line(page)).toHaveText(/^Checking · /);
      // Enter in the field and two presses on Send, all before the token.
      await surface(page).getByLabel('Email', { exact: true }).press('Enter');
      await pressOff(page);
      await pressOff(page);
      await expect(line(page)).toHaveText('Checking · Still checking this browser. You can send in a moment.');
      expect(starts, 'no request reached the Worker before the check passed').toEqual([]);
      expect(await outbox(request, email)).toEqual([]);
      await fire(page, 'callback', 'synthetic-token');
      await expect(send(page)).not.toHaveAttribute('aria-disabled', 'true');
      await send(page).click();
      await expect(heading(page)).toHaveText('Check your email');
      expect(starts.map((s) => s.email)).toEqual([email]);
      await expect.poll(async () => (await outbox(request, email)).length).toBe(1);
    });

    test('repeated submission: a double press once the check passes delivers one message', async ({ page, request }) => {
      const email = `outbox.double.${layout.id}.${++n}@example.test`;
      const { starts } = await wire(page);
      await page.goto('/login?step=link');
      await surface(page).getByLabel('Email', { exact: true }).fill(email);
      await fire(page, 'callback', 'synthetic-token');
      await expect(line(page)).toHaveText('Ready · Check passed. You can send the link.');
      await send(page).dblclick();
      await expect(heading(page)).toHaveText('Check your email');
      expect(starts.map((s) => s.email)).toEqual([email]);
      await expect.poll(async () => (await outbox(request, email)).length).toBe(1);
      // Settled: nothing more arrives after the step has moved on.
      await page.waitForTimeout(300);
      expect(await outbox(request, email)).toHaveLength(1);
    });

    test('recovery: a failed check keeps the address, sends nothing, and the retried pass delivers one message', async ({ page, request }) => {
      const email = `outbox.retry.${layout.id}.${++n}@example.test`;
      const { starts } = await wire(page);
      await page.goto('/login?step=link');
      await surface(page).getByLabel('Email', { exact: true }).fill(email);
      await fire(page, 'error-callback', '300030');
      await expect(line(page)).toHaveText(/^Unavailable · /);
      await pressOff(page);
      expect(starts).toEqual([]);
      await surface(page).getByRole('button', { name: 'Try the check again' }).click();
      await expect(surface(page).getByLabel('Email', { exact: true })).toHaveValue(email);
      await expect.poll(() => page.evaluate(() => window.__ts.renders)).toBe(2);
      await fire(page, 'callback', 'synthetic-token-2');
      await send(page).click();
      await expect(heading(page)).toHaveText('Check your email');
      expect(starts.map((s) => s.email)).toEqual([email]);
      await expect.poll(async () => (await outbox(request, email)).length).toBe(1);
    });
  });
}
