/**
 * D10626 part 3 (#10626, boards RMC-01 to RMC-06 and RMC-09): the calculation sheet, a changed assumption and the comparison
 * drawer. The figures on screen come from the Worker's own arithmetic (`marketEstimateMath.ts`) over made-up inputs, so a
 * fixture cannot disagree with it.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/market_estimates_10626.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { Route, Routes, useLocation } from 'react-router-dom';
import { h, mountForm, propsOf, textOf } from './_form_d695.mjs';
import { applyChange, calculate, compareBenchmark, reportRows } from '../../cloudflare-worker/src/services/marketEstimateMath.ts';
import MarketEstimates from '../src/pages/research/study/MarketEstimates.jsx';
import * as m from '../src/pages/research/study/estimateModel.js';

const src = (label) => ({ label, url: null });
const term = (key, label, values, o = {}) => ({ key, label, unit: 'accounts', percent: false, grain: 'account', geography: 'Region A', window: 'FY2026', source: src('Registry R1'), read_on: '2026-11-02', rationale: 'Active firms', values, low: null, high: null, disputed: false, withdrawn_on: null, ...o });
const td = (total) => ({ total, share_percent: '10', source: src('Report T1'), read_on: '2026-11-03' });
const inputs = (o = {}) => ({ formula: 'product/1', periods: ['FY2024', 'FY2025', 'FY2026'], terms: [term('accounts', 'Accounts', ['12000', '12200', '12400']), term('adoption', 'Adoption', ['16', '17', '18'], { unit: '% of accounts', percent: true, low: '12', high: '24', source: src('Survey S2') }), term('revenue', 'Annual revenue per account', ['1000', '1000', '1000'], { unit: 'EUR per account', window: 'FY2025' })], top_down: [td('19000000'), td('21000000'), { total: null, share_percent: null, source: null, read_on: null }], ...o });
const scenarioOf = (i, o = {}) => { const calculation = calculate(i); return { estimate: { uid: 'e1', title: 'Example market in Region A', currency: 'EUR', unit: 'EUR per year' }, uid: 's1', number: 1, input: { uid: 'i1', version: 1 }, parent: null, change: null, author: 'Example Analyst', created_at: '2026-11-04 10:00:00', fingerprint: 'a'.repeat(64), inputs: i, calculation, reproduced: true, rows: reportRows(i, calculation, 'EUR per year', []), ...o }; };
const CHANGE = { term: 'adoption', old: '18', value: '22', low: null, high: null, source: src('Survey S2, 2026 edition'), read_on: '2026-11-20', rationale: 'Newer edition' };
const S1 = scenarioOf(inputs()), S2 = scenarioOf(applyChange(inputs(), CHANGE), { uid: 's2', number: 2, parent: { uid: 's1', number: 1 }, change: CHANGE });
const FACT = { vintage: '2026', region: 'Region A', basis: 'Basis A', currency: 'EUR', period: 'FY2025', scope: 'net' };
const peer = (name, value, o = {}) => ({ name, value, ...FACT, pooled: false, disputed: false, source: src('Filing'), read_on: '2026-11-05', ...o });
const PEERS = compareBenchmark({ metric: 'Gross margin', unit: '%', terms: FACT, peers: [peer('Peer 14', '70', { vintage: '2023' }), peer('Peer 1', '40'), peer('Peer 2', '50'), peer('Peer 3', '90', { disputed: true }), peer('Peer 9', '60', { pooled: true }), peer('Peer 5', null, { region: null })] });
const head = ({ uid, number, parent, change, input }) => ({ uid, number, parent, change, input });
const ESTIMATE = { uid: 'e1', title: 'Example market in Region A', currency: 'EUR', unit: 'EUR per year', inputs: [{ uid: 'i1', version: 1, frozen_at: '2026-11-04 10:00:00' }], scenarios: [head(S1), head(S2)], benchmarks: [{ uid: 'b1', metric: 'Gross margin', unit: '%', median: PEERS.median, counts: PEERS.counts }] };

function stub(o = {}) {
  const calls = [], api = {};
  for (const [k, v] of Object.entries({ list: { estimates: [{ uid: 'e1', title: 'Example market in Region A', currency: 'EUR', unit: 'EUR per year', scenarios: 2 }] }, read: { estimate: ESTIMATE }, scenario: (_p, _e, s) => ({ scenario: s === 's2' ? S2 : S1 }), benchmark: { benchmark: { uid: 'b1', ...PEERS } }, create: { estimate_uid: 'e9' }, addScenario: { scenario_uid: 's2' }, addBenchmark: { benchmark: { uid: 'b1' } }, exportCsv: undefined, ...o })) {
    api[k] = async (...a) => { calls.push([k, ...a]); const r = typeof v === 'function' ? v(...a) : v; if (r instanceof Error) throw r; return r; };
  }
  return { api, of: (k) => calls.filter((c) => c[0] === k) };
}
let where = '';
function Here() { const l = useLocation(); where = l.pathname + l.search; return null; }
async function show(at, s, more = {}) {
  const { MemoryRouter } = await import('react-router-dom');
  const { UNSAFE_LocationContext: L } = await import('react-router-dom');
  // A router of its own, so the address the page reads is the one a press changes.
  const ui = await mountForm(h(L.Provider, { value: null }, h(MemoryRouter, { initialEntries: [at] }, h(Here), h(Routes, null, h(Route, { path: '*', element: h(MarketEstimates, { projectUid: 'p1', api: s.api, ...more }) })))), { modal: true });
  const settle = async () => { for (let i = 0; i < 5; i += 1) await ui.flush(); };
  await settle();
  const all = (id) => ui.nodes().filter((n) => propsOf(n)['data-testid'] === id);
  const press = async (x) => { const n = typeof x === 'string' ? all(x)[0] : x; assert.ok(n, String(x)); await act(async () => { await propsOf(n).onClick?.({ preventDefault() {}, button: 0 }); }); await settle(); };
  const type = async (id, value) => { const n = all(id)[0]; assert.ok(n, id); await act(async () => propsOf(n).onChange({ target: { value } })); };
  const one = (id) => textOf(all(id)[0]);
  return { ...ui, all, press, type, one, settle, button: (label) => ui.nodes().find((n) => n.tagName === 'BUTTON' && textOf(n) === label) };
}
const SHEET = '/x?estimate=e1';

test('a figure keeps every digit, and the four results have four words', () => {
  assert.equal(m.grouped('1234567.050'), '1,234,567.050'); assert.equal(m.grouped('-1000'), '−1,000'); assert.equal(m.grouped('x'), null);
  assert.equal(m.resultText({ kind: 'zero', value: '0' }), '0');
  assert.equal(new Set(['zero', 'not_recorded', 'withdrawn', 'no_comparable_peers'].map((k) => m.RESULTS[k].word)).size, 4);
  assert.equal(new Set(['zero', 'not_recorded', 'withdrawn', 'no_comparable_peers'].map((k) => m.RESULTS[k].look)).size, 4);
  for (const k of ['not_recorded', 'withdrawn', 'no_comparable_peers', 'surprise']) assert.doesNotMatch(m.resultText({ kind: k, value: null }), /\d/);
  assert.equal(m.gapWords('-2.5'), '−2.5 %'); assert.equal(m.gapWords('3'), '+3 %'); assert.equal(m.gapWords('0'), '0 %'); assert.equal(m.gapWords(null), null);
});

test('a missing total, an empty reason and a peer with no figure are each left as they are', () => {
  assert.equal(m.periodResult(S1.calculation.periods[2]).word, 'Not recorded'); assert.equal(m.periodResult(S1.calculation.periods[0]).word, 'No range for this period');
  assert.deepEqual(m.excludedBy(PEERS), ['pooled group figure 1', 'vintage 1', 'region 1']);
  assert.deepEqual([m.peerDots(PEERS).min, m.peerDots(PEERS).max, m.peerDots(PEERS).rows.length], [40, 90, 5]);
});

test('the bodies the forms send', () => {
  const f = m.blankEstimate();
  f.terms = [{ ...m.blankTerm(), label: 'Accounts!', values: ['1,200', '', '0'], source: 'R1' }, { ...m.blankTerm(), label: 'Accounts', values: ['1', '2', '3'] }];
  f.top[0] = { total: '5,000', share: '10', source: 'T1', url: '', read_on: '2026-11-01' };
  const b = m.estimateBody(f);
  assert.deepEqual(b.inputs.terms.map((t) => t.key), ['accounts', 'accounts_2']);
  assert.deepEqual(b.inputs.terms[0].values, ['1200', null, '0'], 'an empty period is not recorded, and 0 is 0');
  assert.deepEqual(b.inputs.top_down, [{ total: '5000', share_percent: '10', source: { label: 'T1' }, read_on: '2026-11-01' }, null, null]);
  assert.match(m.changeHold({ ...m.blankChange(), value: '3' }), /source.*rationale/);
  assert.match(m.changeHold({ ...m.blankChange(), value: '3', source: 'S', read_on: '2026-11-01' }), /rationale/); assert.match(m.changeHold({ ...m.blankChange(), value: '3', source: 'S', rationale: 'W' }), /day it was read/);
  assert.equal(m.plain('1,2'), '1,2', 'what cannot be read goes as typed, for the Worker to refuse');
});

test('RMC-01: the equation, the range, each source, and a period no edition covers', async () => {
  const s = stub(), ui = await show(SHEET, s);
  try {
    assert.ok(ui.one('estimate-base').includes(m.grouped(S1.calculation.base.value)));
    assert.equal(S1.calculation.base.value, '2232000');
    assert.match(ui.one('estimate-equation'), /Reproduces IV-1/);
    assert.match(ui.one('estimate-sensitivity'), /1,488,000.*2,232,000.*2,976,000.*Driven most by Adoption \(12 to 24 %/);
    assert.match(textOf(ui.all('estimate-term')[1]), /Survey S2read 2026-11-02/);
    assert.match(ui.one('estimate-windows'), /FY2026, FY2025.*not converted/);
    const p = ui.all('estimate-period').map(textOf);
    assert.match(p[0], /FY20241,920,0001,900,000\+1.1 %Report T1read 2026-11-03.*No range for this period/);
    assert.match(p[2], /FY20262,232,000○Not recordedNo gap to giveNo edition for this period/);
    await ui.press(ui.button('Chart'));
    assert.match(ui.one('estimate-cross-chart'), /FY2026: bottom-up 2,232,000 EUR per year, top-down Not recorded/);
  } finally { await ui.unmount(); }
});

test('a disputed or withdrawn assumption holds the report, and a withdrawn one leaves no market size', async () => {
  const bad = inputs(); bad.terms[2] = { ...bad.terms[2], disputed: true };
  const a = await show(SHEET, stub({ scenario: () => ({ scenario: scenarioOf(bad) }) }));
  try { assert.match(a.one('estimate-hold'), /Annual revenue per account is Disputed/); } finally { await a.unmount(); }
  const gone = inputs(); gone.terms[0] = { ...gone.terms[0], withdrawn_on: '2026-12-01' };
  const b = await show(SHEET, stub({ scenario: () => ({ scenario: scenarioOf(gone) }) }));
  try { assert.match(b.one('estimate-hold'), /withdrawn by its source/); assert.match(b.one('estimate-base'), /Withdrawn/); assert.doesNotMatch(b.one('estimate-base'), /\d/); assert.match(b.one('estimate-sensitivity'), /No range/); assert.match(textOf(b.all('estimate-term')[0]), /⊖Withdrawn/); assert.doesNotMatch(textOf(b.all('estimate-term')[0]), /12,400/); } finally { await b.unmount(); }
  const ok = await show(SHEET, stub());
  try { assert.equal(ok.all('estimate-hold').length, 0); } finally { await ok.unmount(); }
});

test('RMC-02: a change needs its source, date and rationale; it opens the new scenario beside the old', async () => {
  const s = stub(), ui = await show(SHEET, s);
  try {
    await ui.press('estimate-change-adoption');
    assert.match(ui.text(), /This creates S-3\. S-1 stays exactly as it is, with input version IV-1/);
    await ui.type('estimate-change-value', '22'); await ui.press('estimate-change-save');
    assert.equal(s.of('addScenario').length, 0);
    await ui.type('estimate-change-source', 'Survey S2, 2026 edition'); await ui.type('estimate-change-read', '2026-11-20'); await ui.type('estimate-change-why', 'Newer edition');
    await ui.press('estimate-change-save');
    assert.deepEqual(s.of('addScenario')[0].slice(1), ['p1', 'e1', 's1', { term: 'adoption', value: '22', source: { label: 'Survey S2, 2026 edition' }, read_on: '2026-11-20', rationale: 'Newer edition' }]);
    assert.match(where, /scenario=s2/);
    assert.match(ui.one('estimate-recipe'), /S-1 and S-2 compared/);
    assert.match(ui.one('estimate-recipe'), /Adoption18 %22 %✎ Yes, changed/);
    assert.match(ui.one('estimate-recipe'), /parent S-1, input version IV-1, change Adoption from 18 to 22/);
  } finally { await ui.unmount(); }
});

test('RMC-05: a refused save keeps what was typed; a failed read is not an empty study; an archived one cannot be changed', async () => {
  const s = stub({ addScenario: () => new Error('That is the value this scenario already has.') }), ui = await show(SHEET, s);
  try {
    await ui.press('estimate-change-adoption');
    for (const [k, v] of [['value', '18'], ['source', 'S'], ['read', '2026-11-20'], ['why', 'W']]) await ui.type(`estimate-change-${k}`, v);
    await ui.press('estimate-change-save');
    assert.match(ui.one('estimate-change-refusal'), /already has/); assert.equal(propsOf(ui.all('estimate-change-value')[0]).value, '18');
  } finally { await ui.unmount(); }
  const list = await show('/x', stub({ list: () => new Error('Offline') }));
  try { assert.equal(list.all('estimate-none').length, 0); assert.match(list.text(), /Unavailable/); assert.equal(list.all('estimate-new-open').length, 0); } finally { await list.unmount(); }
  const mismatch = await show(SHEET, stub({ scenario: () => Object.assign(new Error('S-1 no longer matches its fingerprint, so its figures are not shown.'), { status: 409 }) }));
  try { assert.match(mismatch.one('estimate-scenario-unreadable'), /fingerprint/); assert.equal(mismatch.all('estimate-equation').length, 0); } finally { await mismatch.unmount(); }
  const shut = await show(SHEET, stub(), { archived: true });
  try { assert.equal(shut.all('estimate-change-adoption').length, 0); assert.equal(shut.all('estimate-new-comparison').length, 0); assert.equal(shut.all('estimate-equation').length, 1); } finally { await shut.unmount(); }
});

test('RMC-03: compared peers first, each other one with what differs, and a median of the compared ones only', async () => {
  const ui = await show(`${SHEET}&peers=b1`, stub());
  try {
    const rows = ui.all('estimate-peer').map(textOf);
    assert.deepEqual(rows.map((r) => /Peer \d+/.exec(r)[0].replace(/(Peer \d+)Fil.*/, '$1')), ['Peer 1', 'Peer 2', 'Peer 3', 'Peer 14', 'Peer 9', 'Peer 5']);
    assert.match(rows[2], /Disputed/); assert.match(rows[3], /Differs: 2023.*Not compared · vintage/); assert.match(rows[4], /Not compared · pooled group figure/); assert.match(rows[5], /Not recorded.*Not compared · region, no figure recorded/);
    assert.match(ui.one('estimate-drawer-median'), /the 2 compared peers45 %/);
    assert.match(ui.one('estimate-drawer-counts'), /Population6.*Compared2.*Excluded3.*Disputed1/);
    await ui.press(ui.button('Chart').parentNode.childNodes.length ? ui.nodes().filter((n) => n.tagName === 'BUTTON' && textOf(n) === 'Chart').at(-1) : null);
    assert.match(propsOf(ui.all('peer-dots')[0])['aria-label'], /2 compared, 1 disputed and 3 not compared\. Median 45 %/);
    await ui.press(ui.button('Back to the estimate')); assert.doesNotMatch(where, /peers=/);
  } finally { await ui.unmount(); }
  const none = compareBenchmark({ metric: 'Gross margin', unit: '%', terms: FACT, peers: [peer('Peer 9', '60', { pooled: true })] });
  const empty = await show(`${SHEET}&peers=b1`, stub({ benchmark: { benchmark: none } }));
  try { assert.match(empty.one('estimate-drawer-median'), /No comparable peers/); assert.doesNotMatch(empty.one('estimate-drawer-median'), /60|0 %/); } finally { await empty.unmount(); }
});

