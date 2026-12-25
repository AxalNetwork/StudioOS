// D10639 part 2 (#10639): Runway › Forecast and Scenarios compared over the
// runway bridge. The payloads are made by the Worker's own `booksOf` and
// `viewOf`, so the page is held to the shape and figures the Worker sends.
// Every entity, person and amount is made up.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/runway_bridge_10639.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { RunwayForecast } from '../src/pages/raise/useoffunds/RunwayForecast.jsx';
import { RunwayCompared } from '../src/pages/raise/useoffunds/RunwayCompared.jsx';
import { amount, chooseState, dayText, runwayHref, runwayWords, selection, thousands } from '../src/pages/raise/useoffunds/runwayBridgeModel.js';
import { booksOf, staleBalance } from '../../cloudflare-worker/src/services/runwayBridge/bridge.ts';
import { viewOf } from '../../cloudflare-worker/src/services/runwayBridge/forecast.ts';
import { exportSummary } from '../../cloudflare-worker/src/services/runwayBridge/exportPack.ts';

const TODAY = '2026-12-17';
const h = React.createElement;
const line = (kind, minor) => ({ kind, state: minor === null ? 'unreadable' : 'value', amount_minor: minor === null ? null : String(minor), source_key: kind, label: kind, reason: null });
const st = (o) => ({ uid: `${o.report}-${o.entity_key || 'inc-1'}-${o.requested.as_of || o.requested.start}`, provider: 'quickbooks', entity_key: 'inc-1', currency: 'USD', precision: 2, basis: 'cash', returned: null, period_mismatch: false, revision: 1, imported_at: '2026-12-03T09:00:00Z', ...o });
const bs = (as_of, minor, o = {}) => st({ report: 'balance_sheet', requested: { as_of }, lines: [line('cash_total', minor)], ...o });
const pl = (m, end, inn, out, o = {}) => st({ report: 'profit_and_loss', requested: { start: `${m}-01`, end }, lines: [line('revenue_total', inn), line('expense_total', out)], ...o });
const GOOD = [bs('2026-08-31', 100000000), pl('2026-09', '2026-09-30', 6000000, 11000000), bs('2026-09-30', 95000000), pl('2026-10', '2026-10-31', 7000000, 12000000),
  bs('2026-10-31', 90000000), pl('2026-11', '2026-11-30', 6700000, 15200000), bs('2026-11-30', 81500000)];
const A = { recurring_burn_minor: 15200000, one_offs: [], reserves: [], collections: [{ key: 'a', label: 'Customer A', amount_minor: 6800000, due_on: '2026-12-15' }] };
const S = { delays: [{ collection_key: 'a', days: 60 }], hires: [{ key: 'eng', role: 'Engineer', start_month: '2027-01', monthly_minor: 1200000 }] };
const NONE = { assumptions: { recurring_burn_minor: null, one_offs: [], collections: [], reserves: [] }, scenarios: { delays: [], hires: [] } };

function world(statements = GOOD, { owner = true, revisions = 0, meeting = true, choice = 0, today = TODAY } = {}) {
  const books = booksOf(statements, [], today);
  const id = (b) => `${b.provider}:${b.entity_key}:${b.currency}`;
  const saved = Array.from({ length: revisions }, (_, i) => {
    const view = viewOf({ books: books[0], assumptions: A, scenarios: i ? S : NONE.scenarios });
    const m = { uid: `rev-${i + 1}`, entity: id(books[0]), revision: i + 1, fingerprint: `${i + 1}`.repeat(64), saved_at: '2026-12-17T10:00:00Z' };
    return { m, one: { ...m, view, stale: staleBalance(books[0], today), export: exportSummary({ ...m, view }) } };
  });
  const stale = books[0] && staleBalance(books[0], today).stale;
  const currencies = new Set(books.map((b) => b.currency));
  const next = meeting ? { event_id: 70, title: 'December board meeting', meeting_on: '2026-12-29', choice: choice ? { revision: choice, seq: 1, revision_uid: `rev-${choice}` } : null } : null;
  return {
    saved,
    overview: {
      today, entities: books.map((b) => ({ id: id(b), provider: b.provider, entity_key: b.entity_key, currency: b.currency, view: viewOf({ ...NONE, books: b }), stale: staleBalance(b, today) })),
      combined: currencies.size > 1 ? { state: 'unresolved', currencies: [...currencies], reason: 'GBP and USD are not added up.' } : null,
      revisions: saved.map(({ m }, i) => ({ ...m, readable: true, as_of: books[0].as_of, changed: [i ? 'Scenarios changed' : 'First revision'], blocked: stale ? { code: 'balance_stale', message: 'Refresh the balance first: a board pack can’t use a stale balance.' } : null, packs: [] })).reverse(),
      revisions_not_listed: 0, pack: { next }, people: {}, viewer: { owner, reason: owner ? null : 'Only the venture owner chooses the board pack’s revision.' },
    },
  };
}

