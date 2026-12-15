// D10475 (#10475): Raise › Match filters on the stage a fund invests at, where
// it invests and its first cheque in a stated currency (the directory's D7749
// mandate filters), labels a fund's headquarters as Headquarters, shows what
// each fund states, counts the funds whose cheque cannot be compared apart, and
// answers the Worker's 503 `mandate_unavailable` by offering the list without
// those three filters.
//
// Run with:
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/caprel_match_mandate_filters.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import CapRelMatch from '../src/pages/raise/caprel/CapRelMatch.jsx';
import { MATCH_FILTERS, changeFilters, readFilters, writeFilters } from '../src/pages/raise/caprel/capRelUrlFilters.js';
import { chequeApart, mandateLines, matchQuery } from '../src/pages/raise/caprel/capRelTabsModel.js';

const h = React.createElement;
const SRC = readFileSync(new URL('../src/pages/raise/caprel/CapRelMatch.jsx', import.meta.url), 'utf8');
const response = (body, status = 200) => ({ ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) });

/* ------------------------------------------------------------------ the address and the query */

test('MATCH_FILTERS round-trips stage, invests_in, cheque and cheque_currency through the address', () => {
  const search = '?project_id=3&stage=seed&invests_in=DE&cheque=500000&cheque_currency=USD';
  const f = readFilters(MATCH_FILTERS, search);
  assert.equal(f.stage, 'seed');
  assert.equal(f.invests_in, 'DE');
  assert.equal(f.cheque, '500000');
  assert.equal(f.cheque_currency, 'USD');
  assert.equal(writeFilters(MATCH_FILTERS, '?project_id=3', f).toString(), 'project_id=3&stage=seed&invests_in=DE&cheque=500000&cheque_currency=USD');
  // A region, `global`, `none`, and the worded / none cheque listings are the Worker's own values.
  assert.equal(readFilters(MATCH_FILTERS, '?invests_in=North%20America').invests_in, 'North America');
  assert.equal(readFilters(MATCH_FILTERS, '?invests_in=global&stage=none').invests_in, 'global');
  assert.equal(readFilters(MATCH_FILTERS, '?cheque=worded').cheque, 'worded');
  assert.equal(readFilters(MATCH_FILTERS, '?cheque=none').cheque, 'none');
  // A value the Worker would refuse reads as no filter and is never sent.
  assert.deepEqual(
    (({ stage, invests_in, cheque, cheque_currency }) => ({ stage, invests_in, cheque, cheque_currency }))(readFilters(MATCH_FILTERS, '?stage=round_z&invests_in=Atlantis&cheque=-5&cheque_currency=usd')),
    { stage: '', invests_in: '', cheque: '', cheque_currency: '' });
  assert.equal(readFilters(MATCH_FILTERS, `?cheque=${'9'.repeat(14)}`).cheque, '', 'above the Worker\'s 10^12 cap');
  // A mandate filter change sends the page back to the first, like every other filter.
  assert.equal(changeFilters(MATCH_FILTERS, '?project_id=3&offset=50', { stage: 'seed' }).toString(), 'project_id=3&stage=seed');
});

test('a cheque amount with no currency is not sent; a currency with no amount is not sent', () => {
  assert.deepEqual(matchQuery({ stage: 'seed', invests_in: 'DE', cheque: '500000', cheque_currency: 'USD' }),
    { stage: 'seed', invests_in: 'DE', cheque: '500000', cheque_currency: 'USD', limit: 25, offset: 0 });
  assert.deepEqual(matchQuery({ cheque: '500000' }), { limit: 25, offset: 0 }, 'an amount needs its currency');
  assert.deepEqual(matchQuery({ cheque_currency: 'USD' }), { limit: 25, offset: 0 }, 'a currency alone is no filter');
  assert.deepEqual(matchQuery({ cheque: 'worded', cheque_currency: 'USD' }), { cheque: 'worded', limit: 25, offset: 0 });
});

test('the page no longer says stage is not recorded, and the headquarters facet is not labelled Geography', () => {
  assert.ok(!SRC.includes('not recorded in the fund directory'), 'the stale "not a filter" sentence is gone');
  assert.ok(!/label="Geography"/.test(SRC), 'the headquarters facet is Headquarters');
  assert.match(SRC, /<Facet label="Headquarters" name="hq_country"/);
  assert.ok(!/RecordLabel>Geography</.test(SRC) && !/'Geography'/.test(SRC), 'no Geography column or record label');
});

/* ------------------------------------------------------------------ what a row states */

