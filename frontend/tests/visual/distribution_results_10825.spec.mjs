/** #10825 (D10825): Distribution Results in the built SPA at 1440, 768 and 390, light and dark: every state, axe and no sideways page scroll. Synthetic figures. */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';

const NO_TAG = 'Not recorded: no UTM tag'; const NO_SPEND = 'Not recorded: no spend entered';
const camp = (uid, name, leads, demos, customers, spend, cpl, sources) => ({ uid, name, status: 'active', utm_campaign: uid, leads, demos, customers,
  spend_cents: spend, spend_reason: spend == null ? NO_SPEND : null, cost_per_lead_cents: cpl, cost_per_lead_reason: cpl == null ? NO_SPEND : null, cost_per_lead_sources: sources });
const FULL = {
  campaigns: [camp('spring', 'Synthetic demo push', 18, 5, 1, 62000, 3444, ['mercury', 'attributed']), camp('ops', 'Synthetic outreach', 9, 3, 0, null, null, []),
    camp('guide', 'Synthetic guide launch', 7, 1, 0, 100000, 14286, ['manual', 'attributed']),
    { ...camp('wait', 'Synthetic waitlist', null, null, null, null, null, []), utm_campaign: null, leads_reason: NO_TAG, demos_reason: NO_TAG, customers_reason: NO_TAG, cost_per_lead_reason: NO_TAG }],
  sources: [{ key: 'channel:l', name: 'LinkedIn', leads: 22, demos: 4, customers: 1, figure_source: 'attributed' }, { key: 'manual', name: 'Added by hand', leads: 3, demos: 0, customers: 0, figure_source: 'manual' }],
  channels: [{ uid: 'g', name: 'Google Search', spend_cents: 62000, spend_reason: null, spend_sources: ['mercury'] }, { uid: 'l', name: 'LinkedIn', spend_cents: 24000, spend_reason: null, spend_sources: ['manual'] },
    { uid: 'n', name: 'Newsletter', spend_cents: null, spend_reason: NO_SPEND, spend_sources: [] }],
};
const EMPTY = { campaigns: [], sources: [], channels: [] };
const PART = { ...FULL, sources: null, sources_reason: 'Unreadable: contacts could not be read', channels: null, channels_reason: 'Unreadable: channels could not be read' };

test.afterEach(async ({ page }) => { if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' }); });

for (const width of [1440, 768, 390]) for (const dark of [false, true]) {
  const tag = `${width}${dark ? '-dark' : ''}`;
  test(`every Results state reads at ${tag}`, async ({ page, request }, info) => {
    const m = await prepare(page, request);
    if (dark) await page.addInitScript(() => { try { localStorage.setItem('axal-theme', 'dark'); localStorage.setItem('theme', 'dark'); } catch { /* no storage */ } });
    await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
    let reply = { json: FULL }; const reads = [];
    await page.route('**/api/grow/results?*', (route) => { reads.push(new URL(route.request().url()).search); return route.fulfill(reply); });
    await page.setViewportSize({ width, height: 1000 });
    await page.goto(`/grow/distribution/results?project_id=${m.oneClick.projectId}`);
    const results = page.getByTestId('distribution-results');
    await expect(results).toBeVisible({ timeout: 60_000 });
    if (dark) await page.evaluate(() => document.documentElement.classList.add('dark'));
    const check = async (name) => {
      const { violations } = await new AxeBuilder({ page }).include('.ds-body').analyze();
      expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`), name).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), name).toBe(true);
      await page.screenshot({ path: info.outputPath(`${name}-${tag}.png`), fullPage: true });
    };
    expect(reads[0]).toMatch(/from=\d{4}-\d{2}-01&to=\d{4}-\d{2}-\d{2}$/);
    await expect(results.getByRole('link', { name: 'Add a UTM tag' })).toHaveAttribute('href', /edit=wait&step=channels$/);
    await expect(results.getByRole('row', { name: /^Newsletter/ })).not.toContainText('Manual');
    await check('full');

    await page.getByRole('button', { name: /^Period:/ }).click();
    await check('dates');
    reply = { json: PART };
    await page.getByRole('button', { name: 'Lifetime', exact: true }).click();
    await expect(page.getByTestId('results-window')).toContainText('Lifetime:');
    await expect(results).toContainText('Unreadable: contacts could not be read');
    await check('partial');
    reply = { status: 503, json: { detail: 'synthetic' } };
    await page.getByRole('button', { name: 'This month' }).click();
    await expect(page.getByTestId('results-read-error')).toBeVisible();
    await check('unreadable');
    reply = { json: EMPTY };
    await page.getByTestId('results-read-error').getByRole('button', { name: 'Try again' }).click();
    await expect(results).toContainText('Not recorded: no campaigns yet');
    await check('empty');
  });
}
