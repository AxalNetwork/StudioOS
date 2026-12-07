/** D8677 Practice and Expertise recovery in the built Advisor shell, with synthetic Worker responses. */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';

const advisor = { id: 86771, advisor_id: 86771, email: 'advisor@example.test', name: 'Synthetic Advisor', role: 'advisor', is_active: true, kyc_status: 'approved' };
const observed = '2026-12-06T10:00:00Z';
const evidence = process.env.ADVISOR_RECOVERY_EVIDENCE_DIR;
if (evidence) mkdirSync(evidence, { recursive: true });

async function install(page, { theme = 'light', full = false, refused = false, empty = false } = {}) {
  const reads = { bookings: 0, ledger: 0, proof: 0 };
  await page.clock.setFixedTime(new Date(observed));
  await page.addInitScript(({ user, theme, consent }) => {
    localStorage.setItem('token', 'synthetic-advisor-recovery');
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
    if (path === '/api/advisors/me') return send({ uid: 'advisor-sample', display_name: 'Synthetic Advisor', expertise: ['Operations'], sectors: [], is_active: true });
    if (path === '/api/advisors/me/bookings') {
      reads.bookings += 1;
      if (full || (!empty && reads.bookings === 1) || reads.bookings === 3) return send({ error: 'unavailable' }, 503);
      return send({ items: empty ? [] : [{ id: 9, client_user_id: 77, client_name: 'Example venture',
        topic: 'Synthetic clinic', status: 'confirmed', slot_starts_at: '2026-12-06T14:00:00Z' }] });
    }
    if (path === '/api/advisors/me/ledger') {
      reads.ledger += 1;
      return full || (!empty && reads.ledger === 1) ? send({ error: 'unavailable' }, 503)
        : send({ totals: { gross_cents: 0 }, states: { billed: { gross_cents: 0 }, collected: { gross_cents: 0 } } });
    }
    if (path === '/api/advisors/me/availability') return full ? send({}, 503) : send({ timezone: 'UTC' });
    if (path === '/api/advisors/me/engagements') return full ? send({}, 503) : send({ items: empty ? []
      : [{ id: 19, founder_user_id: 77, client_name: 'Example venture', scope_label: 'Synthetic engagement', lane: 'signed' }] });
    if (path === '/api/advisors/me/deliverables') return full ? send({}, 503) : send({ items: [] });
    if (path === '/api/advisors/me/proof') {
      reads.proof += 1;
      if (refused) return send({ code: 'advisor_licence_required' }, 403);
      return reads.proof === 1 ? send({}, 503)
        : send({ items: [{ title: 'Synthetic proof', status: 'attested' }], counts: { attested: 1, self_stated: 0 }, page: { total: 1 } });
    }
    if (path === '/api/advisors/me/services' || path === '/api/advisors/me/thinking') return send({ items: [], counts: {}, page: { total: 0 } });
    if (path === '/api/advisors/me/visibility') return send({ surfaces: [], links: { total: 0 }, requests: { total: 0 } });
    return send({ error: 'unavailable' }, 503);
  });
  return reads;
}

async function capture(page, name) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize().width);
  if (evidence) await page.screenshot({ path: join(evidence, name + '.png'), fullPage: true });
}

for (const width of [1440, 390]) {
  for (const theme of ['light', 'dark']) {
    test(width + ' ' + theme + ' Practice and Expertise recover independently', async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1080 });
      const reads = await install(page, { theme });
      await page.goto('/practice');
      const practice = page.getByTestId('practice-cockpit');
      await expect(practice.getByRole('button', { name: 'Retry 2 sources: sessions and earnings' })).toBeVisible();
      if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/);
      else await expect(page.locator('html')).not.toHaveClass(/dark/);
      await capture(page, 'practice-partial-' + width + '-' + theme);
      const retry = practice.getByRole('button', { name: 'Retry sessions', exact: true });
      await expect(retry).toHaveCount(1);
      await retry.press('Enter');
      await expect(practice.getByText('Synthetic clinic', { exact: true })).toBeVisible();
      await expect(practice.getByRole('heading', { name: /Today/ })).toBeFocused();
      expect(reads.ledger).toBe(1);
      await expect(practice.getByRole('button', { name: 'Retry earnings', exact: true })).toBeVisible();
      await practice.getByRole('button', { name: 'Refresh sessions', exact: true }).click();
      await expect(practice.getByText('Synthetic clinic', { exact: true })).toBeVisible();
      await expect(practice.getByText(/Showing the last successful read/)).toBeVisible();
      await capture(page, 'practice-stale-' + width + '-' + theme);
      await page.goto('/expertise');
      await expect(page.getByTestId('expertise-overview')).toBeVisible();
      const proof = page.getByRole('button', { name: 'Retry proof', exact: true });
      await expect(proof).toHaveCount(1);
      await capture(page, 'expertise-partial-' + width + '-' + theme);
      await proof.press('Enter');
      await expect(page.getByTestId(width === 390 ? 'board-rows-proof' : 'board-grid-proof').getByText('Synthetic proof', { exact: true })).toBeVisible();
      await expect(page.locator('#ex-proof-heading')).toBeFocused();
      await capture(page, 'expertise-recovered-' + width + '-' + theme);
    });
  }
}

test('full failure and confirmed empty remain distinct', async ({ page, browser }) => {
  await install(page, { full: true });
  await page.goto('/practice');
  const failed = page.getByTestId('practice-cockpit');
  await expect(failed.getByRole('button', { name: 'Retry Practice', exact: true })).toHaveCount(1);
  await expect(failed.getByText('Nothing needs attention', { exact: false })).toHaveCount(0);
  const other = await browser.newPage({ baseURL: new URL(page.url()).origin });
  try {
    await install(other, { empty: true });
    await other.goto('/practice');
    await expect(other.getByText('Nothing needs attention in your recorded practice.', { exact: false })).toBeVisible();
  } finally { await other.close(); }
});

test('Expertise refuses a source without retrying it', async ({ page }) => {
  await install(page, { refused: true });
  await page.goto('/expertise');
  await expect(page.locator('#ex-proof')).toContainText('Expertise needs the Advisor licence');
  await expect(page.getByRole('button', { name: 'Retry proof', exact: true })).toHaveCount(0);
});
