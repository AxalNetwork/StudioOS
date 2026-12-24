/** D10640 part 9 (#10640): one opportunity's collection, renewal, product reviews and who does what in the built SPA over the real Worker, at 1440 and 390, light and dark: two invoices, a refused payment, a payment and its refund, a review opened from a dispute, a renewal, then a customer lost. Synthetic customers. */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';
test.setTimeout(90_000);
test.use({ actionTimeout: 10_000 });
test.afterEach(async ({ page }) => { if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' }); });

for (const width of [1440, 390]) for (const theme of ['light', 'dark']) {
  const tag = `${width}-${theme}`;
  test(`one opportunity’s money and renewal at ${tag}`, async ({ page, request }, info) => {
    const m = await prepare(page, request), project = m.oneClick.projectId, headers = { Authorization: `Bearer ${m.token}` };
    expect((await request.put('/api/settings/appearance', { headers, data: { theme } })).ok()).toBe(true);
    await page.setViewportSize({ width, height: 1000 });
    const name = `Vesper Tool Hire ${tag}`;
    const made = await request.post('/api/grow/opportunities', { headers, data: { project, name, next_action: 'Book the call', next_action_on: '2026-12-22' } });
    expect(made.ok(), await made.text()).toBe(true);
    const { uid } = await made.json();
    const sheet = page.getByTestId('opportunity-detail'), form = page.getByTestId('opportunity-form'), said = page.getByTestId('opportunity-said');
    const check = async (label) => {
      const { violations } = await new AxeBuilder({ page }).include('[data-testid="opportunity-detail"]').analyze();
      expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`), label).toEqual([]);
      expect(await page.getByTestId('opportunity-detail-body').evaluate((n) => n.scrollWidth <= n.clientWidth), `${label}: no sideways scroll`).toBe(true);
      if (width === 390) expect(await sheet.locator('button:visible, input:visible, select:visible').evaluateAll((all) => all.filter((n) => n.getBoundingClientRect().height < 43.5).map((n) => n.textContent)), `${label}: 44px targets`).toEqual([]);
      await page.screenshot({ path: info.outputPath(`${label}-${tag}.png`) });
    };
    const state = (key) => page.getByTestId(`opportunity-state-${key}`);
    /** Opens one form by its button, fills it, saves it, and waits for what it did. */
    const record = async (button, fields, submit, done) => {
      await sheet.getByRole('button', { name: button }).click();
      for (const [label, value] of Object.entries(fields)) { if (typeof value === 'string') await form.getByLabel(label, { exact: true }).fill(value); else await form.getByRole('combobox', { name: label, exact: true }).selectOption(value); }
      await form.getByRole('button', { name: submit }).click();
      await expect(form).toHaveCount(0); await expect(said).toHaveText(done); await expect(said).toBeFocused();
    };

    const post = async (path, data) => { const r = await request.post(`/api/grow/opportunities/${uid}${path}`, { headers, data: { project, ...data } }); expect(r.ok(), await r.text()).toBe(true); return r.json(); };
    await post('/proposals', { after_version: 0, scope: 'Three deliverables', sent_on: '2026-10-01', price_cents: 1_500_000, currency: 'usd' });
    const { proposals } = await (await request.get(`/api/grow/opportunities/${uid}?project=${project}`, { headers })).json();
    expect((await request.patch(`/api/grow/opportunities/${uid}/proposals/${proposals[0].uid}`, { headers, data: { project, state: 'signed', on: '2026-10-02' } })).ok()).toBe(true);
    const work = await post('/deliverables', { title: 'Planner pilot setup' });
    await post(`/deliverables/${work.uid}/events`, { kind: 'sent', on: '2026-10-05', revision: 1 }); await post(`/deliverables/${work.uid}/events`, { kind: 'disputed', on: '2026-10-06', reason: 'Two depots are missing', revision: 2 });
    await page.goto(`/grow/customers?project_id=${project}`);
    const opener = page.getByTestId(`opportunity-open-${uid}`); await opener.click({ timeout: 30_000 });
    const collection = page.getByTestId('opportunity-collection'), renewal = page.getByTestId('opportunity-renewal');
    await expect(collection).toContainText('No invoice is recorded yet'); await expect(collection).toContainText('Zero until a renewal covers today');

    await record('Record an invoice', { 'Invoice number': `D-${tag}`, 'What it is for': 'Deposit', Amount: '3,000', 'Date issued': '2026-10-02', Due: '2026-10-09' }, 'Record invoice', 'Invoice recorded.');
    await record('Record an invoice', { 'Invoice number': `S-${tag}`, 'What it is for': 'Planner pilot setup', Deliverable: { label: 'Planner pilot setup' }, Amount: '5,000', 'Date issued': '2026-10-05', Due: '2026-10-12' }, 'Record invoice', 'Invoice recorded.');
    await expect(collection).toContainText('Late by'); await expect(collection).toContainText('On hold, disputed'); await expect(collection).toContainText('$7,000 not invoiced yet');
    // More than the invoice asks for is refused, and the words stay.
    await sheet.getByRole('button', { name: `Record a payment on D-${tag}` }).click();
    await form.getByLabel('Amount in USD').fill('4,000'); await form.getByLabel('Date paid').fill('2026-10-10'); await form.getByRole('button', { name: 'Record payment' }).click();
    await expect(form.getByLabel('Amount in USD')).toHaveAttribute('aria-invalid', 'true'); await check('refused');
    await form.getByLabel('Amount in USD').fill('3,000'); await form.getByRole('button', { name: 'Record payment' }).click(); await expect(said).toHaveText('Payment recorded.');
    await record(`Record a refund of this payment on D-${tag}`, { 'Amount in USD': '1,000', 'Date refunded': '2026-10-12', 'Why it was refunded': 'Service recovery' }, 'Record refund', 'Refund recorded.');
    await expect(collection).toContainText('$3,000 paid − $1,000 refunded'); await expect(state('collection')).toContainText('On hold');

    await sheet.getByRole('button', { name: 'Open a product review' }).click(); await expect(form).toContainText('Two depots are missing');
    await form.getByRole('button', { name: 'Open in Feedback' }).click(); await expect(said).toHaveText('Product review opened in Grow › Feedback.');
    await expect(sheet.getByRole('link', { name: 'Grow › Feedback' })).toHaveAttribute('href', `/grow/product-improvement?project_id=${project}`);

    await record('Record a decision', { Decision: { label: 'Renew' }, 'Term in months': '12', 'Amount for the whole term': '12,000', 'Term starts': '2026-10-20', 'Decision date': '2026-10-20' }, 'Record decision', 'Renewal decision recorded.');
    await expect(collection).toContainText('$1,000 a month'); await expect(state('renewal')).toContainText('Renewed');
    await collection.scrollIntoViewIfNeeded(); await check('money');
    await sheet.getByTestId('opportunity-add-renewal').click(); await form.getByRole('combobox', { name: 'Decision' }).selectOption('not_renewing'); await renewal.scrollIntoViewIfNeeded(); await check('renewal-form');
    await form.getByLabel('Why the customer is lost').fill('Too few depots'); await form.getByLabel('Decision date').fill('2026-10-21'); await form.getByRole('button', { name: 'Record decision' }).click();
    await expect(renewal).toContainText('This customer is lost'); await expect(renewal.getByRole('button', { name: 'Open a product review' })).toBeVisible();
    await expect(page.getByTestId('opportunity-functions')).toBeVisible(); await page.getByTestId('opportunity-functions').scrollIntoViewIfNeeded(); await check('end');

    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0); await expect(opener).toBeFocused();
    await expect(page.locator(`[data-testid="opportunity-${uid}"]`)).toContainText('Signed v1');
  });
}
