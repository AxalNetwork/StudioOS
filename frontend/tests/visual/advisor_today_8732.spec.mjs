/** D8732 (#8732): Advisor Studio's Today in the built SPA, with synthetic bookings, at 1440 and 390, light and dark, for a viewer in Berlin and one in New York. A session opens by keyboard and gives focus back to its row; two on one day with the same person and topic stay apart; dates follow the viewer; changed, unreadable, refused and gone bookings say so. */
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';

test.use({ actionTimeout: 10_000 });
const NOW = '2026-11-26T08:10:00Z';
const advisor = { id: 87321, advisor_id: 87321, email: 'advisor@example.test', name: 'Synthetic Advisor', role: 'advisor', is_active: true, kyc_status: 'approved' };
const booking = (id, start, end, extra = {}) => ({ id, status: 'confirmed', topic: 'Founder clinic', client_user_id: 77, client_name: 'Synthetic Founder', notes: `Notes of session ${id}.`, slot_starts_at: start, slot_ends_at: end, ...extra });

async function install(page, theme) {
  const state = {
    bookings: [
      booking(41, '2026-11-26T09:00:00Z', '2026-11-26T09:45:00Z'),
      booking(44, '2026-11-26T13:30:00Z', '2026-11-26T14:15:00Z'),
      // Half past midnight on the 27th in Berlin, the evening of the 26th in New York.
      booking(47, '2026-11-26T23:30:00Z', '2026-11-27T00:15:00Z'),
    ],
    item: {}, asked: [], slotReads: 0, layoutHeld: null,
  };
  await page.clock.setFixedTime(new Date(NOW));
  await page.addInitScript(({ user, mode, consent }) => {
    localStorage.setItem('token', 'synthetic-advisor-today');
    localStorage.setItem('user', JSON.stringify(user));
    localStorage.setItem('viewMode', 'advisor');
    localStorage.setItem('axal_appearance_v1', JSON.stringify({ theme: mode }));
    localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version: consent, decided: true, categories: { essential: true } }));
  }, { user: advisor, mode: theme, consent: CONSENT_VERSION });
  await page.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort('blockedbyclient'));
  const copyOf = (b) => ({
    id: `advisor_booking:${b.id}`, kind: 'advisor_booking', source_id: b.id, title: 'Advisor session — Founder clinic', status: b.status, cancel_reason: b.cancel_reason ?? null,
    start_at: b.slot_starts_at, end_at: b.slot_ends_at, location_uri: null, time_zone: null,
  });
  await page.route('**/api/**', async (route) => {
    const { pathname: path } = new URL(route.request().url());
    const send = (json, status = 200) => route.fulfill({ json, status });
    if (path === '/api/auth/me' || path === '/api/me') return send(advisor);
    if (path === '/api/settings/appearance') return send({ theme });
    if (path === '/api/onboarding/progress') return send({ completed_at: NOW });
    if (path === '/api/advisors/me') return send({ uid: 'advisor-sample', display_name: 'Synthetic Advisor', expertise: ['Operations'], sectors: [], is_active: true });
    if (path === '/api/advisors/me/bookings') return send({ items: state.bookings });
    if (path === '/api/calendar/events') return send({ items: state.bookings.map(copyOf), sources: [{ kind: 'advisor_booking', ok: true, error: null }] });
    if (path.startsWith('/api/advisors/advisor-sample/slots')) { state.slotReads += 1; return send({ items: [{ id: 7, starts_at: '2026-11-26T15:00:00Z', ends_at: '2026-11-26T15:45:00Z', capacity: 1, taken: 0 }] }); }
    const item = path.match(/^\/api\/calendar\/item\/advisor_booking\/(\d+)$/);
    if (item) {
      const id = Number(item[1]); state.asked.push(id);
      if (state.item[id]) return send(...state.item[id]);
      const b = state.bookings.find((x) => x.id === id);
      return send({ item: { ...copyOf(b), notes: b.notes, href: '/practice/sessions', my_role: { code: 'giving', words: 'You give this session' }, can: { rsvp: false, reschedule: false, cancel: false, copy: true },
        people: [{ name: 'Synthetic Advisor', profile: 'Advisor', stands: 'Invited', answer: null }, { name: b.client_name, profile: 'Founder', stands: 'Invited', answer: null }], pushed_to: [] } });
    }
    // Studio draws its modules once the saved layout has answered; a test may hold that answer back.
    if (path === '/api/studio/layout') { await state.layoutHeld; return send({ error: 'unavailable' }, 503); }
    const prep = path.match(/^\/api\/advisors\/bookings\/(\d+)\/preparation$/);
    if (prep) return send({ booking_id: Number(prep[1]), preparation: { state: 'not_recorded', questions: [], materials: [], revision: 0, updated_at: null } });
    return send({ error: 'unavailable' }, 503);
  });
  return state;
}

