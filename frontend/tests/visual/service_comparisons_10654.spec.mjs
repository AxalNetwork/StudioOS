/**
 * D10654 part 3 (#10654): qualify a service before quoting it, at 1440 and 390, light and dark, by keyboard and with axe,
 * on the real Worker: save a comparison with inputs at fault, fix them, ask a colleague, who approves, read what the buyer
 * would see, record the pilot and read it in Delivery. Failed reads and saves are answered here. Every name is made up.
 *
 *   npm run build   (repo root)
 *   cd frontend && npx --no-install playwright test -c tests/visual/playwright.config.mjs service_comparisons_10654.spec.mjs
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';

const DAY = '2026-09-02', COST_MARK = 'Sample private cost note';
const usd = (cents, over = {}) => ({ cents, currency: cents === null ? null : 'USD', source: 'Sample interview', date: DAY, ...over });
const hrs = (hours) => ({ hours, source: 'Sample interview', date: DAY });
const scope = (over = {}) => ({ baseline_hours: hrs(10), setup_hours: hrs(24), external_cash_now: usd(15000), external_cash_assisted: usd(0), one_time_cash: usd(120000),
  retained: [{ step: 'Read the draft', who: 'Reviewer', ...hrs(2) }, { step: 'Sign off', who: 'Approver', ...hrs(1) }], ...over });
const costs = (c) => ({ delivery: usd(c, { source: COST_MARK }), acquisition_losses: usd(6000), infrastructure: usd(2500), support: usd(4000), follow_up: usd(3500) });
const body = (service_name, over = {}, c = 22000, cases = 12) => ({ request_id: crypto.randomUUID(), service_name, buyer_name: 'Sample Buyer', currency: 'USD', costs: { full: costs(c), narrow: null },
  inputs: { case_count: { cases, window: '12 months', source: 'Sample interview', date: DAY }, hourly_value: usd(9000), full: scope(over), narrow: null, second_purchase: { criterion: 'At least 4 h released per case across 10 cases.', hours_per_case: 4, cases: 10 } } });
const API = '/api/partner/service-comparisons';

test.setTimeout(90_000);

for (const width of [1440, 390]) for (const theme of ['light', 'dark']) {
  test(`qualify a service at ${width}px in ${theme}`, async ({ browser, request }) => {
    const phone = width === 390;
    const { seller, approver, client } = (await (await request.get('/__visual/manifest')).json()).serviceComparisons.find((x) => x.width === width && x.theme === theme);
    const as = (who, data) => ({ data, headers: { Authorization: `Bearer ${who.token}` } });
    const open = async (who) => {
      const context = await browser.newContext({ viewport: { width, height: 900 }, baseURL: test.info().project.use.baseURL, serviceWorkers: 'block', reducedMotion: 'reduce', locale: 'en-US', timezoneId: 'UTC' });
      await context.addInitScript(({ token, user, version }) => {
        localStorage.setItem('token', token); localStorage.setItem('user', JSON.stringify(user));
        localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version, decided: true, updatedAt: '2026-10-20T00:00:00Z', categories: { essential: true } }));
      }, { ...who, version: CONSENT_VERSION });
      await context.route((url) => url.hostname !== '127.0.0.1', (r) => r.abort('blockedbyclient'));
      if (theme === 'dark') await context.route('**/api/settings/appearance', (r) => (r.request().method() === 'GET' ? r.fulfill({ json: { theme: 'dark' } }) : r.continue()));
      return { context, page: await context.newPage() };
    };
    const { context, page } = await open(seller);
    const good = async (name, scopeId, on = page) => {
      const s = `[data-testid="${scopeId}"]`;
      await expect(on.locator(s).first()).toBeVisible();
      const found = await new AxeBuilder({ page: on }).include(s).analyze();
      expect.soft(found.violations.map((v) => `${v.id}: ${v.nodes.map((x) => `${x.target} ${x.failureSummary}`).join(' | ')}`), name).toEqual([]);
      if (phone) for (const el of await on.locator(`${s} button:visible, ${s} a:visible, ${s} select:visible, ${s} input:not([type=radio]):not([type=checkbox]):visible`).all()) expect.soft((await el.boundingBox()).height, `${name}: ${await el.innerText()}`).toBeGreaterThanOrEqual(44);
      expect.soft(await on.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name} is wider than the screen`).toBe(true);
      await on.locator(s).first().screenshot({ path: test.info().outputPath(`${name}-${width}-${theme}.png`) });
    };

    // QV-20: a failed read is not an empty list, and an empty list is not a failed read.
    await context.route(`**${API}`, (r) => r.fulfill({ status: 500, json: { error: 'internal' } }), { times: 1 });
    await page.goto('/offers/testing');
    const section = page.getByTestId('qualify-section');
    await expect(section).toContainText('not the same as having none');
    if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/);
    await section.getByRole('button', { name: 'Retry' }).click();
    await expect(section).toContainText('No comparisons yet');
    await good('empty', 'qualify-section');

    // Three more comparisons, one per verdict, and the first through the form.
    for (const b of [body('Sample data-room preparation', {}, 60000), body('Sample rehearsal day', { external_cash_now: usd(28000, { currency: 'EUR' }), one_time_cash: usd(null) }, 22000, 0)]) expect((await request.post(API, as(seller, b))).status()).toBe(201);
    const narrow = body('Sample update drafting', { baseline_hours: hrs(6) });
    narrow.inputs.narrow = { label: 'Numbers only', ...scope({ setup_hours: hrs(0), one_time_cash: usd(0) }) };
    narrow.costs.narrow = costs(1000);
    const small = await (await request.post(API, as(seller, narrow))).json();
    await page.getByRole('button', { name: '+ New comparison' }).focus();
    await page.keyboard.press('Enter');
    const form = page.getByTestId('qualify-form');
    await form.getByRole('button', { name: 'Save and compare' }).click();
    await expect(form.getByRole('alert')).toContainText('2 fields need another look');
    await form.getByLabel('Service', { exact: true }).fill('Sample pack review');
    await form.getByLabel('Buyer', { exact: true }).fill('Sample Buyer');
    await good('form', 'qualify-form');
    await context.route(`**${API}`, (r) => r.fulfill({ status: 503, json: { error: 'internal' } }), { times: 1 });
    await form.getByRole('button', { name: 'Save and compare' }).click();
    await expect(page.getByTestId('qualify-not-saved')).toContainText('Everything you typed is still here');
    await form.getByRole('button', { name: 'Retry save' }).click();

    // QV-06: nothing filled in, so nothing is worked out.
    await expect(page.getByTestId('qualify-blocked')).toContainText('No price recommendation');
    const uid = new URL(page.url()).searchParams.get('comparison');
    await expect(page.getByTestId('qualify-ceiling')).toHaveCount(0);
    await good('blocked', 'qualify-comparison');

    // The inputs arrive as v2 while v1 is on screen: a save from v1 is refused, then v2 is read.
    const { service_name, buyer_name, ...v2 } = body('x');
    expect((await request.post(`${API}/${uid}/versions`, as(seller, { ...v2, expected_version: 1 }))).status()).toBe(201);
    await page.getByRole('button', { name: 'Edit', exact: true }).click();
    await page.getByRole('textbox', { name: /What would justify/ }).fill('Typed on the old version');
    await page.getByRole('button', { name: 'Save as v2' }).click();
    await expect(page.getByTestId('qualify-not-saved')).toContainText('Not saved');
    await expect(page.getByRole('textbox', { name: /What would justify/ })).toHaveValue('Typed on the old version');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('qualify-form')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Edit', exact: true })).toBeFocused();
    await page.reload();

    // QV-02: the comparison, and the stepper by keyboard.
    await expect(page.getByTestId('qualify-ceiling')).toContainText('$500 per case');
    await expect(page.getByTestId('qualify-verdict-card')).toContainText('$380–$500');
    const n = page.getByLabel('Cases (N)');
    await n.focus();
    await page.keyboard.press('ArrowUp');
    await expect(page.getByTestId('qualify-cases').getByRole('status')).toContainText('At 13 cases: buyer ceiling $');
    await n.fill('4');
    await expect(page.getByTestId('qualify-cases').getByRole('status')).toContainText('buyer ceiling −$60');
    const [name, box] = [await page.getByTestId('qualify-cases').getByText('Cases (N)', { exact: true }).boundingBox(), await n.boundingBox()];
    expect(name.y + name.height, 'the label is covered by its input').toBeLessThanOrEqual(box.y + 1);
    await good('comparison', 'qualify-comparison');

    // QV-03: a retained hour changes in the dialog, as v3.
    await page.getByRole('button', { name: 'Change the retained review' }).click();
    await page.getByTestId('qualify-step').first().getByLabel('Hours per case').fill('1');
    await good('retained', 'qualify-form');
    await page.getByRole('button', { name: 'Save as v3' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Saved as v3' })).toBeVisible();
    await expect(page.getByTestId('qualify-ceiling')).toContainText('$590 per case');

    // QV-05: ask a colleague. Outside the room is refused before it is sent.
    await page.getByRole('button', { name: 'Decide on this version' }).click();
    await expect(page.getByRole('heading', { name: 'Decision on v3' })).toBeFocused();
    await page.getByLabel(/Proposed price per case/).fill('600');
    await page.getByRole('button', { name: 'Request approval' }).click();
    await expect(page.getByTestId('qualify-decision')).toContainText('Choose a price inside the room, $380–$590');
    await page.getByLabel(/Proposed price per case/).fill('480');
    await page.getByLabel('Approver').selectOption({ label: 'Sample Approver' });
    await good('decide', 'qualify-comparison');
    await page.getByRole('button', { name: 'Request approval' }).click();
    await expect(page.getByTestId('qualify-decision')).toContainText('v3 is locked while it waits');
    await expect(page.getByRole('heading', { name: 'Decision on v3' })).toBeFocused();
    await expect(page.getByRole('button', { name: 'Withdraw request' })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Approve/ })).toHaveCount(0);
    await good('waiting', 'qualify-comparison');

    // The colleague answers from their own list.
    const other = await open(approver);
    await other.page.goto('/offers/testing');
    await other.page.getByRole('link', { name: /Answer request: Sample pack review/ }).click();
    await good('answer', 'qualify-comparison', other.page);
    await other.page.getByRole('button', { name: 'Approve $480' }).click();
    await expect(other.page.getByTestId('qualify-decision')).toContainText('Approved at $480');
    await other.context.close();

    // The seller still sees the request: withdrawing it now is refused, and the current record is one press away.
    await page.getByRole('button', { name: 'Withdraw request' }).click();
    await expect(page.getByTestId('qualify-not-saved')).toContainText('Not saved');
    await page.getByRole('button', { name: 'Load the current version' }).click();
    await expect(page.getByTestId('qualify-decision')).toContainText('Approved at $480');

    // QV-04: the buyer preview has no cost, margin, verdict or ceiling, on the page or on the wire.
    const read = page.waitForResponse((r) => r.url().includes('/preview'));
    await page.getByRole('button', { name: 'Buyer preview' }).click();
    const wire = await (await read).text();
    const preview = page.getByTestId('qualify-preview');
    await expect(preview).toContainText('$480 per case');
    for (const secret of [COST_MARK, '$380', '$590', 'Overlap']) await expect(preview).not.toContainText(secret);
    for (const secret of [COST_MARK, '38000', '59000', 'verdict', 'overlap', 'cost_cents']) expect(wire).not.toContain(secret);
    await good('preview', 'qualify-comparison');
    await page.getByRole('button', { name: 'Back to comparison' }).click();
    await expect(page.getByRole('heading', { name: 'Sample pack review for Sample Buyer', level: 2 })).toBeFocused();

    // QV-07: the signed pilot, then Delivery, where nothing else is claimed.
    await page.getByRole('button', { name: 'Decide', exact: true }).click();
    await page.getByRole('button', { name: 'Record the signed pilot' }).click();
    await page.getByLabel('Engagement').selectOption({ label: client });
    await page.getByRole('dialog').getByRole('button', { name: 'Record signed pilot' }).click();
    await page.getByRole('link', { name: 'See the pilot in Delivery' }).click();
    await expect(page.getByTestId('commercial-signed')).toContainText('$5,400');
    await expect(page.getByTestId('commercial-signed')).toContainText('Approved: 12 cases × $480 = $5,760. The signed amount is different.');
    for (const id of ['commercial-delivered', 'commercial-cash', 'commercial-repeat']) await expect(page.getByTestId(id)).toContainText('Not recorded');
    await page.getByRole('button', { name: 'Record cases delivered' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('Cases delivered').fill('8'); await dialog.getByLabel('Cases measured').fill('8'); await dialog.getByLabel(/Hours released per case/).fill('4.6');
    await dialog.getByLabel('Date').fill('2026-09-04'); await dialog.getByLabel('Source').fill('Sample time log');
    await dialog.getByRole('button', { name: 'Save record' }).click();
    await expect(page.getByTestId('commercial-delivered')).toContainText('8 of 12 cases');
    await expect(page.getByTestId('commercial-criterion')).toContainText('2 cases to go');
    await expect(page.getByTestId('commercial-section')).toContainText('A pilot is not recurring revenue');
    await good('commercial', 'commercial-section');

    // QV-01 and QV-10: the list with each verdict, and the smaller scope opened.
    await page.goto('/offers/testing');
    for (const words of ['Overlap', 'Narrow scope', 'No viable overlap', 'No recommendation']) await expect(section.getByText(words).first()).toBeVisible();
    await good('list', 'qualify-section');
    await page.goto(`/offers/testing?comparison=${small.uid}`);
    await expect(page.getByTestId('qualify-verdict-card')).toContainText('Narrow scope · Numbers only');
    await good('narrow', 'qualify-comparison');

    // QV-30: a blocked choice takes the focus, reads its reason and is not chosen.
    await page.goto('/offers/testing');
    await page.getByRole('link', { name: /Open: Sample data-room preparation/ }).click();
    await page.getByRole('button', { name: 'Decide on this version' }).click();
    const blocked = page.getByRole('radio', { name: /Seek approval/ });
    await page.getByRole('radio', { name: /Decline/ }).focus();
    await page.keyboard.press('ArrowUp');
    await expect(blocked).toBeFocused();
    await expect(blocked).toHaveAccessibleDescription(/no price that suits both sides/);
    await expect(blocked).not.toBeChecked();
    await expect(page.getByRole('radio', { name: /Decline/ })).toBeChecked();
    await context.close();
  });
}
