/**
 * D9821 (#9821, HC17 to HC21): "Your security reports" on /help/tickets in a browser, at 1440 and 390, light and dark.
 * The keyboard opens a report, Escape closes it and focus is back on that report's row; "Follow it" lands with the
 * report highlighted and focused; a failed read says so while the tickets above still show. The /mine replies have the
 * shape main's route returns; every name and sentence is bracketed sample content. Captures go to the test's output
 * folder; nothing here is a committed baseline.
 *
 *   npm run build   (repo root)
 *   cd frontend && npx playwright test -c tests/visual/playwright.config.mjs security_reports_9821
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';

const row = (over) => ({
  uid: 'sec_aaaaaaaaaaaaaaaaaaaa', affected: '[Sample page: Invite link]', status: 'open', severity: null,
  what_happened: '[An invite link I revoked on Monday still let a former contractor join the team page.]', how_to_reproduce: null,
  unreadable: false, created_at: '2026-11-27 09:14:00', updated_at: '2026-11-27 09:14:00', acknowledged_at: null, resolved_at: null,
  hq_note: null, hq_note_at: null, hq_note_unreadable: false, ...over,
});
const ITEMS = [
  row({}),
  row({ uid: 'sec_bbbbbbbbbbbbbbbbbbbb', affected: '[Sample page: Data room activity log]', status: 'acknowledged', created_at: '2026-11-18 10:00:00', acknowledged_at: '2026-11-19 08:30:00', updated_at: '2026-11-19 08:30:00', what_happened: '[The activity log showed the email of an investor invited to a different data room.]' }),
  row({ uid: 'sec_cccccccccccccccccccc', affected: '[Sample feature: Deck share link]', status: 'resolved', how_to_reproduce: '[Open a deck share link in a private window.]', created_at: '2026-11-10 12:00:00', acknowledged_at: '2026-11-10 13:00:00', resolved_at: '2026-11-14 16:00:00', updated_at: '2026-11-14 16:00:00', what_happened: '[A deck share link opened without asking for the viewer’s email.]' }),
];
const TICKETS = [{ id: 412, title: '[Data room invite link shows as expired for one investor]', status: 'open', type: 'bug', priority: 'medium', created_at: '2026-11-30T10:00:00Z', updated_at: '2026-12-01T10:00:00Z', github_issue_number: 41 }];

async function open(page, request, { width, dark, mine = { items: ITEMS, submitted_last_24h: 1, submission_limit: 5 }, path = '/help/tickets' }) {
  const m = await prepare(page, request, { as: 'security' });
  const user = { ...m.security.user, role: 'founder', is_superadmin: false, name: '[Maya Ruiz]' };
  await page.addInitScript((u) => { localStorage.setItem('user', JSON.stringify(u)); }, user);
  await page.setViewportSize({ width, height: width < 500 ? 844 : 1000 });
  await page.route('**/api/**', async (route) => {
    const p = new URL(route.request().url()).pathname;
    if (p === '/api/auth/me') return route.fulfill({ json: user });
    if (p === '/api/onboarding/progress') return route.fulfill({ json: { flow: 'founder', completed_at: '2026-10-01' } });
    if (p === '/api/settings/appearance') return route.fulfill({ json: { theme: dark ? 'dark' : 'light' } });
    if (p === '/api/tickets') return route.fulfill({ json: TICKETS });
    if (p === '/api/tickets/sync') return route.fulfill({ json: { github_configured: true, tickets: TICKETS } });
    if (p === '/api/help/security-reports/mine') {
      return mine === 500 ? route.fulfill({ status: 500, json: { detail: 'Something went wrong loading this. The failure has been logged.' } }) : route.fulfill({ json: mine });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto(path);
  await expect(page.getByRole('heading', { name: 'Your tickets', level: 1 })).toBeVisible();
  if (dark) await expect(page.locator('html')).toHaveClass(/dark/);
  return page.getByTestId('security-reports');
}

const visibleOpen = (page, uid) => page.locator(`[data-report-open="${uid}"]:visible`);

for (const width of [1440, 390]) {
  for (const dark of [false, true]) {
    const name = `${width}-${dark ? 'dark' : 'light'}`;

    test(`the section, a report opened and closed by keyboard, at ${name}`, async ({ page, request }, info) => {
      const section = await open(page, request, { width, dark });
      await expect(section.getByRole('heading', { name: 'Your security reports', level: 2 })).toBeVisible();
      await expect(section).toContainText('Being looked at');
      await expect(section).toContainText('Fixed');
      await section.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`hc17-${name}.png`), fullPage: true });
      const axe = await new AxeBuilder({ page }).include('#security-reports').analyze();
      expect(axe.violations.map((v) => v.id)).toEqual([]);

      const target = visibleOpen(page, 'sec_bbbbbbbbbbbbbbbbbbbb');
      const box = await target.boundingBox();
      if (width < 500) expect(box.height).toBeGreaterThanOrEqual(44);
      await target.focus();
      await page.keyboard.press('Enter');
      const dialog = page.getByRole('dialog', { name: '[Sample page: Data room activity log]' });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('heading', { level: 2 })).toBeFocused();
      await expect(dialog.getByTestId('sr-not-given')).toBeVisible();
      await expect(dialog.locator('[data-step="done"]')).toContainText('Not yet');
      await expect(dialog.locator('[data-step="looked"]')).toContainText('19 Nov 2026');
      // Tab stays inside the dialog.
      for (let i = 0; i < 6; i += 1) {
        await page.keyboard.press('Tab');
        expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
      }
      await page.screenshot({ path: info.outputPath(`hc18-${name}.png`) });
      const dAxe = await new AxeBuilder({ page }).include('[data-testid="sr-drawer"]').analyze();
      expect(dAxe.violations.map((v) => v.id)).toEqual([]);
      if (width < 500) {
        const db = await dialog.boundingBox();
        expect(db.width).toBeLessThanOrEqual(width);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      }
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(target).toBeFocused();
    });

    test(`Follow it lands highlighted and focused; a failed read keeps the tickets, at ${name}`, async ({ page, request }, info) => {
      const section = await open(page, request, { width, dark, path: '/help/tickets?report=sec_cccccccccccccccccccc#security-reports' });
      const lit = visibleOpen(page, 'sec_cccccccccccccccccccc');
      await expect(lit).toBeFocused();
      await expect(section.locator('[data-highlight="yes"]:visible')).toHaveCount(1);
      await expect(section).toContainText('Just sent');
      await page.screenshot({ path: info.outputPath(`hc17c-${name}.png`) });

      await page.unrouteAll({ behavior: 'ignoreErrors' });
      const failed = await open(page, request, { width, dark, mine: 500 });
      await expect(failed).toContainText('Your security reports could not be read.');
      await expect(failed).not.toContainText('You have not sent a security report');
      await expect(page.getByText('[Data room invite link shows as expired for one investor]')).toBeVisible();
      await failed.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`hc19-unreadable-${name}.png`) });

      await page.unrouteAll({ behavior: 'ignoreErrors' });
      const empty = await open(page, request, { width, dark, mine: { items: [], submitted_last_24h: 0, submission_limit: 5 } });
      await expect(empty).toContainText('You have not sent a security report.');
      await empty.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`hc19-empty-${name}.png`) });
    });
  }
}
