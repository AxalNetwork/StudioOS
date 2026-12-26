/**
 * D7514 (#7514, boards HC3B and ERL-25): the Help Center's rail and its two "with Eadwyn" controls at 1440 and 390,
 * light and dark: price, cited answer, ticket draft in the member's own form, and refusals. Every read is answered here
 * with invented records and no model runs. A ticket filed by anything but the member's own Submit fails the test.
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';
test.setTimeout(90_000);
test.use({ actionTimeout: 10_000 });

const sse = (data) => `event: done\ndata: ${JSON.stringify({ proposals: [], dropped: [], charged_microusd: null, ...data })}\n\n`;
const Q = 'how do I open a round';
const PROPOSALS = {
  'answer:help_search': { uid: 'p1', title: 'Answer from the guides', query: Q, value: 'Open Capital from the sidebar, then create a round.', guides: [{ anchor: 'capital/fundraise', title: 'Capital (fundraise)' }] },
  'draft:help_ticket': { uid: 'p2', title: 'Support ticket', query: Q, ticket_title: 'I cannot open a round', value: 'I want to open a round.\n\nSearched Help for: “how do I open a round”' },
};

for (const [width, dark] of [[1440, false], [1440, true], [390, false], [390, true]]) {
  test(`Help's Eadwyn controls at ${width}px${dark ? ' in dark' : ''}`, async ({ page, request }, testInfo) => {
    const m = await prepare(page, request);
    const asks = []; const tickets = [];
    const state = { control: null, refuse: null };
    await page.setViewportSize({ width, height: 1000 });
    if (dark) await page.addInitScript(() => { try { localStorage.setItem('theme', 'dark'); } catch { /* storage off */ } });
    await page.route('**/api/help/asks', (r) => { asks.push(r.request().postDataJSON()); return r.fulfill({ json: { id: asks.length, came_from: null, guides: [] } }); });
    await page.route('**/api/tickets', (r) => { if (r.request().method() !== 'POST') return r.fulfill({ json: [] }); tickets.push(r.request().postDataJSON()); return r.fulfill({ json: { id: 12 } }); });
    await page.route('**/api/ai/rail/proposals?*', (r) => r.fulfill({ json: { proposals: [] } }));
    await page.route('**/api/ai/rail/proposals/*/decide', (r) => r.fulfill({ json: { ok: true } }));
    await page.route('**/api/ai/rail/quote', (r) => {
      state.control = r.request().postDataJSON().control;
      return state.refuse ? r.fulfill(state.refuse) : r.fulfill({ json: { ok: true, quote: { uid: 'q1', model: '@cf/meta/llama-3.1-8b-instruct-fp8', hold_microusd: 1200 } } });
    });
    await page.route('**/api/ai/rail/run', (r) => r.fulfill({ contentType: 'text/event-stream', body: sse({ proposals: [PROPOSALS[state.control]], charged_microusd: 900 }) }));
    const shot = (name) => page.screenshot({ path: testInfo.outputPath(`${name}-${width}${dark ? '-dark' : ''}.png`) });
    const paint = () => (dark ? page.evaluate(() => document.documentElement.classList.add('dark')) : null);

    await page.goto('/help');
    await paint();
    await expect(page.getByTestId('help-eadwyn').locator('button')).toHaveCount(0);
    await page.getByRole('combobox').first().fill(Q);
    const box = page.getByTestId('help-eadwyn');
    // Opened directly, with no company or project open: no context is claimed, and nothing can be priced.
    await expect(page.getByTestId('help-eadwyn-from')).toHaveText('The page you came from is not recorded.');
    await expect(page.getByTestId('button-help-draft')).toHaveAttribute('title', 'open a company or project first');

    // From a page whose address carries a query and a fragment: only the page's own name comes along.
    await page.evaluate((id) => localStorage.setItem('active_project', JSON.stringify({ id, name: 'Tidewell' })), m.oneClick.projectId);
    await page.setViewportSize({ width: 1440, height: 1000 }); // the way there is the desktop account menu
    await page.goto('/raise/capital-relationships?token=synthetic-secret#private');
    await page.locator('[data-app-main]').waitFor();
    await page.getByRole('button', { name: /^Account menu/ }).click();
    await page.locator('a[href="/help"]').first().click();
    await page.waitForURL('**/help');
    await page.setViewportSize({ width, height: 1000 });
    await paint();
    await page.getByRole('combobox').first().fill(Q);
    await expect(page.getByTestId('help-eadwyn-from')).toContainText('It is also told you came from Raise · Capital relationships.');
    await expect(box).toContainText('Your search reads like a question');
    await page.getByTestId('button-help-ask').click();
    await expect(page.getByTestId('eadwyn-run-confirm')).toContainText('Llama 3.1 8B');
    await box.scrollIntoViewIfNeeded(); await shot('price');
    await page.getByTestId('button-eadwyn-run').click();
    await expect(page.getByTestId('help-eadwyn-cite')).toHaveText('Capital (fundraise)');
    await expect(page.getByText('Nothing from Eadwyn on this page yet.')).toBeHidden();
    await shot('answer');
    const axe = await new AxeBuilder({ page }).include('[data-testid="help-eadwyn"]').analyze();
    expect(axe.violations.map((v) => `${v.id}: ${v.nodes[0].html.slice(0, 160)}`)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await page.getByTestId('button-eadwyn-discard').click();

    await page.getByTestId('button-help-eadwyn-from').click();
    await page.getByTestId('button-help-draft').click();
    await page.getByTestId('button-eadwyn-run').click();
    await expect(box).toContainText('Nothing is sent until you press Submit ticket there.');
    await page.getByTestId('button-eadwyn-keep').click();
    await expect(page.getByLabel('Title')).toHaveValue('I cannot open a round');
    await shot('ticket');
    expect(tickets).toEqual([]);
    await page.getByLabel('Title').fill('My own title');
    await page.getByRole('radio', { name: 'Bug' }).click();
    await page.getByTestId('help-sheet-submit').click();
    await expect(page.getByTestId('help-sheet-done')).toContainText('Ticket #12 filed.');
    expect(tickets.map((t) => t.title)).toEqual(['My own title']);
    await page.getByRole('button', { name: 'Close' }).last().click();

    state.refuse = { status: 403, json: { error: 'plan_locked', message: 'Your plan does not include this. Nothing ran.' } };
    await page.getByTestId('button-help-draft').click();
    await expect(page.getByTestId('help-eadwyn-said')).toContainText('Nothing ran');
    await page.getByRole('combobox').first().fill('zzqx qqzz');
    await expect(page.getByTestId('button-help-ask')).toHaveCount(0);
    await expect(page.getByTestId('button-help-draft')).toBeVisible();
    await expect(page.getByTestId('help-none-ticket')).toBeVisible();
    await box.scrollIntoViewIfNeeded(); await shot('none');
    // Left out once the member says so, and never an address.
    expect(asks.map((a) => a.came_from)).toEqual(['Founder · Raise · Capital relationships', undefined, undefined]);
    expect(JSON.stringify(asks)).not.toMatch(/token|synthetic-secret|private/);
    expect(asks[0].guides.length).toBeGreaterThan(0);
  });
}
