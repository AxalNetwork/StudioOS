// D10481 part 2 (#10481): Match's shortlist and the count beside Rank by fit
// (RKS-01 to RKS-15). Funds are ticked across pages and filters, the press says
// which funds and how many it would rank before it is made and waits for that
// count, a fund the directory no longer serves is refused and removed, and the
// result repeats the count.
//
// Run with:
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/caprel_match_rank_scope.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import CapRelMatch from '../src/pages/raise/caprel/CapRelMatch.jsx';
import { SHORTLIST_MAX, barLine, chequeRange, countFailure, listKey, placesLine, scopeOf, toggle } from '../src/pages/raise/caprel/capRelShortlist.js';

const h = React.createElement;
const response = (body, status = 200) => ({ ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) });
const CHEQUE = { status: 'ok', stage: { status: 'not_recorded' }, geography: { status: 'not_recorded' },
  cheque: { status: 'comparable', statements: [{ wording: 'x', comparable: true, min_cents: 25_000_000, max_cents: 75_000_000, currency: 'USD' }] } };
const NO_CHEQUE = { ...CHEQUE, cheque: { status: 'not_recorded', statements: [] } };
const FUND = (i, o = {}) => ({ uid: `f${i}`, name: `Fund ${i}`, hq: 'Lisbon', sector_focus: 'Robotics', fund_size_cents: null, size_currency: null,
  fit: { code: 'fits', label: 'Fits', their_focus: 'Robotics', your_sector: 'Robotics' }, warm_paths: [], in_pipeline: null, mandate: NO_CHEQUE, ...o });
const ALL = Array.from({ length: 30 }, (_, i) => FUND(i + 1));
ALL[0] = FUND(1, { mandate: CHEQUE, warm_paths: [{ name: 'Ada Example', title: null, sentence: 'Ada Example may work there' }] });

/** The Worker's answers over ALL: the page read, the free count and the press. `gone` are uids no longer served. */
function worker({ gone = new Set(), rank = null, count = null } = {}) {
  const calls = [];
  const answer = async (u, options = {}) => {
    const url = new URL(u, 'https://x.test');
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push({ url: String(u), path: url.pathname, body });
    const offset = Number(url.searchParams.get('offset')) || 0;
    const page = ALL.slice(offset, offset + 25);
    if (url.pathname.endsWith('/match')) return response({ items: page, total: 30, limit: 25, offset, mandate_status: 'ok', facets: { focus: [], hq_country: [], size_band: [], stage: [], invests_in: [], cheque: { currencies: [], worded: 0, none: 0 } }, sector: 'Robotics', verified_investors: { count: 0 } });
    if (!url.pathname.endsWith('/match/rank')) return response({});
    const missing = (body.uids || []).filter((x) => gone.has(x));
    if (missing.length) return response({ detail: 'One fund in your shortlist can no longer be counted.', field: 'uids', uids: missing }, 400);
    const n = body.uids ? body.uids.length : page.length;
    const counted = { scope: body.uids ? 'shortlist' : 'page', candidates: n, top: Math.min(10, n) };
    if (body.dry_run) return count ? count(counted) : response(counted);
    if (rank) return rank();
    return response({ ...counted, job: 'RA11', steps: {}, rows: [...(body.uids || page.map((f) => f.uid))].reverse().slice(0, 10).map((uid, i) => ({ uid, position: i + 1, line: i ? null : 'Leads rounds like yours.' })) });
  };
  return { calls, answer, runs: () => calls.filter((c) => c.path.endsWith('/rank') && !c.body.dry_run), counts: () => calls.filter((c) => c.body?.dry_run) };
}

