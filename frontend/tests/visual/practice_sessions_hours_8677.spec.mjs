/**
 * D8677 part 6 (#8677): Practice Sessions when only the hours read fails, in the built Advisor shell at 1440 and 390,
 * light and dark, with synthetic Worker responses. The three hours tiles say Unavailable, the sessions and the weekly
 * cap stay, and Read your hours again, reached by keyboard, brings the counts back.
 *
 *   cd frontend && npx playwright test -c tests/visual/playwright.config.mjs practice_sessions_hours_8677
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';

const advisor = { id: 86776, advisor_id: 86776, email: 'advisor@example.test', name: 'Synthetic Advisor', role: 'advisor', is_active: true, kyc_status: 'approved' };
const observed = '2026-12-06T10:00:00Z';
const evidence = process.env.PRACTICE_SESSIONS_EVIDENCE_DIR;
if (evidence) mkdirSync(evidence, { recursive: true });

async function install(page, theme) {
  const state = { failHours: true, hoursReads: 0, bookingReads: 0 };
  await page.clock.setFixedTime(new Date(observed));
  await page.addInitScript(({ user, theme, consent }) => {
    localStorage.setItem('token', 'synthetic-practice-sessions');
    localStorage.setItem('user', JSON.stringify(user));
    localStorage.setItem('viewMode', 'advisor');
    localStorage.setItem('axal_appearance_v1', JSON.stringify({ theme }));
    localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version: consent, decided: true, categories: { essential: true } }));
  }, { user: advisor, theme, consent: CONSENT_VERSION });
  await page.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort('blockedbyclient'));
  await page.route('**/api/**', async (route) => {
    const { pathname: path } = new URL(route.request().url());
    const send = (json, status = 200) => route.fulfill({ json, status });
    if (path === '/api/auth/me' || path === '/api/me') return send(advisor);
    if (path === '/api/settings/appearance') return send({ theme });
    if (path === '/api/onboarding/progress') return send({ completed_at: observed });
    if (path === '/api/advisors/me/bookings') {
      state.bookingReads += 1;
      return send({ items: [{ id: 9, client_user_id: 77, client_name: 'Example venture', topic: 'Synthetic clinic', status: 'confirmed', slot_starts_at: '2026-12-06T14:00:00Z', slot_ends_at: '2026-12-06T15:00:00Z' }] });
    }
    if (path === '/api/advisors/me/slots') {
      state.hoursReads += 1;
      return state.failHours ? send({ error: 'unavailable' }, 503)
        : send({ items: [{ id: 7, status: 'open', starts_at: '2026-12-07T14:00:00Z', ends_at: '2026-12-07T15:00:00Z' }] });
    }
    if (path === '/api/advisors/me/availability') return send({ weekly_paid_cap: 4, buffer_minutes: 15, min_notice_hours: 24, blackouts: [], timezone: 'UTC', configured: true, revision: 'r-1' });
    if (path === '/api/advisors/me/session-types' || path === '/api/advisors/me/booking-links') return send({ items: [] });
    return send({ error: 'unavailable' }, 503);
  });
  return state;
}

for (const width of [1440, 390]) {
  for (const theme of ['light', 'dark']) {
    test(`${width} ${theme} a failed hours read is Unavailable, never zero, and recovers`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1080 });
      const state = await install(page, theme);
      await page.goto('/practice/sessions');
      const hours = page.getByRole('region', { name: 'Your hours' });
      await expect(hours.getByText('your hours could not be read')).toHaveCount(3);
      await expect(hours.getByText('Unavailable', { exact: true })).toHaveCount(3);
      await expect(hours.getByText('paid sessions, self-set')).toBeVisible();
      await expect(page.getByTestId('session-card-9')).toBeVisible();
      if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/);
      const capture = async (name) => {
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        const axe = await new AxeBuilder({ page }).include('section[aria-labelledby="sessions-hours"]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
        expect(axe.violations.filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => [v.id, v.nodes.map((n) => n.html)])).toEqual([]);
        if (evidence) await page.screenshot({ path: join(evidence, `${name}-${width}-${theme}.png`), fullPage: true });
      };
      await capture('hours-unavailable');
      const before = state.bookingReads;
      state.failHours = false;
      const retry = hours.getByRole('button', { name: 'Read your hours again', exact: true });
      await retry.focus();
      await expect(retry).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(hours.getByText('0 slots in the grid')).toHaveCount(0);
      await expect(hours.getByTestId('slot-pr4-7')).toBeVisible();
      await expect(hours.getByText('Unavailable', { exact: true })).toHaveCount(0);
      expect(state.bookingReads, 'the sessions are not read again').toBe(before);
      await capture('hours-recovered');
    });
  }
}
