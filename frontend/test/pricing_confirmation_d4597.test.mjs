// D4597 (#4597, Pitch audit 3/5) — pricing confirmation: a missing price is never "free".
//
//   1. The price is a state: loading, unavailable, confirmed no-cost, metered (with its pinned quote), stale.
//      "Free" / "at no cost" is drawn only for an explicit no-cost answer (`ai: false` with assist_off or
//      not_switched_on); a failed read, a `pricing_unavailable` answer and a metered answer with no pinned
//      quote are a retryable pricing state in which nothing can be confirmed.
//   2. Both creation paths send the exact accepted `quote_uid`: the one-click Build, and the guided
//      outline generation and deck build separately; the quotes carry the round the runs carry.
//   3. Changing a price-relevant input drops the old quote and reads a new one; a stale quote asks again.
//
// D9105 (#9105, the owner's (a)): New deck's Build deck is the narrative build run
// (`POST /api/decks/narrative/build`), priced by the narrative outline's quote
// (`POST /api/decks/narrative/outline`). The build's price below is that plan's; the
// outline generation keeps New deck's own quote.
//
// Every venture, card and figure is synthetic.
//
//   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/pricing_confirmation_d4597.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';

import { installDocument } from './_contracts_dom.mjs';
import { api } from '../src/lib/api.js';
import { newDeckApi } from '../src/lib/api/newDeck.js';
import { deckSourcesApi } from '../src/lib/api/deckSources.js';
import { deckEditorApi } from '../src/lib/api/deckEditor.js';
import { deckImagesApi } from '../src/lib/api/deckImages.js';
import { deckNarrativeApi } from '../src/lib/api/deckNarrative.js';
import { deckBatchesApi } from '../src/lib/api/deckBatches.js';
import { deckAreasApi } from '../src/lib/api/deckAreas.js';
import NewDeck from '../src/pages/raise/pitch/NewDeck.jsx';
import {
  PRICE_LOADING, PRICE_STALE, canConfirm, priceState, quoteUidOf, NEW_PATH, buildSentence, estimateLine, fastPathLine, outlineSentence, regenerateSentence,
} from '../src/pages/raise/pitch/newDeckModel.js';

const h = React.createElement;
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/* ------------------------------------------------------------------ *
 * Fixtures, in the shapes the Worker sends
 * ------------------------------------------------------------------ */

