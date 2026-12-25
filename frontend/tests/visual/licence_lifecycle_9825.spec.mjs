/** D9825: L62–L72 on the built SPA with synthetic Worker responses and no external calls. */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';

const userUid = 'ulic-9825-sample';
const territoryUid = 'lic-9825-terr';
const accountId = 98250;
const userPath = `/admin/licences/registry/user/${userUid}`;
const territoryPath = `/admin/licences?licence=${territoryUid}&tab=territory`;
const actions = ['activate', 'suspend', 'resume', 'renewal_pending', 'expire', 'terminate'];
const account = { available: true, user_id: accountId, name: 'Mira Fern', email: 'mira@example.test', role: 'investor', is_active: true };
const admin = { id: 98251, role: 'admin', is_super_admin: 1, is_superadmin: true, name: 'Synthetic HQ', email: 'hq@example.test', kyc_status: 'approved', is_active: true };
const earlier = { uid: 'term-1', term_no: 1, starts_on: '2026-06-30', ends_on: '2027-06-30', agreement_version: 'v2', renewal_terms: { Notice: '60 days' }, reason: 'Original term', created_at: '2026-06-30T10:00:00Z' };
const ledger = { uid: territoryUid, id: 986, licence_ref: 'HQ-TEST-27', kind: 'subsidiary', legal_entity_name: 'Fern Studio', brand_name: 'Fern Studio', name: 'Fern Studio', status: 'active', currency: 'CAD', country_code: 'CA', territory: ['CA'], countries: ['CA'], created_at: '2026-01-01', annual_fee_cents: 2400000, seats: [], administrators: [], admins: [] };
const region = { id: 'SAMPLE-NORTH', name: 'Sample North', kind: 'subnational', countries: ['CA'], parent_region_id: null };
const evidence = process.env.LICENCE_LIFECYCLE_EVIDENCE_DIR;
if (evidence) mkdirSync(evidence, { recursive: true });

