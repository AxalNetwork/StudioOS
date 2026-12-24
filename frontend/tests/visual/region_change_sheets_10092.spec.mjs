/** D10092 part 2: editing and retiring a named region on the built SPA (boards RGE01 to RGE08). Synthetic Worker answers, no external calls. */
import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';

const uid = 'lic-10092-terr';
const path = `/admin/licences?licence=${uid}&tab=territory`;
const admin = { id: 100920, role: 'admin', is_super_admin: 1, is_superadmin: true, name: 'Synthetic HQ', email: 'hq@example.invalid', kyc_status: 'approved', is_active: true };
const ledger = { uid, id: 987, licence_ref: 'HQ-TEST-92', kind: 'subsidiary', legal_entity_name: 'Fern Studio', brand_name: 'Fern Studio', name: 'Fern Studio', status: 'active', currency: 'CAD', country_code: 'CA', territory: ['CA'], countries: ['CA'], created_at: '2026-01-01', annual_fee_cents: 2400000, seats: [], administrators: [], admins: [] };
const reg = (id, name, over = {}) => ({ id, name, kind: 'subnational', countries: ['CA'], parent_region_id: null, created_at: '2026-10-21 09:00:00', created_by_name: 'Sample Admin', retired_at: null, fingerprint: `${id}-1`, ...over });