const linked = (state, o = {}) => ({ state, reason: null, withdrawn_on: null, cited: { version: 1, read_at: '2026-11-02T09:00:00Z' }, current: { version: 2, read_at: '2026-12-10T09:00:00Z' }, ...o });
const withSource = (source_state, o = {}) => { const i = inputs(); i.terms[1] = { ...i.terms[1], source: { label: 'Survey S2', url: null, library: { document_uid: 'd1', version: 1, data_room: true } }, source_state, ...o }; return scenarioOf(i); };
const DOCS = { items: [{ uid: 'd1', title: 'Survey S2.pdf', source: 'own', room: { project_name: 'Example', lost_at: null } }, { uid: 'd2', title: 'Own note', source: 'own', room: null }, { uid: 'd3', title: 'Lapsed file', source: 'own', room: { lost_at: '2026-12-01', lost_reason: 'revoked' } }, { uid: 'd4', title: 'A client file', source: 'client', room: null }] };

test('part 4: only a linked source is Current or Stale, and each other answer has its own words', () => {
  const words = (x, o = {}) => m.termState({ ...inputs().terms[1], ...(x ? { source_state: x } : {}), ...o }).word;
  assert.equal(words(null), 'As read');
  assert.equal(words(linked('current')), 'Current');
  assert.equal(words(linked('stale')), 'Stale · newer edition · read 2026-12-10');
  assert.equal(words(linked('stale', { current: null })), 'Stale · newer edition');
  assert.deepEqual(['not_recorded', 'not_read', 'unreadable'].map((k) => words(linked(k))), ['Edition not recorded', 'File not read yet', 'Edition not checked']);
  assert.equal(words(linked('stale'), { disputed: true }), 'Disputed');
  assert.equal(words(linked('withdrawn', { withdrawn_on: '2026-12-20' })), 'Withdrawn 2026-12-20');
  assert.equal(words(linked('withdrawn')), 'Withdrawn', 'a day nobody recorded is not made up');
  assert.deepEqual(m.linkable(DOCS.items), [{ uid: 'd1', title: 'Survey S2.pdf' }, { uid: 'd2', title: 'Own note' }]);
});