async function install(page, { theme = 'light', status = 'active', termless = false, refuseRead = false, stale = false, overlap = false, invalidTransition = false, rereadFails = false } = {}) {
  const seen = { status: [], renew: [], open: [], add: [], reads: 0 };
  const terms = termless ? [] : [earlier];
  const history = [];
  const regions = [region];
  const reviews = [{ uid: 'closed-synthetic', licence_uid: territoryUid, state: 'resolved', action: 'continue', opened_at: '2026-08-01', resolved_at: '2026-09-01', consequence: 'Scope retained', resolution_reason: 'Recorded synthetic outcome' }];
  let licence = { uid: userUid, licence_ref: 'UL-9825', licence_type: 'investor', user_id: accountId, status, starts_on: '2026-06-30', ends_on: null, renews_on: null, revision: 4, is_primary: true, access_held: ['active', 'renewal_pending'].includes(status) };
  await page.addInitScript(({ operator, consentVersion, color }) => {
    localStorage.setItem('token', 'synthetic-licence-lifecycle');
    localStorage.setItem('user', JSON.stringify(operator));
    localStorage.setItem('viewMode', 'admin');
    localStorage.setItem('hqView', '1');
    localStorage.setItem('axal_appearance_v1', JSON.stringify({ theme: color }));
    localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version: consentVersion, decided: true, updatedAt: '2026-12-01T00:00:00Z', categories: { essential: true } }));
  }, { operator: admin, consentVersion: CONSENT_VERSION, color: theme });
  await page.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort('blockedbyclient'));
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const json = (data, code = 200) => route.fulfill({ status: code, contentType: 'application/json', body: JSON.stringify(data) });
    if (path === '/api/auth/me' || path === '/api/me') return json(admin);
    if (path === '/api/settings/appearance') return json({ theme });
    if (path === '/api/onboarding/progress') return json({ completed_at: '2026-12-01T00:00:00Z' });
    if (path === `/api/admin/licence-registry/${userUid}`) return json({
      available: true, layout: 'user', overview: {
        ...licence, licence_type_label: 'Investor', account, holder: { type: 'user', id: String(accountId), name: account.name, email: account.email },
        renewal: { on: licence.renews_on, basis: 'renews_on' }, entitlements: { available: true, items: [] }, attention: [],
      }, programs: { available: true, items: [] }, billing: { available: false, state: 'not_recorded' }, history: { available: true, items: history },
      agreement: { primary: { available: true, state: 'executed', state_label: 'Executed', agreement_uid: 'synthetic-contract' }, versions: { available: true, items: [] }, related: { available: true, items: [] } },
    });
    if (path === `/api/admin/accounts/${accountId}/user-licences`) {
      seen.reads += 1;
      if (rereadFails && seen.renew.length) return json({ error: 'licences_unreadable', message: 'Licences could not be read. Please retry.' }, 503);
      return refuseRead ? json({ error: 'forbidden', message: 'This account cannot perform this operation.' }, 403) : json({ user_id: accountId, licences: [{ ...licence, terms }], history, actions });
    }
    if (path === `/api/admin/user-licences/${userUid}/status` && request.method() === 'POST') {
      const body = request.postDataJSON();
      seen.status.push(body);
      if (stale && seen.status.length === 1) {
        licence = { ...licence, revision: 5, status: 'renewal_pending' };
        return json({ error: 'licence_changed', message: 'This licence changed since you opened it. Nothing was saved.', current: licence }, 409);
      }
      const next = body.action === 'terminate' ? 'terminated' : 'suspended';
      history.unshift({ id: 1, action: body.action, licence_uid: userUid, from_status: licence.status, to_status: next, reason: body.reason, revision: licence.revision + 1, created_at: '2026-12-05T10:12:00Z' });
      licence = { ...licence, revision: licence.revision + 1, status: next, access_held: false };
      return json({ licence });
    }
    if (path === `/api/admin/user-licences/${userUid}/renew` && request.method() === 'POST') {
      const body = request.postDataJSON();
      seen.renew.push(body);
      if (invalidTransition && seen.renew.length === 1) {
        licence = { ...licence, revision: 5, status: 'suspended', access_held: false };
        return json({ error: 'invalid_transition', message: 'A suspended licence cannot be renewed.', current: licence }, 409);
      }
      if (overlap && seen.renew.length === 1) return json({ error: 'renewal_overlaps', message: 'The new term must start after the current one began (2026-06-30).' }, 400);
      const term = { ...body, uid: 'term-2', term_no: terms.length + 1, created_at: '2026-12-05T10:12:00Z' };
      terms.push(term);
      licence = { ...licence, status: 'active', revision: licence.revision + 1, ends_on: body.ends_on, renews_on: body.ends_on, access_held: true };
      return json({ licence, term });
    }
    if (path === '/api/admin/licences') return json({ items: [ledger], total: 1, next_cursor: null, limit: 50 });
    if (path === '/api/admin/licences/summary') return json({ coverage: [], renewals: { items: [], total: 0, complete: true }, counts: { total: 1, by_status: { active: 1 }, by_kind: { subsidiary: 1 } } });
    if (path === '/api/admin/licences/territories') return json({ items: [] });
    if (path === `/api/admin/licences/${territoryUid}`) return json(ledger);
    if (path === `/api/admin/licences/${territoryUid}/terms`) return json({ licence_uid: territoryUid, terms: null, sections: {}, revision: 0 });
    if (path === `/api/admin/licences/${territoryUid}/fee-invoices`) return json({ invoices: [], annual_fee_cents: ledger.annual_fee_cents, currency: ledger.currency, starts_on: null });
    if (path === `/api/admin/licences/${territoryUid}/pricing`) return json({
      licence_uid: territoryUid,
      terms: { currency: ledger.currency, annual_fee_cents: ledger.annual_fee_cents, revenue_share_bps: 450, minimum_guarantee_cents: null, terms_revision: 0, schedule_revision: 0 },
      territory: ['CA'], basis: { basis: 'primary_country', primary_country: 'CA', weights: { CA: 10000 }, policy_revision: 0, implied: true, policy: null },
      model: null, model_reason: 'No pricing model is active, so no recommendation can be made.',
      countries: [{ country_code: 'CA', recorded: false, reason: 'Country inputs are not recorded.' }],
      recommendation: null, recommendation_reason: 'No recommendation has been made for this licence yet.',
      latest_decision: null, drift: [], next_review_on: null, review_due: false, reviews: [], agreement: { state: 'none', contract: null },
    });
    if (path === `/api/admin/licences/${territoryUid}/exclusivity` && request.method() === 'GET') return json({
      licence_uid: territoryUid, operating: { territory: ['CA'], currency: 'CAD', annual_fee_cents: 2400000, revenue_share_bps: 450, minimum_guarantee_cents: null },
      exclusivity: { uid: 'terms-synthetic', revision: 3, state: 'in_force', scope_type: 'regional_exclusive', territory: { countries: ['CA'], regions: [region.id] }, targets: [], child_licence_uids: [], contractual: false },
      reviews, observations: [], children: [], history: [], regions, progress: [], next_review_on: '2027-06-30',
    });
    if (path === `/api/admin/licences/${territoryUid}/exclusivity/reviews` && request.method() === 'POST') {
      const body = request.postDataJSON();
      seen.open.push(body);
      const review = { uid: 'open-synthetic', licence_uid: territoryUid, state: 'open', trigger: body.trigger, trigger_detail: { reason: body.reason }, opened_at: '2026-12-05T10:12:00Z' };
      reviews.unshift(review);
      return json({ review }, 201);
    }
    if (path === '/api/admin/territory-regions') {
      if (request.method() === 'GET') return json({ regions });
      const body = request.postDataJSON();
      seen.add.push(body);
      if (regions.some((item) => item.id === body.id)) return json({ error: 'region_exists', message: `A region is already recorded as ${body.id}.` }, 409);
      const added = { id: body.id, kind: body.kind, name: body.name, countries: body.countries, parent_region_id: body.parent_region_id };
      regions.push(added);
      return json({ region: added }, 201);
    }
    return json({});
  });
  return seen;
}

