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

// The clock is pinned so the follow-up rule (3 days after filing, D9821 part 2) reads the same on every run:
// on 1 Dec the first report has been Received for 4 days.
const NOW = '2026-12-01T12:00:00Z';
// Every load of /help/tickets posts these two on its own; anything else a test sees was sent by what it clicked.
const PAGE_LOAD_POSTS = new Set(['POST /api/public/analytics/pageview', 'POST /api/tickets/sync']);
const sentByClicks = (calls) => calls.filter((c) => !PAGE_LOAD_POSTS.has(c));

async function open(page, request, { width, dark, mine = { items: ITEMS, submitted_last_24h: 1, submission_limit: 5 }, path = '/help/tickets', now = NOW, calls = [] }) {
  const m = await prepare(page, request, { as: 'security' });
  await page.clock.setFixedTime(new Date(now));
  // Catch the mailto link the proposal opens instead of handing it to a mail app.
  await page.addInitScript(() => {
    document.addEventListener('click', (e) => {
      const a = e.target && e.target.closest ? e.target.closest('a[href^="mailto:"]') : null;
      if (a) { window.__mailto = a.href; e.preventDefault(); }
    }, true);
  });
  const user = { ...m.security.user, role: 'founder', is_superadmin: false, name: '[Maya Ruiz]' };
  await page.addInitScript((u) => { localStorage.setItem('user', JSON.stringify(u)); }, user);
  await page.setViewportSize({ width, height: width < 500 ? 844 : 1000 });
  await page.route('**/api/**', async (route) => {
    const p = new URL(route.request().url()).pathname;
    if (route.request().method() !== 'GET') calls.push(`${route.request().method()} ${p}`);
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

// ---------------------------------------------------------------------------
// Part 2 — Eadwyn's follow-up proposal (HC17 A, D to F), at both widths and both themes.
// ---------------------------------------------------------------------------
for (const width of [1440, 390]) {
  for (const dark of [false, true]) {
    const name = `${width}-${dark ? 'dark' : 'light'}`;

    test(`the follow-up: Edit, then Open in mail app with the edited text, nothing sent from the page, at ${name}`, async ({ page, request }, info) => {
      const calls = [];
      const section = await open(page, request, { width, dark, calls });
      const proposal = section.getByRole('group', { name: /^Proposal from Eadwyn: Your report on \[Sample page: Invite link\] has been Received since 27 Nov 2026/ });
      await expect(proposal).toBeVisible();
      await expect(proposal).toContainText('Eadwyn sends nothing');
      await proposal.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`hc17a-${name}.png`), fullPage: true });
      expect((await new AxeBuilder({ page }).include('#security-reports').analyze()).violations.map((v) => v.id)).toEqual([]);
      for (const b of ['Accept', 'Edit', 'Discard']) {
        const box = await proposal.getByRole('button', { name: b, exact: true }).boundingBox();
        if (width < 500) expect(box.height).toBeGreaterThanOrEqual(44);
      }
      // No side scroll at 390 with the proposal open.
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

      await proposal.getByRole('button', { name: 'Edit', exact: true }).click();
      const editing = section.getByRole('group', { name: 'Proposal from Eadwyn: Edit the follow-up before it opens' });
      const box = editing.getByRole('textbox', { name: 'Follow-up draft' });
      await expect(box).toHaveValue(/sec_aaaaaaaaaaaaaaaaaaaa[^]*27 Nov 2026[^]*still reads Received/);
      await expect(box).not.toHaveValue(/revoked on Monday/);
      await page.screenshot({ path: info.outputPath(`hc17d-${name}.png`), fullPage: true });
      await box.fill('[My own follow-up words.]');
      await editing.getByRole('button', { name: 'Open in mail app' }).click();

      const done = section.getByRole('status', { name: 'Follow-up opened in your mail app' });
      await expect(done).toContainText('[My own follow-up words.]');
      await expect(done).toContainText('Eadwyn sent nothing. If you press Send, it goes to security@axal.vc from your own mail.');
      await page.screenshot({ path: info.outputPath(`hc17e-${name}.png`), fullPage: true });
      const mailto = new URL(await page.evaluate(() => window.__mailto));
      expect(mailto.protocol + mailto.pathname).toBe('mailto:security@axal.vc');
      expect(mailto.searchParams.get('subject')).toBe('Follow-up on security report sec_aaaaaaaaaaaaaaaaaaaa');
      expect(mailto.searchParams.get('body')).toBe('[My own follow-up words.]');
      expect(sentByClicks(calls)).toEqual([]);
    });

    test(`the follow-up: Discard says so, holds for a day in this browser, then returns, at ${name}`, async ({ page, request }, info) => {
      const calls = [];
      const section = await open(page, request, { width, dark, calls });
      const proposal = section.getByTestId('sr-fup');
      await proposal.getByRole('button', { name: 'Discard' }).click();
      const note = section.getByTestId('sr-fup-dismissed');
      await expect(note).toHaveAttribute('role', 'status');
      await expect(note).toContainText('Proposal dismissed.');
      await expect(note).toContainText('Nothing was drafted or sent. Eadwyn proposes it again only if a report stays Received for another day.');
      await page.screenshot({ path: info.outputPath(`hc17f-${name}.png`), fullPage: true });
      expect(await page.evaluate(() => window.__mailto || null)).toBeNull();

      // Same browser, 23 hours later: still held.
      await page.clock.setFixedTime(new Date(Date.parse(NOW) + 23 * 3600 * 1000));
      await page.reload();
      await expect(section.getByRole('heading', { name: 'Your security reports' })).toBeVisible();
      await expect(section.locator('[data-report="sec_aaaaaaaaaaaaaaaaaaaa"]').first()).toBeAttached();
      await expect(section.getByTestId('sr-fup')).toHaveCount(0);
      // A day after the Discard, the report still Received: the proposal is back.
      await page.clock.setFixedTime(new Date(Date.parse(NOW) + 25 * 3600 * 1000));
      await page.reload();
      await expect(section.getByTestId('sr-fup')).toBeVisible();
      expect(sentByClicks(calls)).toEqual([]);
    });
  }
}