const CATALOGUE = [
  { card: 'title', title: 'Title', purpose: 'The venture and what it does, in a line', sources: [], appendix: false },
  { card: 'traction', title: 'Traction', purpose: 'Revenue and customers from your records', sources: ['grow.mrr', 'grow.paying_customers'], appendix: false },
  { card: 'team', title: 'Team', purpose: 'The founders and what they bring', sources: ['team.founders'], appendix: false },
  { card: 'every_figure', title: 'Appendix · Every figure', purpose: 'Each recorded figure with its source', sources: [], appendix: true },
];
const CONTEXT = {
  project_id: 1,
  audiences: [['angel', 'Angel', 'short, personal'], ['pre_seed_fund', 'Pre-seed fund', 'problem and team'], ['seed_fund', 'Seed fund', 'traction and market'],
    ['series_a_fund', 'Series A fund', 'metrics and plan'], ['strategic', 'Strategic', 'fit and integration'], ['grant', 'Grant', 'impact and budget'], ['other', 'Other', 'you choose']]
    .map(([id, label, line]) => ({ id, label, line })),
  lengths: [{ id: 'short', label: 'Short (6)' }, { id: 'standard', label: 'Standard (10-12)' }, { id: 'full', label: 'Full (15 + appendix)' }],
  cards: CATALOGUE,
  standard: { short: [], standard: [{ card: 'title', title: 'Title', purpose: 'The venture and what it does, in a line' }, { card: 'team', title: 'Team', purpose: 'The founders and what they bring' }], full: [] },
  round: { uid: 'round-1', name: 'Synthetic seed', target_amount: 1500000, close_date: '2026-12-15', instrument: 'safe', reviewed: true },
  averages: { outline: null, build: { runs: 6, average_microusd: 5200 } },
  fast_path: { audience: 'seed_fund', length: 'standard' },
  prompt_max: 500,
};
const ITEMS = [
  { source_key: 'grow.paying_customers', area: 'grow', module: 'Grow › Revenue and traction', label: 'Paying customers', value: 42, unit: 'count', as_of: '2026-10-10', grade: 'Stated', source: 'Typed', href: '/grow/revenue-and-traction?project=1', record_ref: 'project_metrics:1', snapshot_hash: 'a'.repeat(24), state: 'recorded' },
  { source_key: 'grow.mrr', area: 'grow', module: 'Grow › Revenue and traction', label: 'MRR', value: null, unit: 'usd', as_of: null, grade: 'Not recorded', source: null, href: '/grow/revenue-and-traction?project=1', record_ref: null, snapshot_hash: null, state: 'not_recorded' },
  { source_key: 'team.founders', area: 'team', module: 'Build › Founding team', label: 'Founders on the cap table', value: 2, unit: 'count', as_of: '2026-10-01', grade: 'Measured', source: 'Recorded', href: '/build/founding-team?project=1', record_ref: 'cap_table_holders:2', snapshot_hash: 'b'.repeat(24), state: 'recorded' },
];
const COVERAGE = { slots: 3, filled: 2, by_grade: { Measured: 1, Reviewed: 0, Sourced: 0, Stated: 1 }, not_recorded: 1, unreadable: 0 };
const ROWS = [
  { card: 'title', title: 'Title', purpose: 'Who we are' },
  { card: 'traction', title: 'Traction', purpose: 'Customers on record' },
  { card: 'team', title: 'Team', purpose: 'The founders' },
];
const metric = (key, label, value, grade) => ({ kind: 'metric', label, value, binding: { source_key: key, record_ref: null, as_of: null, grade, snapshot_hash: grade === 'Not recorded' ? null : 'a'.repeat(24) } });
const SLIDES = [
  { title: 'Title', spec_id: 'new:title', blocks: [{ kind: 'text', style: 'heading', text: 'Close the books in a day.' }] },
  { title: 'Traction', spec_id: 'new:traction', blocks: [{ kind: 'text', style: 'heading', text: 'Customers keep coming.' }, metric('grow.mrr', 'MRR', null, 'Not recorded'), metric('grow.paying_customers', 'Paying customers', '42', 'Stated')] },
  { title: 'Team', spec_id: 'new:team', blocks: [{ kind: 'text', style: 'heading', text: 'Team' }, metric('team.founders', 'Founders on the cap table', '2', 'Measured')] },
];

/* ------------------------------------------------------------------ *
 * The model
 * ------------------------------------------------------------------ */










/* ------------------------------------------------------------------ *
 * The drawn page
 * ------------------------------------------------------------------ */

const ORIGINAL = { api: { ...api }, newDeck: { ...newDeckApi }, sources: { ...deckSourcesApi }, editor: { ...deckEditorApi }, images: { ...deckImagesApi },
  narrative: { ...deckNarrativeApi }, batches: { ...deckBatchesApi }, areas: { ...deckAreasApi } };

/** D9105: the narrative outline as the Worker answers it: the planned cards and the plan's quote (synthetic). */
const plan = (b, over = {}) => ({
  project_id: 1, cards: [{ card: 'title', uid: 'c-title', title: 'Title', areas: [] }, { card: 'team', uid: 'c-team', title: 'Team', areas: [] }],
  quote: { class: 'deck_build', quote_uid: `nq_${b.audience}`, hold_microusd: 6000, runs: 3, refused: 0, ...over },
});
const RUN_UID = 'aaaaaaaa-0000-4000-8000-000000000001';
const STARTED = { deck_id: 20, version: 4, batch_uid: RUN_UID, class: 'deck_build', hold_microusd: 6000, replayed: false, proposals: [], refused: [] };
const DONE_RUN = { uid: RUN_UID, deck_id: 20, class: 'deck_build', state: 'done', state_line: 'Done', quote_microusd: 6000, held_microusd: 6000, charged_microusd: 1200,
  counts: { done: 1, running: 0, waiting: 0, failed: 0, stopped: 0 },
  steps: [{ seq: 1, card_uid: 'c-title', area_id: 'a1', element: 'title', kind: 'text', model_label: 'Model A', state: 'done', seconds: 1.9, cost_microusd: 1200 }] };
const refused = (code, message, status = 409) => { const e = new Error(message); e.status = status; e.code = code; e.data = { error: code, code, message }; return e; };