test('RMC-05: a stale source keeps its figure, and New scenario starts from the same document', async () => {
  const s = stub({ scenario: (_p, _e, u) => ({ scenario: u === 's2' ? S2 : withSource(linked('stale')) }), library: DOCS }), ui = await show(SHEET, s);
  try {
    assert.match(ui.one('estimate-source-notices'), /Stale · a newer edition of Survey S2 exists\. S-1 read its edition on 2026-11-02 and keeps the edition it cites\. Create a scenario to use the newer one\./);
    assert.match(textOf(ui.all('estimate-term')[1]), /18 %.*Stale · newer edition · read 2026-12-10/); assert.equal(ui.all('estimate-hold').length, 0);
    assert.match(textOf(ui.all('estimate-term')[0]), /As read/);
    await ui.press('estimate-renew-adoption'); await ui.settle();
    assert.equal(propsOf(ui.all('estimate-change-source')[0]).value, 'Survey S2'); assert.equal(propsOf(ui.all('estimate-change-doc')[0]).value, 'd1');
    assert.equal(textOf(ui.all('estimate-change-doc')[0]), 'Not linkedSurvey S2.pdfOwn note');
    assert.equal(propsOf(ui.all('estimate-change-value')[0]).value, '', 'the new figure is still the analyst’s to give');
    await ui.type('estimate-change-value', '18'); await ui.type('estimate-change-read', '2026-12-11'); await ui.type('estimate-change-why', 'Newer edition'); await ui.press('estimate-change-save');
    assert.deepEqual(s.of('addScenario')[0][4], { term: 'adoption', value: '18', source: { label: 'Survey S2', document_uid: 'd1' }, read_on: '2026-12-11', rationale: 'Newer edition' });
  } finally { await ui.unmount(); }
  const shut = await show(SHEET, stub({ scenario: () => ({ scenario: withSource(linked('stale')) }) }), { archived: true });
  try { assert.equal(shut.all('estimate-source-notices').length, 1); assert.equal(shut.all('estimate-renew-adoption').length, 0); } finally { await shut.unmount(); }
});