async function mounted(Page, w, { url = '/x?project_id=3', phone = false, api = {} } = {}) {
  const restore = installDocument();
  const previous = globalThis.matchMedia;
  globalThis.matchMedia = () => ({ matches: phone, addEventListener() {}, removeEventListener() {} });
  const create = document.createElement.bind(document);
  document.createElement = (tag) => { const n = create(tag); n.querySelector = () => null; n.querySelectorAll = () => []; n.focus = () => {}; n.children = []; return n; };
  document.body.style = { overflow: 'auto', paddingRight: '' }; document.getElementById = () => null;
  const calls = [];
  const log = (name, f) => async (...a) => { calls.push([name, ...a]); return f(...a); };
  const full = {
    overview: log('overview', async () => w.overview), revision: log('revision', async (_p, uid) => w.saved.find((x) => x.m.uid === uid).one),
    pack: log('pack', async () => w.saved.find((x) => x.m.uid === w.overview.pack.next.choice.revision_uid).one),
    choose: log('choose', async () => ({})), saveRevision: log('saveRevision', async () => ({ state: 'created', revision: 1, uid: 'rev-1' })), exportCsv: log('exportCsv', async () => {}),
    ...Object.fromEntries(Object.entries(api).map(([k, f]) => [k, log(k, f)])),
  };
  const box = document.createElement('div'); document.body.appendChild(box);
  const root = createRoot(box);
  await act(async () => root.render(h(MemoryRouter, { initialEntries: [url] }, h(Page, { projectId: 3, search: '?project_id=3', api: full, statementsApi: { beside: log('beside', async () => ({ rows: [] })) } }))));
  const flush = () => act(async () => { for (let i = 0; i < 8; i += 1) await new Promise((r) => setImmediate(r)); });
  await flush();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const text = (n) => (n?.nodeType === 3 ? n.textContent : n?.childNodes?.length ? n.childNodes.map(text).join('') : n?.textContent || '');
  const pr = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const by = (id) => walk(box).find((n) => pr(n)['data-testid'] === id);
  return {
    calls, by, pr, text: () => text(box), textOf: (id) => text(by(id)), order: () => walk(box).map((n) => pr(n)['data-testid']).filter(Boolean),
    async click(id) { const n = by(id); assert.ok(n, `no ${id}`); await act(async () => pr(n).onClick?.({ preventDefault() {}, stopPropagation() {} })); await flush(); },
    async change(id, v) { const n = by(id); assert.ok(n, `no ${id}`); await act(async () => pr(n).onChange?.({ target: { value: v, checked: true } })); await flush(); },
    async close() { await act(async () => root.unmount()); globalThis.matchMedia = previous; restore(); },
  };
}
const onPage = async (Page, w, o, run) => { const v = await mounted(Page, w, o); try { await run(v); } finally { await v.close(); } };

