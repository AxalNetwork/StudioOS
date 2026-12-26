/**
 * #9825: the L62–L72 states `licence_lifecycle_9825.spec.mjs` does not open, on the built SPA with
 * synthetic Worker replies and no external call. More for every status, each status sheet, the two date refusals,
 * the refused, unconfirmed, loading and unreadable replies, and the review and region refusals.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';

const userUid = 'ulic-9825-states';
const territoryUid = 'lic-9825-states';
const accountId = 98260;
const userPath = `/admin/licences/registry/user/${userUid}`;
const territoryPath = `/admin/licences?licence=${territoryUid}&tab=territory`;
const readPath = `/api/admin/accounts/${accountId}/user-licences`;
const statusPath = `/api/admin/user-licences/${userUid}/status`;
const renewPath = `/api/admin/user-licences/${userUid}/renew`;
const reviewsPath = `/api/admin/licences/${territoryUid}/exclusivity/reviews`;
const regionsPath = '/api/admin/territory-regions';
const every = ['activate', 'suspend', 'resume', 'renewal_pending', 'expire', 'terminate'];
const operator = { id: 98261, role: 'admin', is_super_admin: 1, is_superadmin: true, name: 'Synthetic HQ', email: 'hq@example.test', kyc_status: 'approved', is_active: true };
const account = { available: true, user_id: accountId, name: 'Mira Fern', email: 'mira@example.test', role: 'investor', is_active: true };
const first = { uid: 'term-1', term_no: 1, starts_on: '2026-06-30', ends_on: '2027-06-30', agreement_version: 'v2', renewal_terms: {}, reason: 'Original term', created_at: '2026-06-30T10:00:00Z' };
const ledger = { uid: territoryUid, id: 987, licence_ref: 'HQ-TEST-28', kind: 'subsidiary', legal_entity_name: 'Fern Studio', brand_name: 'Fern Studio', name: 'Fern Studio', status: 'active', currency: 'CAD', country_code: 'CA', territory: ['CA'], countries: ['CA'], created_at: '2026-01-01', annual_fee_cents: 2400000, seats: [], administrators: [], admins: [] };
const north = { id: 'SAMPLE-NORTH', name: 'Sample North', kind: 'subnational', countries: ['CA'], parent_region_id: null };
const evidence = process.env.LICENCE_LIFECYCLE_EVIDENCE_DIR;
if (evidence) mkdirSync(evidence, { recursive: true });

/** `replies`: `{ 'GET /api/…': (n, world, body) => [data, status] | undefined }`; undefined falls through to the working reply. */
async function install(page, { theme = 'light', width = 1440, status = 'active', regions = [north], replies = {} } = {}) {
  const world = {
    licence: { uid: userUid, licence_ref: 'UL-9826', licence_type: 'investor', user_id: accountId, status, starts_on: '2026-06-30', ends_on: null, renews_on: null, revision: 4, is_primary: true, access_held: ['active', 'renewal_pending'].includes(status) },
    history: [], regions: [...regions], reviews: [], state: 'in_force', sent: [],
  };
  const calls = {};
  const targets = Object.fromEntries([['activate', 'active'], ['suspend', 'suspended'], ['resume', 'active'], ['renewal_pending', 'renewal_pending'], ['expire', 'expired'], ['terminate', 'terminated']]);
  await page.setViewportSize({ width, height: 980 });
  await page.addInitScript(({ user, consentVersion, color }) => {
    localStorage.setItem('token', 'synthetic-licence-states');
    localStorage.setItem('user', JSON.stringify(user));
    localStorage.setItem('viewMode', 'admin');
    localStorage.setItem('hqView', '1');
    localStorage.setItem('axal_appearance_v1', JSON.stringify({ theme: color }));
    localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version: consentVersion, decided: true, updatedAt: '2026-12-01T00:00:00Z', categories: { essential: true } }));
  }, { user: operator, consentVersion: CONSENT_VERSION, color: theme });
  await page.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort('blockedbyclient'));
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const key = `${request.method()} ${path}`;
    const body = request.method() === 'POST' ? request.postDataJSON() : null;
    const json = (data, code = 200) => route.fulfill({ status: code, contentType: 'application/json', body: JSON.stringify(data) });
    if (path === '/api/auth/me' || path === '/api/me') return json(operator);
    if (path === '/api/settings/appearance') return json({ theme });
    if (path === '/api/onboarding/progress') return json({ completed_at: '2026-12-01T00:00:00Z' });
    if (body && path.startsWith('/api/admin/')) world.sent.push({ path, body });
    calls[key] = (calls[key] || 0) + 1;
    const special = await replies[key]?.(calls[key], world, body);
    if (special === 'dropped') return route.abort('connectionreset');
    if (special) return json(...special);
    const { licence } = world;
    if (path === `/api/admin/licence-registry/${userUid}`) return json({
      available: true, layout: 'user', overview: {
        ...licence, licence_type_label: 'Investor', account, holder: { type: 'user', id: String(accountId), name: account.name, email: account.email },
        renewal: { on: licence.renews_on, basis: 'renews_on' }, entitlements: { available: true, items: [] }, attention: [],
      }, programs: { available: true, items: [] }, billing: { available: false, state: 'not_recorded' }, history: { available: true, items: world.history },
      agreement: { primary: { available: true, state: 'executed', state_label: 'Executed', agreement_uid: 'synthetic-contract' }, versions: { available: true, items: [] }, related: { available: true, items: [] } },
    });
    if (path === readPath) return json({ user_id: accountId, licences: [{ ...licence, terms: [first] }], history: world.history, actions: every });
    if (path === statusPath) {
      const next = targets[body.action];
      world.history.unshift({ id: world.history.length + 1, action: body.action, licence_uid: userUid, from_status: licence.status, to_status: next, reason: body.reason, revision: licence.revision + 1, created_at: '2026-12-05T10:12:00Z' });
      world.licence = { ...licence, revision: licence.revision + 1, status: next, access_held: ['active', 'renewal_pending'].includes(next) };
      return json({ licence: world.licence });
    }
    if (path === '/api/admin/licences') return json({ items: [ledger], total: 1, next_cursor: null, limit: 50 });
    if (path === '/api/admin/licences/summary') return json({ coverage: [], renewals: { items: [], total: 0, complete: true }, counts: { total: 1, by_status: { active: 1 }, by_kind: { subsidiary: 1 } } });
    if (path === '/api/admin/licences/territories') return json({ items: [] });
    if (path === `/api/admin/licences/${territoryUid}`) return json(ledger);
    if (path === `/api/admin/licences/${territoryUid}/terms`) return json({ licence_uid: territoryUid, terms: null, sections: {}, revision: 0 });
    if (path === `/api/admin/licences/${territoryUid}/fee-invoices`) return json({ invoices: [], annual_fee_cents: ledger.annual_fee_cents, currency: ledger.currency, starts_on: null });
    if (path === `/api/admin/licences/${territoryUid}/pricing`) return json({
      licence_uid: territoryUid,
      terms: { currency: 'CAD', annual_fee_cents: 2400000, revenue_share_bps: 450, minimum_guarantee_cents: null, terms_revision: 0, schedule_revision: 0 },
      territory: ['CA'], basis: { basis: 'primary_country', primary_country: 'CA', weights: { CA: 10000 }, policy_revision: 0, implied: true, policy: null },
      model: null, model_reason: 'No pricing model is active, so no recommendation can be made.',
      countries: [{ country_code: 'CA', recorded: false, reason: 'Country inputs are not recorded.' }],
      recommendation: null, recommendation_reason: 'No recommendation has been made for this licence yet.',
      latest_decision: null, drift: [], next_review_on: null, review_due: false, reviews: [], agreement: { state: 'none', contract: null },
    });
    if (path === `/api/admin/licences/${territoryUid}/exclusivity`) return json({
      licence_uid: territoryUid, operating: { territory: ['CA'], currency: 'CAD', annual_fee_cents: 2400000, revenue_share_bps: 450, minimum_guarantee_cents: null },
      exclusivity: { uid: 'terms-states', revision: 3, state: world.state, scope_type: 'regional_exclusive', territory: { countries: ['CA'], regions: world.regions.map((r) => r.id) }, targets: [], child_licence_uids: [], contractual: false },
      reviews: world.reviews, observations: [], children: [], history: [], regions: world.regions, progress: [], next_review_on: '2027-06-30',
    });
    if (path === regionsPath && request.method() === 'GET') return json({ regions: world.regions });
    return json({});
  });
  return world;
}

