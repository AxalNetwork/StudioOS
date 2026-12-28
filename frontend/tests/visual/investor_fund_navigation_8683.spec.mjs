/**
 * D8683 part 3 (#8683, canvas "Investor LP and Own Fund Navigation"): the
 * investor's two fund rows and the pages they open, on the built SPA with
 * synthetic Worker answers and no external call. Expanded, collapsed, the
 * phone menu, both themes, keyboard, refused reads and an administrator's
 * preview.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { CONSENT_VERSION } from '../../src/lib/cookieConsent.js';

const AXAL = '/spinout-lab/investor-workspace';
const LP_FUND = { id: 1, name: 'Axal Fund I (synthetic)', status: 'active', relationship: 'lp', can_manage: false };
const OWN_FUND = { id: 2, name: 'Own Fund I (synthetic)', status: 'active', relationship: 'gp', can_manage: true, committed_cents: 100000000, called_cents: 0, lp_count: 0 };
const evidence = process.env.FUND_NAV_EVIDENCE_DIR;
if (evidence) mkdirSync(evidence, { recursive: true });

async function install(page, { theme = 'light', funds = [], seat = false, application = null, tier = 'institutional', role = 'investor', collapsed = false } = {}) {
  const user = { id: 8683, role, name: 'Synthetic Investor', email: 'investor@example.test', kyc_status: 'approved', is_active: true, licences: ['investor'], investor_tier: tier, investor_subscription_status: 'active' };
  const state = { funds, reads: [] };
  await page.addInitScript(({ u, version, color, narrow }) => {
    localStorage.setItem('token', 'synthetic-8683');
    localStorage.setItem('user', JSON.stringify(u));
    if (u.role === 'admin') localStorage.setItem('viewMode', 'investor');
    localStorage.setItem('sidebar_collapsed', JSON.stringify(narrow));
    localStorage.setItem('axal_appearance_v1', JSON.stringify({ theme: color }));
    localStorage.setItem('axal_cookie_consent_v1', JSON.stringify({ version, decided: true, updatedAt: '2026-12-01T00:00:00Z', categories: { essential: true } }));
  }, { u: user, version: CONSENT_VERSION, color: theme, narrow: collapsed });
  await page.route((url) => url.hostname !== '127.0.0.1', (route) => route.abort('blockedbyclient'));
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const json = (data, code = 200) => route.fulfill({ status: code, contentType: 'application/json', body: JSON.stringify(data) });
    state.reads.push(path);
    if (path === '/api/auth/me' || path === '/api/me') return json(user);
    if (path === '/api/settings/appearance') return json({ theme });
    if (path === '/api/onboarding/progress') return json({ completed_at: '2026-12-01T00:00:00Z' });
    if (path === '/api/funds' || path === '/api/funds/' || path === '/api/funds/analytics') {
      if (state.funds === 'refused') return json({ error: 'unavailable' }, 500);
      const items = path === '/api/funds/analytics' ? state.funds.filter((f) => f.can_manage) : state.funds;
      return json({ items, total: items.length });
    }
    if (path === '/api/funds/lp-portal') return json(seat
      ? { lp_holdings: [{ id: 9, fund_id: 1, fund_name: LP_FUND.name, fund_slug: 'spinout-fund-i', commitment: 250000, lpa_signed: true }], performance: [{ lp_id: 9, fund_id: 1, fund_name: LP_FUND.name, commitment: 250000, called: 0, distributions: 0, lpa_signed: true }], capital_calls: [], unlinked_commitment: false }
      : { lp_holdings: [], performance: [], capital_calls: [], unlinked_commitment: false });
    if (path === '/api/spinout-lab/lp-application') return json({ ok: true, application });
    return json({});
  });
  return state;
}

const BOTH = { funds: [LP_FUND, OWN_FUND], seat: true };
const row = (page, which) => page.getByTestId(`fund-row-${which}`);
const tag = (page, which) => row(page, which).getByTestId('fund-row-tag');
const capture = async (page, name) => { if (evidence) await page.screenshot({ path: join(evidence, `${name}.png`) }); };
async function axe(page, scope) {
  const { violations } = await new AxeBuilder({ page }).include(scope).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join('; ')}`)).toEqual([]);
}
async function noSidewaysScroll(page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

for (const theme of ['light', 'dark']) {
  test(`expanded at 1440 ${theme}: both rows, their tooltips, and each page's heading`, async ({ page }) => {
    await install(page, { ...BOTH, theme });
    await page.goto(AXAL);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(tag(page, 'axal-lp')).toHaveText('LP');
    await expect(tag(page, 'own-fund')).toHaveText('GP');
    await expect(row(page, 'axal-lp')).toHaveAccessibleName('Axal VC Fund LP');
    await expect(row(page, 'axal-lp')).toHaveAccessibleDescription(`Your LP seat in ${LP_FUND.name}.`);
    await expect(row(page, 'axal-lp')).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('heading', { level: 1, name: 'Axal VC Fund' })).toBeFocused();
    await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toContainText('Axal VC Fund');
    await expect(page.getByTestId('fund-ownership')).toHaveText(/^Axal VC runs this fund\. This page is your relationship with it as an LP:/);
    await axe(page, 'aside');
    await axe(page, '.investor-head');
    await capture(page, `axal-1440-${theme}`);

    // Hover opens the sub-line, the pointer can move onto it, and Escape closes it.
    await row(page, 'own-fund').hover();
    const tip = page.getByRole('tooltip');
    await expect(tip).toContainText(`${OWN_FUND.name}. You run it for your LPs.`);
    await tip.hover();
    await expect(tip).toBeVisible();
    await capture(page, `tooltip-1440-${theme}`);
    await page.keyboard.press('Escape');
    await expect(tip).toHaveCount(0);

    // The cross line opens My fund, which says whose fund it is and points back.
    await page.getByTestId('fund-cross-line').getByRole('link').click();
    await expect(page).toHaveURL(/\/funds$/);
    await expect(page.getByRole('heading', { level: 1, name: 'My fund' })).toBeFocused();
    await expect(page.getByText('The fund you run as GP of record, for your own LPs', { exact: false })).toBeVisible();
    await expect(row(page, 'own-fund')).toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId('fund-cross-line').getByRole('link')).toHaveAttribute('href', AXAL);
    await axe(page, '.i6-header');
    await capture(page, `own-1440-${theme}`);

    // A zone's crumb goes back to My fund, and Back returns to the zone.
    await page.goto('/funds/lps');
    await page.getByTestId('fund-crumb').getByRole('link', { name: 'My fund' }).click();
    await expect(page).toHaveURL(/\/funds$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/funds\/lps$/);
  });

  test(`phone menu at 390 ${theme}: the sub-line is on the row, and a tap closes the menu onto the page`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await install(page, { ...BOTH, theme });
    await page.goto('/funds');
    await expect(page.getByRole('heading', { level: 1, name: 'My fund' })).toBeVisible();
    await noSidewaysScroll(page);
    await capture(page, `own-390-${theme}`);
    await page.getByRole('button', { name: /open (workspace )?menu/i }).first().click();
    const menu = page.getByRole('dialog', { name: 'Workspace menu' });
    await expect(menu).toBeVisible();
    await row(page, 'own-fund').scrollIntoViewIfNeeded();
    for (const which of ['axal-lp', 'own-fund']) {
      await expect(row(page, which).getByTestId('fund-row-sub')).toBeVisible();
      expect((await row(page, which).boundingBox()).height).toBeGreaterThanOrEqual(44);
    }
    await axe(page, 'aside');
    await capture(page, `menu-390-${theme}`);
    await row(page, 'axal-lp').click();
    await expect(menu).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1, name: 'Axal VC Fund' })).toBeFocused();
    await noSidewaysScroll(page);
    await capture(page, `axal-390-${theme}`);
  });
}

test('collapsed: short words, corner glyphs, and the full label in the description and on keyboard focus', async ({ page }) => {
  await install(page, { ...BOTH, collapsed: true });
  await page.goto(AXAL);
  await expect(row(page, 'axal-lp')).toHaveAccessibleName('Axal LP');
  await expect(row(page, 'axal-lp')).toHaveAccessibleDescription(`Axal VC Fund, LP. Your LP seat in ${LP_FUND.name}.`);
  await expect(row(page, 'own-fund').getByTestId('fund-row-corner')).toBeVisible();
  await row(page, 'axal-lp').focus();
  await page.keyboard.press('Tab');
  await expect(row(page, 'own-fund')).toBeFocused();
  await expect(page.getByRole('tooltip')).toContainText('My fund · GP');
  await axe(page, 'aside');
  await capture(page, 'collapsed-1440-light');
});

test('below the add-on, My fund is a link to its one locked page, which points an LP back to their seat', async ({ page }) => {
  await install(page, { funds: [LP_FUND], seat: true, tier: 'free' });
  await page.goto(AXAL);
  await expect(tag(page, 'own-fund')).toHaveText('Institutional');
  await expect(page.getByTestId('fund-cross-line')).toHaveCount(0);
  await row(page, 'own-fund').click();
  await expect(page).toHaveURL(/\/funds$/);
  await expect(page.getByRole('heading', { level: 1, name: 'My fund is part of the Institutional add-on' })).toBeFocused();
  await expect(page.getByTestId('fund-cross-line').getByRole('link')).toHaveAttribute('href', AXAL);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await axe(page, '[data-testid="investor-fund-locked"]');
  await capture(page, 'locked-1440-light');
});

test('signing the LPA on the page moves the row and the heading with it', async ({ page }) => {
  await install(page, { funds: [LP_FUND], tier: 'free' });
  let signed = false;
  const seat = () => ({ fund_id: 1, fund_name: LP_FUND.name, fund_slug: 'spinout-fund-i', commitment: 0, lpa_signed: signed });
  await page.route('**/api/funds/lp-portal**', (route) => route.fulfill({ json: { lp_holdings: [{ id: 9, ...seat() }], performance: [{ lp_id: 9, called: 0, distributions: 0, ...seat() }], capital_calls: [], distributions: [], unlinked_commitment: false } }));
  await page.route('**/api/funds/lps/9/sign-lpa', (route) => { signed = true; return route.fulfill({ json: { ok: true, lp: {} } }); });
  await page.goto(AXAL);
  await expect(tag(page, 'axal-lp')).toHaveText('Applied');
  await expect(page.getByTestId('fund-ownership')).toContainText('not signed yet');
  await page.getByTestId('button-sign-lpa-9').click();
  await expect(tag(page, 'axal-lp')).toHaveText('LP');
  await expect(page.getByTestId('fund-ownership')).toContainText('your relationship with it as an LP');
});

