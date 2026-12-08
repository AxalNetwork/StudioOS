/**
 * D9834 (#9834 part 1, canvas "Eadwyn Rail Shell", ERL-01 to ERL-04, ERL-12, ERL-13, ERL-17, ERL-35 to
 * ERL-41) — the working Eadwyn rail in a real browser, on HQ › Security (`_security_seed.ts`), at a desk
 * (1440) and on a phone (390), in light and in dark.
 *
 * The bar is the Security pass's: ZERO serious or critical axe violations (WCAG 2.0, 2.1 and 2.2 A and AA) in
 * the rail and in its settings sheet, and no page wider than its viewport. The proposals read is answered
 * here with two synthetic rows, or with a 500 for Unavailable, so every state is drawn; nothing runs a model.
 *
 * Screenshots are written only when `EADWYN_RAIL_SHOTS` names a folder outside the repository (a person
 * reading the build); none is a baseline and none is committed (README.md).
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { manifest, prepare } from './_editor.mjs';

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const DESK = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const SHOTS = process.env.EADWYN_RAIL_SHOTS || '';
const ROWS = [
  { uid: 'rp-synthetic-1', rail_page: 'HQ · Security', rail_option: 'summarise:security', record_ref: null, kind: 'draft', payload: {}, model: null, usage_log_id: null, status: 'proposed', decided_payload: null, decided_at: null, created_at: '2026-12-06 09:40:00' },
  { uid: 'rp-synthetic-2', rail_page: 'HQ · Security', rail_option: 'explain:drill', record_ref: null, kind: 'proposal', payload: {}, model: null, usage_log_id: null, status: 'proposed', decided_payload: null, decided_at: null, created_at: '2026-12-05 16:05:00' },
];

const setTheme = async (request, theme) => {
  const m = await manifest(request);
  const res = await request.put('/api/settings/appearance', { headers: { Authorization: `Bearer ${m.security.token}` }, data: { theme } });
  expect(res.ok()).toBe(true);
};

async function open(page, request, { viewport = DESK, proposals = ROWS, status = 200 } = {}) {
  await page.setViewportSize(viewport);
  await prepare(page, request, { as: 'security' });
  await page.route(/\/api\/ai\/rail\/proposals\?/, (route) => route.fulfill({
    status, contentType: 'application/json', body: JSON.stringify(status === 200 ? { proposals } : { error: 'synthetic_failure' }),
  }));
  await page.goto('/admin/security?tab=overview');
  await expect(page.getByTestId('hq-security-page')).toBeVisible();
  await page.waitForLoadState('networkidle');
}

async function blocking(page, scope) {
  const builder = new AxeBuilder({ page }).withTags(TAGS).include(scope);
  if (await page.locator('[role="dialog"]').count()) builder.include('[role="dialog"]');
  const r = await builder.analyze();
  return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.impact} ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
}

const fits = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };

for (const theme of ['light', 'dark']) {
  test.describe(`in ${theme}`, () => {
    test.beforeEach(async ({ request }) => setTheme(request, theme));
    test.afterEach(async ({ request }) => setTheme(request, 'light'));

    test(`desk (${theme}): collapsed on the visit, then the rail, then its settings sheet`, async ({ page, request }) => {
      await open(page, request);
      const rail = page.getByTestId('hq-security-rail');
      await expect(rail).toHaveAttribute('data-collapsed', 'true');
      await expect(rail.getByTestId('badge-worker-rail-spine')).toHaveText('2');
      await shot(page, `erl-security-spine-1440-${theme}`);
      await rail.getByTestId('button-worker-rail-toggle').click();
      await expect(rail.getByRole('heading', { name: /Proposals waiting/ })).toBeVisible();
      await expect(rail.getByTestId('text-worker-rail-waiting')).toHaveText('· 2');
      await expect(rail.getByRole('button', { name: /^Review: / })).toHaveCount(2);
      await expect(rail.locator('textarea, input:not([type="checkbox"])')).toHaveCount(0);
      expect(await blocking(page, '[data-testid="hq-security-rail"]')).toEqual([]);
      expect(await fits(page)).toBe(true);
      await shot(page, `erl-security-rail-1440-${theme}`);
      await rail.getByRole('button', { name: 'Eadwyn settings' }).click();
      const sheet = rail.getByRole('dialog', { name: 'Eadwyn settings' });
      await expect(sheet).toBeVisible();
      await expect(sheet.getByRole('switch', { name: 'Eadwyn on this page' })).toHaveAttribute('aria-checked', 'true');
      await expect(sheet.getByRole('button', { name: '‹ Back' })).toBeFocused();
      expect(await blocking(page, '[data-testid="hq-security-rail"]')).toEqual([]);
      await shot(page, `erl-security-settings-1440-${theme}`);
      await page.keyboard.press('Escape');
      await expect(sheet).toHaveCount(0);
      await expect(rail.getByRole('button', { name: 'Eadwyn settings' })).toBeFocused();
    });

    test(`desk (${theme}): Unavailable keeps the page working`, async ({ page, request }) => {
      await open(page, request, { status: 500 });
      const rail = page.getByTestId('hq-security-rail');
      await rail.getByTestId('button-worker-rail-toggle').click();
      const block = rail.getByTestId('worker-rail-state-unavailable');
      await expect(block).toContainText('Eadwyn is unavailable.');
      await expect(block).toContainText('Everything on this page still works. Nothing was charged.');
      await expect(rail).not.toContainText('None waiting');
      await expect(page.getByTestId('hq-security-page')).toBeVisible();
      expect(await blocking(page, '[data-testid="hq-security-rail"]')).toEqual([]);
      await shot(page, `erl-security-unavailable-1440-${theme}`);
    });

    test(`phone (${theme}): no rail column, and the page is no wider than the screen`, async ({ page, request }) => {
      await open(page, request, { viewport: PHONE, proposals: [] });
      await expect(page.getByTestId('hq-security-rail')).toBeHidden();
      expect(await fits(page)).toBe(true);
      await shot(page, `erl-security-phone-390-${theme}`);
    });
  });
}
