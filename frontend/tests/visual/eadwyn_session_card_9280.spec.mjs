/**
 * #9280 (D9280, D9274 REC1 to REC3): recording a session from Eadwyn's chat on the founder's `/studio`, with the
 * real Worker and the built SPA, at 1440 and 390, light and dark.
 *
 *   · the Record step opens from the composer, holds Start until the title and the consent, and Start opens a real
 *     conversation (`POST /founder/validate/sessions`); the microphone is a silent synthetic stream;
 *   · the card records in the thread; after a reload the Worker's own list brings it back;
 *   · a ready card (its read is a fixture, so no model runs) shows the summary and findings, and Build from this
 *     opens the module's own form filled with them;
 *   · nothing runs past the screen, phone targets are 44px and axe finds no contrast fault in the step or the card.
 *
 * Every name is synthetic. Screenshots go to the test's output folder; there is no baseline.
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';

// #10424: a handler may be mid-fetch when the test ends.
test.afterEach(async ({ page }) => { if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' }); });
test.setTimeout(120_000);

const SUMMARY = 'The team reviewed the synthetic July pilot. Growers want yield per block weeks before harvest, and buyers ask for a range in early August.';
const finding = (id, kind, payload, module, slug, quote) => ({ id, kind, payload, module, slug, status: 'pending', can_accept: true, source: 'studioos', cite: { from: 0, to: 2000, quote } });
const PLACEMENTS = { runs: [{ run_id: 'r1', source: 'studioos', placements: [
  finding(9001, 'demand_signal', { signal: 'would_pay', detail: 'Would pay to see yield per block' }, 'demand_signals', 'demand-signals', 'If I knew block yields in July I would book the buyer early.'),
  finding(9002, 'competitor_mention', { name: 'Example Rival', context: 'Tried it and went back to paper' }, 'market_intelligence', 'market-intelligence', 'A couple of them went back to paper.'),
] }] };

async function openChat(page, width) {
  if (width < 1024) await page.getByRole('button', { name: 'Open', exact: true }).click({ timeout: 60_000 });
  await expect(page.getByRole('textbox', { name: 'Message Eadwyn' })).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState('networkidle');
}
async function sound(page, sel, width) {
  const axe = await new AxeBuilder({ page }).withRules(['color-contrast']).include(sel).analyze();
  expect(axe.violations.flatMap((v) => v.nodes.map((n) => `${n.target.join(' ')}: ${n.any.map((a) => a.message).join('; ')}`))).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing wider than the screen').toBe(true);
  if (width < 768) for (const b of await page.locator(sel).getByRole('button').all()) expect((await b.boundingBox()).height, await b.innerText()).toBeGreaterThanOrEqual(43.5);
}

for (const [width, theme] of [[1440, 'light'], [390, 'dark'], [1440, 'dark'], [390, 'light']]) {
  test(`record, find again and build from a session at ${width}px, ${theme}`, async ({ page, request }, testInfo) => {
    const shot = async (n) => page.screenshot({ path: testInfo.outputPath(`${n}-${width}-${theme}.png`) });
    const m = await prepare(page, request);
    const auth = { Authorization: `Bearer ${m.token}` };
    expect((await request.post('/api/onboarding/meta', { headers: auth, data: { tour_seen: true } })).ok()).toBe(true);
    const projectId = m.oneClick.projectId;
    await page.addInitScript(({ id, dark }) => {
      localStorage.setItem('active_project', JSON.stringify({ id, name: 'Example Orchards', company: null }));
      if (dark) localStorage.setItem('theme', 'dark');
      const silent = async () => new AudioContext().createMediaStreamDestination().stream;
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { configurable: true, value: silent });
    }, { id: projectId, dark: theme === 'dark' });
    await page.route('**/api/settings/appearance', (r) => (r.request().method() === 'GET' ? r.fulfill({ json: { theme } }) : r.continue()));
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`/studio?project_id=${projectId}`);
    await openChat(page, width);

    await page.getByTestId('eadwyn-record').click();
    const step = page.getByTestId('record-session');
    await expect(step).toContainText('Not available yet');
    await expect(page.getByTestId('record-start')).toHaveAttribute('aria-disabled', 'true');
    await page.getByTestId('record-title').fill('Weekly product sync');
    await page.getByTestId('record-consent').check();
    await shot('step');
    await sound(page, '[data-testid="record-session"]', width);
    const opened = page.waitForResponse((r) => r.url().endsWith('/api/founder/validate/sessions') && r.request().method() === 'POST');
    await page.getByTestId('record-start').click();
    const answer = await opened;
    expect(answer.status()).toBe(201);
    const { session } = await answer.json();
    const card = page.locator(`[data-session="${session.id}"]`);
    await expect(card).toHaveAttribute('data-stage', 'recording');
    await card.scrollIntoViewIfNeeded();
    await shot('recording');
    await sound(page, `[data-session="${session.id}"]`, width);

    // The reload: the Worker lists it, and this tab holds it again, paused.
    await page.reload();
    await openChat(page, width);
    await expect(card).toHaveAttribute('data-stage', 'paused');

    // Its processing is not run here (that calls a model): the same session, read as finished.
    const done = { ...session, status: 'structured', active_ms: 1_092_000 };
    await page.route('**/api/founder/validate/sessions/active', (r) => r.fulfill({ json: { items: [] } }));
    await page.route('**/api/founder/validate/sessions/conversations*', (r) => r.fulfill({ json: { items: [{ session: done, processing: { stage: 'done' } }], allowance: { used: 1, limit: 10 } } }));
    await page.route(`**/api/founder/validate/sessions/${session.id}`, (r) => r.fulfill({ json: { session: done, processing: { stage: 'done' }, digest: { overview: [{ text: SUMMARY }] } } }));
    await page.route(`**/api/founder/validate/sessions/${session.id}/placements`, (r) => r.fulfill({ json: PLACEMENTS }));
    await page.reload();
    await openChat(page, width);
    await expect(card).toHaveAttribute('data-stage', 'ready');
    await expect(card).toContainText(SUMMARY);
    await card.scrollIntoViewIfNeeded();
    await shot('ready');
    // The full-screen view draws the same thread.
    if (width >= 1024) {
      await page.getByTestId('eadwyn-fullscreen-open').click();
      await expect(page.getByRole('dialog').locator(`[data-session="${session.id}"]`)).toContainText(SUMMARY);
      await shot('fullscreen');
      await page.keyboard.press('Escape');
    }
    await page.getByTestId('session-build').click();
    await shot('build');
    await sound(page, `[data-session="${session.id}"]`, width);
    await page.getByRole('menuitem', { name: /Create customer segment/ }).click();
    await expect(page.getByLabel('Context')).toHaveValue(SUMMARY);
    await expect(page.getByLabel('Segment', { exact: true })).toHaveValue('');
    await shot('form');
    // One recording at a time: the next width starts clean.
    await request.delete(`/api/founder/validate/sessions/${session.id}`, { headers: auth });
  });
}
