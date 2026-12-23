/**
 * #8537 (D8537): the public journey in a real browser, at 1440 and at 390 px — a new visitor from the landing page to
 * a plan and back to it after signing up, a signed-out founder from a shared Grow action through sign-in and back to
 * that action, and a founder whose session ended getting back in by the email link to the page they were on.
 *
 * On every page the journey opens: nothing is wider than the window, axe finds no serious or critical WCAG 2.0/2.1
 * A or AA violation (as `axe-top-routes.spec.js` gates), and where the page moves focus or shows an error it is
 * checked: the sign-in steps put focus on their heading, a refused field is `aria-invalid` and names its message with
 * `aria-describedby`, the message is `role="alert"` text, and one failed read (one request answered 503) leaves a
 * readable error with a retry that works, never a blank page.
 *
 * NO PREVIEW, NO ACCOUNT, NO EMAIL. `startLocalWorker()` (`_helpers.js`) serves the built SPA and answers the email-link
 * sign-in as `cloudflare-worker/src/routes/auth.ts` does, with the link written to its in-memory outbox; the spec reads
 * the link there and opens it, as the person would from their inbox. Its accounts and every other answer are invented
 * fixtures; off-origin requests are aborted. Nothing here runs against production.
 *
 * #9175 (D9175) adds one block at the end: a first visit to /login at 390 with no consent stored, where the cookie
 * banner and the sign-in sheet must both stay usable (hit targets, Tab order, reserved space).
 *
 * Both D8537 gaps now run as tests: focus on arrival at the public pages (G1, #10245, D10245), and Account recovery
 * by email returning to the page the person started from (G2, #10246, D10246).
 * `frontend/test/e2e_skip_allowlist_10245.test.mjs` fails on any skip under frontend/tests/ it does not list.
 *
 *   npm run build                                   (repo root)
 *   cd frontend && npx --no-install playwright test -c playwright.config.js tests/e2e/public_journey.spec.js --trace off
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { checkAxeExceptions, publicJourneyExceptions } from './_axe-exceptions.js';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';
import { MAGIC_LANDING, controlledBrowser, startLocalWorker } from './_helpers.js';

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const usd = (unit_amount) => ({ unit_amount, currency: 'usd', allowance_microusd: 1_000_000 });
const price = (unit_amount, interval) => ({ ...usd(unit_amount), interval, interval_count: 1 });
/** The public catalogue, with synthetic prices on the two paid Founder plans. */
const CATALOGUE = {
  plans: [
    { family: 'founder', licence_key: 'founder:free', free: true, prices: [] },
    { family: 'founder', licence_key: 'founder:growth', catalogue: { key: 'founder:growth' }, product_id: 'prod_synthetic_growth', prices: [price(5000, 'month'), price(48000, 'year')], monthly: usd(5000), yearly: usd(48000) },
    { family: 'founder', licence_key: 'founder:studio', catalogue: { key: 'founder:studio' }, product_id: 'prod_synthetic_studio', prices: [price(10000, 'month')], monthly: usd(10000) },
  ],
  packs: [],
};
const VENTURE = { id: 8537, uid: 'p8537', name: 'Synthetic Venture', role: 'owner', is_owner: true };
const answers = ({ path, user }) => {
  if (path === '/api/public/plans-and-packs') return { json: CATALOGUE };
  if (path === '/api/projects' && user?.role === 'founder') return { json: [VENTURE] };
  return null;
};

const kept = (page) => page.evaluate(() => { try { return JSON.parse(localStorage.getItem('gvpn:next') || 'null')?.path ?? null; } catch { return null; } });
const pathOf = (page) => { const u = new URL(page.url()); return u.pathname; };
/** D10246: the Account recovery page's email layer, as the person uses it: their email, their options, the link. */
async function recoverByEmail(page, email) {
  await page.locator('#recover-email').fill(email);
  await page.getByRole('button', { name: 'See my options' }).click();
  await page.getByRole('button', { name: /Email me a link/ }).click();
  await page.getByRole('button', { name: 'Email me a sign-in link' }).click();
  await expect(page.getByText(/a sign-in link is on the way/)).toBeVisible({ timeout: 15_000 });
}

/**
 * No sideways scroll, and every serious or critical axe finding is accounted for.
 * The D8537 findings were fixed at their source in #10331, so the journey lists are empty
 * and any serious or critical finding fails the page.
 */
async function pageHolds(page, where, checkFindings = (findings) => findings) {
  const wider = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(wider, `${where}: the page is ${wider}px wider than the window`).toBeLessThanOrEqual(0);
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const findings = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .flatMap((v) => v.nodes.map(({ target }) => ({ rule: v.id, impact: v.impact, where, target })));
  expect(checkFindings(findings), `${where}: unexpected axe findings`).toEqual([]);
}

function auditJourney(page, exceptions) {
  const today = new Date().toISOString().slice(0, 10);
  const findings = [];
  const report = () => checkAxeExceptions(exceptions, findings, today);
  expect(report().expired, 'expired axe exceptions').toEqual([]);
  return {
    pageHolds: (where) => pageHolds(page, where, (current) => {
      findings.push(...current);
      return report().unexpected;
    }),
    complete: () => expect(report().unused, 'unused axe exceptions').toEqual([]),
  };
}

