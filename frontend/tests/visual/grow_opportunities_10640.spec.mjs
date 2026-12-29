/** D10640 part 7 (#10640): the customer pipeline in the built SPA over the real Worker, at 1440 and 390, light and dark: add, import with a repeat, five dated states, empty and failed reads. Synthetic customers. */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';
test.setTimeout(60_000);
test.use({ actionTimeout: 10_000 });
test.afterEach(async ({ page }) => { if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' }); });

for (const width of [1440, 390]) for (const theme of ['light', 'dark']) {
  const tag = `${width}-${theme}`;
  test(`the customer pipeline at ${tag}`, async ({ page, request }, info) => {
    const m = await prepare(page, request), project = m.oneClick.projectId, headers = { Authorization: `Bearer ${m.token}` };
    expect((await request.put('/api/settings/appearance', { headers, data: { theme } })).ok()).toBe(true);
    await page.setViewportSize({ width, height: 1000 });
    const post = async (path, data) => { const r = await request.post(`/api/grow/opportunities${path}`, { headers, data: { project, ...data } }); expect(r.ok(), `${path}: ${await r.text()}`).toBe(true); return r.json(); };
    const list = page.getByTestId('grow-opportunities'), row = (name) => list.locator('tr[data-testid^="opportunity-"], li[data-testid^="opportunity-"]').filter({ hasText: name });
    const check = async (name, scope = '[data-testid="grow-opportunities"]') => {
      const { violations } = await new AxeBuilder({ page }).include(scope).analyze();
      expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`), name).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name}: no sideways scroll`).toBe(true);
      await page.screenshot({ path: info.outputPath(`${name}-${tag}.png`), fullPage: true });
    };
    const url = `/grow/customers?project_id=${project}`, api = /\/api\/grow\/opportunities\?/;

    await page.route(api, (r) => r.fulfill({ status: 503, json: { detail: 'Opportunities could not be read. Try again.' } }));
    await page.goto(url);
    await expect(page.getByTestId('opportunities-unavailable')).toBeVisible({ timeout: 30_000 });
    if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/);
    await check('unavailable');
    await page.unroute(api);
    await page.route(api, (r) => r.fulfill({ json: { items: [], total: 0, next_offset: null, can_write: true, members: [] } }));
    await list.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByTestId('opportunities-empty')).toBeVisible();
    await check('empty');
    await page.unroute(api);
    await page.reload();
    await expect(page.getByTestId('opportunity-add')).toBeVisible();

    // Add one, by keyboard, with a refusal first.
    const halden = `Halden Freight ${tag}`, marrow = `Marrow Logistics ${tag}`;
    await page.getByTestId('opportunity-add').click();
    const add = page.getByTestId('opportunity-add-sheet');
    await add.getByRole('textbox', { name: 'Customer (required)' }).fill(halden);
    await add.getByRole('combobox', { name: 'Stage' }).selectOption('paid_pilot');
    await add.getByRole('combobox', { name: 'Owner' }).selectOption({ index: 1 });
    await add.getByRole('textbox', { name: 'Next action', exact: true }).fill('Agree the depot fix with the buyer');
    await add.getByRole('textbox', { name: 'Buyer criterion' }).fill('Cut dispatch planning time by 20%');
    await add.getByRole('button', { name: 'Add opportunity' }).click();
    await expect(add.getByRole('alert')).toContainText('record a date');
    await expect(add.getByLabel('Next action date')).toBeFocused();
    await check('add', '[data-testid="opportunity-add-sheet"]');
    await add.getByLabel('Next action date').fill('2026-12-22');
    await page.keyboard.press('Enter');
    await expect(add).toHaveCount(0);
    await expect(row(halden)).toContainText('22 Dec 2026');

    // The same customer in a file is merged; a new one is a lead; a row with no name is left out, and says why.
    await page.getByTestId('opportunity-import').click();
    const sheet = page.getByTestId('opportunity-import-sheet');
    await page.getByTestId('opportunity-import-file').setInputFiles({ name: 'crm-export.csv', mimeType: 'text/csv', buffer: Buffer.from(`Customer,Contact email,Next step\n${halden},buyer-${tag}@halden.test,Ignored\n${marrow},,Follow up\n,x@example.test,\n`) });
    await expect(sheet.getByRole('combobox', { name: 'Next action', exact: true })).toHaveValue('2');
    await check('import', '[data-testid="opportunity-import-sheet"]');
    await sheet.getByRole('button', { name: 'Import 3 rows' }).click();
    await expect(page.getByTestId('opportunity-import-notice')).toContainText('1 new, 1 merged into existing opportunities, 1 not imported. No messages sent.');
    await expect(row(halden)).toContainText('Agree the depot fix with the buyer');
    await expect(row(marrow)).toContainText('Not qualified until a criterion is recorded');

    // Something real in each state, then read it.
    const uid = (await row(halden).getAttribute('data-testid')).replace('opportunity-', '');
    const proposal = await post(`/${uid}/proposals`, { after_version: 0, scope: 'Pilot', price_cents: 1_500_000, currency: 'usd', sent_on: '2026-10-01' });
    expect((await request.patch(`/api/grow/opportunities/${uid}/proposals/${proposal.uid}`, { headers, data: { project, state: 'signed', on: '2026-10-02' } })).ok()).toBe(true);
    const work = await post(`/${uid}/deliverables`, { title: 'Pilot setup' });
    await post(`/${uid}/deliverables/${work.uid}/events`, { revision: 1, kind: 'sent', on: '2026-10-05' });
    await post(`/${uid}/deliverables/${work.uid}/events`, { revision: 2, kind: 'disputed', on: '2026-10-06', reason: 'Two depots are missing' });
    const bill = await post(`/${uid}/invoices`, { number: `INV-${tag}`, what_for: 'Deposit', amount_cents: 700_000, currency: 'usd', issued_on: '2026-10-01', due_on: '2026-10-15' });
    await post(`/${uid}/invoices/${bill.uid}/payments`, { amount_cents: 200_000, on: '2026-10-07', event_key: `pay-${tag}` });
    await page.reload();
    for (const words of ['Paid pilot', 'Signed v1', '1 of 1 sent', '1 disputed', 'Late $5,000', '$2,000 collected', 'Not recorded']) await expect(row(halden)).toContainText(words);
    for (const words of ['No proposal', 'Not started', 'Not invoiced', 'Not due']) await expect(row(marrow)).toContainText(words);
    await expect(page.getByTestId('opportunity-total-late')).toContainText('past due');
    await expect(list.getByRole('table')).toHaveCount(width === 1440 ? 1 : 0);
    await check('list');
  });
}