async function mounted(w, { phone = false } = {}) {
  const restore = installDocument();
  const previous = { fetch: globalThis.fetch, matchMedia: globalThis.matchMedia, wm: globalThis.window?.matchMedia };
  globalThis.fetch = w.answer;
  globalThis.matchMedia = () => ({ matches: phone, addEventListener() {}, removeEventListener() {} });
  if (globalThis.window) globalThis.window.matchMedia = globalThis.matchMedia;
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(h(MemoryRouter, { initialEntries: ['/match?project_id=3'] }, h(Routes, null, h(Route, { path: '/match', element: h(CapRelMatch, { projectId: 3 }) })))));
  const flush = () => act(async () => { for (let i = 0; i < 40; i += 1) await Promise.resolve(); });
  await flush();
  const nodes = () => { const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)]; return walk(document.body); };
  const text = (n) => (n?.nodeType === 3 ? n.textContent : n?.childNodes?.length ? n.childNodes.map(text).join(' ') : n?.textContent || '');
  const props = (n) => Object.entries(n).find(([key]) => key.startsWith('__reactProps$'))?.[1] || {};
  const all = (id) => nodes().filter((n) => props(n)['data-testid'] === id);
  const by = (id) => all(id)[0];
  return {
    all, by, has: (id) => Boolean(by(id)), props: (id) => props(by(id)), textOf: (n) => text(n).replace(/\s+/g, ' ').trim(),
    text: (id) => text(by(id)).replace(/\s+/g, ' ').trim(),
    async click(id, i = 0) { const n = all(id)[i]; assert.ok(n, `no ${id}`); await act(async () => props(n).onClick?.({ preventDefault() {}, currentTarget: n })); await flush(); },
    async tick(name) { const n = all('caprel-match-tick').find((x) => props(x)['aria-label'] === `Tick ${name}`); assert.ok(n, `no tick for ${name}`); await act(async () => props(n).onChange()); await flush(); },
    ticked: () => all('caprel-match-tick').filter((n) => props(n).checked).map((n) => props(n)['aria-label'].slice(5)),
    async change(id, value) { await act(async () => props(by(id)).onChange?.({ target: { value } })); await flush(); },
    async close() { await act(async () => root.unmount()); globalThis.fetch = previous.fetch; globalThis.matchMedia = previous.matchMedia; if (globalThis.window) globalThis.window.matchMedia = previous.wm; restore(); },
  };
}

test('with nothing ticked the press says it ranks this page and how many, before it is made, and no run has started', async () => {
  const w = worker();
  const v = await mounted(w);
  try {
    assert.match(v.text('caprel-match-rank-count'), /Counted Ranks 25 funds: this page Shows the top 10 · free count/);
    assert.deepEqual(w.counts().at(-1).body, { dry_run: true });
    assert.equal(w.runs().length, 0);
    assert.match(v.text('caprel-match-rank'), /each press uses AI tokens/);
    await v.click('caprel-match-rank-run');
    assert.deepEqual(w.runs().map((c) => c.body), [{}], 'the page press sends no list');
    assert.match(v.text('caprel-match-ranked'), /Ranked 25 funds: this page Ranked by fit: 10 of 25 first/);
    assert.match(v.textOf(v.all('caprel-match-row')[0]), /Fund 25.*Leads rounds like yours/, 'the page is reordered');
    await v.click('caprel-match-usual');
    assert.match(v.textOf(v.all('caprel-match-row')[0]), /Fund 1 /);
  } finally { await v.close(); }
});