test('RMC-04: a withdrawn source leaves no figure, says why, and a new scenario starts without it', async () => {
  const gone = (o) => stub({ scenario: () => ({ scenario: withSource(linked('withdrawn', { cited: null, current: null, ...o })) }), library: DOCS });
  const ui = await show(SHEET, gone({ reason: 'revoked', withdrawn_on: '2026-12-20' }));
  try {
    assert.match(ui.one('estimate-source-notices'), /Withdrawn on 2026-12-20 · Survey S2\. The founder ended your access to this room\. The value of Adoption is not used\./);
    assert.match(ui.one('estimate-base'), /Withdrawn/); assert.doesNotMatch(ui.one('estimate-base'), /\d/); assert.doesNotMatch(textOf(ui.all('estimate-term')[1]), /18 %/); assert.match(ui.one('estimate-hold'), /Adoption rests on a source you can no longer read\. Resolve/);
    await ui.press('estimate-renew-adoption');
    assert.deepEqual([propsOf(ui.all('estimate-change-source')[0]).value, propsOf(ui.all('estimate-change-doc')[0]).value], ['', '']);
  } finally { await ui.unmount(); }
  for (const [reason, say] of [['removed_from_library', /Withdrawn · Survey S2\. It is no longer in your Library/], ['source_unconfirmed', /can no longer be confirmed/]]) {
    const x = await show(SHEET, gone({ reason })); try { assert.match(x.one('estimate-source-notices'), say); } finally { await x.unmount(); }
  }
});