const BUILT_SLIDES = [
  ...SLIDES,
  // The Worker's own card for a slot nothing records: its heading, and the one not-recorded line.
  { title: 'Market', spec_id: 'new:market', blocks: [{ id: 'h', kind: 'text', style: 'heading', text: 'A crowded market.' }, { id: 'n', kind: 'text', style: 'paragraph', text: 'Not recorded on StudioOS yet: Competitors.' }],
    fields: [{ key: 'validate.competitors', label: 'Competitors', kind: 'auto', source: 'placeholder', binding: { source_key: 'validate.competitors' } }] },
];

async function mount(url, over = {}) {
  const calls = [];
  const stub = (target, name, fn, label = name) => { target[name] = (...a) => { calls.push([label, ...a]); return fn(...a); }; };
  stub(api, 'listProjects', async () => [{ id: 1, name: 'Synthetic venture' }]);
  stub(api, 'deckListVersions', over.versions || (async () => ({ versions: [{ id: 9, version: 3, is_current: true, theme: null }], proposal: null })));
  stub(api, 'deckMethods', async () => ({ methods: [{ id: 'yc_seed', label: 'YC seed' }, { id: 'sequoia', label: 'Sequoia', locked: true }] }));
  stub(api, 'deckRecommend', async () => ({}));
  stub(api, 'deckUpdate', async (id, body) => ({ id: 13, version: 5, title: body.title, slides: body.slides, theme: body.theme }));
  stub(api, 'getMe', async () => null);
  stub(newDeckApi, 'context', over.context || (async () => CONTEXT));
  stub(newDeckApi, 'quote', over.quote || (async (b) => ({ step: b.step, ai: true, hold_microusd: b.step === 'outline' ? 1100 : 6000, model: 'synthetic', quote_uid: `dq_${b.step}` })));
  stub(newDeckApi, 'outline', over.outline || (async () => ({ proposal: { id: 77, slides: [], outline: { rows: ROWS } }, outline: { rows: ROWS, proposed_by: 'Eadwyn' }, cost: { charged_microusd: 900 } })));
  stub(newDeckApi, 'build', over.build || (async () => ({
    proposal: { id: 77, base_deck_id: 9, slides: BUILT_SLIDES, kept: null, outline: { audience: 'series_a_fund', rows: ROWS } },
    progress: [], wording: { by: 'Eadwyn', dropped: 1 }, cost: { charged_microusd: 3200 },
  })));
  stub(newDeckApi, 'keepSlides', over.keepSlides || (async (_id, b) => (b.save ? { deck: { id: 12, version: 4, title: 'Pitch deck', slides: BUILT_SLIDES.slice(0, 3), theme: null } } : { proposal: { id: 77, slides: BUILT_SLIDES } })));
  stub(newDeckApi, 'regenerateCard', over.regenerateCard || (async () => { throw new Error('not stubbed'); }));
  stub(deckSourcesApi, 'list', over.sources || (async () => ({ project_id: 1, items: ITEMS, coverage: COVERAGE })));
  stub(deckEditorApi, 'brandKit', over.kit || (async () => ({ project_id: 1, kit: null })));
  stub(deckImagesApi, 'plan', async () => ({ capability: { available: false, reason: 'Image generation is not available on this deployment.' }, cards: [] }));
  stub(deckNarrativeApi, 'outline', over.plan || (async (b) => plan(b)), 'plan');
  stub(deckNarrativeApi, 'build', over.run || (async () => STARTED), 'run');
  stub(deckBatchesApi, 'events', async () => { throw refused('runtime_unavailable', 'Live progress is not available here.', 503); }, 'events');
  stub(deckBatchesApi, 'batch', over.batch || (async () => DONE_RUN), 'batch');
  stub(deckBatchesApi, 'markSeen', async () => ({ ok: true }), 'seen');
  stub(deckAreasApi, 'proposals', async () => ({ batch: { uid: RUN_UID, state: 'done' }, done: true, proposals: [] }), 'proposals');
  stub(api, 'deckGet', async (id) => ({ id, version: 4, title: 'Deck from your narrative', slides: [{ uid: 'c-title', title: 'Title', areas: [], blocks: [] }], theme: null }));
  const restore = installDocument();
  const make = document.createElement.bind(document);
  document.createElement = (tag) => { const n = make(tag); n.focus = () => { document.activeElement = n; }; return n; };
  const container = document.createElement('div'); document.body.appendChild(container);
  const rootEl = createRoot(container);
  const settle = () => act(async () => { for (let i = 0; i < 8; i += 1) await new Promise((r) => setTimeout(r, 0)); });
  await act(async () => { rootEl.render(h(MemoryRouter, { initialEntries: [url] }, h(NewDeck))); });
  await settle();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const pr = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const by = (id) => walk(container).find((n) => pr(n)['data-testid'] === id);
  const button = (label) => walk(container).find((n) => n.tagName === 'BUTTON' && (n.textContent || '').trim().startsWith(label));
  const text = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(text).join(' ') : n.textContent || '');
  return {
    calls, by, button, pr, all: () => walk(container),
    text: (n = container) => text(n).replace(/\s+/g, ' '),
    async press(node) { assert.ok(node, 'the control is drawn'); await act(async () => { await pr(node).onClick?.({ preventDefault() {}, stopPropagation() {} }); }); await settle(); },
    async change(node, value) { await act(async () => { pr(node).onChange?.({ target: { value, checked: value } }); }); await settle(); },
    async unmount() {
      await act(async () => rootEl.unmount()); restore();
      Object.assign(api, ORIGINAL.api); Object.assign(newDeckApi, ORIGINAL.newDeck); Object.assign(deckSourcesApi, ORIGINAL.sources);
      Object.assign(deckEditorApi, ORIGINAL.editor); Object.assign(deckImagesApi, ORIGINAL.images);
      Object.assign(deckNarrativeApi, ORIGINAL.narrative); Object.assign(deckBatchesApi, ORIGINAL.batches); Object.assign(deckAreasApi, ORIGINAL.areas);
    },
  };
}