const OK = (o = {}) => ({
  status: 'ok',
  stage: { status: 'stated', terms: ['pre_seed', 'seed'], statements: [] },
  geography: { status: 'stated', terms: { countries: ['DE'], regions: ['Europe'] }, statements: [] },
  cheque: { status: 'comparable', statements: [{ wording: 'USD 250k - 1m', comparable: true, min_cents: 25_000_000, max_cents: 100_000_000, currency: 'USD' }] },
  ...o,
});

test('a row shows what the fund states, Not recorded where nothing is stated, and Unavailable when the statements cannot be read', () => {
  const m = mandateLines(OK());
  assert.equal(m.stage, 'Pre-seed, Seed');
  assert.equal(m.where, 'Europe, DE');
  assert.match(m.cheque, /^\$250,000(\.00)?–\$1,000,000(\.00)?$/);
  const none = mandateLines(OK({ stage: { status: 'not_recorded', terms: [] }, geography: { status: 'not_recorded', terms: { countries: [], regions: [] } }, cheque: { status: 'not_recorded', statements: [] } }));
  assert.deepEqual([none.stage, none.where, none.cheque], ['Not recorded', 'Not recorded', 'Not recorded']);
  assert.equal(mandateLines(OK({ cheque: { status: 'worded', statements: [{ wording: 'Flexible', comparable: false }] } })).cheque, 'Flexible');
  assert.equal(mandateLines({ status: 'unavailable', reason: 'Unavailable: the fund statements could not be read' }).stage, 'Unavailable');
});

test('with a cheque asked, the funds that cannot be compared are three counts of their own', () => {
  const d = { facets: { cheque: { currencies: [], worded: 2, none: 5 }, cheque_not_comparable: 3 } };
  assert.deepEqual(chequeApart(d, { cheque: '500000', cheque_currency: 'USD' }), { worded: 2, none: 5, otherCurrency: 1, currency: 'USD' });
  assert.equal(chequeApart(d, { cheque: 'worded' }), null);
  assert.equal(chequeApart(d, { cheque: '500000', cheque_currency: '' }), null);
});

/* ------------------------------------------------------------------ mounted */

const FUND = (uid, name, hq, mandate) => ({ uid, name, hq, sector_focus: 'Fintech', fund_size_cents: null, size_currency: null,
  fit: { code: 'fits', label: 'Fits', their_focus: 'Fintech', your_sector: 'Fintech' }, warm_paths: [], in_pipeline: null, mandate });
const READ = {
  items: [FUND('elsewhere', 'Elsewhere Partners', 'Paris', OK())],
  total: 1, limit: 25, offset: 0, mandate_status: 'ok',
  facets: {
    focus: [], hq_country: [{ value: 'DE', label: 'Germany', count: 3 }], size_band: [],
    stage: [{ value: 'seed', label: 'Seed', count: 4 }, { value: 'none', label: 'Stage not recorded', count: 1 }],
    invests_in: [{ value: 'Europe', vocabulary: 'region', label: 'Europe', count: 1 }, { value: 'DE', vocabulary: 'country', label: 'Germany', count: 4 }, { value: 'none', label: 'Where it invests not recorded', count: 0 }],
    cheque: { currencies: [{ currency: 'EUR', count: 1 }, { currency: 'USD', count: 2 }], worded: 1, none: 1 }, cheque_not_comparable: 2,
  },
  sector: 'Fintech', verified_investors: { count: 0 },
};
const UNAVAILABLE = { error: 'mandate_unavailable', message: 'Unavailable: the fund statements could not be read', detail: 'Unavailable: the fund statements could not be read' };