test('the bridge: the Worker’s figures for three months, the runway with units and dates, and the check line', async () => {
  await onPage(RunwayForecast, world(), {}, async (v) => {
    assert.match(v.textOf('rwr-cash'), /\$815,000.*30 Nov 2026/);
    assert.match(v.textOf('rwr-burn'), /\$85,000Nov 2026 · outflows \$152,000 less collections \$67,000/);
    assert.match(v.textOf('rwr-runway'), /9\.6 months.*Cash out around mid Sep 2027.*Cash as of 30 Nov 2026, burn as of 30 Nov 2026/);
    assert.equal(v.textOf('rwr-row-closing'), '= Closing balance950,000900,000815,000');
    assert.match(v.textOf('rwr-check'), /^✓ .*all three periods/);
    assert.match(v.textOf('rwr-not-cash'), /Restricted funds.*None marked.*Investor intentions.*never added.*Unpaid invoices.*Benefit credits.*Excluded from runway/);
    assert.match(v.textOf('rwr-showing'), /not a saved revision/);
    await v.click('rwr-open-sources');
    assert.match(v.textOf('rwr-sources'), /\$815,000 at 30 Nov 2026.*QuickBooks · Balance sheet.*imported 3 Dec 2026/);
    assert.match(v.textOf('rwr-sources'), /Read only/);
  });
});

test('a gap, a difference and an unreadable line: no burn, no runway, and the reason; never a zero', async () => {
  const at = (i, s) => GOOD.map((x, k) => (k === i ? s : x));
  await onPage(RunwayForecast, world(at(6, bs('2026-11-30', 131500000))), {}, async (v) => {
    assert.match(v.textOf('rwr-row-difference'), /00500,000$/);
    for (const t of ['rwr-burn', 'rwr-runway']) assert.match(v.textOf(t), /Unresolved/);
    assert.doesNotMatch(v.textOf('rwr-runway'), /\d months/);
    assert.match(v.textOf('rwr-check'), /^2 of 3 periods balance/);
  });
  await onPage(RunwayForecast, world(at(5, pl('2026-11', '2026-11-30', 6700000, null))), {}, async (v) => {
    assert.match(v.textOf('rwr-row-outflows'), /110,000120,000Unavailable$/);
    assert.match(v.textOf('rwr-burn'), /Unavailable.*could not be read/);
  });
  await onPage(RunwayForecast, world(GOOD.slice(0, 6)), {}, async (v) => {
    assert.match(v.textOf('rwr-cash'), /Not recorded.*No balance for 2026-11-30/);
    assert.match(v.textOf('rwr-row-closing'), /Not recorded$/);
  });
});

test('burn of zero or less: Not applicable and the dated cash trend, no months and no infinity', async () => {
  const s = [bs('2026-08-31', 85600000), pl('2026-09', '2026-09-30', 100, 100), bs('2026-09-30', 85600000), pl('2026-10', '2026-10-31', 1200000, 0), bs('2026-10-31', 86800000), pl('2026-11', '2026-11-30', 2400000, 1200000), bs('2026-11-30', 88000000)];
  await onPage(RunwayForecast, world(s), {}, async (v) => {
    assert.match(v.textOf('rwr-runway'), /Not applicable/);
    assert.match(v.textOf('rwr-trend'), /\$856,000 → \$868,000 → \$880,000.*30 Sep, 31 Oct, 30 Nov/);
    assert.doesNotMatch(v.textOf('rwr-runway'), /∞|Infinity|\d months/);
  });
});

test('loading, a failed read, a refusal and nothing imported are four different things', async () => {
  const fail = (code) => async () => { throw Object.assign(new Error('secret figure 815'), { status: code === 'project_not_found' ? 404 : 503, code }); };
  await onPage(RunwayForecast, world(), { api: { overview: fail('runway_unreadable') } }, async (v) => {
    assert.match(v.textOf('rwr-unavailable'), /Unavailable.*not a claim that there is no cash.*Retry/);
    await v.click('rwr-retry'); assert.equal(v.calls.filter(([n]) => n === 'overview').length, 2);
  });
  await onPage(RunwayForecast, world(), { api: { overview: fail('project_not_found') } }, async (v) => {
    assert.match(v.textOf('rwr-refused'), /Refused.*don’t have access/); assert.doesNotMatch(v.text(), /815|QuickBooks|r1/); assert.ok(!v.by('rwr-choose'));
  });
  await onPage(RunwayForecast, world([]), {}, async (v) => { assert.match(v.textOf('rwr-empty'), /No accounting statement is imported.*From your ledger/); assert.ok(!v.by('rwr-choose')); });
  await onPage(RunwayForecast, world(), { api: { overview: async () => ({}) } }, async (v) => assert.ok(v.by('rwr-unavailable'), 'an answer in the wrong shape is not an empty venture'));
  await onPage(RunwayForecast, world(GOOD, { revisions: 1 }), { api: { revision: fail('revision_unreadable') } }, async (v) => { assert.match(v.textOf('rwr-revision-unavailable'), /r1 could not be read/); assert.ok(!v.by('rwr-cash')); });
});