test('a Library that cannot be read never blocks a save, keeps the linked document, and is not called empty', async () => {
  let fail = true;
  const s = stub({ scenario: () => ({ scenario: withSource(linked('stale')) }), library: () => { if (fail) throw new Error('Offline'); return DOCS; } }), ui = await show(SHEET, s);
  try {
    await ui.press('estimate-renew-adoption'); await ui.settle();
    assert.match(ui.one('estimate-change-doc-failed'), /could not be read.*You can still save/); assert.doesNotMatch(ui.text(), /holds no document/);
    assert.equal(textOf(ui.all('estimate-change-doc')[0]), 'Not linkedThe document linked now');
    await ui.type('estimate-change-value', '19');
    fail = false; await act(async () => { await propsOf(ui.button('Try again')).onClick(); }); await ui.settle();
    assert.equal(ui.all('estimate-change-doc-failed').length, 0); assert.match(textOf(ui.all('estimate-change-doc')[0]), /Survey S2\.pdf/); assert.equal(propsOf(ui.all('estimate-change-value')[0]).value, '19');
  } finally { await ui.unmount(); }
  for (const [library, empty] of [[{ items: [] }, true], [{}, false]]) {
    const x = await show(SHEET, stub({ library })); try { await x.press('estimate-change-adoption'); await x.settle(); assert.equal(/holds no document you can link/.test(x.text()), empty); assert.equal(x.all('estimate-change-doc-failed').length, empty ? 0 : 1); } finally { await x.unmount(); }
  }
});