/** A refused field: its message is alert text, and the field is invalid and names it. */
async function refused(page, label, errorId, text) {
  const field = page.getByLabel(label, { exact: true });
  await expect(page.locator(`#${errorId}`)).toHaveText(text);
  await expect(page.locator(`#${errorId}`)).toHaveAttribute('role', 'alert');
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  expect((await field.getAttribute('aria-describedby') || '').split(/\s+/)).toContain(errorId);
}

/**
 * A read that fails: requests to `glob` answer 503 until `end()` (or only the first one, with `once`). A page may ask
 * for the same read from more than one component, so "one failed read" is the read, not one HTTP request.
 */
async function outage(page, glob, { once = false } = {}) {
  const state = { refused: 0, on: true, end() { state.on = false; } };
  await page.route(glob, async (route) => {
    if (!state.on) return route.fallback();
    state.refused += 1;
    if (once) state.on = false;
    return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"Synthetic outage"}' });
  });
  return state;
}

/** The sign-in page's email-link steps, from its first step; returns once the link is in the outbox. */
async function emailLinkSignIn(page, worker, email, { auditPage } = {}) {
  await page.getByRole('button', { name: 'Continue with Email', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in with email' })).toBeFocused();
  if (auditPage) await auditPage('sign-in: choose a method');
  await page.locator('#signin-method-link').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Email me a sign-in link' })).toBeFocused();
  if (auditPage) {
    await auditPage('sign-in: the link form');
    await page.getByRole('button', { name: 'Send sign-in link', exact: true }).click();
    await refused(page, 'Email', 'login-error', 'Enter your email.');
    await page.getByLabel('Email', { exact: true }).fill('not-an-address');
    await page.getByLabel('Email', { exact: true }).press('Enter');
    await refused(page, 'Email', 'login-error', 'Enter a valid email address (e.g. you@example.com).');
    await auditPage('sign-in: a refused address');
    // One failed send: the reason is read out, and the same button sends again.
    const down = await outage(page, '**/api/auth/magic/start', { once: true });
    await page.getByLabel('Email', { exact: true }).fill(email);
    await page.getByRole('button', { name: 'Send sign-in link', exact: true }).click();
    await expect(page.getByRole('alert')).toContainText('Synthetic outage');
    expect(down.refused).toBe(1);
    expect(worker.outbox).toEqual([]);
  } else {
    await page.getByLabel('Email', { exact: true }).fill(email);
  }
  await page.getByRole('button', { name: 'Send sign-in link', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Check your email' })).toBeFocused();
  await expect(page.getByText(`Sign-in link sent to ${email}.`, { exact: true })).toBeVisible();
  if (auditPage) await auditPage('sign-in: check your email');
  return worker.linkFor(email);
}

test('the local Worker lands the email link where auth.ts does', () => {
  // The harness copies two facts from the Worker; if the Worker moves either, the journeys below test the wrong thing.
  const auth = readFileSync(fileURLToPath(new URL('../../../cloudflare-worker/src/routes/auth.ts', import.meta.url)), 'utf8');
  expect(auth).toContain("const landing = newSignup ? '/onboarding/chat' : '/dashboard';");
  expect(auth).toContain('return c.redirect(`${base}${landing}?magic=ok`, 302);');
  expect(MAGIC_LANDING).toEqual({ signup: '/onboarding/chat?magic=ok', signin: '/dashboard?magic=ok' });
});

for (const [width, height, label] of [[1440, 900, 'desktop'], [390, 844, 'phone']]) {
  test.describe(`${label} (${width}px)`, () => {
    // Reduced motion: the landing page fades its sections in, and axe reads a half-faded colour as a contrast failure.
    test.use({ viewport: { width, height }, reducedMotion: 'reduce' });
    test.setTimeout(90_000);
    let worker;
    test.beforeEach(async ({ context }) => {
      worker = await startLocalWorker({ handle: answers });
      await controlledBrowser(context, worker.origin, CONSENT_VERSION);
    });
    test.afterEach(async ({ page }) => {
      if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' });
      await worker?.close();
    });

    test('landing → Pricing → a plan → sign-up by the email link → back on that plan\'s checkout', async ({ page }) => {
      const audit = auditJourney(page, publicJourneyExceptions[width].checkout);
      const email = `visitor.${width}@example.test`;
      await page.goto(`${worker.origin}/`);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await audit.pageHolds('landing');

      // The landing page links Pricing through the Founders page (its plans band and "See the token packs").
      await page.getByRole('link', { name: 'Founders', exact: true }).first().click();
      await expect(page).toHaveURL(/\/for-founders$/);
      await audit.pageHolds('Founders');

      const down = await outage(page, '**/api/public/plans-and-packs');
      await page.getByRole('link', { name: 'See the token packs', exact: true }).click();
      await expect(page).toHaveURL(/\/pricing\?for=models/);
      await expect(page.getByRole('heading', { level: 1, name: 'Pricing' })).toBeVisible();
      await page.getByRole('tab', { name: 'Founder', exact: true }).click();
      // One failed catalogue read: said in words, with a Try again that reads it.
      await expect(page.getByRole('alert').filter({ hasText: 'Prices unavailable. Try again.' })).toBeVisible();
      expect(down.refused).toBeGreaterThan(0);
      await audit.pageHolds('Pricing, catalogue unreadable');
      down.end();
      await page.getByRole('alert').filter({ hasText: 'Prices unavailable' }).getByRole('button', { name: 'Try again' }).click();
      const growth = page.locator('a[href*="plan=founder%3Agrowth"]').first();
      await expect(growth).toBeVisible();
      await audit.pageHolds('Pricing');

      await growth.click();
      await expect(page).toHaveURL(/\/register\?/);
      const next = new URL(page.url()).searchParams.get('next');
      expect(next).toBe('/pricing?for=founder&checkout=founder%3Agrowth&interval=monthly&seen=5000');
      await expect(page.getByRole('heading', { name: 'Create your account to get Validate + Build' })).toBeVisible();
      await audit.pageHolds('Register');
      const send = page.getByRole('button', { name: 'Email me a link to create my account', exact: true });
      await send.click();
      await refused(page, 'Full Name', 'register-error', 'Please enter your full name');
      await page.getByLabel('Full Name', { exact: true }).fill('Synthetic Visitor');
      await page.getByLabel('Email', { exact: true }).fill('not-an-address');
      await send.click();
      await refused(page, 'Email', 'register-error', 'Please enter a valid email address (e.g. you@example.com)');
      await audit.pageHolds('Register, a refused field');
      expect(worker.requests.filter((r) => r.path === '/api/auth/register' || r.path === '/api/auth/magic/start')).toEqual([]);

      await page.getByLabel('Email', { exact: true }).fill(email);
      await send.click();
      await expect.poll(() => worker.outbox.length).toBe(1);
      expect(worker.outbox[0]).toMatchObject({ to: email, purpose: 'signup' });
      expect(await kept(page), 'the plan\'s return is kept through the email round trip').toBe(next);
      await audit.pageHolds('Register, link sent');

      // The inbox: the link, opened in the same browser. auth.ts 302s to /dashboard?magic=ok with the cookie only.
      await page.goto(worker.linkFor(email));
      await expect(page).toHaveURL(/\/pricing\?for=founder/, { timeout: 15_000 });
      const sheet = page.getByRole('dialog');
      await expect(sheet).toBeVisible({ timeout: 15_000 });
      await expect(sheet).toContainText('Validate + Build');
      // The sheet is open and the ask is spent; the interval it opened on stays in the address (#8717).
      await expect(page).toHaveURL(/\/pricing\?for=founder&interval=monthly$/);
      expect(await kept(page), 'the return is spent once').toBeNull();
      expect(worker.account(email)?.role).toBe('exploring');
      await audit.pageHolds('Pricing, the chosen plan\'s checkout');
      audit.complete();
    });

    test('landing → a Grow action → sign-in by the email link → back on that action', async ({ page }) => {
      const audit = auditJourney(page, publicJourneyExceptions[width].grow);
      const email = `founder.${width}@example.test`;
      worker.addAccount({ email, name: 'Synthetic Founder', role: 'founder' });
      await page.goto(`${worker.origin}/`);
      await audit.pageHolds('landing');

      // "Share an update", Grow's gated action, opened from a shared link while signed out.
      await page.goto(`${worker.origin}/grow/update`);
      await expect(page).toHaveURL(/\/login\?next=%2Fgrow%2Fupdate$/);
      await expect(page.getByRole('heading', { level: 1, name: 'Sign in to continue to Grow' })).toBeVisible();
      await audit.pageHolds('sign-in for Grow');
      const link = await emailLinkSignIn(page, worker, email, { auditPage: audit.pageHolds });
      expect(await kept(page)).toBe('/grow/update');

      await page.goto(link);
      await expect.poll(() => pathOf(page), { timeout: 15_000 }).toBe('/grow/update');
      await expect(page.getByRole('heading', { name: 'Share an update' }).first()).toBeVisible({ timeout: 15_000 });
      expect(await kept(page)).toBeNull();
      await audit.pageHolds('Grow, Share an update');

      // The action's own read (the venture's update context, read on Next) fails once: said in words, and Next again reads it.
      const down = await outage(page, '**/api/portfolio-updates/share/context*', { once: true });
      await page.getByRole('button', { name: 'Next', exact: true }).click();
      await expect(page.getByRole('alert').filter({ hasText: 'Synthetic outage' })).toBeVisible();
      await expect(page.getByText('Step 1 of 6', { exact: true })).toBeVisible();
      expect(down.refused).toBe(1);
      await audit.pageHolds('Grow, Share an update, one read refused');
      await page.getByRole('button', { name: 'Next', exact: true }).click();
      await expect(page.getByText('Step 2 of 6', { exact: true })).toBeVisible();
      await expect(page.getByRole('alert').filter({ hasText: 'Synthetic outage' })).toHaveCount(0);
      await audit.pageHolds('Grow, Share an update, step 2');
      audit.complete();
    });

    test('a session that ended → the email link → signed in again on the page the person was on', async ({ page }) => {
      const audit = auditJourney(page, publicJourneyExceptions[width].recovery);
      const email = `returning.${width}@example.test`;
      worker.addAccount({ email, name: 'Synthetic Founder', role: 'founder' });
      await page.goto(`${worker.origin}/login?next=${encodeURIComponent('/grow/update')}`);
      await page.goto(await emailLinkSignIn(page, worker, email));
      await expect(page.getByRole('heading', { name: 'Share an update' }).first()).toBeVisible({ timeout: 15_000 });

      // The session ends on the server (an expiry, a sign-out elsewhere); the next read finds out.
      worker.endSessions(email);
      await page.reload();
      await expect(page).toHaveURL(/\/login\?next=%2Fgrow%2Fupdate(%3Fproject_id%3D8537)?&ended=1$/, { timeout: 15_000 });
      // D8793: the notice leads with its own label, so the state never rests on colour alone.
      await expect(page.getByTestId('login-session-ended')).toHaveText('Session ended · Your session ended. Sign in again to go back to Grow.');
      await audit.pageHolds('sign-in after the session ended');
      // The way back in when the person cannot sign in another way: the email link, read from the outbox.
      const link = await emailLinkSignIn(page, worker, email);
      expect(worker.outbox.filter((m) => m.to === email)).toHaveLength(2);
      await page.goto(link);
      await expect.poll(() => pathOf(page), { timeout: 15_000 }).toBe('/grow/update');
      await expect(page.getByRole('heading', { name: 'Share an update' }).first()).toBeVisible({ timeout: 15_000 });
      await audit.pageHolds('Grow, after recovery');
      audit.complete();
    });

    // #10245 (D10245): G1 is built. Arriving at a public page — by a full load and by an in-app link — puts focus on
    // its main heading (`tabindex="-1"`) or its first field, so a screen reader starts at the page, not at <body>.
    test('arriving at a public page moves focus to its main heading or first field (D8537 G1, #10245)', async ({ page }) => {
      const onHeadingOrField = () => page.evaluate(() => document.activeElement?.matches('h1, input, select, textarea') ?? false);
      // Each path, and a public page with an in-app link to it (the link a visitor would follow).
      const ARRIVALS = [
        { path: '/', from: '/for-founders' },
        { path: '/for-founders', from: '/' },
        { path: '/pricing?for=founder', from: '/for-founders' },
        { path: '/register?lane=founder', from: '/for-founders' },
      ];
      for (const { path, from } of ARRIVALS) {
        await page.goto(`${worker.origin}${path}`);
        await expect.poll(onHeadingOrField, { message: `${path}: after a full load` }).toBe(true);

        const pathname = new URL(path, worker.origin).pathname;
        await page.goto(`${worker.origin}${from}`);
        await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
        const link = page.locator(`a[href="${pathname}"], a[href^="${pathname}?"]`).filter({ visible: true }).first();
        await link.click();
        await expect.poll(() => pathOf(page), { message: `${path}: the in-app link from ${from}` }).toBe(pathname);
        await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
        await expect.poll(onHeadingOrField, { message: `${path}: after the in-app link from ${from}` }).toBe(true);
      }
    });

    // D10246 (#10246, owner answer B, replaces the D8537 G2 skip): Account recovery by email returns to the page the
    // person started from when a safe local `next` was kept, otherwise to Account > Security.
    test('Account recovery by email → back on the page the person started from', async ({ page, browser }) => {
      const email = `recovering.${width}@example.test`;
      worker.addAccount({ email, name: 'Synthetic Founder', role: 'founder' });
      await page.goto(`${worker.origin}/login?next=${encodeURIComponent('/grow/update')}`);
      // The sign-in page's recovery link (under "Continue with Email") keeps the page (LoginPage.jsx `recoverHref`).
      await page.getByRole('button', { name: 'Continue with Email' }).click();
      await page.getByRole('link', { name: /Account recovery/ }).first().click();
      await expect.poll(() => new URL(page.url()).searchParams.get('next'), { timeout: 15_000 }).toBe('/grow/update');
      expect(pathOf(page)).toBe('/auth/recover');
      await recoverByEmail(page, email);
      await pageHolds(page, 'Account recovery, link sent');
      const link = worker.linkFor(email);
      expect(new URL(link).pathname).toBe('/auth/recover/email');
      expect(new URL(link).searchParams.get('next')).toBe('/grow/update');
      // The link is opened where the inbox is: a browser with nothing kept, so only the link can say where to go
      // (this tab kept `gvpn:next` from the sign-in page, which would land on the page by another route).
      const inbox = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' });
      try {
        await controlledBrowser(inbox, worker.origin, CONSENT_VERSION);
        const tab = await inbox.newPage();
        await tab.goto(link);
        await expect.poll(() => pathOf(tab), { timeout: 15_000 }).toBe('/grow/update');
        await expect(tab.getByRole('heading', { name: 'Share an update' }).first()).toBeVisible({ timeout: 15_000 });
        expect(await kept(tab)).toBe(null);
      } finally {
        await inbox.close();
      }
    });

    // Anything that is not a local path is dropped on the way, by the page and by the Worker, and recovery ends at
    // Account > Security, as it does with no `next` at all.
    for (const [name, next] of [['no next', null], ['another site', 'https://example.com/x'], ['a protocol-relative host', '//example.com/x'], ['a backslash host', '/\\example.com/x']]) {
      test(`Account recovery by email with ${name} → Account > Security`, async ({ page }) => {
        const email = `recovering.${width}.${name.replace(/\W+/g, '-')}@example.test`;
        worker.addAccount({ email, name: 'Synthetic Founder', role: 'founder' });
        await page.goto(`${worker.origin}/auth/recover${next === null ? '' : `?next=${encodeURIComponent(next)}`}`);
        await recoverByEmail(page, email);
        const start = worker.requests.find((r) => r.path === '/api/auth/recover/email/start');
        expect(start?.body).toEqual({ email });
        const link = worker.linkFor(email);
        expect(new URL(link).searchParams.has('next')).toBe(false);
        await page.goto(link);
        await expect.poll(() => pathOf(page), { timeout: 15_000 }).toBe('/account');
        expect(new URL(page.url()).hash).toBe('#security');
      });
    }
  });
}

// ── #8680 (D8680): member sign-up links across the deployed-style redirect ──────────────────────────────────────────
//
// The email link answers `/dashboard?magic=ok` (an existing account, a pre-registered member included) or
// `/onboarding/chat?magic=ok` (an address with no account) with only the httpOnly cookie set. These follow it to where
// each member is allowed to be, reload there, and read the sign-in page's reason when the link cannot be used or the
// session it made cannot be read. Desktop width only: the redirect is the same at 390, which the journeys above cover.
const SIGNUP_LANES = [
  { lane: 'founder', role: 'founder' },
  { lane: 'investor', role: 'investor' },
  { lane: 'partner', role: 'partner' },
  { lane: 'advisor', role: null }, // registerCopy.js LANE_ROLE: the advisor lane sends no role
];
const LICENCE_PICKER = { level: 1, name: 'Choose your adventure' };
const signedInAs = (page) => page.evaluate(() => { try { return JSON.parse(localStorage.getItem('user') || 'null')?.email ?? null; } catch { return null; } });
/** A link for `email` sent the way the sign-in page sends it, without walking its steps. */
async function sendLink(page, worker, email) {
  const res = await page.request.post(`${worker.origin}/api/auth/magic/start`, { data: { email } });
  expect(res.status()).toBe(202);
  return worker.linkFor(email);
}
/** The sign-in page's send-a-new-link step, already open: the way back in after a link that could not be used. */
async function sendNewLinkFromHere(page, worker, email) {
  await expect(page.getByRole('heading', { level: 1, name: 'Email me a sign-in link' })).toBeVisible();
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByRole('button', { name: 'Send sign-in link', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Check your email' })).toBeFocused();
  return worker.linkFor(email);
}

// One repeatable offline journey per member lane (#8680 with #8687): sign up from the lane's link, land on setup,
// leave, and come back through /login's email link, whose Send waits for the verification check (D8687). The
// local Worker and the stand-in Turnstile are this file's; no mailbox, no preview, no territory. The live
// mailbox run (#8680 steps 2-5) and the populated territory (#8688) stay with their owners.
test.describe('one offline journey per member lane: sign up, set up, leave, sign back in (#8680, #8687)', () => {
  test.use({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  test.setTimeout(120_000);
  let worker;
  test.beforeEach(async ({ context }) => {
    worker = await startLocalWorker({ handle: answers });
    await controlledBrowser(context, worker.origin, CONSENT_VERSION);
  });
  test.afterEach(async ({ page }) => {
    if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' });
    await worker?.close();
  });

  for (const { lane, role } of SIGNUP_LANES) {
    test(`${lane}: the lane's sign-up link, setup, and back in through the readiness-gated link, one request each`, async ({ page }) => {
      const email = `journey.${lane}@example.test`;
      const starts = () => worker.requests.filter((r) => r.path === '/api/auth/magic/start' && r.body?.email === email);
      // 1. The lane's sign-up link: one signup email, an exploring account that keeps the lane.
      await page.goto(`${worker.origin}/register?lane=${lane}`);
      await page.getByLabel('Full Name', { exact: true }).fill(`Synthetic ${lane}`);
      await page.getByLabel('Email', { exact: true }).fill(email);
      await page.getByRole('button', { name: 'Email me a link to create my account', exact: true }).click();
      await expect.poll(() => worker.outbox.filter((m) => m.to === email).length).toBe(1);
      expect(worker.outbox.find((m) => m.to === email).purpose).toBe('signup');
      expect(worker.account(email)).toMatchObject({ role: 'exploring', suggested_role: role });
      // 2. Its link, through /dashboard?magic=ok, settles on setup, signed in as this member.
      await page.goto(worker.linkFor(email));
      await expect.poll(() => pathOf(page), { timeout: 15_000 }).toBe('/onboarding');
      await expect(page.getByRole('heading', LICENCE_PICKER)).toBeVisible({ timeout: 15_000 });
      expect(await signedInAs(page)).toBe(email);
      // 3. Leave: another browser, as far as the app can tell.
      await page.evaluate(() => localStorage.removeItem('user'));
      await page.goto('about:blank');
      await page.context().clearCookies();
      // 4. Back in through /login's link step: the line says who acts, Send waits for the check, one request.
      await page.goto(`${worker.origin}/login?step=link`);
      await expect(page.getByRole('heading', { level: 1, name: 'Email me a sign-in link' })).toBeVisible();
      await expect(page.locator('#signin-readiness')).toHaveText('Ready · Check passed. You can send the link.');
      await expect(page.getByText(/complete the verification challenge/i)).toHaveCount(0);
      await page.getByLabel('Email', { exact: true }).fill(email);
      await page.getByRole('button', { name: 'Send sign-in link', exact: true }).click();
      await expect(page.getByRole('heading', { level: 1, name: 'Check your email' })).toBeFocused();
      // One request for the sign-up (sent by /register, purpose signup) and exactly one for this sign-in.
      expect(starts().map((r) => r.body?.purpose ?? 'signin')).toEqual(['signup', 'signin']);
      expect(worker.outbox.filter((m) => m.to === email).map((m) => m.purpose)).toEqual(['signup', 'signin']);
      // 5. The sign-in link lands where setup left off, and a reload keeps it.
      await page.goto(worker.linkFor(email));
      await expect.poll(() => pathOf(page), { timeout: 15_000 }).toBe('/onboarding');
      await expect(page.getByRole('heading', LICENCE_PICKER)).toBeVisible({ timeout: 15_000 });
      expect(await signedInAs(page)).toBe(email);
      await page.reload();
      await expect(page.getByRole('heading', LICENCE_PICKER)).toBeVisible({ timeout: 15_000 });
      expect(pathOf(page)).toBe('/onboarding');
    });
  }
});

test.describe('member sign-up links (#8680)', () => {
  test.use({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  test.setTimeout(90_000);
  let worker;
  test.beforeEach(async ({ context }) => {
    worker = await startLocalWorker({ handle: answers });
    await controlledBrowser(context, worker.origin, CONSENT_VERSION);
  });
  test.afterEach(async ({ page }) => {
    if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' });
    await worker?.close();
  });

  for (const { lane, role } of SIGNUP_LANES) {
    test(`a new ${lane} from the audience sign-up link → the email link → signed in on setup, and a reload keeps it`, async ({ page }) => {
      const email = `new.${lane}@example.test`;
      await page.goto(`${worker.origin}/register?lane=${lane}`);
      await page.getByLabel('Full Name', { exact: true }).fill(`Synthetic ${lane}`);
      await page.getByLabel('Email', { exact: true }).fill(email);
      await page.getByRole('button', { name: 'Email me a link to create my account', exact: true }).click();
      await expect.poll(() => worker.outbox.length).toBe(1);
      expect(worker.outbox[0]).toMatchObject({ to: email, purpose: 'signup' });
      expect(worker.account(email)).toMatchObject({ role: 'exploring', suggested_role: role });

      // The pre-registered account is an existing one to auth.ts: the link lands on /dashboard?magic=ok.
      await page.goto(worker.linkFor(email));
      await expect.poll(() => pathOf(page), { timeout: 15_000 }).toBe('/onboarding');
      await expect(page.getByRole('heading', LICENCE_PICKER)).toBeVisible({ timeout: 15_000 });
      expect(await signedInAs(page)).toBe(email);
      expect(worker.requests.some((r) => r.path === '/api/auth/me' && r.signedIn)).toBe(true);

      await page.reload();
      await expect(page.getByRole('heading', LICENCE_PICKER)).toBeVisible({ timeout: 15_000 });
      expect(pathOf(page)).toBe('/onboarding');
    });
  }

  test('a returning member pending review, in a browser that held another account → the review screen, kept on reload', async ({ page }) => {
    const other = 'other.founder@example.test';
    const email = 'pending.founder@example.test';
    worker.addAccount({ email: other, name: 'Other Founder', role: 'founder' });
    worker.addAccount({ email, name: 'Synthetic Pending', role: 'exploring', suggested_role: 'founder' });

    await page.goto(await sendLink(page, worker, other));
    await expect.poll(() => signedInAs(page), { timeout: 15_000 }).toBe(other);
    expect(pathOf(page)).not.toBe('/login');

    await page.goto(await sendLink(page, worker, email));
    await expect.poll(() => pathOf(page), { timeout: 15_000 }).toBe('/exploring');
    await expect(page.getByRole('heading', { level: 1, name: 'Welcome, Synthetic' })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('Founder · under review', { exact: true })).toBeVisible();
    await expect(page.getByText(/Membership under review/)).toBeVisible();
    expect(await signedInAs(page)).toBe(email);

    await page.reload();
    await expect(page.getByText('Founder · under review', { exact: true })).toBeVisible({ timeout: 15_000 });
    expect(pathOf(page)).toBe('/exploring');
    expect(await signedInAs(page)).toBe(email);
  });

  // Live step 4 (2026-12-03 list): step 2 repeated in a browser that holds another Axal session.
  test('a new investor from the audience sign-up link, in a browser that held another account → the new account on setup, kept on reload', async ({ page }) => {
    const other = 'held.founder@example.test';
    const email = 'new.investor.held@example.test';
    worker.addAccount({ email: other, name: 'Held Founder', role: 'founder' });
    await page.goto(await sendLink(page, worker, other));
    await expect.poll(() => signedInAs(page), { timeout: 15_000 }).toBe(other);

    await page.goto(`${worker.origin}/register?lane=investor`);
    await page.getByLabel('Full Name', { exact: true }).fill('Synthetic investor');
    await page.getByLabel('Email', { exact: true }).fill(email);
    await page.getByRole('button', { name: 'Email me a link to create my account', exact: true }).click();
    await expect.poll(() => worker.outbox.filter((m) => m.to === email).length).toBe(1);
    expect(worker.account(email)).toMatchObject({ role: 'exploring', suggested_role: 'investor' });

    await page.goto(worker.linkFor(email));
    await expect.poll(() => pathOf(page), { timeout: 15_000 }).toBe('/onboarding');
    await expect(page.getByRole('heading', LICENCE_PICKER)).toBeVisible({ timeout: 15_000 });
    expect(await signedInAs(page), 'the new account is shown, not the one the browser held').toBe(email);
    await page.reload();
    await expect(page.getByRole('heading', LICENCE_PICKER)).toBeVisible({ timeout: 15_000 });
    expect(pathOf(page)).toBe('/onboarding');
    expect(await signedInAs(page)).toBe(email);
  });

  // Live step 3 (2026-12-03 list), through the sign-in page itself rather than the API.
  test('a returning member pending review → Email sign-in on the sign-in page → the review screen, kept on reload', async ({ page }) => {
    const email = 'pending.advisor@example.test';
    worker.addAccount({ email, name: 'Synthetic Pending', role: 'exploring', suggested_role: 'advisor' });
    await page.goto(`${worker.origin}/login`);
    await page.goto(await emailLinkSignIn(page, worker, email));
    await expect.poll(() => pathOf(page), { timeout: 15_000 }).toBe('/exploring');
    await expect(page.getByText(/Membership under review/)).toBeVisible({ timeout: 15_000 });
    expect(await signedInAs(page)).toBe(email);
    await page.reload();
    await expect(page.getByText(/Membership under review/)).toBeVisible({ timeout: 15_000 });
    expect(pathOf(page)).toBe('/exploring');
  });

  test('an address with no account → the ordinary email sign-in → the onboarding redirect → setup, kept on reload', async ({ page }) => {
    const email = 'first.visit@example.test';
    await page.goto(`${worker.origin}/login`);
    const link = await emailLinkSignIn(page, worker, email);
    await page.goto(link);
    await expect.poll(() => pathOf(page), { timeout: 15_000 }).toBe('/onboarding');
    await expect(page.getByRole('heading', LICENCE_PICKER)).toBeVisible({ timeout: 15_000 });
    expect(worker.account(email)?.role).toBe('exploring');
    await page.reload();
    await expect(page.getByRole('heading', LICENCE_PICKER)).toBeVisible({ timeout: 15_000 });
  });

  test('a link already used → the reason and a new link → signed in', async ({ page }) => {
    const email = 'twice@example.test';
    worker.addAccount({ email, name: 'Synthetic Pending', role: 'exploring', suggested_role: 'investor' });
    const link = await sendLink(page, worker, email);
    await page.goto(link);
    await expect.poll(() => pathOf(page), { timeout: 15_000 }).toBe('/exploring');
    // Another browser, as far as the app can tell: no cookie, nothing kept (leave first, so no read races the clear).
    await page.evaluate(() => localStorage.removeItem('user'));
    await page.goto('about:blank');
    await page.context().clearCookies();

    await page.goto(link);
    await expect.poll(() => pathOf(page), { timeout: 15_000 }).toBe('/login');
    await expect(page.getByRole('alert').filter({ hasText: 'That sign-in link has expired or was already used. Send a new one.' })).toBeVisible();
    expect(new URL(page.url()).search).not.toContain('magic_error');
    await pageHolds(page, 'sign-in after a used link');
    await page.goto(await sendNewLinkFromHere(page, worker, email));
    await expect(page.getByText('Investor · under review', { exact: true })).toBeVisible({ timeout: 15_000 });
  });

  for (const [status, reason] of [
    [503, 'Your link was accepted, but we could not load your account just now. This is a problem on our side. Send a new link, or try again in a moment.'],
    [401, 'Your link was accepted, but this browser did not keep you signed in. Check that cookies are allowed for this site, then send a new link.'],
  ]) {
    test(`a link whose session cannot be read (${status}) → the reason and a new link, never a bare Sign in`, async ({ page }) => {
      const email = `unread.${status}@example.test`;
      worker.addAccount({ email, name: 'Synthetic Pending', role: 'exploring', suggested_role: 'partner' });
      // The browser held another account: an identity the probe cannot confirm must not be drawn instead.
      const other = `other.${status}@example.test`;
      worker.addAccount({ email: other, name: 'Other Founder', role: 'founder' });
      await page.goto(await sendLink(page, worker, other));
      await expect.poll(() => signedInAs(page), { timeout: 15_000 }).toBe(other);
      // Every read of the session refuses until the page has settled: the shell reads /me too, and its read may be first.
      const down = { refused: 0, on: true };
      await page.route('**/api/auth/me', (route) => {
        if (!down.on) return route.fallback();
        down.refused += 1;
        return route.fulfill({ status, contentType: 'application/json', body: '{"detail":"Synthetic refusal"}' });
      });
      await page.goto(await sendLink(page, worker, email));
      await expect.poll(() => pathOf(page), { timeout: 15_000 }).toBe('/login');
      expect(down.refused).toBeGreaterThan(0);
      down.on = false;
      await expect(page.getByRole('alert').filter({ hasText: reason })).toBeVisible();
      expect(new URL(page.url()).search).not.toContain('magic_error');
      expect(await signedInAs(page)).toBeNull();
      await expect(page.getByRole('heading', { level: 1, name: 'Email me a sign-in link' })).toBeVisible();
      await pageHolds(page, `sign-in after an unreadable session (${status})`);

      // The reason is spent: a signed-out move to a protected page inside the app reads the plain sign-in page.
      await page.evaluate(() => { window.history.pushState({}, '', '/studio'); window.dispatchEvent(new PopStateEvent('popstate')); });
      await expect.poll(() => pathOf(page), { timeout: 15_000 }).toBe('/login');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await expect(page.getByRole('alert').filter({ hasText: 'Your link was accepted' })).toHaveCount(0);
      expect(new URL(page.url()).search).not.toContain('magic_error');

      // The way back in: a new link from the sign-in page.
      await page.goto(`${worker.origin}/login`);
      await page.goto(await emailLinkSignIn(page, worker, email));
      await expect(page.getByText('Partner · under review', { exact: true })).toBeVisible({ timeout: 15_000 });
    });
  }
});

// #9175 (D9175): a first visit to /login at 390×844, no consent stored. The cookie banner sits above the sign-in
// sheet: every sheet control is still its own hit target (the sheet reserves `--cookie-banner-space`), Tab reaches
// the banner's buttons and wraps back into the sheet, and a choice releases the reserved space.
test.describe('first visit to /login at 390 with the cookie banner (#9175)', () => {
  test.use({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce', hasTouch: true });
  test.setTimeout(60_000);
  let worker;
  test.beforeEach(async ({ context }) => {
    worker = await startLocalWorker();
    await context.addInitScript(() => {
      try { localStorage.removeItem('axal_cookie_consent_v1'); } catch { /* storage off: the banner shows anyway */ }
    });
    await context.route((url) => url.origin !== worker.origin, (route) => route.abort('blockedbyclient'));
  });
  test.afterEach(async ({ page }) => {
    if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' });
    await worker?.close();
  });

  /** Every visible control in the sheet whose centre is not the hit target there, named. */
  const coveredControls = (page) => page.evaluate(() => {
    const sheet = document.querySelector('[data-testid="signin-sheet"]');
    const controls = [...sheet.querySelectorAll('a[href], button, input, select, textarea')]
      .filter((n) => n.offsetParent !== null && n.getBoundingClientRect().height > 0);
    return {
      count: controls.length,
      covered: controls.flatMap((n) => {
        const r = n.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return hit && (hit === n || n.contains(hit)) ? [] : [`${(n.innerText || n.getAttribute('aria-label') || n.tagName).trim()} → ${hit?.closest('[data-cookie-banner]') ? 'the cookie banner' : hit?.tagName}`];
      }),
    };
  });

  test('first visit at 390: every sheet control is its own hit target, and Tab reaches the banner and wraps', async ({ page }) => {
    // Mutation checked: the sheet's `var(--cookie-banner-space, 0px)` padding removed → Continue with Google and
    // Create an account read as covered by the banner; the banner left out of focusScope → Tab never reaches Accept all.
    await page.goto(`${worker.origin}/login`);
    const sheet = page.getByTestId('signin-sheet');
    const banner = page.locator('[data-cookie-banner]');
    await expect(sheet).toBeVisible();
    await expect(banner).toBeVisible();
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--cookie-banner-space').trim())).toMatch(/^\d+px$/);
    // The page itself reserves the same space at its foot, so a scrolled page's last action clears the banner too.
    // Mutation checked: index.css's body `padding-bottom` removed → this reads 0px.
    expect(await page.evaluate(() => getComputedStyle(document.body).paddingBottom))
      .toBe(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--cookie-banner-space').trim()));

    // The sheet's controls stay where they can be scrolled to, above the banner; at 844 high they fit without scrolling.
    const { count, covered } = await coveredControls(page);
    expect(count).toBeGreaterThanOrEqual(4);
    expect(covered).toEqual([]);

    // Tab from the sheet's last control goes to the banner, through its buttons, and back to the sheet's first control.
    const seen = [];
    await page.getByRole('button', { name: 'Close sign-in' }).focus();
    for (let i = 0; i < 30; i += 1) {
      await page.keyboard.press('Tab');
      seen.push(await page.evaluate(() => {
        const a = document.activeElement;
        const where = a.closest('[data-cookie-banner]') ? 'banner' : a.closest('[data-testid="signin-sheet"]') ? 'sheet' : 'outside';
        return `${where}:${(a.innerText || a.getAttribute('aria-label') || a.tagName).trim()}`;
      }));
      if (seen.at(-1) === 'sheet:Close' && seen.length > 1) break;
    }
    expect(seen.filter((s) => s.startsWith('outside'))).toEqual([]);
    expect(seen).toContain('banner:Accept all');
    expect(seen).toContain('banner:Reject all');
    expect(seen.at(-1)).toBe('sheet:Close');

    // A choice made: the banner and its reserved space are gone.
    await page.locator('[data-cookie-banner]').getByRole('button', { name: 'Reject all' }).click();
    await expect(banner).toHaveCount(0);
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--cookie-banner-space').trim())).toBe('');
    expect((await coveredControls(page)).covered).toEqual([]);
  });

  test('closing the sheet with the banner up: the Sign in button sits above the banner', async ({ page }) => {
    await page.goto(`${worker.origin}/login`);
    await expect(page.locator('[data-cookie-banner]')).toBeVisible();
    await page.getByRole('button', { name: 'Close sign-in' }).click();
    const pill = page.getByTestId('signin-reopen');
    await expect(pill).toBeVisible();
    const ok = await pill.evaluate((n) => {
      const r = n.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return hit === n || n.contains(hit);
    });
    expect(ok).toBe(true);
  });
});
