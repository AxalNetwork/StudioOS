/**
 * #8989 — Schedule a session on My practice › Group sessions returns keyboard
 * focus to the button that opened it, at 1440 and 390, light and dark. At 390
 * that button is the sticky Schedule bar. S39 found (2026-12-08) that Escape
 * closed the sheet there but left focus nowhere, because the bar was unmounted
 * while the sheet was open. Each test opens the sheet from the keyboard and
 * closes it three ways (Escape, the sheet's Cancel, and Back to group sessions
 * after a scheduled session). Each time, focus must land on the same visible
 * Schedule button.
 *
 * Every `/api/` request is answered here with synthetic data (bracketed text,
 * made-up ids). The one POST, schedule, is answered by the stub and recorded.
 * Nothing leaves 127.0.0.1, and no model runs.
 */
import { test, expect } from '@playwright/test';
import { prepare } from './_editor.mjs';
import { ADMIN } from './_approvals.mjs';

const NOW = new Date('2026-12-08T12:00:00Z');
const DESK = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const OPTIONS = {
  support_types: [{ key: 'mindfulness', label: 'Mindfulness and grounding' }],
  languages: ['en'], timezones: ['Europe/Lisbon'],
  // The Worker's LIMITS (routes/wellbeing_group_sessions.ts), as schedule_options carries them.
  limits: { title: [3, 120], description: 2000, duration: [15, 240], capacity: [2, 50], cancellationHours: [0, 168], leadMinutes: 60, horizonDays: 365 },
};
const SCHEDULED = {
  uid: 'gs-new', title: '[Grounding circle]', state: 'open', capacity: 8, seats_left: 8, timezone: 'Europe/Lisbon',
  starts_at: '2026-12-15T18:00:00.000Z', ends_at: '2026-12-15T19:00:00.000Z', duration_minutes: 60, language: 'en',
  support_type: { key: 'mindfulness', label: 'Mindfulness and grounding' }, description: null,
  cancellation: { hours: 24, cutoff_at: '2026-12-14T18:00:00.000Z', rule: '[rule]' }, cancelled: null,
};

async function install(page, { theme, log }) {
  await page.addInitScript((u) => { try { localStorage.setItem('user', JSON.stringify(u)); } catch { /* storage off */ } }, ADMIN);
  const sessions = [];
  await page.route((u) => u.hostname === '127.0.0.1' && u.pathname.startsWith('/api/'), async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (path === '/api/auth/me') return json(ADMIN);
    if (path === '/api/settings/appearance') return json({ theme });
    if (path === '/api/wellbeing/experts/me/group-sessions' && req.method() === 'POST') {
      log.push(`POST ${path}`);
      sessions.unshift(SCHEDULED);
      return json(SCHEDULED, 201);
    }
    if (path === '/api/wellbeing/experts/me/group-sessions') return json({ eligible: true, sessions, schedule_options: OPTIONS });
    if (req.method() !== 'GET') { log.push(`${req.method()} ${path}`); return json({ detail: 'Not answered by this stub.' }, 403); }
    return json({});
  });
}

async function open(page, request, { viewport, dark, log }) {
  await page.setViewportSize(viewport);
  await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
  await prepare(page, request);
  await page.clock.setFixedTime(NOW);
  const theme = dark ? 'dark' : 'light';
  await page.addInitScript((t) => { try { localStorage.setItem('axal_appearance_v1', JSON.stringify({ theme: t })); } catch { /* storage off */ } }, theme);
  await install(page, { theme, log });
  await page.goto('/wellbeing/practice/group-sessions');
  await expect(page.getByTestId('wellbeing-group-sessions')).toBeVisible();
}

/** The one visible Schedule button: the header's at 1440, the sticky bar's at 390. */
const scheduleButton = (page) => page.locator('[data-testid="button-schedule-session"]:visible');

async function openSheet(page) {
  const btn = scheduleButton(page);
  await expect(btn).toHaveCount(1);
  await btn.focus();
  await page.keyboard.press('Enter');
  const sheet = page.getByTestId('schedule-flow');
  await expect(sheet).toBeVisible();
  await expect(page.locator('#gs-kind')).toBeFocused();
  return sheet;
}

for (const [label, viewport] of [['1440', DESK], ['390', PHONE]]) {
  for (const dark of [false, true]) {
    const tag = `${label}-${dark ? 'dark' : 'light'}`;
    const phone = viewport === PHONE;

    test(`${tag}: Escape closes Schedule a session and returns focus to the Schedule button`, async ({ page, request }) => {
      const log = [];
      await open(page, request, { viewport, dark, log });
      if (phone) await expect(page.getByTestId('group-sessions-sticky')).toBeVisible();
      await openSheet(page);
      if (phone) await expect(page.getByTestId('group-sessions-sticky')).toBeHidden();
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('schedule-flow')).toHaveCount(0);
      await expect(scheduleButton(page)).toBeFocused();
      if (phone) await expect(page.getByTestId('group-sessions-sticky').getByTestId('button-schedule-session')).toBeFocused();
      expect(log).toEqual([]);
    });

    test(`${tag}: Cancel, on a fresh page, closes Schedule a session and returns focus to the Schedule button`, async ({ page, request }) => {
      const log = [];
      await open(page, request, { viewport, dark, log });
      const sheet = await openSheet(page);
      await sheet.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(page.getByTestId('schedule-flow')).toHaveCount(0);
      await expect(scheduleButton(page)).toBeFocused();
      if (phone) await expect(page.getByTestId('group-sessions-sticky').getByTestId('button-schedule-session')).toBeFocused();
      expect(log).toEqual([]);
    });

    test(`${tag}: a scheduled session, then Back to group sessions, returns focus to the Schedule button`, async ({ page, request }) => {
      const log = [];
      await open(page, request, { viewport, dark, log });
      const sheet = await openSheet(page);
      await page.locator('#gs-title').fill('[Grounding circle]');
      await page.locator('#gs-date').fill('2026-12-15');
      await page.locator('#gs-time').fill('18:00');
      await sheet.getByTestId('schedule-review').click();
      await sheet.getByTestId('schedule-send').click();
      await expect(sheet.getByTestId('schedule-done')).toContainText('[Grounding circle] is scheduled');
      expect(log).toEqual(['POST /api/wellbeing/experts/me/group-sessions']);
      await sheet.getByRole('button', { name: 'Back to group sessions' }).click();
      await expect(page.getByTestId('schedule-flow')).toHaveCount(0);
      await expect(scheduleButton(page)).toBeFocused();
      await expect(page.getByTestId('wellbeing-group-sessions')).toContainText('[Grounding circle]');
    });
  }
}
