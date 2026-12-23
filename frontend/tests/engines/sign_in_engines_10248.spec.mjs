/**
 * D10248 (#10248) — sign-in, the four sign-up lanes, recovery and one dashboard, in Firefox and in WebKit.
 *
 * DESKTOP ENGINE EMULATION. These are Playwright's own Firefox and WebKit builds on Linux at 1440×900. The WebKit rows
 * are the engine Safari uses, NOT Safari, and no row is a phone or a real device: those checks are tracked separately.
 *
 * FIXTURES ONLY. `startLocalWorker()` (`../e2e/_helpers.js`) serves the built docs/, answers the email-link sign-in as
 * `cloudflare-worker/src/routes/auth.ts` does and keeps every link in an in-memory outbox. The accounts are invented,
 * no email leaves, and requests off that origin are aborted. Apple, Google and passkeys are not run here.
 *
 * What it proves is that the SPA's own sign-in works in these engines: its cookies, storage, redirects and forms. The
 * Chromium suites hold the wider checks (axe, focus, phone widths, refused links).
 */
import { test, expect } from '@playwright/test';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';
import { controlledBrowser, startLocalWorker } from '../e2e/_helpers.js';

const VENTURE = { id: 10248, uid: 'p10248', name: 'Synthetic Venture', role: 'owner', is_owner: true };
const answers = ({ path, user }) => (path === '/api/projects' && user?.role === 'founder' ? { json: [VENTURE] } : null);

/** `role` is what the lane sends as the account's suggested role; the advisor lane sends none (registerCopy.js LANE_ROLE). */
const LANES = [
  { lane: 'founder', role: 'founder' },
  { lane: 'investor', role: 'investor' },
  { lane: 'partner', role: 'partner' },
  { lane: 'advisor', role: null },
];
/** /dashboard sends a founder to /studio, the dashboard this run opens. */
const DASHBOARD = { level: 1, name: 'Studio' };
const SETUP = { level: 1, name: 'Choose your adventure' };

const pathOf = (page) => new URL(page.url()).pathname;
const signedInAs = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('user') || 'null')?.email ?? null);

let worker;
test.beforeEach(async ({ context }) => {
  worker = await startLocalWorker({ handle: answers });
  await controlledBrowser(context, worker.origin, CONSENT_VERSION);
});
test.afterEach(async ({ page }) => {
  if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' });
  await worker?.close();
});

test('the project runs the engine it is named after', async ({ browser }, testInfo) => {
  expect(browser.browserType().name()).toBe(testInfo.project.name);
});

test('sign-in by the email link → the founder\'s first screen, kept on reload', async ({ page }) => {
  const email = 'engines.founder@example.test';
  worker.addAccount({ email, name: 'Synthetic Founder', role: 'founder' });
  await page.goto(`${worker.origin}/login?step=link`);
  await expect(page.getByRole('heading', { level: 1, name: 'Email me a sign-in link' })).toBeVisible();
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByRole('button', { name: 'Send sign-in link', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Check your email' })).toBeVisible();
  expect(worker.outbox.map((m) => [m.to, m.purpose])).toEqual([[email, 'signin']]);

  await page.goto(worker.linkFor(email));
  await expect.poll(() => pathOf(page)).toBe('/studio');
  expect(await signedInAs(page)).toBe(email);
  await page.reload();
  await expect(page.getByRole('heading', DASHBOARD)).toBeVisible();
  expect(pathOf(page)).toBe('/studio');
});

for (const { lane, role } of LANES) {
  test(`sign-up in the ${lane} lane → the email link → signed in on setup, kept on reload`, async ({ page }) => {
    const email = `engines.${lane}@example.test`;
    await page.goto(`${worker.origin}/register?lane=${lane}`);
    await page.getByLabel('Full Name', { exact: true }).fill(`Synthetic ${lane}`);
    await page.getByLabel('Email', { exact: true }).fill(email);
    await page.getByRole('button', { name: 'Email me a link to create my account', exact: true }).click();
    await expect.poll(() => worker.outbox.map((m) => [m.to, m.purpose])).toEqual([[email, 'signup']]);
    expect(worker.account(email)).toMatchObject({ role: 'exploring', suggested_role: role });

    await page.goto(worker.linkFor(email));
    await expect.poll(() => pathOf(page)).toBe('/onboarding');
    await expect(page.getByRole('heading', SETUP)).toBeVisible();
    expect(await signedInAs(page)).toBe(email);
    await page.reload();
    await expect(page.getByRole('heading', SETUP)).toBeVisible();
    expect(pathOf(page)).toBe('/onboarding');
  });
}

test('recovery by email → the link-sent answer → its link signs the person in', async ({ page }) => {
  const email = 'engines.recovering@example.test';
  worker.addAccount({ email, name: 'Synthetic Founder', role: 'founder' });
  await page.goto(`${worker.origin}/auth/recover`);
  await page.locator('#recover-email').fill(email);
  await page.getByRole('button', { name: 'See my options' }).click();
  await page.getByRole('button', { name: /Email me a link/ }).click();
  await page.getByRole('button', { name: 'Email me a sign-in link' }).click();
  await expect(page.getByText(/a sign-in link is on the way/)).toBeVisible();
  expect(worker.outbox.map((m) => [m.to, m.purpose])).toEqual([[email, 'recovery']]);

  await page.goto(worker.linkFor(email));
  await expect.poll(() => signedInAs(page)).toBe(email);
  expect(worker.requests.some((r) => r.path === '/api/auth/recover/email/verify')).toBe(true);
  await expect.poll(() => pathOf(page)).not.toMatch(/^\/(auth|login)/);
});

test('a signed-in founder opening /dashboard gets their dashboard and its heading', async ({ page }) => {
  const email = 'engines.dashboard@example.test';
  worker.addAccount({ email, name: 'Synthetic Founder', role: 'founder' });
  await page.goto(`${worker.origin}/login`);
  const start = await page.request.post(`${worker.origin}/api/auth/magic/start`, { data: { email } });
  expect(start.status()).toBe(202);
  await page.goto(worker.linkFor(email));
  await expect.poll(() => signedInAs(page)).toBe(email);

  await page.goto(`${worker.origin}/dashboard`);
  await expect.poll(() => pathOf(page)).toBe('/studio');
  await expect(page.getByRole('heading', DASHBOARD)).toBeVisible();
});