test('ticks survive a page change and a filter change, become the default scope, and the ranked list repeats the count', async () => {
  const w = worker();
  const v = await mounted(w);
  try {
    await v.tick('Fund 1'); await v.tick('Fund 3');
    await v.click('caprel-match-next');
    assert.match(v.text('caprel-match-said'), /2 funds: your shortlist|2 funds you ticked/);
    await v.tick('Fund 28');
    assert.match(v.text('caprel-match-rank-count'), /Ranks 3 funds: your shortlist Shows the top 3/);
    assert.match(v.text('caprel-match-selection'), /1 ticked on this page · 3 in your shortlist ?, ticked on pages 1 and 2/);
    await v.change('caprel-match-filter-fit', 'fits');
    assert.deepEqual(v.ticked(), ['Fund 1', 'Fund 3'], 'still ticked after the filter change');
    assert.match(v.text('caprel-match-rank-count'), /Ranks 3 funds: your shortlist/);
    assert.match(v.text('caprel-match-selection'), /under other filters/, 'a page number names one list only');
    await v.click('caprel-match-rank-run');
    assert.deepEqual(w.runs().map((c) => c.body), [{ uids: ['f1', 'f3', 'f28'] }]);
    assert.ok(!/fit=/.test(w.runs()[0].url), 'the page filters do not narrow a shortlist');
    assert.match(v.text('caprel-match-ranked'), /Ranked 3 funds: your shortlist Ranked by fit: 3 of 3 first, best first\. The same 3 the count showed/);
    assert.deepEqual(v.all('caprel-shortlist-ranked-row').map((r) => v.textOf(r).match(/Fund \d+/)[0]), ['Fund 28', 'Fund 3', 'Fund 1']);
    assert.match(v.textOf(v.all('caprel-shortlist-ranked-row')[1]), /No line written for this fund/);
    await v.click('caprel-match-usual');
    assert.deepEqual(v.ticked(), ['Fund 1', 'Fund 3'], 'the ticks are kept after Usual order');
  } finally { await v.close(); }
});

test('while a changed selection is counted the press waits: aria-disabled, still in the tab order, and a press does nothing', async () => {
  let hold = null;
  const w = worker({ count: (c) => (c.candidates === 2 && c.scope === 'shortlist' ? new Promise((r) => { hold = () => r(response(c)); }) : response(c)) });
  const v = await mounted(w);
  try {
    await v.tick('Fund 1');
    await v.tick('Fund 2');
    assert.equal(v.props('caprel-match-rank-count')['data-state'], 'changed');
    assert.match(v.text('caprel-match-rank-count'), /Changed · was 1 Ranks 2 funds: your shortlist/);
    const p = v.props('caprel-match-rank-run');
    assert.equal(p['aria-disabled'], true);
    assert.equal(p.disabled, undefined, 'a waiting press can still be reached and read out');
    await v.click('caprel-match-rank-run');
    assert.equal(w.runs().length, 0);
    await act(async () => { hold(); for (let i = 0; i < 40; i += 1) await Promise.resolve(); });
    assert.equal(v.props('caprel-match-rank-run')['aria-disabled'], false);
  } finally { await v.close(); }
});

test('a fund no longer served refuses the count and names it; Remove it and count again restores the press', async () => {
  const w = worker({ gone: new Set(['f3']) });
  const v = await mounted(w);
  try {
    await v.tick('Fund 1'); await v.tick('Fund 3');
    assert.match(v.text('caprel-match-rank-count'), /Count refused No count yet: remove Fund 3 first/);
    await v.click('caprel-match-rank-run');
    assert.equal(w.runs().length, 0);
    await v.click('caprel-match-review');
    assert.match(v.text('caprel-shortlist-refused'), /One fund can no longer be counted Fund 3 is not in the fund directory.*Nothing was ranked and nothing was charged/);
    const [one, three] = v.all('caprel-shortlist-fund').map(v.textOf);
    assert.match(one, /\$250,000(\.00)?–\$750,000(\.00)?.*Warm paths 1/);
    assert.ok(!/Cheque range not recorded|Warm paths \d/.test(three), three);
    assert.ok(!v.text('caprel-shortlist').includes('Ada Example'), 'the review shows a count, not a contact');
    await v.click('caprel-shortlist-remove-gone');
    assert.ok(!v.has('caprel-shortlist-refused'));
    assert.match(v.text('caprel-shortlist-rank-count'), /Ranks 1 fund: your shortlist/);
  } finally { await v.close(); }
});

