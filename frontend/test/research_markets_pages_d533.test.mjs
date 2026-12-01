/**
 * D533 (#1080) — the Markets and Geographies pages, to the D546 canvases.
 *
 * Each section is rendered in each state of its read: loading, unreadable
 * (the read failed), empty (it worked and holds nothing) and ready. The
 * distinction the pages exist to hold is the one between the middle two: a
 * failed read must never print as "none", and nothing a source does not hold
 * may print as a number.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';

import {
  PublicPanel, WhereBased, LatestSignals, Readings, sectorSlug,
} from '../src/pages/research/MarketDirectoryZone.jsx';
import { CoverageNote, DirectoryBody } from '../src/pages/research/MarketDirectory.jsx';
import { readMarketQuery } from '../src/pages/research/marketDirectoryQuery.js';
import GeographiesZone, { GeographiesList } from '../src/pages/research/GeographiesZone.jsx';
import { GeographyBody, GeographyState, euroMillions, backingLabel } from '../src/pages/research/GeographyProfile.jsx';
import { researchMarketsApi } from '../src/lib/api/researchMarkets.js';
import { zoneActionsFor } from '../src/workspaces/zoneActionsByRole.js';
import { mountContracts } from './_contracts_dom.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8');
const html = (el) => renderToStaticMarkup(h(MemoryRouter, null, el));
const text = (el) => html(el).replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');

const loading = { status: 'loading', data: null };
const unreadable = { status: 'unreadable', data: null };
const ready = (data) => ({ status: 'ready', data });

const MARKETS = {
  total: 3,
  items: [
    { slug: 'fintech', name: 'FinTech', mi_sector: 'Fintech / DeFi', company_count: 3, supplied_count: 900, as_of: '2026-09-30' },
    { slug: 'payments', name: 'Payments', mi_sector: 'Fintech / DeFi', company_count: 0, supplied_count: 10, as_of: '2026-09-30' },
    { slug: 'fashion', name: 'Fashion', mi_sector: null, company_count: 0, supplied_count: 50, as_of: '2026-09-30' },
  ],
};

// ---- Markets ---------------------------------------------------------------

test('the sector slug is the tracked sector\'s own name, slugged', () => {
  assert.equal(sectorSlug('Data / Analytics'), 'data-analytics');
  assert.equal(sectorSlug('Fintech / DeFi'), 'fintech-defi');
});

// D7171 (#7171) replaced the private tab's grouped list with the paged
// directory; its states are drawn by `DirectoryBody`, from the Worker's totals.
test('the market directory: each state, and the totals the API sends', () => {
  const view = readMarketQuery(new URLSearchParams(''));
  const body = (markets) => text(h(DirectoryBody, { markets, view, onPatch: () => {} }));
  assert.match(body(loading), /Reading the markets/);
  const bad = body(unreadable);
  assert.match(bad, /could not be read/);
  assert.doesNotMatch(bad, /No markets/, 'a failed read is not "none"');
  assert.match(body(ready({ total: 0, directory_total: 0, items: [] })), /No markets are in the directory yet/);
  const ok = body(ready({ ...MARKETS, directory_total: 3, offset: 0 }));
  assert.match(ok, /FinTech Tracked sector Fintech \/ DeFi 900/);
  assert.match(ok, /Fashion Not mapped yet · no tracked sector 50/);
  assert.match(ok, /not market size/);
});

test('the public tab: listed companies with bands as sent, unknown values Not recorded; failed read is not empty', () => {
  const bad = text(h(PublicPanel, { listed: unreadable }));
  assert.match(bad, /could not be read/);
  assert.doesNotMatch(bad, /No listed companies/);
  assert.match(text(h(PublicPanel, { listed: ready({ total: 0, items: [] }) })), /No listed companies are recorded yet/);
  const ok = text(h(PublicPanel, { listed: ready({
    total: 2, as_of: '2026-10-02 00:00:00',
    items: [
      { symbol: 'NU', name: 'Nu Holdings', exchange: 'NYSE', country: 'Brazil', sector: 'Fintech', market_cap_band: 'large', employee_band: '5k-20k' },
      { symbol: 'ZZZ', name: 'Quiet Co', exchange: null, country: null, sector: null, market_cap_band: null, employee_band: null },
    ],
  }) }));
  // D7172: the count is listing records, and the directory's caveat stays.
  assert.match(ok, /2 listing records All sources, no search\. The company directory does not record listing status\./);
  assert.match(ok, /NU Nu Holdings NYSE Brazil Fintech large 5k-20k S Signal companies No link recorded/);
  assert.match(ok, /ZZZ Quiet Co Not recorded Not recorded Not recorded Not recorded Not recorded S Signal companies/);
});

test('D595: the public tab labels each row by source, prints the API\'s counts and source lines, and pages on the Worker', () => {
  const EDGAR_URL = 'https://www.sec.gov/files/company_tickers_exchange.json';
  const data = {
    total: 10234, offset: 50, limit: 50, as_of: '2026-10-02 00:00:00',
    items: [
      { source: 'signal_companies', symbol: 'NU', name: 'Nu Holdings', exchange: 'NYSE', country: 'Brazil', sector: 'Fintech', market_cap_band: 'large', employee_band: '5k-20k' },
      { source: 'sec_edgar', symbol: 'AAPL', name: 'Apple Inc.', exchange: 'Nasdaq', cik: '0000320193', source_url: EDGAR_URL },
      { source: 'sec_edgar', symbol: 'QQQX', name: 'Quiet Trust', exchange: null, cik: '0000000009', source_url: EDGAR_URL },
    ],
    sources: [
      { key: 'signal_companies', label: 'StudioOS signal companies', total: 21, store_total: 21, as_of: '2026-10-02 00:00:00' },
      { key: 'sec_edgar', label: 'SEC EDGAR', total: 10213, store_total: 10213, as_of: '2026-10-06', url: EDGAR_URL,
        licence: 'US government work, not subject to copyright in the United States (17 U.S.C. § 105)', also_signal_companies: 7 },
    ],
  };
  const out = html(h(PublicPanel, { listed: ready(data), onPage: () => {} }));
  const t = text(h(PublicPanel, { listed: ready(data), onPage: () => {} }));
  assert.match(t, /10,234 listing records · rows 51–53, page 2 of 205/);
  assert.match(t, /21 from Signal companies, with bands, and 10,213 from SEC EDGAR\./);
  assert.match(t, /NU Nu Holdings NYSE Brazil Fintech large 5k-20k S Signal companies/);
  assert.match(t, /AAPL Apple Inc\. CIK 0000320193 Nasdaq Not recorded Not recorded Not recorded Not recorded E SEC EDGAR/);
  assert.match(t, /QQQX Quiet Trust CIK 0000000009 Not recorded Not recorded Not recorded Not recorded Not recorded E SEC EDGAR/);
  assert.match(t, /Rows 51–53 of 10,234 · page 2 of 205 ‹ Previous Next ›/);
  assert.match(t, /Signal companies · 21 listed companies · bands as the source sets them · updated 2 Oct 2026/);
  assert.match(t, /SEC EDGAR · 10,213 companies · read 6 Oct 2026 · US government work, not subject to copyright in the United States \(17 U\.S\.C\. § 105\)/);
  // An answer with no `in_both` (a Worker before D7172) and no search: the store-wide overlap is the same claim.
  assert.match(t, /7 tickers are in both sources, so each appears once per source and is counted twice/);
  // Counted as an exact string, so no pattern is built from the URL (CodeQL: incomplete hostname regex).
  assert.equal(out.split(`href="${EDGAR_URL}"`).length - 1, 3, 'each EDGAR row and the source line link the file');
  assert.doesNotMatch(out, /disabled="" [^>]*>‹ Previous/, 'Previous is live past the first page');
  const first = text(h(PublicPanel, { listed: ready({ ...data, offset: 0, items: data.items.slice(0, 1), total: 1, sources: [] }) }));
  assert.doesNotMatch(first, /Previous|Next/, 'one page needs no pager');
  assert.match(first, /Rows 1–1 of 1 · one page/);

  const src = read('frontend/src/pages/research/MarketDirectoryZone.jsx');
  assert.match(src, /useRead\(\(\) => researchMarketsApi\.listedCompanies\(listedReq\), listedKey\)/, 'the page asks the Worker for one page at a time');
  assert.doesNotMatch(src + read('frontend/src/pages/research/ListedCompaniesPanel.jsx'), /10,?2\d\d|10213/, 'no count is written into the page');
});

test('government ownership is a coverage note: Not recorded with the reason, never a figure or a tab', () => {
  const gov = text(h(CoverageNote, {}));
  assert.match(gov, /Not recorded/);
  assert.match(gov, /Government ownership is not available: no source we hold records who owns a company/);
  assert.doesNotMatch(gov, /\d/);
});

test('where companies are based: totals from the API, unmapped said, failed read not empty', () => {
  assert.match(text(h(WhereBased, { geos: unreadable })), /could not be read/);
  assert.match(text(h(WhereBased, { geos: ready({ total: 0, items: [] }) })), /No directory company has a country that maps yet/);
  const items = Array.from({ length: 14 }, (_, i) => ({ code: `C${i}`, name: `Country ${i}`, company_count: 20 - i, fund_count: 0 }));
  // A country with funds and no company is in /geographies but not in this card.
  items.push({ code: 'FO', name: 'Funds Only', company_count: 0, fund_count: 9 });
  const ok = text(h(WhereBased, { geos: ready({ total: 15, items, companies_unmapped: 4 }) }));
  assert.doesNotMatch(ok, /Funds Only/);
  assert.match(text(h(WhereBased, { geos: ready({ total: 1, items: [items.at(-1)], companies_unmapped: 0 }) })),
    /No directory company has a country that maps yet/, 'fund-only countries are not a company footprint');
  const placed = items.reduce((s, k) => s + k.company_count, 0);
  assert.match(ok, new RegExp(`${placed + 4} companies in 14 countries, and 4 whose country does not map`));
  assert.match(ok, /2 more countries →/);
  assert.doesNotMatch(ok, /Country 12/, 'twelve are shown');
});

test('latest signals: illustrative seed signals say so; a failed read is not empty', () => {
  assert.match(text(h(LatestSignals, { sigs: unreadable })), /Could not load signals/);
  assert.doesNotMatch(text(h(LatestSignals, { sigs: unreadable })), /No ranked signals|Illustrative/);
  // D7173: a live store that worked and holds none says so, and shows no examples.
  assert.match(text(h(LatestSignals, { sigs: ready({ signals: [], total: 0, data_state: 'live' }) })), /No ranked signals in the live store/);
  const seed = text(h(LatestSignals, { sigs: ready({ total: 10, data_state: 'illustrative', signals: [
    { id: 'a', title: 'Payments rails', sector: 'Financial Services', region: 'Europe', confidence_score: 62, updated_at: '2026-10-01T00:00:00Z' },
  ] }) }));
  assert.match(seed, /Illustrative/);
  // D7173: the Worker sends 0–100, so 62 reads 62% (it once fed 0.62 here, which hid 8200%).
  assert.match(seed, /Payments rails Financial Services · Europe Example set dated 1 Oct 2026 62% confidence/);
  assert.match(seed, /1 example/);
  assert.match(seed, /Top-ranked signals/);
  assert.match(seed, /Ordered by rank\. Confidence is a separate 0–100% score/);
  assert.doesNotMatch(seed, /Latest signals/, 'the card is ranked, not by recency');
  const live = text(h(LatestSignals, { sigs: ready({ total: 1, data_state: 'live', signals: [{ id: 'a', title: 'T', sector: 'S', region: 'R' }] }) }));
  assert.doesNotMatch(live, /Illustrative/);
});

test('market readings are the way back into /research/markets/:uid; a never-run row has no link', () => {
  const markup = html(h(Readings, { readings: ready({ items: [
    { uid: 'r-1', metric: 'Advisory day rate', ran_at: '2026-09-02T00:00:00Z' },
    { uid: null, offering_uid: 'o-never', metric: 'Never run', ran_at: null },
  ] }) }));
  assert.match(markup, /href="\/research\/markets\/r-1"/);
  // D7174 (D7039 RMP-01): a service line never read keeps its row and says
  // No reading yet, never $0, and it links nowhere.
  assert.match(text(h(Readings, { readings: ready({ items: [{ uid: null, offering_uid: 'o-never', metric: 'Never run', ran_at: null }] }) })),
    /Never run Service line · in your catalog No reading yet/);
  assert.doesNotMatch(markup, /href="\/research\/markets\/null"/);
  assert.equal((markup.match(/href="\/research\/markets\//g) || []).length, 3, 'only the read row links: its name and Open on the table, its name on the phone card');
  assert.match(text(h(Readings, { readings: ready({ items: [] }) })), /You have not run a market reading yet/);
  assert.match(text(h(Readings, { readings: unreadable })), /could not be read/);
});

test('the Markets page reads the Worker, not the bundled directory or the red-always ETF tiles', () => {
  const src = read('frontend/src/pages/research/MarketDirectoryZone.jsx');
  assert.doesNotMatch(src, /from '[^']*(marketDirectory|financialSnapshots)\.json'/);
  assert.doesNotMatch(src, /text-red-700/);
  assert.doesNotMatch(src, /advisor_note/);
});

// ---- Geographies ------------------------------------------------------------

test('the countries list: each state, and the unmapped counted out loud', () => {
  assert.match(text(h(GeographiesList, { geos: loading })), /Loading the countries/);
  const bad = text(h(GeographiesList, { geos: unreadable }));
  assert.match(bad, /could not be read/);
  assert.doesNotMatch(bad, /No directory company/);
  assert.match(text(h(GeographiesList, { geos: ready({ total: 0, items: [], companies_unmapped: 0, funds_unmapped: 0 }) })), /No directory company or fund has a country that maps yet/);
  const data = ready({ total: 2, companies_unmapped: 3, funds_unmapped: 5, items: [
    { code: 'GB', name: 'United Kingdom', region: 'Europe', company_count: 2, fund_count: 1 },
    { code: 'US', name: 'United States', region: 'North America', company_count: 1, fund_count: 0 },
  ] });
  const ok = text(h(GeographiesList, { geos: data }));
  assert.match(ok, /2 countries hold a directory company or fund\. 3 companies and 5 funds name no country/);
  assert.match(ok, /United Kingdom Europe 2 1/);
  assert.match(html(h(GeographiesList, { geos: data })), /href="\/research\/geographies\/GB"/);
  assert.match(ok, /United States North America 1 0/);
});

test('#6280 · a direct geography link, Back and CSV use the same narrowed view', async (t) => {
  const countries = [
    { code: 'GB', name: 'United Kingdom', region: 'Europe', company_count: 7, fund_count: 3 },
    { code: 'US', name: 'United States', region: 'North America', company_count: 6, fund_count: 5 },
    { code: 'AE', name: 'United Arab Emirates', region: 'Asia', company_count: 5, fund_count: 2 },
    { code: 'CA', name: 'Canada', region: 'North America', company_count: 3, fund_count: 6 },
  ];
  const paths = [];
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input, 'https://example.test');
    assert.equal(url.pathname, '/api/research/geographies');
    paths.push(Object.fromEntries(url.searchParams));
    const { q, sort, region } = paths.at(-1);
    let items = countries.filter((row) => (!q || row.name.toLowerCase().includes(q)) && (!region || row.region === region));
    if (sort === 'name') items = items.toSorted((a, b) => a.name.localeCompare(b.name));
    return Response.json({ items, total: items.length, companies_unmapped: 0, funds_unmapped: 0 });
  });
  let blob;
  t.mock.method(URL, 'createObjectURL', (value) => {
    blob = value;
    return 'blob:fixture';
  });
  const navigation = {};
  function Scenario() {
    navigation.location = useLocation();
    navigation.go = useNavigate();
    return h(Routes, null,
      h(Route, { path: '/research/geographies', element: h(GeographiesZone, {
        role: 'investor',
        zoneActions: (scoped) => zoneActionsFor('investor', 'research/geographies', { view: { scoped } }),
      }) }),
      h(Route, { path: '/research/geographies/:code', element: h('p', null, 'Country detail') }),
    );
  }
  const url = '/research/geographies?q=united&region=North+America&sort=name&ref=shared';
  const page = await mountContracts(h(Scenario), url);
  try {
    await page.flush();
    assert.ok(paths.some((p) => p.q === 'united' && p.sort === 'name' && p.region === 'North America'));
    const control = (label) => page.nodes().find((node) => page.props(node)?.['aria-label'] === label);
    assert.equal(page.props(control('Search countries')).value, 'united');
    assert.equal(page.props(control('Sort countries by')).value, 'name');
    assert.equal(page.props(control('Region')).value, 'North America');
    assert.deepEqual(control('Region').childNodes.map((node) => page.props(node).value), ['', 'Asia', 'Europe', 'North America']);
    assert.doesNotMatch(page.text(), /United Kingdom|Canada/);
    const country = page.nodes().find((node) => page.props(node)?.href === '/research/geographies/US');
    assert.match(page.props(country).className, /text-indigo-700/);
    await act(async () => page.props(country).onClick({ button: 0, preventDefault() {} }));
    assert.match(page.text(), /Country detail/);
    await act(async () => navigation.go(-1));
    await page.flush();
    assert.equal(navigation.location.pathname + navigation.location.search, url);

    const createElement = document.createElement.bind(document);
    t.mock.method(document, 'createElement', (tag) => {
      const element = createElement(tag);
      if (tag === 'a') element.click = () => {};
      return element;
    });
    await page.click('Export this view · 1 row');
    assert.equal(await blob.text(), 'Country,Code,Region,Companies,Funds\r\nUnited States,US,North America,6,5');

    await act(async () => page.props(control('Search countries')).onChange({ target: { value: 'missing' } }));
    await page.flush();
    assert.equal(new URLSearchParams(navigation.location.search).get('q'), 'missing');
    assert.match(page.text(), /No country matches/);
    const exportButton = page.nodes().find((node) => node.tagName === 'BUTTON' && page.props(node)?.children?.includes?.('Export this view'));
    assert.ok(page.props(exportButton).disabled);
    await page.click('Clear search');
    await page.flush();
    assert.equal(navigation.location.search, '?sort=name&ref=shared');
    assert.match(page.text(), /United States/);
    assert.match(page.text(), /United Kingdom/);
    for (const role of ['founder', 'investor', 'advisor', 'partner']) {
      assert.equal(zoneActionsFor(role, 'research/geographies')[0].label, 'Export · nothing yet');
    }
  } finally {
    await page.unmount();
  }
});

test('#6280 · each licence exports only the loaded Geography view', async (t) => {
  const countries = [{ code: 'GB', name: 'United Kingdom', region: 'Europe', company_count: 7, fund_count: 3 }];
  const ready = (items) => Response.json({ items, total: items.length, companies_unmapped: 0, funds_unmapped: 0 });
  let respond;
  t.mock.method(globalThis, 'fetch', async (input) => {
    const url = new URL(input, 'https://example.test');
    assert.equal(url.pathname, '/api/research/geographies');
    if (!url.searchParams.has('q')) return ready(countries);
    return new Promise((resolve) => { respond = resolve; });
  });
  const exports = [];
  t.mock.method(URL, 'createObjectURL', (blob) => {
    exports.push(blob);
    return 'blob:fixture';
  });
  for (const role of ['founder', 'investor', 'partner', 'advisor']) {
    const page = await mountContracts(h(GeographiesZone, {
      role,
      zoneActions: (scoped) => zoneActionsFor(role, 'research/geographies', { view: { scoped } }),
    }), '/research/geographies');
    try {
      const action = () => page.props(page.nodes().find(node => page.props(node)?.['data-testid'] === 'action-geographies-export'));
      const search = page.nodes().find(node => page.props(node)?.['aria-label'] === 'Search countries');
      const change = (value) => act(async () => page.props(search).onChange({ target: { value } }));
      assert.ok(page.nodes().some(node => node.tagName === 'H2' && page.props(node)?.children === 'Geographies'), role);
      const createElement = document.createElement.bind(document);
      t.mock.method(document, 'createElement', (tag) => {
        const element = createElement(tag);
        if (tag === 'a') element.click = () => {};
        return element;
      });
      await page.click('Export this view · 1 row');
      assert.equal(await exports.at(-1).text(), 'Country,Code,Region,Companies,Funds\r\nUnited Kingdom,GB,Europe,7,3');
      const exported = exports.length;

      await change('refused');
      assert.match(page.text(), /Loading the countries/);
      assert.equal(action().disabled, true, role);
      await act(async () => respond(Response.json({ error: 'refused' }, { status: 403 })));
      assert.match(page.text(), /The countries could not be read/);
      assert.equal(action().disabled, true, role);

      await change('empty');
      await act(async () => respond(ready([])));
      assert.match(page.text(), /No country matches/);
      assert.equal(action().disabled, true, role);
      assert.equal(exports.length, exported, role);
    } finally { await page.unmount(); }
  }
  assert.equal(exports.length, 4);
});

const COUNTRY = {
  item: { code: 'GB', name: 'United Kingdom', region: 'Europe' },
  totals: { companies: 300, funds: 2032, signals: 10 },
  as_of: { companies: '2026-09-30', funds: '2026-09-29', signals: '2026-10-02 00:00:00' },
  company_count: 2,
  companies_by_label: [{ label: 'bank', count: 1 }],
  companies_without_label: 1,
  companies: [
    { uid: 'c6', name: 'Zeta Labs', sector: null, founded_year: null, employee_count: 4000, last_round: null },
    { uid: 'c4', name: 'Delta Group', sector: 'bank', founded_year: 1999, employee_count: 120,
      last_round: { amount: 5000000, currency: 'GBP', date: '2026-03-01', type: 'Series A' } },
    { uid: 'c1', name: 'Alpha Bank', sector: 'bank', founded_year: 2001, employee_count: null, last_round: null },
  ],
  fund_count: 3,
  fund_aggregates: {
    count: 3, with_size: 2, with_vintage: 1, with_focus: 2, no_focus: 1, size_not_recorded: 1,
    size_bands: [{ key: 'lt50', label: 'Under €50M', count: 1 }, { key: 'gte500', label: '€500M and over', count: 1 }],
    focus_keywords: [{ label: 'AI', count: 2 }], as_of: '2026-09-30',
  },
  funds: [
    { uid: 'g2', name: 'London Growth', hq: 'London', fund_size_cents: 60000000000, fund_year: null, sector_focus: 'AI', eif: false, eifo: false },
    { uid: 'g1', name: 'London Seed', hq: 'London', fund_size_cents: 3000000000, fund_year: 2021, sector_focus: 'AI', eif: true, eifo: null },
    { uid: 'g3', name: 'London Other', hq: 'London', fund_size_cents: null, size_reason: 'Not recorded: this list records no size in a known currency', fund_year: null, sector_focus: '', eif: null, eifo: null },
  ],
  signals: [
    { id: 's1', title: 'Payments rails', sector: 'Financial Services', why_now: 'Open banking', build_headline: null, confidence_score: 0.5, updated_at: '2026-10-01', match: 'country' },
    { id: 'r1', title: 'Europe-wide ops', sector: 'Technology', why_now: '', build_headline: 'Ops for EU SMBs', confidence_score: 0.7, updated_at: '2026-10-02', match: 'region' },
  ],
  demand: { status: 'not_recorded', reason: 'Demand data is global only. The sector indexes are computed worldwide, so no per-country demand is stored.' },
};

test('one country: totals of the whole directory, demand Not recorded with its reason', () => {
  const t = text(h(GeographyBody, { data: COUNTRY }));
  assert.match(t, /Directory companies 2 of 300 · research_company_directory · as of 2026-09-30/);
  assert.match(t, /Funds headquartered here 3 of 2,032/);
  assert.match(t, /Signals naming it 2 of 10 · by country or by region · as of 2026-10-02/);
  assert.match(t, /Demand in United Kingdom Not recorded Demand data is global only/);
});

test('one country: companies by headcount, unknowns Not recorded, the unlabelled counted', () => {
  const t = text(h(GeographyBody, { data: COUNTRY }));
  assert.match(t, /Zeta Labs Not recorded Not recorded 4,000 Not recorded/);
  assert.match(t, /Delta Group bank 1999 120 5,000,000 GBP · Series A/);
  assert.match(t, /Alpha Bank bank 2001 Not recorded Not recorded/, 'no headcount is Not recorded, never 0');
  assert.match(t, /No sector label Not recorded 1/);
  const founder = html(h(GeographyBody, { data: COUNTRY, role: 'founder' }));
  assert.match(founder, /href="\/research\/companies\/company\/c6"/);
  const investor = html(h(GeographyBody, { data: COUNTRY, role: 'investor' }));
  assert.doesNotMatch(investor, /\/research\/companies\/company\//, 'no link to a page the licence cannot open');
});

test('one country: fund sizes only in euros, EIF/EIFO yes, no or LPs not recorded', () => {
  assert.equal(euroMillions(60000000000), '€600M');
  assert.equal(euroMillions(3000000000), '€30M');
  assert.equal(euroMillions(50000000), '€0.5M');
  assert.equal(euroMillions(null), null);
  assert.equal(backingLabel({ eif: true, eifo: null }), 'EIF');
  assert.equal(backingLabel({ eif: true, eifo: true }), 'EIF, EIFO');
  assert.equal(backingLabel({ eif: false, eifo: false }), 'Neither named');
  assert.equal(backingLabel({ eif: null, eifo: null }), null);
  assert.equal(backingLabel({ eif: false, eifo: null }), null, 'one unknown is not "neither"');
  const t = text(h(GeographyBody, { data: COUNTRY }));
  assert.match(t, /London Growth London €600M Not recorded AI Neither named/);
  assert.match(t, /London Seed London €30M 2021 AI EIF/);
  assert.match(t, /London Other London Not recorded Not recorded Not recorded LPs not recorded/);
  assert.match(t, /2 with a size, 1 with a vintage, 2 with a stated focus/);
  assert.match(t, /1 with no size in a known currency/);
  assert.match(t, /1 funds state no focus/);
  assert.match(html(h(GeographyBody, { data: COUNTRY })), /title="Not recorded: this list records no size in a known currency"/);
});

test('one country: a regional signal says it names the region, not the country', () => {
  const markup = html(h(GeographyBody, { data: COUNTRY }));
  const matches = [...markup.matchAll(/data-testid="signal-match"[^>]*>([^<]*)</g)].map((m) => m[1]);
  assert.deepEqual(matches, ['Names United Kingdom', 'Names Europe']);
  const t = text(h(GeographyBody, { data: COUNTRY }));
  assert.match(t, /Why now Not recorded/);
  assert.match(t, /What a founder could build Not recorded/);
  assert.match(t, /What a founder could build Ops for EU SMBs/);
});

test('one country: not found is an answer; a failed read is not', () => {
  const nf = text(h(GeographyState, { geo: { status: 'not_found', data: null }, code: 'ZZ' }));
  assert.match(nf, /No country has the code ZZ/);
  const bad = text(h(GeographyState, { geo: unreadable, code: 'GB' }));
  assert.match(bad, /could not be read/);
  assert.doesNotMatch(bad, /No country has/);
  assert.match(text(h(GeographyState, { geo: loading, code: 'GB' })), /Loading GB/);
});

test('the client calls the Worker routes, listed companies included', async () => {
  const calls = [];
  globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  globalThis.document ??= { cookie: '' };
  const orig = globalThis.fetch;
  globalThis.fetch = async (url) => { calls.push(String(url)); return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }); };
  try {
    await researchMarketsApi.listedCompanies({ q: 'nu', sort: 'name', country: '' });
    await researchMarketsApi.geography('gb');
  } finally { globalThis.fetch = orig; }
  assert.match(calls[0], /\/api\/research\/listed-companies\?q=nu&sort=name$/);
  assert.match(calls[1], /\/api\/research\/geographies\/gb$/);
});

test('Geographies is reached inside Markets, and both routes are guarded like Markets', () => {
  const shell = read('frontend/src/workspaces/shellConfig.js');
  assert.doesNotMatch(shell, /slug: 'geographies'/);
  assert.match(read('frontend/src/pages/research/MarketDirectoryZone.jsx'), /to="\/research\/geographies">Geographies<\/Link>/);
  const app = read('frontend/src/App.jsx');
  const guard = "guard(labRoles(['admin', 'founder', 'partner', 'investor', 'advisor'])";
  assert.ok(app.includes(`<Route path="/research/geographies" element={${guard}, <ResearchWorkspace`));
  assert.ok(app.includes(`<Route path="/research/geographies/:code" element={${guard}, <GeographyProfile`));
});

test('one country: a capped list says it is the first rows of the whole count', () => {
  const many = { ...COUNTRY, fund_count: 344, company_count: 120 };
  const t = text(h(GeographyBody, { data: many }));
  assert.match(t, /The first 3 of 344 funds are listed here; the counts above cover all 344/);
  assert.match(t, /The first 3 of 120 companies are listed here/);
  const exact = text(h(GeographyBody, { data: { ...COUNTRY, fund_count: 3, company_count: 3 } }));
  assert.doesNotMatch(exact, /are listed here/, 'a complete list carries no notice');
});
