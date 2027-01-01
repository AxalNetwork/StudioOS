/** D10647 parts 3 to 5 (#10647): the round review on the war-room, its checklist and its review, at desktop, 390 and dark, from the built page. */
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { prepare } from './_editor.mjs';

const SHOTS = process.env.ROUND_SHOTS;
const money = (minor, investors, latest_on = null) => ({ minor, investors, amount_not_recorded: 0, latest_on });
const line = (currency, o) => ({ currency, indicated: money(0, 0), signed: { ...money(0, 0), from_check_minor: 0 }, received: money(0, 0), status_not_recorded: money(0, 0), withdrawn: money(0, 0), ...o });
const terms = { target_minor: 300000000, currency: 'USD', period_start: '2027-01-04', period_end: '2027-06-30', close_on: '2027-06-30', price_per_share_micros: 1200000, pool_top_up_shares: 800000,
  milestones: [{ key: 'a', label: 'Three paying pilots', evidence: 'Signed pilot agreements', due_on: '2027-03-15' }, { key: 'b', label: 'Hire two engineers', evidence: 'Hiring plan', due_on: null }], required_evidence: [{ key: 'e', label: 'Board consent' }] };
const gap = (uid, o) => ({ uid, about: 'other', holds_up: 'The close', instrument_uid: null, term: null, due_on: null, version: 1, carried: false, evidence: null, assignee: null, state: 'open', reason: null, ...o });
const FAY = { user_id: 1, name: 'Synthetic Fay' }, CID = { user_id: 2, name: 'Synthetic Cid' };
const gaps = [gap('g1', { label: 'Synthetic SAFE valuation cap', holds_up: 'A dilution figure', about: 'instrument', instrument_uid: 's2', term: 'cap', assignee: { ...FAY, can_reach: true }, due_on: '2026-12-20' }),
  gap('g2', { label: 'Go-to-market hiring plan', holds_up: 'The go-to-market line' }), gap('g3', { label: 'Board consent for the pool', state: 'done', assignee: { ...FAY, can_reach: true }, evidence: { ref: 'data_room_files:71', state: 'attached' } })];
const holder = (name, type, pct) => ({ holder: name, type, shares: 1000, pct });
const rev = { uid: 'r3', revision: 3, state: 'draft', latest: true, review: { state: null, seq: 0, at: null, uid: null, reviewer: null, verdict: null }, issued_at: null, returned_from: null, made_by: FAY, made_at: '2026-10-16T14:20:00Z', terms, terms_state: 'ok', terms_reason: null, changed: ['pool'] };
const view = () => ({
  today: '2026-10-20', round: { uid: 'r', name: 'Synthetic Seed', close_date: null }, round_reason: null, revisions_not_listed: 0, viewer: { owner: true, reason: null },
  issued: { state: 'none', reason: 'No revision is the investor view yet. Nothing on this page is shown to an investor.' },
  revisions: [rev, { ...rev, uid: 'r2', revision: 2, state: 'superseded', latest: false, terms: { ...terms, pool_top_up_shares: 500000 } }],
  scenarios: { state: 'ok', items: [{ uid: 'low', name: 'Synthetic lower valuation' }], more: false },
  latest: {
    ...rev, reviewers: { state: 'ok', items: [CID], reason: null }, people: { state: 'ok', items: [FAY, CID] }, gaps: { state: 'ok', items: structuredClone(gaps), counts: {} },
    uses: { state: 'recorded', reason: null, currency: 'USD', as_of: null, horizon_months: 18, lines: [{ key: 'product', label: 'Product and engineering', minor: 165000000 }, { key: 'gtm', label: 'Go-to-market', minor: 90000000 }, { key: 'ops', label: 'Operations', minor: 45000000 }], total_minor: 300000000, target_minor: 300000000, difference_minor: 0 },
    cash: { state: 'recorded', reason: null, ledgers: [], opening: { ledger: 'x', currency: 'USD', as_of: '2026-08-31', unrestricted_minor: 42000000, stale: true }, after_plan_minor: 42000000, after_plan_reason: null },
    commitments: { state: 'recorded', reason: null, covers: 'Every commitment recorded for this venture, whichever round it was made in.', received_reason: null, withdrawn_reason: null,
      currencies: [line('EUR', { indicated: money(20000000, 1, '2026-10-10') }), line('USD', { indicated: money(120000000, 2, '2026-10-02'), signed: { ...money(150000000, 2, '2026-10-06'), from_check_minor: 0 }, received: money(75000000, 2, '2026-10-12'), withdrawn: money(30000000, 1, '2026-10-11') })] },
    instruments: { state: 'ok', items: [{ instrument_uid: 's2', name: 'Synthetic Angel', kind: 'safe', terms: [{ term: 'cap', label: 'Valuation cap', state: 'not_recorded', none: false, value: null }], blocking: [{ instrument_uid: 's2', name: 'Synthetic Angel', term: 'cap', state: 'not_recorded', sentence: 'Valuation cap is not recorded.' }] }] },
    ownership: { state: 'ok', currency: 'USD', before: { state: 'recorded', reason: null, instruments_outstanding: 1, figures: { fully_diluted_shares: 10000000, holders: [holder('Synthetic Fay', 'common', 44), holder('Synthetic Cid', 'common', 36), holder('Synthetic Angel One', 'common', 10), holder('Pool', 'option_pool', 10)], founders: { pct: 80, reason: null }, pool_pct: 10 } },
      after: { state: 'not_definitive', reason: 'Terms are missing, so there is no dilution figure and no range.', figures: null, missing: [{ instrument_uid: 's2', name: 'Synthetic Angel', term: 'cap', state: 'not_recorded', sentence: 'Valuation cap is not recorded.' }] } },
  },
});