test('Choose for board pack: off with its reason for a member, no revision, no meeting and a stale balance; it opens for the owner', async () => {
  const off = async (w, re) => onPage(RunwayForecast, w, {}, async (v) => {
    const b = v.pr(v.by('rwr-choose'));
    assert.equal(b['aria-disabled'], 'true'); assert.equal(b.disabled, undefined, 'it keeps its focus');
    assert.equal(b['aria-describedby'], v.pr(v.by('rwr-choose-why')).id);
    assert.match(v.textOf('rwr-choose-why'), re);
    await v.click('rwr-choose'); assert.ok(!v.by('rwr-choose-sheet'));
  });
  await off(world(GOOD, { owner: false, revisions: 1 }), /Only the venture owner/);
  await off(world(), /saved revision/);
  await off(world(GOOD, { revisions: 1, meeting: false }), /No board meeting/);
  await off(world(GOOD, { revisions: 1, today: '2027-01-05' }), /stale balance/);
  await onPage(RunwayForecast, world(GOOD, { revisions: 1, today: '2027-01-05' }), {}, async (v) => assert.match(v.textOf('rwr-revisions'), /Off while the balance is stale/));
  await onPage(RunwayForecast, world(GOOD, { owner: false }), {}, async (v) => assert.ok(!v.by('rwr-save'), 'a member saves no revision'));
  await onPage(RunwayForecast, world(GOOD, { revisions: 2 }), {}, async (v) => {
    await v.click('rwr-choose');
    assert.match(v.textOf('rwr-preview'), /r2 · 17 Dec 2026.*22222222.*30 Nov 2026.*9\.6 months · cash out around mid Sep 2027.*Base, Delayed collection, New hire/);
    await v.change('rwr-pick-r1');
    assert.match(v.textOf('rwr-preview'), /r1 · .*11111111/);
    assert.equal(v.textOf('rwr-choose-go'), 'Use r1 for the board pack');
    await v.click('rwr-choose-go');
    assert.deepEqual(v.calls.filter(([n]) => n === 'choose'), [['choose', 3, 70, { revision_uid: 'rev-1', expected_seq: 0 }]]);
    assert.ok(!v.by('rwr-choose-sheet'));
  });
});

test('a failed choice says what is still true and stays open; the chosen pack shows the export of its own revision', async () => {
  const boom = async () => { throw Object.assign(new Error('D1_ERROR'), { status: 503 }); };
  await onPage(RunwayForecast, world(GOOD, { revisions: 1 }), { api: { choose: boom } }, async (v) => {
    await v.click('rwr-choose'); await v.click('rwr-choose-go');
    assert.match(v.textOf('rwr-choose-error'), /r1 was not chosen.*still has no revision/); assert.doesNotMatch(v.text(), /D1_ERROR/);
    assert.equal(v.textOf('rwr-choose-go'), 'Try again');
  });
  await onPage(RunwayForecast, world(GOOD, { revisions: 2, choice: 1 }), {}, async (v) => {
    assert.match(v.textOf('rwr-chosen'), /r1 is the revision for the December board meeting pack/);
    assert.match(v.textOf('rwr-showing'), /Showing r2/);
    assert.match(v.textOf('rwr-export'), /r1 · 17 Dec 2026.*11111111/, 'the pack’s revision, not the one on the page');
    await v.click('rwr-export-csv'); assert.deepEqual(v.calls.at(-1), ['exportCsv', 3, 70, '2026-12-29']);
    await v.click('rwr-open-r1'); assert.match(v.textOf('rwr-showing'), /Showing r1/, 'an earlier revision opens');
  });
});

