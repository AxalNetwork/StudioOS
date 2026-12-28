/**
 * D9280 part 2 (#9280): Sessions from Eadwyn on Validate › Customer research, with the built SPA and the real
 * Worker, at 1440 and 390, light and dark. The Worker's own answer for a venture with none comes first; the rows
 * then come from a fixture, so no recording is made and no model runs.
 *
 * Every name is synthetic. Screenshots go to the test's output folder; there is no baseline.
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';

// #10424: a handler may be mid-fetch when the test ends.
test.afterEach(async ({ page }) => { if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' }); });
test.setTimeout(120_000);

const row = (id, title, purpose, status, stage) => ({ session: { id, conversation_title: title, conversation_purpose: purpose, status, started_at: `2026-12-${String(id).padStart(2, '0')} 09:00:00` }, processing: stage ? { stage } : null });
const FIRST = { more: true, items: [
  row(12, 'Weekly product sync with the growers panel and the July pilot buyers', 'team_meeting', 'structured', 'done'),
  row(11, 'Notes after the site visit', 'founder_notes', 'transcribing', 'transcribing'),
  row(10, 'Call with Example Rival', 'call', 'recorded', 'failed'),
] };

for (const [width, theme] of [[1440, 'light'], [390, 'dark'], [1440, 'dark'], [390, 'light']]) {
  test(`the member's chat recordings are listed in Validate at ${width}px, ${theme}`, async ({ page, request }, testInfo) => {
    const m = await prepare(page, request);
    const auth = { Authorization: `Bearer ${m.token}` };
    expect((await request.post('/api/onboarding/meta', { headers: auth, data: { tour_seen: true } })).ok()).toBe(true);
    const projectId = m.oneClick.projectId;
    await page.addInitScript((dark) => { if (dark) localStorage.setItem('theme', 'dark'); }, theme === 'dark');
    await page.route('**/api/settings/appearance', (r) => (r.request().method() === 'GET' ? r.fulfill({ json: { theme } }) : r.continue()));
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/validate/customer-research?project_id=${projectId}`);
    const list = page.getByTestId('validate-section-chat-sessions');
    await expect(page.getByTestId('chat-sessions-none')).toBeVisible({ timeout: 60_000 });

    await page.route('**/sessions/conversations?**', (r) => r.fulfill({ json: r.request().url().includes('before=10') ? { items: [row(9, 'First sync', 'team_meeting', 'structured', 'done')], more: false } : FIRST }));
    await page.reload();
    await expect(list.getByRole('listitem')).toHaveCount(3, { timeout: 60_000 });
    await expect(list).toContainText('Processing stopped');
    await page.getByTestId('chat-sessions-older').click();
    await expect(list.getByRole('listitem')).toHaveCount(4);
    await list.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath(`list-${width}-${theme}.png`) });

    const axe = await new AxeBuilder({ page }).withRules(['color-contrast', 'heading-order', 'list', 'listitem']).include('[data-testid="validate-section-chat-sessions"]').analyze();
    expect(axe.violations.flatMap((v) => v.nodes.map((n) => `${v.id} ${n.target.join(' ')}: ${n.any.map((a) => a.message).join('; ')}`))).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing wider than the screen').toBe(true);
    if (width < 768) for (const a of await list.getByRole('link').all()) expect((await a.boundingBox()).height).toBeGreaterThanOrEqual(43.5);
    await expect(list.getByRole('link').first()).toHaveAttribute('href', '/validate/session/12');
  });
}
