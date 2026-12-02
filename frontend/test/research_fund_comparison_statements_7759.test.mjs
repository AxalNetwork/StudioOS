/**
 * D7759 (#7759, FND-P18) — a Research Project's comparison of funds shows
 * Investment geography and Initial cheque as each source worded them.
 *
 *   - both rows show on the desktop table, By attribute and By fund, under
 *     Investment stage;
 *   - a cheque reads in the source's wording with its kind ("Average first
 *     cheque"), how its currency is known, and a normalised range only when
 *     both ends are stated in a named currency;
 *   - a currency the source did not name is given no currency name;
 *   - a cell with two statements shows both, each with its source; agreeing
 *     sources show the wording once and name each source; a tie marks none
 *     as the latest; the stage cell reads the same way;
 *   - nothing is ranked, summed or converted: statements keep the Worker's
 *     order and no amount is printed that the source did not state;
 *   - a size in a currency with no mark prints with its code;
 *   - a failed read says Unavailable; company comparisons are unchanged.
 *
 * Every fund, source and figure is invented.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/research_fund_comparison_statements_7759.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { ProjectComparisons } from '../src/pages/research/ProjectComparisons.jsx';
import { cellView, comparisonsView, statementLine } from '../src/pages/research/researchComparisons.js';
import { mountContracts } from './_contracts_dom.mjs';

const h = React.createElement;
const byTid = (ui, id) => ui.nodes().find((n) => ui.props(n)?.['data-testid'] === id) || null;
const textOf = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
const settle = async (m) => { for (let i = 0; i < 6; i += 1) await m.flush(); };
const press = async (m, id) => { await act(async () => { m.props(byTid(m, id)).onClick({ preventDefault() {}, stopPropagation() {}, currentTarget: null }); }); await settle(m); };

const prov = (publisher, reported_on, url = null) => ({ publisher, list_name: `${publisher} list`, published_url: url, reported_on, imported_on: '2026-11-02', reviewed_on: '2026-10-28', verdict: 'cite only' });
const said = (wording, publisher, reported_on, extra = {}) => ({ wording, terms: null, old: false, provenance: prov(publisher, reported_on, extra.url || null), ...extra });
const cheque = (wording, publisher, reported_on, extra = {}) => said(wording, publisher, reported_on, {
  qualifier: 'as_stated', currency: null, currency_basis: null, currency_verified: false, review_flags: [], ...extra,
});
/** A recorded statement cell as D7748's `statementCell` serves it. */
const cell = (statements, extra = {}) => ({
  status: 'recorded', value: statements[0]?.wording ?? null, statements, past_statements: [], tied: false, old: false,
  source: { name: 'List', url: null }, as_of: statements[0]?.provenance?.reported_on ?? null, provenance: statements[0]?.provenance ?? null, ...extra,
});
const listed = { state: 'listed', values: {} };

const AVERAGE_USD = cheque('average first cheque $340k', 'Source A', '2025-10-20', { qualifier: 'average_first', currency: 'USD', currency_basis: 'source', currency_verified: true, point_cents: 34_000_000 });
const RANGE_EUR = cheque('€1m to €4m', 'Source B', '2025-07-09', { qualifier: 'range', currency: 'EUR', currency_basis: 'source', currency_verified: true, min_cents: 100_000_000, max_cents: 400_000_000 });
const SYMBOL_ONLY = cheque('$45k–$95k', 'Source A', '2025-07-09', { qualifier: 'range', currency: null, currency_basis: 'symbol_only', min_cents: 4_500_000, max_cents: 9_500_000 });
const UNSTATED = cheque('six figures, more for repeat founders?', 'Source B', '2025-10-20', { review_flags: ['trailing_question_mark'] });