const figures = (price, fd, founders, seed, pool) => ({ fully_diluted_shares: fd, holders: [holder('Synthetic Fay', 'common', founders / 2), holder('Synthetic Cid', 'common', founders / 2), holder('Pool', 'option_pool', pool), holder('This round Investors', 'preferred', seed)], founders: { pct: founders, reason: null }, pool_pct: pool, price_per_share_micros: price, pre_money_minor: price * 1000, new_money_minor: 300000000, new_shares: 2500000, new_investors_pct: seed, pool_top_up_shares: 800000, converted: [] });
const compared = (b) => {
  const x = figures(1200000, 13925000, 57.45, 17.95, 12.93), y = figures(1000000, 14425000, 55.46, 20.8, 12.48), back = b.startsWith('return:');
  const off = { state: 'not_definitive', reason: 'Terms are missing, so there is no dilution figure and no range.', figures: null, missing: [{ instrument_uid: 's2', name: 'Synthetic Angel', term: 'cap', state: 'not_recorded', sentence: 'Valuation cap is not recorded.' }] };
  return { currency: 'USD', today: { state: 'recorded', reason: null, instruments_outstanding: 1, figures: view().latest.ownership.before.figures },
    a: { ref: 'revision:r3', name: 'r3', state: 'definitive', reason: null, missing: [], figures: x }, b: back ? { ref: b, name: 'r4', changed: ['pool'], ...off } : { ref: b, name: 'Synthetic lower valuation', state: 'definitive', reason: null, missing: [], figures: y, as_revision: { state: 'definitive', reason: null, missing: [], same: false, figures: { ...y, founders: { pct: 55.61, reason: null }, pre_money_minor: 940000000 } } },
    difference: back ? null : { pre_money_minor: -200000000, price_per_share_micros: -200000, new_money_minor: 0, new_shares: 500000, pool_top_up_shares: 0, fully_diluted_shares: 500000, new_investors_pct: 2.85, pool_pct: -0.45, founders_pct: -1.99, holders: y.holders.map((h, i) => ({ holder: h.holder, type: h.type, shares: 1, pct: h.pct - x.holders[i].pct })) }, difference_reason: back ? 'One side is not definitive, so there is no difference to show.' : null };
};

// Part 5: r2 is the investor view, r3 is with its reviewer, and `viewer` is who looks.
const packet = (revision, pool, after) => ({ revision, terms: { ...terms, pool_top_up_shares: pool }, founders_before_pct: 80, after, after_reason: after ? null : 'Terms are missing.', missing: after ? [] : [{ key: 's2 cap', name: 'Synthetic Angel', sentence: 'Valuation cap is not recorded.' }], horizon_months: 18, gaps: { total: 3, open: after ? [] : [{ label: 'Synthetic SAFE valuation cap', holds_up: 'A dilution figure' }, { label: 'Go-to-market hiring plan', holds_up: 'The go-to-market line' }] } });
const inReview = (mine) => { const v = structuredClone(view()), review = { state: 'in_review', seq: 1, at: '2026-10-17T09:05:00Z', uid: 'q3', reviewer: CID, verdict: null, mine, moved: false, packet: packet(3, 800000, null) };
  v.issued = { state: 'issued', uid: 'r2', revision: 2, issued_at: '2026-10-10T09:00:00Z', issued_by: FAY, review: { reviewer: CID, verdict: { verdict: 'accepted', reason: null, at: '2026-10-09T09:00:00Z' } }, packet: packet(2, 500000, { founders_pct: 58.72, pool_pct: 11, new_investors_pct: 18.35, fully_diluted_shares: 13625000 }), packet_reason: null, reason: 'r2 is the investor view. It is a record in StudioOS: nobody is sent it, and no investor page shows it.' };
  Object.assign(v.latest, { state: 'in_review', review }); Object.assign(v.revisions[0], { state: 'in_review', review }); v.revisions[1].state = 'issued'; v.viewer = mine ? { owner: false, reason: 'Only the venture’s owner changes the round. You can read every revision and its figures.' } : { owner: true, reason: null }; return v; };

