/**
 * D9785 (#9785) — HQ › Platform › Incidents in a real browser, at a desk (1440 × 900) and on a phone (390 × 844),
 * light and dark, as PL-17 to PL-20, PL-22 D to F and PL-23 B draw it.
 *
 * What it holds:
 *   · Detected and Published are drawn apart, with the publish primary and "View the public status page";
 *   · the publish sheet's preview and its confirm ("cannot be edited or withdrawn") at both widths, no page wider than
 *     the screen, every control at least 44 px on the phone;
 *   · a failed published read is Unreadable, never the empty state;
 *   · axe finds no serious or critical violation on the console or the sheet.
 *
 * Every read is answered here; the page is the built SPA that `server.ts` serves. Every title is made up and
 * bracketed. No baseline is drawn; set SHOTS_DIR to keep screenshots.
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';

test.setTimeout(120_000);

const DESK = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const USER = { id: 1, role: 'admin', is_super_admin: 1, name: 'Super Admin A', email: 'sa@example.test', email_verified: true, is_active: true };

const upd = (id, status, body, at) => ({ id, status, body, created_at: at, created_by: { id: 1, name: 'Super Admin A' } });
const LIST = {
  window_days: 90,
  incidents: [
    { id: 3, title: '[Sign-in emails delayed]', severity: 'major', status: 'identified', affected_services: ['Sign-in sessions'], created_at: '2026-11-28 16:40:00', resolved_at: null, created_by: { id: 1, name: 'Super Admin A' },
      updates: [upd(31, 'investigating', '[Some sign-in emails are arriving late.]', '2026-11-28 16:40:00'), upd(32, 'identified', '[We found the cause in email delivery.]', '2026-11-28 18:05:00')] },
    { id: 2, title: '[Slow file uploads]', severity: 'minor', status: 'monitoring', affected_services: ['File storage'], created_at: '2026-11-27 09:14:00', resolved_at: null, created_by: { id: 1, name: 'Super Admin A' },
      updates: [upd(21, 'monitoring', '[A fix is in place and uploads are back to normal speed.]', '2026-11-27 11:30:00')] },
    { id: 1, title: '[Search results incomplete]', severity: 'minor', status: 'resolved', affected_services: ['Search'], created_at: '2026-11-12 10:02:00', resolved_at: '2026-11-12 13:20:00', created_by: { id: 1, name: 'Super Admin A' },
      updates: [upd(11, 'resolved', '[Search is complete again.]', '2026-11-12 13:20:00')] },
  ],
};
const SUMMARY = {
  health: {
    state: 'degraded',
    detected: [
      { key: 'k1', kind: 'webhook', severity: 'critical', title: 'The [payment] webhook refused 12 deliveries in a row', since: '2026-11-29T13:40:00Z', remediation: { surface: { href: '/admin/platform/payments', label: 'Webhooks' } } },
      { key: 'k2', kind: 'dlq', severity: 'medium', title: '12 dead letters are waiting', since: '2026-11-29T13:58:00Z' },
    ],
    unknown: [], not_detected: [], published: { available: true, count: 2, window_days: 7 },
  },
};
const SERVICES = { services: ['API and database', 'Sign-in sessions', 'Rate limiting', 'File storage', 'Search', 'Background jobs'].map((name) => ({ name, status: name === 'Sign-in sessions' ? 'degraded' : 'operational' })) };

async function open(page, request, { viewport = DESK, theme = 'light', list = 'ok' } = {}) {
  await page.setViewportSize(viewport);
  await prepare(page, request);
  await page.addInitScript((u) => { try { localStorage.setItem('user', JSON.stringify(u)); } catch { /* storage off */ } }, USER);
  await page.route((u) => u.hostname === '127.0.0.1' && u.pathname.startsWith('/api/'), async (route) => {
    const p = new URL(route.request().url()).pathname;
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (p === '/api/auth/me') return json(USER);
    if (p === '/api/settings/appearance') return json({ theme });
    if (p === '/api/onboarding/checklist') return json({ meta: { tour_seen_at: '2026-11-01 09:00:00' } });
    if (p === '/api/admin/platform/incidents') return list === 'down' ? json({ detail: 'The published incidents could not be read.', code: 'incidents_unreadable' }, 503) : json(LIST);
    if (p === '/api/admin/platform/summary') return json(SUMMARY);
    if (p === '/api/public/status') return json(SERVICES);
    return json({});
  });
  await page.goto('/admin/platform/incidents');
  if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/);
  await expect(page.getByTestId('hq-incidents')).toBeVisible();
  await page.waitForLoadState('networkidle');
}