test('a cheque reads in the source’s wording with its kind, its currency state and its source', () => {
  const one = cellView('cheque', cell([AVERAGE_USD]), listed);
  // Mutation checked: drop the qualifier tag → tags [].
  assert.deepEqual(one.statements.map((s) => [s.wording, s.tags, s.currency, s.normalised, s.source]),
    [['average first cheque $340k', ['Average first cheque'], 'USD · named by the source', null, 'Source A · reported 20 Oct 2025']]);
  assert.equal(one.note, null, 'one statement has no agreement note');
  // Both ends in a named currency: a normalised range beside the wording, in the source's currency.
  // Mutation checked: drop the normalised line from the cell → null.
  assert.equal(cellView('cheque', cell([RANGE_EUR]), listed).statements[0].normalised, 'Normalised range · €1m–€4m');
});

test('a currency the source did not name is given none: no code, no symbol turned into a name, no normalised range', () => {
  const symbol = cellView('cheque', cell([SYMBOL_ONLY]), listed).statements[0];
  // Mutation checked: drop how the currency is known → "Currency not verified" without its reason.
  assert.deepEqual([symbol.currency, symbol.normalised], ['Currency not verified · A currency symbol only', null]);
  const none = cellView('cheque', cell([UNSTATED]), listed).statements[0];
  assert.deepEqual([none.wording, none.tags, none.currency, none.flags], ['six figures, more for repeat founders?', ['As worded'], 'Currency not stated', ['The amount ends in a question mark']]);
  for (const s of [symbol, none]) assert.doesNotMatch(JSON.stringify(s), /\b(USD|EUR|GBP)\b|US\$|€|£|[Dd]ollar|[Ee]uro\b/, 'no currency name the source did not give');
});

test('a cell with two statements shows both with their sources, the latest marked; a tie marks none; agreement names each source', () => {
  const two = cellView('cheque', cell([AVERAGE_USD, RANGE_EUR]), listed);
  // Mutation checked: show only the leading statement → one statement.
  assert.deepEqual(two.statements.map((s) => [s.wording, s.source, s.lead]), [
    ['average first cheque $340k', 'Source A · reported 20 Oct 2025', true],
    ['€1m to €4m', 'Source B · reported 9 Jul 2025', false],
  ]);
  assert.equal(two.note, 'Sources disagree · the latest reported leads');
  // Mutation checked: mark the first as latest when tied → lead true.
  const tied = cellView('stage', cell([said('Seed', 'Source A', '2025-10-20'), said('Seed and Series A', 'Source B', '2025-10-20')], { tied: true, value: null }), listed);
  assert.deepEqual([tied.state, tied.note, tied.statements.map((s) => [s.wording, s.lead])],
    ['recorded', 'Sources disagree · same reported date, neither leads', [['Seed', false], ['Seed and Series A', false]]]);
  // Two sources stating the same geography: the wording once, each source named.
  const agree = cellView('geography', cell([said('DACH', 'Source B', '2025-10-20'), said('DACH', 'Source A', '2025-07-09')]), listed);
  // Mutation checked: drop the sources list for agreeing statements → null.
  assert.deepEqual([agree.note, agree.statements.map((s) => s.wording), agree.sources.map((x) => x.source)],
    ['2 sources state the same', ['DACH'], ['Source B · reported 20 Oct 2025', 'Source A · reported 9 Jul 2025']]);
  // The stage cell reads statements the same way (no merged or chosen value, no Unreadable for a tie).
  assert.deepEqual(cellView('stage', cell([said('Seed', 'Source B', '2025-10-20'), said('Seed and Series A', 'Source A', '2025-07-09')]), listed).statements.map((s) => s.wording), ['Seed', 'Seed and Series A']);
});

