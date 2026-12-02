/**
 * D9265 (#9265) — the Investor, Advisor and Operating Partner previews in a real
 * browser, at a desk (1440 × 900) and on a phone (390 × 844), light and dark, as
 * `Studio Home Role Previews Page.dc.html` draws them (SRP02 to SRP08, SRP20 to
 * SRP26, SRP30, SRP31). What it holds:
 *   · the role, one labelled Sample and its verb are in the first screen, ahead
 *     of the withheld summary, at both widths (main: the first Investor "Needs
 *     you" near y=1084 on a phone);
 *   · the verb opens a read-only sheet whose next steps are off; Back to Studio
 *     and Escape return focus to the same verb, and the status says so;
 *   · Customise is not the page's primary: Studio options › Arrange modules
 *     opens main's editor;
 *   · no page is wider than the phone, in light or dark.
 *
 * A Super Admin previews each shell. Every read is answered here; the sample
 * itself is bundled and asks for nothing. No baseline is drawn.
 */
import { test, expect } from '@playwright/test';
import { prepare } from './_editor.mjs';

test.setTimeout(120_000);

const DESK = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const USER = { id: 1, role: 'admin', is_super_admin: 1, name: 'Admin Test', email: 'hq@example.test', email_verified: true, is_active: true };
const ROLES = {
  investor: { verb: 'Review deal', sheet: 'Sample deal · [Atlas Orchard]', first: 'Ask for the data room' },
  advisor: { verb: 'Open session', sheet: 'Sample session · [Maya Ruiz]', first: 'Join the call' },
  partner: { verb: 'Open engagement', sheet: 'Sample engagement · [Atlas Orchard]', first: 'Message the client' },
};
const MODULES = { modules: [{ key: 'a', title: 'First module', sizes: ['full'] }, { key: 'b', title: 'Second module', sizes: ['full'] }], groups: [] };
const LAYOUT = (profile) => ({ profile, source: 'default', layout: [{ key: 'a', size: 'full' }, { key: 'b', size: 'full' }], revision: null, updated_at: null, dropped: [] });

async function open(page, request, { role, viewport = DESK, theme = 'light' }) {
  await page.setViewportSize(viewport);
  await prepare(page, request);
  await page.addInitScript(({ u, mode }) => {
    try { localStorage.setItem('user', JSON.stringify(u)); localStorage.setItem('viewMode', mode); } catch { /* storage off */ }
  }, { u: USER, mode: role });
  await page.route((u) => u.hostname === '127.0.0.1' && u.pathname.startsWith('/api/'), async (route) => {
    const p = new URL(route.request().url()).pathname;
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (p === '/api/auth/me') return json(USER);
    if (p === '/api/settings/appearance') return json({ theme });
    if (p === '/api/onboarding/checklist') return json({ meta: { tour_seen_at: '2026-11-01 09:00:00' } });
    // The Dashboard needs its own payload before any home draws (its fallback says so otherwise).
    if (p === '/api/dashboard') return json({ user: USER });
    if (p === '/api/studio/modules') return json(MODULES);
    if (p === '/api/studio/layout') return json(LAYOUT(role));
    return json({});
  });
  await page.goto('/studio');
  if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/);
  await expect(page.getByTestId('role-sample-attention')).toBeVisible();
  await page.waitForLoadState('networkidle');
}

const bottom = (locator) => locator.evaluate((el) => el.getBoundingClientRect().bottom + window.scrollY);
const top = (locator) => locator.evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
const wide = (page) => page.evaluate(() => document.documentElement.scrollWidth);

for (const [role, r] of Object.entries(ROLES)) {
  for (const [name, viewport] of [['desk', DESK], ['phone', PHONE]]) {
    test.describe(`${role} preview at ${name} width`, () => {
      test('the role, the sample and its verb are in the first screen, ahead of the withheld parts', async ({ page, request }) => {
        await open(page, request, { role, viewport });
        const verb = page.getByTestId('button-role-sample-open');
        await expect(verb).toHaveText(r.verb);
        expect(await bottom(verb), 'the verb is below the first screen').toBeLessThanOrEqual(viewport.height);
        expect(await top(verb)).toBeLessThan(await top(page.getByTestId('role-sample-withheld')));
        await expect(page.getByTestId('button-studio-customise')).toHaveCount(0);
        await expect(page.getByTestId('role-sample-attention')).toContainText('Sample');
        expect(await wide(page)).toBeLessThanOrEqual(viewport.width);
        if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/${role}-${name}.png`, fullPage: true });
      });

      test('the verb opens a read-only sheet; Back to Studio returns focus to it and says so', async ({ page, request }) => {
        await open(page, request, { role, viewport });
        const verb = page.getByTestId('button-role-sample-open');
        await verb.click();
        const sheet = page.getByTestId('role-sample-sheet');
        await expect(sheet).toContainText(r.sheet);
        await expect(sheet.getByRole('button', { name: r.first })).toHaveAttribute('aria-disabled', 'true');
        expect(await wide(page)).toBeLessThanOrEqual(viewport.width);
        if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/${role}-${name}-sheet.png` });
        await page.getByTestId('button-role-sample-back').click();
        await expect(sheet).toHaveCount(0);
        await expect(verb).toBeFocused();
        await expect(page.getByTestId('status-role-sample')).toHaveText('Sample closed. You are back on Studio.');
        await verb.press('Enter');
        await expect(sheet).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(verb).toBeFocused();
      });

      test('Studio options › Arrange modules opens main\'s editor', async ({ page, request }) => {
        await open(page, request, { role, viewport });
        await page.getByTestId('button-studio-options').click();
        await page.getByTestId('menuitem-arrange-modules').click();
        await expect(page.getByTestId('studio-modules')).toHaveAttribute('data-editing', 'true');
      });

      test('dark: the first screen still leads with the sample and fits the width', async ({ page, request }) => {
        await open(page, request, { role, viewport, theme: 'dark' });
        expect(await bottom(page.getByTestId('button-role-sample-open'))).toBeLessThanOrEqual(viewport.height);
        expect(await wide(page)).toBeLessThanOrEqual(viewport.width);
        if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/${role}-${name}-dark.png`, fullPage: true });
      });
    });
  }
}