test('a new estimate links an assumption to a document only when one is chosen', async () => {
  const f = m.blankEstimate(); f.terms = [{ ...m.blankTerm(), label: 'A', source: 'S', doc: 'd2' }, { ...m.blankTerm(), label: 'B', source: 'S' }];
  assert.deepEqual(m.estimateBody(f).inputs.terms.map((t) => t.source), [{ label: 'S', document_uid: 'd2' }, { label: 'S' }]);
  const s = stub({ library: DOCS }), ui = await show('/x', s);
  try { await ui.press('estimate-new-open'); await ui.settle(); assert.match(textOf(ui.all('estimate-term-doc-0')[0]), /Own note/); await ui.type('estimate-term-doc-0', 'd2'); assert.equal(propsOf(ui.all('estimate-term-doc-0')[0]).value, 'd2'); } finally { await ui.unmount(); }
});

test('a new estimate and a new comparison wait for every dated source, then open what was saved', async () => {
  const s = stub(), ui = await show('/x', s);
  try {
    await ui.press('estimate-new-open'); await ui.press('estimate-new-save'); assert.equal(s.of('create').length, 0);
    await ui.type('estimate-new-title', 'Example'); await ui.type('estimate-new-unit', 'EUR per year');
    for (const i of [0, 1, 2]) await ui.type(`estimate-new-period-${i}`, `FY202${4 + i}`);
    await ui.type('estimate-term-label-0', 'Accounts'); await ui.type('estimate-term-source-0', 'R1'); await ui.type('estimate-term-why-0', 'Active');
    assert.match(ui.one('estimate-new-hold'), /the day it was read/);
    await ui.type('estimate-term-read-0', '2026-11-01'); await ui.type('estimate-term-value-0-2', '12,400'); await ui.press('estimate-new-save');
    assert.deepEqual(s.of('create')[0][2].inputs.terms[0].values, [null, null, '12400']); assert.match(where, /estimate=e9/);
  } finally { await ui.unmount(); }
  const c = stub(), two = await show(SHEET, c);
  try {
    await two.press('estimate-new-comparison'); await two.type('comparison-metric', 'Gross margin');
    for (const k of ['vintage', 'region', 'basis', 'currency', 'period']) await two.type(`comparison-fact-${k}`, 'x');
    await two.type('peer-name-0', 'Peer 1'); await two.type('peer-source-0', 'Filing');
    await two.press('comparison-new-save'); assert.equal(c.of('addBenchmark').length, 0);
    await two.type('peer-read-0', '2026-11-05'); await two.press('comparison-new-save');
    const b = c.of('addBenchmark')[0][3];
    assert.equal(b.terms.scope, 'net'); assert.equal(b.peers[0].value, null); assert.equal(b.peers[0].region, null, 'a fact nobody recorded is null, so the peer is not compared');
    assert.match(where, /peers=b1/);
  } finally { await two.unmount(); }
});
