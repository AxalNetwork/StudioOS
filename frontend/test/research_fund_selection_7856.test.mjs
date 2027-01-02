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
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { renderedText } from './_renderedText.mjs';
import { codeOnly } from './_codeOnly.mjs';
import { installDocument } from './_contracts_dom.mjs';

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
 * D7856 part 2 (RCF-04, RCF-04B): Organisation type and the manager mark, against D7844's answer for the caller's
 * own viewer (D10112). Invented answers. The Worker lists a role only when a row holds it, then `none`.
 * ---------------------------------------------------------------------------------------------------------------- */

const ORG_FACET = [
  { value: 'venture_capital', label: 'Venture capital', count: 7 },
  { value: 'registered_investment_adviser', label: 'Registered investment adviser', count: 3 },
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

test('part 2: Organisation type lists the answer\'s roles and counts, labelled apart from Kind, and adds nothing up', () => {
  const o = dir.orgTypeState(orgData(), '');
  assert.equal(o.state, 'ok');
  assert.deepEqual(o.options.map((x) => [x.value, x.count]), [['venture_capital', 7], ['registered_investment_adviser', 3], ['none', 41]]);
  // A role asked and not listed (no row holds it now) stays, with no count: the answer gave none, so 0 is not printed.
  assert.deepEqual(dir.orgTypeState(orgData(), 'accelerator').options.at(-1), { value: 'accelerator', label: 'Accelerator', count: null });
  assert.match(view({ query: { ...dir.EMPTY_QUERY, org_type: 'accelerator' } }), /<option value="accelerator" selected="">Accelerator<\/option>/);
  // A count the answer leaves out is no figure, never 0, and the option stays; a role counted at 0 is not offered.
  const odd = orgData({ facets: { org_type: [{ value: 'lender', label: 'Lender' }, { value: 'other', label: 'Other', count: 0 }, ORG_FACET.at(-1)] } });
  assert.deepEqual(dir.orgTypeState(odd, '').options.map((x) => [x.value, x.count]), [['lender', null], ['none', 41]]);
  // The words are the answer's label; without one, the value's own words, and `none` is never "None".
  assert.equal(dir.orgTypeWord('growth_private_equity', { org_type: [{ value: 'growth_private_equity', label: 'Growth and private equity', count: 1 }] }), 'Growth and private equity');
  assert.deepEqual([dir.orgTypeWord('growth_private_equity', null), dir.orgTypeWord('none', null)], ['Growth private equity', 'No organisation linked']);
  const html = view({});
  const text = renderedText(html);
  assert.match(html, /<option value="venture_capital">Venture capital \(7\)<\/option>/);
  assert.match(html, /<option value="none">No organisation linked \(41\)<\/option>/);
  // The Worker reads the role of an organisation linked to the row, which can be the vehicle's own, so the control
  // does not say "who manages it".
  assert.match(text, /Organisation type · linked organisation/);
  assert.doesNotMatch(text, /who manages it/);
  assert.match(text, /Any organisation type/);
  assert.match(text, /The role of the organisation linked to each record, not the record’s kind/);
  // The counts are the answer's: the 51 they add to is never printed, and nothing is summed in the module.
  assert.doesNotMatch(text, /\b51\b/);
  assert.doesNotMatch(src('frontend/src/pages/research/fundDirectoryRead.js').split('export const ORG_TYPE_LABEL')[1], /reduce\(|\+=/);
});

test('part 2: unmapped coverage is the answer\'s facets_unmapped.org_type, said once, and absent at 0', () => {
  assert.equal(dir.orgTypeUnmappedLine(2), '2 records are linked to an organisation that records no role, so they count under no option.');
  assert.equal(dir.orgTypeUnmappedLine(1), '1 record is linked to an organisation that records no role, so it counts under no option.');
  assert.equal(dir.orgTypeUnmappedLine(0), null);
  assert.equal(dir.orgTypeUnmappedLine(null), null);
  assert.match(view({}), /data-testid="fd-org-type-unmapped"/);
  assert.doesNotMatch(view({ result: { loading: false, error: null, data: orgData({ facets_unmapped: { org_type: 0 } }) } }), /org-type-unmapped/);
});

test('part 2: org_status unavailable draws the control off with the answer\'s reason and Try again', () => {
  const off = orgData({ org_status: 'unavailable', org_reason: 'Unavailable: the organisation store could not be read', facets: { org_type: null }, facets_unmapped: { org_type: null } });
  assert.deepEqual(dir.orgTypeState(off, ''), { state: 'unavailable', reason: 'The organisation store could not be read.' });
  assert.equal(dir.orgTypeState({ org_status: 'unavailable' }, '').reason, dir.ORG_TYPE_UNAVAILABLE, 'no reason given still says it could not be read');
  const html = view({ result: { loading: false, error: null, data: off } });
  const control = html.split('data-testid="fd-org-type-unavailable"')[1].split('Manager HQ')[0];
  assert.match(control, /<select id="fd-org-type"[^>]*disabled=""/);
  assert.match(control, /<option value="" selected="">Unavailable<\/option>/);
  assert.match(renderedText(control), /Unavailable The organisation store could not be read\. The list and the other filters still answer\./);
  assert.match(control, /Try again/);
  assert.doesNotMatch(control, /sr-only/, 'the reason is visible text');
  assert.doesNotMatch(renderedText(control), /No organisation linked|\b0\b/, 'no organisation is claimed absent');
  // The list was read with the role applied and only the facet failed after it: the role in force stays named.
  const held = view({ query: { ...dir.EMPTY_QUERY, org_type: 'venture_capital' }, result: { loading: false, error: null, data: off } });
  assert.match(held, /<select id="fd-org-type"[^>]*disabled=""[^>]*><option value="" selected="">Venture capital<\/option>/);
});

test('part 2: an answer whose every row is under none is a reading, not unavailable; an answer silent on organisations draws no control', () => {
  const allNone = orgData({ facets: { org_type: [{ ...ORG_FACET.at(-1), count: 50 }] }, facets_unmapped: { org_type: 0 } });
  const s = dir.orgTypeState(allNone, '');
  assert.deepEqual([s.state, s.allNone], ['ok', true]);
  assert.deepEqual(s.options, [{ value: 'none', label: 'No organisation linked', count: 50 }]);
  const h2 = view({ result: { loading: false, error: null, data: allNone } });
  assert.match(renderedText(h2), /No matching record is linked to an organisation you can see, so each counts under “No organisation linked”\./);
  assert.doesNotMatch(h2, /id="fd-org-type"[^>]*disabled=""/);
  // A role with rows, rows with no role recorded, an unread no-role count, or no rows at all is not that reading.
  assert.equal(dir.orgTypeState(orgData({ facets_unmapped: { org_type: 0 } }), '').allNone, false);
  assert.equal(dir.orgTypeState({ ...allNone, facets_unmapped: { org_type: 3 } }, '').allNone, false);
  assert.equal(dir.orgTypeState({ ...allNone, facets_unmapped: {} }, '').allNone, false);
  assert.equal(dir.orgTypeState({ ...allNone, facets: { org_type: [{ ...ORG_FACET.at(-1), count: 0 }] } }, '').allNone, false);
  assert.doesNotMatch(view({}), /org-type-all-none/);
  assert.deepEqual(dir.orgTypeState({ items: [], facets: {} }, ''), { state: 'absent' });
  assert.doesNotMatch(view({ result: { loading: false, error: null, data: { items: [], total: 0, facets: {} } } }), /fd-org-type/);
});

test('part 2: a 503 with org_type asked reads Unavailable with Try again, keeps the filter, and shows no rows', () => {
  const html = view({ query: { ...dir.EMPTY_QUERY, org_type: 'venture_capital' }, result: { loading: false, error: 'The fund directory could not be read.', data: null } });
  const card = renderedText(html.split('data-testid="fund-directory-unreadable"')[1] || '');
  assert.match(card, /Unavailable/);
  assert.match(card, /Your filters are kept: Organisation type: Venture capital\./);
  assert.match(card, /Try again/);
  assert.match(html, /<option value="venture_capital" selected="">Venture capital<\/option>/, 'the control still shows the role asked');
  assert.doesNotMatch(html, /fund-select-|<tbody|No organisation linked/);
});

test('part 2: choosing a role sends it alone, and Try again on the control and on a failed read re-reads', async () => {
  const restore = installDocument('', { focus: true });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const under = (id, pick) => walk(walk(container).find((n) => props(n)['data-testid'] === id)).find(pick);
  const asked = [];
  let retried = 0;
  const show = (result) => act(async () => { root.render(React.createElement(MemoryRouter, null, React.createElement(FundDirectoryView, {
    query: dir.EMPTY_QUERY, onQuery: (p) => asked.push(p), search: '', onSearch() {}, facets: result.data?.facets ?? null, selected: null,
    onSelect() {}, onClose() {}, onRetry: () => { retried += 1; }, result,
  }))); });
  const again = (n) => props(n).children === 'Try again';
  try {
    await show({ loading: false, error: null, data: orgData() });
    await act(async () => { props(under('fd-org-type', (n) => props(n).id === 'fd-org-type')).onChange({ target: { value: 'venture_capital' } }); });
    assert.deepEqual(asked, [{ org_type: 'venture_capital' }]);
    await show({ loading: false, error: null, data: orgData({ org_status: 'unavailable', facets: { org_type: null } }) });
    await act(async () => { props(under('fd-org-type-unavailable', again)).onClick(); });
    assert.equal(retried, 1);
    await show({ loading: false, error: 'The fund directory could not be read.', data: null });
    await act(async () => { props(under('fund-directory-unreadable', again)).onClick(); });
    assert.equal(retried, 2);
  } finally {
    await act(async () => { root.unmount(); });
    restore();
  }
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
  const untouched = block([ownStage], ['pre_seed']);
  assert.equal(dir.splitLent(untouched)[0], untouched, 'nothing lent: the answer\'s own block');
  assert.equal(dir.splitLent(untouched)[1], null);
  assert.equal(own.facts[0].sources, 1, 'an unsplit fact keeps the answer\'s own source count');
  // The answer's source_count covers both sides, so a split side prints none and names its other source instead.
  const two = dir.mandateOf({ mandate: mandate({ ...block([ownStage, lentStage, { ...lentStage, terms: ['series_a'], provenance: { source_name: '[Second list]' } }], ['pre_seed', 'seed', 'series_a']), source_count: 3 }) }, { facets: {} });
  assert.deepEqual(two.facts.slice(0, 2).map((f) => [f.sources, (f.also || []).map((p) => p.source_name)]), [[0, []], [0, ['[Second list]']]]);
  const twoRow = (statements) => renderedText(view({ result: { loading: false, error: null, data: orgData({ items: [{ ...fund(1), mandate: mandate({ ...block(statements, ['pre_seed', 'seed', 'series_a']), source_count: 3 }) }] }) } })
    .split('data-testid="fund-mandate"')[1]);
  const second = { ...lentStage, provenance: { source_name: '[Second list]' } };
  assert.match(twoRow([ownStage, lentStage, second]), /\[Manager list\].*Also states this fact:.*\[Second list\]/);
  assert.doesNotMatch(twoRow([ownStage, lentStage, second]), /\d sources/);
  assert.doesNotMatch(twoRow([ownStage, lentStage]), /Also states this fact/);
  // A place and a cheque split the same way: regions and countries stay on the side that states them, and a lent
  // cheque reads its own statement, a range as its bounds and any other as worded.
  const lent = (o) => ({ provenance: { source_name: '[Manager list]' }, stated_for: 'manager', manager_uid: 'fund-mgr-1', ...o });
  const wide = dir.mandateOf({ mandate: {
    ...mandate({ status: 'not_recorded', terms: [], statements: [] }, { status: 'stated', source_count: 2, terms: { regions: ['nordics'], countries: ['PT'] },
      statements: [{ wording: '[Portugal]', terms: ['PT'], provenance: { source_name: '[Vehicle list]' } }, lent({ wording: '[Nordics]', terms: ['nordics'] })] }),
    cheque: { status: 'comparable', terms: ['EUR'], source_count: 2, statements: [
      { wording: '[around €300k]', qualifier: 'typical', currency: 'EUR', currency_basis: 'stated', comparable: false, provenance: { source_name: '[Vehicle list]' } },
      lent({ wording: '[€500k to €1m]', qualifier: 'range', min_cents: 50_000_000, max_cents: 100_000_000, currency: 'EUR', currency_basis: 'stated', comparable: true })] },
  } }, { facets: {} });
  const seen = Object.fromEntries(wide.facts.map((f) => [f.key, f]));
  assert.match(seen.geography.text, /PT/); assert.doesNotMatch(seen.geography.text, /nordic/i);
  assert.match(seen.geography_manager.text, /nordic/i); assert.doesNotMatch(seen.geography_manager.text, /PT/);
  assert.deepEqual([seen.cheque.text, seen.cheque.worded], ['[around €300k]', true], 'the manager\'s range never stands in for the vehicle\'s wording');
  assert.equal(seen.cheque_manager.text, '€500k to €1m');
  assert.equal(seen.cheque_manager.stated_for, 'manager');
  // Rendered: the mark is visible text on the row, after the own fact; Manager HQ keeps its own wording.
  const data = orgData({ items: [{ ...fund(1), mandate: mandate(block([ownStage, lentStage], ['pre_seed', 'seed', 'series_a'])) }] });
  const html = view({ result: { loading: false, error: null, data } });
  const text = renderedText(html);
  assert.match(text, /Stated for the manager/);
  const row = renderedText(html.split('data-testid="fund-mandate"')[1]);
  assert.ok(row.indexOf('[Vehicle list]') >= 0 && row.indexOf('[Vehicle list]') < row.indexOf('Stated for the manager'), 'the vehicle\'s own fact comes first');
  assert.ok(row.indexOf('Stated for the manager') < row.indexOf('[Manager list]'));
  assert.match(text, /Manager HQ · where based/);
});

test('part 2: the manager mark in the source code: one place, no fit figure, no organisation counted in the browser', () => {
  const page = src('frontend/src/pages/research/FundDirectory.jsx');
  assert.equal((page.match(/Stated for the manager/g) || []).length, 1);
  assert.doesNotMatch(page + src('frontend/src/pages/research/fundDirectoryRead.js'), /\bfit (score|figure)\b/i);
  assert.match(page, /<OrgTypeField /);
});
