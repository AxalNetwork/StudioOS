/** #4865 (ERL-19 to ERL-21): Grow Overview's two "with Eadwyn" cards at 1440 and 390, light and dark: the price
 * after the press, short evidence, the proposal, Eadwyn off, no sideways scroll and no axe violation in the cards.
 * The rail reads are answered here with invented records; no model runs.
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';
import { MODULES } from '../../src/pages/cycles/adapters/grow.js';
test.setTimeout(90_000);

const missing = { state: 'not_recorded', value: null };
const series = {
  distribution: { channels: [{ name: 'Newsletter', state: 'active', spend_cents: 12000, customers: 2, cac_cents: 6000 }, { name: 'A podcast with a long synthetic name', state: 'testing', spend_cents: null, customers: 0, cac_cents: null }], funnel: [], tiktok: null },
  'product-improvement': [{ theme: 'Setup takes too long', open: 5, planned: 2, shipped: 0 }, { theme: 'Pricing unclear', open: 4, planned: 0, shipped: 0 }],
};
const overview = {
  cycle: 'grow', question: 'How does this venture become larger and more enduring?', figures: [],
  attention: { state: 'ready', writable: true, period: '2026-10', focus: missing, measurement: missing, primary: null, items: [], signals: {} },
  changes: { state: 'ready', items: [] },
  cards: MODULES.map((m) => ({ ...m, state: series[m.slug] ? 'ok' : 'empty', range: 'This month', caption: '', reason: null, series: series[m.slug] ?? [], next: null })),
};
const sse = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

for (const [width, dark] of [[1440, false], [1440, true], [390, false], [390, true]]) {
  test(`Grow's Eadwyn cards at ${width}px${dark ? ' in dark' : ''}`, async ({ page, request }, testInfo) => {
    const m = await prepare(page, request);
    const state = { short: false };
    await page.setViewportSize({ width, height: 900 });
    if (dark) await page.addInitScript(() => { try { localStorage.setItem('theme', 'dark'); } catch { /* storage off */ } });
    await page.route('**/api/cycles/grow/overview*', (r) => r.fulfill({ json: overview }));
    await page.route('**/api/ai/rail/proposals?*', (r) => r.fulfill({ json: { proposals: [] } }));
    await page.route('**/api/ai/rail/quote', (r) => (state.short
      ? r.fulfill({ status: 409, json: { error: 'evidence_short', message: '1 of 2 channels have a spend or an attributed customer this month (Newsletter). Comparing needs two. Nothing ran; nothing was charged.' } })
      : r.fulfill({ json: { ok: true, quote: { uid: 'q1', model: '@cf/meta/llama-3.1-8b-instruct-fp8', hold_microusd: 1200 } } })));
    await page.route('**/api/ai/rail/run', (r) => r.fulfill({ contentType: 'text/event-stream', body: sse('done', { proposals: [{ uid: 'p1', title: 'Pricing test', value: 'Ask people who said "Pricing unclear" what they expected to pay, then show them [your price].' }], dropped: [], charged_microusd: 900 }) }));
    await page.goto(`/grow?project_id=${m.oneClick.projectId}`);
    if (dark) await page.evaluate(() => document.documentElement.classList.add('dark'));
    const cards = page.getByTestId('grow-eadwyn-cards');
    await expect(cards).toBeVisible();
    await expect(page.getByTestId('grow-channels-card')).toContainText('Not recorded');
    await expect(cards).not.toContainText('$0.0012');

    const themes = page.getByTestId('button-grow-draft:pricing_test');
    await themes.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('eadwyn-run-confirm')).toContainText('up to $0.0012');
    await page.getByTestId('button-eadwyn-run').click();
    await expect(page.getByTestId('eadwyn-proposal')).toContainText('proposed, not kept');
    state.short = true;
    await page.getByTestId('button-grow-summarise:channels').click();
    await expect(page.getByTestId('grow-eadwyn-answer-summarise:channels')).toContainText('Comparing needs two');
    if (width < 1024) for (const b of await cards.getByRole('button').all()) expect((await b.boundingBox()).height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const axe = await new AxeBuilder({ page }).include('[data-testid="grow-eadwyn-cards"]').analyze();
    expect(axe.violations.map((v) => [v.id, v.nodes.map((n) => n.target.join(' '))])).toEqual([]);
    await cards.scrollIntoViewIfNeeded();
    await cards.screenshot({ path: testInfo.outputPath(`grow-eadwyn-${width}${dark ? '-dark' : ''}.png`) });
  });
}
