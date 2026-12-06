/**
 * #8682 (D8682): the signed-in header below 1024px, for six roles at 320, 360
 * and 390 CSS px, in a real browser. Every header and admin-bar control is
 * inside the window, at least 44 × 44 px and overlaps no other; the page does
 * not scroll sideways; the account menu, the workspace menu and Shortcuts
 * open by click and by keyboard and close by Escape, Close and the scrim,
 * with focus back on the control that opened them; the focus ring shows; a
 * role preview and a support session are told apart in the account menu; an
 * unread count that could not be read is said, never shown as none.
 *
 * NO PREVIEW, NO ACCOUNT. The spec serves the built SPA (`docs/`, from
 * `npm run build` at the repo root) from its own server with the Workers SPA
 * fallback and answers every `/api/*` call with invented fixtures
 * (`page.route`): six synthetic accounts, `.invalid` addresses, a long display
 * name and unread counts. Anything off that origin is aborted. It proves what
 * the SPA draws, not what the Worker answers.
 *
 *   npm run build                                   (repo root)
 *   cd frontend && npx playwright test tests/e2e/narrow_header_8682.spec.js
 *
 * `SHOTS=<dir>` also saves a screenshot of each closed header and of the
 * tightest case (320, Super Admin, long name, menus open).
 */
import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';

const DOCS = resolve(fileURLToPath(new URL('../../../docs', import.meta.url)));
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain',
};
const NOW = '2026-12-05T10:00:00Z';
const SHOTS = process.env.SHOTS || '';
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

let server; let origin;
test.beforeAll(async () => {
  if (!existsSync(join(DOCS, 'index.html'))) throw new Error('docs/index.html is missing: run `npm run build` at the repo root first.');
  server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    let file = join(DOCS, path);
    if (!(file === DOCS || file.startsWith(DOCS + sep)) || !existsSync(file) || statSync(file).isDirectory()) file = join(DOCS, 'index.html');
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  origin = `http://127.0.0.1:${server.address().port}`;
});
test.afterAll(() => new Promise((r) => (server ? server.close(r) : r())));

// ── six synthetic accounts (invented; `.invalid` addresses) ──────────────────
const LONG = 'Synthetic Avery Chen-Abernathy Valdés-Okonkwo';
const ROLES = {
  super_admin: { user: { id: 868201, name: LONG, email: 'super.admin@example.invalid', role: 'admin', is_super_admin: 1, kyc_status: 'approved', email_verified: true }, path: '/admin/contracts', unread: 3 },
  admin: { user: { id: 868202, name: 'Synthetic Admin Okafor', email: 'admin@example.invalid', role: 'admin', is_super_admin: 0, kyc_status: 'approved', email_verified: true }, path: '/admin/contracts', unread: 0 },
  founder: { user: { id: 868203, name: 'Synthetic Founder Ruiz', email: 'founder@example.invalid', role: 'founder', kyc_status: 'approved', email_verified: true }, path: '/studio', unread: 2 },
  investor: { user: { id: 868204, name: 'Synthetic Investor Sato', email: 'investor@example.invalid', role: 'investor', kyc_status: 'approved', email_verified: true }, path: '/studio', unread: 1 },
  advisor: { user: { id: 868205, name: 'Dr. Synthetic Advisor Weber', email: 'advisor@example.invalid', role: 'advisor', kyc_status: 'approved', email_verified: true }, path: '/studio', unread: 0 },
  partner: { user: { id: 868206, name: 'Synthetic Partner Holm', email: 'partner@example.invalid', role: 'partner', kyc_status: 'approved', email_verified: true }, path: '/studio', unread: 140 },
};
const WIDTHS = [320, 360, 390];

/**
 * Signs `key`'s account in and opens its page. `as` previews a shell
 * (`viewMode`); `impersonate` makes the account the operator of a support
 * session acting as the investor; `unread: null` answers the unread count 503.
 */
