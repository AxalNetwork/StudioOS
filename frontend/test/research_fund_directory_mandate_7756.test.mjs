/**
 * D7756 (#7756) — Research › Funds directory, the mandate boards of the
 * directory canvas (RFD-08 and RFD-09, with their states on RFD-13 to RFD-16):
 * the Investment stage, Invests in and Cheque filters as D7749 serves them,
 * their chips and facet counts, the lines that say what each leaves out with
 * Show them, a row's and a phone card's stage, geography and cheque with a
 * source chip, and mandate coverage. Every fixture below is invented.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/research_fund_directory_mandate_7756.test.mjs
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
const { FundDirectoryView, FundDetails } = await import('../src/pages/research/FundDirectory.jsx');
const next = await import('../src/lib/pendingNext.js');
const src = (p) => codeOnly(readFileSync(resolve(process.cwd(), p), 'utf8'));

const LIST = 'Sample List Alpha';
const prov = (reported) => ({ source_name: LIST, source_url: 'https://example.org/alpha', reported_on: reported, imported_on: '2026-11-01' });
const stated = { status: 'ok',
  stage: { status: 'stated', terms: ['pre_seed', 'seed'], source_count: 2, statements: [{ wording: 'Pre-seed and seed', qualifier: null, terms: ['pre_seed', 'seed'], provenance: prov('2024-03-14') }] },
  geography: { status: 'stated', terms: { countries: ['ZZ'], regions: ['Europe'] }, source_count: 1, statements: [{ wording: 'Europe', qualifier: null, terms: ['Europe'], provenance: prov('2024-03-14') }] },
  cheque: { status: 'comparable', terms: ['USD'], source_count: 1, statements: [{ wording: '$275k to $1.2m', qualifier: 'range', min_cents: 27_500_000, max_cents: 120_000_000, point_cents: null, currency: 'USD', currency_basis: 'stated', comparable: true, provenance: prov('2024-03-14') }] },
};
const worded = { status: 'ok',
  stage: { status: 'unmapped', terms: [], source_count: 1, statements: [{ wording: 'Very early rounds', qualifier: null, terms: [], provenance: prov('2023-01-05') }] },
  geography: { status: 'not_recorded', terms: { countries: [], regions: [] }, source_count: 0, statements: [], reason: 'Not recorded: no served source states this' },
  cheque: { status: 'worded', terms: [], source_count: 1, statements: [{ wording: 'average first cheque 340k', qualifier: 'average_first', min_cents: null, max_cents: null, point_cents: 34_000_000, currency: null, currency_basis: 'not_stated', comparable: false, provenance: prov('2023-01-05') }] },
};
const nothing = { status: 'ok',
  stage: { status: 'not_recorded', terms: [], source_count: 0, statements: [] },
  geography: { status: 'not_recorded', terms: { countries: [], regions: [] }, source_count: 0, statements: [] },
  cheque: { status: 'not_recorded', terms: [], source_count: 0, statements: [] },
};
const row = (o) => ({ website: null, linkedin: null, hq: 'Testland', fund_number: 'I', fund_size_cents: null, fund_date: null, quarter: null,
  fund_year: 2022, sector_focus: null, notable_lps: null, eif: null, eifo: null, size_currency: null, source_name: LIST, as_of: '2026-11-01', ...o });
const ONE = row({ uid: 'sample-one-i', name: 'Sample One', mandate: stated });
const TWO = row({ uid: 'sample-two-i', name: 'Sample Two', mandate: worded });
const THREE = row({ uid: 'sample-three-i', name: 'Sample Three', mandate: nothing });
const FACETS = {
  hq_country: [], focus: [], vintage: [], size_band: [], size_not_comparable: 0,
  eif: { backed: 0, not_backed: 0, unknown: 3 }, eifo: { backed: 0, not_backed: 0, unknown: 3 },
  // Counts that do not add up to the total: a record that states two stages counts under each.
  stage: [{ value: 'pre_seed', label: 'Pre-seed', count: 7 }, { value: 'seed', label: 'Seed', count: 9 }, { value: 'none', label: 'Stage not recorded', count: 14 }],
  invests_in: [{ value: 'Europe', vocabulary: 'region', label: 'Europe', count: 23 }, { value: 'ZZ', vocabulary: 'country', label: 'Zedland', count: 6 }, { value: 'none', label: 'Where it invests not recorded', count: 11 }],
  cheque: { currencies: [{ currency: 'EUR', count: 4, min_cents: 1, max_cents: 2 }, { currency: 'USD', count: 12, min_cents: 1, max_cents: 2 }], worded: 5, none: 17 },
  cheque_not_comparable: 8,
};
const DATA = {
  items: [ONE, TWO, THREE], total: 3, limit: 25, offset: 0, sort: 'name', size_currency: 'EUR', mandate_status: 'ok',
  coverage: { total: 3180, as_of: '2026-11-01', fields: { size_eur: 0, hq: 0, website: 0, sector_focus: 0, fund_year: 0, notable_lps: 0 },
    mandate: { status: 'ok', total: 3180, stage: 1512, geography: 1128, cheque: 906, manager: 1322, cheque_comparable: 612 } },
  sources: [{ name: LIST, title: 'Sample List Alpha (invented)', publisher: 'Sample Publisher', published_url: 'https://example.org/alpha-list', rows: 3 }],
  facets: FACETS, facets_unmapped: { hq_country: 0, focus: 0, stage: 3, invests_in: 0 },
};
const Q = { ...read.EMPTY_QUERY, stage: 'seed', invests_in: 'Europe', cheque: '500000', cheque_currency: 'USD' };
const view = (props = {}) => {
  const html = renderToStaticMarkup(React.createElement(MemoryRouter, null, React.createElement(FundDirectoryView, {
    query: Q, onQuery() {}, search: '', onSearch() {}, facets: FACETS, selected: null,
    onSelect() {}, onClose() {}, result: { loading: false, error: null, data: DATA }, ...props,
  })));
  return { html, text: renderedText(html) };
};

test('each filter sends its D7749 key; an amount only with its currency, a currency never alone', () => {
  const p = read.toParams(Q);
  assert.deepEqual([p.stage, p.invests_in, p.cheque, p.cheque_currency], ['seed', 'Europe', '500000', 'USD']);
  const noCcy = read.toParams({ ...read.EMPTY_QUERY, cheque: '500000' });
  assert.equal('cheque' in noCcy || 'cheque_currency' in noCcy, false, 'no amount without a currency: there is no default');
  const ccyOnly = read.toParams({ ...read.EMPTY_QUERY, cheque_currency: 'USD' });
  assert.equal('cheque_currency' in ccyOnly, false, 'a currency alone is refused by the Worker, so it is not sent');
  assert.deepEqual(read.toParams({ ...read.EMPTY_QUERY, cheque: 'worded', cheque_currency: 'USD' }).cheque, 'worded');
  assert.equal('cheque_currency' in read.toParams({ ...read.EMPTY_QUERY, cheque: 'worded', cheque_currency: 'USD' }), false);
  assert.equal(read.toParams({ ...read.EMPTY_QUERY, stage: 'none' }).stage, 'none');
  assert.equal(read.chequeAmount('US$ 1,500,000'), '1500000');
});

test('the filters survive a reload and Back to results; a bad address value is dropped', () => {
  const s = read.searchFromQuery(Q, 'view=directory');
  assert.equal(s.toString(), 'view=directory&stage=seed&invests_in=Europe&cheque=500000&cheque_currency=USD');
  const back = read.queryFromSearch(s);
  assert.deepEqual([back.stage, back.invests_in, back.cheque, back.cheque_currency], ['seed', 'Europe', '500000', 'USD']);
  assert.equal(read.queryFromSearch(new URLSearchParams('cheque=500000')).cheque, '', 'an amount with no currency is dropped');
  assert.equal(read.queryFromSearch(new URLSearchParams('cheque=lots')).cheque, '');
  assert.equal(read.queryFromSearch(new URLSearchParams('cheque=none')).cheque, 'none');
  // Back to results is the address itself (D4612), so it carries the new keys with the rest.
  const dir = src('frontend/src/pages/research/FundDirectory.jsx');
  assert.match(dir, /opened=\{opened\} backTo=\{`\$\{location\.pathname\}\$\{location\.search\}`\}/);
});

test('a signed-out link with the new keys returns to the same list, or says its filters were dropped', () => {
  const search = `?${read.searchFromQuery(Q, 'view=directory')}`;
  assert.equal(next.loginRedirectFor({ pathname: '/research/funds', search }), `/login?next=${encodeURIComponent(`/research/funds${search}`)}`);
  const long = `?${read.searchFromQuery({ ...Q, q: 'x'.repeat(190) }, 'view=directory')}`;
  assert.equal(next.loginRedirectFor({ pathname: '/research/funds', search: long }),
    `/login?next=${encodeURIComponent(`/research/funds?view=directory&${next.FUNDS_FILTERS_DROPPED}=1`)}`);
});

test('chips name each filter and clear from their own chip', () => {
  const chips = read.activeFilters(Q, FACETS).map((f) => f.label);
  assert.deepEqual(chips.slice(0, 3), ['Investment stage: Seed', 'Invests in: Europe (region)', 'Cheque: US$500,000 (USD)']);
  assert.deepEqual(read.activeFilters({ ...read.EMPTY_QUERY, stage: 'none', invests_in: 'none', cheque: 'worded' }, FACETS).map((f) => f.label),
    ['Investment stage: states no stage', 'Invests in: states no investment geography', 'Cheque: worded, not a range or a bound']);
  assert.deepEqual(read.removeFilter('stage'), { stage: '' });
  assert.deepEqual(read.removeFilter('invests_in'), { invests_in: '' });
  assert.deepEqual(read.removeFilter('cheque'), { cheque: '', cheque_currency: '' });
  const { html } = view();
  assert.match(html, /aria-label="Remove filter Investment stage: Seed"/);
  assert.match(html, /aria-label="Remove filter Cheque: US\$500,000 \(USD\)"/);
});

test('each option prints the count the answer gave; the count line prints the answer\'s total', () => {
  const { html, text } = view();
  assert.match(html, /<option value="seed" selected="">Seed \(9\)<\/option>/);
  assert.match(html, /<option value="pre_seed">Pre-seed \(7\)<\/option>/);
  assert.match(html, /<option value="none">Stage not recorded \(14\)<\/option>/);
  assert.match(html, /<optgroup label="Regions"><option value="Europe" selected="">Europe \(23\)<\/option><\/optgroup>/);
  assert.match(html, /<optgroup label="Countries"><option value="ZZ">Zedland \(6\)<\/option><\/optgroup>/);
  assert.match(html, /<option value="USD" selected="">USD \(12\)<\/option>/);
  assert.match(text, /3 fund vehicles match/);
  assert.match(html, />Manager HQ<span[^>]*> · where based<\/span>/, 'Manager HQ says it is where the manager is based');
  assert.match(html, /aria-label="Cheque you need, in USD"/);
  // No currency chosen: the amount is off, with no default currency.
  const off = view({ query: read.EMPTY_QUERY }).html;
  assert.match(off, /<input id="fd-cheque"[^>]*disabled=""[^>]*aria-label="Cheque you need: choose a currency first"/);
});

test('what each filter leaves out, from the answer\'s own counts, each with Show them', () => {
  const lines = read.mandateExclusions(Q, DATA);
  assert.deepEqual(lines.map((l) => l.key), ['stage', 'invests_in', 'cheque_not_comparable', 'cheque_none']);
  assert.equal(lines[0].text, '14 records that match your other filters state no stage.');
  assert.equal(lines[0].note, '3 records state a stage worded in a way the filter cannot place, counted in neither.');
  assert.deepEqual(lines[0].show.patch, { stage: 'none' });
  assert.equal(lines[1].text, '11 records that match your other filters state no investment geography.');
  assert.deepEqual(lines[1].show.patch, { invests_in: 'none' });
  assert.equal(lines[2].text, '8 cheques cannot be compared in USD: an average, a typical amount, no stated currency, or another currency.');
  assert.equal(lines[2].note, '5 of them are worded, not a range or a bound.');
  assert.deepEqual(lines[2].show.patch, { cheque: 'worded' });
  assert.equal(lines[3].text, '17 records state no cheque.');
  assert.deepEqual(lines[3].show.patch, { cheque: 'none' });
  const { html } = view();
  assert.match(html, /data-testid="fund-directory-show-stage" aria-label="Show them: the 14 records that state no stage"[^>]*>Show them</);
  assert.match(html, /data-testid="fund-directory-show-cheque_not_comparable" aria-label="Show them: the 5 records whose cheque is worded"/);
  // The other side in force, or a store that cannot be read: no line.
  assert.deepEqual(read.mandateExclusions({ ...Q, stage: 'none', invests_in: '', cheque: '' }, DATA), []);
  assert.deepEqual(read.mandateExclusions(Q, { ...DATA, mandate_status: 'unavailable' }), []);
  // After Show them, the swap is said with the answer's own total, and holds only while that side is the filter.
  assert.deepEqual(read.swapLine('stage', { total: 14 }), { title: 'Showing the 14 records that state no stage.', body: 'Your other filters are kept. Remove its chip to go back.' });
  assert.equal(read.swapInForce('stage', { stage: 'none' }), true);
  assert.equal(read.swapInForce('stage', { stage: 'seed' }), false);
  const swapped = view({ query: { ...Q, stage: 'none' }, swapped: 'stage' }).text;
  assert.match(swapped, /Showing the 3 records that state no stage\.Your other filters are kept/);
  const dir = src('frontend/src/pages/research/FundDirectory.jsx');
  assert.match(dir, /onShowMandate=\{\(key, patch\) => \{ focusResults\.current = true; setSwapped\(key\); change\(patch\); \}\}/);
});

test('no summed hint for stage or geography at zero results', () => {
  const zero = { ...DATA, items: [], total: 0 };
  assert.equal(read.zeroHint(Q, FACETS), null);
  const { text } = view({ result: { loading: false, error: null, data: zero } });
  assert.doesNotMatch(text, /Removing/);
  assert.doesNotMatch(text, /\b(16|30|29|40)\b records/, 'no option counts are added');
  assert.match(text, /14 records that match your other filters state no stage\./);
});

test('a row and a phone card carry the answer\'s stage, geography and cheque, each with a source chip', () => {
  const m = read.mandateOf(ONE, DATA);
  assert.equal(m.state, 'ok');
  assert.deepEqual(m.facts.map((f) => [f.label, f.text]), [['Stage', 'Pre-seed, Seed'], ['Invests in', 'Europe (region), Zedland'], ['Cheque', 'US$275k to US$1.2m']]);
  const { html, text } = view();
  assert.match(text, /StagePre-seed, SeedSample Publisher · reported 14 Mar 20242 sources/);
  assert.match(text, /ChequeUS\$275k to US\$1\.2m · a range in USD/);
  assert.match(html, /<a href="https:\/\/example\.org\/alpha-list"[^>]*data-testid="fund-source-chip">Sample Publisher · reported 14 Mar 2024<\/a>/);
  assert.match(html, />Stage · invests in · cheque</);
  // The phone cards hold the same facts.
  const cards = html.slice(html.indexOf('data-testid="fund-directory-cards"'), html.indexOf('</ul>', html.indexOf('data-testid="fund-directory-cards"')));
  assert.match(renderedText(cards), /StagePre-seed, Seed/);
});

test('a worded cheque and an unplaced stage read as the source worded them, never as bounds', () => {
  const m = read.mandateOf(TWO, DATA);
  const [stage, geo, cheque] = m.facts;
  assert.deepEqual([stage.text, stage.worded], ['Very early rounds', true]);
  assert.equal(geo.state, 'not_recorded');
  assert.deepEqual([cheque.text, cheque.note, cheque.comparable], ['average first cheque 340k', 'an average first cheque · currency not verified', false]);
  const { text } = view();
  assert.match(text, /Cheque“average first cheque 340k” · an average first cheque · currency not verified/);
  assert.doesNotMatch(text, /US\$340k|from US\$340k|up to US\$340k/);
  // A row that states none reads Not recorded once; a block that could not be read is Unavailable.
  assert.equal(read.mandateOf(THREE, DATA).state, 'none');
  assert.match(text, /Not recordedNo source states a stage, a place or a cheque for this record\./);
  assert.equal(read.mandateOf({ ...ONE, mandate: { status: 'unavailable' } }, DATA).state, 'unavailable');
});

test('coverage reads coverage.mandate; the fixed sentence only at zero; unavailable says Unavailable', () => {
  const { text } = view();
  assert.match(text, /Stage1,512 \/ 3,180/);
  assert.match(text, /Investment geography1,128 \/ 3,180/);
  assert.match(text, /Cheque906 \/ 3,180612 of them can be compared/);
  assert.match(text, /Stated manager1,322 \/ 3,180/);
  assert.doesNotMatch(text, new RegExp(read.STAGE_REASON.replace(/[.]/g, '\\.')));
  const zero = { ...DATA, coverage: { ...DATA.coverage, mandate: { ...DATA.coverage.mandate, stage: 0 } } };
  assert.ok(view({ result: { loading: false, error: null, data: zero } }).text.includes(`StageNot recorded${read.STAGE_REASON}`));
  const down = { ...DATA, mandate_status: 'unavailable', facets: { ...FACETS, stage: [], invests_in: [], cheque: null, cheque_not_comparable: null },
    coverage: { ...DATA.coverage, mandate: { status: 'unavailable', reason: 'Unavailable' } }, items: [{ ...ONE, mandate: { status: 'unavailable' } }] };
  const u = view({ query: read.EMPTY_QUERY, result: { loading: false, error: null, data: down }, facets: down.facets });
  assert.match(u.text, /Stage, investment geography and cheque!?Unavailable/);
  assert.doesNotMatch(u.text, /Stage1,512/);
  assert.match(u.text, /Stage, geography and cheque could not be read\. The list and the other filters still answer; these three are off until they do\.Retry/);
  assert.match(u.html, /<select id="fd-stage"[^>]*disabled=""/);
  // Nothing recorded: not offered as a filter.
  const none = { ...DATA, coverage: { ...DATA.coverage, mandate: { ...DATA.coverage.mandate, stage: 0, geography: 0, cheque: 0 } } };
  const n = view({ query: read.EMPTY_QUERY, result: { loading: false, error: null, data: none } });
  assert.match(n.text, /Investment stage, Invests in and Cheque: no list records them, so they are not offered as filters\./);
  assert.doesNotMatch(n.html, /id="fd-stage"/);
});

test('a Sheet answer without proposed no longer says no fund records a stage', () => {
  const sheet = renderedText(renderToStaticMarkup(React.createElement(MemoryRouter, null, React.createElement(FundDetails, { item: ONE }))));
  assert.doesNotMatch(sheet, /records no stage for any fund/);
  assert.match(sheet, /Investment stageNot recordedThis fund’s read did not answer its stage\./);
});

test('a failed list read still says Unavailable with Try again and never Not recorded; the filters are kept', () => {
  const { text } = view({ result: { loading: false, error: 'The fund directory could not be read.', data: null } });
  assert.match(text, /Unavailable/);
  assert.match(text, /Try again/);
  assert.match(text, /Your filters are kept: Investment stage: Seed · Invests in: Europe \(region\) · Cheque: US\$500,000 \(USD\)/);
  const results = text.slice(text.indexOf('The fund directory did not answer'), text.indexOf('Try again'));
  assert.doesNotMatch(results, /Not recorded/);
  assert.doesNotMatch(text, /fund vehicles match/);
});

test('the phone sheet holds every new control at 390, with 44px targets and nothing set wider than the sheet', () => {
  const { html } = view({ filtersOpen: true });
  const sheet = html.slice(html.indexOf('data-testid="fd-filter-sheet"'));
  for (const id of ['fds-stage', 'fds-invests', 'fds-cheque']) assert.match(sheet, new RegExp(`id="${id}"`));
  assert.match(sheet, /role="radiogroup" aria-label="Cheque currency"/);
  assert.match(sheet, /name="fds-cheque-currency" checked="" value="USD"/);
  assert.match(sheet, /<label class="[^"]*min-h-\[44px\][^"]*"><input type="radio" class="sr-only" name="fds-cheque-currency"/);
  assert.match(sheet, /Not Manager HQ, which is where the manager is based\./);
  assert.doesNotMatch(sheet, /min-w-\[(3|4|5|6|7|8|9)\d\dpx\]|w-\[(4|5|6|7|8|9)\d\dpx\]/, 'no fixed width wider than a 390 screen');
});