test('two currencies: each entity its own bridge, and the total is a word', async () => {
  const w = world([...GOOD, bs('2026-11-30', 400000, { entity_key: 'ltd-1', currency: 'GBP' })]);
  await onPage(RunwayForecast, w, {}, async (v) => {
    assert.match(v.textOf('rwr-combined'), /Unresolved.*not added up/); assert.doesNotMatch(v.textOf('rwr-combined'), /\d/);
    await v.click('rwr-commitments-open');
    assert.match(v.textOf('rwr-commitments-none'), /Not recorded.*No recurring burn is recorded/);
    assert.match(v.textOf('rwr-other-unresolved'), /ltd-1 · GBP.*Nothing is filled in/);
  });
});

test('compared: each figure and its difference from base; the default rule never moves; a scenario nobody recorded says so', async () => {
  await onPage(RunwayCompared, world(GOOD, { revisions: 2 }), {}, async (v) => {
    assert.equal(v.textOf('rwr-compare-closing-2026-12'), 'Closing cash · Dec 2026731,000663,000−68,000731,000= no change663,000−68,000');
    assert.equal(v.textOf('rwr-compare-runway'), 'Runway · default rule · latest closed month9.6 months9.6 months= no change9.6 months= no change9.6 months= no change');
    assert.match(v.textOf('rwr-input-delayed'), /Customer A pays 60 days late: \$68,000 due 15 Dec 2026 arrives 13 Feb 2027/);
  });
  await onPage(RunwayCompared, world(GOOD, { revisions: 1 }), {}, async (v) => assert.equal(v.textOf('rwr-compare-closing-2026-12'), 'Closing cash · Dec 2026731,000Not recordedNot recordedNot recorded'));
  await onPage(RunwayCompared, world(), {}, async (v) => { assert.match(v.textOf('rwr-compared-none'), /Not recorded/); assert.ok(!v.by('rwr-difference-table')); });
});

test('on a phone: both pickers, thousands named as rounded, cards for tables, and the two actions in the foot bar', async () => {
  await onPage(RunwayForecast, world(GOOD, { revisions: 1 }), { phone: true }, async (v) => {
    for (const id of ['rwr-revision', 'rwr-entity', 'rwr-bar', 'rwr-revision-cards']) assert.ok(v.by(id), id);
    assert.match(v.textOf('rwr-bridge'), /USD thousands, rounded/); assert.equal(v.textOf('rwr-row-closing'), '= Closing950900815');
    assert.match(v.textOf('rwr-bar'), /CompareChoose for board pack/);
  });
  await onPage(RunwayCompared, world(GOOD, { revisions: 2 }), { phone: true }, async (v) => assert.ok(v.by('rwr-scenario-cards')));
});

test('the model: signs, thousands, days as written, the address kept between pages, and the owner checked first', () => {
  assert.deepEqual([amount(-8400000, 'USD'), amount(null, 'USD'), amount(0, 'USD'), thousands(-100, 'USD'), thousands(85650000, 'USD'), thousands(5000000, 'JPY')], ['−$84,000', null, '$0', '0', '857', '5,000']);
  assert.equal(dayText('2026-11-30T23:59:00Z'), '30 Nov 2026');
  assert.equal(runwayHref('compare', '?project_id=3&ids=1,2', { entity: 'e', revision: 'r' }), '/raise/use-of-funds/scenarios/compare?project_id=3&ids=1%2C2&entity=e&revision=r');
  assert.equal(runwayWords(undefined).value, null);
  const w = world(GOOD, { owner: false, meeting: false }).overview;
  assert.match(chooseState(w, null).reason, /owner/);
  assert.equal(selection(world(GOOD, { revisions: 2 }).overview, new URLSearchParams('revision=books')).revision, null);
  assert.equal(selection(world(GOOD, { revisions: 2 }).overview, new URLSearchParams('')).revision.revision, 2);
});