async function visit(page, key, { as = null, impersonate = false, unread, desktop = false, band = false } = {}) {
  const role = ROLES[key];
  const target = ROLES.investor.user;
  const me = impersonate ? target : role.user;
  const count = unread === undefined ? role.unread : unread;
  await page.clock.setFixedTime(new Date(NOW));
  await page.addInitScript(({ user, real, viewMode, consentVersion }) => {
    localStorage.setItem('token', 'synthetic-8682-session');
    localStorage.setItem('user', JSON.stringify(user));
    localStorage.setItem('hqView', '1');
    if (viewMode) localStorage.setItem('viewMode', viewMode);
    if (real) {
      localStorage.setItem('realUser', JSON.stringify(real));
      localStorage.setItem('realToken', 'synthetic-8682-operator');
      localStorage.setItem('impersonationExpiresAt', '2026-12-05T10:30:00Z');
    }
    localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version: consentVersion, decided: true, categories: { essential: true } }));
  }, { user: me, real: impersonate ? role.user : null, viewMode: as || (impersonate ? 'investor' : null), consentVersion: CONSENT_VERSION });
  await page.routeWebSocket(() => true, (ws) => ws.close());
  await page.route((u) => u.origin !== origin, (route) => route.abort());
  await page.route((u) => u.pathname.startsWith('/api/'), (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname;
    if (p === '/api/client-error') return route.fulfill({ status: 204, body: '' });
    if (req.method() !== 'GET') return route.fulfill({ status: 500, json: { error: 'unexpected_write' } });
    if (p === '/api/auth/me' || p === '/api/me') return route.fulfill({ json: me });
    if (p === '/api/onboarding/progress') return route.fulfill({ json: { completed_at: NOW } });
    if (p === '/api/notifications/unread-count') {
      return count === null ? route.fulfill({ status: 503, json: { error: 'unavailable' } }) : route.fulfill({ json: { count } });
    }
    if (p === '/api/notifications') return route.fulfill({ json: { notifications: [] } });
    return route.fulfill({ status: 404, json: { error: 'not_found' } });
  });
  await page.goto(`${origin}${role.path}`);
  const header = desktop ? '[data-testid="account-menu-trigger"]' : ((key === 'founder' && !as && !impersonate) || band ? '[data-testid="phone-header"]' : '[data-testid="narrow-header"]');
  await expect(page.locator(header)).toBeVisible({ timeout: 15_000 });
  // The bell is lazy; wait for it so its box is measured.
  await expect(page.locator('[data-testid="notification-bell"]')).toBeVisible();
}

/** Every control in the header and the admin bar: its box, and its name. */
const controls = (page) => page.evaluate(() => {
  const scope = [...document.querySelectorAll('[data-testid="narrow-header"], [data-testid="phone-header"], [data-testid="portal-switcher"]')];
  const seen = [];
  for (const s of scope) {
    for (const el of s.querySelectorAll('button, a[href], [role="button"]')) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      seen.push({ name: el.getAttribute('aria-label') || el.textContent.trim().slice(0, 40), left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height });
    }
  }
  return { seen, vw: window.innerWidth };
});

const sideways = (page) => page.evaluate(() => {
  const el = document.scrollingElement || document.documentElement;
  return Math.max(0, el.scrollWidth - el.clientWidth);
});

const focusIs = (page, testid) => page.evaluate((id) => document.activeElement?.getAttribute('data-testid') === id, testid);

async function fits(page, label) {
  const { seen, vw } = await controls(page);
  expect(seen.length, `${label}: controls found`).toBeGreaterThan(2);
  for (const c of seen) {
    expect(c.left, `${label}: "${c.name}" starts inside the window`).toBeGreaterThanOrEqual(0);
    expect(c.right, `${label}: "${c.name}" ends inside the window`).toBeLessThanOrEqual(vw + 0.5);
    expect(c.width, `${label}: "${c.name}" is 44px wide`).toBeGreaterThanOrEqual(43.5);
    expect(c.height, `${label}: "${c.name}" is 44px tall`).toBeGreaterThanOrEqual(43.5);
  }
  for (let i = 0; i < seen.length; i += 1) {
    for (let j = i + 1; j < seen.length; j += 1) {
      const a = seen[i]; const b = seen[j];
      const overlap = Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
      expect(overlap, `${label}: "${a.name}" and "${b.name}" do not overlap`).toBe(false);
    }
  }
  expect(await sideways(page), `${label}: the page does not scroll sideways`).toBe(0);
  return seen.length;
}