test('nothing is ranked, summed or converted: the Worker’s order is kept and no amount is added', () => {
  // The smaller cheque first, as the Worker served it (latest reported first), stays first.
  const small = cheque('from €200k', 'Source A', '2025-10-20', { qualifier: 'lower_bound', currency: 'EUR', currency_basis: 'source', currency_verified: true, min_cents: 20_000_000 });
  const big = cheque('US$2m to US$5m', 'Source B', '2025-07-09', { qualifier: 'range', currency: 'USD', currency_basis: 'source', currency_verified: true, min_cents: 200_000_000, max_cents: 500_000_000 });
  const v = cellView('cheque', cell([small, big]), listed);
  // Mutation checked: sort statements by amount (largest first) → the US$ range leads.
  assert.deepEqual(v.statements.map((s) => s.wording), ['from €200k', 'US$2m to US$5m']);
  // Each normalised range is in its own source's currency; nothing totals or converts them.
  assert.deepEqual(v.statements.map((s) => s.normalised), [null, 'Normalised range · US$2m–US$5m']);
  assert.equal(['rank', 'total', 'sum', 'converted', 'score'].some((k) => k in v), false);
  // A lower bound is never given an upper end.
  assert.doesNotMatch(JSON.stringify(v.statements[0]), /–|up to/);
  assert.deepEqual(statementLine(small, 'cheque').tags, ['Lower bound']);
});

test('a size with no mark prints with its code; a failed read says Unavailable; company cells are unchanged', () => {
  const size = cellView('size', { status: 'recorded', value: 4_000_000_000, currency: 'CHF', source: { name: 'L', url: null }, as_of: '2026-10-04' }, listed);
  assert.deepEqual([size.state, size.text, size.detail], ['recorded', 'CHF 40m', 'CHF']);
  // The statement read failed: the Worker leaves the cell out.
  // Mutation checked: read a missing cell as Not recorded → state not_recorded.
  assert.deepEqual(cellView('cheque', undefined, listed), { state: 'unreadable', text: null, reason: 'Unavailable' });
  assert.equal(cellView('geography', { status: 'not_recorded', reason: 'Not recorded: no source states where this vehicle invests' }, listed).state, 'not_recorded');
  // A company cell that happens to carry `statements` is read as main reads it.
  // Mutation checked: read statements for every key → the company revenue becomes a statements cell.
  const revenue = cellView('revenue', { status: 'recorded', value: 12_000_000, currency: 'EUR', statements: [said('x', 'S', '2025-01-01')], source: { name: 'Reg', url: 'https://example.org/r' }, as_of: '2026-01-01' }, listed);
  assert.equal(revenue.statements, undefined);
  assert.equal(revenue.source, 'Reg · as of 2026-01-01');
});

const FUND_ATTRS = [
  ['manager', 'Manager'], ['size', 'Reported size'], ['vintage', 'Vintage'], ['hq', 'Manager HQ'], ['focus', 'Stated focus'],
  ['fund_number', 'Label in the list'], ['stage', 'Investment stage'], ['geography', 'Investment geography'], ['cheque', 'Initial cheque'],
  ['source_use', 'Source use'], ['notable_lps', 'Notable LPs'], ['backing', 'EIF / EIFO'],
].map(([key, label]) => ({ key, label }));
const COMPANY_ATTRS = [['country', 'Country'], ['revenue', 'Revenue']].map(([key, label]) => ({ key, label }));
const rec = (value, extra = {}) => ({ status: 'recorded', value, source: { name: 'List', url: null }, as_of: '2026-10-04', ...extra });
const FUNDS = [
  { kind: 'fund', uid: 'nb', name: '[Northbank Seed I]', state: 'listed', comparisons: 1, values: {
    manager: rec('[Harbour Row Capital]'), stage: cell([said('Pre-seed and seed', 'Source A', '2025-03-12')]),
    geography: cell([said('Nordics and Baltics', 'Source B', '2025-08-04')]), cheque: cell([RANGE_EUR]),
  } },
  { kind: 'fund', uid: 'lv', name: '[Larchmont Ventures II]', state: 'listed', comparisons: 1, values: {
    manager: rec('[Harbor & Pine Partners]'),
    stage: cell([said('Seed', 'Source B', '2025-10-20'), said('Seed and Series A', 'Source A', '2025-07-09')]),
    geography: cell([said('DACH', 'Source B', '2025-10-20'), said('DACH', 'Source A', '2025-07-09')]),
    cheque: cell([AVERAGE_USD, RANGE_EUR]),
  } },
  // The statement read failed: the Worker leaves stage, geography and cheque out.
  { kind: 'fund', uid: 'au', name: '[Aurelia Seed Fund I]', state: 'listed', comparisons: 1, values: { manager: rec('[Aurelia Partners]') } },
];
const COMPANIES = [{ kind: 'company', uid: 'c1', name: 'Nebula Compute', state: 'listed', comparisons: 1, values: { country: rec('DE'), revenue: rec(12_000_000, { currency: 'EUR' }) } }];
const READ = {
  project: { uid: 'p1', status: 'in_progress' }, directory: { company: 'ok', fund: 'ok' }, attributes: { company: COMPANY_ATTRS, fund: FUND_ATTRS },
  limits: { members: 6, add: 25, title: 160 }, subjects: [...FUNDS, ...COMPANIES].map(({ values, ...s }) => s),
  comparisons: [
    { uid: 'kf', kind: 'fund', title: '[Seed round · Q1 2027]', created_at: '', updated_at: '', members: FUNDS },
    { uid: 'kc', kind: 'company', title: 'EU GPU', created_at: '', updated_at: '', members: COMPANIES },
  ],
};
const ok = (value) => ({ status: 'ok', value });