test('the follow-up waits for 3 days and for a report still Received', async ({ page, request }) => {
  // 29 Nov: the Received report is two days old, so nothing is proposed.
  const early = await open(page, request, { width: 1440, dark: false, now: '2026-11-29T12:00:00Z' });
  await expect(early.locator('[data-report="sec_aaaaaaaaaaaaaaaaaaaa"]').first()).toBeAttached();
  await expect(early.getByTestId('sr-fup')).toHaveCount(0);
});

test('Accept opens the mail app with the draft as written: reference, affected and filed date only', async ({ page, request }) => {
  const calls = [];
  const section = await open(page, request, { width: 1440, dark: false, calls });
  await section.getByTestId('sr-fup').getByRole('button', { name: 'Accept' }).click();
  await expect(section.getByTestId('sr-fup-done')).toBeVisible();
  const body = new URL(await page.evaluate(() => window.__mailto)).searchParams.get('body');
  expect(body).toBe('Hello, I sent report sec_aaaaaaaaaaaaaaaaaaaa about [Sample page: Invite link] on 27 Nov 2026. It still reads Received. Could you confirm it reached you?');
  expect(sentByClicks(calls)).toEqual([]);
});

// ─────────────────────────────────────────────── continuation (11 Dec): thresholds, actions at 390, storage

test('a return visit: nothing one second before 3 days in Received, the proposal from the first eligible instant', async ({ page, request }) => {
  // Filed 27 Nov 09:14:00 UTC (D1's text has no zone and is UTC).
  const calls = [];
  const section = await open(page, request, { width: 1440, dark: false, now: '2026-11-30T09:13:59Z', calls });
  await expect(section.locator('[data-report="sec_aaaaaaaaaaaaaaaaaaaa"]').first()).toBeAttached();
  await expect(section.getByTestId('sr-fup')).toHaveCount(0);
  await page.clock.setFixedTime(new Date('2026-11-30T09:14:00Z'));
  await page.reload();
  await expect(section.getByTestId('sr-fup')).toBeVisible();
  await expect(section.getByTestId('sr-fup')).toContainText('Received since 27 Nov 2026');
  expect(sentByClicks(calls)).toEqual([]);
});

for (const dark of [false, true]) {
  test(`at 390 ${dark ? 'dark' : 'light'}: Open a ticket stays the primary action, Report another issue secondary, no sideways scroll`, async ({ page, request }) => {
    const section = await open(page, request, { width: 390, dark });
    const ticket = page.getByRole('link', { name: 'Open a ticket' }).first();
    const report = section.getByRole('button', { name: 'Report another issue' });
    await expect(ticket).toBeVisible();
    await expect(report).toBeVisible();
    const look = (l) => l.evaluate((el) => ({ bg: getComputedStyle(el).backgroundColor, weight: Number(getComputedStyle(el).fontWeight), top: el.getBoundingClientRect().top, h: el.getBoundingClientRect().height }));
    const [t, r] = [await look(ticket), await look(report)];
    const VIOLET_600 = /^(oklch\(0\.541 0\.281 293\.009\)|rgb\(124, 58, 237\))$/; // the page's one filled action
    expect(t.bg).toMatch(VIOLET_600);
    expect(r.bg).not.toMatch(VIOLET_600);
    expect(t.weight).toBeGreaterThan(r.weight);
    expect(t.top).toBeLessThan(r.top);
    expect(r.h).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}

test('browser storage that throws: the proposal, Discard and the report drawer still work; nothing is kept', async ({ page, request }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.addInitScript(() => {
    const get = Storage.prototype.getItem, set = Storage.prototype.setItem;
    Storage.prototype.getItem = function (k) { if (String(k).startsWith('axal.securityReports.')) throw new DOMException('denied', 'SecurityError'); return get.call(this, k); };
    Storage.prototype.setItem = function (k, v) { if (String(k).startsWith('axal.securityReports.')) throw new DOMException('full', 'QuotaExceededError'); return set.call(this, k, v); };
  });
  const calls = [];
  const section = await open(page, request, { width: 1440, dark: false, calls });
  await expect(section.getByTestId('sr-fup')).toBeVisible();
  await section.getByTestId('sr-fup').getByRole('button', { name: 'Discard' }).click();
  await expect(section.getByTestId('sr-fup-dismissed')).toContainText('Proposal dismissed.');
  await visibleOpen(page, 'sec_bbbbbbbbbbbbbbbbbbbb').click();
  const drawer = page.getByRole('dialog');
  await expect(drawer).toBeVisible();
  await expect(drawer).toContainText('Being looked at');
  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  // Nothing could be kept, so the next visit proposes it again.
  await page.reload();
  await expect(section.getByTestId('sr-fup')).toBeVisible();
  expect(errors).toEqual([]);
  expect(sentByClicks(calls)).toEqual([]);
});
