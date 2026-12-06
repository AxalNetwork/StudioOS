/**
 * D9831 (#9831, N3 to N8): Remove on /inbox in a browser, at 1440 and 390, light
 * and dark. One row's inline confirm with Keep focused, and a reviewed batch in
 * which one removal is refused (503 `notifications_unreadable`): the page
 * reports the part removed, keeps the failed row, and Try again for the rest
 * sends only that one. Captures go to the test's output folder; nothing here is
 * a committed baseline. Every notice is bracketed sample content.
 *
 *   npm run build   (repo root)
 *   cd frontend && npx playwright test -c tests/visual/playwright.config.mjs inbox_remove_9831
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { NOW, prepare } from './_editor.mjs';

const ago = (days) => new Date(NOW.getTime() - days * 86_400_000).toISOString();
const NEWS = 'followed_entity_news';
const ROWS = [
  { id: 1, type: 'capital_call_issued', title: 'Capital call №3 issued · [Fund II]', body: '[€412,000] called against your commitment. Due [9 Dec].', link: '/funds', read_at: null, created_at: ago(0.1) },
  { id: 2, type: 'agreement_ready', title: 'Agreement ready to sign · [SAFE with Lena Sato]', body: 'Both parties are named. Signing opens in Contracts.', link: '/contracts', read_at: null, created_at: ago(0.2) },
  { id: 3, type: 'advisor_session_booked', title: 'Session booked with [Dr. Jonas Weber], Thu [3 Dec] 10:00', body: 'Pricing review for [Atlas Orchard]. Add an agenda before the call.', link: '/advisors', read_at: null, created_at: ago(1) },
  { id: 4, type: 'dd_report_ready', title: 'Due-diligence report ready · [Atlas Orchard]', body: 'The report from [North Pier Fund] is ready to read.', link: '/dd', read_at: null, created_at: ago(2) },
  { id: 5, type: 'ticket_update', title: 'Ticket [#4127] answered', body: 'Support replied about your data-room export.', link: '/support', read_at: ago(2), created_at: ago(3) },
  { id: 6, type: 'weekly_digest', title: 'Weekly digest · [23 Nov]', body: '', link: null, read_at: ago(5), created_at: ago(6) },
  { id: 7, type: NEWS, title: '[Sample Startup B] raised a seed round', body: 'A company you follow announced its round.', link: '/u/b', read_at: ago(30), created_at: ago(34) },
  { id: 8, type: NEWS, title: '[Sample Founder C] posted a hiring update', body: 'Two roles open in [Lisbon].', link: '/u/c', read_at: ago(30), created_at: ago(37) },
  { id: 9, type: NEWS, title: '[Sample Startup D] shared an update', body: 'Quarterly letter for followers.', link: '/u/d', read_at: ago(30), created_at: ago(41) },
];

async function open(page, request, { width, dark }) {
  const m = await prepare(page, request, { as: 'security' });
  const user = { ...m.security.user, role: 'founder', is_superadmin: false, name: '[Mara Quist]' };
  await page.addInitScript((u) => { localStorage.setItem('user', JSON.stringify(u)); }, user);
  await page.setViewportSize({ width, height: width < 500 ? 844 : 900 });
  const tries = {};
  const sent = [];
  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const p = new URL(req.url()).pathname;
    if (p === '/api/auth/me') return route.fulfill({ json: user });
    if (p === '/api/onboarding/progress') return route.fulfill({ json: { flow: 'founder', completed_at: '2026-10-01' } });
    if (p === '/api/settings/appearance') return route.fulfill({ json: { theme: dark ? 'dark' : 'light' } });
    if (p === '/api/notifications') return route.fulfill({ json: { notifications: ROWS } });
    if (p === '/api/notifications/unread-count') return route.fulfill({ json: { count: 4 } });
    const del = /^\/api\/notifications\/(\d+)$/.exec(p);
    if (del && req.method() === 'DELETE') {
      const id = Number(del[1]);
      sent.push(id);
      tries[id] = (tries[id] || 0) + 1;
      // The second news notice is refused once, as the Worker refuses a table it cannot set up.
      if (id === 8 && tries[id] === 1) {
        return route.fulfill({ status: 503, json: { error: 'notifications_unreadable', message: 'This notification could not be removed right now. Nothing was removed; try again in a moment.' } });
      }
      return route.fulfill({ json: { deleted: 1 } });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto('/inbox');
  await expect(page.getByRole('heading', { name: 'Notifications', level: 1 })).toBeVisible();
  await expect(page.getByText('[Sample Startup B] raised a seed round')).toBeVisible();
  if (dark) await expect(page.locator('html')).toHaveClass(/dark/);
  return { sent };
}

/** Run the reviewed batch with one notice unticked; the refused one is left "Not removed". */
async function partBatch(page) {
  await page.getByTestId('inbox-proposal-accept').click();
  const sheet = page.getByTestId('inbox-review-sheet');
  await expect(sheet).toBeVisible();
  await sheet.getByRole('checkbox', { name: 'Remove: [Sample Startup D] shared an update' }).uncheck();
  await page.getByTestId('inbox-review-remove').click();
  await expect(page.getByTestId('inbox-review-progress')).toContainText('1 of 2 removed. 1 could not be removed.');
  await expect(page.getByTestId('inbox-review-retry')).toBeVisible();
}

for (const width of [1440, 390]) {
  for (const dark of [false, true]) {
    const name = `${width}-${dark ? 'dark' : 'light'}`;

    test(`inline confirm, Keep focused, at ${name}`, async ({ page, request }, info) => {
      await open(page, request, { width, dark });
      if (width < 500) {
        await page.getByRole('button', { name: 'More for: Ticket [#4127] answered' }).click();
        await page.getByTestId('inbox-sheet-remove').click();
        await expect(page.getByTestId('inbox-sheet-confirm')).toBeVisible();
        await expect(page.getByTestId('inbox-sheet-keep')).toBeFocused();
      } else {
        await page.getByRole('button', { name: 'Remove: Ticket [#4127] answered' }).click();
        await expect(page.getByTestId('inbox-confirm-5')).toContainText('Remove this notification?');
        await expect(page.getByTestId('inbox-keep-5')).toBeFocused();
      }
      await page.screenshot({ path: info.outputPath(`inbox-confirm-${name}.png`), fullPage: width >= 500 });
    });

    test(`partial batch failure, then Try again for the rest, at ${name}`, async ({ page, request }, info) => {
      const { sent } = await open(page, request, { width, dark });
      await partBatch(page);
      expect(sent).toEqual([7, 8]);
      // The refused notice is still on the page behind the sheet; the removed one is gone.
      await expect(page.locator('[data-notification-id="8"]')).toHaveCount(1);
      await expect(page.locator('[data-notification-id="7"]')).toHaveCount(0);
      const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).include('[data-testid="inbox-review-sheet"]').analyze();
      expect(axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').flatMap((v) => v.nodes.map((n) => `${v.id} ${n.target.join(' ')}: ${n.any.map((a) => a.message).join('; ')}`))).toEqual([]);
      await page.screenshot({ path: info.outputPath(`inbox-batch-part-${name}.png`) });
      await page.getByTestId('inbox-review-retry').click();
      await expect(page.getByTestId('inbox-review-progress')).toContainText('2 of 2 removed.');
      expect(sent).toEqual([7, 8, 8]);
      if (width < 500) expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    });
  }
}
