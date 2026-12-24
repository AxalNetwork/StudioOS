/** #10819 (D10819): Campaigns, New campaign and the sheet in the built SPA at 1440, 768 and 390, light and dark. Synthetic data. */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';

const row = (uid, name, status, over = {}) => ({ uid, name, status, goal: 'demos', utm_campaign: uid, starts_on: '2026-10-01', ends_on: '2027-01-31', budget_cents: 100000, budget_used_pct: null, channels: [], items: { content: 2, drafts: 1 }, leads: 18, demos: 5, customers: 1, audience_kind: 'icp', segment: { id: 7, name: 'Ops leads, 20–200 staff' }, linked_items: [], ...over });
const google = { uid: 'g', name: 'Google Search', planned_budget_cents: 4000, budget_type: 'daily', spend_cents: 62000, spend_source: 'mercury', spend_reason: null }, linkedin = { uid: 'li', name: 'LinkedIn', planned_budget_cents: 40000, budget_type: 'lifetime', spend_cents: null, spend_source: null, spend_reason: 'Not recorded: no spend entered for these months' };
const ROWS = [row('spring', 'Spring demo push', 'active', { channels: [google, linkedin], linked_items: [{ uid: 'p1', kind: 'content_item', title: 'LinkedIn post', status: 'planned', channel: { uid: 'li', name: 'LinkedIn' } }] }), row('waitlist', 'Waitlist sign-ups', 'draft', { utm_campaign: null, goal: 'signups' }),
  row('guide', 'Pricing guide launch', 'paused', { budget_used_pct: 100, channels: [{ ...google, spend_cents: 100000 }] }), row('beta', 'Beta launch', 'ended', { budget_used_pct: 96 })];
const CHANNELS = [{ uid: 'g', name: 'Google Search', kind: 'ads', connected: null }, { uid: 'li', name: 'LinkedIn', kind: 'organic', connected: true }, { uid: 'news', name: 'Newsletter', kind: 'newsletter', connected: false }];
const proposal = (uid, channel_uid, kind, text) => ({ uid, status: 'proposed', rail_option: 'draft:distribution', payload: { version: 1, project: 1, campaign_uid: null, target: 'form', kind, channel_uid, text, sources: [] } });

