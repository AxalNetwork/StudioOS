/**
 * D10613 part 3 (#10613, canvas RST-39, RST-46 and RST-41 step 6): a decision packet as a task in Eadwyn's Tasks tab,
 * at 1440 and 390, light and dark, by keyboard and with axe. The account and the Studio are the real Worker's
 * (`server.ts`); the packet is answered here. The same task from a real decision is the last step of
 * `research_packet_10613.spec.mjs`. Every name is made up.
 *
 *   npm run build   (repo root)
 *   cd frontend && npx --no-install playwright test -c tests/visual/playwright.config.mjs eadwyn_packet_task_10613.spec.mjs
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';

const TITLE = 'Sample investor shortlist';
const none = { state: 'not_recorded' };
const accepted = { receipt_uid: 'abcdef0123456789', kind: 'accept', version: 5, reviewer_name: 'Sample Reviewer', item: null, reason: null, next_owner_name: null, rubric_met: [0, 1], recorded_at: '2026-10-19 09:12:00', reopened: null };
const returned = { ...accepted, receipt_uid: '1111111122222222', kind: 'return', version: 4, item: { key: 'b', title: 'Sample Fund B' }, reason: 'Confirm Sample Fund B is still deploying.', next_owner_name: 'Sample Analyst', recorded_at: '2026-10-12 17:05:00' };
const packet = { uid: 'sample', as: 'reviewer', producer_name: 'Sample Analyst', reviewer_name: 'Sample Reviewer',
  stages: { work: { state: 'done', at: '2026-10-13 11:40:00', version: 5 }, verdict: { state: 'accept', at: '2026-10-19 09:12:00', version: 5 }, buyer_acceptance: none, payment: none, investment_decision: none },
  version: { version: 5, frozen_at: '2026-10-13 11:40:00', report_version: 2, title: TITLE, purpose: 'Choose who to approach', question: 'Which five first?', recipient_name: 'Sample Founder', rubric: ['Fits', 'Dated', 'Owned'] },
  items: [], earlier_versions: [{ version: 4, frozen_at: '2026-10-12 16:20:00' }], decision: accepted, history: [returned], work: { minutes: 380, versions_without: 0 }, locked: null, next_owners: [] };
const row = { uid: 'sample', title: TITLE, version: 5, frozen_at: packet.version.frozen_at, producer_name: 'Sample Analyst', as: 'reviewer', verdict: { kind: 'accept', recorded_at: accepted.recorded_at } };

test.setTimeout(60_000);

for (const width of [1440, 390]) for (const theme of ['light', 'dark']) {
  test(`the packet task at ${width}px in ${theme}`, async ({ browser, request }) => {
    const phone = width === 390;
    const { b } = (await (await request.get('/__visual/manifest')).json()).venturespace.find((x) => x.scenario === 'packet' && x.width === width);
    // Every case of one width is the same account on one server, so the product tour is already seen in each, whichever runs first.
    const seen = await request.post('/api/onboarding/meta', { headers: { Authorization: `Bearer ${b.token}` }, data: { tour_seen: true } });
    expect(seen.ok()).toBe(true);
    const context = await browser.newContext({ viewport: { width, height: 900 }, baseURL: test.info().project.use.baseURL, serviceWorkers: 'block', reducedMotion: 'reduce', locale: 'en-US', timezoneId: 'UTC' });
    await context.addInitScript(({ token, user, version }) => {
      localStorage.setItem('token', token); localStorage.setItem('user', JSON.stringify(user));
      localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version, decided: true, updatedAt: '2026-10-20T00:00:00Z', categories: { essential: true } }));
    }, { token: b.token, user: b.user, version: CONSENT_VERSION });
    await context.route((url) => url.hostname !== '127.0.0.1', (r) => r.abort('blockedbyclient'));
    if (theme === 'dark') await context.route('**/api/settings/appearance', (r) => (r.request().method() === 'GET' ? r.fulfill({ json: { theme: 'dark' } }) : r.continue()));
    let list = { status: 500, json: { error: 'internal' } };
    let answer = { json: packet };
    await context.route('**/api/research/packets', (r) => r.fulfill(list));
    await context.route('**/api/research/packets/sample', (r) => r.fulfill(answer));
    const page = await context.newPage();
    await page.clock.setFixedTime(new Date('2026-10-20T10:00:00Z'));
    const good = async (name) => {
      const scope = await page.getByTestId('packet-task').count() ? '[data-testid="packet-task"]' : '[data-testid="packet-tasks"]';
      const found = await new AxeBuilder({ page }).include(scope).analyze();
      expect(found.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([]);
      if (phone) for (const el of await page.locator(`${scope} button:visible, ${scope} a:visible`).all()) expect((await el.boundingBox()).height, await el.innerText()).toBeGreaterThanOrEqual(44);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.locator(scope).screenshot({ path: test.info().outputPath(`${name}-${width}-${theme}.png`) });
    };

    await page.goto('/studio?tab=tasks');
    // The Studio draws its tabs again when it adds the venture to the address.
    await page.waitForURL(/project_id=/);
    await expect(page.getByTestId('packet-tasks-unavailable')).toContainText('not the same as none naming you');
    await expect(page.getByTestId('eadwyn-tasks-panel')).toBeVisible();
    if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/);
    await good('list-unavailable');
    list = { json: { packets: [row] } };
    await page.getByTestId('packet-tasks').getByRole('button', { name: 'Try again' }).click();

    // By keyboard: open, read, back, and the row has focus again.
    const task = page.getByTestId('packet-task-sample');
    await expect(task).toContainText('Accepted version 5');
    await good('list');
    await task.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 2, name: `Review ${TITLE}` })).toBeFocused();
    await expect(page.getByTestId('packet-task-receipt')).toContainText('RCPT-ABCDEF01');
    await expect(page.getByTestId('packet-task-earlier')).toContainText('Returned one item on version 4: Sample Fund B');
    await expect(page.getByTestId('eadwyn-tasks-panel')).toHaveCount(0);
    await good('accepted');
    await page.keyboard.press('Shift+Tab');
    await expect(page.getByTestId('packet-task-back')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(task).toBeFocused();

    answer = { json: { ...packet, decision: { ...returned, version: 5 }, history: [] } };
    await task.click();
    await expect(page.getByTestId('packet-task-receipt')).toContainText('Confirm Sample Fund B is still deploying.');
    await good('returned');
    await page.getByTestId('packet-task-back').click();
    answer = { status: 500, json: { error: 'internal' } };
    await task.click();
    await expect(page.getByTestId('packet-task-unavailable')).toBeVisible();
    await good('unavailable');
    answer = { status: 409, json: { error: 'packet_reassigned', message: 'Someone else.', reviewer_name: 'Sample Other', reassigned_at: '2026-10-19 12:00:00' } };
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.getByTestId('packet-task-reassigned')).toContainText('Sample Other is the reviewer now, since 19 Oct 2026, 12:00 UTC');
    await good('reassigned');
    await context.close();
  });
}