async function mounted(url, answer) {
  const restore = installDocument();
  const previous = { fetch: globalThis.fetch, matchMedia: globalThis.matchMedia };
  const calls = [];
  globalThis.fetch = async (u, options = {}) => { calls.push(String(u)); return answer(String(u), options); };
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  const where = { search: '' };
  const Spy = () => { where.search = useLocation().search; return null; };
  await act(async () => root.render(h(MemoryRouter, { initialEntries: [url] }, h(Routes, null,
    h(Route, { path: '/match', element: h(React.Fragment, null, h(CapRelMatch, { projectId: 3 }), h(Spy)) })))));
  const flush = () => act(async () => { for (let i = 0; i < 8; i += 1) await new Promise((r) => setTimeout(r, 0)); });
  await flush();
  const nodes = () => { const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)]; return walk(container); };
  const text = (n) => (n?.nodeType === 3 ? n.textContent : n?.childNodes?.length ? n.childNodes.map(text).join(' ') : n?.textContent || '');
  const props = (n) => Object.entries(n).find(([key]) => key.startsWith('__reactProps$'))?.[1] || {};
  const by = (id) => nodes().find((n) => props(n)['data-testid'] === id);
  return {
    calls, where, by, has: (id) => Boolean(by(id)),
    text: (id) => text(id ? by(id) : container).replace(/\s+/g, ' ').trim(),
    async click(id) { const n = by(id); assert.ok(n, `no ${id}`); await act(async () => props(n).onClick?.({ preventDefault() {} })); await flush(); },
    async change(id, value) { const n = by(id); assert.ok(n, `no ${id}`); await act(async () => props(n).onChange?.({ target: { value } })); await flush(); },
    async blur(id, value) { const n = by(id); assert.ok(n, `no ${id}`); await act(async () => { props(n).onChange?.({ target: { value } }); }); await act(async () => props(n).onBlur?.({ target: { value } })); await flush(); },
    async close() { await act(async () => root.unmount()); Object.assign(globalThis, previous); restore(); },
  };
}

const matchReads = (calls) => calls.filter((u) => u.includes('/capital-relationships/match?'));

test('mounted: the Stage and Invests in facets send their filters, and a row shows the fund\'s headquarters apart from where it invests', async () => {
  const v = await mounted('/match?project_id=3', () => response(READ));
  try {
    await v.change('caprel-match-filter-stage', 'seed');
    assert.match(matchReads(v.calls).at(-1), /[?&]stage=seed(&|$)/);
    await v.change('caprel-match-filter-invests_in', 'DE');
    assert.match(matchReads(v.calls).at(-1), /[?&]invests_in=DE(&|$)/);
    assert.match(v.where.search, /stage=seed/);
    assert.match(v.where.search, /invests_in=DE/);
    const row = v.text('caprel-match-row');
    assert.match(row, /Headquarters Paris/);
    assert.match(v.text('caprel-match-mandate'), /Invests in: Europe, DE/);
  } finally { await v.close(); }
});

test('mounted: an amount without a currency is not sent and the field says why; with a currency it is sent and the uncomparable funds are counted apart', async () => {
  const v = await mounted('/match?project_id=3', () => response(READ));
  try {
    const before = matchReads(v.calls).length;
    await v.blur('caprel-match-cheque-amount', '500000');
    assert.match(v.where.search, /cheque=500000/, 'the amount is kept in the address');
    assert.ok(matchReads(v.calls).slice(before).every((u) => !/[?&]cheque=/.test(u)), 'no read carries a cheque without its currency');
    assert.match(v.text('caprel-match-cheque-needs-currency'), /currency/i);
    await v.change('caprel-match-cheque-currency', 'USD');
    assert.match(matchReads(v.calls).at(-1), /[?&]cheque=500000&cheque_currency=USD/);
    assert.ok(!v.has('caprel-match-cheque-needs-currency'));
    const apart = v.text('caprel-match-cheque-apart');
    assert.match(apart, /1 stated in words, 1 with no cheque stated\s*,\s*1 stated only in another currency/);
    await v.click('caprel-match-list-worded');
    assert.match(matchReads(v.calls).at(-1), /[?&]cheque=worded(&|$)/);
    assert.ok(!/cheque_currency=/.test(matchReads(v.calls).at(-1)));
  } finally { await v.close(); }
});

test('mounted: a 503 mandate_unavailable says the three filters are unavailable and offers the list without them', async () => {
  const v = await mounted('/match?project_id=3&stage=seed&invests_in=DE', (u) => (/[?&](stage|invests_in|cheque)=/.test(u) ? response(UNAVAILABLE, 503) : response({ ...READ, mandate_status: 'unavailable', mandate_reason: UNAVAILABLE.message })));
  try {
    const alert = v.text('caprel-match-mandate-unavailable');
    assert.match(alert, /Stage, country and cheque filters are unavailable/);
    assert.match(alert, /could not be read/);
    assert.ok(!v.has('caprel-match-none'), 'never "no fund matches"');
    await v.click('caprel-match-without-mandate');
    const last = matchReads(v.calls).at(-1);
    assert.ok(!/[?&](stage|invests_in|cheque|cheque_currency)=/.test(last), last);
    assert.ok(!v.has('caprel-match-mandate-unavailable'));
    assert.ok(v.has('caprel-match-row'), 'the other filters keep working');
    assert.match(v.text('caprel-match-mandate-off'), /could not be read/);
  } finally { await v.close(); }
});
