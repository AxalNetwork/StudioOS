/**
 * #10626 parts 3 and 4 (D10626-p3, D10626-p4, boards RMC-01 to RMC-07 and RMC-09): a study's market estimate as a founder at 1440 and 390, light and
 * dark: the list, the sheet, a changed scenario, the change form, a stale and a withdrawn source, and the peer drawer as a table and as a chart. Axe finds no
 * fault, nothing runs past the screen, and on a phone no control is under 44px. Every name and figure is made up.
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';
test.setTimeout(60_000);

const src = (label) => ({ label, url: null });
const term = (key, label, unit, value, more = {}) => ({ key, label, unit, percent: false, grain: 'account', geography: 'Region A', window: 'FY2026', source: src('Example registry'), read_on: '2026-09-02', rationale: 'Active firms with ten or more staff', values: [value, value, value], low: null, high: null, disputed: false, withdrawn_on: null, ...more });
const val = (value) => (value == null ? { kind: 'not_recorded', value: null } : { kind: 'value', value });
const none = { total: null, share_percent: null, source: null, read_on: null };
const make = (adoption, base, low, high, disputed) => ({
  inputs: { formula: 'product/1', periods: ['FY2024', 'FY2025', 'FY2026'], terms: [term('accounts', 'Accounts', 'accounts', '12400'), term('adoption', 'Adoption', '% of accounts', adoption, { percent: true, low: '12', high: '24', source: src('Example survey') }), term('revenue', 'Annual revenue per account', 'EUR per account per year', '1000', { window: 'FY2025', disputed })], top_down: [{ total: '19000000', share_percent: '10', source: src('Example report'), read_on: '2026-09-03' }, { total: '21000000', share_percent: '10', source: src('Example report'), read_on: '2026-09-03' }, none] },
  calculation: { formula: 'product/1', period: 'FY2026', base: val(base), sensitivity: { low, high, driven_by: 'adoption', by_term: [] }, warnings: [{ code: 'windows_differ', windows: ['FY2026', 'FY2025'] }], report_blocked_by: disputed ? [{ term: 'revenue', reason: 'disputed' }] : [],
    periods: [{ period: 'FY2024', bottom_up: val(base), top_down: val('1900000'), gap_percent: '17.5', within_range: null }, { period: 'FY2025', bottom_up: val(base), top_down: val('2100000'), gap_percent: '6.3', within_range: null }, { period: 'FY2026', bottom_up: val(base), top_down: val(null), gap_percent: null, within_range: null }] },
});
const CHANGE = { term: 'adoption', old: '18', value: '22', low: '12', high: '24', source: src('Example survey, 2026 edition'), read_on: '2026-10-02', rationale: 'Newer edition of the same survey.' };
const top = { estimate: { uid: 'e1', title: 'Example market in Region A', currency: 'EUR', unit: 'EUR per year' }, author: 'Example Analyst', created_at: '2026-09-04 10:00:00', input: { uid: 'i1', version: 1 }, reproduced: true, rows: [], fingerprint: '4f1c9a7be0d25a6b'.repeat(4) };
const S1 = { ...top, uid: 's1', number: 1, parent: null, change: null, ...make('18', '2232000', '1488000', '2976000', true) };
const S2 = { ...top, uid: 's2', number: 2, parent: { uid: 's1', number: 1 }, change: CHANGE, ...make('22', '2728000', '1488000', '2976000', false) };
// Part 4: S-3 rests on a data-room survey that was replaced (stale) and a filing whose room was closed (withdrawn).
const now = (state, o = {}) => ({ state, reason: null, withdrawn_on: null, cited: { version: 1, read_at: '2026-09-02T09:00:00Z' }, current: { version: 2, read_at: '2026-12-10T09:00:00Z' }, ...o });
const linkedTo = (t, uid, source_state) => ({ ...t, source: { ...t.source, library: { document_uid: uid, version: 1, data_room: true } }, source_state });
const plainSet = make('18', '2232000', '1488000', '2976000', false);
const [accounts, adoption, revenue] = plainSet.inputs.terms;
const S3 = { ...top, uid: 's3', number: 3, parent: null, change: null, ...plainSet,
  inputs: { ...plainSet.inputs, terms: [linkedTo(accounts, 'd2', now('current')), linkedTo(adoption, 'd1', now('stale')), linkedTo(revenue, 'd3', now('withdrawn', { reason: 'revoked', withdrawn_on: '2026-12-20', cited: null, current: null }))] },
  calculation: { ...plainSet.calculation, base: { kind: 'withdrawn', value: null }, sensitivity: null, report_blocked_by: [{ term: 'revenue', reason: 'withdrawn' }] } };
const DOCS = [{ uid: 'd1', title: 'Example survey.pdf', source: 'own', room: { project_name: 'Example', lost_at: null } }, { uid: 'd2', title: 'Example registry extract.pdf', source: 'own', room: null }];
const FACT = { vintage: '2026', region: 'Region A', basis: 'Basis A', currency: 'EUR', period: 'FY2025', scope: 'net' };
const peer = (name, value, result, differs = [], more = {}) => ({ name, value, ...FACT, pooled: false, disputed: result === 'disputed', source: src('Example filing'), read_on: '2026-09-05', result, differs, ...more });
const PEERS = { uid: 'b1', metric: 'Gross margin', unit: '%', terms: FACT, median: val('45'), excluded_by: { pooled: 1, vintage: 1, region: 0, basis: 0, currency: 0, period: 0, scope: 0, value: 0 }, counts: { tracked: 5, compared: 2, disputed: 1, excluded: 2 },
  peers: [peer('Example peer 1', '40', 'compared'), peer('Example peer 2', '50', 'compared'), peer('Example peer 3', '90', 'disputed'), peer('Example peer 4', '70', 'not_compared', ['vintage'], { vintage: '2023' }), peer('Example group', '60', 'not_compared', ['pooled'], { pooled: true })] };
const head = ({ uid, number, parent, change, input }) => ({ uid, number, parent, change, input });
const EST = { uid: 'e1', title: S1.estimate.title, currency: 'EUR', unit: 'EUR per year', created_at: S1.created_at, inputs: [{ uid: 'i1', version: 1, frozen_at: '2026-09-04 10:00:00' }], scenarios: [head(S1), head(S2), head(S3)], benchmarks: [{ uid: 'b1', metric: 'Gross margin', unit: '%', terms: FACT, median: PEERS.median, counts: PEERS.counts }] };
const BASE = '/research/projects/p1/study/size';
const API = '/api/research/projects/p1/study';

async function open(page, request, { width, theme, at }) {
  const m = await prepare(page, request);
  await page.setViewportSize({ width, height: 900 });
  await page.route('**/api/**', async (route) => {
    const p = new URL(route.request().url()).pathname, json = (body) => route.fulfill({ json: body });
    if (p === '/api/auth/me') return json({ ...m.user, role: 'founder' });
    if (p === '/api/onboarding/progress') return json({ flow: 'founder', completed_at: '2026-10-01' });
    if (p === '/api/settings/appearance') return json({ theme });
    if (p === '/api/research/projects/p1') return json({ item: { uid: 'p1', title: 'Example project', question: 'How large is it?', status: 'active' }, project: { uid: 'p1', title: 'Example project' } });
    if (p === API) return json({ study: { version: 1, product: 'Example product' }, segments: [], venture: null });
    if (p === `${API}/estimates`) return json({ estimates: [{ uid: 'e1', title: EST.title, currency: 'EUR', unit: 'EUR per year', scenarios: 2 }] });
    if (p === `${API}/estimates/e1`) return json({ estimate: EST });
    if (p === `${API}/estimates/e1/scenarios/s1`) return json({ scenario: S1 });
    if (p === `${API}/estimates/e1/scenarios/s2`) return json({ scenario: S2 });
    if (p === `${API}/estimates/e1/scenarios/s3`) return json({ scenario: S3 });
    if (p === '/api/research/documents') return json({ items: DOCS });
    if (p === `${API}/estimates/e1/benchmarks/b1`) return json({ benchmark: PEERS });
    return json({ items: [], events: [], proposals: [], companies: [], projects: [] });
  });
  await page.goto(at);
}
const SCREENS = [
  ['list', BASE, 'estimate-list'], ['sheet', `${BASE}?estimate=e1`, 'estimate-sheet', 'estimate-cross'], ['scenario', `${BASE}?estimate=e1&scenario=s2`, 'estimate-sheet', 'estimate-recipe'],
  ['change', `${BASE}?estimate=e1`, 'estimate-change', null, 'estimate-change-adoption'], ['new', BASE, 'estimate-new', null, 'estimate-new-open'], ['peers', `${BASE}?estimate=e1&peers=b1`, 'estimate-drawer', 'estimate-drawer-median'],
  ['sources', `${BASE}?estimate=e1&scenario=s3`, 'estimate-sheet', 'estimate-source-notices'], ['renew', `${BASE}?estimate=e1&scenario=s3`, 'estimate-change', 'estimate-change-doc', 'estimate-renew-adoption'],
];
for (const theme of ['light', 'dark']) for (const width of [1440, 390]) {
  test(`the market estimate at ${width}px, ${theme}`, async ({ page, request }, testInfo) => {
    for (const [name, at, id, waitFor, press] of SCREENS) {
      await open(page, request, { width, theme, at });
      if (press) await page.getByTestId(press).click();
      const el = page.getByTestId(id);
      await expect(el).toBeVisible();
      if (waitFor) await expect(page.getByTestId(waitFor)).toBeVisible();
      const look = async (shot) => {
        await page.screenshot({ path: testInfo.outputPath(`${shot}-${width}-${theme}.png`), fullPage: true });
        const axe = await new AxeBuilder({ page }).include(`[data-testid="${id}"]`).analyze();
        expect.soft(axe.violations.map((v) => `${shot} ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`)).toEqual([]);
        expect.soft(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), shot).toBeLessThanOrEqual(0);
        if (width < 768) for (const b of await el.locator('button:visible, a:visible').all()) {
          if (await b.evaluate((n) => n.tagName === 'A' && getComputedStyle(n).display === 'inline')) continue;
          expect.soft((await b.boundingBox()).height, `${shot}: ${await b.textContent()}`).toBeGreaterThanOrEqual(44);
        }
      };
      if (name === 'sources') await page.getByTestId('estimate-source-notices').scrollIntoViewIfNeeded();
      await look(name);
      if (name === 'peers') { await el.getByRole('button', { name: 'Chart' }).click(); await expect(page.getByTestId('peer-dots')).toBeVisible(); await look('peers-chart'); }
      if (name === 'sheet') { await page.getByTestId('estimate-cross').getByRole('button', { name: 'Chart' }).click(); await page.getByTestId('estimate-cross').scrollIntoViewIfNeeded(); await look('sheet-chart'); }
    }
  });
}