const live = (b) => ({ step: b.step, ai: true, hold_microusd: b.step === 'outline' ? 1100 : 6000, model: 'synthetic', quote_uid: `dq_${b.step}_${b.audience}_${b.length}` });

test('1. the price is a state, and only an explicit no-cost answer is free', () => {
  assert.equal(priceState({ status: 'loading' }).kind, 'loading');
  assert.equal(priceState(null).kind, 'loading');
  assert.equal(priceState({ status: 'failed' }).kind, 'unavailable', 'a failed read is not free');
  assert.equal(priceState({ status: 'ok', quote: null }).kind, 'unavailable');
  assert.equal(priceState({ status: 'stale' }).kind, 'stale');
  assert.equal(priceState({ status: 'ok', quote: { ai: false, reason: 'pricing_unavailable', message: 'x' } }).kind, 'unavailable', 'pricing_unavailable is not free');
  assert.equal(priceState({ status: 'ok', quote: { ai: false, reason: 'misconfigured', message: 'x' } }).kind, 'unavailable');
  assert.equal(priceState({ status: 'ok', quote: { ai: false } }).kind, 'unavailable', 'a refusal with no reason is not free');
  for (const reason of ['assist_off', 'not_switched_on']) assert.equal(priceState({ status: 'ok', quote: { ai: false, reason } }).kind, 'free', reason);
  const metered = priceState({ status: 'ok', quote: live({ step: 'build', length: 'short' }) });
  assert.deepEqual([metered.kind, metered.hold, metered.quoteUid], ['metered', 6000, 'dq_build_undefined_short']);
  assert.equal(priceState({ status: 'ok', quote: { ai: true, hold_microusd: 6000 } }).kind, 'unavailable', 'a metered price that could not be pinned cannot be accepted');
  assert.equal(priceState({ status: 'ok', quote: { ai: true, hold_microusd: 6000 } }, { pinned: false }).kind, 'metered', 'a card quote is shown, not pinned');
  assert.deepEqual(['loading', 'unavailable', 'stale', 'free', 'metered'].map((kind) => canConfirm({ kind })), [false, false, false, true, true]);
  assert.equal(quoteUidOf(metered), 'dq_build_undefined_short');
  assert.equal(quoteUidOf({ kind: 'free' }), undefined);
  // The words: "free" / "at no cost" appear only for the explicit no-cost answer.
  const words = (price) => [outlineSentence(price, false), buildSentence(price, 3), fastPathLine(price), regenerateSentence(price, 'Team'), estimateLine(price, null) || ''].join(' ');
  for (const price of [null, { status: 'loading' }, { status: 'failed' }, { status: 'stale' }, { status: 'ok', quote: { ai: false, reason: 'pricing_unavailable', message: 'The price could not be worked out.' } }]) {
    assert.doesNotMatch(words(price && !price.quote && price.status ? priceState(price) : price?.quote ? price.quote : price), /no cost|free\b/i, JSON.stringify(price));
  }
  assert.match(words({ ai: false, reason: 'assist_off' }), /at no cost/);
  assert.match(buildSentence(priceState({ status: 'stale' }), 2), new RegExp(PRICE_STALE.slice(0, 30)));
  assert.match(buildSentence(priceState({ status: 'loading' }), 2), new RegExp(PRICE_LOADING));
});

