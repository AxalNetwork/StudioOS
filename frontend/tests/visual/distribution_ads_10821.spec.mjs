/** #10821 (D10821): Distribution Ads in the built SPA at 1440, 768 and 390, light and dark: plan, spend, proposals in place, edit, read-only, empty, unreadable. Synthetic data. */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';

const channel = (uid, name, over = {}) => ({ uid, name, utm_source: uid, planned_budget_cents: 0, budget_type: 'lifetime', starts_on: null, ends_on: null, months: [], spend_reason: null, leads: 0, leads_reason: null, budget_reached: false, ...over });
const CAMPAIGN = { uid: 'c1', name: 'Spring demo push', status: 'active', budget_cents: 100000, starts_on: '2026-10-01', ends_on: '2027-01-31' };
const DATA = { campaign: CAMPAIGN, targeting: 'Ops leads', can_write: true, mercury_visible: true, period: { since: '2026-12-01T00:00:00Z', until: '2026-12-10T00:00:00Z' }, channels: [
  channel('google', 'Google Search', { planned_budget_cents: 4000, budget_type: 'daily', starts_on: '2026-10-01', ends_on: '2027-01-31', leads: 3, months: [{ month: '2026-10', spend_cents: 31000, source: 'mercury' }, { month: '2026-11', spend_cents: 62000, source: 'mercury' }, { month: '2026-12', spend_cents: 0, source: 'mercury' }] }),
  channel('linkedin_ads', 'LinkedIn', { planned_budget_cents: 20000, budget_reached: true, months: [{ month: '2026-11', spend_cents: 18000, source: 'manual' }, { month: '2026-12', spend_cents: 24000, source: 'manual' }] }), channel('meta', 'Meta'), channel('x', 'X')] };
const proposal = (uid, placement, creative_field, text) => ({ uid, status: 'proposed', rail_option: 'draft:distribution', payload: { version: 1, project: 1, campaign_uid: 'c1', target: 'campaign', kind: 'ad_creative', placement, creative_field, text, sources: [] } });
const PROPOSALS = [proposal('p1', 'google_search_text', 'body', 'Dispatch in an hour, not a day.'), proposal('p2', 'x_promoted_post', 'body', 'A day a week back for your dispatch team.')];

test.afterEach(async ({ page }) => { if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' }); });

for (const width of [1440, 768, 390]) for (const dark of [false, true]) {
  const tag = `${width}${dark ? '-dark' : ''}`;
  test(`every Ads state reads at ${tag}`, async ({ page, request }, info) => {
    const m = await prepare(page, request);
    if (dark) await page.addInitScript(() => { try { localStorage.setItem('axal-theme', 'dark'); localStorage.setItem('theme', 'dark'); } catch { /* no storage */ } });
    await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
    let ads = { json: DATA }, campaigns = [{ uid: 'c1', name: CAMPAIGN.name }], open = PROPOSALS; const writes = [];
    await page.route('**/api/cycles/grow/campaigns**', (route) => {
      const req = route.request(), path = new URL(req.url()).pathname;
      if (req.method() !== 'GET') { writes.push([path, JSON.parse(req.postData())]); return route.fulfill({ json: { ok: true } }); }
      return route.fulfill({ json: path.endsWith('/creatives') ? { creatives: [{ placement: 'meta_feed_4_5', field: 'body', text: 'Your team’s day back.' }] } : { campaigns } });
    });
    await page.route('**/api/grow/ads?**', (route) => route.fulfill(ads));
    await page.route('**/api/grow/distribution/ask/**', (route) => {
      if (route.request().method() === 'GET') return route.fulfill({ json: { proposals: open } });
      writes.push(['decide', JSON.parse(route.request().postData())]); open = open.slice(1);
      return route.fulfill({ json: { proposal: { ...PROPOSALS[0], status: 'accepted' } } });
    });
    await page.setViewportSize({ width, height: 1000 });
    const go = async (ready) => {
      await page.goto(`/grow/distribution/ads?project_id=${m.oneClick.projectId}`);
      await expect(ready()).toBeVisible({ timeout: 20_000 });
      if (dark) await page.evaluate(() => document.documentElement.classList.add('dark'));
    };
    const check = async (name) => {
      await page.waitForTimeout(250);
      const { violations } = await new AxeBuilder({ page }).include('.ds-body').analyze();
      expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`), name).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), name).toBe(true);
      expect(await page.locator('.ads-plan, .ads-plan input, .ads-plan button').evaluateAll((els) => els.filter((e) => { const card = e.closest('.ds-card').getBoundingClientRect(), box = e.getBoundingClientRect(); return box.right > card.right + 1 || box.width < 40; }).length), `${name}: every plan control fits its card`).toBe(0);
      await page.screenshot({ path: info.outputPath(`${name}-${tag}.png`), fullPage: true });
    };
    const plan = () => page.getByRole('table', { name: 'Budget planner' });
    await go(plan);
    await expect(page.getByRole('table', { name: 'Spend per channel, per month' })).toContainText('$310.00');
    const card = page.getByTestId('ads-creative-google_search_text');
    await expect(card).toContainText('Dispatch in an hour, not a day.');
    await check('plan');
    await page.getByRole('button', { name: 'Change the budget' }).click();
    const amount = page.getByLabel('LinkedIn amount in dollars');
    await expect(amount).toBeFocused();
    await amount.fill('300');
    await card.getByRole('button', { name: 'Edit' }).click();
    await check('edit');
    await card.getByRole('button', { name: 'Cancel edit' }).click();
    await card.getByRole('button', { name: 'Accept' }).click();
    await expect(card.getByRole('button', { name: 'Accept' })).toHaveCount(0);
    await expect(amount).toHaveValue('300');
    await page.getByRole('button', { name: 'Save the plan' }).click();
    await expect.poll(() => writes.length).toBe(2);
    expect(writes[0][1].decision).toBe('accept');
    expect(writes[1][1].planned_budget_cents).toBe(30000);
    ads = { json: { ...DATA, can_write: false, mercury_visible: false, targeting: null, campaign: { ...CAMPAIGN, starts_on: null, ends_on: null } } };
    await go(plan);
    await expect(page.getByText('Not recorded: the campaign has no start and end date.')).toBeVisible();
    await check('read-only');
    ads = { status: 503, json: { detail: 'synthetic' } };
    await go(() => page.getByText('Unreadable: ads could not be read'));
    await check('unreadable');
    campaigns = [];
    await go(() => page.getByText('Choose or create a campaign to plan its ads.'));
    await check('empty');
  });
}