const sheetOf = (page) => page.getByTestId('user-licence-lifecycle-sheet');
const reasonIn = (sheet) => sheet.getByRole('textbox', { name: /Reason/ });
const sentTo = (world, path) => world.sent.filter((s) => s.path === path).map((s) => s.body);

async function capture(page, name) {
  if (evidence) await page.screenshot({ path: join(evidence, `${name}.png`), fullPage: true });
}

/** Nothing scrolls sideways, and axe finds nothing in `scope`. */
async function sound(page, scope) {
  const { violations } = await new AxeBuilder({ page }).include(scope).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

async function openAction(page, name) {
  await page.getByRole('button', { name: 'More', exact: true }).click();
  await page.getByRole('menuitem', { name, exact: true }).click();
  await expect(sheetOf(page)).toBeVisible();
  return sheetOf(page);
}

const MORE = {
  proposed: ['Activate…', 'End (final)…'],
  active: ['Renew…', 'Suspend…', 'Mark renewal pending…', 'Expire…', 'End (final)…'],
  renewal_pending: ['Renew…', 'Suspend…', 'Expire…', 'End (final)…'],
  suspended: ['Resume…', 'Expire…', 'End (final)…'],
  expired: ['Renew…', 'End (final)…'],
};
const PRIMARY = { proposed: 'Activate…', active: 'Renew…', renewal_pending: 'Renew…', suspended: 'Resume…', expired: 'Renew…' };

for (const [status, items] of Object.entries(MORE)) {
  test(`L62 More lists exactly what a ${status} licence allows`, async ({ page }) => {
    await install(page, { status });
    await page.goto(userPath);
    await expect(page.getByTestId('user-licence-header').getByRole('button', { name: PRIMARY[status], exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await expect(page.getByRole('menuitem')).toHaveText(items);
  });
}

test('L66 a terminated licence offers no action and keeps its terms', async ({ page }) => {
  await install(page, { status: 'terminated' });
  await page.goto(userPath);
  await expect(page.getByText('This licence has ended. Its terms and history remain available.')).toBeVisible();
  await expect(page.getByTestId('user-licence-terms')).toContainText('Original term');
  await expect(page.getByRole('button', { name: 'More', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Renew|Record a term|Activate|Resume/ })).toHaveCount(0);
});

const CHANGES = [
  { status: 'proposed', item: 'Activate…', action: 'activate', save: 'Activate', move: 'Proposed → Active', effect: 'This licence starts granting access.', held: 'Yes', width: 1440, theme: 'light' },
  { status: 'suspended', item: 'Resume…', action: 'resume', save: 'Resume', move: 'Suspended → Active', effect: 'Access under this licence is restored.', held: 'Yes', width: 390, theme: 'dark' },
  { status: 'active', item: 'Mark renewal pending…', action: 'renewal_pending', save: 'Mark renewal pending', move: 'Active → Renewal pending', effect: 'Access under this licence continues while renewal is pending.', held: 'Yes', width: 1440, theme: 'dark' },
  { status: 'renewal_pending', item: 'Expire…', action: 'expire', save: 'Expire', move: 'Renewal pending → Expired', effect: 'Access under this licence ends. Renewal records a new term.', held: 'No', width: 390, theme: 'light' },
];
for (const change of CHANGES) {
  test(`L63 ${change.save} says what changes, asks why and saves once at ${change.width} ${change.theme}`, async ({ page }) => {
    const world = await install(page, change);
    await page.goto(userPath);
    const sheet = await openAction(page, change.item);
    await expect(sheet).toContainText(change.move);
    await expect(sheet).toContainText(change.effect);
    await expect(sheet).toContainText('Revision you are changing · 4');
    await expect(sheet.getByRole('checkbox')).toHaveCount(0);
    const save = sheet.getByRole('button', { name: change.save, exact: true });
    await save.click();
    await expect(reasonIn(sheet)).toBeFocused();
    await expect(reasonIn(sheet)).toHaveAttribute('aria-invalid', 'true');
    await expect(sheet).toContainText('Say why, in 3 to 500 characters.');
    expect(world.sent).toEqual([]);
    await sound(page, '[data-testid="user-licence-lifecycle-sheet"]');
    await capture(page, `sheet-${change.action}-${change.width}-${change.theme}`);
    await reasonIn(sheet).fill('  A recorded synthetic reason ');
    await save.click();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByText(/Recorded in History · revision 5\./)).toBeVisible();
    await expect(page.getByTestId('user-licence-header')).toContainText(`Access held · ${change.held}`);
    expect(sentTo(world, statusPath)).toEqual([{ action: change.action, expected_revision: 4, reason: 'A recorded synthetic reason' }]);
  });
}

test('L64 a renewal refuses a missing start and an end before it, and asks for no price', async ({ page }) => {
  const world = await install(page, { width: 390, theme: 'dark' });
  await page.goto(userPath);
  await page.getByRole('button', { name: 'Renew…', exact: true }).click();
  const sheet = sheetOf(page);
  const start = sheet.getByLabel('Next term start (required)');
  const end = sheet.getByLabel('Ends (optional)');
  await reasonIn(sheet).fill('A second synthetic term');
  await sheet.getByRole('button', { name: 'Record term 2' }).click();
  await expect(start).toBeFocused();
  await expect(sheet).toContainText('Choose a start date.');
  await start.fill('2027-07-01');
  await end.fill('2027-07-01');
  await sheet.getByRole('button', { name: 'Record term 2' }).click();
  await expect(end).toBeFocused();
  await expect(end).toHaveAttribute('aria-invalid', 'true');
  await expect(sheet).toContainText('The end date must be after the start date.');
  await expect(sheet.getByLabel(/price|fee|amount/i)).toHaveCount(0);
  await expect(sheet).not.toContainText(/[$€£]/);
  await sound(page, '[data-testid="user-licence-lifecycle-sheet"]');
  await capture(page, 'renew-date-error-390-dark');
  expect(world.sent).toEqual([]);
});

test('L65 a refused save keeps the entries, saves nothing and can be sent again', async ({ page }) => {
  const world = await install(page, {
    width: 390, theme: 'dark',
    replies: { [`POST ${statusPath}`]: (n) => (n === 1 ? [{ error: 'forbidden', message: 'This account cannot perform this operation.' }, 403] : undefined) },
  });
  await page.goto(userPath);
  const sheet = await openAction(page, 'Suspend…');
  await reasonIn(sheet).fill('Pause while it is checked');
  await sheet.getByRole('button', { name: 'Suspend', exact: true }).click();
  await expect(sheet.getByRole('alert')).toContainText('This account cannot perform this operation.');
  await expect(sheet.getByRole('button', { name: 'Review the latest' })).toHaveCount(0);
  await expect(reasonIn(sheet)).toHaveValue('Pause while it is checked');
  expect(world.licence.status).toBe('active');
  await sound(page, '[data-testid="user-licence-lifecycle-sheet"]');
  await capture(page, 'save-refused-390-dark');
  await sheet.getByRole('button', { name: 'Suspend', exact: true }).click();
  await expect(sheet).toHaveCount(0);
  expect(sentTo(world, statusPath)).toHaveLength(2);
});

test('L65 while a save is running the sheet cannot be sent twice or closed', async ({ page }) => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const world = await install(page, { theme: 'dark', replies: { [`POST ${statusPath}`]: async () => { await held; } } });
  await page.goto(userPath);
  const sheet = await openAction(page, 'Suspend…');
  await reasonIn(sheet).fill('Pause while it is checked');
  await reasonIn(sheet).press('Tab');
  await sheet.getByRole('button', { name: 'Suspend', exact: true }).click();
  await expect(sheet.getByRole('button', { name: 'Working…' })).toBeDisabled();
  await expect(sheet.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  await expect(reasonIn(sheet)).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeVisible();
  release();
  await expect(sheet).toHaveCount(0);
  expect(sentTo(world, statusPath)).toHaveLength(1);
});

test('L65 a lost reply is not called a failure: the licence is read before another try', async ({ page }) => {
  const world = await install(page, {
    replies: {
      // Saved by the Worker, but the reply never arrives.
      [`POST ${statusPath}`]: (n, w) => { w.licence = { ...w.licence, status: 'suspended', revision: 5, access_held: false }; return 'dropped'; },
      [`GET ${readPath}`]: (n) => (n === 2 ? [{ error: 'licences_unreadable', message: 'Licences could not be read. Please retry.' }, 503] : undefined),
    },
  });
  await page.goto(userPath);
  const sheet = await openAction(page, 'Suspend…');
  await reasonIn(sheet).fill('Pause while it is checked');
  const save = sheet.getByRole('button', { name: 'Suspend', exact: true });
  await save.click();
  await expect(sheet.getByRole('alert')).toContainText('The result is unavailable.');
  await expect(save).toBeDisabled();
  await capture(page, 'save-unconfirmed-1440-light');
  await sheet.getByRole('button', { name: 'Review the latest' }).click();
  await expect(sheet.getByRole('alert')).toContainText('The latest licence is unavailable.');
  await expect(save).toBeDisabled();
  await sheet.getByRole('button', { name: 'Review the latest' }).click();
  await expect(sheet).toContainText('Revision you are changing · 5');
  await expect(sheet.getByRole('alert')).toContainText('unavailable while the licence is Suspended');
  await expect(save).toBeDisabled();
  await expect(reasonIn(sheet)).toHaveValue('Pause while it is checked');
  expect(sentTo(world, statusPath)).toHaveLength(1);
});

for (const { width, theme } of [{ width: 1440, theme: 'light' }, { width: 390, theme: 'dark' }]) {
  test(`L67 loading and unreadable terms are not an empty record at ${width} ${theme}`, async ({ page }) => {
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    await install(page, {
      width, theme,
      replies: { [`GET ${readPath}`]: async (n) => { if (n > 1) return undefined; await held; return [{ error: 'licences_unreadable', message: 'Licences could not be read. Please retry.' }, 503]; } },
    });
    await page.goto(userPath);
    const terms = page.getByTestId('user-licence-terms');
    await expect(terms).toHaveAttribute('aria-busy', 'true');
    await expect(terms.getByRole('status')).toHaveText('Reading terms');
    await expect(page.getByRole('button', { name: 'More', exact: true })).toHaveCount(0);
    release();
    const again = terms.getByRole('button', { name: /again|retry/i });
    await expect(again).toBeVisible();
    await expect(terms).not.toContainText('No term is recorded');
    await expect(page.getByRole('button', { name: 'More', exact: true })).toHaveCount(0);
    await sound(page, '[data-testid="user-licence-detail"]');
    await capture(page, `terms-unreadable-${width}-${theme}`);
    await again.click();
    await expect(terms).toContainText('Original term');
    await expect(page.getByRole('button', { name: 'More', exact: true })).toBeVisible();
  });
}

test('L68 a review someone else opened is shown, not opened twice', async ({ page }) => {
  const world = await install(page, {
    replies: {
      [`POST ${reviewsPath}`]: (n, w) => {
        w.reviews.unshift({ uid: 'other-open', licence_uid: territoryUid, state: 'open', trigger: 'hq', trigger_detail: { reason: 'Opened elsewhere' }, opened_at: '2026-12-04T10:00:00Z' });
        return [{ error: 'review_open', message: 'This licence already has an open exclusivity review.' }, 409];
      },
    },
  });
  await page.goto(territoryPath);
  const panel = page.getByTestId('licence-exclusivity');
  await expect(panel).toContainText('No reviews yet.');
  await panel.getByRole('button', { name: 'Open review…' }).click();
  const sheet = page.getByTestId('exclusivity-open-review-sheet');
  await sheet.getByRole('button', { name: 'Open review', exact: true }).click();
  await expect(reasonIn(sheet)).toBeFocused();
  expect(sentTo(world, reviewsPath)).toEqual([]);
  await reasonIn(sheet).fill('Check the commitments');
  await sheet.getByRole('button', { name: 'Open review', exact: true }).click();
  await expect(sheet.getByRole('alert')).toContainText('already has an open exclusivity review');
  await expect(sheet.getByRole('button', { name: 'Open review', exact: true })).toBeDisabled();
  await sound(page, '[data-testid="exclusivity-open-review-sheet"]');
  await capture(page, 'review-already-open-1440-light');
  await sheet.getByRole('button', { name: 'Go to the open review' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(panel.getByTestId('exclusivity-review')).toBeVisible();
  await expect(panel.getByRole('heading', { name: 'Reviews', exact: true })).toBeFocused();
  await expect(panel.getByRole('button', { name: 'Open review…' })).toBeDisabled();
  expect(sentTo(world, reviewsPath)).toHaveLength(1);
});

test('L68 an exclusivity that ended meanwhile leaves nothing to review', async ({ page }) => {
  await install(page, {
    theme: 'dark',
    replies: { [`POST ${reviewsPath}`]: (n, w) => { w.state = 'lapsed'; return [{ error: 'nothing_to_review', message: 'This licence holds no exclusivity in force to review.' }, 409]; } },
  });
  await page.goto(territoryPath);
  const panel = page.getByTestId('licence-exclusivity');
  await panel.getByRole('button', { name: 'Open review…' }).click();
  const sheet = page.getByTestId('exclusivity-open-review-sheet');
  await reasonIn(sheet).fill('Check the commitments');
  await sheet.getByRole('button', { name: 'Open review', exact: true }).click();
  await expect(sheet.getByRole('alert')).toContainText('holds no exclusivity in force to review');
  await sound(page, '[data-testid="exclusivity-open-review-sheet"]');
  await capture(page, 'nothing-to-review-1440-dark');
  await sheet.getByRole('button', { name: 'Read current reviews' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(panel).toContainText('This licence holds no exclusivity in force to review.');
  await expect(panel.getByRole('button', { name: 'Open review…' })).toBeDisabled();
});

async function openPicker(page) {
  await page.goto(territoryPath);
  const panel = page.getByTestId('licence-exclusivity');
  await panel.getByRole('button', { name: 'Change exclusivity' }).click();
  await panel.getByRole('button', { name: 'Choose regions…' }).click();
  return page.getByTestId('territory-region-picker');
}

test('L70 an empty region list says so and still offers Add region', async ({ page }) => {
  await install(page, { theme: 'dark', regions: [] });
  const picker = await openPicker(page);
  await expect(picker).toContainText('No named regions yet. Territories use whole countries until a region is added.');
  await expect(picker.getByRole('button', { name: 'Use no regions' })).toBeEnabled();
  await expect(picker.getByRole('button', { name: 'Add region…' })).toBeVisible();
  await sound(page, '[data-testid="territory-region-picker"]');
  await capture(page, 'picker-empty-1440-dark');
});

test('L70 unreadable regions are not an empty list, and a second read recovers', async ({ page }) => {
  await install(page, { replies: { [`GET ${regionsPath}`]: (n) => (n === 1 ? [{ error: 'regions_unreadable', message: 'Regions could not be read.' }, 503] : undefined) } });
  const picker = await openPicker(page);
  await expect(picker).toContainText('This is not an empty list.');
  await expect(picker).not.toContainText('No named regions yet');
  await expect(picker.getByRole('button', { name: /^Use / })).toHaveCount(0);
  await expect(picker.getByRole('button', { name: 'Add region…' })).toHaveCount(0);
  const again = picker.getByRole('button', { name: /again|retry/i });
  await expect(again).toBeFocused();
  await sound(page, '[data-testid="territory-region-picker"]');
  await capture(page, 'picker-unreadable-1440-light');
  await again.press('Enter');
  await expect(picker.getByTestId('region-row-SAMPLE-NORTH')).toBeVisible();
});

test('L70 a refused region read names who can read it', async ({ page }) => {
  await install(page, { replies: { [`GET ${regionsPath}`]: () => [{ error: 'forbidden', message: 'Super Admin only.' }, 403] } });
  const picker = await openPicker(page);
  await expect(picker).toContainText('Access refused. Only a Super Admin can read named regions.');
  await expect(picker).not.toContainText('No named regions yet');
  await expect(picker.getByRole('button', { name: 'Add region…' })).toHaveCount(0);
});

test('L69 a region refused for its parent says so on the parent field', async ({ page }) => {
  const world = await install(page, {
    replies: { [`POST ${regionsPath}`]: () => [{ error: 'invalid_region', message: 'The region has fields to fix.', fields: { parent_region_id: 'must name another region' } }, 400] },
  });
  const picker = await openPicker(page);
  await picker.getByRole('button', { name: 'Add region…' }).click();
  const add = page.getByTestId('territory-add-region-sheet');
  await add.getByLabel('Name (required)').fill('Sample North');
  await add.getByLabel('Countries (required)').fill('CA');
  await add.getByLabel('Code (required)').fill('sample-north');
  const parent = add.getByLabel('Parent region (optional)');
  await parent.selectOption('SAMPLE-NORTH');
  await reasonIn(add).fill('Record a named synthetic territory');
  await add.getByRole('button', { name: 'Add region', exact: true }).click();
  await expect(parent).toBeFocused();
  await expect(parent).toHaveAttribute('aria-invalid', 'true');
  await expect(add).toContainText('must name another region');
  await sound(page, '[data-testid="territory-add-region-sheet"]');
  expect(sentTo(world, regionsPath)).toHaveLength(1);
});