test('2. guided path: outline generation and the build each send their own exact quote_uid, quoted with the round', async () => {
  const m = await mount(`${NEW_PATH}?project_id=1`, { quote: async (b) => live(b) });
  try {
    const quotes = m.calls.filter(([n]) => n === 'quote').map(([, b]) => b);
    assert.ok(quotes.every((b) => 'round_ref' in b), 'every quote carries the round the run will carry');
    await m.press(m.by('pitch-new-regenerate'));
    assert.ok(!m.pr(m.by('pitch-new-confirm')).disabled, 'a metered, pinned price can be confirmed');
    await m.press(m.by('pitch-new-confirm'));
    const [, outlineBody] = m.calls.filter(([n]) => n === 'outline').at(-1);
    assert.equal(outlineBody.quote_uid, 'dq_outline_seed_fund_standard', 'the outline run names the outline quote');
    await m.press(m.by('pitch-new-build'));
    await m.press(m.by('pitch-new-confirm'));
    const [, buildBody, key] = m.calls.filter(([n]) => n === 'run').at(-1);
    // D9105: the build names the plan's quote, not the outline's. Mutation checked: send quoteUidOf(pOutline) → this fails.
    assert.equal(buildBody.quote_uid, 'nq_seed_fund', 'the build names the build quote, not the outline\'s');
    // D9438: and the page's outline, length and round, so what is priced is what is built.
    assert.deepEqual([buildBody.project_id, buildBody.audience, buildBody.length, buildBody.round_ref], [1, 'seed_fund', 'standard', buildBody.round_ref]);
    assert.ok(Array.isArray(buildBody.outline) && buildBody.outline.length > 0, 'the outline rows are sent');
    assert.match(key, /^newdeck-/, 'one Idempotency-Key per press');
    assert.equal(m.calls.filter(([n]) => n === 'build').length, 0, 'the synchronous /decks/generate is not called');
  } finally { await m.unmount(); }
});

test('3. a failed quote read, pricing_unavailable and a loading price cannot be confirmed, never read as free, and retry works', async () => {
  for (const [name, quote] of [
    ['read failed', async () => { throw new Error('network'); }],
    ['nothing to run', async (b) => plan(b, { runs: 0, hold_microusd: 0 })],
    ['never answers', () => new Promise(() => {})],
  ]) {
    const m = await mount(`${NEW_PATH}?project_id=1`, { plan: quote });
    try {
      await m.press(m.by('pitch-new-build'));
      assert.equal(m.pr(m.by('pitch-new-confirm')).disabled, true, `${name}: Confirm is off`);
      assert.doesNotMatch(m.text(m.by('pitch-new-dialog')), /no cost|free\b/i, `${name}: nothing says free`);
      const before = m.calls.filter(([n]) => n === 'run').length;
      // D9211: the press goes through act like every other, so what it sets lands before the count below.
      await act(async () => { await m.pr(m.by('pitch-new-confirm')).onClick?.({ preventDefault() {} }); });
      assert.equal(m.calls.filter(([n]) => n === 'run').length, before, `${name}: no build is sent`);
      if (name !== 'never answers') {
        assert.ok(m.by('pitch-new-reprice'), `${name}: the retry is offered`);
        const reads = m.calls.filter(([n]) => n === 'plan').length;
        await m.press(m.by('pitch-new-reprice'));
        assert.ok(m.calls.filter(([n]) => n === 'plan').length > reads, `${name}: the price is read again`);
      }
    } finally { await m.unmount(); }
  }
});