test('a visitor with the add-on and no fund gets no tag, and no cross line claims a relationship', async ({ page }) => {
  await install(page, {});
  await page.goto('/funds');
  await expect(row(page, 'own-fund')).toHaveAccessibleDescription('Run your own fund. No fund recorded yet.');
  await expect(row(page, 'axal-lp')).toHaveAccessibleDescription('Axal’s own fund. You are not an LP in it.');
  await expect(page.getByTestId('fund-row-tag')).toHaveCount(0);
  await expect(page.getByText('No fund recorded yet', { exact: true })).toBeVisible();
  await expect(page.getByTestId('fund-cross-line')).toHaveCount(0);
  await capture(page, 'no-fund-1440-light');
});

test('a refused read is Unavailable on both rows and the page, and Retry recovers', async ({ page }) => {
  const state = await install(page, { funds: 'refused' });
  await page.goto('/funds');
  await expect(tag(page, 'axal-lp')).toHaveText('Unavailable');
  await expect(tag(page, 'own-fund')).toHaveText('Unavailable');
  await expect(page.getByText('This is not a claim that you run no fund.', { exact: false })).toBeVisible();
  await expect(page.getByText('No fund recorded yet', { exact: true })).toHaveCount(0);
  await capture(page, 'refused-1440-light');
  state.funds = [OWN_FUND];
  await page.locator('.i6-error').getByRole('button').click();
  await expect(page.getByTestId('select-active-fund')).toHaveValue(String(OWN_FUND.id));
  await expect(tag(page, 'own-fund')).toHaveText('GP');
});

test('an administrator previewing an investor sees no standing', async ({ page }) => {
  await install(page, { ...BOTH, role: 'admin' });
  await page.goto('/studio');
  await expect(row(page, 'axal-lp')).toHaveAccessibleDescription('Axal’s own fund. Standing withheld in preview.');
  await expect(page.getByTestId('fund-row-tag')).toHaveCount(0);
});
