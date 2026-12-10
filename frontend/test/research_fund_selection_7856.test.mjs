/**
 * D7856 (#7856, canvas RCF05–RCF08B) — the fund directory's selection and its one bulk save against #7845's
 * contract. Invented records only; the API is a stub, so no request leaves the test.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/research_fund_selection_7856.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { renderedText } from './_renderedText.mjs';
import { codeOnly } from './_codeOnly.mjs';

const sel = await import('../src/pages/research/fundSelectionRead.js');
const ui = await import('../src/pages/research/FundSelection.jsx');
const dir = await import('../src/pages/research/fundDirectoryRead.js');
const { FundDirectoryView } = await import('../src/pages/research/FundDirectory.jsx');
const src = (p) => codeOnly(readFileSync(resolve(process.cwd(), p), 'utf8'));

const fund = (n) => ({ uid: `fund-dir-${String(n).padStart(4, '0')}`, name: `[Fund ${n}]` });
const picksOf = (...ns) => ns.map((n) => ({ ...fund(n), page: 1 }));
const ids = (() => { let i = 0; return () => `fixed-id-${++i}`; })();

test('the cap is #7845\'s 50, stated before anything is ticked, and a 51st tick changes nothing', () => {
  assert.equal(sel.FUND_SELECTION_MAX, 50);
  assert.match(sel.LIMIT_LINE, /up to 50 at a time/);
  let picks = [];
  for (let n = 1; n <= 50; n += 1) picks = sel.togglePick(picks, fund(n), Math.ceil(n / 25)).picks;
  assert.equal(picks.length, 50);
  const over = sel.togglePick(picks, fund(51), 3);
  assert.equal(over.refused, 'full');
  assert.equal(over.picks, picks);
  // Unticking at the cap still applies.
  assert.equal(sel.togglePick(picks, fund(7), 1).picks.length, 49);
  const hint = renderedText(renderToStaticMarkup(React.createElement(ui.FundSelectionHint)));
  assert.match(hint, /Tick records to save them together · Save to shortlist takes up to 50 at a time\. Each row keeps its own Save\./);
});

test('the selection is kept across pages: counts say how many are on this page and on others', () => {
  let picks = [];
  picks = sel.togglePick(picks, fund(1), 1).picks;
  picks = sel.togglePick(picks, fund(2), 1).picks;
  picks = sel.togglePick(picks, fund(30), 2).picks;
  assert.deepEqual(sel.selectionCounts(picks, [fund(30).uid, fund(31).uid]), { count: 3, onPage: 1, elsewhere: 2 });
  assert.deepEqual(picks.map((p) => p.page), [1, 1, 2]);
  assert.deepEqual(sel.removePicks(picks, [fund(2).uid]).map((p) => p.uid), [fund(1).uid, fund(30).uid]);
});

test('one selection keeps one request id; a changed selection gets a new one', () => {
  const a = sel.requestFor(null, picksOf(1, 2), ids);
  assert.match(a.id, sel.REQUEST_ID_RE);
  assert.equal(sel.requestFor(a, picksOf(2, 1), ids), a, 'the same records in another order are the same request');
  const b = sel.requestFor(a, picksOf(1, 2, 3), ids);
  assert.notEqual(b.id, a.id);
  assert.match(sel.newRequestId(), sel.REQUEST_ID_RE);
  assert.ok(sel.newRequestId().length <= 64);
});

test('Save is refused with a visible reason when nothing is ticked or the shortlist has not answered', () => {
  assert.deepEqual(sel.saveGate([], 'ok', false), { can: false, why: 'Select at least one record to save. Up to 50 at a time.' });
  assert.equal(sel.saveGate(picksOf(1), 'loading', false).can, false);
  assert.match(sel.saveGate(picksOf(1), 'unreadable', false).why, /could not be read/);
  assert.equal(sel.saveGate(picksOf(1), 'ok', true).can, false);
  assert.equal(sel.saveGate(picksOf(1), 'ok', false).can, true);
});

function stubApi(answers) {
  const calls = [];
  const next = (kind, arg) => {
    calls.push([kind, arg]);
    const a = answers.shift();
    if (a instanceof Error) return Promise.reject(a);
    return Promise.resolve(a);
  };
  return { calls, save: (body) => next('save', body), getSave: (id) => next('get', id) };
}
const refusal = (status, code, data = {}) => Object.assign(new Error(code), { status, code, data });

test('a save sends every catalogue id with the request id, and a success clears the request', async () => {
  const api = stubApi([{ state: 'saved', request_id: 'x', repeat: false,
    saved: [{ id: 11, uid: 'fund-own-1', name: '[Fund 1]', state: 'saved' }],
    already_saved: [{ id: 12, uid: 'fund-own-2', name: '[Fund 2]', state: 'already_saved' }] }]);
  const r = await sel.runSave(api, picksOf(1, 2), null, ids);
  assert.deepEqual(api.calls[0][1].catalogue_ids, [fund(1).uid, fund(2).uid]);
  assert.match(api.calls[0][1].request_id, sel.REQUEST_ID_RE);
  assert.equal(r.outcome.kind, 'saved');
  assert.equal(r.outcome.saved.length, 1);
  assert.equal(r.outcome.already.length, 1);
  assert.equal(r.request, null);
  const text = renderedText(renderToStaticMarkup(React.createElement(MemoryRouter, null,
    React.createElement(ui.FundSelectionOutcome, { outcome: { ...r.outcome, count: 2, remaining: 2 } }))));
  assert.match(text, /Saved 1 to your shortlist · 1 already saved\./);
  assert.match(text, /\[Fund 1\] ?Saved/);
  assert.match(text, /\[Fund 2\] ?Already saved/);
  assert.match(text, /Open My funds →/);
});

test('an unknown outcome keeps the id; Check save status asks about that same id', async () => {
  const api = stubApi([refusal(503, 'save_outcome_unknown'), { state: 'not_found', request_id: 'x' }, refusal(503, 'save_outcome_unknown')]);
  const first = await sel.runSave(api, picksOf(1, 2), null, ids);
  assert.equal(first.outcome.kind, 'unknown');
  const id = first.request.id;
  const text = renderedText(renderToStaticMarkup(React.createElement(MemoryRouter, null,
    React.createElement(ui.FundSelectionOutcome, { outcome: { ...first.outcome, count: 2, remaining: 2 } }))));
  assert.match(text, /Check save status/);
  assert.doesNotMatch(text, /Try again/, 'an unknown outcome is checked, never blindly resent');
  const checked = await sel.runCheck(api, picksOf(1, 2), first.request);
  assert.deepEqual(api.calls[1], ['get', id]);
  assert.equal(checked.outcome.kind, 'failed');
  const again = await sel.runSave(api, picksOf(2, 1), checked.request, ids);
  assert.equal(api.calls[2][1].request_id, id, 'Try again for the same selection resends the same id');
  assert.equal(again.request.id, id);
});

test('a check that finds the save commits it; a check that fails leaves it unknown', async () => {
  const api = stubApi([{ state: 'saved', saved: [{ id: 1, uid: 'u', name: '[Fund 1]', state: 'saved' }], already_saved: [] }, new Error('offline')]);
  const req = { key: 'k', id: 'fixed-id-check' };
  assert.equal((await sel.runCheck(api, picksOf(1), req)).outcome.kind, 'saved');
  const failed = await sel.runCheck(api, picksOf(1), req);
  assert.equal(failed.outcome.kind, 'unknown');
  assert.equal(failed.request, req);
});

test('a withdrawn record saves nothing, names the record and its list, and offers to remove it and save again', async () => {
  const api = stubApi([refusal(410, 'source_withdrawn', { withdrawals: [{ ids: [fund(2).uid], removed: { title: '[List B]' } }] })]);
  const r = await sel.runSave(api, picksOf(1, 2, 3), null, ids);
  assert.equal(r.outcome.kind, 'withdrawn');
  assert.deepEqual(sel.removableOf(r.outcome), [fund(2).uid]);
  const copy = ui.outcomeCopy({ ...r.outcome, count: 3 });
  assert.equal(copy.title, 'Nothing was saved. [Fund 2] was withdrawn from the list “[List B]”.');
  assert.equal(copy.body, 'Your selection of 3 is kept.');
  assert.equal(copy.remove, 'Remove it and save again');
  const text = renderedText(renderToStaticMarkup(React.createElement(MemoryRouter, null,
    React.createElement(ui.FundSelectionOutcome, { outcome: { ...r.outcome, count: 3, remaining: 2 } }))));
  assert.match(text, /Remove it and save again/);
});

test('every other refusal saves nothing and keeps the selection', async () => {
  const cases = [
    [refusal(404, 'not_in_directory', { ids: [fund(1).uid] }), 'not_in_directory', /no longer holds \[Fund 1\]/],
    [refusal(409, 'record_kind_refused', { ids: [fund(1).uid] }), 'kind_refused', /\[Fund 1\] cannot be saved/],
    [refusal(503, 'save_failed', { rolled_back: true }), 'failed', /Not saved\. Nothing was added to your shortlist\./],
    [refusal(409, 'request_id_reused'), 'reused', /Not saved/],
  ];
  for (const [err, kind, words] of cases) {
    const r = await sel.runSave(stubApi([err]), picksOf(1, 2), null, ids);
    assert.equal(r.outcome.kind, kind);
    const copy = ui.outcomeCopy({ ...r.outcome, count: 2 });
    assert.match(copy.title, words);
    assert.match(copy.body, /Your selection of 2 is kept\./);
  }
  // A reused id is never sent again.
  assert.equal((await sel.runSave(stubApi([refusal(409, 'request_id_reused')]), picksOf(1), null, ids)).request, null);
});

test('the directory draws a tick per row and the bar only where the host passes a selection', () => {
  const data = { items: [fund(1), fund(2)], total: 60, limit: 25, offset: 25, sort: 'name', coverage: null, sources: [] };
  const selection = {
    picks: [{ ...fund(1), page: 2 }, { ...fund(40), page: 1 }], full: false, busy: false, outcome: null,
    gate: sel.saveGate([1, 2], 'ok', false), isPicked: (uid) => uid === fund(1).uid,
    toggle() {}, remove() {}, clear() {}, save() {}, retry() {}, check() {}, dismiss() {}, removeAndSave() {},
  };
  const render = (props) => renderToStaticMarkup(React.createElement(MemoryRouter, null, React.createElement(FundDirectoryView, {
    query: dir.EMPTY_QUERY, onQuery() {}, search: '', onSearch() {}, facets: null, selected: null, onSelect() {}, onClose() {},
    result: { loading: false, error: null, data }, ...props,
  })));
  const without = render({});
  assert.doesNotMatch(without, /fund-select-/);
  const html = render({ selection });
  assert.match(html, new RegExp(`data-testid="fund-select-${fund(1).uid}"[^>]*checked|checked=""[^>]*data-testid="fund-select-${fund(1).uid}"`));
  assert.match(html, /aria-label="Select \[Fund 2\]"/);
  const text = renderedText(html);
  assert.match(text, /2 selected · 1 on this page, 1 on other pages/);
  assert.match(text, /Save 2 to shortlist/);
  assert.match(text, /Kept across pages and filters · up to 50/);
  assert.match(text, /Review selection/);
});

test('at the cap an unticked box stays focusable, refuses and says why', () => {
  const html = renderToStaticMarkup(React.createElement(ui.SelectBox, { item: fund(51), picked: false, full: true, onToggle() {} }));
  assert.match(html, /aria-disabled="true"/);
  assert.match(html, /aria-describedby="fund-selection-full"/);
  assert.doesNotMatch(html, /\sdisabled=""/);
  const bar = renderedText(renderToStaticMarkup(React.createElement(ui.FundSelectionBar, {
    picks: picksOf(...Array.from({ length: 50 }, (_, i) => i + 1)), pageUids: [], gate: { can: true, why: null }, busy: false, full: true,
  })));
  assert.match(bar, /50 selected, the most one save takes/);
});

test('while saving, the bar says so and the save cannot be sent twice', () => {
  const html = renderToStaticMarkup(React.createElement(ui.FundSelectionBar, {
    picks: picksOf(1, 2, 3), pageUids: [], gate: sel.saveGate(picksOf(1, 2, 3), 'ok', true), busy: true, full: false,
  }));
  assert.match(renderedText(html), /Saving 3…/);
  assert.match(html, /data-testid="button-fund-selection-save"[^>]*aria-disabled="true"|aria-disabled="true"[^>]*data-testid="button-fund-selection-save"/);
});

test('the page holds no client of its own and FundsZone re-reads the shortlist after a bulk save', () => {
  const selection = src('frontend/src/pages/research/FundSelection.jsx');
  assert.match(selection, /researchFundShortlistApi/);
  assert.doesNotMatch(selection, /fetch\(/);
  assert.match(src('frontend/src/pages/research/FundsZone.jsx'), /onBulkSaved=\{load\}/);
});

/* ------------------------------------------------------------------------------------------------------------------
 * D7856 part 2 (RCF-04, RCF-04B): Organisation type and the manager mark, against D7844's answer. Invented answers.
 * ---------------------------------------------------------------------------------------------------------------- */