test('4. D9105: a plan that holds nothing still names its quote, and is never called free', async () => {
  const m = await mount(`${NEW_PATH}?project_id=1`, { plan: async (b) => plan(b, { hold_microusd: 0 }) });
  try {
    await m.press(m.by('pitch-new-build'));
    assert.equal(m.pr(m.by('pitch-new-price'))['data-price-state'], 'metered');
    assert.doesNotMatch(m.text(m.by('pitch-new-price')), /no cost|free\b/i);
    assert.ok(!m.pr(m.by('pitch-new-confirm')).disabled);
    await m.press(m.by('pitch-new-confirm'));
    const [, body] = m.calls.filter(([n]) => n === 'run').at(-1);
    assert.equal(body.quote_uid, 'nq_seed_fund', 'the run names the plan it was shown');
  } finally { await m.unmount(); }
});

test('5. changing a price-relevant input drops the old quote and reads a new one; the build sends the new quote_uid', async () => {
  const m = await mount(`${NEW_PATH}?project_id=1`);
  try {
    await m.press(m.by('pitch-new-step-3'));
    await m.press(m.by('pitch-new-audience-angel'));
    const plans = m.calls.filter(([n]) => n === 'plan').map(([, b]) => b);
    assert.ok(plans.some((b) => b.audience === 'angel'), 'the build is priced for the new audience');
    await m.press(m.by('pitch-new-build'));
    await m.press(m.by('pitch-new-confirm'));
    const [, body] = m.calls.filter(([n]) => n === 'run').at(-1);
    assert.equal(body.audience, 'angel');
    assert.equal(body.quote_uid, 'nq_angel', 'the quote for the other audience is not sent for this one');
    // The plan and the run carry the same price-relevant inputs.
    const q = plans.filter((b) => b.audience === 'angel').at(-1);
    for (const k of ['project_id', 'audience']) assert.deepEqual(q[k], body[k], k);
  } finally { await m.unmount(); }
  // While the new price is still being read, the old one cannot be confirmed.
  const slow = await mount(`${NEW_PATH}?project_id=1`, { plan: async (b) => (b.audience === 'angel' ? new Promise(() => {}) : plan(b)) });
  try {
    await slow.press(slow.by('pitch-new-audience-angel'));
    await slow.press(slow.by('pitch-new-build'));
    assert.equal(slow.pr(slow.by('pitch-new-confirm')).disabled, true, 'the seed fund quote is not offered for the angel deck');
    assert.match(slow.text(slow.by('pitch-new-dialog')), new RegExp(PRICE_LOADING));
  } finally { await slow.unmount(); }
  // With no outline there is nothing to build: the plan's price is not shown for rows that are not there.
  const none = await mount(`${NEW_PATH}?project_id=1`);
  try {
    await none.press(none.by('pitch-new-length-short'));
    assert.equal(none.pr(none.by('pitch-new-build')).disabled, true, 'no rows, no build');
    assert.doesNotMatch(none.text(), /Estimated \$/, 'and the price of the old outline is not still on the page');
    await none.press(none.by('pitch-new-length-standard'));
    assert.ok(!none.pr(none.by('pitch-new-build')).disabled);
  } finally { await none.unmount(); }
});

test('6. a stale quote is refused by the Worker, the price is read again, and the build is not re-sent on its own', async () => {
  let n = 0;
  const run = async () => { throw refused('quote_stale', 'The price, the cards or your records changed since this quote, or it expired.'); };
  const m = await mount(`${NEW_PATH}?project_id=1`, { plan: async (b) => plan(b, { quote_uid: `nq_${(n += 1)}` }), run });
  try {
    await m.press(m.by('pitch-new-build'));
    await m.press(m.by('pitch-new-confirm'));
    assert.equal(m.calls.filter(([c]) => c === 'run').length, 1, 'one attempt');
    assert.equal(m.pr(m.by('pitch-new-price'))['data-price-state'], 'stale');
    assert.equal(m.pr(m.by('pitch-new-confirm')).disabled, true);
    assert.match(m.text(m.by('pitch-new-price')), /Quote expired/);
    assert.equal(m.calls.filter(([c]) => c === 'run').length, 1, 'no automatic retry');
    await m.press(m.by('pitch-new-reprice'));
    await m.press(m.by('pitch-new-build'));
    assert.equal(m.calls.filter(([c]) => c === 'run').length, 1, 'nothing was re-sent by itself');
    await m.press(m.by('pitch-new-confirm'));
    const builds = m.calls.filter(([c]) => c === 'run');
    assert.equal(builds.length, 2);
    assert.notEqual(builds[0][1].quote_uid, builds[1][1].quote_uid, 'the second attempt names the refreshed quote');
    assert.notEqual(builds[0][2], builds[1][2], 'a refused press is a new press, with its own key');
  } finally { await m.unmount(); }
});

