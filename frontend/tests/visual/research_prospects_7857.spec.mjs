/**
 * D7857 (#7857, boards RCN-01 to RCN-03 with RCN-07 to RCN-10) — partnership prospects in a real browser.
 *
 * First the journey on the real Worker (`server.ts`), as the founder `_research_index_seed.ts` signs in: the
 * company (`_research_prospects_seed.ts`) is tracked from its profile by keyboard, the answer to the first save is lost
 * on the way back, the second press meets the prospect the first one made, and the list, the detail and a
 * reload show that one prospect. Then its state, close and reopen, and the fund directory without the action.
 *
 * Then the boards at 1440, 768 and 390, light and dark, with every `/api/` read answered here by bracketed
 * samples: the sheet, the list, the detail and the failed reads, zero serious or critical axe violations, no
 * page wider than its window, and 44px targets on a phone.
 *
 * Screenshots are written only when `D7857_SHOTS` names a folder; they are not baselines and are never committed.
 *
 *   npm run build                                                   (repo root)
 *   cd frontend && npx playwright test -c tests/visual/playwright.config.mjs research_prospects_7857
 */
import AxeBuilder from '@axe-core/playwright';
import { test, expect } from '@playwright/test';
import { ADMIN } from './_approvals.mjs';
import { manifest, prepare } from './_editor.mjs';

const SHOTS = process.env.D7857_SHOTS || '';
const TRACK = 'button-track-prospect';
/** The shell scrolls inside itself, so a whole page is photographed in a tall window, then the window is put back. */
const shot = async (page, name, whole = true) => {
  if (!SHOTS) return;
  const size = page.viewportSize();
  if (whole) await page.setViewportSize({ width: size.width, height: 2600 });
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
  if (whole) await page.setViewportSize(size);
};
const fits = (page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

test.describe('on the real Worker', () => {
  test('track from a profile, lose the answer, try again: one prospect, in the list and after a reload', async ({ page, request }) => {
    await prepare(page, request);
    const { researchIndex: who, researchProspects } = await manifest(request);
    await page.addInitScript(({ token, user }) => { localStorage.setItem('token', token); localStorage.setItem('user', JSON.stringify(user)); }, who);
    const auth = { Authorization: `Bearer ${who.token}` };
    const mine = async () => (await request.get('/api/research/partnership-prospects', { headers: auth })).json();
    expect((await mine()).total).toBe(0);

    let posts = 0;
    await page.route('**/api/research/partnership-prospects', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      posts += 1;
      if (posts > 1) return route.fallback();
      await route.fetch(); // the Worker keeps it; the answer never reaches the page
      return route.abort('connectionreset');
    });
    await page.goto(`/research/companies/company/${researchProspects.company}`);
    const button = page.getByTestId(TRACK);
    await button.focus();
    await page.keyboard.press('Enter');
    const sheet = page.getByTestId('track-prospect');
    await sheet.getByTestId('prospect-objective-integration').focus();
    await page.keyboard.press('Space');
    await sheet.getByTestId('prospect-next').fill('[Read their published notes]');
    await sheet.getByTestId('prospect-due-on').fill('2026-10-28');
    await sheet.getByTestId('prospect-rationale').fill('[A private reason]');
    await sheet.getByTestId('prospect-track-save').click();
    const alert = sheet.getByTestId('prospect-save-failure');
    await expect(alert).toBeFocused();
    await expect(alert).toContainText('Trying again makes no second prospect.');
    await expect(sheet.getByTestId('prospect-next')).toHaveValue('[Read their published notes]');
    await alert.getByRole('button', { name: 'Try again' }).click();
    await expect(sheet.getByTestId('prospect-existing')).toContainText('You already track');
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(button).toBeFocused();
    const kept = await mine();
    expect([posts, kept.total, kept.items[0].next_action]).toEqual([2, 1, '[Read their published notes]']);

    // Another objective is a second prospect, and the button names it with focus back on it.
    await page.keyboard.press('Enter');
    await sheet.getByTestId('prospect-objective-referral').check();
    await sheet.getByTestId('prospect-track-save').click();
    await expect(page.getByTestId('prospect-tracked')).toContainText('Tracked · Referral');
    await expect(button).toBeFocused();

    await page.goto('/research/prospects');
    await expect(page.getByTestId('prospects-count')).toContainText('2 open prospects, of 2 you track.');
    await page.getByTestId(`prospect-row-${kept.items[0].uid}`).getByTestId('prospect-link').click();
    for (let i = 0; i < 2; i += 1) {
      await expect(page.getByTestId('partnership-prospect')).toContainText('[Read their published notes]');
      await expect(page.getByTestId('partnership-prospect')).toContainText('[A private reason]');
      await expect(page.getByTestId('prospect-state-card')).toContainText('Proposed');
      await expect(page.getByTestId('prospect-overlap')).toContainText('Overlap not assessed.');
      await expect(page.getByTestId('prospect-company-source')).toBeVisible();
      await expect(page.getByTestId('prospect-criteria')).toContainText('Needs research');
      if (!i) await page.reload();
    }
    expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))).not.toContain('A private reason');

    // The Worker refuses a state without what it needs; then it is saved, closed and reopened.
    await page.getByTestId('prospect-state-open').click();
    const state = page.getByTestId('prospect-state');
    await state.getByTestId('prospect-state-publicly_reported').check();
    await state.getByTestId('prospect-state-url').fill('https://news.example/pilot');
    await state.getByTestId('prospect-sheet-save').click();
    await expect(state.getByTestId('prospect-save-failure')).toContainText('The state stays Proposed');
    await state.getByTestId('prospect-state-passage').fill('[Both will run a joint pilot]');
    await state.getByTestId('prospect-sheet-save').click();
    await expect(page.getByTestId('prospect-said')).toHaveText('Partnership state saved: Publicly reported.');
    await expect(page.getByTestId('prospect-state-open')).toBeFocused();
    await expect(page.getByTestId('prospect-state-basis')).toContainText('Added by you, not checked');
    const status = page.getByTestId('prospect-status-action');
    await status.click();
    await page.getByTestId('prospect-close').getByTestId('prospect-sheet-save').click();
    await expect(status).toHaveText('Reopen');
    await expect(status).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(status).toHaveText('Close prospect');

    // Unsaved words ask before the page is left; staying keeps them.
    await page.getByTestId('prospect-notes-open').click();
    await page.getByTestId('prospect-edit-notes').fill('[unsaved]');
    page.once('dialog', (d) => d.dismiss());
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('prospect-edit-notes')).toHaveValue('[unsaved]');
    page.once('dialog', (d) => d.accept());
    await page.goBack();

    await page.goto('/research/funds');
    await expect(page.locator('main, #root').first()).toContainText('Funds');
    await expect(page.getByTestId(TRACK)).toHaveCount(0);
    await page.goto('/research/prospects/not-a-prospect');
    await expect(page.getByTestId('prospect-not-found')).toBeVisible();
  });
});

