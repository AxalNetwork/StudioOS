/** #8793 (D8793-p4, SXP-13): an HQ read and a member workflow, in real Chromium at 1440, 390 and 320.
 *
 *   - HQ: a Super Admin reading `/admin/due-diligence` meets a 401. That tab and a second open tab each land on their
 *     own explained sign-in ("Sign in again to continue", "Session ended · …"), with focus on the h1 the notice
 *     describes, and the page they were on kept in the address only.
 *   - Member: a founder signs in with a kept page. A page the account may open says "Restored" once; a page closed to
 *     it (`/ic`) says "That page isn't available to this account" instead of a silent redirect home.
 *   - A chosen sign-out says "You signed out." on a plain "Sign in to Axal VC".
 * Every case keeps the document exactly the viewport wide.
 */
import { test, expect } from '@playwright/test';
import { prepare } from './_editor.mjs';

test.setTimeout(120_000);

const WIDTHS = [1440, 390, 320];
const pageWidth = (page) => page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth));
const focusedId = (page) => page.evaluate(() => document.activeElement?.id || '');

/** The server answers 401 to this tab's reads from now on (its session ended); the other tab's still answer. */
async function endSession(page) {
  await page.route('**/api/**', (route) => {
    if (new URL(route.request().url()).pathname === '/api/client-error') return route.fulfill({ status: 204, body: '' });
    return route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ detail: 'Session expired' }) });
  });
}

/** Signing in with a kept page: the sign-in flow stores it, and the next signed-in load returns to it (once). */
async function keepForSignIn(page, path) {
  await page.addInitScript((p) => {
    if (sessionStorage.getItem('sxp-seeded')) return;
    sessionStorage.setItem('sxp-seeded', '1');
    localStorage.setItem('gvpn:next', JSON.stringify({ path: p, ts: Date.now() }));
  }, path);
}

async function expectInterrupted(page, width, kept) {
  await page.waitForURL((u) => u.pathname === '/login' && u.searchParams.get('ended') === '1', { timeout: 30_000 });
  expect(new URL(page.url()).searchParams.get('next')).toBe(kept);
  const h1 = page.getByRole('heading', { level: 1, name: 'Sign in again to continue' });
  await expect(h1).toBeVisible();
  await expect(h1).toHaveAttribute('aria-describedby', 'sxp-nt');
  await expect(page.locator('#sxp-nt')).toHaveText('Session ended · Your session ended, so you were signed out. Sign in again to go back to the page you were on.');
  await expect.poll(() => focusedId(page)).toBe('signin-title');
  // The signed-out page names no page: the kept path is in the address only.
  await expect(page.locator('body')).not.toContainText('due-diligence');
  expect(await pageWidth(page)).toBe(width);
}

for (const width of WIDTHS) {
  test(`HQ read at ${width}: the tab that met the 401 and a second open tab each say the session ended and keep their page`, async ({ page, request, context }) => {
    await prepare(page, request, { as: 'security' });
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/admin/due-diligence');
    await expect(page.locator('main h1').first()).toBeVisible({ timeout: 30_000 });
    const second = await context.newPage();
    await second.setViewportSize({ width, height: 900 });
    await second.goto('/admin/due-diligence');
    await expect(second.locator('main h1').first()).toBeVisible({ timeout: 30_000 });

    await endSession(page);
    await page.reload();
    await expectInterrupted(page, width, '/admin/due-diligence');
    // Tab 2 made no failing read: it mirrors the cleared session and reads the marker (SXP-05).
    await expectInterrupted(second, width, '/admin/due-diligence');
  });

  test(`member workflow at ${width}: a kept page closed to the account says Not available, not a silent redirect home`, async ({ page, request }) => {
    await prepare(page, request);
    await page.setViewportSize({ width, height: 900 });
    await keepForSignIn(page, '/ic');
    await page.goto('/studio');
    await expect(page).toHaveURL(/\/ic$/, { timeout: 30_000 });
    const h1 = page.getByRole('heading', { level: 1, name: "That page isn't available to this account" });
    await expect(h1).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => page.evaluate(() => document.activeElement?.id)).toBe('destination-not-available-h');
    const panel = page.getByTestId('destination-not-available');
    await expect(panel).toContainText('Not available');
    await expect(panel).toContainText("The page you were on before signing in isn't open to the account you signed in with, or it has been removed. Nothing from it is shown.");
    await expect(panel.getByRole('link', { name: 'Sign in with a different account' })).toHaveAttribute('href', '/login?next=%2Fic');
    const box = await panel.getByRole('link', { name: 'Go to your home' }).boundingBox();
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(await pageWidth(page)).toBe(width);
  });

  test(`member workflow at ${width}: a kept page the account opens says Restored, once`, async ({ page, request }) => {
    await prepare(page, request);
    await page.setViewportSize({ width, height: 900 });
    await keepForSignIn(page, '/network');
    await page.goto('/studio');
    await expect(page).toHaveURL(/\/network$/, { timeout: 30_000 });
    const restored = page.getByTestId('arrival-restored');
    await expect(restored).toHaveText(/Restored\s*Signed in\. This is the page you asked for\./, { timeout: 30_000 });
    await expect(restored).toHaveAttribute('role', 'status');
    expect(await pageWidth(page)).toBe(width);
  });

  test(`a chosen sign-out at ${width} says "You signed out." on the ordinary sign-in page`, async ({ page, request }) => {
    await prepare(page, request);
    await page.addInitScript(() => { localStorage.removeItem('token'); localStorage.removeItem('user'); });
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/login?signed_out=1');
    const h1 = page.getByRole('heading', { level: 1, name: 'Sign in to Axal VC' });
    await expect(h1).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('#sxp-nt')).toHaveText("Signed out · You signed out. Sign in again whenever you're ready.");
    await expect.poll(() => focusedId(page)).toBe('signin-title');
    expect(await pageWidth(page)).toBe(width);
  });
}