for (const [mode, width, dark] of [['desktop', 1440, false], ['phone', 390, false], ['dark', 1440, true], ['phone dark', 390, true]]) test(`round review, ${mode}`, async ({ page, request }) => {
  const m = await prepare(page, request, { as: 'security' });
  const user = { ...m.security.user, role: 'founder', is_superadmin: false, kyc_status: 'approved' };
  await page.addInitScript((u) => { localStorage.setItem('user', JSON.stringify(u)); localStorage.setItem('viewMode', 'founder'); }, user);
  await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light', reducedMotion: 'reduce' });
  await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
  let now = view(); const writes = [];
  await page.route('**/api/**', async (route) => {
    const req = route.request(), path = new URL(req.url()).pathname;
    if (path === '/api/auth/me') return route.fulfill({ json: user });
    if (path === '/api/onboarding/progress') return route.fulfill({ json: { flow: 'founder', completed_at: '2026-10-01' } });
    if (path === '/api/settings/appearance') return route.fulfill({ json: { theme: dark ? 'dark' : 'light' } });
    if (path === '/api/projects') return route.fulfill({ json: [{ id: 3, uid: 'p3', name: 'Synthetic Venture' }] });
    if (path === '/api/contacts/raise-round') return route.fulfill({ json: { round: { name: 'Synthetic Seed', currency: 'USD', target_amount: 3000000 }, raised: 100000 } });
    if (path === '/api/round-revisions/3/compare') { const b = new URL(req.url()).searchParams.get('b'); return route.fulfill({ json: compared(b) }); }
    if (path === '/api/round-revisions/3/revisions/r3/review') { writes.push(req.postDataJSON()); now = inReview(false); return route.fulfill({ json: { state: 'saved', uid: 'r3', review: 'in_review', seq: 1, told: true } }); }
    if (path === '/api/round-revisions/3') return route.fulfill({ json: now });
    if (path === '/api/round-revisions/3/gaps/g2') {
      const body = req.postDataJSON(); writes.push(body);
      Object.assign(now.latest.gaps.items[1], { assignee: { ...CID, can_reach: true }, due_on: body.due_on, version: 2 });
      return route.fulfill({ json: { state: 'saved', uid: 'g2', version: 2 } });
    }
    return route.fulfill({ json: { items: [], documents: [], views: [] } });
  });
  await page.goto('/raise/status?project_id=3');
  const t = (id) => page.getByTestId(id);
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
  const shot = async (name) => {
    if (!SHOTS) return;
    const size = page.viewportSize(), whole = ['war-room', 'readiness', 'compare', 'history', 'in-review', 'reviewer'].includes(name);
    if (whole) await page.setViewportSize({ width, height: 3400 });
    await (whole ? page.locator('.fr-status-review') : page).screenshot({ path: `${SHOTS}/${mode.replace(' ', '-')}-${name}.png` });
    if (whole) await page.setViewportSize(size);
  };
  const clean = async (at) => expect((await new AxeBuilder({ page }).include(at).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([]);

  await expect(t('rrv-bar')).toContainText('changing the option pool top-up from 500,000 to 800,000');
  await expect(t('rrv-own-missing')).toContainText('Valuation cap is not recorded');
  await expect(page.locator('h1')).toHaveCount(1);
  // One set of totals: the older strip counts another way.
  await expect(page.locator('.fr-status-stat-strip')).toHaveCount(0);
  expect(await fits()).toBe(true); await clean('.fr-status-review'); await shot('war-room');

  await t('rrv-assign-owners').click();
  await expect(page).toHaveURL(/view=readiness/);
  await expect(page.getByRole('heading', { name: 'Readiness for r3' })).toBeFocused();
  expect(await fits()).toBe(true); await clean('.fr-status-review'); await shot('readiness');
  await t('rrv-owner-g2').click();
  await expect(t('rrv-person-1')).toBeFocused();
  if (width === 390) for (const id of ['rrv-assign-go', 'rrv-due']) expect((await t(id).boundingBox()).height).toBeGreaterThanOrEqual(44);
  await t('rrv-person-2').check(); await t('rrv-due').fill('2027-01-12'); await clean('[data-testid="rrv-assign"]'); await shot('assign');
  await t('rrv-assign-go').click();
  await expect(t('rrv-readiness-said')).toHaveText('Synthetic Cid owns Go-to-market hiring plan, due 12 Jan 2027. Readiness: 2 open of 3, none unassigned.');
  await expect(t('rrv-owner-g2')).toBeFocused();
  expect(writes).toEqual([{ assignee_user_id: 2, due_on: '2027-01-12', expected_version: 1 }]);

  await page.goBack(); await expect(t('rrv-bar')).toBeVisible();
  await t('rrv-edit').click(); await expect(t('rrv-goal-sheet')).toContainText('Change the terms: r4');
  await clean('[data-testid="rrv-goal-sheet"]'); await shot('goal');
  await page.keyboard.press('Escape'); await expect(t('rrv-edit')).toBeFocused();

  // Part 4: an instrument's terms, two scenarios side by side, and the return dialog.
  const tall = async (...ids) => { if (width === 390) for (const id of ids) expect((await t(id).boundingBox()).height).toBeGreaterThanOrEqual(44); };
  await t('rrv-terms-s2').click(); await expect(t('rrv-term-cap')).toContainText('Not recorded'); await t('rrv-say-cap').selectOption('none');
  await tall('rrv-say-cap', 'rrv-terms-save'); expect(await fits()).toBe(true); await clean('[data-testid="rrv-terms"]'); await shot('terms');
  await page.keyboard.press('Escape'); await expect(t('rrv-terms-s2')).toBeFocused();
  await t('rrv-compare-open').click(); await expect(page).toHaveURL(/view=compare/); await expect(page.getByRole('heading', { name: 'Compare two scenarios' })).toBeFocused();
  await expect(t('rrv-compare-table')).toContainText('−$0.20'); await t('rrv-pick-b').check(); await expect(t('rrv-pick-differs')).toContainText('founders at 55.61%, not 55.46%'); await expect(t('rrv-send-pick')).toHaveText('Send Synthetic lower valuation for review as r4');
  await tall('rrv-side-a', 'rrv-send-pick'); expect(await fits()).toBe(true); await clean('.fr-status-review'); await shot('compare');
  await t('rrv-open-history').click(); await expect(page.getByRole('heading', { name: 'Round revisions' })).toBeFocused(); expect(await fits()).toBe(true); await clean('.fr-status-review'); await shot('history');
  await tall('rrv-return-2', 'rrv-compare-2'); await t('rrv-return-2').click(); await expect(t('rrv-return-table')).toContainText('500,000 · changed'); await expect(t('rrv-return-gaps')).toHaveCount(0);
  await clean('[data-testid="rrv-return-sheet"]'); await shot('return'); await page.keyboard.press('Escape'); await expect(t('rrv-return-2')).toBeFocused();

  // Part 5: send it to a reviewer, the investor view beside it, and the reviewer's own page.
  await t('rrv-back').click(); await t('rrv-send').click(); await expect(t('rrv-reviewer')).toHaveValue('2'); await tall('rrv-reviewer', 'rrv-send-go'); expect(await fits()).toBe(true); await clean('[data-testid="rrv-send-sheet"]'); await shot('send');
  await t('rrv-send-go').click(); await expect(t('rrv-said')).toHaveText('r3 is sent to Synthetic Cid. No revision is the investor view yet.'); expect(writes.at(-1)).toEqual({ state: 'in_review', reviewer_user_id: 2, expected_seq: 0 });
  await expect(t('rrv-sent-facts')).toContainText('800,000 shares'); await expect(t('rrv-replace')).toHaveAttribute('aria-disabled', 'true'); await t('rrv-replace').focus(); await expect(t('rrv-replace')).toBeFocused();
  await tall('rrv-replace', 'rrv-change-sent'); expect(await fits()).toBe(true); await clean('.fr-status-review'); await shot('in-review');
  now = inReview(true); await page.reload(); await expect(t('rrv-decide')).toBeVisible(); await t('rrv-say-returned').check(); await t('rrv-reason').fill('Explain the larger pool.'); await expect(t('rrv-decide-go')).toHaveText('Return r3');
  await tall('rrv-reason', 'rrv-decide-go'); expect(await fits()).toBe(true); await clean('.fr-status-review'); await shot('reviewer');
});
