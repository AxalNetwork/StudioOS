/**
 * D7758 (#7758) — Research › Funds directory, boards RFD-10 to RFD-12 of the
 * mandate canvas (D7031-p3): each record named by its served kind (D7744),
 * the Kind filter, the count line by kind, the reported-date sort and a row's
 * reported date (D7750), and coverage by Manager HQ region, kind and reported
 * year. Every record, list, count and date below is invented.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/research_fund_directory_kinds_7758.test.mjs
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

const read = await import('../src/pages/research/fundDirectoryRead.js');
const { FundDirectoryView, FundDetails, showLabel } = await import('../src/pages/research/FundDirectory.jsx');
const src = (p) => codeOnly(readFileSync(resolve(process.cwd(), p), 'utf8'));

const LIST = 'Invented List Kappa';
const NO_CCY = 'Not recorded: this list records no size in a known currency';
const row = (o) => ({ website: null, linkedin: null, hq: 'Testland', fund_number: null, fund_size_cents: null, size_currency: null,
  size_reason: 'Not recorded', fund_date: null, quarter: null, fund_year: null, sector_focus: null, notable_lps: null, eif: null, eifo: null,
  source_name: LIST, as_of: '2026-11-01', record_kind: null, ...o });
const VEH = row({ uid: 'k-veh', name: 'Larchmont Ventures', fund_number: 'II', record_kind: 'vehicle', fund_size_cents: 8_500_000_000,
  size_currency: 'USD', size_reason: undefined, fund_year: 2021, reported: { status: 'dated', date: '2021-06-30' } });
const MGR = row({ uid: 'k-mgr', name: 'Hollow Pine Partners', record_kind: 'manager', reported: { status: 'undated', date: null, reason: 'Not recorded: no full reported date' } });
const ACC = row({ uid: 'k-acc', name: 'Brightyard Accelerator', record_kind: 'accelerator', reported: { status: 'dated', date: '2031-02-01' } });
const RES = row({ uid: 'k-res', name: 'Founder Atlas', record_kind: 'resource', reported: { status: 'unavailable', reason: 'The fund statements could not be read.' } });
const NONE = row({ uid: 'k-none', name: 'Glass Lane', fund_size_cents: null, size_reason: NO_CCY, record_kind_reason: 'Kind not recorded',
  reported: { status: 'undated', date: null, reason: 'Not recorded' } });

const KIND_FACET = [
  { value: 'vehicle', label: 'Vehicle', count: 140 }, { value: 'manager', label: 'Manager', count: 58 },
  { value: 'accelerator', label: 'Accelerator', count: 9 }, { value: 'resource', label: 'Resource', count: 0 },
  { value: 'none', label: 'Kind not recorded', count: 2 },
];
const FACETS = { hq_country: [], focus: [], vintage: [], size_band: [], size_not_comparable: 0,
  eif: { backed: 0, not_backed: 0, unknown: 0 }, eifo: { backed: 0, not_backed: 0, unknown: 0 }, kind: KIND_FACET,
  stage: [], invests_in: [], cheque: null, cheque_not_comparable: null };
const COVERAGE = {
  total: 3180, as_of: '2026-11-01', fields: { size_by_currency: { USD: 900 }, hq: 3000, website: 0, sector_focus: 0, fund_year: 0, notable_lps: 0 },
  mandate: { status: 'ok', total: 3180, stage: 0, geography: 0, cheque: 0, manager: 0, cheque_comparable: 0 },
  kinds: [{ value: 'vehicle', label: 'Vehicle', count: 2604 }, { value: 'manager', label: 'Manager', count: 488 },
    { value: 'accelerator', label: 'Accelerator', count: 60 }, { value: 'resource', label: 'Resource', count: 0 }, { value: 'none', label: 'Kind not recorded', count: 28 }],
  hq_regions: { label: 'HQ region', basis: 'Invented basis.', values: [{ value: 'Europe', label: 'Europe', count: 1402 },
    { value: 'Oceania', label: 'Oceania', count: 0 }, { value: 'several', label: 'HQ in more than one region', count: 12 },
    { value: 'not_placed', label: 'HQ not placed', count: 30 }, { value: 'none', label: 'HQ not recorded', count: 1736 }] },
  reported_years: { status: 'ok', values: [{ value: '2026', label: '2026', count: 112 }, { value: '2021', label: '2021', count: 389 },
    { value: 'none', label: 'Reported date not recorded', count: 2679 }] },
};
const DATA = {
  items: [VEH, MGR, ACC, RES, NONE], total: 209, limit: 25, offset: 0, sort: 'name', size_currency: 'EUR', kind: null,
  mandate_status: 'ok', reported_undated: 947, reported_basis: 'Invented reported basis.', coverage: COVERAGE,
  sources: [{ name: LIST, title: 'Invented List Kappa', rows: 5 }], facets: FACETS, facets_unmapped: { hq_country: 0, focus: 0, stage: 0, invests_in: 0 },
};
const view = (props = {}) => {
  const html = renderToStaticMarkup(React.createElement(MemoryRouter, null, React.createElement(FundDirectoryView, {
    query: read.EMPTY_QUERY, onQuery() {}, search: '', onSearch() {}, facets: FACETS, selected: null,
    onSelect() {}, onClose() {}, result: { loading: false, error: null, data: DATA }, ...props,
  })));
  return { html, text: renderedText(html) };
};
const sheet = (item, data = DATA) => renderedText(renderToStaticMarkup(React.createElement(MemoryRouter, null, React.createElement(FundDirectoryView, {
  query: read.EMPTY_QUERY, onQuery() {}, search: '', onSearch() {}, facets: FACETS, onSelect() {}, onClose() {},
  result: { loading: false, error: null, data }, selected: item, drawer: { loading: false, error: null, data: { item, reports: [] } },
}))));

test('the count line names records and lists each served kind with its own count; no kind counts reads "records"', () => {
  assert.equal(read.matchLine(DATA).match, '209 records match: 140 fund vehicles, 58 managers, 9 accelerators, 2 with kind not recorded');
  // Mutation checked: summing the facet into "other" → the accelerator and not-recorded counts disappear.
  assert.equal(read.matchLine({ ...DATA, facets: { ...FACETS, kind: undefined } }).match, '209 records match');
  assert.equal(read.matchLine({ ...DATA, total: 1, facets: { ...FACETS, kind: undefined } }).match, '1 record matches');
  // With a kind asked, its own facet entry counts the whole list without it, so the line names that kind and the total.
  assert.equal(read.matchLine({ ...DATA, total: 58, kind: 'manager' }).match, '58 records match: 58 managers');
  assert.equal(read.matchLine({ ...DATA, total: 0 }).match, '0 records match');
  const { text } = view();
  assert.match(text, /209 records match: 140 fund vehicles, 58 managers, 9 accelerators, 2 with kind not recorded/);
  assert.doesNotMatch(text, /fund vehicles? match/);
});

test('no manager, accelerator or resource is called a fund vehicle: heading, rows, Sheet, Show button, empty line, intro', () => {
  const { html, text } = view();
  assert.match(html, /<th scope="col"[^>]*>Record · kind<\/th>/);
  assert.doesNotMatch(html, /Fund vehicle · manager/);
  // Each row's kind word, from the profile's words; a kind not recorded is the chip.
  const kinds = [...html.matchAll(/data-testid="fund-kind"[^>]*>([\s\S]*?)<\/span>(?:<\/span>)?/g)].map((m) => renderedText(m[1]));
  for (const w of ['Fund vehicle', 'Manager', 'Accelerator', 'Resource', 'Kind not recorded']) assert.ok(kinds.includes(w), `${w} is a row's kind`);
  assert.match(text, /Larchmont Ventures IIFund vehicle · Larchmont Ventures/);
  assert.match(text, /Hollow Pine PartnersManager/);
  // The Sheet's eyebrow is the record's kind.
  const mgrSheet = sheet(MGR);
  const mgrPanel = mgrSheet.slice(mgrSheet.lastIndexOf('Sources ('));
  assert.match(mgrPanel, /ManagerHollow Pine Partners/);
  assert.doesNotMatch(mgrPanel, /Fund vehicle/);
  assert.match(sheet(VEH), /Fund vehicleLarchmont Ventures II/);
  assert.match(sheet(NONE), /Kind not recordedGlass Lane/);
  // Phone Show button and the empty line.
  assert.equal(showLabel({ loading: false, error: null, data: DATA }), 'Show 209 records');
  const emptyHtml = view({ query: { ...read.EMPTY_QUERY, kind: 'manager' }, result: { loading: false, error: null, data: { ...DATA, items: [], total: 0 } } }).html;
  const empty = renderedText(emptyHtml.slice(emptyHtml.indexOf('data-testid="fund-directory-empty"'), emptyHtml.indexOf('data-testid="fund-directory-phone-bar"')));
  assert.match(empty, /No record matches with this filter\./);
  assert.doesNotMatch(empty, /fund vehicle/i);
  // The intro names the kinds the directory holds, from coverage.kinds; with none, records.
  assert.match(text, /Find the fund vehicles, managers and accelerators the public fund lists record/);
  assert.equal(read.introSubject({}), 'records');
  assert.equal(read.introSubject({ kinds: [{ value: 'vehicle', count: 0 }, { value: 'none', count: 9 }] }), 'records');
});

test('a manager\'s size, vintage and vehicle read Not applicable; a size with no recorded currency reads as RFD-11 draws it', () => {
  const s = sheet(MGR);
  assert.match(s, /Reported sizeNot applicableA manager record is not one vehicle\./);
  assert.match(s, /VintageNot applicableA manager record is not one vehicle\./);
  assert.match(s, /VehicleNot applicableA manager record is not one vehicle\./);
  assert.equal(read.sizeCellOf(MGR).state, 'na');
  assert.equal(read.sizeCellOf(VEH).text, 'US$85M');
  assert.deepEqual(read.sizeCellOf(NONE), { state: 'no_currency', text: null, currency: null, reason: NO_CCY });
  assert.equal(read.sizeCellOf(row({ record_kind: 'vehicle' })).state, 'none');
  assert.equal(read.vintageCellOf(ACC).state, 'na');
  assert.equal(read.vintageCellOf(row({ record_kind: 'vehicle' })).state, 'none');
  const { html } = view();
  assert.match(html, new RegExp(`title="${NO_CCY}" data-testid="fund-size-no-currency"><span[^>]*>Currency not recorded<`));
  assert.doesNotMatch(renderedText(html), /\bUS\$0|€0\b/, 'never a 0 for a size the list does not give');
});

test('the Kind filter sends its key, shows its facet counts and chip, survives reload and Back, and clears from its chip', () => {
  const q = { ...read.EMPTY_QUERY, kind: 'manager' };
  assert.equal(read.toParams(q).kind, 'manager');
  assert.equal('kind' in read.toParams(read.EMPTY_QUERY), false, 'no empty kind is sent');
  const back = read.queryFromSearch(read.searchFromQuery(q, 'view=directory'));
  assert.equal(back.kind, 'manager');
  assert.equal(read.searchFromQuery(q, 'view=directory').toString(), 'view=directory&kind=manager');
  assert.equal(read.queryFromSearch(new URLSearchParams('kind=DROP%20TABLE')).kind, '', 'a value that is not a kind word is dropped');
  assert.deepEqual(read.activeFilters(q, FACETS).map((f) => f.label), ['Kind: Manager']);
  assert.deepEqual(read.activeFilters({ ...read.EMPTY_QUERY, kind: 'none' }, FACETS).map((f) => f.label), ['Kind: not recorded']);
  assert.deepEqual(read.removeFilter('kind'), { kind: '' });
  // Options: each kind the answer counts, a kind with no count left out, the asked one kept.
  assert.deepEqual(read.kindOptions(FACETS, '').map((o) => [o.value, o.label, o.count]),
    [['vehicle', 'Fund vehicle', 140], ['manager', 'Manager', 58], ['accelerator', 'Accelerator', 9], ['none', 'Kind not recorded', 2]]);
  assert.ok(read.kindOptions(FACETS, 'resource').some((o) => o.value === 'resource'));
  const { html } = view({ query: q });
  assert.match(html, /<label for="fd-kind"[^>]*>Kind<\/label><select id="fd-kind"/);
  assert.match(html, /<option value="manager" selected="">Manager \(58\)<\/option>/);
  assert.match(html, /aria-label="Remove filter Kind: Manager"/);
  // The phone's filter sheet holds it too.
  const phone = view({ query: q, filtersOpen: true }).html;
  assert.match(phone, /<select id="fds-kind"/);
  // Not built when the answer serves no kind facet and none is asked.
  const without = view({ facets: { ...FACETS, kind: undefined }, result: { loading: false, error: null, data: { ...DATA, facets: { ...FACETS, kind: undefined } } } }).html;
  assert.doesNotMatch(without, /id="fd-kind"/);
  // Zero results: removing the kind filter would show the facet's whole count.
  assert.equal(read.zeroHint(q, FACETS).text, 'Removing the kind filter would show 209 records.');
});

test('the reported-date sort is offered, kept in the address, and says how many rows are undated', () => {
  assert.ok(read.SORT_OPTIONS.some(([v, l]) => v === '-reported' && l === 'Reported date, newest first'));
  assert.ok(read.SORT_OPTIONS.some(([v]) => v === 'reported'));
  const q = { ...read.EMPTY_QUERY, sort: '-reported' };
  assert.equal(read.searchFromQuery(q).get('sort'), '-reported');
  assert.equal(read.queryFromSearch(new URLSearchParams('sort=-reported')).sort, '-reported');
  assert.equal(read.toParams(q).sort, '-reported');
  assert.equal(read.sortShort('-reported'), 'Reported ↓');
  assert.deepEqual(read.reportedSortLine(q, DATA), { title: 'Sorted by reported date, newest first.', body: 'Rows with no reported date come last: 947 of 209.' });
  assert.equal(read.reportedSortLine(read.EMPTY_QUERY, DATA), null);
  assert.equal(read.reportedSortLine(q, { ...DATA, reported_undated: null }), null, 'an answer that cannot count them says nothing');
  const { html, text } = view({ query: q });
  assert.match(html, /<option value="-reported" selected="">Reported date, newest first<\/option>/);
  assert.match(text, /Sorted by reported date, newest first\. Rows with no reported date come last: 947 of 209\./);
  assert.equal((view({ query: q, sortOpen: true }).html.match(/name="fd-sort-phone"/g) || []).length, 8);
});

test('a row prints its served reported date, undated or unavailable state, with no age and no clock', () => {
  assert.deepEqual(read.reportedOf(VEH), { state: 'dated', text: 'Reported 30 Jun 2021', date: '2021-06-30' });
  assert.equal(read.reportedOf(ACC).text, 'Reported 1 Feb 2031', 'a future date is shown as recorded, with no age');
  assert.equal(read.reportedOf(MGR).state, 'undated');
  assert.equal(read.reportedOf(RES).state, 'unavailable');
  assert.equal(read.reportedOf(row({})), null);
  const { html, text } = view();
  assert.match(html, /data-testid="fund-reported" data-state="dated"[^>]*>Reported <span class="font-mono">30 Jun 2021<\/span>/);
  assert.match(html, /data-testid="fund-reported" data-state="undated"[^>]*>Reported date not recorded</);
  assert.match(html, /data-testid="fund-reported" data-state="unavailable"[^>]*>[\s\S]*?Unavailable[\s\S]*?Reported date unavailable/);
  assert.doesNotMatch(text, /years? ago|Old record|Stale/);
  for (const f of ['frontend/src/pages/research/fundDirectoryRead.js', 'frontend/src/pages/research/FundDirectory.jsx']) {
    assert.doesNotMatch(src(f), /Date\.now\(|new Date\(/, `${f} reads no clock`);
  }
});

test('coverage prints the answer\'s region, kind and year counts and the inventory sentence; unavailable is not zero', () => {
  const c = read.ageCoverage(COVERAGE);
  assert.deepEqual(c.boxes.map((b) => b.key), ['hq', 'kind', 'year']);
  assert.deepEqual(c.boxes[0].rows.map((r) => [r.label, r.n]), [['Europe', 1402], ['HQ in more than one region', 12], ['HQ not placed', 30], ['HQ not recorded', 1736]]);
  assert.deepEqual(c.boxes[1].rows.map((r) => [r.label, r.n]), [['Fund vehicle', 2604], ['Manager', 488], ['Accelerator', 60], ['Kind not recorded', 28]]);
  assert.deepEqual(c.boxes[2].rows.map((r) => [r.label, r.n]), [['2026', 112], ['2021', 389], ['Reported date not recorded', 2679]]);
  const { html, text } = view();
  assert.match(text, /By Manager HQ regionWhere the manager is based, not where it invests\./);
  assert.match(text, /Europe1,402 \/ 3,180/);
  assert.match(text, /By kindFund vehicle2,604 \/ 3,180/);
  assert.match(text, /By reported year2026112 \/ 3,180/);
  assert.match(html, /data-testid="fund-directory-inventory"[^>]*>These lists are not a current worldwide inventory of active funds\./);
  const un = view({ result: { loading: false, error: null, data: { ...DATA, coverage: { ...COVERAGE, reported_years: { status: 'unavailable', reason: 'x' } } } } }).html;
  assert.match(un, /data-testid="fund-directory-coverage-by-year"[\s\S]*?Unavailable[\s\S]*?They are not zero\./);
  // An older answer with none of the three blocks draws none of them.
  assert.equal(read.ageCoverage({ total: 5 }).boxes.length, 0);
});

test('the search label names what the Worker\'s q matches; a failed read still says Unavailable', () => {
  const { html } = view();
  assert.match(html, /<label for="fd-q"[^>]*>Search names, vehicle labels and stated managers<\/label>/);
  const failed = view({ result: { loading: false, error: 'Network down', data: null } }).text;
  assert.match(failed, /UnavailableRead failed/);
  assert.doesNotMatch(failed, /records match/);
});

test('the kind names come from the answer: an unknown served kind reads by its own label, the page holds no kind list', () => {
  const facets = { ...FACETS, kind: [{ value: 'syndicate', label: 'Syndicate', count: 4 }] };
  assert.equal(read.kindWord('syndicate', facets), 'Syndicate');
  assert.equal(read.matchLine({ ...DATA, total: 4, facets }).match, '4 records match: 4 syndicates');
  assert.doesNotMatch(src('frontend/src/pages/research/fundDirectoryRead.js'), /\['vehicle', ?'manager'/);
});

test('FundDetails of a vehicle keeps its size and vintage', () => {
  const text = renderedText(renderToStaticMarkup(React.createElement(MemoryRouter, null, React.createElement(FundDetails, { item: VEH }))));
  assert.match(text, /Reported sizeUS\$85m USD/);
  assert.match(text, /Vintage2021/);
  assert.doesNotMatch(text, /Not applicable/);
});