const ORG_FACET = [
  { value: 'venture_capital', label: 'Venture capital', count: 7 },
  { value: 'registered_investment_adviser', label: 'Registered investment adviser', count: 3 },
  { value: 'accelerator', label: 'Accelerator', count: 0 },
  { value: 'none', label: 'No organisation linked', count: 41 },
];
const orgData = (over = {}) => ({
  items: [fund(1)], total: 50, limit: 25, offset: 0, sort: 'name', coverage: null, sources: [],
  org_type: null, org_status: 'ok', facets: { org_type: ORG_FACET }, facets_unmapped: { org_type: 2 }, ...over,
});
const view = (props) => renderToStaticMarkup(React.createElement(MemoryRouter, null, React.createElement(FundDirectoryView, {
  query: dir.EMPTY_QUERY, onQuery() {}, search: '', onSearch() {}, facets: props.result?.data?.facets ?? null, selected: null,
  onSelect() {}, onClose() {}, result: { loading: false, error: null, data: orgData() }, ...props,
})));

test('part 2: Organisation type lists the answer\'s roles and counts, never one it counts at 0, labelled apart from Kind', () => {
  const o = dir.orgTypeState(orgData(), '');
  assert.equal(o.state, 'ok');
  assert.deepEqual(o.options.map((x) => [x.value, x.count]), [['venture_capital', 7], ['registered_investment_adviser', 3], ['none', 41]]);
  // An asked role the answer counts at 0 stays, so the control shows what is in force.
  assert.ok(dir.orgTypeState(orgData(), 'accelerator').options.some((x) => x.value === 'accelerator' && x.count === 0));
  const html = view({});
  const text = renderedText(html);
  assert.match(html, /<option value="venture_capital">Venture capital \(7\)<\/option>/);
  assert.match(html, /<option value="none">No organisation linked \(41\)<\/option>/);
  assert.doesNotMatch(html, /value="accelerator"/);
  assert.match(text, /Organisation type · who manages it/);
  assert.match(text, /Any organisation type/);
  assert.match(text, /not the record’s kind/);
  // The counts are the answer's: the 51 they add to is never printed, and nothing is summed in the module.
  assert.doesNotMatch(text, /\b51\b/);
  assert.doesNotMatch(src('frontend/src/pages/research/fundDirectoryRead.js').split('D7856 part 2 (#7856, board RCF-04')[1] || '', /reduce\(/);
});

test('part 2: unmapped coverage is the answer\'s facets_unmapped.org_type, said once, and absent at 0', () => {
  assert.equal(dir.orgTypeUnmappedLine(2), '2 records are linked to an organisation that records no role, so they count under no option.');
  assert.equal(dir.orgTypeUnmappedLine(1), '1 record is linked to an organisation that records no role, so it counts under no option.');
  assert.equal(dir.orgTypeUnmappedLine(0), null);
  assert.equal(dir.orgTypeUnmappedLine(null), null);
  assert.match(view({}), /data-testid="fd-org-type-unmapped"/);
  assert.doesNotMatch(view({ result: { loading: false, error: null, data: orgData({ facets_unmapped: { org_type: 0 } }) } }), /org-type-unmapped/);
});

test('part 2: org_status unavailable draws the control off with the answer\'s reason; an all-none answer is a reading', () => {
  const off = orgData({ org_status: 'unavailable', org_reason: 'Unavailable: the organisation store could not be read', facets: { org_type: null } });
  assert.deepEqual(dir.orgTypeState(off, ''), { state: 'unavailable', reason: 'Unavailable: the organisation store could not be read' });
  const html = view({ result: { loading: false, error: null, data: off } });
  assert.match(html, /data-testid="fd-org-type-unavailable"/);
  assert.match(html, /<select id="fd-org-type"[^>]*disabled=""/);
  assert.match(renderedText(html), /Unavailable: the organisation store could not be read/);
  assert.doesNotMatch(html, /fd-org-type-all-none/);
  // Scope B (D7844 until #10112): every row counts under none. A true answer, said, not the unavailable state.
  const allNone = orgData({ facets: { org_type: [...ORG_FACET.slice(0, 3).map((x) => ({ ...x, count: 0 })), { ...ORG_FACET[3], count: 50 }] }, facets_unmapped: { org_type: 0 } });
  const s = dir.orgTypeState(allNone, '');
  assert.equal(s.state, 'ok');
  assert.equal(s.allNone, true);
  assert.deepEqual(s.options.map((x) => x.value), ['none']);
  const h2 = view({ result: { loading: false, error: null, data: allNone } });
  assert.match(renderedText(h2), /No record here is linked to an organisation you can see yet/);
  assert.doesNotMatch(h2, /disabled=""[^>]*id="fd-org-type"|id="fd-org-type"[^>]*disabled=""/);
  // Unmapped rows mean some organisation is linked: not "all none".
  assert.equal(dir.orgTypeState(orgData({ facets: { org_type: allNone.facets.org_type }, facets_unmapped: { org_type: 3 } }), '').allNone, false);
  // An answer that says nothing of organisations, with none asked, draws no control.
  assert.deepEqual(dir.orgTypeState({ items: [], facets: {} }, ''), { state: 'absent' });
  assert.doesNotMatch(view({ result: { loading: false, error: null, data: { items: [], total: 0, facets: {} } } }), /fd-org-type/);
});

test('part 2: a 503 with org_type asked reads Unreadable with Try again, keeps the filter, and shows no rows', () => {
  let retried = 0;
  const html = view({ query: { ...dir.EMPTY_QUERY, org_type: 'venture_capital' }, result: { loading: false, error: 'The organisation store could not be read.', data: null }, onRetry: () => { retried += 1; } });
  const text = renderedText(html);
  assert.match(html, /data-testid="fund-directory-unreadable"/);
  assert.match(text, /Your filters are kept: Organisation type: Venture capital\./);
  assert.match(text, /Try again/);
  assert.doesNotMatch(html, /fund-select-|<tbody/);
});

test('part 2: org_type is sent, kept in the address, chipped, cleared alone, and survives Back to results', () => {
  const q = { ...dir.EMPTY_QUERY, org_type: 'venture_capital', stage: 'seed', invests_in: 'nordics', cheque: '500000', cheque_currency: 'EUR', kind: 'vehicle', offset: 25 };
  const params = dir.toParams(q);
  assert.equal(params.org_type, 'venture_capital');
  assert.deepEqual([params.stage, params.invests_in, params.cheque, params.cheque_currency, params.kind], ['seed', 'nordics', '500000', 'EUR', 'vehicle']);
  assert.equal('org_type' in dir.toParams(dir.EMPTY_QUERY), false, 'left out, not sent empty');
  const search = dir.searchFromQuery(q, 'view=directory');
  assert.equal(search.get('org_type'), 'venture_capital');
  assert.equal(search.get('view'), 'directory');
  const back = dir.queryFromSearch(search);
  assert.deepEqual({ ...back }, { ...q }, 'reload and Back to results restore every key, page included');
  assert.equal(dir.queryFromSearch(new URLSearchParams('org_type=Robert%27);')).org_type, '', 'not a role word: dropped');
  const facets = { org_type: ORG_FACET };
  const chips = dir.activeFilters(q, facets);
  assert.ok(chips.some((c) => c.key === 'org_type' && c.label === 'Organisation type: Venture capital'));
  assert.ok(chips.some((c) => c.key === 'kind'), 'Kind keeps its own chip');
  assert.equal(dir.activeFilters({ ...dir.EMPTY_QUERY, org_type: 'none' }, facets)[0].label, 'Organisation type: No organisation linked');
  // Clearing just this chip keeps every other criterion.
  const cleared = { ...q, ...dir.removeFilter('org_type') };
  assert.deepEqual({ ...cleared, org_type: 'venture_capital' }, q);
  assert.equal(cleared.org_type, '');
  // The restored line counts it among the filters.
  assert.match(dir.restoredLine(q, facets, { offset: 25, limit: 25, total: 60 }), /5 filters/, "stage, invests in, cheque (with its currency), kind and organisation type");
});

test('part 2: a link whose filters, with org_type, pass the return cap still says its filters were dropped', async () => {
  const { loginRedirectFor, FUNDS_FILTERS_DROPPED } = await import('../src/lib/pendingNext.js');
  const long = dir.searchFromQuery({ ...dir.EMPTY_QUERY, q: 'x'.repeat(120), stage: 'seed', invests_in: 'nordics', kind: 'vehicle', org_type: 'registered_investment_adviser' }, 'view=directory');
  const to = loginRedirectFor({ pathname: '/research/funds', search: `?${long}` });
  assert.ok(`?${long}`.length > 200);
  assert.match(decodeURIComponent(to), new RegExp(`${FUNDS_FILTERS_DROPPED}=1`));
  assert.doesNotMatch(decodeURIComponent(to), /org_type/);
  const short = loginRedirectFor({ pathname: '/research/funds', search: '?view=directory&org_type=venture_capital' });
  assert.match(decodeURIComponent(short), /org_type=venture_capital/);
});

const lentStage = { wording: '[Seed] and [Series A]', qualifier: null, terms: ['seed', 'series_a'], provenance: { source_name: '[Manager list]' }, stated_for: 'manager', manager_uid: 'fund-mgr-1' };
const ownStage = { wording: '[Pre-seed]', qualifier: null, terms: ['pre_seed'], provenance: { source_name: '[Vehicle list]' } };
const block = (statements, terms) => ({ status: terms.length ? 'stated' : 'not_recorded', terms, source_count: 1, statements });
const mandate = (stage, geography = { status: 'not_recorded', terms: { regions: [], countries: [] }, statements: [] }) => ({
  status: 'ok', stage, geography, cheque: { status: 'not_recorded', terms: [], statements: [] },
});

test('part 2: a statement lent by the manager reads "Stated for the manager", under the vehicle\'s own fact, never in its place', () => {
  // Own and lent on one block: the vehicle's own terms make its fact; the manager's follow, marked.
  const both = dir.mandateOf({ mandate: mandate(block([ownStage, lentStage], ['pre_seed', 'seed', 'series_a'])) }, { facets: {} });
  const stage = both.facts.filter((f) => f.label === 'Stage');
  assert.equal(stage.length, 2);
  assert.equal(stage[0].stated_for, undefined);
  assert.match(stage[0].text, /pre/i);
  assert.doesNotMatch(stage[0].text, /series/i, 'the manager\'s terms are not the vehicle\'s');
  assert.equal(stage[1].stated_for, 'manager');
  assert.equal(stage[1].manager_uid, 'fund-mgr-1');
  assert.match(stage[1].text, /seed/i);
  assert.equal(stage[1].provenance.source_name, '[Manager list]', 'the mark is bound to the served statement it marks');
  // Lent only: the vehicle's own fact is Not recorded, and the manager's follows.
  const lentOnly = dir.mandateOf({ mandate: mandate(block([lentStage], ['seed', 'series_a'])) }, { facets: {} });
  assert.equal(lentOnly.state, 'ok');
  assert.deepEqual(lentOnly.facts.filter((f) => f.label === 'Stage').map((f) => [f.state, f.stated_for ?? null]), [['not_recorded', null], ['stated', 'manager']]);
  // Nothing lent: exactly as before, no mark.
  const own = dir.mandateOf({ mandate: mandate(block([ownStage], ['pre_seed'])) }, { facets: {} });
  assert.ok(own.facts.every((f) => !f.stated_for));
  assert.deepEqual(dir.splitLent(block([ownStage], ['pre_seed']))[1], null);
  // Rendered: the mark is visible text on the row, after the own fact; Manager HQ keeps its own wording.
  const data = orgData({ items: [{ ...fund(1), mandate: mandate(block([ownStage, lentStage], ['pre_seed', 'seed', 'series_a'])) }] });
  const html = view({ result: { loading: false, error: null, data } });
  const text = renderedText(html);
  assert.match(text, /Stated for the manager/);
  assert.ok(text.indexOf('Stated for the manager') > text.indexOf('[Vehicle list]') || /fund-mandate-manager/.test(html));
  assert.match(text, /Manager HQ · where based/);
});

test('part 2: the manager mark in the source code: one place, no fit figure, no organisation counted in the browser', () => {
  const page = src('frontend/src/pages/research/FundDirectory.jsx');
  assert.equal((page.match(/Stated for the manager/g) || []).length, 1);
  assert.doesNotMatch(page + src('frontend/src/pages/research/fundDirectoryRead.js'), /\bfit (score|figure)\b/i);
  assert.match(page, /<OrgTypeField /);
});