test.afterEach(async ({ page }) => { if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' }); });

for (const width of [1440, 768, 390]) for (const dark of [false, true]) {
  const tag = `${width}${dark ? '-dark' : ''}`;
  test(`every Campaigns state reads at ${tag}`, async ({ page, request }, info) => {
    const m = await prepare(page, request);
    if (dark) await page.addInitScript(() => { try { localStorage.setItem('axal-theme', 'dark'); localStorage.setItem('theme', 'dark'); } catch { /* no storage */ } });
    await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
    let list = { json: { campaigns: ROWS, counts: { all: 4, active: 1, draft: 1, paused: 1, ended: 1 } } }, unread = { json: { state: 'ready', count: 4 } }, write = true;
    const pid = m.oneClick.projectId, rows = [proposal('a', 'li', 'post', 'Most ops teams lose a day a week to manual dispatch.'), proposal('b', 'news', 'newsletter', 'This month: a demo slot for readers.')].map((p) => ({ ...p, payload: { ...p.payload, project: pid } }));
    await page.route('**/api/cycles/grow/campaigns**', (route) => { const uid = new URL(route.request().url()).pathname.split('/campaigns/')[1]; return route.fulfill(uid ? { json: { campaign: { ...ROWS.find((r) => r.uid === uid), created_at: '2026-10-01', created_by: 'A founder' } } } : list); });
    await page.route('**/form-options?**', (route) => route.fulfill({ json: { can_write: write, channels: CHANNELS, segments: [{ id: 7, name: 'Ops leads', source: 'icp_definition' }], pieces: [], drafts: [] } }));
    await page.route('**/api/grow/inbox/unread**', (route) => route.fulfill(unread));
    await page.route('**/api/grow/sequences/due**', (route) => route.fulfill({ json: { rows: [{ state: 'due' }, { state: 'due' }] } }));
    await page.route('**/api/grow/distribution/ask/**', (route) => route.request().method() === 'GET' ? route.fulfill({ json: { proposals: rows } }) : route.fulfill({ json: { proposal: { ...rows[0], status: 'accepted' } } }));
    await page.setViewportSize({ width, height: 2700 });
    const go = async (path, ready) => {
      await page.goto(`/grow/distribution/campaigns${path}?project_id=${pid}`);
      await expect(ready()).toBeVisible({ timeout: 20_000 });
      if (dark) await page.evaluate(() => document.documentElement.classList.add('dark'));
    };
    const check = async (name, scope) => {
      await page.waitForTimeout(250);
      const { violations } = await new AxeBuilder({ page }).include(scope).exclude('[data-testid=distribution-ask]').analyze(); // the header's shared Ask button is not this page's to rename
      expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`), name).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), name).toBe(true);
      expect(await page.locator('.cm-budgets').evaluateAll((els) => els.filter((e) => e.scrollWidth > e.clientWidth + 1).length), `${name}: the budget fields fit`).toBe(0);
      await page.screenshot({ path: info.outputPath(`${name}-${tag}.png`), fullPage: true });
    };
    const card = () => page.getByTestId('campaigns-need-you');
    await go('', card);
    for (const text of ['has no UTM tag', 'its budget was reached', '4 replies wait', '2 steps due']) await expect(card()).toContainText(text);
    await expect(page.getByTestId('campaign-spring')).toBeVisible();
    await check('list', '.ds-body');
    unread = { status: 500, json: {} }; list = { status: 500, json: {} };
    await go('', card);
    await expect(card()).toContainText('Unreadable: replies could not be counted');
    await expect(page.getByRole('alert')).toContainText('Unreadable: campaigns could not be read');
    await check('unreadable', '.ds-body');
    list = { json: { campaigns: [], counts: { all: 0, active: 0, draft: 0, paused: 0, ended: 0 } } }; unread = { json: { state: 'ready', count: 0 } };
    await go('', () => page.getByText('No campaigns yet.'));
    await check('empty', '.ds-body');
    await go('/spring', () => page.getByTestId('campaign-sheet'));
    await expect(page.getByTestId('campaign-sheet')).toContainText('$620 · Mercury');
    await check('sheet', '[data-testid=campaign-sheet]');
    const editor = '[data-testid=new-campaign-page]', next = () => page.getByRole('button', { name: 'Continue', exact: true });
    await go('/new', () => page.locator(editor));
    await page.getByPlaceholder('For example: Spring demo push').fill('Spring demo push');
    await page.getByRole('radio', { name: /Demos/ }).click(); await check('goal', editor); await next().click();
    await page.getByRole('radio', { name: /No segment/ }).click(); await next().click();
    for (const box of await page.locator('.cm-checkbox input').all()) await box.check();
    await next().click();
    await page.getByLabel('Starts on').last().fill('2027-01-15'); await page.getByLabel('Ends on').last().fill('2027-01-10');
    await expect(page.getByText('The end date is before the start date.')).toBeVisible();
    await check('dates', editor);
    await page.getByLabel('Ends on').last().fill('2027-01-31'); await next().click();
    await expect(page.getByLabel('LinkedIn asset')).toContainText('Most ops teams');
    await expect(page.getByText('3 channels not decided')).toBeVisible();
    await check('assets', editor);
    await page.getByLabel('LinkedIn asset').getByRole('button', { name: 'Accept' }).click();
    await expect(page.getByLabel('LinkedIn asset').locator('textarea')).toHaveValue(/Most ops teams/);
    await page.getByRole('button', { name: 'Skip Google Search' }).click(); await page.getByRole('button', { name: 'Skip Newsletter' }).click();
    await check('decided', editor); await next().click();
    await expect(page.getByRole('table', { name: 'Plan per channel' })).toContainText('Skipped');
    await check('schedule', editor);
    write = false;
    await go('/new', () => page.getByTestId('new-campaign-reader'));
    await check('reader', '[data-testid=new-campaign-reader]');
  });
}
