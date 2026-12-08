/**
 * #9811: the built Books screen on invented S07-shaped responses: desktop and phone, light and dark, axe,
 * keyboard return, journal balance, period overlap and close refusal, and Worker-returned accrual amounts
 * including zero. No model, external network or live write.
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mkdirSync } from 'node:fs';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';

const NOW = '2026-12-05T12:00:00Z';
const PERIOD = { id: 2, label: '2026 Q4', start_date: '2026-10-01', end_date: '2026-12-31', closed: 0 };
const ACCOUNTS = [
  { id: 101, code: '1000', name: 'Cash', category: 'asset', retired_at: null },
  { id: 201, code: '2000', name: 'Management fee payable', category: 'liability', retired_at: null },
  { id: 501, code: '5000', name: 'Management fee expense', category: 'expense', retired_at: null },
];
const TERMS = [{ id: 7, effective_date: '2026-10-01', annual_bps: 200, basis_cents: 10000000, source: 'Synthetic agreement', recorded_by_name: 'Synthetic Morgan Moss', created_at: '2026-10-02 10:00:00' }];

async function visit(page, baseURL, { theme = 'light', feeCents = 7351, closedOnPost = false, plainAdmin = false } = {}) {
  const user = { id: 981101, name: 'Synthetic Morgan Moss', email: 'books.admin@example.invalid', role: 'admin', is_super_admin: plainAdmin ? 0 : 1, kyc_status: 'approved', email_verified: true };
  await page.clock.setFixedTime(new Date(NOW));
  await page.addInitScript(({ user, theme, consent }) => {
    localStorage.setItem('token', 'synthetic-books-session'); localStorage.setItem('user', JSON.stringify(user)); localStorage.setItem('hqView', '1');
    localStorage.setItem('axal_appearance_v1', JSON.stringify({ theme }));
    localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version: consent, decided: true, categories: { essential: true } }));
  }, { user, theme, consent: CONSENT_VERSION });
  await page.routeWebSocket(() => true, (ws) => ws.close());
  const origin = new URL(baseURL).origin;
  await page.route((url) => url.origin !== origin, (route) => route.abort());
  const writes = [];
  let fund = { id: 71, name: 'Synthetic Meadow Fund', full_read: true, can_manage: true, period: PERIOD, periods: [PERIOD],
    summary: { entry_count: 0, fee_cents: null, expense_cents: null, reconciled_lines: 0 }, journal: [], trial_balance: [] };
  await page.route((url) => url.pathname.startsWith('/api/'), async (route) => {
    const request = route.request(), path = new URL(request.url()).pathname;
    if (path === '/api/client-error') return route.fulfill({ status: 204, body: '' });
    if (request.method() !== 'GET') {
      const body = request.postDataJSON(); writes.push({ path, method: request.method(), body });
      if (path.endsWith('/entries')) {
        if (closedOnPost) return route.fulfill({ status: 409, json: { error: 'fund_ledger_refused', message: 'This accounting period is closed. Reopen it with a reason before posting.' } });
        return route.fulfill({ status: 201, json: { uid: 'synthetic-journal-receipt', recorded_by: user.id, debit_cents: 1000, credit_cents: 1000 } });
      }
      if (path.endsWith('/fee-accrual')) {
        fund = { ...fund, summary: { ...fund.summary, entry_count: 1, fee_cents: feeCents }, journal: [{ id: 81, uid: 'synthetic-fee', kind: 'fee_accrual', description: 'Management fee: 2026 Q4', entry_date: PERIOD.end_date, debit_cents: feeCents, credit_cents: feeCents, lines: [] }] };
        return route.fulfill({ status: 201, json: { uid: 'synthetic-fee', fee_terms_id: 7, fee_cents: feeCents, debit_cents: feeCents, credit_cents: feeCents } });
      }
      return route.fulfill({ status: 500, json: { error: 'unexpected_synthetic_write' } });
    }
    if (path === '/api/auth/me' || path === '/api/me') return route.fulfill({ json: user });
    if (path === '/api/settings/appearance') return route.fulfill({ json: { theme } });
    if (path === '/api/onboarding/progress') return route.fulfill({ json: { completed_at: NOW } });
    if (path === '/api/notifications/unread-count') return route.fulfill({ json: { count: 0 } });
    if (path === '/api/notifications') return route.fulfill({ json: { notifications: [] } });
    if (path === '/api/fund-admin/access') return route.fulfill({ json: { super_admin: !plainAdmin, acts: [{ act: 'fund_ledger.write', allowed: true, tier: 'admin' }] } });
    if (path === '/api/fund-admin/overview') return route.fulfill({ json: { as_of: NOW, funds: { state: 'ok', items: [{ fund_id: 71, name: fund.name, committed_cents: 10000000 }] }, drafts: { state: 'ok', items: [] }, matches: { state: 'ok', items: [] }, entities: { state: 'ok', items: [] } } });
    if (path === '/api/fund-ledger') return route.fulfill({ json: { items: [fund] } });
    if (path === '/api/fund-ledger/71') return route.fulfill({ json: fund });
    if (path === '/api/fund-ledger/71/accounts') return route.fulfill({ json: { items: ACCOUNTS } });
    if (path === '/api/fund-ledger/71/fee-terms') return route.fulfill({ json: { items: TERMS } });
    if (path === '/api/fund-ledger/71/history') return route.fulfill({ json: { items: [] } });
    if (path === '/api/fund-fees/71') return route.fulfill({ json: { terms: [{ status: 'confirmed', annual_bps: 200, effective_from: '2026-01-01' }] } });
    return route.fulfill({ status: 404, json: { error: 'not_found' } });
  });
  await page.goto('/admin/fund-admin/banking/books?fund=71');
  await expect(page.getByTestId('books-new-entry')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await expect(page.getByTestId('books-permissions')).toHaveCount(0);
  return writes;
}

async function shot(page, info, name) {
  const file = process.env.SHOTS ? `${process.env.SHOTS}/${name}.png` : info.outputPath(`${name}.png`);
  if (process.env.SHOTS) mkdirSync(process.env.SHOTS, { recursive: true });
  await page.screenshot({ path: file, fullPage: false });
}

async function journal(page) {
  await page.getByTestId('books-new-entry').click(); await page.getByTestId('books-new-journal').click();
  await page.getByTestId('books-entry_date').fill('2026-12-20'); await page.getByTestId('books-description').fill('Synthetic journal entry');
  await page.getByTestId('books-line-0-account').selectOption('101'); await page.getByTestId('books-line-0-debit').fill('10.00');
  await page.getByTestId('books-line-1-account').selectOption('201'); await page.getByTestId('books-line-1-credit').fill('9.99');
}

for (const width of [1440, 390]) for (const theme of ['light', 'dark']) test.describe(`${width}px ${theme}`, () => {
  test.use({ viewport: { width, height: 1000 }, colorScheme: theme });
  test('Books, chart, journal balance, keyboard return and period overlap', async ({ page, baseURL }, info) => {
    const writes = await visit(page, baseURL, { theme });
    expect(await page.getByTestId('banking-books').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect((await new AxeBuilder({ page }).include('[data-testid="banking-books"]').analyze()).violations).toEqual([]);
    await shot(page, info, `books-${width}-${theme}`);
    await journal(page);
    await expect(page.getByTestId('books-review-go')).toBeDisabled();
    await expect(page.getByTestId('books-entry-balance')).toContainText('Out of balance by $0.01');
    await shot(page, info, `journal-unbalanced-${width}-${theme}`);
    await page.getByTestId('books-line-1-credit').fill('10.00'); await page.getByTestId('books-review-go').click();
    await expect(page.getByTestId('books-record-go')).toHaveText('Post $10.00 entry');
    expect(writes).toEqual([]);
    await shot(page, info, `journal-review-${width}-${theme}`);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('books-action-dialog')).toHaveCount(0);
    await expect(page.getByTestId('books-new-entry')).toBeFocused();
    await page.getByTestId('books-view-chart').click(); await expect(page.getByTestId('books-chart')).toContainText('1000 · Cash');
    await shot(page, info, `chart-${width}-${theme}`);
    await page.getByRole('button', { name: 'New period', exact: true }).click();
    await page.getByTestId('books-label').fill('Synthetic overlap'); await page.getByTestId('books-start_date').fill('2026-12-31'); await page.getByTestId('books-end_date').fill('2027-03-31');
    await expect(page.getByTestId('books-action-dialog').getByRole('alert')).toContainText('overlap a recorded accounting period');
    await expect(page.getByTestId('books-review-go')).toBeDisabled();
    await shot(page, info, `period-overlap-${width}-${theme}`);
    expect(await page.getByTestId('books-action-dialog').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect((await new AxeBuilder({ page }).include('[data-testid="books-action-dialog"]').analyze()).violations).toEqual([]);
    expect(writes).toEqual([]);
  });
});

test('a period closed concurrently refuses Post and retains the typed journal', async ({ page, baseURL }) => {
  const writes = await visit(page, baseURL, { closedOnPost: true, plainAdmin: true });
  await journal(page); await page.getByTestId('books-line-1-credit').fill('10.00'); await page.getByTestId('books-review-go').click(); await page.getByTestId('books-record-go').click();
  await expect(page.getByTestId('books-save-error')).toContainText('This accounting period is closed.');
  await page.getByRole('button', { name: 'Back to edit', exact: true }).click();
  await expect(page.getByTestId('books-description')).toHaveValue('Synthetic journal entry');
  await expect(page.getByTestId('books-line-1-credit')).toHaveValue('10.00');
  expect(writes).toHaveLength(1);
});

for (const feeCents of [7351, 0]) test(`fee receipt uses returned ${feeCents} cents without a preview call`, async ({ page, baseURL }, info) => {
  const writes = await visit(page, baseURL, { feeCents });
  await page.getByTestId('books-new-entry').click(); await page.getByTestId('books-new-accrual').click();
  await page.getByTestId('books-expense_account_id').selectOption('501'); await page.getByTestId('books-payable_account_id').selectOption('201');
  await page.getByTestId('books-review-go').click(); await expect(page.getByTestId('books-review')).toContainText('92 days'); expect(writes).toEqual([]);
  await page.getByTestId('books-record-go').click();
  await expect(page.getByTestId('books-receipt')).toContainText(feeCents === 0 ? 'Accrued $0.00' : 'Accrued $73.51');
  expect(writes).toHaveLength(1); expect(writes[0].path).toBe('/api/fund-ledger/71/periods/2/fee-accrual');
  await shot(page, info, `fee-receipt-${feeCents}`);
});
