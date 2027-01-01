/**
 * D7755 (#7755) — the source import console's columns, promotion and report (FND-I10 to FND-I12), mounted against the
 * in-memory stand-in `frontend/tests/visual/_research_promotions_7755.mjs`, whose codes, limits and sentences are read
 * from the Worker's files. Invented records only; a marker in every value proves where values never go.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/research_source_promotions_7755.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { LIMITS, MARK, WORKER, createStandIn, refusal } from '../tests/visual/_research_promotions_7755.mjs';
import SourceColumns from '../src/pages/research/imports/SourceColumns.jsx';
import PromoteRecords from '../src/pages/research/imports/PromoteRecords.jsx';
import SourceImportReport from '../src/pages/research/imports/SourceImportReport.jsx';
import { summaryExport } from '../src/pages/research/imports/mappingModel.js';
import {
  BLOCKER_LABEL, COMPUTED_FLAG_LABEL, PROMOTION_SENTENCES, REFERENCE_LABEL, RULE_SENTENCES, SKIP_LABEL, WITHDRAW_LABEL, columnBody, flagRows, previewView, promotionResult,
  serveOffered, serveView, settle, termsState, trailRows, unsettledFor, writeFailure,
} from '../src/pages/research/imports/promotionModel.js';

const h = React.createElement;
const ROOT = resolve(import.meta.dirname, '..', '..');
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8');
const HOME = '/research/source-imports';

/** Mounts a console page with `fetch` answered by the stand-in. Everything written outside the page is kept in `out`. */
async function mount(path, { worker = createStandIn() } = {}) {
  const restore = installDocument();
  const out = [];
  const kept = {};
  for (const k of ['log', 'info', 'warn', 'error', 'debug']) { kept[k] = console[k]; console[k] = (...a) => out.push(['console', a.map(String).join(' ')]); }
  const store = globalThis.localStorage;
  const setItem = store?.setItem;
  if (store) store.setItem = (k, v) => { out.push(['storage', `${k}=${v}`]); return setItem.call(store, k, v); };
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url), 'http://x.invalid');
    out.push(['address', String(url)]);
    const method = (init.method || 'GET').toUpperCase();
    const at = u.pathname.replace(/^\/api/, '');
    if (at.startsWith('/research-source-imports')) {
      const a = worker.answer(method, at.replace('/research-source-imports', ''), Object.fromEntries(u.searchParams), init.body ? JSON.parse(init.body) : null);
      if (a.lost) throw new TypeError(`network ${MARK}`);
      return new Response(JSON.stringify(a.json), { status: a.status, headers: { 'content-type': 'application/json' } });
    }
    if (at.startsWith('/client-error')) { out.push(['beacon', String(init.body)]); return new Response(null, { status: 204 }); }
    return new Response(JSON.stringify({ items: [], sources: [{ name: 'Invented Fund List', verdict: 'cite only' }], removed_sources: [{ name: 'Invented Held List', verdict: 'not allowed' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const settled = async () => { for (let i = 0; i < 12; i++) await act(async () => { await new Promise((r) => setImmediate(r)); }); };
  const page = (p, el) => h(Route, { path: p, element: h(el) });
  await act(async () => {
    root.render(h(MemoryRouter, { initialEntries: [`${HOME}${path}`] }, h(Routes, null,
      page(`${HOME}/columns/:source?`, SourceColumns), page(`${HOME}/promote`, PromoteRecords), page(`${HOME}/report`, SourceImportReport))));
  });
  await settled();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const text = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(text).join('') : n.textContent || '');
  const nodes = () => walk(document.body);
  const byId = (id) => nodes().find((n) => props(n)['data-testid'] === id) ?? null;
  const named = (n) => props(n)['aria-label'] ?? text(n).trim();
  const button = (label) => nodes().find((n) => n.tagName === 'BUTTON' && named(n) === label) ?? null;
  const click = async (n, what) => {
    assert.ok(n, `there is a control: ${what}`);
    await act(async () => { props(n).onClick?.({ preventDefault() {}, stopPropagation() {} }); });
    await settled();
  };
  const change = async (id, target) => { const n = byId(id); assert.ok(n, id); await act(async () => { props(n).onChange({ target }); }); await settled(); };
  return {
    worker, out, props, button, byId, change, settled,
    press: (label) => click(button(label), label),
    pressId: (id) => click(byId(id), id),
    has: (id) => byId(id) !== null,
    text: (id) => text(id ? byId(id) : document.body),
    posts: (p) => worker.calls.filter((c) => c.method === 'POST' && c.path === p),
    async unmount() {
      await act(async () => root.unmount());
      Object.assign(console, kept); if (store) store.setItem = setItem;
      globalThis.fetch = orig; restore();
      for (const k of Object.keys(worker.sources)) settle(k);
    },
  };
}
async function withPage(path, opts, run) { const m = await mount(path, opts); try { await run(m); } finally { await m.unmount(); } }

/* ------------------------------------------------------------------ the Worker's words and routes */

test('refusals, reasons and skips are the Worker\'s own words, and every code it can send has them', () => {
  assert.deepEqual({ ...RULE_SENTENCES }, { ...WORKER.ruleSentences });
  assert.deepEqual({ ...PROMOTION_SENTENCES }, { ...WORKER.promotionSentences });
  assert.deepEqual({ ...WITHDRAW_LABEL }, { ...WORKER.withdrawReasons });
  assert.deepEqual(Object.keys(SKIP_LABEL).sort(), [...WORKER.cellSkips].sort());
  assert.deepEqual(Object.keys(COMPUTED_FLAG_LABEL).sort(), [...WORKER.computed].sort());
  for (const c of [...WORKER.sourceRefusals, ...WORKER.recordRefusals]) assert.ok(PROMOTION_SENTENCES[c], c);
  const service = read('cloudflare-worker/src/services/researchSourcePromotion.ts');
  const block = service.slice(service.indexOf('const REFERENCES = Object.freeze({'), service.indexOf('const REFERENCE_TOTAL'));
  assert.deepEqual([...block.matchAll(/^ {2}([a-z_]+): `/gm)].map((m) => m[1]).sort(), Object.keys(REFERENCE_LABEL).sort());
  const rules = read('cloudflare-worker/src/services/researchSourceRules.ts');
  for (const c of Object.keys(BLOCKER_LABEL)) assert.ok(rules.includes(`'${c}'`), c);
});

test('each client method is one mounted route, and a query carries a source key and an offset only', () => {
  const of = (client, router) => {
    const src = read(`frontend/src/lib/api/${client}.js`);
    const calls = [...src.matchAll(/request\((?:'([^']+)'|`([^`?]+)[^`]*`)(, post\(body\))?\)/g)].map((m) => `${m[3] ? 'post' : 'get'} ${(m[1] ?? m[2]).replace('/research-source-imports', '')}`);
    const mounted = [...read(`cloudflare-worker/src/routes/${router}.ts`).matchAll(/^r\.(get|post)\('([^']+)'/gm)].map((m) => `${m[1]} ${m[2]}`);
    assert.equal(calls.length, src.match(/request\(/g).length, 'every request is read by this test');
    assert.deepEqual(calls.sort(), mounted.sort());
    return src;
  };
  of('researchSourceRules', 'research_source_rules');
  const promo = of('researchSourcePromotions', 'research_source_promotions');
  assert.doesNotMatch(promo, /set\('record'|record:/, 'a record id is never put in a query');
});

/* ------------------------------------------------------------------ the model */

test('Serve is offered only where the Worker names no blocker, never for a contact column or one held privately', () => {
  const c = { column: 'x', class: 'fact', role: null, destination: 'directory:name', serve: false, serve_now: false, serve_blocked_by: null };
  assert.equal(serveOffered(c, 'directory:name'), true);
  assert.equal(serveOffered(c, 'none'), false);
  assert.equal(serveOffered({ ...c, serve_blocked_by: 'no_review' }, 'directory:name'), false);
  assert.equal(serveOffered({ ...c, serve_blocked_by: undefined }, 'directory:name'), false, 'an answer that does not say is not a yes');
  assert.equal(serveOffered({ ...c, class: 'contact' }, 'directory:name'), false, 'even were the Worker to name no blocker');
  assert.equal(serveView({ ...c, class: 'contact', serve: true, serve_now: true }).state, 'never');
  assert.equal(serveView({ ...c, serve: true, serve_now: true }).text, 'Yes');
  assert.deepEqual(serveView({ ...c, serve: true, serve_blocked_by: 'verdict_not_allowed' }), { state: 'stopped', text: 'Set, not served now', why: BLOCKER_LABEL.verdict_not_allowed });
  assert.equal(serveView({ class: 'fact' }).state, 'unrecorded');
  // Only what changed is sent; holding a served column privately stops serving it.
  assert.equal(columnBody('s', c, { role: '', destination: 'directory:name', serve: false }), null);
  assert.deepEqual(columnBody('s', { ...c, serve: true }, { role: '', destination: 'none', serve: true }), { source_key: 's', column: 'x', destination: 'none', serve: false });
});

test('a person\'s hold, a missing review and a failed read are three different states', () => {
  const ok = (publication) => ({ state: 'ok', data: { publication } });
  assert.equal(termsState(ok({ source_name: 'L', verdict: 'not allowed' })), 'held');
  assert.equal(termsState(ok({ source_name: 'L', verdict: null })), 'no_review');
  assert.equal(termsState(ok({ source_name: null, verdict: null })), 'no_list_name');
  assert.equal(termsState(ok({ source_name: 'L', verdict: 'cite only' })), 'open');
  assert.equal(termsState({ state: 'unavailable' }), 'unavailable');
  assert.equal(termsState({ state: 'ok', data: {} }), 'unavailable', 'an answer without its terms is not a missing review');
});

test('a write that got no answer is unknown; only the Worker\'s own refusal is a refusal', () => {
  const err = (status, code, data) => Object.assign(new Error(`${MARK} raw`), { status, code, data });
  for (const e of [null, new TypeError('network'), err(503, 'outcome_unknown'), err(503, 'storage_unavailable'), err(500), Object.assign(new Error('t'), { code: 'timeout' })]) {
    assert.equal(writeFailure(e, PROMOTION_SENTENCES).state, 'unknown');
  }
  assert.equal(writeFailure(err(409, 'state_changed'), PROMOTION_SENTENCES).state, 'refused');
  assert.equal(writeFailure(err(429), PROMOTION_SENTENCES).state, 'unsent');
  assert.equal(writeFailure(err(403, 'step_up_required'), PROMOTION_SENTENCES).state, 'unsent');
  const odd = writeFailure(err(422, 'brand_new_code', { message: MARK }), PROMOTION_SENTENCES);
  assert.equal(odd.sentence, 'This request was refused and nothing was written. (brand_new_code)', 'an unknown code never prints the body');
  assert.equal(writeFailure(err(422, 'serve_not_permitted', { names: { reason: 'no_review' } }), RULE_SENTENCES).sentence, `${RULE_SENTENCES.serve_not_permitted} ${BLOCKER_LABEL.no_review}.`);
});

test('a promotion is complete only on the Worker\'s read-back, and a figure it did not send is null, never 0', () => {
  const back = { origins: 2, rows: 2, statements: 4, expected: 4, complete: true };
  const a = { written: 2, replayed: false, counts: { create: 2, link: 0, refused: 0, already_promoted: 0 }, records: [], read_back: back };
  assert.equal(promotionResult(a).state, 'complete');
  assert.equal(promotionResult({ ...a, read_back: { ...back, complete: false } }).state, 'short');
  assert.equal(promotionResult({ ...a, written: 0 }).state, 'nothing');
  assert.equal(promotionResult({ ...a, written: 0, replayed: true, read_back: { ...back, complete: false } }).tone, 'warn');
  for (const bad of [null, {}, { ...a, read_back: undefined }, { ...a, read_back: { ...back, complete: undefined } }, { ...a, written: undefined }, { ...a, records: undefined }]) assert.equal(promotionResult(bad).state, 'unknown');
  assert.equal(promotionResult({ ...a, counts: { create: 2 } }).counts.refused, null);
  const v = previewView({ counts: { create: 0 }, records: [] });
  assert.deepEqual([v.counts.link, v.total, v.refusals, v.nothing], [null, null, null, false], 'a missing count is not "nothing"');
  // A rule with no count carries none only once every record is checked by it.
  const flags = (stale) => flagRows({ supplied: {}, computed: {}, stale_records: stale }, { computed_flags: ['computed:repeated_tag'] })[0];
  assert.equal(flags(0).none, true);
  assert.deepEqual([flags(3).none, flags(3).n], [false, null]);
  // Undo is offered on a record's newest event only.
  const e = (id, event) => ({ id, event, provider_record_id: 'r' });
  assert.deepEqual(trailRows([e(3, 'undone'), e(2, 'promoted')]).map((r) => r.standing), [false, false]);
  assert.deepEqual(trailRows([e(3, 'promoted'), e(2, 'undone'), e(1, 'promoted')]).map((r) => r.standing), [true, false, false]);
});

/* ------------------------------------------------------------------ columns (FND-I10) */

test('columns: a contact column has no control, a blocked one no Serve, and a save sends only the change', async () => {
  await withPage('/columns/invented_funds', {}, async (m) => {
    assert.match(m.text('source-import-columns-terms'), /cite only/);
    assert.equal(m.button('Change Contact email'), null);
    assert.match(m.text('source-import-columns-table'), /Never offered/);
    await m.press('Change Description');
    assert.equal(m.has('source-import-column-serve'), false, 'prose under cite only is not offered Serve');
    assert.match(m.text('source-import-column-serve-off'), /terms do not allow it/);
    await m.press('Cancel');
    await m.press('Change Ticket');
    await m.change('source-import-column-serve', { checked: true });
    await m.pressId('source-import-column-save');
    assert.deepEqual(m.posts('/rules/column').map((c) => c.body), [{ source_key: 'invented_funds', column: 'Ticket', serve: true }]);
    assert.match(m.text('source-import-columns-saved'), /Saved Ticket/);
    // The list name is refused in the Worker's words, and names the columns that would stop.
    await m.press('Remove list name');
    assert.ok(m.text('source-import-terms-failure').includes(WORKER.ruleSentences.served_columns_not_permitted));
    assert.match(m.text('source-import-terms-failure'), /Fund name, Website, Ticket, Size/);
    await m.press('Recompute flags');
    assert.match(m.text('source-import-flags-result'), /20 found, 0 new/);
    m.worker.fail = (method, p) => (p === '/rules/flags/recompute' ? { lost: true } : null);
    await m.press('Recompute flags');
    assert.match(m.text('source-import-flags-failure'), /Outcome not known/);
    assert.equal(m.has('source-import-flags-result'), false);
  });
});

test('columns: no review reads Not recorded with its reason, and a failed read reads Unavailable with Try again', async () => {
  await withPage('/columns/invented_rounds', {}, async (m) => {
    assert.match(m.text('source-import-columns-terms'), /Not recorded/);
    assert.match(m.text('source-import-columns-terms'), /no terms review applies/);
    assert.equal(m.has('source-import-columns-no-review'), true);
    await m.press('Change Amount');
    await m.change('source-import-column-destination', { value: 'directory:fund_size' });
    assert.equal(m.has('source-import-column-serve'), false);
    assert.ok(m.text('source-import-column-serve-off').includes(BLOCKER_LABEL.no_list_name));
  });
  const worker = createStandIn();
  worker.fail = (method, p) => (p === '/rules' ? refusal(503, 'storage_unavailable') : null);
  await withPage('/columns/invented_funds', { worker }, async (m) => {
    assert.equal(m.has('source-import-columns-unavailable'), true);
    assert.equal(m.has('source-import-columns-no-review'), false);
    worker.fail = null;
    await m.press('Try again');
    assert.equal(m.has('source-import-columns-table'), true);
  });
});

/* ------------------------------------------------------------------ promote (FND-I11) */

async function pickBatch(m) {
  await m.press('invented_funds');
  await m.press(`Choose the first ${LIMITS.MAX_RECORDS} on this page`);
  await m.pressId('source-import-promote-open');
}

test('promote: the preview\'s figures, one batch of the Worker\'s size, and Created only after it', async () => {
  await withPage('/promote', {}, async (m) => {
    await m.press('invented_funds');
    assert.match(m.text('source-import-promote-counts'), /Rows to create23Rows to link1Refused3Of those, held back for a person1Already promoted0Staged in all27/);
    assert.ok(m.text('source-import-promote-refusals').includes(WORKER.promotionSentences.held_for_review));
    assert.match(m.text('source-import-promote-outcomes'), /invented_funds0101250/, 'nothing reads Created before promotion');
    await pickBatch(m);
    assert.equal(m.posts('/promotions').length, 0, 'opening the review sends nothing');
    await m.pressId('source-import-promote-send');
    const [{ body }] = m.posts('/promotions');
    assert.equal(body.provider_record_ids.length, LIMITS.MAX_RECORDS);
    assert.match(m.text('source-import-promote-result'), /Complete · read back/);
    assert.match(m.text('source-import-promote-outcomes'), /invented_funds201015/, 'the outcomes are read again');
    assert.equal(unsettledFor('invented_funds'), null);
  });
});

test('promote: a record the source changed after its decision is named, still offered, and no list is not an empty one', async () => {
  await withPage('/promote', {}, async (m) => {
    m.worker.sources.invented_funds.changed = ['fun-0002', 'lnk-0001', 'zzz-held'];
    await m.press('invented_funds');
    const said = m.text('source-import-promote-changed');
    assert.match(said, /fun-0002 Create/);
    assert.match(said, /lnk-0001 Link/);
    assert.doesNotMatch(said, /zzz-held|fun-0001/);
    assert.match(said, /with a new note/);
    assert.equal(m.text('source-import-promote-records').split('Changed since its decision').length - 1, 4, 'two records, each in the table and on its phone card');
    await m.press(`Choose the first ${LIMITS.MAX_RECORDS} on this page`);
    await m.pressId('source-import-promote-open');
    await m.pressId('source-import-promote-send');
    assert.ok(m.posts('/promotions')[0].body.provider_record_ids.includes('fun-0002'), 'it stops nothing');
  });
  await withPage('/promote', {}, async (m) => {
    await m.press('invented_funds');
    assert.equal(m.has('source-import-promote-changed'), false);
  });
  assert.deepEqual(previewView({ changed_since_review: [] }).changed, []);
  assert.equal(previewView({}).changed, null);
});

test('promote: a replay names what the first request left out, and a withdrawal the other lists it hid', async () => {
  await withPage('/promote', {}, async (m) => {
    await pickBatch(m);
    m.worker.fail = (method, p) => (p === '/promotions' && method === 'POST' ? { status: 200, json: { written: 0, replayed: true, counts: { create: 0, link: 0, refused: 0, already_promoted: 1 },
      records: [{ provider_record_id: 'fun-0000', action: 'already_promoted', uid: 'invented-funds-fun-0000' }], not_in_this_write: ['fun-0001'], read_back: { statements: 1, expected: 1, complete: true } } } : null);
    await m.pressId('source-import-promote-send');
    assert.match(m.text('source-import-promote-left'), /did not write these records.*fun-0001$/);
    m.worker.fail = null;
    await m.press('Close');
    m.worker.sources.invented_funds.other_lists = ['Invented Earlier List'];
    await m.press('Withdraw this source');
    await m.change('source-import-withdraw-reason', { value: 'data_quality' });
    await m.change('source-import-withdraw-typed', { value: 'withdraw source invented_funds' });
    await m.pressId('source-import-withdraw-send');
    assert.match(m.text('source-import-withdraw-result'), /may no longer be shown either.*Invented Earlier List/);
  });
});

test('promote: an unknown outcome is neither result nor refusal, and the same request goes again with its key', async () => {
  await withPage('/promote', {}, async (m) => {
    await pickBatch(m);
    m.worker.fail = (method, p) => (p === '/promotions' && method === 'POST' ? 'after' : null);
    await m.pressId('source-import-promote-send');
    assert.match(m.text('source-import-promote-failure'), /Outcome not known/);
    assert.doesNotMatch(m.text('source-import-promote-failure'), /Refused|Complete|failed/i);
    assert.equal(m.has('source-import-promote-result'), false);
    // Closed and opened again, past a rate limit: still the same request, and nothing else is offered meanwhile.
    await m.press('Close');
    assert.equal(m.has('source-import-promote-pending'), true);
    assert.equal(m.has('source-import-promote-open'), false);
    await m.press('Open the request');
    m.worker.fail = (method, p) => (p === '/promotions' && method === 'POST' ? { status: 409, json: { error: 'rate_limited' } } : null);
    await m.pressId('source-import-promote-send');
    assert.match(m.text('source-import-promote-failure'), /Not sent/);
    assert.ok(unsettledFor('invented_funds'), 'a rate limit does not settle it');
    m.worker.fail = null;
    await m.pressId('source-import-promote-send');
    const sent = m.posts('/promotions').map((c) => c.body);
    assert.equal(sent.length, 3);
    assert.deepEqual(sent[1], sent[0]);
    assert.deepEqual(sent[2], sent[0]);
    assert.match(m.text('source-import-promote-result'), /Already written by the first request/);
    assert.equal(unsettledFor('invented_funds'), null);
  });
});

test('promote: an answer without its read-back is an unknown outcome too', async () => {
  await withPage('/promote', {}, async (m) => {
    await pickBatch(m);
    m.worker.fail = (method, p) => (p === '/promotions' && method === 'POST' ? { status: 200, json: { ok: true, written: 20 } } : null);
    await m.pressId('source-import-promote-send');
    assert.match(m.text('source-import-promote-failure'), /Outcome not known/);
    assert.equal(m.has('source-import-promote-result'), false);
    assert.ok(unsettledFor('invented_funds'));
  });
});

test('promote: a refusal is the Worker\'s sentence, writes no result, and the next promotion has a new key', async () => {
  await withPage('/promote', {}, async (m) => {
    await pickBatch(m);
    m.worker.fail = (method, p) => (p === '/promotions' && method === 'POST' ? refusal(409, 'state_changed') : null);
    await m.pressId('source-import-promote-send');
    assert.ok(m.text('source-import-promote-failure').includes(WORKER.promotionSentences.state_changed));
    assert.equal(m.has('source-import-promote-result'), false);
    assert.equal(m.has('source-import-promote-send'), false, 'a refused request is not sent again');
    m.worker.fail = null;
    await m.press('Close');
    await pickBatch(m);
    await m.pressId('source-import-promote-send');
    const [a, b] = m.posts('/promotions').map((c) => c.body.idempotency_key);
    assert.notEqual(a, b);
  });
});

test('promote: undo and withdraw show the Worker\'s result or refusal; withdraw waits for its typed words', async () => {
  await withPage('/promote', {}, async (m) => {
    await pickBatch(m);
    await m.pressId('source-import-promote-send');
    await m.press('Close');
    await m.press('Undo fun-0001');
    await m.pressId('source-import-undo-send');
    assert.ok(m.text('source-import-undo-failure').includes(WORKER.promotionSentences.still_referenced));
    assert.match(m.text('source-import-undo-failure'), /3 saved funds/);
    await m.press('Cancel');
    await m.press('Undo fun-0002');
    m.worker.fail = (method, p) => (p === '/promotions/undo' ? 'after' : null);
    await m.pressId('source-import-undo-send');
    assert.match(m.text('source-import-undo-failure'), /Outcome not known/);
    assert.equal(m.has('source-import-undo-result'), false);
    m.worker.fail = null;
    await m.pressId('source-import-undo-send');
    assert.ok(m.text('source-import-undo-failure').includes(WORKER.promotionSentences.not_promoted));
    await m.press('Cancel');
    await m.press('Undo fun-0003');
    await m.pressId('source-import-undo-send');
    assert.match(m.text('source-import-undo-result'), /Undone.*statements removed: 1/);
    await m.press('Close');

    await m.press('Withdraw this source');
    await m.change('source-import-withdraw-reason', { value: 'data_quality' });
    await m.pressId('source-import-withdraw-send');
    await m.change('source-import-withdraw-typed', { value: 'withdraw source invented_fund' });
    await m.pressId('source-import-withdraw-send');
    assert.equal(m.posts('/promotions/withdraw').length, 0, 'nothing is sent before the words match');
    await m.change('source-import-withdraw-typed', { value: 'withdraw source invented_funds' });
    await m.pressId('source-import-withdraw-send');
    assert.deepEqual(m.posts('/promotions/withdraw').map((c) => c.body), [{ source_key: 'invented_funds', reason_code: 'data_quality' }]);
    assert.match(m.text('source-import-withdraw-result'), /^Withdrawn/);
    await m.press('Close');
    assert.ok(m.text('source-import-promote-held').includes(WITHDRAW_LABEL.data_quality));
  });
});

test('promote: held by a person, no review, nothing to promote and a failed read each read as themselves', async () => {
  await withPage('/promote', {}, async (m) => {
    await m.press('invented_held');
    assert.match(m.text('source-import-promote-held'), /Held by a person.*publisher asked.*User 9001/);
    assert.equal(m.has('source-import-promote-terms-unavailable'), false);
    assert.equal(m.has('source-import-promote-open'), false);
    await m.press('invented_rounds');
    assert.match(m.text('source-import-promote-terms'), /Not recorded/);
    assert.equal(m.has('source-import-promote-no-review'), true);
    assert.ok(m.text('source-import-promote-not-offered').includes(WORKER.promotionSentences.no_list_name));
    assert.equal(m.has('source-import-promote-held'), false);
    // #7740: nothing from the current sources is promoted, so an all-refused preview is an answer.
    await m.press('invented_kept');
    assert.match(m.text('source-import-promote-nothing'), /Nothing from this source would be promoted/);
    assert.ok(m.text('source-import-promote-refusals').includes(WORKER.promotionSentences.retained_private));
    assert.equal(m.has('source-import-promote-open'), false);
    assert.doesNotMatch(m.text('source-import-promote-preview'), /Unavailable/);
    // The same held source when its terms cannot be read.
    m.worker.fail = (method, p) => (p === '/rules' || p === '/promotions/preview' ? refusal(503, 'storage_unavailable') : null);
    await m.press('invented_held');
    assert.equal(m.has('source-import-promote-held'), false);
    assert.equal(m.has('source-import-promote-terms-unavailable'), true);
    assert.equal(m.has('source-import-promote-preview-unavailable'), true);
    assert.equal(m.has('source-import-promote-nothing'), false);
    // Terms unread while the preview answers: still nothing offered.
    m.worker.fail = (method, p) => (p === '/rules' ? refusal(503, 'storage_unavailable') : null);
    await m.press('invented_funds');
    assert.equal(m.has('source-import-promote-counts'), true);
    assert.equal(m.has('source-import-promote-open'), false);
    assert.equal(m.button('Withdraw this source'), null);
  });
});

/* ------------------------------------------------------------------ the report (FND-I12) */

test('report: held columns, flags and records left out are the Worker\'s; without a count nothing is put down to an exclusion', async () => {
  const worker = createStandIn();
  await withPage('/report', { worker }, async (m) => {
    assert.match(m.text('source-import-report-rules-invented_funds'), /Notes · Contact email/);
    assert.match(m.text('source-import-report-rules-invented_funds'), /One website on more than one recordComputed18/);
    assert.match(m.text('source-import-report-left-out-invented_funds'), /device: ?7 ?As the browser declared/);
    assert.match(m.text('source-import-report-left-out-invented_kept'), /Not recorded.*cannot be put down to records left out/);
    assert.match(m.text('source-import-report-left-out-invented_held'), /device: ?0/, 'a declared zero is a value');
  });
  worker.fail = (method, p) => (p === '/rules' ? refusal(503, 'storage_unavailable') : null);
  await withPage('/report', { worker }, async (m) => {
    assert.equal(m.has('source-import-report-rules-unavailable-invented_funds'), true);
    assert.match(m.text('source-import-report-outcomes'), /Adds up/, 'the outcomes still stand');
  });
});

test('the export holds counts per source and kind, and no id, run, label or anything else the summary carries', () => {
  const { json } = createStandIn().answer('GET', '/mappings/report');
  for (const s of json.summary.sources) { s.label = MARK; s.records.name = MARK; for (const k of Object.values(s.kinds)) k.provider_record_id = MARK; }
  json.summary.lines = [{ provider_record_id: MARK }];
  const text = summaryExport(json.summary);
  assert.doesNotMatch(text, new RegExp(`${MARK}|run_uid|provider_record_id|6a0e0d0c`));
  const doc = JSON.parse(text);
  assert.deepEqual(Object.keys(doc), ['unit', 'note', 'sources', 'links_without_staged_record']);
  for (const s of doc.sources) {
    assert.deepEqual(Object.keys(s), ['source_key', 'records', 'kinds']);
    for (const t of [s.records, ...Object.values(s.kinds)]) for (const n of Object.values(t)) assert.equal(typeof n, 'number');
  }
});

/* ------------------------------------------------------------------ private data */

test('no record value, record id, list or column name reaches an address, storage, the console or an error report', async () => {
  const worker = createStandIn();
  // A Worker that broke its promise: values in the answers and in every refusal's body.
  const answer = worker.answer;
  worker.answer = (...a) => {
    const r = answer(...a);
    if (a[1] === '/promotions/preview' && r.status === 200) for (const x of r.json.records) x.name = `${MARK} leaked`;
    if (r.status >= 400) r.json = { ...r.json, message: `${MARK} raw`, detail: `${MARK} raw`, names: { ...r.json.names, value: MARK } };
    return r;
  };
  await withPage('/promote', { worker }, async (m) => {
    await pickBatch(m);
    worker.fail = (method, p) => (p === '/promotions' && method === 'POST' ? refusal(503, 'storage_unavailable') : null);
    await m.pressId('source-import-promote-send');
    worker.fail = null;
    await m.pressId('source-import-promote-send');
    await m.press('Close');
    await m.press('Undo fun-0001');
    await m.pressId('source-import-undo-send');
    await m.press('Cancel');
    worker.fail = (method) => (method === 'GET' ? refusal(503, 'storage_unavailable') : null);
    await m.press('invented_kept');
    assert.doesNotMatch(m.text(), new RegExp(MARK), 'and the page prints none');
    assert.ok(m.out.some(([w, t]) => w === 'address' && t.includes('/promotions/preview?source=invented_kept')));
    const errors = m.out.filter(([w]) => w !== 'address');
    assert.ok(errors.length > 0, 'the failed reads were reported');
    for (const [where, t] of m.out) assert.doesNotMatch(t, new RegExp(`${MARK}|fun-0|Invented|Fund name`), `${where}: ${t}`);
  });
  await withPage('/columns/invented_funds', {}, async (m) => {
    await m.press('Change Ticket');
    m.worker.fail = (method) => (method === 'POST' ? refusal(503, 'storage_unavailable') : null);
    await m.change('source-import-column-serve', { checked: true });
    await m.pressId('source-import-column-save');
    for (const [where, t] of m.out) assert.doesNotMatch(t, /Ticket|Invented/, `${where}: ${t}`);
  });
});

test('the new pages count nothing, and an address holds a source key, a catalogue id or nothing', () => {
  const dir = 'frontend/src/pages/research/imports';
  const files = ['SourceColumns.jsx', 'PromoteRecords.jsx', 'PromotionSheets.jsx', 'sourceParts.jsx', 'promotionModel.js'];
  for (const f of files) assert.ok(readdirSync(resolve(ROOT, dir)).includes(f));
  for (const f of files) {
    const src = read(`${dir}/${f}`);
    assert.doesNotMatch(src, /\.reduce\(|\.length\.toLocaleString|\{[a-zA-Z.]+\.length\}/, `${f} counts`);
    assert.doesNotMatch(src, /useSearchParams|navigator\.clipboard|document\.title/);
    for (const m of src.matchAll(/to=\{`([^`]+)`\}/g)) assert.match(m[1], /^\/research\/(source-imports\/columns\/\$\{encodeURIComponent\((k|sourceKey)\)\}|funds\/catalog\/\$\{encodeURIComponent\(uid\)\})$/, m[1]);
  }
});
