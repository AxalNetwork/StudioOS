/**
 * D10640 part 2 (#10640, boards COR-01 to COR-05, COR-09, COR-19 and COR-20): a customer opportunity from import to
 * renewal, against the real Worker over the seeded database, at 1440 and 390, light and dark. Every company and figure
 * is invented. A request that would send a message, bill a card or run a model fails the test.
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';
test.setTimeout(120_000);
test.use({ actionTimeout: 10_000 });

for (const [width, dark] of [[1440, false], [1440, true], [390, false], [390, true]]) {
  test(`one customer opportunity, import to renewal, at ${width}px${dark ? ' in dark' : ''}`, async ({ page, request }, testInfo) => {
    const m = await prepare(page, request);
    const tag = `${width}${dark ? 'd' : 'l'}`; const account = `Halden Freight ${tag}`;
    const outside = []; const errors = [];
    page.on('request', (r) => { if (r.method() !== 'GET' && !/\/api\/grow\/opportunities/.test(r.url()) && /\/api\/(ai|email|messages|notifications|billing|stripe|gmail)/.test(r.url())) outside.push(r.url()); });
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.setViewportSize({ width, height: 1000 });
    if (dark) await page.addInitScript(() => { try { localStorage.setItem('theme', 'dark'); } catch { /* storage off */ } });
    const shot = (name) => page.screenshot({ path: testInfo.outputPath(`${name}-${tag}.png`), fullPage: true });
    const look = async (name) => {
      await shot(name);
      const scope = await page.getByTestId('opp-form').count() ? '[data-testid="opp-form"]' : await page.getByTestId('opp-detail').count() ? '[data-testid="opp-detail"]' : '[data-testid="opportunities"]';
      const axe = await new AxeBuilder({ page }).include(scope).analyze();
      expect(axe.violations.map((v) => `${name} ${v.id}: ${v.nodes[0].html.slice(0, 200)} ${v.nodes[0].any[0]?.message || ''}`)).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${name} fits`).toBeLessThanOrEqual(0);
    };
    const fill = async (values) => { for (const [k, v] of Object.entries(values)) { const f = page.getByTestId(`opp-field-${k}`); if (await f.evaluate((n) => n.tagName) === 'SELECT') await f.selectOption(v); else await f.fill(v); } };
    const save = async (says) => { await page.getByTestId('opp-form-save').click(); await expect(page.getByTestId('opp-form')).toHaveCount(0); if (says) await expect(page.getByTestId('opp-said')).toContainText(says); };
    const act = async (name, values, says, nth = 0) => { await page.getByTestId(`opp-do-${name}`).nth(nth).click(); await fill(values); await save(says); };
    const states = page.getByTestId('opp-states');

    await page.goto(`/grow/customers?project_id=${m.oneClick.projectId}`);
    if (dark) await page.evaluate(() => document.documentElement.classList.add('dark'));
    const file = (rows) => ({ name: 'crm.csv', mimeType: 'text/csv', buffer: Buffer.from(['Account,Opportunity,Next step,Due', ...rows].join('\n')) });
    await expect(page.getByTestId('opp-add')).toBeVisible();
    await page.getByTestId('opp-file').setInputFiles({ name: 'odd.csv', mimeType: 'text/csv', buffer: Buffer.from('Colour\nred') });
    await expect(page.getByTestId('opp-import')).toContainText('Nothing was imported.');
    await page.getByTestId('opp-file').setInputFiles(file([`${account},Paid pilot,Call the buyer,2026-09-28`, `Orrin ${tag},Audit,,`, `"${account.toUpperCase()}",paid pilot,,`]));
    await expect(page.getByTestId('opp-import')).toContainText('3 rows to read.');
    await page.getByTestId('opp-import-go').click();
    await expect(page.getByTestId('opp-import-said')).toContainText('3 rows read · 2 new · 1 matched an existing opportunity and merged, not duplicated · 0 messages sent');
    await look('list-new');

    await page.getByTestId('opp-open').filter({ hasText: account }).click();
    await expect(page.getByRole('heading', { name: account })).toBeFocused();
    await expect(page.getByTestId('opp-do-invoice')).toHaveCount(0);
    await expect(page.getByTestId('text-grow-customers-project')).toHaveCount(0);
    await act('next', { buyer_criterion: 'Cut planning time by a fifth', next_action: 'Send the scope' }, 'Next action saved.');
    await act('proposal', { price: '15,000', terms: 'Three deliverables' }, 'Nothing was sent.');
    await act('proposal', { price: '12000.50', terms: 'Three deliverables', change_note: 'Lower price' }, 'Nothing was sent.');
    await expect(page.getByTestId('opp-scope-section')).toContainText('$15,000');
    await act('sent', { on: '2026-09-10' }, 'Recorded as sent.', 1);
    await page.getByTestId('opp-do-signed').click(); await look('form'); await fill({ on: '2026-09-11' }); await save('Collected cash did not change.');
    await expect(states).toContainText('Signed v2'); await expect(states).toContainText('Not invoiced');
    await expect(page.getByTestId('opp-recurring')).toContainText('Recurring revenue: 0.');

    const person = await page.evaluate(() => JSON.parse(localStorage.getItem('user')).id);
    for (const title of ['Planner setup', 'Depot map']) await act('deliverable', { title, deliverer_user_id: String(person), due_on: '2026-09-20' }, 'Deliverable added.');
    await act('item_sent', { on: '2026-09-15' }, 'Recorded as sent.');
    await expect(states).toContainText('1 of 2 sent');
    await act('disputed', { reason: 'Two depots are missing', buyer_source: 'Buyer call', on: '2026-09-16' }, 'Dispute recorded.');
    await act('invoice', { reference: `INV-${tag}`, label: 'Setup', amount: '3000', issued_on: '2026-09-01', due_on: '2026-09-09', deliverable_uid: { label: 'Planner setup' } }, 'Invoice recorded.');
    await expect(states).toContainText('On hold: disputed');
    await act('recovery', { action: 'Add the two depots', deliverer_user_id: String(person), resend_by: '2026-09-22', support_reason: 'Setup missed scope', remedy: 'refund', amount: '500' }, 'Nothing was sent to the buyer.');
    await expect(page.getByTestId('opp-recovery-section')).toContainText('Refund asked for: $500');
    await expect(page.getByTestId('opp-do-accepted')).toHaveCount(0);
    await look('disputed');
    await act('item_sent', { on: '2026-09-17' }, 'Recorded as sent.');
    await expect(states).toContainText('Late $3,000');
    await act('accepted', { buyer_source: 'Buyer email', on: '2026-09-18' }, 'Acceptance recorded.');
    await act('paid', { amount: '3000', on: '2026-09-19' }, 'Payment recorded.');
    await act('refunded', { on: '2026-09-20' }, 'The payment stays as it was.');
    await expect(page.getByTestId('opp-money')).toContainText('collected $2,500 after $500 refunded');
    await expect(page.getByTestId('opp-recurring')).toContainText('Recurring revenue: 0.');

    // A refused save keeps the sheet and the words, and changes nothing.
    await page.getByTestId('opp-do-renewal').click();
    await fill({ decision: 'renew', amount: '12000', term_months: '0', starts_on: '2026-09-01' });
    await page.getByTestId('opp-form-save').click();
    await expect(page.getByTestId('opp-form-failed')).toBeVisible();
    await expect(page.getByTestId('opp-field-amount')).toHaveValue('12000');
    await fill({ term_months: '12' }); await save('Decision recorded.');
    await expect(page.getByTestId('opp-recurring')).toContainText('$1,000 a month');
    await page.getByTestId('opp-review').click();
    await expect(page.getByTestId('opp-said')).toContainText('Product review opened');
    await page.getByTestId('opp-review').click();
    await expect(page.getByTestId('opp-said')).toContainText('already open');

    // Finance taken away: the invoices leave the screen at once, and the totals sales may read stay.
    await page.getByTestId(`opp-duty-${person}-finance`).click();
    await expect(page.getByTestId('opp-collection-section')).toContainText('Finance reads each invoice.');
    await expect(page.getByTestId('opp-do-refunded')).toHaveCount(0);
    await look('detail');

    await page.getByTestId('opp-back').click();
    await expect(page.getByTestId('opp-open').filter({ hasText: account })).toBeFocused();
    await expect(page.getByTestId('opp-totals')).toContainText('not cash');
    await expect(page.getByTestId('text-grow-customers-project')).toBeVisible();
    if (width > 1000) expect(await page.locator('[data-testid="opportunities"] table').evaluate((n) => n.scrollWidth - n.parentElement.clientWidth)).toBeLessThanOrEqual(0);
    await look('list');
    await page.route('**/api/grow/opportunities/*?*', (r) => r.fulfill({ status: 500, json: { error: 'server_error' } }));
    await page.getByTestId('opp-open').filter({ hasText: account }).click();
    await expect(page.getByTestId('opp-detail')).toContainText('Unavailable');
    expect(outside).toEqual([]); expect(errors).toEqual([]);
  });
}
