/** D9820: mounted HQ inbox, synthetic receipts, and SE-13–SE-19 layout evidence. */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';

const path = '/admin/security/reports';
const now = '2026-12-04T12:00:00Z';
const admin = { id: 98201, name: 'Example HQ', email: 'hq@example.test', role: 'admin', is_active: true, kyc_status: 'approved', is_super_admin: 1, is_superadmin: true };
const reports = ['Example billing page', 'Example invites page', 'Example account page'].map((affected, index) => ({
  uid: 'sec_demo_' + index, affected, status: index < 2 ? 'open' : 'resolved',
  created_at: index === 0 ? '2026-12-02 07:00:00' : '2026-12-03 09:00:00',
  updated_at: '2026-12-03 09:00:00', acknowledged_at: null, resolved_at: null,
  reporter: index === 1 ? null : { name: 'Ari Example', email: 'ari@example.test' },
  unreadable: index === 1, what_happened: index === 1 ? null : 'A synthetic description for the layout fixture.', how_to_reproduce: null,
  answered_by: index === 0 ? 'Lee Example' : null, severity: index === 0 ? 'high' : null,
}));

async function openInbox(page, { theme = 'light', plainAdmin = false, branch = false, fromBell = false } = {}) {
  const viewer = {
    ...admin,
    ...(plainAdmin || branch ? { is_super_admin: 0, is_superadmin: false } : {}),
    ...(branch ? { branch: { code: 'example', name: 'Example studio' } } : {}),
  };
  const items = structuredClone(reports);
  const journal = [];
  let reads = 0;
  let verified = false;
  await page.clock.setFixedTime(new Date(now));
  await page.addInitScript(({ user, color, version }) => {
    localStorage.setItem('token', 'synthetic-security-reports');
    localStorage.setItem('user', JSON.stringify(user));
    localStorage.setItem('viewMode', 'admin');
    localStorage.setItem('hqView', '1');
    localStorage.setItem('axal_appearance_v1', JSON.stringify({ theme: color }));
    localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version, decided: true, categories: { essential: true } }));
  }, { user: viewer, color: theme, version: CONSENT_VERSION });
  await page.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort('blockedbyclient'));
  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const send = (json, status = 200) => route.fulfill({ status, json });
    if (url.pathname === '/api/auth/me' || url.pathname === '/api/me') return send(viewer);
    if (url.pathname === '/api/settings/appearance') return send({ theme });
    if (url.pathname === '/api/onboarding/progress') return send({ completed_at: now });
    if (url.pathname === '/api/notifications/unread-count') return send({ count: 1 });
    if (url.pathname === '/api/notifications') return send({
      notifications: [{ id: 1, title: 'A security report came in', body: 'Open it in HQ › Security › Reports.',
        link: path, kind: 'security_report', created_at: now, read_at: now }],
    });
    if (url.pathname === '/api' + path) {
      reads += 1;
      return plainAdmin ? send({ detail: 'Super admin required' }, 403) : send({ items, complete: true });
    }
    if (url.pathname === '/api/auth/step-up' && req.method() === 'POST') {
      verified = req.postDataJSON().totp_code === '123456';
      return verified ? send({ ok: true, stepped_up_at: now }) : send({ error: 'Invalid authenticator code' }, 401);
    }
    if (url.pathname.startsWith('/api' + path + '/') && req.method() === 'PATCH') {
      if (!verified) return send({ code: 'step_up_required' }, 403);
      verified = false;
      const uid = url.pathname.split('/').at(-1);
      const item = items.find((report) => report.uid === uid);
      if (!item) return send({ code: 'not_found' }, 404);
      const { status } = req.postDataJSON();
      item.status = status;
      item.updated_at = now;
      journal.push({ report: uid, status });
      return send({ ok: true, uid, status });
    }
    return send({ error: 'not_found' }, 404);
  });
  await page.goto(fromBell ? '/admin/security' : path);
  return { journal, readCount: () => reads };
}