// ------------------------------------------------------------------ the boards, on samples

const NOW = new Date('2026-11-21T09:40:00Z');
const company = (uid, name, over = {}) => ({ uid, saved_name: name, current_name: name, renamed: false, state: 'listed', state_label: 'Listed', ...over });
const P = (uid, co, objective, objective_label, over = {}) => ({
  uid, company: co, venture_id: 7, objective, objective_label, objective_other: null, partnership_state: 'proposed', partnership_state_label: 'Proposed',
  partnership_state_basis: { url: null, passage: null, note: null, supplied_by: null, checked: false }, links: [], rationale: null, rationale_withheld: false, notes: null, notes_withheld: false,
  status: 'open', status_label: 'Open', closed_on: null, next_action: null, next_action_due: null, version: 1, created_at: '2026-11-19T09:00:00.000Z', updated_at: '2026-11-19T09:00:00.000Z', ...over,
});
const HALDEN = P('p-h', company('co-h', '[Halden Grid]'), 'integration', 'Integration', {
  next_action: 'Read their published API notes', next_action_due: '2026-11-28', rationale: 'Their storage controllers could feed our [load forecast]. Worth an integration test before the [Q1] pilot.',
  notes: '[Sofie Dahl] mentioned an open telemetry API at [Grid Forum A].', links: [{ id: 3, url: 'https://news-site-a.example/grid', label: '[Grid Forum A] programme', added_on: '2026-11-20', supplied_by: 'member', fetched: false }],
});
const ITEMS = [
  HALDEN,
  P('p-k', company('co-k', '[Kestrel Robotics]'), 'distribution', 'Distribution', { partnership_state: 'publicly_reported', partnership_state_label: 'Publicly reported', next_action: 'Ask [Ola Berg] who runs channel sales', next_action_due: '2026-11-18' }),
  P('p-b', company('co-b', '[Brightline Logistics]', { current_name: '[Brightline Freight]', renamed: true }), 'referral', 'Referral', { partnership_state: 'privately_confirmed', partnership_state_label: 'Privately confirmed', next_action: 'Send the referral terms draft', next_action_due: '2026-12-04' }),
  P('p-t', company('co-t', '[Tessel Foundry]', { state: 'held' }), 'manufacturing_or_supply', 'Manufacturing or supply', { next_action: 'Check their contract-manufacturing terms' }),
  P('p-q', company('co-q', '[Quarry AI]'), 'co_marketing', 'Co-marketing'),
  P('p-w', company('co-w', '[Withdrawn Works]', { state: 'withdrawn', current_name: null }), 'referral', 'Referral', { status: 'closed', status_label: 'Closed', closed_on: '2026-11-12' }),
];
const LABELS = { integration: 'Integration', distribution: 'Distribution', referral: 'Referral', implementation: 'Implementation', service_delivery: 'Service delivery', manufacturing_or_supply: 'Manufacturing or supply', co_marketing: 'Co-marketing', other: 'Other' };
const VOCABULARY = { objectives: Object.entries(LABELS).map(([key, label]) => ({ key, label })), partnership_states: [['proposed', 'Proposed'], ['publicly_reported', 'Publicly reported'], ['privately_confirmed', 'Privately confirmed']].map(([key, label]) => ({ key, label })) };
const fact = (key, value, publisher, published_at, retrieved_at) => ({ key, value, source: { url: `https://${key}.example/page`, publisher }, published_at, retrieved_at });
const FIELDS = [
  { field: 'integration_listing', label: 'Integration listing', status: 'supported', evidence: [fact('a', '[Publishes developer documentation]', '[haldengrid.example · Developers page]', null, '2026-11-09')] },
  { field: 'customer_segment', label: 'Customer segment', status: 'supported', evidence: [fact('b', '[Sells to grid operators]', '[Register A] annual filing', '2026-06-30', '2026-11-03')] },
  { field: 'partner_programme', label: 'Partner programme', status: 'needs_research', evidence: [] },
  { field: 'contact_path', label: 'Contact or application path', status: 'needs_research', evidence: [] },
];
const DETAIL = {
  prospect: HALDEN,
  partner_discovery: { state: 'read', label: 'Partner discovery', status: 'needs_research', status_label: 'Needs research', supported: FIELDS.slice(0, 2).map(({ field, label }) => ({ field, label })), unknown: FIELDS.slice(2).map(({ field, label }) => ({ field, label, status_label: 'Not recorded' })) },
  overlap: { state: 'possible_overlap', label: 'Possible competitive overlap', matches: [{ analysis_id: 'a1', analysis_title: '[Grid storage, Region A]', role: 'competitor', matched_by: 'website', matched_by_label: 'matched by website' }] },
};