async function capture(page, name) {
  if (evidence) await page.screenshot({ path: join(evidence, `${name}.png`), fullPage: true });
}

for (const width of [1440, 390]) for (const theme of ['light', 'dark']) {
  test(`L62–L72 user licence keyboard and layout at ${width} ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 980 });
    await install(page, { theme });
    await page.goto(userPath);
    const more = page.getByRole('button', { name: 'More', exact: true });
    await expect(more).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(page.getByTestId('user-licence-terms')).toContainText('Original term');
    await capture(page, `detail-${width}-${theme}`);
    await more.focus();
    await more.press('Enter');
    const suspend = page.getByRole('menuitem', { name: 'Suspend…' });
    await expect(suspend).toBeVisible();
    await capture(page, `more-${width}-${theme}`);
    await expect(page.getByRole('menuitem', { name: 'Resume…' })).toHaveCount(0);
    await page.keyboard.press('ArrowDown');
    await expect(suspend).toBeFocused();
    await page.keyboard.press('Enter');
    const sheet = page.getByTestId('user-licence-lifecycle-sheet');
    await expect(sheet).toBeVisible();
    await expect(sheet.getByText('Suspend the Investor licence', { exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(sheet.getByRole('textbox', { name: /Reason/ })).toBeFocused();
    await expect(sheet.getByTestId('pricing-write-bar')).toHaveCount(0);
    await capture(page, `status-${width}-${theme}`);
    await page.keyboard.press('Escape');
    await expect(more).toBeFocused();
    await page.getByRole('button', { name: 'Renew…' }).click();
    await expect(sheet).toContainText('makes the licence Active immediately');
    await expect(sheet.getByTestId('pricing-write-bar')).toHaveCount(0);
    await capture(page, `renew-${width}-${theme}`);
    const violations = await new AxeBuilder({ page }).include('[data-testid="user-licence-lifecycle-sheet"]').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    expect(violations.violations.map((item) => item.id)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test('L63 and L65 End is final and a stale reply preserves the draft until an explicit read', async ({ page }) => {
  const seen = await install(page, { stale: true });
  await page.goto(userPath);
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name: 'End (final)…' }).click();
  const sheet = page.getByTestId('user-licence-lifecycle-sheet');
  const reason = sheet.getByRole('textbox', { name: /Reason/ });
  const save = sheet.getByRole('button', { name: 'End licence' });
  await reason.fill('Holder requested the final end.');
  await expect(save).toBeDisabled();
  await sheet.getByRole('checkbox', { name: /confirm.*final/i }).check();
  await save.click();
  await expect(sheet.getByRole('alert')).toContainText('revision 5');
  await expect(reason).toHaveValue('Holder requested the final end.');
  await expect(save).toBeDisabled();
  expect(seen.status).toEqual([{ action: 'terminate', expected_revision: 4, reason: 'Holder requested the final end.' }]);
  await sheet.getByRole('button', { name: 'Review the latest' }).click();
  await expect(sheet).toContainText('Revision you are changing · 5');
  await expect(reason).toHaveValue('Holder requested the final end.');
  await expect(save).toBeDisabled();
  await sheet.getByRole('checkbox', { name: /confirm.*final/i }).check();
  await save.click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'More', exact: true })).toHaveCount(0);
  // More is gone with the last action, so the focus lands on what was saved, not on the page.
  await expect(page.getByText(/^Terminated\. Recorded in History/)).toBeFocused();
  expect(seen.status[1].expected_revision).toBe(5);
});

test('L64 overlap belongs to the start date and the reason stays in the sheet', async ({ page }) => {
  const seen = await install(page, { overlap: true });
  await page.goto(userPath);
  await page.getByRole('button', { name: 'Renew…' }).click();
  const sheet = page.getByTestId('user-licence-lifecycle-sheet');
  const start = sheet.getByLabel('Next term start (required)');
  const reason = sheet.getByRole('textbox', { name: /Reason/ });
  await start.fill('2026-06-30');
  await sheet.getByRole('button', { name: 'Record term 2' }).click();
  await expect(reason).toBeFocused();
  expect(seen.renew).toHaveLength(0);
  await reason.fill('An explicitly recorded term');
  await sheet.getByRole('button', { name: 'Record term 2' }).click();
  await expect(start).toHaveAttribute('aria-invalid', 'true');
  await expect(start).toBeFocused();
  await expect(sheet.getByText(/new term must start after/)).toBeVisible();
  await expect(reason).toHaveValue('An explicitly recorded term');
  await start.fill('2027-07-01');
  await sheet.getByRole('button', { name: 'Record term 2' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId('user-licence-terms')).toContainText('An explicitly recorded term');
  // The focus comes back to Renew… and stays there while the licence is read again, not to the page.
  await expect(page.getByRole('button', { name: 'Renew…', exact: true })).toBeFocused();
  expect(seen.renew[1]).toEqual({ expected_revision: 4, starts_on: '2027-07-01', ends_on: null, agreement_version: null, renewal_terms: {}, reason: 'An explicitly recorded term' });
});

test('L65 a saved renewal whose re-read fails takes Renew away and keeps the focus on what was saved', async ({ page }) => {
  await install(page, { rereadFails: true });
  await page.goto(userPath);
  await page.getByRole('button', { name: 'Renew…', exact: true }).click();
  const sheet = page.getByTestId('user-licence-lifecycle-sheet');
  await sheet.getByLabel('Next term start (required)').fill('2027-07-01');
  await sheet.getByRole('textbox', { name: /Reason/ }).fill('A second recorded term');
  await sheet.getByRole('button', { name: 'Record term 2' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId('user-licence-terms')).not.toContainText('No term is recorded');
  await expect(page.getByRole('button', { name: 'Renew…', exact: true })).toHaveCount(0);
  await expect(page.getByText(/^Term 2 recorded\./)).toBeFocused();
});

test('L66–L67 an absent term and a refused account read are distinct', async ({ page }) => {
  const seen = await install(page, { refuseRead: true });
  await page.goto(userPath);
  await expect(page.getByTestId('user-licence-terms')).toContainText('requires a Super Admin');
  await expect(page.getByTestId('user-licence-terms')).not.toContainText('No term is recorded');
  await expect(page.getByRole('button', { name: 'More', exact: true })).toHaveCount(0);
  expect(seen.status).toHaveLength(0);
  expect(seen.renew).toHaveLength(0);
});

test('L66 a backfilled licence can record its first term through Renew', async ({ page }) => {
  await install(page, { termless: true });
  await page.goto(userPath);
  const terms = page.getByTestId('user-licence-terms');
  await expect(terms).toContainText('No term is recorded');
  await terms.getByRole('button', { name: 'Record a term…' }).click();
  const sheet = page.getByTestId('user-licence-lifecycle-sheet');
  await sheet.getByLabel('Next term start (required)').fill('2027-07-01');
  await sheet.getByRole('textbox', { name: /Reason/ }).fill('The first recorded term');
  await sheet.getByRole('button', { name: 'Record term 1' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(terms).toContainText('The first recorded term');
  // The Terms card's own button is gone once a term exists.
  await expect(terms.getByRole('button', { name: 'Record a term…' })).toHaveCount(0);
  await expect(page.getByText(/^Term 1 recorded\./)).toBeFocused();
});

test('L65 an invalid transition becomes unavailable on the latest revision', async ({ page }) => {
  const seen = await install(page, { invalidTransition: true });
  await page.goto(userPath);
  await page.getByRole('button', { name: 'Renew…' }).click();
  const sheet = page.getByTestId('user-licence-lifecycle-sheet');
  await sheet.getByLabel('Next term start (required)').fill('2027-07-01');
  const reason = sheet.getByRole('textbox', { name: /Reason/ });
  await reason.fill('Review a new synthetic term');
  await sheet.getByRole('button', { name: 'Record term 2' }).click();
  await expect(sheet.getByRole('alert')).toContainText('A suspended licence cannot be renewed.');
  await sheet.getByRole('button', { name: 'Review the latest' }).click();
  await expect(sheet.getByRole('alert')).toContainText('unavailable while the licence is Suspended');
  await expect(sheet.getByRole('button', { name: 'Record term 2' })).toBeDisabled();
  await expect(reason).toHaveValue('Review a new synthetic term');
  expect(seen.renew).toHaveLength(1);
});

test('L68–L70 use the write bar for Open review and Add region, keeping region selection in the editor', async ({ page }) => {
  const seen = await install(page, { theme: 'dark' });
  await page.goto(territoryPath);
  const panel = page.getByTestId('licence-exclusivity');
  await expect(panel.getByRole('list', { name: 'Closed reviews' })).toContainText('Recorded synthetic outcome');
  await panel.getByRole('button', { name: 'Open review…' }).click();
  const reviewSheet = page.getByTestId('exclusivity-open-review-sheet');
  await expect(reviewSheet.getByTestId('pricing-write-bar')).toContainText('Super Admin write');
  await capture(page, 'territory-review-1440-dark');
  await reviewSheet.getByRole('radio', { name: 'Review date reached' }).check();
  await reviewSheet.getByRole('textbox', { name: /Reason/ }).fill('Review the scheduled commitments.');
  await reviewSheet.getByRole('button', { name: 'Open review' }).click();
  await expect(panel.getByTestId('exclusivity-review')).toContainText('review date reached');
  expect(seen.open).toEqual([{ trigger: 'review_date', reason: 'Review the scheduled commitments.' }]);
  await panel.getByRole('button', { name: 'Change exclusivity' }).click();
  await panel.getByRole('button', { name: 'Choose regions…' }).click();
  const picker = page.getByTestId('territory-region-picker');
  await expect(picker.getByRole('searchbox')).toBeFocused();
  await capture(page, 'territory-picker-1440-dark');
  await picker.getByRole('searchbox').fill('missing-name');
  await expect(picker).toContainText('No named regions match');
  await picker.getByRole('button', { name: 'Add region…' }).click();
  const add = page.getByTestId('territory-add-region-sheet');
  await expect(add.getByTestId('pricing-write-bar')).toContainText('Super Admin write');
  await add.getByLabel('Name (required)').fill('Sample South');
  await add.getByLabel('Countries (required)').fill('CA');
  await add.getByLabel('Code (required)').fill('sample-north');
  await add.getByRole('textbox', { name: /Reason/ }).fill('Record a named synthetic territory');
  await add.getByRole('button', { name: 'Add region' }).click();
  await expect(add.getByLabel('Code (required)')).toHaveAttribute('aria-invalid', 'true');
  await expect(add.getByRole('button', { name: 'Use SAMPLE-NORTH instead' })).toBeVisible();
  await add.getByLabel('Code (required)').fill('sample-south');
  await capture(page, 'territory-add-region-1440-dark');
  await add.getByRole('button', { name: 'Add region' }).click();
  await expect(panel.getByRole('button', { name: 'Remove region SAMPLE-SOUTH' })).toBeVisible();
  await expect(panel).toContainText('Save the exclusivity to use it.');
  expect(seen.add[1]).toEqual({ id: 'SAMPLE-SOUTH', kind: 'subnational', name: 'Sample South', countries: ['CA'], parent_region_id: null, reason: 'Record a named synthetic territory' });
});

test('L68 Territory shows its sourced review history at 1440 light', async ({ page }) => {
  await install(page);
  await page.goto(territoryPath);
  const panel = page.getByTestId('licence-exclusivity');
  await expect(panel.getByRole('list', { name: 'Closed reviews' })).toContainText('Recorded synthetic outcome');
  await panel.getByRole('button', { name: 'Open review…' }).click();
  await expect(page.getByTestId('exclusivity-open-review-sheet')).toBeVisible();
  await capture(page, 'territory-review-1440-light');
});

for (const theme of ['light', 'dark']) {
  test(`L71 Territory is read-only at 390 ${theme}`, async ({ page }) => {
    const seen = await install(page, { theme });
    await page.setViewportSize({ width: 390, height: 980 });
    await page.goto(territoryPath);
    await expect(page.getByText('Fern Studio', { exact: true }).first()).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(page.getByTestId('licence-terms-phone-note')).toContainText('A phone shows them read-only.');
    await expect(page.getByTestId('country-pricing')).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Territory', exact: true })).toHaveCount(0);
    await expect(page.getByTestId('licence-terms-amend')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Open review…' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Choose regions…' })).toHaveCount(0);
    expect(seen.open).toHaveLength(0);
    expect(seen.add).toHaveLength(0);
    await capture(page, `territory-read-only-390-${theme}`);
  });
}
