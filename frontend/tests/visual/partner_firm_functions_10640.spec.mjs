/** D10640 part 13 (#10640, COR-20): who does what in a partner firm, in the built SPA over the real Worker, at 1440 and 390, light and dark: Axal HQ chooses the firm's main account, that person gives a colleague Delivery, and the colleague reads refusals and hidden values where a page is not theirs. Synthetic people and clients. */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';
test.setTimeout(90_000);
test.use({ actionTimeout: 10_000 });
test.afterEach(async ({ page }) => { if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' }); });

for (const width of [1440, 390]) for (const theme of ['light', 'dark']) {
  const tag = `${width}-${theme}`;
  test(`who does what in a partner firm at ${tag}`, async ({ browser, request }, info) => {
    const open = async (as) => {
      const context = await browser.newContext({ viewport: { width, height: 1000 }, baseURL: info.project.use.baseURL }), page = await context.newPage();
      const m = await prepare(page, request, { as }), who = as(m);
      expect((await request.put('/api/settings/appearance', { headers: { Authorization: `Bearer ${who.token}` }, data: { theme } })).ok()).toBe(true);
      return { page, context, firm: m.partnerOpportunities[`firm-${tag}`] };
    };
    const check = async (page, label, target) => {
      await target.evaluate((n) => n.scrollIntoView());
      const id = await target.getAttribute('data-testid');
      const { violations } = await new AxeBuilder({ page }).include(`[data-testid="${id}"]`).analyze();
      expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`), label).toEqual([]);
      expect(await target.evaluate((n) => { const box = n.getBoundingClientRect(); return box.left >= -1 && box.right <= window.innerWidth + 1 && document.documentElement.scrollWidth <= window.innerWidth; }), `${label}: no sideways scroll`).toBe(true);
      if (width === 390) expect(await target.locator('button:visible, select:visible, a:visible').evaluateAll((all) => all.filter((n) => n.getBoundingClientRect().height < 43.5).map((n) => n.textContent)), `${label}: 44px targets`).toEqual([]);
      await page.screenshot({ path: info.outputPath(`${label}-${tag}.png`) });
    };

    // No account has the firm's email, so HQ says whose firm this is.
    const hq = await open((m) => m.security);
    await hq.page.goto(`/admin/advisors-partners/firms?firm=${hq.firm.firm}`);
    const main = hq.page.getByTestId('ap-firm-main');
    await expect(main).toContainText('Nobody yet. No active account has the firm’s own email', { timeout: 30_000 });
    await main.getByRole('combobox', { name: 'Main account' }).selectOption({ label: 'Priya Made-up' }); await main.getByRole('button', { name: 'Save' }).click();
    await expect(main).toContainText('Priya Made-up, chosen by Axal HQ.'); await check(hq.page, 'hq-main-account', main); await hq.context.close();

    const lead = await open((m) => m.partnerOpportunities[`firm-${tag}`]);
    await lead.page.goto('/account/portfolio/settings');
    const who = lead.page.getByTestId('firm-functions');
    await expect(who).toContainText('You are your firm’s main account.', { timeout: 30_000 }); await expect(who).toContainText('Everything in the firm');
    await who.getByRole('button', { name: 'Change what Tomas Made-up does' }).click();
    await who.getByRole('checkbox', { name: 'Delivery' }).check(); await check(lead.page, 'who-does-what', who);
    await who.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(who.getByRole('status').first()).toHaveText('Saved what Tomas Made-up does.'); await expect(who.getByRole('status').first()).toBeFocused();
    await expect(who.getByTestId(`firm-person-${lead.firm.colleague.user.id}`)).toContainText('Delivery'); await lead.context.close();

    // Delivery: Leads is closed, the opportunity itself opens in part, Delivery's own pages are read and changed.
    const mate = await open((m) => m.partnerOpportunities[`firm-${tag}`].colleague), { page, firm } = mate;
    await page.goto('/pipeline/leads');
    const closed = page.getByTestId('firm-closed');
    await expect(closed).toContainText('Not part of what you do in this firm (delivery).', { timeout: 30_000 }); await check(page, 'refused', closed);
    await page.goto(`/pipeline/leads?opportunity=${firm.sent}`);
    const work = page.getByTestId('opportunity-work');
    await expect(page.getByTestId('opportunity-state-collection')).toContainText('Not shown to you', { timeout: 30_000 }); await expect(work).not.toContainText('$'); await check(page, 'opportunity-in-part', page.getByTestId('opportunity-sheet'));
    await page.goto('/delivery/deliverables');
    await expect(page.getByTestId('firm-limit-line')).toHaveText('You do delivery in this firm. Hidden from you here: prices, renewals, invoices and client contacts.', { timeout: 30_000 });
    await expect(page.getByRole('button', { name: 'Client disputed: Forecast model' })).toBeVisible(); await check(page, 'in-part', page.getByTestId('firm-limit-line'));
    await page.goto('/pipeline'); await expect(page.getByTestId('firm-closed')).toBeVisible({ timeout: 30_000 }); await expect(page.getByText('Unavailable')).toHaveCount(0);
    await page.goto('/studio'); await expect(page.getByTestId('feed-refused')).toContainText('The feed leaves out retainers', { timeout: 30_000 });
    await page.goto('/pipeline/leads'); await page.getByRole('link', { name: 'See who sets this' }).click();
    await expect(page.getByRole('heading', { name: 'Who does what' })).toBeFocused({ timeout: 30_000 }); await expect(page.getByTestId('firm-functions-mine')).toHaveText('You: Delivery.');
    await expect(page.getByTestId('firm-functions')).toContainText('Priya Made-up sets who does what in your firm.'); await mate.context.close();
  });
}
