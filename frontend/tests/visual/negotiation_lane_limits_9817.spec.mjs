/** D9817 — normal Partner Pipeline entry with synthetic negotiation responses. */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';

const observed = '2026-12-05T14:30:00Z';
const user = { id: 98171, partner_id: 98171, email: 'partner@example.test', name: 'Synthetic Partner', role: 'partner', is_active: true, kyc_status: 'approved' };
const target = '/api/partner/pipeline/negotiations';
const evidence = process.env.NEGOTIATION_LIMITS_EVIDENCE_DIR;
if (evidence) mkdirSync(evidence, { recursive: true });

function row(id, founder, stage, ball, days) {
  return { quote_id: id, quote_uid: `neg-${id}`, founder_name: founder, price: 7300,
    need_category: 'Retainer', negotiation: { stage, ball, open: true, open_question: 'Scope', days_stalled: days }, terms: [] };
}

async function openBoard(page, { theme = 'light', partial = false, refuse = false, firstFailed = false } = {}) {
  const rows = [
    row(1, 'Paper Birch', 'terms', 'us', 9),
    row(2, 'Alder Studio', 'terms', 'them', 2),
    row(3, 'Maple Works', 'legal', 'us', 8),
  ];
  const limits = { scoping: null, terms: 1, legal: 1, ready_to_sign: 0 };
  const changes = {};
  const writes = [];
  await page.clock.setFixedTime(new Date(observed));
  await page.addInitScript(({ user, theme, version }) => {
    localStorage.setItem('token', 'synthetic-lane-limits');
    localStorage.setItem('user', JSON.stringify(user));
    localStorage.setItem('viewMode', 'partner');
    localStorage.setItem('axal_appearance_v1', JSON.stringify({ theme }));
    localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version, decided: true, categories: { essential: true } }));
  }, { user, theme, version: CONSENT_VERSION });
  await page.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort('blockedbyclient'));
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    const send = (json, status = 200) => route.fulfill({ json, status });
    if (pathname === '/api/auth/me' || pathname === '/api/me') return send(user);
    if (pathname === '/api/settings/appearance') return send({ theme });
    if (pathname === '/api/onboarding/progress') return send({ completed_at: observed });
    if (pathname === target) {
      if (firstFailed || searchParams.has('cursor')) return send({ detail: 'Synthetic unreadable page' }, 503);
      return send({
        items: rows, wip_limits: limits, wip_limit_changes: changes, totals_complete: true,
        next_cursor: partial ? 'another-page' : null, live_count: rows.length,
        live_value_dollars: rows.reduce((amount, record) => amount + record.price, 0),
        awaiting_us_count: 2, awaiting_them_count: 1, stalled_count: 2,
      });
    }
    if (pathname.startsWith(target + '/wip-limits/')) {
      const stage = pathname.split('/').pop();
      const { limit } = request.postDataJSON();
      writes.push([stage, limit]);
      if (refuse) return send({ detail: 'Synthetic permission refusal' }, 403);
      limits[stage] = limit;
      changes[stage] = { set_by_name: 'Avery Birch', set_at: observed };
      return send({ stage, limit, ...changes[stage] });
    }
    if (request.method() === 'PUT' && pathname === target + '/1') {
      const patch = request.postDataJSON();
      writes.push([1, patch]);
      Object.assign(rows[0].negotiation, patch);
      return send(rows[0]);
    }
    return send({ items: [] });
  });
  await page.goto('/pipeline/negotiations');
  return writes;
}

async function capture(page, name) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize().width);
  if (evidence) await page.screenshot({ path: join(evidence, name + '.png'), fullPage: true });
}