test('7. one-click Build sends the exact quote_uid, will not run on an unread or unpinned price, and re-prices on a stale one', async () => {
  const src = readFileSync(resolve(root, 'frontend/src/pages/raise/pitch/OneClickBuild.jsx'), 'utf8');
  assert.match(src, /if \(!brief \|\| !canConfirm\(price\) \|\| busy\) return;/, 'the press is guarded');
  assert.match(src, /run: true, quoteUid: quoteUidOf\(price\)/, 'and names the accepted quote');
  assert.match(src, /why\.code === 'quote_stale' \|\| why\.code === 'quote_required'/, 'and asks again on a stale or missing quote');
  assert.match(src, /setSlot\(\{ status: 'loading' \}\);\n(\s+\/\/.*\n)*\s+narrativeOutline\(/, 'an input change drops the old quote before the new read');
  const m = await mount(`${NEW_PATH}?project_id=1`);
  try {
    await m.press(m.by('pitch-new-fast-build'));
    assert.ok(!m.pr(m.by('pitch-new-confirm')).disabled);
    await m.press(m.by('pitch-new-confirm'));
    const [, body] = m.calls.filter(([n]) => n === 'run').at(-1);
    assert.equal(body.quote_uid, 'nq_seed_fund', 'the shortcut uses the same plan and confirmation as the guided flow');
  } finally { await m.unmount(); }
  const off = await mount(`${NEW_PATH}?project_id=1`, { plan: async () => { throw new Error('network'); } });
  try {
    await off.press(off.by('pitch-new-fast-build'));
    assert.equal(off.pr(off.by('pitch-new-confirm')).disabled, true, 'a failed read cannot be confirmed');
    assert.doesNotMatch(off.text(off.by('pitch-new-price')), /no cost|free\b/i);
    assert.ok(off.by('pitch-new-reprice'));
  } finally { await off.unmount(); }
});


test('#6056: back and forward retain audience, length, sources and outline edits', async () => {
  const m = await mount(`${NEW_PATH}?project_id=1`);
  try {
    await m.press(m.by('pitch-new-audience-angel'));
    await m.press(m.by('pitch-new-step-2'));
    const source = m.all().find((n) => m.pr(n)['aria-label'] === 'Use Paying customers');
    assert.ok(source);
    await m.change(source, false);
    await m.press(m.by('pitch-new-step-3'));
    const title = m.all().find((n) => m.pr(n)['aria-label'] === 'Title of card 1');
    await m.change(title, 'Our venture');
    await m.press(m.by('pitch-new-build'));
    assert.equal(m.pr(m.by('pitch-new-price'))['data-price-state'], 'metered');
    assert.match(m.text(m.by('pitch-new-price')), /Confirmed · metered/);
    await m.press(m.by('pitch-new-back'));
    assert.equal(m.pr(title).value, 'Our venture');
    await m.press(m.by('pitch-new-step-1'));
    assert.equal(m.pr(m.by('pitch-new-audience-angel'))['aria-checked'], true);
    await m.press(m.by('pitch-new-step-2'));
    assert.equal(m.pr(source).checked, false);
    await m.press(m.by('pitch-new-step-4'));
    assert.equal(m.pr(m.by('pitch-new-step-4'))['aria-current'], 'step');
    await m.press(m.by('pitch-new-confirm'));
    // D9438 (#9438): the build takes the edits kept across the steps: the edited title and the record left out.
    // Mutation checked: drop `exclude` from narrativeBody → the unticked record is not sent and this fails.
    const body = m.calls.filter(([n]) => n === 'run').at(-1)[1];
    assert.deepEqual([body.project_id, body.audience, body.quote_uid], [1, 'angel', 'nq_angel']);
    assert.equal(body.outline[0].title, 'Our venture');
    assert.deepEqual(body.exclude, ['grow.paying_customers']);
  } finally { await m.unmount(); }
});

test('#6056: price step draws all five price states from the existing model', async () => {
  for (const [kind, quote, line] of [
    ['loading', () => new Promise(() => {}), /Reading the price/],
    ['unavailable', async () => ({ cards: [], quote: null }), /Price unavailable/],
    ['metered', async (b) => plan(b), /Confirmed · metered/],
  ]) {
    const m = await mount(`${NEW_PATH}?project_id=1`, { plan: quote });
    try {
      await m.press(m.by('pitch-new-step-4'));
      assert.equal(m.pr(m.by('pitch-new-price'))['data-price-state'], kind);
      assert.match(m.text(m.by('pitch-new-price')), line);
      assert.equal(m.pr(m.by('pitch-new-confirm')).disabled, !['free', 'metered'].includes(kind));
      assert.equal(m.calls.filter(([n]) => n === 'run').length, 0, 'navigation never generates');
    } finally { await m.unmount(); }
  }
});

test('#6056: a superseded quote cannot replace the current audience price', async () => {
  let resolveOld;
  const m = await mount(`${NEW_PATH}?project_id=1`, { plan: async (b) => b.audience === 'seed_fund'
    ? new Promise((resolve) => { resolveOld = resolve; }) : plan(b) });
  try {
    // The seed fund plan is asked for at the outline step (#5218: never on arrival), then the audience changes under it.
    await m.press(m.by('pitch-new-step-3'));
    await m.press(m.by('pitch-new-audience-angel'));
    await act(async () => { resolveOld(plan({ audience: 'seed_fund' }, { hold_microusd: 9000000 })); });
    await m.press(m.by('pitch-new-step-4'));
    assert.match(m.text(m.by('pitch-new-dialog-hold')), /\$0\.0060/);
    await m.press(m.by('pitch-new-confirm'));
    assert.equal(m.calls.filter(([n]) => n === 'run').at(-1)[1].quote_uid, 'nq_angel');
  } finally { await m.unmount(); }
});

test('#6056: generating blocks navigation and duplicate confirmations', async () => {
  let finish;
  const m = await mount(`${NEW_PATH}?project_id=1`, { run: () => new Promise((resolve) => { finish = resolve; }) });
  try {
    await m.press(m.by('pitch-new-step-4'));
    const confirm = m.pr(m.by('pitch-new-confirm')).onClick;
    let first;
    await act(async () => { first = confirm(); confirm(); });
    assert.equal(m.calls.filter(([n]) => n === 'run').length, 1);
    assert.equal(m.pr(m.by('pitch-new-step-5'))['aria-current'], 'step');
    assert.equal(m.pr(m.by('pitch-new-step-1')).disabled, true);
    assert.ok(!m.by('pitch-new-confirm'));
    await act(async () => { finish(STARTED); await first; });
    await act(async () => { for (let i = 0; i < 8; i += 1) await new Promise((r) => setTimeout(r, 0)); });
    // D9105: the run is followed (the stream is off here, so the run is read) until it ends; Review opens it.
    assert.ok(!m.by('pitch-new-confirm'), 'a second build cannot start while the first is followed');
    assert.match(m.text(m.by('pitch-build-progress-state')), /^Done$/);
    await m.press(m.by('pitch-build-progress-review'));
    assert.deepEqual(m.calls.filter(([n]) => n === 'seen').map(([, uid]) => uid), [RUN_UID], 'Review marks the run seen');
    assert.equal(m.pr(m.by('pitch-new-step-6'))['aria-current'], 'step');
    assert.ok(m.by('pitch-run-review'), 'the run\'s proposal is reviewed');
  } finally { await m.unmount(); }
});

test('#6056: price summary distinguishes unreadable, pending and a recorded zero source count', async () => {
  for (const [sources, expected] of [
    [async () => { throw new Error('Synthetic sources unavailable'); }, /Sources unavailable/],
    [() => new Promise(() => {}), /Reading sources/],
    [async () => ({ project_id: 1, items: [], coverage: { slots: 0, filled: 0, by_grade: { Measured: 0, Reviewed: 0, Sourced: 0, Stated: 0 }, not_recorded: 0, unreadable: 0 } }), /0 recorded sources selected/],
  ]) {
    const m = await mount(`${NEW_PATH}?project_id=1`, { sources });
    try {
      await m.press(m.by('pitch-new-step-4'));
      const price = m.text(m.by('pitch-new-price'));
      assert.match(price, expected);
      if (!expected.source.startsWith('0')) assert.doesNotMatch(price, /0 recorded sources selected/);
    } finally { await m.unmount(); }
  }
});
