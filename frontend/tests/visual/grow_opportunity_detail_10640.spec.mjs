/** D10640 part 8 (#10640): one opportunity's detail in the built SPA over the real Worker, at 1440 and 390, light and dark: a proposal sent and signed, a deliverable sent, disputed, planned, sent again and accepted, a save that lost a race, and a failed read. Synthetic customers. */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';
test.setTimeout(90_000);
test.use({ actionTimeout: 10_000 });
test.afterEach(async ({ page }) => { if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' }); });

for (const width of [1440, 390]) for (const theme of ['light', 'dark']) {
  const tag = `${width}-${theme}`;
  test(`one opportunity at ${tag}`, async ({ page, request }, info) => {
    const m = await prepare(page, request), project = m.oneClick.projectId, headers = { Authorization: `Bearer ${m.token}` };
    expect((await request.put('/api/settings/appearance', { headers, data: { theme } })).ok()).toBe(true);
    await page.setViewportSize({ width, height: 1000 });
    const name = `Orrin Cold Chain ${tag}`;
    const made = await request.post('/api/grow/opportunities', { headers, data: { project, name, next_action: 'Book the call', next_action_on: '2026-12-22' } });
    expect(made.ok(), await made.text()).toBe(true);
    const { uid } = await made.json();
    const sheet = page.getByTestId('opportunity-detail'), form = page.getByTestId('opportunity-form'), said = page.getByTestId('opportunity-said');
    const check = async (label) => {
      const { violations } = await new AxeBuilder({ page }).include('[data-testid="opportunity-detail"]').analyze();
      expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`), label).toEqual([]);
      expect(await page.getByTestId('opportunity-detail-body').evaluate((n) => n.scrollWidth <= n.clientWidth), `${label}: no sideways scroll`).toBe(true);
      if (width === 390) expect(await sheet.locator('button:visible, input:visible, select:visible').evaluateAll((all) => all.filter((n) => n.getBoundingClientRect().height < 43.5).map((n) => n.textContent)), `${label}: 44px targets`).toEqual([]);
      await page.screenshot({ path: info.outputPath(`${label}-${tag}.png`) });
    };
    const state = (key) => page.getByTestId(`opportunity-state-${key}`);
    /** Opens one form by its button, fills it, saves it, and waits for what it did. */
    const record = async (button, fields, submit, done) => {
      await sheet.getByRole('button', { name: button }).click();
      for (const [label, value] of Object.entries(fields)) { if (typeof value === 'string') await form.getByLabel(label, { exact: true }).fill(value); else await form.getByRole('combobox', { name: label, exact: true }).selectOption(value); }
      await form.getByRole('button', { name: submit }).click();
      await expect(form).toHaveCount(0); await expect(said).toHaveText(done); await expect(said).toBeFocused();
    };

    const one = (url) => url.pathname === `/api/grow/opportunities/${uid}`;
    await page.route(one, (r) => r.fulfill({ status: 503, json: { detail: 'x' } }));
    await page.goto(`/grow/customers?project_id=${project}`);
    const opener = page.getByTestId(`opportunity-open-${uid}`);
    await opener.click({ timeout: 30_000 });
    await expect(sheet.getByRole('button', { name: 'Retry' })).toBeVisible(); await expect(sheet).not.toContainText('No proposal');
    await check('unavailable');
    await page.unroute(one); await sheet.getByRole('button', { name: 'Retry' }).click();
    await expect(state('scope')).toContainText('No proposal'); await expect(sheet).toContainText('None is signed yet');

    // Someone else saves first: nothing is lost, and the same words go through against the current record.
    await page.getByTestId('opportunity-change').click();
    await form.getByLabel('Next action', { exact: true }).fill('Agree the depot list');
    expect((await request.patch(`/api/grow/opportunities/${uid}`, { headers, data: { project, revision: 1, buyer_criterion: 'Cut dispatch planning time by 20%' } })).ok()).toBe(true);
    await form.getByRole('button', { name: 'Save changes' }).click();
    await expect(form.getByRole('alert')).toContainText('Someone changed this opportunity');
    await check('conflict');
    await form.getByRole('button', { name: 'Show the current record' }).click();
    await expect(sheet).toContainText('Cut dispatch planning time by 20%');
    await form.getByRole('button', { name: 'Save changes' }).click();
    await expect(said).toHaveText('Changes saved.'); await expect(state('next')).toContainText('Agree the depot list');

    await record('Record a proposal', { 'What it covers': 'Three deliverables and an onsite workshop', Price: '18,000', 'Date you sent it': '2026-10-01' }, 'Record proposal', 'Proposal recorded as sent.');
    await record('Record a new version', { 'What it covers': 'Onsite workshop removed', Price: '15,000', 'Date you sent it': '2026-10-02' }, 'Record proposal', 'Proposal recorded as sent.');
    await expect(sheet).toContainText('−$3,000 from version 1');
    await record('Record as signed', { 'Date signed': '2026-10-03' }, 'Record signature', 'Version 2 recorded as signed.');
    await expect(state('scope')).toContainText('Signed v2'); await expect(state('collection')).toContainText('Not invoiced');

    await record('Add a deliverable', { Deliverable: 'Planner pilot setup', 'Who delivers it': { index: 1 }, Due: '2026-10-05' }, 'Add deliverable', 'Deliverable added.');
    await record('Record as sent: Planner pilot setup', { 'Date sent': '2026-10-05' }, 'Record as sent', 'Sent recorded.');
    await sheet.getByRole('button', { name: 'Buyer disputed' }).click();
    await form.getByLabel('Date disputed').fill('2026-10-06'); await form.getByRole('button', { name: 'Record dispute' }).click();
    await expect(form.getByLabel('What the buyer disputes')).toBeFocused();
    await form.getByLabel('What the buyer disputes').fill('Two of our five depots are missing'); await form.getByRole('button', { name: 'Record dispute' }).click();
    await expect(state('deliverables')).toContainText('1 disputed');
    await expect(sheet.getByRole('button', { name: /sent again|accepted/ })).toHaveCount(0);
    await record('Plan recovery', { 'What you will do': 'Add the two missing depots', 'Send again by': '2026-12-30', 'Support problem’s reason': 'Setup missed part of the scope' }, 'Save recovery plan', 'Recovery plan recorded.');
    await expect(state('deliverables')).toContainText('1 disputed');
    await sheet.locator('summary').click(); await check('disputed');
    await record('Record as sent again', { 'Date sent': '2026-10-08' }, 'Record as sent', 'Sent recorded.');
    await record('Buyer accepted', { 'Date accepted': '2026-10-09' }, 'Record acceptance', 'Acceptance recorded.');
    await expect(state('deliverables')).toContainText('1 of 1 accepted'); await expect(sheet.getByRole('button', { name: 'Planner pilot setup' })).toHaveCount(0);
    await sheet.getByTestId('opportunity-detail-body').evaluate((n) => { n.scrollTop = 0; }); await check('detail');

    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0); await expect(opener).toBeFocused();
    await expect(page.locator(`[data-testid="opportunity-${uid}"]`)).toContainText('Signed v2');
  });
}