const wide = (page) => page.evaluate(() => document.documentElement.scrollWidth);
const serious = async (page, include) => {
  const r = await new AxeBuilder({ page }).include(include).analyze();
  return r.violations.filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => `${v.id}: ${v.nodes.map((n) => `${n.target.join(' ')} (${n.any?.[0]?.message || n.failureSummary || ''})`).join(', ')}`);
};

for (const [name, viewport] of [['desk', DESK], ['phone', PHONE]]) {
  for (const theme of ['light', 'dark']) {
    test(`${name} ${theme}: the console, the publish sheet and its confirm`, async ({ page, request }) => {
      await open(page, request, { viewport, theme });
      await expect(page.getByRole('heading', { level: 1, name: 'Incidents' })).toBeVisible();
      await expect(page.getByTestId('inc-detected-row')).toHaveCount(2);
      await expect(page.getByTestId('inc-card')).toHaveCount(2);
      await expect(page.getByTestId('inc-count')).toHaveText(/published in the last 7 days, entered by hand/);
      expect(await wide(page)).toBeLessThanOrEqual(viewport.width);
      expect(await serious(page, '[data-testid="hq-incidents"]')).toEqual([]);
      if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/incidents-${name}-${theme}.png`, fullPage: true });

      await page.getByTestId('inc-detected-draft').first().click();
      const sheet = page.getByTestId('inc-publish-sheet');
      await expect(sheet).toBeVisible();
      await page.getByTestId('inc-publish-title').fill('[Checkout confirmations delayed]');
      await sheet.getByLabel('API and database').check();
      await expect(page.getByTestId('inc-preview-rows')).toContainText('Operational → Outage');
      expect(await wide(page)).toBeLessThanOrEqual(viewport.width);
      if (name === 'phone') {
        const small = await sheet.locator('button, input[type="checkbox"] >> xpath=..').evaluateAll((els) => els
          .filter((el) => el.offsetParent !== null).map((el) => el.getBoundingClientRect()).filter((r) => r.height < 43.5).length);
        expect(small, 'every target in the sheet is at least 44 px').toBe(0);
      }
      expect(await serious(page, '[data-testid="inc-publish-sheet"]')).toEqual([]);
      if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/publish-${name}-${theme}.png`, fullPage: false });
      await page.getByTestId('inc-publish-review').click();
      await expect(page.getByTestId('inc-publish-confirm')).toContainText('It cannot be edited or withdrawn; a correction is a new update.');
      if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/confirm-${name}-${theme}.png`, fullPage: false });
    });
  }

  test(`${name}: the update sheet warns before it reopens a resolved incident`, async ({ page, request }) => {
    await open(page, request, { viewport });
    await page.getByTestId('inc-resolved-toggle').click();
    await page.getByTestId('inc-card-update').last().click();
    await page.getByTestId('inc-update-status-investigating').click();
    await expect(page.getByTestId('inc-update-reopen')).toContainText('reopens this incident in public');
    expect(await wide(page)).toBeLessThanOrEqual(viewport.width);
    expect(await serious(page, '[data-testid="inc-update-sheet"]')).toEqual([]);
    if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/update-reopen-${name}.png`, fullPage: false });
  });

  test(`${name}: a failed published read is Unreadable, never the empty state`, async ({ page, request }) => {
    await open(page, request, { viewport, list: 'down' });
    await expect(page.getByTestId('inc-unreadable')).toContainText('This is not an empty list.');
    await expect(page.getByTestId('inc-empty')).toHaveCount(0);
    await expect(page.getByTestId('inc-publish')).toBeVisible();
    if (process.env.SHOTS_DIR) await page.screenshot({ path: `${process.env.SHOTS_DIR}/unreadable-${name}.png`, fullPage: true });
  });
}
