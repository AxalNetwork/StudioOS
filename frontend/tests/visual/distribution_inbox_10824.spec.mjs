/** #10824 (D10824): Distribution Inbox in the built SPA at 1440, 768 and 390, light and dark: thread with a suggestion, edit, empty, refused, unreadable. Synthetic people. */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';

const CHANNELS = ['email', 'whatsapp', 'linkedin', 'telegram', 'sms', 'voice'].map((channel) => ({ channel, state: channel === 'email' ? 'connected' : 'not_connected' }));
const person = (uid, organization, name) => ({ uid, name, organization, status: 'replied' });
const A = person('a', 'Synthetic Freight', 'Prospect A');
const THREADS = [{ contact: A, campaign: null, unread: true, channel: 'email', last_at: '2026-12-10T09:00:00Z', last_line: 'Happy to see it. Is Thursday good?' },
  { contact: person('b', 'Synthetic Ops', 'Prospect B'), campaign: null, unread: false, channel: null, last_at: '2026-12-08T09:00:00Z', last_line: 'Not this quarter, thanks.' }];
const LIST = { state: 'ready', threads: THREADS, unread_count: 1, needs_you: { count: 1, organization: null }, channels: CHANNELS, can_write: true };
const THREAD = { state: 'ready', feedback_state: 'ready', can_write: true, recipient: 'prospect@example.test', accounts: [{ uid: 'm', address: 'own@example.test', display_name: 'Synthetic mailbox', status: 'active' }],
  thread: { contact: A, campaign: null, messages: [{ key: 'sent:1', direction: 'outbound', channel: 'email', at: '2026-12-07T09:00:00Z', subject: 'A demo', body: 'Would a 20-minute demo be useful?' }, { key: 'contact:1', direction: 'inbound', channel: 'email', at: '2026-12-10T09:00:00Z', subject: null, body: 'Happy to see it. Is Thursday good?' }] } };
const PROPOSAL = { uid: 'p1', status: 'proposed', rail_option: 'draft:distribution', payload: { version: 1, project: 1, campaign_uid: null, target: 'form', kind: 'reply', text: 'Thursday works. I will send an invitation.', sources: [], contact_uid: 'a' } };

test.afterEach(async ({ page }) => { if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' }); });

for (const width of [1440, 768, 390]) for (const dark of [false, true]) {
  const tag = `${width}${dark ? '-dark' : ''}`;
  test(`every Inbox state reads at ${tag}`, async ({ page, request }, info) => {
    const m = await prepare(page, request);
    if (dark) await page.addInitScript(() => { try { localStorage.setItem('axal-theme', 'dark'); localStorage.setItem('theme', 'dark'); } catch { /* no storage */ } });
    await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
    let list = { json: LIST }, open = [PROPOSAL]; const writes = [];
    await page.route('**/api/grow/inbox**', (route) => {
      const url = new URL(route.request().url());
      if (route.request().method() === 'POST') return route.fulfill({ json: { ok: true } });
      return url.pathname.endsWith('/grow/inbox') ? route.fulfill(list) : route.fulfill({ json: url.pathname.endsWith('/unread-count') ? { count: 1, needs_you: { count: 1, organization: null }, state: 'ready' } : THREAD });
    });
    await page.route('**/api/grow/distribution/ask/**', (route) => {
      const url = route.request().url();
      if (url.includes('/proposals')) return route.fulfill({ json: { proposals: open } });
      writes.push(JSON.parse(route.request().postData())); open = [];
      return route.fulfill({ json: { proposal: { ...PROPOSAL, status: 'accepted' } } });
    });
    await page.route('**/api/mail/**', (route) => { if (route.request().method() === 'POST') writes.push('mail'); return route.fulfill({ json: {} }); });
    await page.setViewportSize({ width, height: 1000 });
    await page.goto(`/grow/distribution/inbox?project_id=${m.oneClick.projectId}`);
    const inbox = page.locator('.distribution-inbox');
    await expect(inbox.getByText('Not this quarter, thanks.')).toBeVisible({ timeout: 20_000 });
    if (dark) await page.evaluate(() => document.documentElement.classList.add('dark'));
    const check = async (name) => {
      const { violations } = await new AxeBuilder({ page }).include('.ds-body').analyze();
      expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`), name).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), name).toBe(true);
      await page.screenshot({ path: info.outputPath(`${name}-${tag}.png`), fullPage: true });
    };
    await check('list');
    await inbox.getByRole('button', { name: /Synthetic Freight/ }).click();
    const card = page.getByTestId('inbox-suggested-reply');
    await expect(card).toContainText('Thursday works.');
    await check('suggested');
    await card.getByRole('button', { name: 'Edit' }).click();
    await check('edit');
    await card.getByRole('button', { name: 'Cancel edit' }).click();
    await card.getByRole('button', { name: 'Accept' }).click();
    await expect(page.getByLabel('Write a reply, or ask Eadwyn.')).toHaveValue(PROPOSAL.payload.text);
    await expect(card).toHaveCount(0);
    await check('accepted');
    expect(writes).toHaveLength(1);

    list = { status: 503, json: { detail: 'synthetic' } };
    await inbox.getByRole('button', { name: 'Refresh replies' }).click();
    await expect(inbox).toContainText('Unreadable: some replies could not be read');
    list = { json: { ...LIST, threads: [], unread_count: 0 } };
    await page.reload();
    await expect(inbox.getByText('No replies yet.')).toBeVisible();
    if (dark) await page.evaluate(() => document.documentElement.classList.add('dark'));
    await check('empty');
    list = { status: 503, json: { detail: 'synthetic' } };
    await page.reload();
    await expect(inbox).toContainText('Unreadable');
    if (dark) await page.evaluate(() => document.documentElement.classList.add('dark'));
    await check('unreadable');
    list = { status: 403, json: { error: 'support_session_refused', code: 'support_session_refused', message: 'Use your own account to read replies.', detail: 'Use your own account to read replies.' } };
    await page.reload();
    await expect(page.getByTestId('inbox-refused')).toContainText('Use your own account to read replies.');
    if (dark) await page.evaluate(() => document.documentElement.classList.add('dark'));
    await check('refused');
  });
}