for (const width of WIDTHS) {
  test.describe(`Signed-in header at ${width}px`, () => {
    test.use({ viewport: { width, height: 844 } });

    for (const key of Object.keys(ROLES)) {
      test(`${key}: every control fits, is a 44px target and overlaps nothing`, async ({ page }) => {
        await visit(page, key);
        await fits(page, `${key} ${width}`);
        if (key !== 'founder') {
          const bell = page.getByTestId('notification-bell');
          const n = ROLES[key].unread;
          await expect(bell).toHaveAttribute('aria-label', n > 99 ? 'Notifications, more than 99 unread' : n ? `Notifications, ${n} unread` : 'Notifications');
          await expect(page.getByTestId('narrow-account')).toHaveAttribute('aria-label', `Account menu, ${ROLES[key].user.name}`);
          // The stage word is in the row; the wordmark returns from 360px (AMN15).
          await expect(page.getByTestId('narrow-release-word')).toBeVisible();
          const wordmark = page.getByTestId('narrow-brand').getByText('Axal VC', { exact: true }).first();
          if (width >= 360) await expect(wordmark).toBeVisible();
          else await expect(wordmark).toBeHidden();
        }
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/closed-${key}-${width}.png` });
      });

      test(`${key}: the account menu opens and closes by pointer and keyboard, focus back on the trigger`, async ({ page }) => {
        await visit(page, key);
        const founder = key === 'founder';
        const triggerId = founder ? 'phone-account-button' : 'narrow-account';
        const trigger = page.getByTestId(triggerId);
        const sheet = page.getByRole('dialog');
        // Click, then Escape.
        await trigger.click();
        await expect(sheet).toBeVisible();
        await expect(trigger).toHaveAttribute('aria-expanded', 'true');
        expect(await sheet.evaluate((d) => d.contains(document.activeElement)), 'focus moved into the sheet').toBe(true);
        if (!founder) {
          await expect(page.getByTestId('narrow-account-name')).toHaveText(ROLES[key].user.name);
          // Account actions only: no page action in the account menu.
          await expect(sheet.getByRole('link', { name: 'Account', exact: true })).toBeVisible();
          await expect(sheet.getByText('New envelope')).toHaveCount(0);
        }
        await page.keyboard.press('Escape');
        await expect(sheet).toHaveCount(0);
        expect(await focusIs(page, triggerId), 'Escape: focus on the trigger').toBe(true);
        // Enter, then Close (or the scrim for the founder's sheet, which has none).
        await page.keyboard.press('Enter');
        await expect(sheet).toBeVisible();
        if (founder) await page.mouse.click(width / 2, 20);
        else await page.getByRole('button', { name: 'Close account menu' }).click();
        await expect(sheet).toHaveCount(0);
        expect(await focusIs(page, triggerId), 'Close: focus on the trigger').toBe(true);
        // Click, then the scrim.
        await trigger.click();
        await expect(sheet).toBeVisible();
        await page.mouse.click(width / 2, 20);
        await expect(sheet).toHaveCount(0);
        expect(await focusIs(page, triggerId), 'scrim: focus on the trigger').toBe(true);
      });

      if (key !== 'founder') {
        test(`${key}: the workspace menu is a dialog; Escape, Close and the scrim return focus to ☰`, async ({ page }) => {
          await visit(page, key);
          const open = page.getByTestId('narrow-workspace');
          const drawer = page.getByRole('dialog', { name: 'Workspace menu' });
          await open.click();
          await expect(drawer).toBeVisible();
          await expect(open).toHaveAttribute('aria-expanded', 'true');
          await expect(drawer.getByRole('button', { name: 'Close menu' })).toBeFocused();
          const targets = await drawer.locator('button, a[href], input').evaluateAll((nodes) => nodes.map((el) => {
            const r = el.getBoundingClientRect();
            return { name: el.getAttribute('aria-label') || el.textContent.trim().slice(0, 40), width: r.width, height: r.height };
          }).filter((r) => r.width && r.height));
          for (const target of targets) {
            expect(target.width, `${key}: workspace ${target.name} is 44px wide`).toBeGreaterThanOrEqual(43.5);
            expect(target.height, `${key}: workspace ${target.name} is 44px tall`).toBeGreaterThanOrEqual(43.5);
          }
          // Tab stays inside.
          for (let i = 0; i < 4; i += 1) await page.keyboard.press('Shift+Tab');
          expect(await drawer.evaluate((d) => d.contains(document.activeElement)), 'Tab stays in the drawer').toBe(true);
          await page.keyboard.press('Escape');
          await expect(drawer).toHaveCount(0);
          expect(await focusIs(page, 'narrow-workspace'), 'Escape: focus on ☰').toBe(true);
          await page.keyboard.press('Enter');
          await expect(drawer).toBeVisible();
          await drawer.getByRole('button', { name: 'Close menu' }).click();
          await expect(drawer).toHaveCount(0);
          expect(await focusIs(page, 'narrow-workspace'), 'Close: focus on ☰').toBe(true);
          await open.click();
          await expect(drawer).toBeVisible();
          await page.mouse.click(width - 8, 400);
          await expect(drawer).toHaveCount(0);
          expect(await focusIs(page, 'narrow-workspace'), 'scrim: focus on ☰').toBe(true);
          // Closed, the off-screen drawer is out of the tab order.
          expect(await page.locator('#workspace-menu').evaluate((el) => el.hasAttribute('inert'))).toBe(true);
        });

        test(`${key}: Shortcuts is a menu; arrows move, Escape returns focus to ⋯`, async ({ page }) => {
          await visit(page, key);
          const more = page.getByTestId('narrow-shortcuts');
          const want = key === 'admin' || key === 'super_admin' ? ['Email', 'Wellness', 'Refer & Earn'] : ['Email', 'Refer & Earn'];
          await expect(more).toHaveAttribute('aria-label', `Shortcuts: ${want.join(', ')}`);
          await more.focus();
          await page.keyboard.press('Enter');
          const menu = page.getByRole('menu', { name: 'Shortcuts' });
          await expect(menu).toBeVisible();
          const items = menu.getByRole('menuitem');
          await expect(items).toHaveCount(want.length);
          await expect(items.first()).toBeFocused();
          await page.keyboard.press('ArrowDown');
          await expect(items.nth(1)).toBeFocused();
          await page.keyboard.press('End');
          await expect(items.last()).toBeFocused();
          await page.keyboard.press('Escape');
          await expect(menu).toHaveCount(0);
          expect(await focusIs(page, 'narrow-shortcuts'), 'Escape: focus on ⋯').toBe(true);
          // The menu fits the window.
          await more.click();
          const box = await menu.boundingBox();
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(width + 0.5);
          await page.mouse.click(10, 500);
          await expect(menu).toHaveCount(0);
        });

        test(`${key}: the keyboard focus ring is drawn on each header control`, async ({ page }) => {
          await visit(page, key);
          for (const id of ['narrow-workspace', 'narrow-shortcuts', 'notification-bell', 'narrow-account']) {
            await page.getByTestId(id).focus();
            // Focus by script is not :focus-visible; a key press makes it so.
            await page.keyboard.press('Shift');
            const ring = await page.getByTestId(id).evaluate((el) => {
              const s = getComputedStyle(el);
              return { style: s.outlineStyle, width: parseFloat(s.outlineWidth) };
            });
            expect(ring.style, `${id}: outline drawn`).not.toBe('none');
            expect(ring.width, `${id}: 2px ring`).toBeGreaterThanOrEqual(2);
          }
        });
      }
    }

    test('Super Admin previewing the Investor shell: the bar fits, Back is reachable, the account menu is the operator\'s', async ({ page }) => {
      await visit(page, 'super_admin', { as: 'investor' });
      await fits(page, `preview ${width}`);
      await expect(page.getByRole('button', { name: /^Back to / })).toBeVisible();
      await page.getByTestId('narrow-account').click();
      await expect(page.getByTestId('narrow-account-name')).toHaveText(LONG);
      await expect(page.getByTestId('narrow-account-context')).toHaveAttribute('data-tone', 'preview');
      await expect(page.getByTestId('narrow-account-context')).toContainText('These are your own account settings.');
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/preview-investor-account-${width}.png` });
    });

    test('Admin previewing the Founder shell: the founder band (D699), and it fits', async ({ page }) => {
      await visit(page, 'admin', { as: 'founder', band: true });
      await fits(page, `admin preview founder ${width}`);
      await expect(page.getByRole('button', { name: /^Back to / })).toBeVisible();
    });

    test('a support session: the account button and menu say who is being acted as', async ({ page }) => {
      await visit(page, 'super_admin', { impersonate: true });
      await fits(page, `support session ${width}`);
      await expect(page.getByTestId('narrow-account')).toHaveAttribute('aria-label', `Account menu, acting as ${ROLES.investor.user.name}`);
      await page.getByTestId('narrow-account').click();
      await expect(page.getByTestId('narrow-account-context')).toHaveAttribute('data-tone', 'acting');
      await expect(page.getByTestId('narrow-account-context')).toContainText(`Support session by ${LONG}`);
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/support-session-account-${width}.png` });
    });

    test('an unread count that could not be read says so, never 0', async ({ page }) => {
      await visit(page, 'investor', { unread: null });
      await expect(page.getByTestId('notification-bell')).toHaveAttribute('aria-label', 'Notifications, unread count unavailable');
      await expect(page.getByTestId('notification-bell')).toHaveAttribute('data-count-state', 'unreadable');
    });
  });
}

test.describe('The tightest case, 320px', () => {
  test.use({ viewport: { width: 320, height: 844 } });
  test('Super Admin with a long name on HQ Contracts: closed, workspace, account and Shortcuts', async ({ page }) => {
    await visit(page, 'super_admin');
    await fits(page, 'tightest');
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/tightest-320-closed.png` });
    await page.getByTestId('narrow-workspace').click();
    // The drawer slides in over 200ms; wait until it rests at the left edge.
    await expect.poll(() => page.locator('#workspace-menu').evaluate((el) => el.getBoundingClientRect().left)).toBe(0);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/tightest-320-workspace.png` });
    await page.keyboard.press('Escape');
    // …and slides out over 200ms: wait until it has left the screen, so the account screenshot is not caught mid-slide.
    await expect.poll(() => page.locator('#workspace-menu').evaluate((el) => el.getBoundingClientRect().right)).toBeLessThanOrEqual(0);
    await page.getByTestId('narrow-account').click();
    await expect(page.getByTestId('narrow-account-name')).toHaveText(LONG);
    const name = await page.getByTestId('narrow-account-name').boundingBox();
    expect(name.x + name.width, 'the long name wraps inside the sheet').toBeLessThanOrEqual(320);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/tightest-320-account.png` });
    await page.keyboard.press('Escape');
    await page.getByTestId('narrow-shortcuts').click();
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/tightest-320-shortcuts.png` });
    await page.keyboard.press('Escape');
    await page.keyboard.press('Shift');
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/tightest-320-focus-returned.png` });
  });

  test('dark: the closed header and the account menu', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.addInitScript(() => localStorage.setItem('axal_appearance_v1', JSON.stringify({ theme: 'dark' })));
    await visit(page, 'investor');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await fits(page, 'dark');
    await page.getByTestId('narrow-account').click();
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/dark-investor-account-320.png` });
  });
});

test.describe('Desktop, 1280px', () => {
  test.use({ viewport: { width: 1280, height: 900 } });
  test('the account dropdown: full name as its label, arrows move, Escape returns focus', async ({ page }) => {
    await visit(page, 'super_admin', { desktop: true });
    const trigger = page.getByTestId('account-menu-trigger');
    await expect(trigger).toHaveAttribute('aria-label', `Account menu, ${LONG}`);
    await expect(page.getByTestId('narrow-header')).toHaveCount(0);
    await trigger.click();
    const menu = page.getByRole('menu', { name: 'Account' });
    await expect(menu.getByRole('menuitem').first()).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(menu.getByRole('menuitem').nth(1)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });
});

// Phone controls keep their target size all the way to the shared 1024px
// breakpoint, including the sm: range that the smallest-phone cases omit.
for (const width of [640, 768, 1023]) {
  test.describe(`Preview targets at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 } });
    for (const [key, as, band] of [['super_admin', 'investor', false], ['admin', 'founder', true]]) {
      test(`${key} previewing ${as}: every header and preview target remains 44px`, async ({ page }) => {
        await visit(page, key, { as, band });
        await fits(page, `${key} previewing ${as} at ${width}`);
      });
    }
  });
}

for (const width of [390, 1440]) {
  for (const theme of ['light', 'dark']) {
    test.describe(`Canvas evidence at ${width}px, ${theme}`, () => {
      test.use({ viewport: { width, height: 900 }, colorScheme: theme });
      test('the long-name account opens and dismisses with focus returned', async ({ page }) => {
        await page.addInitScript((value) => localStorage.setItem('axal_appearance_v1', JSON.stringify({ theme: value })), theme);
        const desktop = width >= 1024;
        await visit(page, 'super_admin', { desktop });
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        const trigger = page.getByTestId(desktop ? 'account-menu-trigger' : 'narrow-account');
        await expect(trigger).toHaveAttribute('aria-label', `Account menu, ${LONG}`);
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/canvas-${width}-${theme}-closed.png` });
        await trigger.click();
        const menu = desktop ? page.getByRole('menu', { name: 'Account', exact: true }) : page.getByRole('dialog');
        await expect(menu).toBeVisible();
        if (SHOTS) await page.screenshot({ path: `${SHOTS}/canvas-${width}-${theme}-account.png` });
        await page.keyboard.press('Escape');
        await expect(menu).toHaveCount(0);
        await expect(trigger).toBeFocused();
      });
    });
  }
}
