/** #10826 (D10826): the Distribution header, Ask panel and shared notes in the built SPA at 1440, 768 and 390, light and dark. Synthetic data. */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';

const NAMES = [{ uid: 'li', name: 'LinkedIn', kind: 'organic' }];
const TABS = ['', '/channels', '/campaigns', '/calendar', '/ads', '/newsletter', '/prospects', '/inbox', '/results'];
const BUDGET = { licence: 'founder', daily_microusd: 0, monthly_microusd: 5000000, day_spend_microusd: 0, month_spend_microusd: 0, balance_microusd: 0, day_reserved_microusd: 0, month_reserved_microusd: 0, topup_reserved_microusd: 0, held_for_review: [], ai_paused: false };

test.afterEach(async ({ page }) => { if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' }); });

for (const width of [1440, 768, 390]) for (const dark of [false, true]) {
  const tag = `${width}${dark ? '-dark' : ''}`;
  test(`the Ask panel and every shared state read at ${tag}`, async ({ page, request }, info) => {
    test.setTimeout(240_000);
    const m = await prepare(page, request), pid = m.oneClick.projectId;
    if (dark) await page.addInitScript(() => { try { localStorage.setItem('axal-theme', 'dark'); localStorage.setItem('theme', 'dark'); } catch { /* no storage */ } });
    await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
    const p = (uid, kind, text, over = {}) => ({ uid, status: 'proposed', rail_option: 'draft:distribution', payload: { version: 1, project: pid, campaign_uid: null, target: 'form', kind, text, sources: [], ...over } });
    const rows = [p('a', 'post', 'A day a week back for your dispatch team.', { channel_uid: 'li' }), p('b', 'ad_creative', 'Dispatch in an hour, not a day', { placement: 'google_search_text', creative_field: 'headline' }), p('c', 'subject_line', 'Re: a day a week back'), p('d', 'reply', 'Thursday works. Here is a link to pick a time.')];
    let asks = { json: { proposals: rows } }, can = { json: { can_write: true, channels: NAMES, segments: [], pieces: [], drafts: [] } }, budget = BUDGET;
    const bulk = [];
    await page.route('**/api/grow/distribution/ask/**', (route) => {
      if (route.request().method() === 'GET') return route.fulfill(asks);
      const { uids } = route.request().postDataJSON(); bulk.push(uids);
      asks = { json: { proposals: rows.filter((r) => !uids.includes(r.uid)) } };
      return route.fulfill({ json: { results: uids.map((uid) => ({ uid, status: 200, proposal: rows.find((r) => r.uid === uid) })) } });
    });
    await page.route('**/form-options?**', (route) => route.fulfill(can));
    await page.route('**/api/grow/channels?**', (route) => route.fulfill({ json: { channels: NAMES, connections: [] } }));
    await page.route('**/api/ai-budget/me', (route) => route.fulfill({ json: budget }));
    await page.setViewportSize({ width, height: 900 });
    const shell = page.getByTestId('distribution-shell'), ask = page.getByTestId('distribution-ask'), panel = page.getByTestId('distribution-waiting');
    const go = async (tab = '/channels') => { await page.goto(`/grow/distribution${tab}?project_id=${pid}`); await expect(shell).toBeVisible({ timeout: 60_000 }); if (dark) await page.evaluate(() => document.documentElement.classList.add('dark')); await page.waitForTimeout(400); };
    const fits = async (name) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), name).toBe(true);
    const check = async (name, scope) => {
      const { violations } = await new AxeBuilder({ page }).include(scope).analyze();
      expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`), name).toEqual([]);
      await fits(name);
      await page.screenshot({ path: info.outputPath(`${name}-${tag}.png`) });
    };

    await go();
    await expect(ask).toContainText('4 waiting');
    await ask.click();
    await expect(panel).toContainText('DISTRIBUTION · 4 PROPOSALS');
    await expect(panel.getByTestId('proposal-way')).toHaveText(['Safe', 'One by one', 'Safe', 'One by one']);
    await expect(panel).toContainText('Post · LinkedIn');
    await check('ask', '[data-testid=distribution-waiting]');
    await panel.getByRole('button', { name: 'Accept all safe (2)' }).click();
    await expect(panel).toContainText('DISTRIBUTION · 2 PROPOSALS');
    expect(bulk).toEqual([['a', 'c']]);

    asks = { status: 500, json: { detail: 'synthetic' } };
    await go(); await expect(ask).not.toContainText('waiting');
    await ask.click(); await expect(panel).toContainText('DISTRIBUTION · UNREADABLE');
    await check('ask-unreadable', '[data-testid=distribution-waiting]');
    asks = { json: { proposals: [] } };
    await panel.getByRole('button', { name: 'Try again' }).click();
    await expect(panel).toContainText('Nothing waits for you.'); await expect(ask).not.toContainText('waiting');

    can = { json: { ...can.json, can_write: false } }; await go();
    await expect(page.locator('[data-state=permission]')).toContainText('Read only');
    await expect(shell.getByRole('button', { name: '+ New campaign' }).first()).toBeDisabled();
    expect(await shell.locator('button.ds-primary').first().evaluate((el) => getComputedStyle(el).opacity), 'a disabled primary is faded').toBe('0.5');
    await check('reader', '.ds-states > [data-state=permission]');
    can = { status: 500, json: { detail: 'synthetic' } }; await go();
    const failed = page.locator('[data-state=permission]'); await expect(failed).toContainText('could not be verified');
    await check('permission-unreadable', '.ds-states > [data-state=permission]');
    can = { json: { can_write: true, channels: NAMES, segments: [], pieces: [], drafts: [] } };
    await failed.getByRole('button', { name: 'Try again' }).click(); await expect(failed).toHaveCount(0);

    budget = { ...BUDGET, ai_paused: true }; await go();
    await expect(page.locator('[data-state=paused]')).toContainText('Everything manual still works.');
    await expect(ask).toBeDisabled(); await expect(shell.locator('a.ds-primary').first()).toBeVisible();
    await check('paused', '.ds-states > [data-state=paused]');
    budget = { ...BUDGET, monthly_microusd: 0 }; await go();
    await expect(shell).toContainText('No AI tokens left this month. Add tokens');
    await expect(ask).toBeEnabled(); await expect(shell.locator('a.ds-primary').first()).toBeVisible();
    if (width >= 640) expect((await page.getByTestId('distribution-ask-sub').boundingBox()).width, 'the token line stays under Ask').toBeLessThanOrEqual(150);
    await check('out', '.ds-header');

    budget = BUDGET; asks = { json: { proposals: rows } };
    for (const tab of TABS) { await go(tab); await expect(ask).toContainText('4 waiting'); await fits(`tab ${tab || 'overview'}`); }
  });
}