const evidence = process.env.SECURITY_REPORTS_EVIDENCE_DIR;
if (evidence) mkdirSync(evidence, { recursive: true });

async function capture(page, label) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize().width);
  const violations = await new AxeBuilder({ page }).include('[data-testid="hq-security-reports"]')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(violations.violations.filter(({ impact }) => impact === 'serious' || impact === 'critical')
    .map(({ id, nodes }) => [id, nodes.map(({ target }) => target)])).toEqual([]);
  if (evidence) await page.screenshot({ path: join(evidence, label + '.png'), fullPage: true });
}

for (const width of [1440, 390]) {
  for (const theme of ['light', 'dark']) {
    test(width + ' ' + theme + ': list, detail and inline step-up', async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
      const { journal } = await openInbox(page, { theme });
      const heading = page.getByRole('heading', { name: 'Security reports', exact: true });
      await expect(heading).toBeVisible();
      if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/);
      else await expect(page.locator('html')).not.toHaveClass(/dark/);
      const inbox = page.getByTestId('hq-security-reports');
      await expect(inbox.getByText('2 open · oldest filed 2 days, 5 hours ago')).toBeVisible();
      await expect(inbox.getByRole('button', { name: 'Open 2', exact: true })).toBeVisible();
      await capture(page, width + '-' + theme + '-inbox');
      await inbox.getByRole('button', { name: /^Example billing page/ }).press('Enter');
      const detail = page.getByTestId('security-report-detail');
      await expect(detail.getByText('A synthetic description for the layout fixture.')).toBeVisible();
      await capture(page, width + '-' + theme + '-detail');
      const next = detail.getByRole('button', { name: 'Acknowledge', exact: true });
      expect((await next.boundingBox()).height).toBeGreaterThanOrEqual(48);
      await next.press('Enter');
      const review = page.getByTestId('security-report-move');
      await review.getByRole('button', { name: 'Acknowledge', exact: true }).press('Enter');
      const code = review.getByLabel('Code from your authenticator app');
      await expect(code).toBeFocused();
      await code.fill('000000');
      await code.press('Enter');
      await expect(review.getByRole('alert')).toContainText('Acknowledged is still chosen');
      await expect(code).toBeFocused();
      expect(journal).toEqual([]);
      await capture(page, width + '-' + theme + '-wrong-code');
      await code.fill('123456');
      await code.press('Enter');
      await expect(review).toHaveCount(0);
      expect(journal).toEqual([{ report: 'sec_demo_0', status: 'acknowledged' }]);
      if (width === 390) {
        // #9820: Back returns keyboard focus to the row that opened the report, never to <body>.
        await detail.getByRole('button', { name: 'Back to security reports' }).press('Enter');
        await expect(inbox.getByRole('button', { name: /^Example billing page/ })).toBeFocused();
      }
      await expect(inbox.getByRole('button', { name: 'Open 1', exact: true })).toBeVisible();
    });
  }
}

test('the bell opens the mounted inbox and a plain Admin cannot read reports', async ({ page, browser }) => {
  await openInbox(page, { fromBell: true });
  // The fixture answers one unread notification, and the bell's name carries the count once it is read
  // (bellLabel, D8682). Waiting for that name makes the click follow the count read instead of racing it.
  await page.getByRole('button', { name: 'Notifications, 1 unread', exact: true }).click();
  await page.getByText('A security report came in', { exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Security reports', exact: true })).toBeVisible();
  const separate = await browser.newPage({ baseURL: new URL(page.url()).origin });
  try {
    const refused = await openInbox(separate, { plainAdmin: true });
    await expect(separate.getByTestId('super-admin-only-notice')).toBeVisible();
    expect(refused.readCount()).toBe(0);
  } finally {
    await separate.close();
  }
});

test('a branch administrator gets the HQ-only refusal before any report read', async ({ page }) => {
  const refused = await openInbox(page, { branch: true });
  await expect(page.getByTestId('branch-security-reports-refused')).toHaveText('Security reports are kept at Axal VC HQ only.');
  expect(refused.readCount()).toBe(0);
});