test('an unreadable count offers Try again; a refused one offers no press; a failed press keeps the ticks', async () => {
  let status = 500;
  const w = worker({ count: (c) => (status === 200 ? response(c) : response({ error: 'x', message: status === 403 ? 'Eadwyn is switched off for this page.' : 'boom' }, status)), rank: () => response({ message: 'Not enough AI tokens for this press. Add tokens, then try again.' }, 402) });
  const v = await mounted(w);
  try {
    assert.match(v.text('caprel-match-rank-count'), /Unavailable The count could not be read\. Nothing was charged\./);
    status = 403;
    await v.click('caprel-match-rank-count-retry');
    assert.match(v.text('caprel-match-rank-count'), /Denied Eadwyn is switched off/);
    assert.ok(!v.has('caprel-match-rank-run'));
    status = 200;
    await v.tick('Fund 2');
    await v.click('caprel-match-rank-run');
    assert.match(v.text('caprel-match-rank-error'), /Not enough AI tokens/);
    assert.deepEqual(v.ticked(), ['Fund 2']);
    assert.ok(!v.has('caprel-match-ranked'));
  } finally { await v.close(); }
});

test('a tick past the cap is refused with its sentence', async () => {
  const v = await mounted(worker());
  try {
    for (let i = 1; i <= 25; i += 1) await v.tick(`Fund ${i}`);
    await v.click('caprel-match-next');
    await v.tick('Fund 26');
    assert.deepEqual(v.ticked(), []);
    assert.equal(v.text('caprel-match-full'), 'Your shortlist holds up to 25 funds.');
  } finally { await v.close(); }
});

test('phone: the bottom bar holds the count of ticks and opens the review, which carries the words, the scope and the press', async () => {
  const w = worker();
  const v = await mounted(w, { phone: true });
  try {
    assert.ok(!v.has('caprel-match-rank'), 'the rank block lives in the sheet');
    await v.tick('Fund 1');
    assert.match(v.text('caprel-match-bar'), /1 in your shortlist 1 on this page Review and rank/);
    await v.click('caprel-match-review');
    await v.change('caprel-shortlist-rank-query', 'Leads seed rounds');
    await v.click('caprel-shortlist-rank-run');
    assert.deepEqual(w.runs().at(-1).body, { query: 'Leads seed rounds', uids: ['f1'] });
    assert.match(v.text('caprel-shortlist-result'), /Ranked 1 fund: your shortlist.*Your words Leads seed rounds/);
  } finally { await v.close(); }
});

test('the rules: scope default, places, cap, cheque words and refusals', () => {
  assert.equal(scopeOf(null, []), 'page');
  assert.equal(scopeOf(null, [{}]), 'shortlist');
  assert.equal(scopeOf('page', [{}]), 'page', 'a pick holds');
  assert.equal(listKey({ fit: 'fits', offset: 25, limit: 25 }), listKey({ fit: 'fits', offset: 0, limit: 25 }), 'the page is not part of the list');
  assert.notEqual(listKey({ fit: 'fits' }), listKey({}));
  const t = (uid, page, key = 'a') => ({ uid, page, key });
  assert.equal(placesLine([t('1', 2), t('2', 1), t('3', 1, 'b')], 'a'), 'pages 1 and 2 and under other filters');
  assert.equal(barLine([t('1', 1), t('2', 1), t('3', 2)], 'a', 1), '2 on this page, 1 on page 2');
  const full = Array.from({ length: SHORTLIST_MAX }, (_, i) => t(`f${i}`, 1));
  assert.deepEqual(toggle(full, { uid: 'new' }, { page: 1, key: 'a' }), { ticks: full, full: true });
  assert.equal(toggle(full, { uid: 'f0' }, { page: 1, key: 'a' }).ticks.length, SHORTLIST_MAX - 1, 'a full list can still be unticked');
  assert.equal(chequeRange(NO_CHEQUE).text, 'Cheque range not recorded');
  assert.equal(chequeRange({ status: 'unavailable' }).state, 'unavailable', 'unreadable is not "not recorded"');
  assert.equal(countFailure({ status: 400, data: { field: 'offset' } }).status, 'unavailable', 'only a uids refusal blames a fund');
});