for (const width of [1440, 390]) {
  for (const theme of ['light', 'dark']) {
    test(`${width} ${theme}: counts, advisory move and firm limit editor`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 1080 });
      const writes = await openBoard(page, { theme });
      if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/);
      else await expect(page.locator('html')).not.toHaveClass(/dark/);
      const layout = page.getByTestId(width === 390 ? 'negotiation-stage-list' : 'negotiation-lanes');
      await expect(layout.getByText('2 of 1 · 1 over', { exact: true })).toBeVisible();
      if (width === 390) {
        // PP-14: the stage selector carries the ratio and the marker, and stays inside the phone.
        const stages = layout.getByRole('radiogroup', { name: 'Stage' });
        await expect(stages.getByRole('radio', { name: 'Terms, 2 of 1, 1 over', exact: true })).toHaveText('Terms 2/1 ▲');
        await expect(stages.getByRole('radio', { name: 'Legal, 1 of 1, full', exact: true })).toHaveText('Legal 1/1 ■');
        const fits = await stages.evaluate((group) => {
          const inside = (el, box) => el.getBoundingClientRect().left >= box.left && el.getBoundingClientRect().right <= box.right;
          return [...group.children].map((stage) => stage.offsetHeight >= 44 && inside(stage, group.getBoundingClientRect())
            && [...stage.children].every((words) => inside(words, stage.getBoundingClientRect())));
        });
        expect(fits).toEqual([true, true, true, true]);
      }
      await capture(page, `board-${width}-${theme}`);
      const basis = layout.getByRole('button', { name: 'How Terms is counted' });
      await basis.press('Enter');
      await expect(basis).toHaveAttribute('aria-expanded', 'true');
      const explanation = page.locator(`[id="${await basis.getAttribute('aria-controls')}"]`);
      await expect(explanation).toBeVisible();
      await expect(explanation).toContainText('Counts every open negotiation');
      await layout.getByRole('button', { name: 'Show stalled in Terms' }).click();
      await expect(layout.getByText('Alder Studio', { exact: true })).toHaveCount(0);
      await expect(layout.getByText('2 of 1 · 1 over', { exact: true })).toBeVisible();
      await layout.getByRole('button', { name: 'Move Paper Birch on to Legal' }).click();
      await expect.poll(() => writes).toEqual([[1, { stage: 'legal' }]]);
      const opener = page.getByTestId('action-negotiations-lane-limits');
      await opener.press('Enter');
      const sheet = page.getByTestId('negotiation-lane-limits');
      await expect(sheet).toBeVisible();
      await expect(sheet.getByRole('heading', { name: 'Lane limits · for the whole firm' })).toBeVisible();
      await capture(page, `sheet-${width}-${theme}`);
      // PP-13: Legal's limit predates #9819, so who set it is Not recorded, never a guessed setter.
      await expect(sheet.getByTestId('lane-limit-attribution-legal')).toHaveText('Not recorded · who set it');
      const form = sheet.getByRole('form', { name: 'Change limit for Terms' });
      const input = form.getByRole('textbox', { name: 'Limit for Terms', exact: true });
      if (width === 390) await form.getByRole('button', { name: 'Decrease limit for Terms' }).click();
      else await input.fill('0');
      await expect(input).toHaveValue('0');
      await form.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(form.getByText('Saved', { exact: true })).toBeVisible();
      await expect(form.getByText(/Set by Avery Birch/)).toBeVisible();
      await form.getByRole('button', { name: 'Clear', exact: true }).click();
      await expect(input).toHaveValue('');
      // #9819: a cleared limit keeps who cleared it, and says Cleared, not Set.
      await expect(form.getByTestId('lane-limit-attribution-terms')).toContainText('Cleared by Avery Birch · Cleared on');
      expect(writes).toEqual([[1, { stage: 'legal' }], ['terms', 0], ['terms', null]]);
      await page.keyboard.press('Escape');
      await expect(sheet).toBeHidden();
      await expect(opener).toBeFocused();
    });
  }
}

test('partway failure retains cards, leaves Over absent and supports read-only refusal', async ({ page }) => {
  await openBoard(page, { partial: true, refuse: true });
  await expect(page.getByTestId('partial-read')).toContainText('The rest could not be read');
  await expect(page.getByTestId('negotiation-lanes').getByText('Over', { exact: false })).toHaveCount(0);
  await expect(page.getByText('Alder Studio', { exact: true })).toBeVisible();
  await page.getByTestId('action-negotiations-lane-limits').click();
  const sheet = page.getByTestId('negotiation-lane-limits');
  const form = sheet.getByRole('form', { name: 'Change limit for Terms' });
  const input = form.getByRole('textbox', { name: 'Limit for Terms', exact: true });
  await input.fill('2');
  await form.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(sheet.getByText(/Only partner accounts on this firm/)).toBeVisible();
  await expect(input).toBeDisabled();
  await expect(sheet.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
});

test('first-page unreadability disables the editor and never paints limit counts', async ({ page }) => {
  await openBoard(page, { firstFailed: true });
  await expect(page.getByRole('alert').filter({ hasText: 'The negotiation record did not load.' })).toBeVisible();
  await expect(page.getByTestId('action-negotiations-lane-limits')).toBeDisabled();
  await expect(page.getByTestId('negotiation-lanes')).toHaveCount(0);
});