async function install(page, { theme = 'light', reads = [] } = {}) {
  const state = { sent: [], write: null, reads, regions: [reg('SAMPLE-NORTH', 'Sample North'), reg('SAMPLE-METRO', 'Sample Metro', { kind: 'metro', parent_region_id: 'SAMPLE-NORTH', created_by_name: null }), reg('SAMPLE-OLD', 'Sample Old', { retired_at: '2026-12-02' }), reg('SAMPLE-GONE', 'Sample Gone', { retired_at: '2026-12-02' })] };
  await page.addInitScript(({ operator, consentVersion, color }) => {
    localStorage.setItem('token', 'synthetic-region-sheets');
    localStorage.setItem('user', JSON.stringify(operator));
    localStorage.setItem('viewMode', 'admin');
    localStorage.setItem('hqView', '1');
    localStorage.setItem('axal_appearance_v1', JSON.stringify({ theme: color }));
    localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version: consentVersion, decided: true, updatedAt: '2026-12-01T00:00:00Z', categories: { essential: true } }));
  }, { operator: admin, consentVersion: CONSENT_VERSION, color: theme });
  await page.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort('blockedbyclient'));
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const at = new URL(request.url()).pathname;
    const json = (data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
    if (at === '/api/auth/me' || at === '/api/me') return json(admin);
    if (at === '/api/settings/appearance') return json({ theme });
    if (at === '/api/onboarding/progress') return json({ completed_at: '2026-12-01T00:00:00Z' });
    if (at === '/api/admin/licences') return json({ items: [ledger], total: 1, next_cursor: null, limit: 50 });
    if (at === '/api/admin/licences/summary') return json({ coverage: [], renewals: { items: [], total: 0, complete: true }, counts: { total: 1, by_status: { active: 1 }, by_kind: { subsidiary: 1 } } });
    if (at === '/api/admin/licences/territories') return json({ items: [] });
    if (at === `/api/admin/licences/${uid}`) return json(ledger);
    if (at === `/api/admin/licences/${uid}/terms`) return json({ licence_uid: uid, terms: null, sections: {}, revision: 0 });
    if (at === `/api/admin/licences/${uid}/fee-invoices`) return json({ invoices: [], annual_fee_cents: 2400000, currency: 'CAD', starts_on: null });
    if (at === `/api/admin/licences/${uid}/pricing`) return json({
      licence_uid: uid,
      terms: { currency: ledger.currency, annual_fee_cents: ledger.annual_fee_cents, revenue_share_bps: 450, minimum_guarantee_cents: null, terms_revision: 0, schedule_revision: 0 },
      territory: ['CA'], basis: { basis: 'primary_country', primary_country: 'CA', weights: { CA: 10000 }, policy_revision: 0, implied: true, policy: null },
      model: null, model_reason: 'No pricing model is active, so no recommendation can be made.',
      countries: [{ country_code: 'CA', recorded: false, reason: 'Country inputs are not recorded.' }],
      recommendation: null, recommendation_reason: 'No recommendation has been made for this licence yet.',
      latest_decision: null, drift: [], next_review_on: null, review_due: false, reviews: [], agreement: { state: 'none', contract: null },
    });
    if (at === `/api/admin/licences/${uid}/exclusivity`) return json({
      licence_uid: uid, operating: { territory: ['CA'], currency: 'CAD', annual_fee_cents: 2400000, revenue_share_bps: 450, minimum_guarantee_cents: null },
      exclusivity: { uid: 'terms-synthetic', revision: 3, state: 'in_force', scope_type: 'regional_exclusive', territory: { countries: ['CA'], regions: ['SAMPLE-NORTH', 'SAMPLE-OLD'] }, targets: [], child_licence_uids: [], contractual: false },
      reviews: [], observations: [], children: [], history: [], regions: state.regions, progress: [], next_review_on: '2027-06-30',
    });
    if (at === '/api/admin/territory-regions') { const failed = state.reads.shift(); return failed ? json({ error: 'x', message: 'Read failed.' }, failed) : json({ regions: state.regions }); }
    const one = /^\/api\/admin\/territory-regions\/([A-Z-]+)(\/retire)?$/.exec(at);
    if (one) {
      const body = request.postDataJSON();
      state.sent.push({ id: one[1], retire: Boolean(one[2]), body });
      const answer = state.write?.(body);
      if (answer) return json(...answer);
      const i = state.regions.findIndex((r) => r.id === one[1]);
      const { reason: _r, expected_fingerprint: _f, ...fields } = body;
      state.regions[i] = { ...state.regions[i], ...fields, fingerprint: `${state.regions[i].fingerprint}x`, ...(one[2] ? { retired_at: '2026-12-22T10:00:00Z' } : {}) };
      return json({ region: state.regions[i] });
    }
    return json({});
  });
  return state;
}
async function openPicker(page) {
  await page.goto(path);
  const panel = page.getByTestId('licence-exclusivity');
  await panel.getByRole('button', { name: 'Change exclusivity' }).click();
  await panel.getByRole('button', { name: 'Choose regions…' }).click();
  return page.getByTestId('territory-region-picker');
}
const axe = async (page, testId) => {
  const { violations } = await new AxeBuilder({ page }).include(`[data-testid="${testId}"]`).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`)).toEqual([]);
};
const editor = (page) => page.getByTestId('region-edit-sheet');

for (const theme of ['light', 'dark']) {
  test(`edit, conflict, reapply and retire at 1440 ${theme}`, async ({ page }, info) => {
    const shot = (name) => page.screenshot({ path: info.outputPath(`${name}-${theme}.png`) });
    const state = await install(page, { theme });
    const picker = await openPicker(page);
    await expect(picker).toHaveAttribute('data-width', '960');
    await expect(picker.getByTestId('region-row-SAMPLE-NORTH')).toContainText('Sample Admin21 Oct 2026');
    await expect(picker.getByTestId('region-row-SAMPLE-METRO')).toContainText('○ Not recorded');
    await expect(picker.getByTestId('region-row-SAMPLE-OLD')).toContainText('⊘ Retired 2 Dec 2026');
    await expect(picker.getByTestId('region-row-SAMPLE-OLD').getByRole('button')).toHaveCount(0);
    await expect(picker.getByTestId('region-row-SAMPLE-GONE')).toHaveCount(0);
    await axe(page, 'territory-region-picker');
    await shot('picker');

    // Escape goes back to the row's Edit.
    const edit = picker.getByRole('button', { name: 'Edit… SAMPLE-NORTH Sample North' });
    await edit.click();
    await expect(editor(page).getByText('Edit SAMPLE-NORTH Sample North')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(edit).toBeFocused();

    await edit.click();
    await editor(page).getByLabel('Name (required)').fill('Sample North East');
    await editor(page).getByRole('button', { name: 'Save changes' }).click();
    await expect(editor(page)).toContainText('Give a reason. It is recorded in the audit log.');
    await expect(editor(page).getByRole('textbox', { name: /Reason/ })).toBeFocused();
    expect(state.sent).toHaveLength(0);
    await editor(page).getByRole('textbox', { name: /Reason/ }).fill('Match the proposal');
    await expect(editor(page).getByTestId('region-sends')).toHaveText('Sends only the name, with the version you read.');
    await axe(page, 'region-edit-sheet');
    await shot('edit');

    // Someone else changed the kind meanwhile: nothing saved, and Reapply waits to be pressed.
    state.write = () => { state.write = null; state.regions[0] = { ...state.regions[0], kind: 'metro', fingerprint: 'newer' }; return [{ error: 'region_stale', message: 'This region changed since you opened it, so nothing was saved.', region: state.regions[0] }, 409]; };
    await editor(page).getByRole('button', { name: 'Save changes' }).click();
    await expect(editor(page).getByTestId('region-conflict')).toBeFocused();
    await expect(editor(page).getByTestId('region-conflict')).toContainText('Nothing was saved.');
    await expect(editor(page).getByTestId('region-conflict-kind')).toContainText('Metro▲ Changed');
    await expect(editor(page).getByTestId('region-conflict-name')).toContainText('Sample North East');
    await expect(editor(page)).toContainText('Match the proposal');
    expect(state.sent).toHaveLength(1);
    await axe(page, 'region-edit-sheet');
    await shot('conflict');
    await editor(page).getByRole('button', { name: 'Reapply my change' }).click();
    await expect(picker.getByTestId('territory-region-result')).toContainText('SAMPLE-NORTH Sample North East is saved. Read back from the named regions at');
    await expect(page.getByTestId('territory-region-live')).toContainText('Sample North East is saved');
    await expect(picker.getByRole('button', { name: 'Edit… SAMPLE-NORTH Sample North East' })).toBeFocused();
    await expect(picker.getByTestId('region-row-SAMPLE-NORTH')).toContainText('Metro');
    expect(state.sent.map((s) => s.body)).toEqual([
      { name: 'Sample North East', reason: 'Match the proposal', expected_fingerprint: 'SAMPLE-NORTH-1' },
      { name: 'Sample North East', reason: 'Match the proposal', expected_fingerprint: 'newer' },
    ]);

    // Picked here, then retired: it cannot stay chosen.
    await picker.getByRole('checkbox', { name: 'Choose SAMPLE-METRO Sample Metro' }).check();
    await picker.getByRole('button', { name: 'Retire… SAMPLE-METRO Sample Metro' }).click();
    const retire = page.getByRole('alertdialog', { name: 'Retire SAMPLE-METRO Sample Metro?' });
    await expect(retire).toContainText('What retiring does');
    await retire.getByRole('textbox', { name: /Reason/ }).fill('No longer offered');
    await axe(page, 'region-retire-sheet');
    await shot('retire');
    await retire.getByRole('button', { name: 'Retire region' }).click();
    await expect(picker.getByTestId('territory-region-result')).toContainText('SAMPLE-METRO Sample Metro is retired.');
    await expect(picker.getByTestId('region-row-SAMPLE-METRO')).toHaveCount(0);
    await expect(picker.getByRole('button', { name: 'Use 2 regions' })).toBeVisible();
    expect(state.sent[2]).toEqual({ id: 'SAMPLE-METRO', retire: true, body: { reason: 'No longer offered', expected_fingerprint: 'SAMPLE-METRO-1' } });
  });

  test(`a phone reads who recorded each region and changes nothing at 390 ${theme}`, async ({ page }, info) => {
    await install(page, { theme });
    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto(path);
    const card = page.getByTestId('exclusivity-chosen-regions');
    await expect(card).toContainText('Recorded by Sample Admin · 21 Oct 2026');
    await expect(card).toContainText('⊘ Retired 2 Dec 2026');
    await expect(page.getByTestId('licence-exclusivity')).toContainText('Exclusivity reviews and regions are changed on a wider screen.');
    await expect(page.getByTestId('licence-exclusivity').getByRole('button')).toHaveCount(0);
    await axe(page, 'exclusivity-chosen-regions');
    await card.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(`phone-${theme}.png`) });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}

test('an unknown result blocks a second save until the region is read again; a refusal keeps the entries', async ({ page }) => {
  const state = await install(page);
  const picker = await openPicker(page);
  await picker.getByRole('button', { name: 'Edit… SAMPLE-NORTH Sample North' }).click();
  await editor(page).getByLabel('Name (required)').fill('Sample N');
  await editor(page).getByRole('textbox', { name: /Reason/ }).fill('Shorter name');
  state.write = () => [{ error: 'x', message: 'Down.' }, 503];
  await editor(page).getByRole('button', { name: 'Save changes' }).click();
  const problem = editor(page).getByTestId('region-problem');
  await expect(problem).toContainText('The result is unavailable. Read the region again before trying again.');
  await expect(problem).not.toContainText('Nothing was saved');
  await expect(editor(page).getByRole('button', { name: 'Save changes' })).toBeDisabled();
  await problem.getByRole('button', { name: 'Read the region again' }).click();
  await expect(problem).toContainText('The region is as you opened it. Nothing was saved. Your entries are kept.');
  state.write = () => [{ error: 'step_up', message: 'Only a Super Admin can do this.' }, 403];
  await editor(page).getByRole('button', { name: 'Save changes' }).click();
  await expect(problem).toContainText('Only a Super Admin can do this. Nothing was saved. Your entries are kept.');
  await expect(editor(page).getByLabel('Name (required)')).toHaveValue('Sample N');
  state.write = () => [{ error: 'region_stale', message: 'Changed.', region: { ...state.regions[0], retired_at: '2026-12-22' } }, 409];
  await editor(page).getByRole('button', { name: 'Save changes' }).click();
  await expect(editor(page).getByTestId('region-conflict')).toContainText('This region is now retired, so it cannot be changed.');
  await expect(editor(page).getByRole('button', { name: 'Reapply my change' })).toHaveCount(0);
  await editor(page).getByRole('button', { name: 'Discard my change' }).click();
  await expect(picker.getByTestId('region-row-SAMPLE-NORTH')).toContainText('⊘ Retired 22 Dec 2026');
});

test('a failed read is not an empty list, and Try again reads once more', async ({ page }) => {
  await install(page, { reads: [500] });
  const picker = await openPicker(page);
  await expect(picker).toContainText('This is not an empty list.');
  await expect(picker.getByRole('button', { name: 'Add region…' })).toHaveCount(0);
  const again = picker.getByRole('button', { name: /Try again|Retry/ });
  await expect(again).toBeFocused();
  await again.click();
  await expect(picker.getByTestId('region-row-SAMPLE-NORTH')).toBeVisible();
  await picker.getByRole('searchbox').fill('nothing here');
  await picker.getByRole('button', { name: 'Clear search' }).click();
  await expect(picker.getByTestId('region-row-SAMPLE-NORTH')).toBeVisible();
});

// D10092 part 3: four faults found in review.
test('after an edit is closed, searching keeps the focus in the search box', async ({ page }) => {
  await install(page);
  const picker = await openPicker(page);
  await picker.getByRole('button', { name: 'Edit… SAMPLE-NORTH Sample North' }).click();
  await page.keyboard.press('Escape');
  const box = picker.getByRole('searchbox');
  await box.click();
  await page.keyboard.type('Metro');
  await expect(picker.getByTestId('region-row-SAMPLE-NORTH')).toHaveCount(0);
  for (let i = 0; i < 5; i += 1) await page.keyboard.press('Backspace');
  await expect(picker.getByTestId('region-row-SAMPLE-NORTH')).toBeVisible();
  await expect(box).toBeFocused();
  await expect(box).toHaveValue('');
});

test('a region chosen but not on the recorded exclusivity leaves the choice when it is retired, even if the picker is cancelled', async ({ page }) => {
  await install(page);
  const picker = await openPicker(page);
  await picker.getByRole('checkbox', { name: 'Choose SAMPLE-METRO Sample Metro' }).check();
  await picker.getByRole('button', { name: 'Use 3 regions' }).click();
  await expect(page.getByRole('button', { name: 'Remove region SAMPLE-METRO' })).toBeVisible();
  await page.getByRole('button', { name: 'Choose regions…' }).click();
  for (const [id, name] of [['SAMPLE-METRO', 'Sample Metro'], ['SAMPLE-NORTH', 'Sample North']]) {
    await picker.getByRole('button', { name: `Retire… ${id} ${name}` }).click();
    const retire = page.getByRole('alertdialog');
    await retire.getByRole('textbox', { name: /Reason/ }).fill('No longer offered');
    await retire.getByRole('button', { name: 'Retire region' }).click();
    await expect(picker.getByTestId('territory-region-result')).toContainText(`${id} ${name} is retired.`);
  }
  await expect(picker.getByTestId('region-row-SAMPLE-METRO')).toHaveCount(0);
  // The recorded exclusivity names this one, so it stays chosen.
  await expect(picker.getByTestId('region-row-SAMPLE-NORTH').getByRole('checkbox')).toBeChecked();
  await picker.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('button', { name: 'Remove region SAMPLE-METRO' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Remove region SAMPLE-NORTH' })).toBeVisible();
});

test('closing on an unknown result reads again and says which it was; the doubt stays while the read fails', async ({ page }) => {
  const state = await install(page);
  const picker = await openPicker(page);
  const leave = async (write, reads = []) => {
    await picker.getByRole('button', { name: /^Edit… SAMPLE-NORTH/ }).click();
    await editor(page).getByLabel('Name (required)').fill('Renamed');
    await editor(page).getByRole('textbox', { name: /Reason/ }).fill('Match the proposal');
    state.write = () => { write(); return [{ error: 'x', message: 'Down.' }, 503]; };
    await editor(page).getByRole('button', { name: 'Save changes' }).click();
    await expect(editor(page).getByTestId('region-problem')).toContainText('Result unknown');
    state.reads.push(...reads);
    await editor(page).getByRole('button', { name: 'Cancel' }).click();
  };
  const result = picker.getByTestId('territory-region-result');
  const doubt = picker.getByTestId('territory-region-doubt');
  await leave(() => {});
  await expect(result).toContainText('SAMPLE-NORTH Sample North is as you opened it. Your change was not saved.');
  await expect(doubt).toHaveCount(0);

  await leave(() => { state.regions[0] = { ...state.regions[0], kind: 'metro', fingerprint: 'other' }; });
  await expect(result).toContainText('does not hold your change');

  await leave(() => { state.regions[0] = { ...state.regions[0], name: 'Renamed', fingerprint: 'mine' }; }, [500]);
  await expect(doubt).toContainText('Nobody can say yet whether your change to SAMPLE-NORTH Sample North was saved.');
  await expect(result).toHaveCount(0);
  await axe(page, 'territory-region-picker');
  await picker.getByRole('button', { name: /Try again|Retry/ }).click();
  await expect(result).toContainText('SAMPLE-NORTH Renamed is recorded with your change.');
  await expect(doubt).toHaveCount(0);
  await expect(picker.getByTestId('region-row-SAMPLE-NORTH')).toContainText('Renamed');
});

test('a parent retired while the sheet is open is named, marked and not sent again', async ({ page }) => {
  const state = await install(page);
  state.regions.push(reg('SAMPLE-WEST', 'Sample West'), reg('SAMPLE-EAST', 'Sample East'));
  const picker = await openPicker(page);
  await picker.getByRole('button', { name: 'Edit… SAMPLE-METRO Sample Metro' }).click();
  const parent = editor(page).getByLabel('Parent region (optional)');
  await parent.selectOption('SAMPLE-WEST');
  await editor(page).getByRole('textbox', { name: /Reason/ }).fill('Move it west');
  state.regions = state.regions.map((r) => (r.id === 'SAMPLE-WEST' ? { ...r, retired_at: '2026-12-23', fingerprint: 'w2' } : r));
  state.write = () => { state.write = null; return [{ error: 'region_retired', message: 'Choose an active parent region.' }, 409]; };
  const save = editor(page).getByRole('button', { name: 'Save changes' });
  await save.click();
  const problem = editor(page).getByTestId('region-problem');
  await problem.getByRole('button', { name: 'Read the region again' }).click();
  await expect(problem).toContainText('Nothing was saved. SAMPLE-WEST is now retired. Choose an active parent region.');
  await expect(parent).toHaveValue('SAMPLE-WEST');
  await expect(parent.locator('option:checked')).toHaveText('Sample West · SAMPLE-WEST · retired');
  await save.click();
  await expect(parent).toBeFocused();
  expect(state.sent).toHaveLength(1);
  await parent.selectOption('SAMPLE-EAST');
  await save.click();
  await expect(picker.getByTestId('region-row-SAMPLE-METRO')).toContainText('SAMPLE-EAST');
  expect(state.sent).toHaveLength(2);
});
