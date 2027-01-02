/**
 * #11177: HQ's formation cases by name, in the built SPA at 1440 and 390, light and dark: the queue, the filings board
 * and a case's directors and owners. Each keeps the reference and the partner's number beside the names, tells a name
 * that is not recorded from one that could not be read, and never scrolls sideways. Every read is answered here in the
 * Worker's own shape; every name is made up, and one is long on purpose.
 */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';

test.setTimeout(60_000);
test.afterEach(async ({ page }) => { if (!page.isClosed()) await page.unrouteAll({ behavior: 'ignoreErrors' }); });

const USER = { id: 7, role: 'admin', is_super_admin: 1, name: 'Sample Admin', email: 'admin@example.invalid', email_verified: true, is_active: true };
const LONG = 'Northern Orchard and Riverside Instruments Holdings (International) Limited';
const clocks = { clocks_from: '2026-12-01', clocks_complete: true, days: { founder: 2, hq: 1, partner: 5, counsel: 0, registry: 3 }, bands: { founder: 'new', hq: 'new', partner: 'aging', counsel: 'new', registry: 'aging' } };
const row = (uid, over = {}) => ({ uid, legacy: false, track: 'v2', intent: 'new_company', route: 'simple', stage: 'submitted', stage_index: 9, waiting_on: 'registry', on_hold: false, form_key: 'uk_ltd', country: 'GB', partner_id: 12,
  project_name: 'Sample Project', company_name: LONG, partner_name: 'Sample Formation Firm', partner_offer_returned: false, assigned: true, mine: true, closed: false, close_reason: null, age_days: 14, age_band: 'late', stage_age_days: 3, stage_age_band: 'aging', clocks,
  created_at: '2026-12-01 09:00:00', updated_at: '2026-12-10 09:00:00', ...over });
const filing = { uid: 'f1', kind: 'incorporation', authority_name: 'Sample Registry', submitted_by_party: 'partner', reference: 'REF-1', submitted_on: '2026-12-10', state: 'submitted', decided_on: null, attempt: 1, days_since_submitted: 3 };
const VIEWS = Object.fromEntries(['all', 'unassigned', 'waiting_on_hq', 'screening_review', 'partner_late', 'with_registry', 'registry_question', 'waiting_on_founder', 'closing'].map((v) => [v, 2]));
const QUEUE = { view: 'all', filters: {}, total: 2, limit: 25, offset: 0, views: VIEWS, truncated: false, read_cap: 2000, names_unreadable: ['project'], read_at: '2026-12-13T10:00:00Z',
  items: [row('fc_sample_one', { project_name: null }), row('fc_sample_two', { project_name: null, company_name: null, partner_name: null })] };
const BOARD = { state: null, total: 1, names_unreadable: [], read_at: QUEUE.read_at, by_state: { prepared: [], queried: [], accepted: [], rejected: [], withdrawn: [], submitted: [{ ...filing, ...row('x'), uid: 'f1', state: 'submitted', case_uid: 'fc_sample_one' }] } };
const CASE = {
  case: { ...row('fc_sample_one'), project_id: 3, company_id: 4, structure_gate: null, catalogue_version_id: 3, revision: 6, hold_reason: null }, access: 'full', names_unreadable: [], screenings: [], stages: [], filings: [filing], requests: [], documents: [],
  people: [{ role: 'founder', user_id: 30, name: 'Sample Founder', email: 'founder@example.invalid' }], fee_lines: { catalogue: [], order: null }, timeline: [], choice: null, read_at: QUEUE.read_at,
  participants: [
    { uid: 'p1', name: 'Sample Director', is_entity: false, roles: ['beneficial_owner', 'director', 'shareholder'], ownership_bps: 6667, verification_state: 'verified', consent_to_act_at: '2026-12-09 10:00:00' },
    { uid: 'p2', name: LONG, is_entity: true, roles: ['shareholder'], ownership_bps: 0, verification_state: 'unverified', consent_to_act_at: null },
  ],
};
const json = (body) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });

for (const width of [1440, 390]) for (const theme of ['light', 'dark']) {
  const tag = `${width}-${theme}`;
  test(`formation cases are named at ${tag}`, async ({ page, request }, info) => {
    await prepare(page, request);
    await page.setViewportSize({ width, height: 1000 });
    await page.addInitScript((u) => { try { localStorage.setItem('user', JSON.stringify(u)); } catch { /* storage off */ } }, USER);
    await page.route((u) => u.hostname === '127.0.0.1' && u.pathname.startsWith('/api/'), (r) => {
      const path = new URL(r.request().url()).pathname;
      if (path === '/api/auth/me') return r.fulfill(json(USER));
      if (path === '/api/settings/appearance') return r.fulfill(json({ theme }));
      if (path === '/api/onboarding/checklist') return r.fulfill(json({ meta: { tour_seen_at: '2026-11-01 09:00:00' } }));
      if (path.startsWith('/api/formation/catalogue')) return r.fulfill(json({ version: { version: 3 }, forms: [{ key: 'uk_ltd', label: 'Private limited company', jurisdiction: { country: 'GB' } }] }));
      if (path === '/api/admin/formation/filings') return r.fulfill(json(BOARD));
      if (path === '/api/admin/formation/cases') return r.fulfill(json(QUEUE));
      return r.fulfill(json(path.startsWith('/api/admin/formation/cases/') ? CASE : {}));
    });
    const check = async (name, testId) => {
      if (theme === 'dark') await expect(page.locator('html')).toHaveClass(/dark/);
      const { violations } = await new AxeBuilder({ page }).include(`[data-testid="${testId}"]`).analyze();
      await page.screenshot({ path: info.outputPath(`${name}-${tag}.png`), fullPage: true });
      expect.soft(violations.flatMap((v) => v.nodes.map((n) => `${v.id}: ${n.target}`)), name).toEqual([]);
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name}: no sideways scroll`).toBe(true);
    };

    await page.goto('/admin/formation');
    const one = page.getByTestId('formation-row-fc_sample_one'), two = page.getByTestId('formation-row-fc_sample_two');
    await expect(one).toContainText(LONG, { timeout: 30_000 });
    for (const words of ['fc_sample_one', 'Project name unavailable', 'Sample Formation Firm', 'Partner #12']) await expect(one).toContainText(words);
    for (const words of ['Company name not recorded', 'Firm name not recorded']) await expect(two).toContainText(words);
    await check('queue', 'formation-queue');

    await page.goto('/admin/formation/filings');
    await expect(page.getByTestId('formation-filing-f1')).toContainText('Sample Formation Firm', { timeout: 30_000 });
    await check('board', 'formation-board');

    await page.goto('/admin/formation/cases/fc_sample_one');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(LONG, { timeout: 30_000 });
    await page.getByTestId('formation-case-tab-people').click();
    const p1 = page.getByTestId('formation-participant-p1'), p2 = page.getByTestId('formation-participant-p2');
    for (const words of ['Sample Director', 'Beneficial owner, director, shareholder', '66.67%', 'Verified', '9 Dec 2026']) await expect(p1).toContainText(words);
    for (const words of ['Entity', '0%', 'Not verified', 'No consent recorded']) await expect(p2).toContainText(words);
    await check('people', 'formation-panel-people');
  });
}
