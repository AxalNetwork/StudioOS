/** #10818 (D10818): Distribution Channels in the built SPA at 1440, 768 and 390, light and dark: every state, axe and no sideways page scroll. Synthetic data. */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';

const card = (key, name, status, over = {}) => ({ key, name, status, reason: null, permission: null, identity: null, href: null, ...over });
const own = (key, name, status, provider, permission, reason = null) => card(key, name, status, { permission, reason, href: `/account/connectors/${provider}` });
const FIXED = [card('linkedin', 'LinkedIn', 'needs_approval', { reason: 'Needs LinkedIn’s approval before Axal VC can post or message.' }),
  card('google_ads_youtube', 'Google Ads · YouTube', 'not_offered', { reason: 'No connection exists yet. Spend is typed by hand or read from Mercury.' })];
const channel = (uid, name, status, owner, over) => ({ uid, name, kind: null, status, owner: owner && { user_id: 1, name: owner, avatar: null }, purpose: 'Synthetic purpose', last_activity: '2026-12-01T10:00:00Z', results: null, results_reason: 'Not recorded: no UTM tag', campaigns: [], ...over });
const FULL = { can_write: true, members: [], channels: [channel('a', 'Synthetic posts', 'active', 'Fay Founder', { results: 11 }), channel('b', 'Synthetic notes', 'testing', 'Cal Cofounder', { results: 0 }), channel('c', 'Synthetic search', 'paused', null, {})],
  connections: [card('email:a', 'Email', 'connected', { permission: 'Send mail you approve from your own mailbox', identity: 'synthetic@example.test', href: '/email' }),
    own('whatsapp', 'WhatsApp', 'paused', 'whatsapp', 'Interview capture only today', 'Paused in Connectors.'), own('telegram', 'Telegram', 'not_connected', 'telegram', 'Interview capture only today'),
    own('mercury', 'Mercury', 'connected', 'mercury', 'Read spend and results'), own('meta', 'Meta', 'not_connected', 'facebook', 'Read figures for the Facebook Page you choose'),
    own('x', 'X', 'error', 'x', 'Read your follower count', 'The connection needs attention in Connectors.'), card('tiktok', 'TikTok', 'not_offered', { reason: 'Axal VC has not turned this connection on yet.' }),
    own('publish', 'Publish', 'unreadable', 'x', null, 'Unreadable: this card could not be read. That is not a sign it is disconnected.'), ...FIXED] };
const SUPPORT = { ...FULL, can_write: false, connections: [...FULL.connections.slice(0, 8).map((c) => card(c.key, c.name, 'unavailable', { reason: 'Private connections are unavailable in a support session.' })), ...FIXED] };

test.afterEach(async ({ page }) => { if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' }); });

for (const width of [1440, 768, 390]) for (const dark of [false, true]) {
  const tag = `${width}${dark ? '-dark' : ''}`;
  test(`every Channels state reads at ${tag}`, async ({ page, request }, info) => {
    const m = await prepare(page, request);
    if (dark) await page.addInitScript(() => { try { localStorage.setItem('axal-theme', 'dark'); localStorage.setItem('theme', 'dark'); } catch { /* no storage */ } });
    await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
    let reply = { json: FULL }; let reads = 0;
    await page.route('**/api/grow/channels?*', (route) => { reads += 1; return route.fulfill(reply); });
    await page.setViewportSize({ width, height: 1000 });
    const open = async () => { await page.goto(`/grow/distribution/channels?project_id=${m.oneClick.projectId}`); if (dark) await page.evaluate(() => document.documentElement.classList.add('dark')); };
    await open();
    const tab = page.getByRole('region', { name: 'Distribution channels' });
    await expect(tab).toBeVisible({ timeout: 60_000 });
    const check = async (name) => {
      // The "From …" parts below this tab's boards keep their own faint small text (#10818 does not change them).
      const { violations } = await new AxeBuilder({ page }).include('.ds-body').exclude('[id^="from-"]').analyze();
      expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`), name).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), name).toBe(true);
      await page.screenshot({ path: info.outputPath(`${name}-${tag}.png`), fullPage: true });
    };
    const box = (name) => tab.locator('article').filter({ has: page.getByRole('heading', { name, exact: true }) });
    await expect(tab.getByRole('row', { name: /Synthetic notes/ })).toContainText('0 leads');
    await expect(tab.getByRole('row', { name: /Synthetic search/ })).toContainText('Not recorded: no UTM tag');
    await expect(box('TikTok').getByRole('button')).toHaveCount(0);
    await expect(box('LinkedIn').getByRole('button', { name: 'Connect' })).toBeDisabled();
    await check('full');

    await box('Meta').getByRole('button', { name: 'Connect' }).click();
    await expect(page.getByRole('dialog', { name: 'Connect Meta?' })).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();
    const before = reads;
    reply = { json: SUPPORT };
    await box('Publish').getByRole('button', { name: 'Try again' }).click();
    await expect(box('Publish')).toContainText('Unavailable');
    expect(reads).toBe(before + 1);
    await expect(box('Email').getByRole('button')).toHaveCount(0);
    await check('support');
    reply = { status: 503, json: { detail: 'synthetic' } };
    await open();
    await expect(page.getByText('Unreadable: channels could not be read.')).toBeVisible({ timeout: 60_000 });
    await check('unreadable');
    reply = { json: { ...FULL, channels: [] } };
    await page.getByRole('button', { name: 'Try again' }).first().click();
    await expect(tab).toContainText('No channels recorded yet.');
    await check('empty');
  });
}
