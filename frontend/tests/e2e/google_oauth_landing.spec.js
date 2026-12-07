import { test as base, expect } from '@playwright/test';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';
import { controlledBrowser, signInByCookie, startLocalWorker } from './_helpers.js';

/**
 * Regression: "Continue with Google" must NOT bounce the user back to the
 * sign-in page.
 *
 * The bug: the Worker's /api/auth/google/callback sets the session cookie
 * entirely server-side (httpOnly) and 302's to `/dashboard?google=ok`, so the
 * SPA boots with a valid cookie but EMPTY localStorage. RequireAuth used to
 * see no cached `user` and immediately <Navigate to="/login">. That landed the
 * user on AuthScreen, which treats any authenticated user on /login as an
 * "account switch" and tears the freshly-minted session down (clearSession ->
 * POST /api/auth/logout). Net effect: a successful Google round-trip dumped the
 * user straight back onto the login form.
 *
 * This reproduces the exact landing condition (cookie present, localStorage
 * empty, ?google=ok marker) and asserts the user is NOT bounced to /login and
 * that the session is NOT torn down.
 *
 * #9042: served the built SPA by `startLocalWorker()` (_helpers.js), so CI runs it with no preview and no account. The
 * synthetic account is signed in through the local Worker's email link, which, like the Google callback, sets only
 * the httpOnly cookie; what the Worker's callback itself does is the Worker's own tests' to prove.
 */
const test = base.extend({
  localWorker: [async ({}, use) => {
    const worker = await startLocalWorker();
    await use(worker);
    await worker.close();
  }, { scope: 'worker' }],
  baseURL: async ({ localWorker }, use) => use(localWorker.origin),
});
// A request the service worker makes skips page.route and the cookie checks this spec watches.
test.use({ serviceWorkers: 'block' });

test.describe('Google sign-in landing (post-OAuth, server-cookie only)', () => {
  test('landing on /dashboard?google=ok with cookie + empty localStorage does not bounce to /login or log out', async ({ page, context, localWorker }) => {
    const email = 'google-landing-9042@example.test';
    if (!localWorker.account(email)) localWorker.addAccount({ email, name: 'Synthetic Founder', role: 'founder' });
    await controlledBrowser(context, localWorker.origin, CONSENT_VERSION);

    // Establish ONLY the session cookie (no localStorage token) — this is how
    // the Google callback signs a user in: the cookie is minted server-side
    // and the SPA's localStorage starts empty.
    await signInByCookie(context, localWorker, email);
    expect((await context.cookies()).some((c) => c.name === 'studioos_auth' && c.httpOnly), 'the seed session cookie is set').toBeTruthy();

    // Belt-and-braces: guarantee localStorage is empty on the landing nav so
    // we exercise the cookie-only post-OAuth path, not a cached-user fast path.
    await page.addInitScript(() => { try { localStorage.clear(); } catch { /* ignore */ } });

    // Fail the test if the SPA tears the session down (the old bug's tell).
    let logoutCalled = false;
    page.on('request', (r) => {
      if (/\/api\/auth\/logout/i.test(r.url())) logoutCalled = true;
    });

    await page.goto('/dashboard?google=ok');
    // The SPA's forced /me probe must run and find the cookie's account.
    await expect.poll(() => localWorker.requests.some((r) => r.path === '/api/auth/me' && r.signedIn), { timeout: 10_000 }).toBeTruthy();
    // Give any onboarding/role gate time to settle (the "Signing you in…" spinner shows during this window). Not
    // `networkidle`: the signed-in shell keeps polling, so it never comes.
    await page.waitForTimeout(3_000);

    expect(page.url(), 'user was bounced back to the sign-in page').not.toContain('/login');
    expect(logoutCalled, 'the freshly-minted Google session was torn down (clearSession -> logout)').toBeFalsy();
  });
});
