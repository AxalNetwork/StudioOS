/** D10640 part 11 (#10640): a partner's opportunities in the built SPA over the real Worker, at 1440 and 390, light and dark: a failed read, an owner recorded on a lead, a signed scope handed off to Delivery, and a client's dispute and its answer. Synthetic clients. */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';
test.setTimeout(90_000);
test.use({ actionTimeout: 10_000 });
test.afterEach(async ({ page }) => { if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' }); });

for (const width of [1440, 390]) for (const theme of ['light', 'dark']) {
  const tag = `${width}-${theme}`;
  test(`a partner's opportunities at ${tag}`, async ({ page, request }, info) => {
    const m = await prepare(page, request, { as: (all) => all.partnerOpportunities[tag] }), firm = m.partnerOpportunities[tag], headers = { Authorization: `Bearer ${firm.token}` };
    expect((await request.put('/api/settings/appearance', { headers, data: { theme } })).ok()).toBe(true);
    await page.setViewportSize({ width, height: 1000 });
    const list = page.getByTestId('partner-opportunities'), sheet = page.getByTestId('opportunity-sheet'), work = page.getByTestId('opportunity-work'), said = page.getByTestId('opportunity-work-said');
    const row = (id) => page.getByTestId(`opportunity-${id}`);
    const check = async (label, selector) => {
      const { violations } = await new AxeBuilder({ page }).include(selector).analyze();
      expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`), label).toEqual([]);
      expect(await page.locator(selector).evaluate((n) => { const box = n.getBoundingClientRect(); return box.left >= -1 && box.right <= window.innerWidth + 1 && document.documentElement.scrollWidth <= window.innerWidth; }), `${label}: no sideways scroll`).toBe(true);
      if (width === 390) expect(await page.locator(selector).locator('button:visible, input:visible, select:visible, a:visible').evaluateAll((all) => all.filter((n) => n.getBoundingClientRect().height < 43.5).map((n) => n.textContent)), `${label}: 44px targets`).toEqual([]);
      await page.screenshot({ path: info.outputPath(`${label}-${tag}.png`) });
    };

    const read = (url) => url.pathname === '/api/partner/opportunities';
    await page.route(read, (r) => r.fulfill({ status: 503, json: { detail: 'x' } }));
    await page.goto('/pipeline/leads');
    await expect(list.getByText('This does not mean there are none.')).toBeVisible({ timeout: 30_000 });
    await page.unroute(read); await list.getByRole('button', { name: 'Retry' }).click();
    await expect(row(firm.signed)).toContainText('Signed v1'); await expect(row(firm.signed)).toContainText('Not handed off'); await expect(row(firm.signed)).toContainText('Not invoiced');
    await expect(row(firm.sent)).toContainText('Invoiced $9,000'); await expect(row(firm.sent)).toContainText('1 of 1 sent');
    await expect(row(firm.lead)).toHaveCount(0);
    await list.evaluate((n) => n.scrollIntoView()); await check('list', '[data-testid="partner-opportunities"]');

    // A lead joins the list once someone records its next action.
    await page.getByRole('button', { name: `Next action: Quillon ${tag}` }).click();
    await work.getByRole('button', { name: 'Record owner and next action' }).click();
    await work.getByLabel('Next action', { exact: true }).fill('Book the scoping call'); await work.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(said).toHaveText('Saved.'); await expect(said).toBeFocused();
    await page.keyboard.press('Escape'); await expect(sheet).toHaveCount(0);
    await expect(row(firm.lead)).toContainText('Book the scoping call'); await expect(row(firm.lead)).toContainText('No proposal');

    // The hand-off waits for the four facts, then happens once.
    await page.getByTestId(`opportunity-open-${firm.signed}`).click();
    await expect(work).toContainText('Record the owner, the buyer criterion, the next action and its date first.');
    await work.getByRole('button', { name: 'Record owner and next action' }).click();
    await work.getByRole('combobox', { name: 'Owner', exact: true }).selectOption({ label: 'Priya Made-up' }); await work.getByLabel('Next action', { exact: true }).fill('Hand off the scope');
    await work.getByLabel('Next action date').fill('2026-10-21'); await work.getByLabel('Buyer criterion').fill('Ten pilots by March');
    await work.getByRole('button', { name: 'Save', exact: true }).click();
    await work.getByRole('button', { name: 'Hand off to Delivery' }).click();
    const form = page.getByTestId('handoff-form');
    await expect(form.getByLabel('Deliverable 1', { exact: true })).toBeFocused(); await expect(form.getByLabel('Deliverable 3', { exact: true })).toHaveValue('Pipeline review, 6 weekly sessions');
    await form.getByRole('button', { name: 'Hand off 3 deliverables' }).click();
    await expect(form.getByRole('alert')).toContainText('Choose who must deliver.'); await expect(form.getByRole('combobox', { name: 'Who must deliver', exact: true })).toBeFocused();
    await form.getByRole('combobox', { name: 'Who must deliver', exact: true }).selectOption({ label: 'Tomas Made-up' }); await form.getByLabel('Due date of deliverable 1').fill('2026-11-05');
    await check('handoff', '[data-testid="opportunity-sheet"]');
    await form.getByRole('button', { name: 'Hand off 3 deliverables' }).click();
    await expect(said).toContainText('3 deliverables added to Delivery as Not sent. No message went to the client.');
    await said.evaluate((n) => n.scrollIntoView()); await check('handed-off', '[data-testid="opportunity-sheet"]');

    await work.getByRole('link', { name: 'Open in Delivery' }).click();
    await expect.poll(() => page.url()).toContain(`/delivery/deliverables?engagement=${firm.engagement}&view=all`);
    await expect(page.getByTestId(/^delivery-fact-/)).toHaveCount(3); await expect(page.getByText('Delivered by Tomas Made-up · Due 5 Nov 2026')).toBeVisible();

    // What the client disputes holds the invoice until the firm answers. Neither is a sign-off.
    await page.goto('/delivery/deliverables');
    const fact = page.getByTestId(`delivery-fact-${firm.deliverable}`);
    await fact.getByRole('button', { name: 'Client disputed: Forecast model' }).click();
    await fact.getByLabel('What the client disputes').fill('The Q1 numbers are missing'); await fact.getByLabel('Date disputed').fill('2026-10-14'); await fact.getByRole('button', { name: 'Record dispute' }).click();
    await expect(page.getByTestId('delivery-dispute')).toContainText('14 Oct 2026: The Q1 numbers are missing'); await expect(page.getByTestId('shipped-log')).toContainText('Disputed'); await expect(page.getByTestId('shipped-log')).toContainText('v2'); await expect(page.getByTestId('shipped-log')).not.toContainText('vv2');
    await fact.evaluate((n) => n.scrollIntoView({ block: 'center' })); await check('dispute', `[data-testid="delivery-fact-${firm.deliverable}"]`);
    await fact.getByRole('link', { name: 'Open opportunity: Forecast model' }).click();
    await expect(page.getByTestId('opportunity-state-collection')).toContainText('On hold $9,000');
    await page.keyboard.press('Escape'); await expect(row(firm.sent)).toContainText('1 disputed');
    await page.goto('/delivery/deliverables');
    await fact.getByRole('button', { name: 'Record how you put it right: Forecast model' }).click();
    await fact.getByLabel('What you did about it').fill('Added the Q1 numbers'); await fact.getByLabel('Date answered').fill('2026-10-16'); await fact.getByRole('button', { name: 'Record answer' }).click();
    await expect(fact).toContainText('Answered disputes · 1'); await expect(fact).toContainText('Only the client can sign it off.'); await expect(page.getByTestId('shipped-log')).not.toContainText('Signed off');
  });
}
