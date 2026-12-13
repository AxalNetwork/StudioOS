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