const VIEWS = [
  { width: 1440, theme: 'light', zone: 'Europe/Berlin' }, { width: 1440, theme: 'dark', zone: 'America/New_York' },
  { width: 390, theme: 'light', zone: 'America/New_York' }, { width: 390, theme: 'dark', zone: 'Europe/Berlin' },
];
for (const { width, theme, zone } of VIEWS) {
  test.describe(`${width}-${theme}`, () => {
    const berlin = zone === 'Europe/Berlin';
    const first = berlin ? ['10:00', '10:45'] : ['04:00', '04:45'], second = berlin ? ['14:30', '15:15'] : ['08:30', '09:15'];
    test.use({ timezoneId: zone, viewport: { width, height: width === 390 ? 844 : 1000 } });

    test(`Today at ${width} ${theme} in ${zone}`, async ({ page }, info) => {
      const state = await install(page, theme);
      const today = page.getByTestId('advisor-today'), row = (id) => page.getByTestId(`link-today-row-${id}`), drawer = page.getByRole('dialog', { name: 'Advisor session — Founder clinic' });
      const check = async (name, scope) => {
        const { violations } = await new AxeBuilder({ page }).include(scope).analyze();
        expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`), name).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name}: no sideways scroll`).toBe(true);
        await page.screenshot({ path: info.outputPath(`${name}-${width}-${theme}.png`) });
      };
      // The row's own words; a phone has no room for the action word.
      const named = (times, detail, status, action) => `${times.join('–')} ${width === 390 ? '· ' : ''}45 min Synthetic Founder ${detail} ${status}${width === 390 ? '' : ` ${action}`}`;
      const backOn = async (id) => { await expect(page).toHaveURL(/\/studio$/); await expect(row(id)).toBeFocused(); await expect(row(id), 'the focused row is on screen').toBeInViewport({ ratio: 0.9 }); };

      await page.goto('/studio');
      await expect(row(41)).toBeVisible({ timeout: 30_000 });
      if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/);
      // The viewer's own day and clock.
      await expect(page.getByTestId('advisor-today-day')).toContainText('Thu 26 Nov 2026');
      await expect(page.getByTestId('advisor-today-day')).toContainText(berlin ? 'From 09:10 · Berlin time (UTC+1)' : 'From 03:10 · New York time (UTC-5)');
      await expect(row(41)).toHaveAccessibleName(named(first, 'Founder clinic · Advisor session · No place recorded', 'Confirmed', 'Open session'));
      await expect(row(44)).toHaveAccessibleName(named(second, 'Founder clinic · Advisor session · No place recorded', 'Confirmed', 'Open session'));
      await expect(row(47)).toHaveCount(berlin ? 0 : 1);
      await expect(today.getByRole('group', { name: /^Open slot, .*not booked$/ })).toBeVisible();
      if (width === 390) for (const id of [41, 44]) expect((await row(id).boundingBox()).height).toBeGreaterThanOrEqual(44);
      await row(41).scrollIntoViewIfNeeded();
      await check('today', '[data-testid="advisor-today"]');

      // Each of the two opens its own booking by keyboard, and Escape or Close gives focus back to that row.
      for (const [id, times, leave] of [[41, first, 'Escape'], [44, second, 'Close']]) {
        await row(id).focus();
        const scrolled = await page.evaluate(() => document.querySelector('[data-app-scroll]').scrollTop);
        expect(scrolled, 'Today sits below the fold').toBeGreaterThan(0);
        await page.keyboard.press('Enter');
        expect(await page.evaluate(() => window.history.state.usr.scroll)).toBe(scrolled);
        await expect(page).toHaveURL(new RegExp(`/calendar/item/advisor_booking/${id}$`));
        await expect(drawer.getByTestId('cal-item-notes')).toContainText(`Notes of session ${id}.`);
        await expect(drawer.getByTestId('cal-item-when')).toContainText(`${times.join('–')} · 45 min`);
        await expect(drawer.getByTestId('cal-item-changed')).toHaveCount(0);
        expect(await drawer.evaluate((n) => n.contains(document.activeElement)), 'focus starts inside').toBe(true);
        if (id === 41) await check('session', '[role="dialog"]');
        if (leave === 'Escape') {
          // The slow case: Today has answered while the saved layout, and so the rows, has not.
          let release; state.layoutHeld = new Promise((done) => { release = done; });
          const slots = state.slotReads;
          await page.keyboard.press('Escape');
          await expect(page.getByTestId('studio-grid-loading')).toBeVisible();
          await expect.poll(() => state.slotReads).toBeGreaterThan(slots);
          await page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); }));
          release(); state.layoutHeld = null;
        }
        else { await drawer.getByRole('button', { name: 'Close' }).focus(); await page.keyboard.press('Enter'); }
        await backOn(id);
      }
      expect([...new Set(state.asked)]).toEqual([41, 44]);

      // Cannot be read: the state, what Today read, Try again, and the way back.
      state.item[41] = [{ error: 'unreadable', detail: 'This item could not be read.' }, 503];
      await page.keyboard.press('Shift+Tab');
      await row(41).focus();
      await page.keyboard.press('Enter');
      const fallback = page.getByTestId('cal-item-fallback'), drawerState = page.getByTestId('cal-item-state');
      await expect(fallback).toContainText(`From your Today list: Synthetic Founder · ${first.join('–')} · Thu 26 Nov`);
      await expect(page.getByTestId('cal-item-state')).toContainText('could not be read');
      await expect(fallback.getByRole('link', { name: /Open Thu 26 Nov in Calendar/ })).toHaveAttribute('href', '/calendar/agenda?date=2026-11-26');
      await check('unreadable', '[role="dialog"]');
      delete state.item[41];
      await drawerState.getByRole('button', { name: /^(Retry|Try again)$/ }).press('Enter');
      await expect(page.getByTestId('cal-item-notes')).toContainText('Notes of session 41.');
      await page.keyboard.press('Escape');
      await backOn(41);

      // Not this advisor's any more: refused, with the same dated words.
      state.item[41] = [{ error: 'not_party', detail: 'You are not part of this item.' }, 404];
      await page.keyboard.press('Enter');
      await expect(fallback).toBeVisible();
      await expect(page.getByText('Notes of session 41.')).toHaveCount(0);
      await check('refused', '[role="dialog"]');
      await fallback.getByRole('button', { name: 'Back to Studio' }).press('Enter');
      await backOn(41);
      delete state.item[41];

      // Cancelled after Today was read: the drawer says it changed, and the row comes back cancelled, still focused.
      state.bookings[1] = { ...state.bookings[1], status: 'cancelled', cancelled_by: 'client', cancel_reason: 'Travel clash' };
      await row(44).focus();
      await page.keyboard.press('Enter');
      await expect(page.getByTestId('cal-item-changed')).toContainText(`Studio showed this as Confirmed at ${berlin ? '09:10' : '03:10'}. This is the current record.`);
      await expect(page.getByTestId('cal-item-cancel-reason')).toContainText('Travel clash');
      await check('changed', '[role="dialog"]');
      await page.keyboard.press('Escape');
      await backOn(44);
      await expect(row(44)).toHaveAccessibleName(named(second, 'Cancelled by the founder · ‘Travel clash’', 'Cancelled', 'View'));
      await check('cancelled', '[data-testid="advisor-today"]');

      // Gone altogether: focus goes to the card's heading, never to nothing.
      await page.keyboard.press('Enter');
      await expect(drawer).toBeVisible();
      state.bookings.splice(1, 1);
      await page.keyboard.press('Escape');
      await expect(page).toHaveURL(/\/studio$/);
      await expect(page.getByTestId('studio-tile-today').getByRole('heading', { level: 3 })).toBeFocused();
      await expect(row(44)).toHaveCount(0);
    });
  });
}