test('the rows show on the table, By attribute and By fund, every statement with its source; company comparisons as on main', async () => {
  const view = comparisonsView(ok(READ));
  // Mutation checked: drop the two rows from the page's reading → labels without them.
  assert.deepEqual(view.comparisons[0].rows.slice(6, 9).map((r) => r.label), ['Investment stage', 'Investment geography', 'Initial cheque']);
  assert.deepEqual(view.comparisons[1].rows.map((r) => [r.label, r.cells[0].text, r.cells[0].statements]), [['Country', 'DE', undefined], ['Revenue', 'EUR 12M', undefined]]);
  const m = await mountContracts(h(ProjectComparisons, { projectUid: 'p1', read: ok(READ), retry() {}, archived: false, onChanged() {} }), '/research/projects/p1/comparisons', { id: 1, role: 'founder' });
  try {
    await settle(m);
    // Desktop table.
    const chq = textOf(byTid(m, 'cell-kf-cheque-lv'));
    // Mutation checked: render only the first statement → no "€1m to €4m" or Source B.
    assert.match(chq, /Sources disagree · the latest reported leadsLatestaverage first cheque \$340kAverage first chequeUSD · named by the sourceSource A · reported 20 Oct 2025/);
    assert.match(chq, /€1m to €4mRangeNormalised range · €1m–€4mEUR · named by the sourceSource B · reported 9 Jul 2025$/);
    assert.equal(m.props(byTid(m, 'cell-kf-cheque-lv'))['data-agreement'], 'disagree');
    assert.equal(textOf(byTid(m, 'cell-kf-geography-lv')), '2 sources state the sameDACHSource B · reported 20 Oct 2025Source A · reported 9 Jul 2025');
    assert.match(textOf(byTid(m, 'cell-kf-stage-lv')), /SeedSource B · reported 20 Oct 2025.*Seed and Series ASource A · reported 9 Jul 2025/);
    assert.equal(textOf(byTid(m, 'cell-kf-cheque-au')), '! UnavailableRetry');
    assert.equal(textOf(byTid(m, 'cell-kc-revenue-c1')), `${view.comparisons[1].rows[1].cells[0].text}List · as of 2026-10-04`);
    // Phone, By attribute (the fund default is By attribute): step to Initial cheque.
    for (let i = 0; i < 8; i += 1) await press(m, 'button-attr-next-phone-kf');
    assert.match(textOf(byTid(m, 'attr-row-phone-kf-lv')), /average first cheque \$340k.*€1m to €4m.*Source B · reported 9 Jul 2025/);
    assert.match(textOf(byTid(m, 'attr-row-phone-kf-nb')), /€1m to €4mRangeNormalised range · €1m–€4m/);
    // Phone, By fund.
    await press(m, 'phone-layout-kf-fund');
    await press(m, 'button-fund-next-kf');
    const card = textOf(byTid(m, 'fund-card-kf-lv'));
    assert.match(card, /Investment geography2 sources state the sameDACH/);
    assert.match(card, /Initial chequeSources disagree/);
  } finally { await m.unmount(); }
});