async function open(page, request, path, { viewport, dark = false, fail = false } = {}) {
  const { researchIndex } = await prepare(page, request);
  // The company's record is the Worker's own answer for the seeded company.
  const record = await (await request.get('/api/research/company-directory/co-h', { headers: { Authorization: `Bearer ${researchIndex.token}` } })).json();
  await page.setViewportSize(viewport);
  await page.clock.setFixedTime(NOW);
  const theme = dark ? 'dark' : 'light';
  await page.emulateMedia({ colorScheme: theme });
  await page.addInitScript(([u, t]) => { localStorage.setItem('user', JSON.stringify(u)); localStorage.setItem('axal_appearance_v1', JSON.stringify({ theme: t })); }, [ADMIN, theme]);
  await page.route((u) => u.hostname === '127.0.0.1' && u.pathname.startsWith('/api/'), (route) => {
    const p = new URL(route.request().url()).pathname;
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    if (p === '/api/auth/me') return json(ADMIN);
    if (p === '/api/settings/appearance') return json({ theme });
    if (p === '/api/research/partnership-prospects/vocabulary') return json(VOCABULARY);
    if (p.startsWith('/api/research/partnership-prospects') && fail) return json({ error: 'partnership_prospects_unreadable', detail: 'x' }, 503);
    if (p === '/api/research/partnership-prospects') return json({ items: ITEMS, total: ITEMS.length, next_offset: null });
    if (p === '/api/research/partnership-prospects/p-h') return json(DETAIL);
    if (p.endsWith('/completeness')) return json({ jobs: { partner_discovery: { fields: FIELDS } } });
    if (p === '/api/research/company-directory/co-h') return json(record);
    if (p === '/api/projects') return json([{ id: 7, name: '[Northwind Labs]' }]);
    return json({ items: [], total: 0 });
  });
  await page.goto(path);
}
async function axe(page, include) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).include(include).analyze();
  expect(r.violations.filter((v) => ['serious', 'critical'].includes(v.impact)).map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' | ')}`)).toEqual([]);
}
/** Every button, link that stands alone, field and radio row is at least 44px tall on a phone. */
const small = (page, root) => page.locator(root).evaluate((el) => [...el.querySelectorAll('button, select, textarea, input:not([type=radio]), label:has(input[type=radio])')]
  .filter((n) => n.offsetParent && n.getBoundingClientRect().height < 43.5).map((n) => n.dataset.testid || n.textContent.trim()));

for (const [w, viewport] of [['1440', { width: 1440, height: 1000 }], ['768', { width: 768, height: 1024 }], ['390', { width: 390, height: 844 }]]) {
  for (const dark of [false, true]) {
    const tag = `${w}-${dark ? 'dark' : 'light'}`;
    test(`RCN-02 ${tag}: the list, overdue first`, async ({ page, request }) => {
      await open(page, request, '/research/prospects', { viewport, dark });
      await expect(page.getByTestId('prospects-count')).toContainText('5 open prospects, of 6 you track.');
      await expect(page.locator('[data-testid^="prospect-row-"]').first()).toContainText('Overdue by 3 days');
      await expect(page.getByTestId(w === '1440' ? 'prospects-table' : 'prospects-cards')).toBeVisible();
      await axe(page, '[data-testid="partnership-prospects"]');
      expect(await fits(page)).toBe(true);
      if (w === '390') expect(await small(page, '[data-testid="partnership-prospects"]')).toEqual([]);
      await shot(page, `RCN02-${tag}`);
      await page.getByTestId('prospects-status-closed').check({ force: true });
      await expect(page.getByTestId('prospect-row-p-w')).toContainText('Withdrawn');
    });

    test(`RCN-03 ${tag}: one prospect, its state sheet and focus back`, async ({ page, request }) => {
      await open(page, request, '/research/prospects/p-h', { viewport, dark });
      const body = page.getByTestId('partnership-prospect');
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('[Halden Grid] · Integration');
      if (w === '390') {
        await expect(page.getByTestId('prospect-next-bar')).toContainText('Next: Read their published API notes');
        await shot(page, `RCN03-folded-${tag}`, false);
        for (const id of ['prospect-state-card-toggle', 'prospect-criteria-toggle']) await page.getByTestId(id).click();
      }
      await expect(page.getByTestId('prospect-supported')).toContainText('Retrieved 9 Nov 2026');
      await axe(page, '[data-testid="partnership-prospect"]');
      expect(await fits(page)).toBe(true);
      if (w === '390') expect(await small(page, '[data-testid="partnership-prospect"]')).toEqual([]);
      await shot(page, `RCN03-${tag}`);
      const change = body.getByTestId('prospect-state-open');
      await change.focus();
      await page.keyboard.press('Enter');
      const sheet = page.getByTestId('prospect-state');
      await sheet.getByTestId('prospect-state-publicly_reported').check();
      await axe(page, '[data-testid="prospect-state"]');
      if (w === '390') expect(await small(page, '[data-testid="prospect-state"]')).toEqual([]);
      await shot(page, `RCN03B-${tag}`, false);
      page.once('dialog', (d) => d.accept());
      await page.keyboard.press('Escape');
      await expect(sheet).toHaveCount(0);
      await expect(change).toBeFocused();
    });

    test(`RCN-01 ${tag}: the Track sheet from the profile`, async ({ page, request }) => {
      await open(page, request, '/research/companies/company/co-h', { viewport, dark });
      await expect(page.getByTestId('research-actions-company')).toContainText('CompareTrack as partnership prospect');
      await page.getByTestId(TRACK).click();
      const sheet = page.getByTestId('track-prospect');
      await sheet.getByTestId('prospect-objective-other').check();
      await sheet.getByTestId('prospect-track-save').click();
      await expect(sheet.getByTestId('prospect-problem')).toBeVisible();
      await expect(sheet.getByTestId('prospect-objective-other-text')).toBeFocused();
      await axe(page, '[data-testid="track-prospect"]');
      if (w === '390') expect(await small(page, '[data-testid="track-prospect"]')).toEqual([]);
      await shot(page, `RCN01S-${tag}`, false);
    });

    test(`RCN-07 ${tag}: a failed read is never an empty list`, async ({ page, request }) => {
      await open(page, request, '/research/prospects', { viewport, dark, fail: true });
      await expect(page.getByTestId('prospects-unavailable')).toContainText('This is not an empty list.');
      await expect(page.getByTestId('prospects-empty')).toHaveCount(0);
      await expect(page.getByTestId('prospects-find')).toBeVisible();
      await axe(page, '[data-testid="partnership-prospects"]');
      await shot(page, `RCN07-${tag}`, false);
    });
  }
}
