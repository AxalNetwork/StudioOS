/**
 * D897 (#2677, part 3 of #2434) — New deck at /raise/pitch/new and the
 * studio's fast path (PD2). D1604 (#3716, pd2, plan §11 step 14) put New deck
 * on one page: Audience and stage, Sources, Outline, with the one-click on
 * top and no prompt field; Build lands on the review shared with the
 * one-click (`OneClickBuild.jsx`, pinned in `pitch_v2_oneclick_d1604`).
 *
 * What this file holds New deck to:
 *   · every figure is from a read (context, sources, a quote, the proposal);
 *     an empty slot reads "Not recorded on StudioOS" with its module link;
 *   · the brief starts from the context read, never a literal of the client's;
 *   · no field takes typed instructions: those live in the editor only;
 *   · an outline row that states a figure is flagged before it is sent, and
 *     the Worker's refusal is drawn with the module that records it;
 *   · Regenerate and Build deck show their cost first in a dialog, and each
 *     run names its rail option;
 *   · the studio's New deck and fast path open it; the route is static.
 *   · D9105 (#9105, the owner's (a)): Build deck is the narrative build run
 *     (`POST /api/decks/narrative/build`), priced by the narrative outline's
 *     quote; its run is followed, and Review opens the run's proposal, saved
 *     with Save as a version.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/new_deck_d897.test.mjs
 */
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
  NEW_PATH, addRow, aiTokens, buildSentence, chipsFor, editRow, estimateLine, fastBrief, fastPathLine, moveRow,
  numberIn, outlineSentence, promptWarning, refusalOf, removeRow, roundLine, rowWarning, startOptions,
  STALE_GONE, STALE_LINE, canRegenerate, cardQuoteBody, regenerateSentence, regeneratedLine, withBase,
} from '../src/pages/raise/pitch/newDeckModel.js';

const h = React.createElement;
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (rel) => readFileSync(resolve(root, rel), 'utf8');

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

test('AI tokens print as the receipt does: four places under a dollar', () => {
  assert.equal(aiTokens(6000), '$0.0060');
  assert.equal(aiTokens(1_250_000), '$1.25');
  assert.equal(aiTokens(0), '$0.0000');
  assert.equal(aiTokens(null), null);
  assert.equal(aiTokens('x'), null);
});

test('the prompt is flagged as the Worker would refuse it, and "one" is not a figure', () => {
  assert.ok(promptWarning('Say we have 200 customers'));
  assert.ok(promptWarning('Fourteen of twenty-three said yes'));
  assert.equal(promptWarning('Lead with one ledger and the team'), null);
  // The same rule as services/decks/numbers.ts (D1588 moved it out of newDeck.ts): the word list is copied, so both must change together.
  const worker = read('cloudflare-worker/src/services/decks/numbers.ts');
  const words = (src) => JSON.stringify(src.match(/NUMBER_WORDS = \[([^\]]+)\]/)[1].match(/'[a-z]+'/g));
  assert.equal(words(read('frontend/src/pages/raise/pitch/newDeckModel.js')), words(worker));
  for (const t of ['$5', '40%', 'a dozen', '3x']) assert.ok(numberIn(t), t);
});

test('a refused press reads its sentence and links the module that records the figure', () => {
  const e = Object.assign(new Error('Figures come from your records, never from the prompt. Record paying customers in Grow › Revenue and traction, and the deck reads it from there.'), {
    status: 422, code: 'figure_in_prompt', data: { error: 'figure_in_prompt', module: 'Grow › Revenue and traction', href: '/grow/revenue-and-traction?project=1' },
  });
  assert.deepEqual(refusalOf(e).link, { text: 'Open Grow › Revenue and traction ›', href: '/grow/revenue-and-traction?project=1' });
  assert.equal(refusalOf(Object.assign(new Error('x'), { status: 422, code: 'figure_in_prompt', data: { href: 'https://evil.example' } })).link, null, 'only an app path');
  assert.equal(refusalOf(Object.assign(new Error('Out of tokens'), { status: 402, code: 'budget_user_month' })).topUp.text, 'Add tokens');
  assert.equal(refusalOf(Object.assign(new Error('Plan'), { status: 402, code: 'tier_required' })).topUp, null);
});

test('the round line says what is recorded, and Not recorded for the rest', () => {
  assert.equal(roundLine(CONTEXT.round), 'Synthetic seed · SAFE · $1,500,000 · close 15 Dec 2026');
  assert.equal(roundLine({ name: null, target_amount: null, close_date: null, instrument: null }), 'Round · instrument not recorded · amount not recorded · close not recorded');
  assert.equal(roundLine(null), null);
});

test('Start from: blank, each past version, then the templates with their plan lock', () => {
  const o = startOptions([{ id: 9, version: 3 }], [{ id: 'yc_seed', label: 'YC seed' }, { id: 'sequoia', label: 'Sequoia', locked: true }]);
  assert.deepEqual(o.map((x) => [x.kind, x.label, Boolean(x.locked)]), [['blank', 'Blank', false], ['version', 'Past version v3', false], ['template', 'YC seed', false], ['template', 'Sequoia', true]]);
});

test('outline rows reorder, edit, delete and add from the catalogue; a numbered row is flagged', () => {
  assert.deepEqual(moveRow(ROWS, 0, 2).map((r) => r.card), ['traction', 'team', 'title']);
  assert.equal(moveRow(ROWS, 0, 9), ROWS);
  assert.deepEqual(removeRow(ROWS, 1).map((r) => r.card), ['title', 'team']);
  assert.equal(editRow(ROWS, 1, { title: 'Momentum' })[1].title, 'Momentum');
  assert.deepEqual(addRow(ROWS, 'every_figure', CATALOGUE).at(-1), { card: 'every_figure', title: 'Appendix · Every figure', purpose: 'Each recorded figure with its source' });
  assert.equal(addRow(ROWS, 'nope', CATALOGUE), ROWS);
  assert.match(rowWarning(editRow(ROWS, 1, { title: '200 customers' })), /Row 2 names a figure/);
  assert.equal(rowWarning(ROWS), null);
});

test('chips are the card\'s slots as recorded now, less the ones unticked at PD4', () => {
  assert.deepEqual(chipsFor(ROWS[1], CATALOGUE, ITEMS).map((c) => [c.label, c.recorded]), [['MRR', false], ['Paying customers', true]]);
  assert.deepEqual(chipsFor(ROWS[1], CATALOGUE, ITEMS, new Set(['grow.mrr'])).map((c) => c.key), ['grow.paying_customers']);
  assert.deepEqual(chipsFor({ card: 'every_figure' }, CATALOGUE, ITEMS).map((c) => c.key), ['grow.paying_customers', 'team.founders'], 'the appendix lists what is recorded');
});

test('the estimate is the quote, beside the member\'s own average', () => {
  assert.equal(estimateLine({ ai: true, hold_microusd: 6000 }, CONTEXT.averages.build), 'Estimated $0.0060 · Your average $0.0052 over 6 runs');
  assert.equal(estimateLine({ ai: true, hold_microusd: 6000 }, null), 'Estimated $0.0060');
  assert.match(estimateLine({ ai: false, reason: 'assist_off' }), /AI is off on this page/);
  assert.equal(estimateLine(null, null), null);
});

test('every write\'s dialog says what it changes and what it costs', () => {
  assert.match(outlineSentence({ ai: true, hold_microusd: 1100 }, false), /holds up to \$0\.0011 in AI tokens.*replaces any deck proposal you have not kept; no deck version changes/);
  assert.match(outlineSentence({ ai: true, hold_microusd: 1100 }, true), /a new outline in place of this one/);
  assert.match(buildSentence({ ai: true, hold_microusd: 6000 }, 12), /builds 12 cards from your records.*up to \$0\.0060.*nothing is saved until you accept it/);
  assert.match(buildSentence({ ai: false, reason: 'assist_off' }, 1), /builds 1 card .*AI is off/);
  // D1604 (#3716, §3.2): the one-click's line names the brief the context read gave, never a guessed one.
  const brief = fastBrief({ fast_path: { audience: 'pre_seed_fund', length: 'short' }, audiences: [{ id: 'pre_seed_fund', label: 'Pre-seed fund' }], standard: { short: [1, 2, 3, 4, 5, 6] } });
  assert.deepEqual(brief, { audience: 'pre_seed_fund', length: 'short', label: 'Pre-seed fund', cards: 6, why: null });
  assert.match(fastPathLine({ ai: true, hold_microusd: 6000 }, brief), /^6 cards from everything on record, for the Pre-seed fund audience\. Review sources afterwards\. About \$0\.0060 in AI tokens\.$/);
  assert.equal(fastPathLine(null), 'A deck from everything on record. Review sources afterwards. Reading the price…', 'before the read, no audience is named, and no price is claimed (D4597)');
  assert.match(buildSentence(null, null), /^StudioOS builds the deck from your records\./);
  // #3877's inferred brief wins over fast_path when the read carries it.
  const inferred = fastBrief({ fast_path: { audience: 'seed_fund', length: 'standard' }, inferred: { audience: 'angel', length: 'short', why: 'Your venture is at idea stage.' }, audiences: [{ id: 'angel', label: 'Angel' }] });
  assert.deepEqual([inferred.audience, inferred.length, inferred.why], ['angel', 'short', 'Your venture is at idea stage.']);
  assert.equal(fastBrief(null), null, 'no read, no brief');
  assert.equal(fastBrief({ audiences: [] }), null, 'a read without fast_path gives no brief');
  for (const s of [outlineSentence(null, false), buildSentence(null, 2), fastPathLine(null)]) assert.doesNotMatch(s, /credit/i);
});

/* ------------------------------------------------------------------ *
 * The drawn page
 * ------------------------------------------------------------------ */

const ORIGINAL = { api: { ...api }, newDeck: { ...newDeckApi }, sources: { ...deckSourcesApi }, editor: { ...deckEditorApi }, images: { ...deckImagesApi },
  narrative: { ...deckNarrativeApi }, batches: { ...deckBatchesApi }, areas: { ...deckAreasApi } };

// D9105: the narrative plan, the run it starts and what the run proposed (synthetic).
const RUN_UID = 'aaaaaaaa-0000-4000-8000-000000000002';
const plan = (b) => ({ project_id: 1, cards: [{ card: 'title', uid: 'c-title', title: 'Title', areas: [] }, { card: 'team', uid: 'c-team', title: 'Team', areas: [] }],
  left_out: [{ card: 'traction', title: 'Traction', line: 'Traction not evidenced' }],
  quote: { class: 'deck_build', quote_uid: `nq_${b.audience}`, hold_microusd: 6000, runs: 2, refused: 0 } });
const STARTED = { deck_id: 20, version: 4, batch_uid: RUN_UID, class: 'deck_build', hold_microusd: 6000, replayed: false, proposals: [], refused: [] };
const DONE_RUN = { uid: RUN_UID, deck_id: 20, class: 'deck_build', state: 'done', state_line: 'Done', quote_microusd: 6000, held_microusd: 6000, charged_microusd: 1200,
  counts: { done: 1, running: 0, waiting: 0, failed: 0, stopped: 0 },
  steps: [{ seq: 1, card_uid: 'c-title', area_id: 'a1', element: 'title', kind: 'text', model_label: 'Model A', state: 'done', seconds: 1.9, cost_microusd: 1200 }] };
const BUILT_VERSION = { id: 20, version: 4, title: 'Deck from your narrative', theme: null,
  slides: [{ uid: 'c-title', title: 'Title', structure: 'title', areas: [{ id: 'a1', c1: 1, c2: 12, r1: 1, r2: 2 }], blocks: [] }, { uid: 'c-team', title: 'Team', areas: [], blocks: [] }] };
const RUN_PROPOSALS = [{ uid: 'bbbbbbbb-0000-4000-8000-000000000003', card_uid: 'c-title', area_id: 'a1', element: 'title', state: 'ready', accepted_variant: null,
  variants: [{ n: 1, state: 'ready', model_label: 'Model A', payload: { kind: 'text', before: '', after: 'Close the books in a day.' } }] }];

const BUILT_SLIDES = [
  ...SLIDES,
  // The Worker's own card for a slot nothing records: its heading, and the one not-recorded line.
  { title: 'Market', spec_id: 'new:market', blocks: [{ id: 'h', kind: 'text', style: 'heading', text: 'A crowded market.' }, { id: 'n', kind: 'text', style: 'paragraph', text: 'Not recorded on StudioOS yet: Competitors.' }],
    fields: [{ key: 'validate.competitors', label: 'Competitors', kind: 'auto', source: 'placeholder', binding: { source_key: 'validate.competitors' } }] },
];

async function mount(url, over = {}) {
  const calls = [];
  const stub = (target, name, fn) => { target[name] = (...a) => { calls.push([name, ...a]); return fn(...a); }; };
  stub(api, 'listProjects', async () => [{ id: 1, name: 'Synthetic venture' }]);
  stub(api, 'deckListVersions', over.versions || (async () => ({ versions: [{ id: 9, version: 3, is_current: true, theme: null }], proposal: null })));
  stub(api, 'deckMethods', over.methods || (async () => ({ methods: [{ id: 'yc_seed', label: 'YC seed' }, { id: 'sequoia', label: 'Sequoia', locked: true }] })));
  stub(api, 'deckGet', async (id) => (String(id) === '20' ? BUILT_VERSION : { slides: [{ title: 'Saved cover', body: 'Actual saved content' }] }));
  stub(api, 'deckApplyMethod', async () => ({}));
  stub(api, 'deckRecommend', async () => ({}));
  stub(api, 'deckUpdate', async (id, body) => ({ id: 13, version: 5, title: body.title, slides: body.slides, theme: body.theme }));
  stub(api, 'getMe', async () => null);
  stub(newDeckApi, 'context', over.context || (async () => CONTEXT));
  stub(newDeckApi, 'quote', async (b) => ({ step: b.step, ai: true, hold_microusd: b.step === 'outline' ? 1100 : 6000, model: 'synthetic', quote_uid: `dq_${b.step}` }));
  stub(newDeckApi, 'outline', over.outline || (async () => ({ proposal: { id: 77, slides: [], outline: { rows: ROWS } }, outline: { rows: ROWS, proposed_by: 'Eadwyn' }, cost: { charged_microusd: 900 } })));
  stub(newDeckApi, 'build', over.build || (async () => ({
    proposal: { id: 77, base_deck_id: 9, slides: BUILT_SLIDES, kept: null, outline: { audience: 'series_a_fund', rows: ROWS } },
    progress: [], wording: { by: 'Eadwyn', dropped: 1 }, cost: { charged_microusd: 3200 },
  })));
  stub(newDeckApi, 'keepSlides', over.keepSlides || (async (_id, b) => (b.save ? { deck: { id: 12, version: 4, title: 'Pitch deck', slides: BUILT_SLIDES.slice(0, 3), theme: null } } : { proposal: { id: 77, slides: BUILT_SLIDES } })));
  stub(newDeckApi, 'regenerateCard', over.regenerateCard || (async () => { throw new Error('not stubbed'); }));
  stub(deckSourcesApi, 'list', async () => ({ project_id: 1, items: ITEMS, coverage: COVERAGE }));
  stub(deckEditorApi, 'brandKit', over.kit || (async () => ({ project_id: 1, kit: null })));
  stub(deckImagesApi, 'plan', async () => ({ capability: { available: false, reason: 'Image generation is not available on this deployment.' }, cards: [] }));
  const as = (target, name, fn, label) => { target[name] = (...a) => { calls.push([label, ...a]); return fn(...a); }; };
  as(deckNarrativeApi, 'outline', async (b) => plan(b), 'plan');
  as(deckNarrativeApi, 'build', async () => STARTED, 'run');
  as(deckBatchesApi, 'events', async () => { throw Object.assign(new Error('Live progress is not available here.'), { status: 503, code: 'runtime_unavailable' }); }, 'events');
  as(deckBatchesApi, 'batch', async () => DONE_RUN, 'batch');
  as(deckBatchesApi, 'markSeen', async () => ({ ok: true }), 'seen');
  as(deckAreasApi, 'proposals', async () => ({ batch: { uid: RUN_UID, state: 'done' }, done: true, proposals: RUN_PROPOSALS }), 'proposals');
  as(deckAreasApi, 'accept', async (_d, _c, _a, uid) => ({ proposal: { uid, state: 'accepted' } }), 'accept');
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

test('PS-03: six steps retain the record-derived brief and no prompt', async () => {
  const m = await mount(`${NEW_PATH}?project_id=1`);
  try {
    for (const id of ['pitch-new-page', 'pitch-new-fast', 'pitch-new-audience', 'pitch-new-sources', 'pitch-new-outline', 'sources-step']) assert.ok(m.by(id), id);
    assert.equal(m.pr(m.by('pitch-new-step-1'))['aria-current'], 'step');
    assert.equal(m.pr(m.by('pitch-new-sources'))['aria-hidden'], true);
    await m.press(m.by('pitch-new-step-2'));
    assert.equal(m.pr(m.by('pitch-new-sources'))['aria-hidden'], false);
    assert.equal(m.pr(m.by('pitch-new-audience'))['aria-hidden'], true);
    const t = m.text();
    for (const a of CONTEXT.audiences) assert.ok(t.includes(a.label), a.label);
    assert.match(t, /Synthetic seed · SAFE · \$1,500,000 · close 15 Dec 2026/);
    assert.match(t, /Reviewed · counsel approved/);
    assert.match(t, /Past version v3/);
    assert.match(t, /Sequoia Plan/);
    // The owner's rule: typed instructions live only in the editor. Mutation checked: put the prompt back → this fails.
    assert.ok(!m.all().some((n) => n.tagName === 'TEXTAREA'), 'no free-text field on New deck');
    assert.ok(!m.by('pitch-new-prompt'));
    // The brief is the context read's (its fast_path here), never a literal of the page's.
    assert.equal(m.pr(m.by('pitch-new-audience-seed_fund'))['aria-checked'], true);
    assert.equal(m.pr(m.by('pitch-new-length-standard'))['aria-checked'], true);
    // The outline is the length's standard outline at once, free, each row with its why line.
    assert.ok(m.by('pitch-new-row-1'));
    assert.match(m.text(m.by('pitch-new-why-1')), /The founders and what they bring/);
    // Stage: the plan by stage waits on #3774, drawn greyed with its reason.
    // D1522 (#3774): the stage plan's route is on main, so the chips no longer read Coming later.
    assert.equal(m.text(m.by('pitch-new-stage')), 'Stage Pre-seed Seed Series A Series B+');
    assert.equal(m.pr(m.by('pitch-new-stage')).title, undefined);
    // #6065: a context with no stage orders draws no reorder control at all, never a greyed one.
    assert.ok(!m.by('pitch-new-reorder'));
  } finally { await m.unmount(); }
});

const STAGE_ORDERS = [
  { id: 'seed', label: 'Seed', order: ['title', 'problem', 'solution', 'traction', 'team'] },
  { id: 'series_a', label: 'Series A', order: ['title', 'traction', 'problem', 'solution', 'team'] },
];

test('#6065: Reorder for stage moves the outline rows, keeps the edits, and the build plans the new order', async () => {
  const rows = ['title', 'problem', 'solution', 'traction', 'team'].map((card) => ({ card, title: `Card ${card}`, purpose: '' }));
  const context = { ...CONTEXT, inferred: null, stage_orders: STAGE_ORDERS, standard: { ...CONTEXT.standard, standard: rows } };
  const m = await mount(`${NEW_PATH}?project_id=1`, { context: async () => context });
  const titles = () => m.all().filter((n) => /^Title of card/.test(m.pr(n)['aria-label'] || '')).map((n) => m.pr(n).value);
  try {
    await m.press(m.by('pitch-new-step-3'));
    // No stage on the venture's record: none is guessed, and the press waits for a choice.
    assert.equal(m.pr(m.by('pitch-new-reorder')).disabled, true);
    assert.match(m.text(m.by('pitch-new-reorder-said')), /Choose a stage/);
    await m.change(m.all().find((n) => m.pr(n)['aria-label'] === 'Title of card 4'), 'Our traction');
    await m.press(m.by('pitch-new-order-series_a'));
    assert.equal(m.pr(m.by('pitch-new-order-series_a'))['aria-pressed'], true);
    assert.deepEqual(titles(), ['Card title', 'Card problem', 'Card solution', 'Our traction', 'Card team'], 'choosing a stage moves nothing');
    await m.press(m.by('pitch-new-reorder'));
    assert.deepEqual(titles(), ['Card title', 'Our traction', 'Card problem', 'Card solution', 'Card team']);
    assert.match(m.text(m.by('pitch-new-reorder-said')), /In the Series A order\. Every card is kept\./);
    assert.deepEqual(m.calls.filter((c) => c[0] === 'plan').at(-1)[1].outline.map((r) => r.card), ['title', 'traction', 'problem', 'solution', 'team'], 'the price is read for the new order');
    assert.equal(m.calls.filter((c) => c[0] === 'run' || c[0] === 'outline').length, 0, 'nothing ran');

    await m.press(m.by('pitch-new-reorder'));
    assert.match(m.text(m.by('pitch-new-reorder-said')), /Already in the Series A order\./);
  } finally { await m.unmount(); }
});

test('#6065: Undo puts the earlier order back, and is gone once the outline is edited', async () => {
  const rows = ['title', 'problem', 'traction', 'team'].map((card) => ({ card, title: `Card ${card}`, purpose: '' }));
  const context = { ...CONTEXT, inferred: { ...(CONTEXT.inferred || {}), stage: 'series_a' }, stage_orders: STAGE_ORDERS, standard: { ...CONTEXT.standard, standard: rows } };
  const m = await mount(`${NEW_PATH}?project_id=1`, { context: async () => context });
  const titles = () => m.all().filter((n) => /^Title of card/.test(m.pr(n)['aria-label'] || '')).map((n) => m.pr(n).value);
  try {
    await m.press(m.by('pitch-new-step-3'));
    assert.equal(m.pr(m.by('pitch-new-order-series_a'))['aria-pressed'], true, 'the recorded stage is chosen');
    await m.press(m.by('pitch-new-reorder'));
    await m.press(m.by('pitch-new-reorder-undo'));
    assert.deepEqual(titles(), rows.map((r) => r.title));
    assert.ok(!m.by('pitch-new-reorder-undo'));
    await m.press(m.by('pitch-new-reorder'));
    await m.change(m.all().find((n) => m.pr(n)['aria-label'] === 'Title of card 1'), 'New title');
    assert.ok(!m.by('pitch-new-reorder-undo'), 'an undo here would take the edit back');
  } finally { await m.unmount(); }
});

test('#3877: the inferred brief and its reason preset the page; stale connectors offer Sync now', async () => {
  const ctx = { ...CONTEXT, inferred: { stage: 'pre_seed', audience: 'pre_seed_fund', length: 'short', round: null, why: 'Synthetic: the venture records a pre-seed stage.' },
    freshness: [{ provider: 'stripe', as_of: '2026-10-12', stale: true, sync: { method: 'POST', path: '/api/connectors/con_1/sync' } }] };
  const m = await mount(`${NEW_PATH}?project_id=1`, { context: async () => ctx });
  try {
    assert.equal(m.pr(m.by('pitch-new-audience-pre_seed_fund'))['aria-checked'], true);
    assert.equal(m.pr(m.by('pitch-new-length-short'))['aria-checked'], true);
    assert.match(m.text(m.by('pitch-new-inferred')), /From your records: Synthetic: the venture records a pre-seed stage\./);
    const pressed = m.all().filter((n) => m.pr(n)['aria-pressed'] === true && /Pre-seed/.test(n.textContent || ''));
    assert.ok(pressed.length >= 1, 'the inferred stage is the chip pressed');
    assert.match(m.text(m.by('pitch-new-fresh-stripe')), /Stripe · as of 12 Oct · out of date Sync now/);
  } finally { await m.unmount(); }
});

test('Regenerate and Build show their cost first; Build is a run, followed to its end, and Save as a version saves what it proposed', async () => {
  const m = await mount(`${NEW_PATH}?project_id=1`);
  try {
    await m.press(m.by('pitch-new-audience-series_a_fund'));
    assert.ok(m.calls.some(([n, b]) => n === 'quote' && b.step === 'outline' && b.audience === 'series_a_fund'));
    await m.press(m.by('pitch-new-regenerate'));
    assert.ok(m.by('pitch-new-dialog'), 'Regenerate opens a dialog');
    assert.match(m.text(), /holds up to \$0\.0011 in AI tokens/);
    assert.equal(m.calls.filter(([n]) => n === 'outline').length, 0, 'nothing runs before Confirm');
    await m.press(m.by('pitch-new-confirm'));
    const [, outlineBody, outlineHeaders] = m.calls.find(([n]) => n === 'outline');
    assert.deepEqual([outlineBody.audience, outlineBody.round_ref, outlineBody.start], ['series_a_fund', 'round-1', { kind: 'blank' }]);
    assert.ok(!('prompt' in outlineBody), 'no prompt is sent');
    assert.equal(outlineHeaders['X-Rail-Option'], encodeURIComponent('deck:outline'));
    assert.match(m.text(), /Proposed by Eadwyn/);
    assert.match(m.text(), /MRR · Not recorded on StudioOS/);
    // #5218: the build's plan (a POST to /narrative/outline) is read only from the outline step on, never on arrival.
    assert.equal(m.calls.filter(([n]) => n === 'plan').length, 0, 'no plan is read before the outline step');
    await m.press(m.by('pitch-new-step-3'));
    assert.match(m.text(m.by('pitch-new-estimate')), /Estimated \$0\.0060 · Your average \$0\.0052 over 6 runs/);
    await m.press(m.by('pitch-new-build'));
    // D9105: the plan's cards and its price, read from the narrative outline.
    assert.match(m.text(), /builds 2 cards from your records/);
    // D9438: the plan is the founder's outline; a row it leaves out says why, in the Worker's words.
    assert.match(m.text(m.by('pitch-new-plan')), /^2 cards from your outline\. Left out: Traction not evidenced\.$/);
    assert.match(m.text(m.by('pitch-new-dialog-hold')), /^Holds up to \$0\.0060 · you pay what it uses$/);
    await m.press(m.by('pitch-new-confirm'));
    const [, buildBody] = m.calls.find(([n]) => n === 'run');
    // D9438 (#9438): Build sends this page's outline, length and round, so the founder's cards are what is built.
    // Mutation checked: drop the outline from narrativeBody → the rows are not sent and this fails.
    assert.deepEqual(buildBody, {
      project_id: 1, audience: 'series_a_fund', quote_uid: 'nq_series_a_fund', length: buildBody.length, round_ref: 'round-1',
      outline: ROWS.map((r) => ({ card: r.card, title: r.title, purpose: r.purpose })),
    });
    assert.ok(buildBody.length, 'the length chosen on the page');
    // The quote holds: the plan the price came from was read with the same body, less the quote.
    // Mutation checked: read the plan without the outline → the bodies differ and this fails.
    const planBody = m.calls.filter(([n]) => n === 'plan').at(-1)[1];
    const { quote_uid: _q, ...sent } = buildBody;
    assert.deepEqual(planBody, sent);
    assert.ok(!m.calls.some(([n]) => n === 'build'), 'the synchronous /decks/generate is not called');
    // The run ended ("Done"): its rows, what it charged, and Review.
    assert.match(m.text(m.by('pitch-build-progress-state')), /^Done$/);
    assert.match(m.text(m.by('pitch-build-progress-charged')), /^Charged so far \$0\.0012 of \$0\.0060 held$/);
    assert.match(m.text(m.by('pitch-build-progress-row-0-0')), /Title Done Model A 1\.9 s \$0\.0012/);
    await m.press(m.by('pitch-build-progress-review'));
    assert.deepEqual(m.calls.filter(([n]) => n === 'seen').map(([, u]) => u), [RUN_UID]);
    // The run's review: the version's cards with each finished area placed, then Save as a version.
    assert.ok(m.by('pitch-run-review'));
    assert.match(m.text(m.by('pitch-run-review')), /Proposed by Eadwyn\./);
    assert.equal(m.calls.filter(([n]) => n === 'deckUpdate').length, 0, 'nothing is saved before Save as a version');
    await m.press(m.by('pitch-run-review-save'));
    const [, baseId, saved] = m.calls.find(([n]) => n === 'deckUpdate');
    // Mutation checked: place nothing (proposedCards returns the slides as read) → the block is missing and this fails.
    assert.equal(baseId, 9, 'saved on top of the current version, the one save path');
    assert.deepEqual(saved.slides[0].blocks, [{ id: 'b-c-title-a1', grid: { c1: 1, c2: 12, r1: 1, r2: 2 }, kind: 'text', style: 'heading', text: 'Close the books in a day.' }]);
    assert.deepEqual(m.calls.find(([n]) => n === 'accept').slice(1), ['20', 'c-title', 'a1', RUN_PROPOSALS[0].uid, 1, { all: true }], 'then each placed proposal is recorded as accepted');
  } finally { await m.unmount(); }
});

test('D9438: a venture with no saved version saves the build as its first, onto the build\'s own deck', async () => {
  const m = await mount(`${NEW_PATH}?project_id=1`, { versions: async () => ({ versions: [], proposal: null }) });
  try {
    await m.press(m.by('pitch-new-audience-series_a_fund'));
    await m.press(m.by('pitch-new-step-3'));
    await m.press(m.by('pitch-new-build'));
    await m.press(m.by('pitch-new-confirm'));
    await m.press(m.by('pitch-build-progress-review'));
    assert.match(m.text(m.by('pitch-run-review-first-version')), /^This venture has no saved version yet: saving makes this its first\.$/);
    // Mutation checked: keep Save disabled without a current version → the press does nothing and this fails.
    assert.equal(m.pr(m.by('pitch-run-review-save')).disabled, false);
    await m.press(m.by('pitch-run-review-save'));
    const [, target, saved] = m.calls.find(([n]) => n === 'deckUpdate');
    // Mutation checked: save onto a base that is not there → no deckUpdate, or the wrong deck, and this fails.
    assert.equal(String(target), '20', 'onto the build\'s own deck: the Worker makes it the first version');
    assert.ok(saved.slides.length > 0);
  } finally { await m.unmount(); }
});

test('an outline row that states a figure stops Build; the Worker\'s refusal is drawn with its module', async () => {
  const refused = async () => { throw Object.assign(new Error('Figures come from your records, never from the prompt.'), { status: 422, code: 'figure_in_prompt', data: { module: 'Grow › Revenue and traction', href: '/grow/revenue-and-traction?project=1' } }); };
  const m = await mount(`${NEW_PATH}?project_id=1`, { outline: refused });
  try {
    const title = m.all().find((n) => m.pr(n)['aria-label'] === 'Title of card 1');
    await m.change(title, '200 customers');
    assert.match(m.text(), /Row 1 names a figure/);
    assert.equal(m.pr(m.by('pitch-new-build')).disabled, true);
    await m.change(title, 'Title');
    await m.press(m.by('pitch-new-regenerate'));
    await m.press(m.by('pitch-new-confirm'));
    assert.ok(m.by('pitch-new-refusal'));
    assert.match(m.text(), /Open Grow › Revenue and traction ›/);
    assert.ok(m.by('pitch-new-page'), 'still on the page');
  } finally { await m.unmount(); }
});

test('?proposal= reopens the fast path\'s proposal on the review; one no longer open says so', async () => {
  const m = await mount(`${NEW_PATH}?project_id=1&proposal=77`, {
    versions: async () => ({ versions: [], proposal: { id: 77, slides: SLIDES, kept: [0], outline: { audience: 'seed_fund', length: 'standard', rows: ROWS, proposed_by: 'StudioOS' } } }),
  });
  try {
    assert.ok(m.by('pitch-new-review'));
    assert.ok(!m.by('pitch-new-page'), 'the review, not the form');
    assert.match(m.text(), /For Seed fund\./);
    assert.match(m.text(m.by('pitch-review-accept')), /Accept all \(\s*3\s*\)/);
  } finally { await m.unmount(); }
  const gone = await mount(`${NEW_PATH}?project_id=1&proposal=5`);
  try { assert.ok(gone.by('pitch-new-proposal-gone')); } finally { await gone.unmount(); }
});

/* ------------------------------------------------------------------ *
 * D897 §9 (#3659): the message per card, one card at a time, other tabs
 * ------------------------------------------------------------------ */

test('§9 the model: a message is checked for figures, a write says which proposal it read, one card is priced and rebuilt alone', () => {
  // Mutation checked: rowWarning without the message → the first assertion fails; canRegenerate without the kept check → a kept card is offered.
  assert.match(rowWarning([{ card: 'traction', title: 'Traction', purpose: 'Customers', message: 'Grew 40% in a quarter' }]), /Row 1 names a figure/);
  assert.equal(rowWarning([{ card: 'traction', title: 'Traction', purpose: 'Customers', message: 'Customers keep coming back' }]), null);
  assert.deepEqual(withBase({ index: 1 }, 'h1'), { index: 1, base_hash: 'h1' });
  assert.deepEqual(withBase({ index: 1 }, null), { index: 1 }, 'no hash, no key: the Worker does not check');
  const p = { slides: SLIDES, kept: [0], outline: { audience: 'angel', length: 'short', rows: ROWS, exclude: ['grow.mrr'] } };
  assert.deepEqual([0, 1, 2].map((i) => canRegenerate(p, i)), [false, true, true], 'a kept card stays as it is');
  assert.equal(canRegenerate({ ...p, slides: [SLIDES[0], { ...SLIDES[1], spec_id: 'new:market' }] }, 1), false, 'a card that no longer matches its row');
  assert.equal(canRegenerate({ slides: SLIDES, outline: null }, 1), false, 'a fill proposal has no outline');
  assert.deepEqual(cardQuoteBody(1, p, 2), { project_id: 1, step: 'card', index: 2, audience: 'angel', length: 'short', outline: ROWS, exclude: ['grow.mrr'] });
  assert.match(regenerateSentence({ ai: true, hold_microusd: 1300 }, 'Traction'), /^StudioOS rebuilds “Traction” from your records\. Eadwyn rewrites its wording, holding up to \$0\.0013 in AI tokens.*Every other card stays as it is/);
  assert.match(regenerateSentence({ ai: false, reason: 'assist_off' }, 'Team'), /at no cost/);
  assert.equal(regeneratedLine({ wording: { by: 'Eadwyn' }, cost: { charged_microusd: 1200 } }), 'Eadwyn rewrote this card. It used $0.0012 in AI tokens.');
  assert.match(regeneratedLine({ wording: { by: 'none', reason: 'AI assistance is off on this page.' }, cost: { charged_microusd: 0 } }), /^AI assistance is off on this page\.$/);
  const stale = refusalOf(Object.assign(new Error('x'), { status: 409, code: 'proposal_changed' }));
  assert.deepEqual([stale.message, stale.reload], [STALE_LINE, true]);
});

test('§9 the outline: each row\'s message is edited, checked and sent; Build sends back the outline it read', async () => {
  // Mutation checked: Build without base_hash → the hash check fails; the message input dropped → no row carries it.
  const m = await mount(`${NEW_PATH}?project_id=1`, {
    outline: async () => ({ proposal: { id: 77, slides: [], outline: { rows: ROWS } }, proposal_hash: 'h-outline', outline: { rows: ROWS, proposed_by: 'Eadwyn' }, cost: { charged_microusd: 900 } }),
  });
  try {
    await m.press(m.by('pitch-new-regenerate'));
    await m.press(m.by('pitch-new-confirm'));
    await m.change(m.by('pitch-new-message-1'), 'Twelve hundred teams use it');
    assert.match(m.text(), /Row 2 names a figure/, 'a number word in a message is flagged as the Worker refuses it');
    assert.equal(m.pr(m.by('pitch-new-build')).disabled, true);
    await m.change(m.by('pitch-new-message-1'), 'Teams keep coming back');
    await m.press(m.by('pitch-new-build'));
    await m.press(m.by('pitch-new-confirm'));
    // D9438 (#9438): Build sends the outline the founder edited, each row's message with it.
    const [, b] = m.calls.find(([n]) => n === 'run');
    assert.deepEqual(Object.keys(b).sort(), ['audience', 'length', 'outline', 'project_id', 'quote_uid', 'round_ref']);
    assert.equal(b.outline[1].message, 'Teams keep coming back');
    assert.deepEqual(b.outline.map((r) => r.card), ROWS.map((r) => r.card));
  } finally { await m.unmount(); }
});

const REVIEWED = { id: 77, base_deck_id: 9, slides: SLIDES, kept: null, outline: { audience: 'seed_fund', length: 'standard', rows: ROWS } };
const reopen = (p, hash) => async () => ({ versions: [], proposal: { ...p, proposal_hash: hash } });

test('§9 the review: keep one card, or regenerate just it with its price first; every write sends the hash it read; edits survive', async () => {
  // Mutation checked: the keep or the regeneration without withBase → their base_hash checks fail; the quote skipped → the dialog has no price.
  const fresh = SLIDES.map((x, i) => (i === 2 ? { ...x, title: 'A team that ships' } : x));
  const m = await mount(`${NEW_PATH}?project_id=1&proposal=77`, {
    versions: reopen(REVIEWED, 'h-0'),
    keepSlides: async (_id, b) => (b.save ? { deck: { id: 12, version: 4, title: 'Pitch deck', slides: SLIDES, theme: null } } : { proposal: { ...REVIEWED, kept: b.indexes }, proposal_hash: 'h-1' }),
    regenerateCard: async () => ({ proposal: { ...REVIEWED, kept: [1], slides: fresh }, proposal_hash: 'h-2', card: { index: 2, layout: 'statement' }, wording: { by: 'Eadwyn', dropped: 0 }, cost: { charged_microusd: 1200 } }),
  });
  try {
    assert.ok(m.by('pitch-review-regenerate-1') && m.by('pitch-review-regenerate-2'));
    await m.press(m.by('pitch-review-keep-1'));
    assert.deepEqual(m.calls.filter(([n]) => n === 'keepSlides').at(-1).slice(1), [77, { indexes: [1], base_hash: 'h-0' }]);
    assert.ok(m.by('pitch-review-kept-1'), 'kept now, on the Worker');
    assert.ok(!m.by('pitch-review-regenerate-1') && !m.by('pitch-review-keep-1'), 'a kept card is no longer offered for regeneration');
    await m.press(m.by('pitch-review-regenerate-2'));
    const [, q] = m.calls.filter(([n]) => n === 'quote').at(-1);
    assert.deepEqual([q.step, q.index, q.audience, q.length], ['card', 2, 'seed_fund', 'standard']);
    assert.match(m.text(m.by('pitch-review-regenerate-sentence')), /rebuilds “Team” from your records\. Eadwyn rewrites its wording, holding up to \$0\.0060/);
    assert.equal(m.calls.filter(([n]) => n === 'regenerateCard').length, 0, 'nothing runs before Confirm');
    await m.press(m.by('pitch-review-regenerate-confirm'));
    const [, id, body, headers] = m.calls.find(([n]) => n === 'regenerateCard');
    assert.deepEqual([id, body], [77, { index: 2, base_hash: 'h-1' }], 'the hash from the keep, not the reopen');
    assert.equal(headers['X-Rail-Option'], encodeURIComponent('deck:build'));
    assert.match(m.text(m.by('pitch-review-card-2')), /03 A team that ships/, 'the regenerated card is the one drawn');
    assert.match(m.text(m.by('pitch-review-card-0')), /01 Title/, 'the others as they were');
    assert.equal(m.text(m.by('pitch-review-regenerated-2')).trim(), 'Eadwyn rewrote this card. It used $0.0012 in AI tokens.');
    assert.ok(m.by('pitch-review-kept-1'), 'the card kept before survives the regeneration');
    await m.press(m.by('pitch-review-accept'));
    const save = m.calls.filter(([n]) => n === 'keepSlides').at(-1);
    assert.equal(save[2].base_hash, 'h-2');
    assert.ok(save[2].indexes.includes(1) && save[2].save === true);
  } finally { await m.unmount(); }
});

test('§9 another tab moved the proposal: the write is refused, said, and Reload reads the latest; gone when it was kept there', async () => {
  // Mutation checked: Reload not re-reading versions → the new card never shows; the gone branch dropped → the review stays on a closed proposal.
  let moved = false;
  const latest = SLIDES.map((x, i) => (i === 0 ? { ...x, title: 'Built in the other tab' } : x));
  const stale = async () => { throw Object.assign(new Error('This deck changed in another tab or window.'), { status: 409, code: 'proposal_changed' }); };
  const m = await mount(`${NEW_PATH}?project_id=1&proposal=77`, {
    versions: async () => ({ versions: [], proposal: moved ? { ...REVIEWED, slides: latest, proposal_hash: 'h-new' } : { ...REVIEWED, proposal_hash: 'h-old' } }),
    keepSlides: stale,
  });
  try {
    await m.press(m.by('pitch-review-keep-0'));
    assert.ok(m.text(m.by('pitch-review-refusal')).includes(STALE_LINE));
    moved = true;
    await m.press(m.by('pitch-review-refusal-reload'));
    assert.match(m.text(m.by('pitch-review-card-0')), /Built in the other tab/);
    assert.ok(!m.by('pitch-review-refusal'), 'the refusal is cleared once the latest is read');
  } finally { await m.unmount(); }
  let keptThere = false;
  const g = await mount(`${NEW_PATH}?project_id=1&proposal=77`, {
    versions: async () => ({ versions: [], proposal: keptThere ? null : { ...REVIEWED, proposal_hash: 'h-old' } }),
    keepSlides: stale,
  });
  try {
    await g.press(g.by('pitch-review-keep-0'));
    keptThere = true; // the other tab saved it meanwhile
    await g.press(g.by('pitch-review-refusal-reload'));
    assert.ok(g.text(g.by('pitch-review-gone')).includes(STALE_GONE));
  } finally { await g.unmount(); }
});

/* ------------------------------------------------------------------ *
 * The wiring
 * ------------------------------------------------------------------ */

test('the route is static, the studio opens it, and the fast path builds a proposal', () => {
  const app = read('frontend/src/App.jsx');
  assert.ok(app.indexOf('path="/raise/pitch/new"') > 0 && app.indexOf('path="/raise/pitch/new"') < app.indexOf('path="/raise/:slug/new"'));
  const studio = read('frontend/src/pages/raise/pitch/PitchStudio.jsx');
  // D4254: the header primary is built per tile; New deck still opens NEW_PATH with the venture.
  assert.match(studio, /return \{ to: `\$\{NEW_PATH\}\$\{q\}`, label: noDeck \? BUILD_YOUR_DECK : PRIMARY_OF\[tab\], testId: 'pitch-studio-new' \};/);
  assert.match(studio, /<Link to=\{primary\.to\} className=\{PRIMARY\} data-testid=\{primary\.testId\}>\{primary\.label\}<\/Link>/);
  // D1604 (#3716, pd1): the empty state is the home's (`StudioHome.jsx`); its one-click is `OneClickBuild.jsx`.
  const home = read('frontend/src/pages/raise/pitch/StudioHome.jsx');
  assert.match(home, /to=\{`\$\{NEW_PATH\}\$\{q\}`\} className=\{PRIMARY\} data-testid="pitch-studio-empty-new"/);
  assert.match(home, /<OneClickBuild key=\{it\.id\} projectId=\{projectId\} q=\{q\} \/>/);
  // D1604 (#3716, §3.2): the brief is the context read's, never a literal of the client's.
  const one = read('frontend/src/pages/raise/pitch/OneClickBuild.jsx');
  assert.match(one, /newDeckApi\.context\(projectId\)/);
  // D1540 (#3791): the build also sends back the quote it showed. D9105: through the narrative build run.
  assert.match(one, /narrativeOutline\(\{ projectId, audience: brief\.audience, run: true, quoteUid: quoteUidOf\(price\), idempotencyKey: pressKey\.current \}\)/);
  assert.match(one, /narrativeOutline\(\{ projectId, audience: brief\.audience \}\)/);
  assert.match(one, /disabled=\{!brief \|\| switchedOff\}[^>]*data-testid=\{`\$\{testId\}-build`\}/, 'Build waits for the read, never a guessed brief');
  for (const f of ['StudioHome.jsx', 'PitchStudio.jsx', 'newDeckModel.js', 'NewDeck.jsx', 'OneClickBuild.jsx', 'oneClickModel.js']) {
    assert.doesNotMatch(read(`frontend/src/pages/raise/pitch/${f}`), /seed_fund|'standard'/, `${f}: no hard-coded audience or length`);
  }
  // pd2 (owner rule): no prompt field on New deck. PS-03 adds the six-step navigation.
  const nd = read('frontend/src/pages/raise/pitch/NewDeck.jsx');
  assert.doesNotMatch(nd, /<textarea|PROMPT_HINT|setPrompt/);
  for (const f of ['frontend/src/pages/raise/pitch/NewDeck.jsx', 'frontend/src/pages/raise/pitch/newDeckModel.js']) {
    const src = read(f);
    assert.doesNotMatch(src, /\[\$[\d.,]+\]|\[Northwind|\[Seed\]|\[\d+\] runs/, `${f}: no canvas sample reaches the page`);
    assert.doesNotMatch(src, /\bcredits?\b/i, `${f}: AI tokens, never credits`);
  }
  const api = read('frontend/src/lib/apiModules.generated.js');
  assert.match(api, /export \* from '\.\/api\/newDeck\.js';/);
});


test('#5218: template selection previews locks, replaces the unused outline, and confirms apply-method', async () => {
  const slides = [{ id: 'cover', title: 'Cover' }, { id: 'market', title: 'Market' }];
  const m = await mount(`${NEW_PATH}?project_id=1`, { methods: async () => ({ methods: [
    { id: 'yc_seed', label: 'YC seed', slides },
    { id: 'sequoia_classic', label: 'Sequoia Classic', locked: true, slides },
  ] }) });
  try {
    const yc = m.by('pitch-new-option-template-yc_seed');
    assert.match(m.text(yc), /Fictional sample/);
    await m.press(yc);
    assert.ok(m.by('pitch-new-template-structure'));
    assert.match(m.text(m.by('pitch-new-template-structure')), /Cover.*Market/);
    assert.equal(Boolean(m.by('pitch-new-outline')), false, 'an ignored outline cannot be edited');
    assert.equal(Boolean(m.pr(m.by('pitch-new-use-template')).disabled), false);
    await m.press(m.by('pitch-new-use-template'));
    assert.match(m.text(m.by('pitch-new-dialog')), /Use this template/);
    await m.press(m.by('pitch-new-confirm'));
    assert.equal(m.calls.filter(([n]) => n === 'deckApplyMethod').length, 1);
    assert.deepEqual(m.calls.find(([n]) => n === 'deckApplyMethod').slice(1, 3), [1, 'yc_seed']);
    assert.equal(m.calls.some(([n]) => n === 'outline' || n === 'build'), false);
    assert.equal(Boolean(m.by('pitch-new-dialog')), false);
    const locked = m.by('pitch-new-option-template-sequoia_classic');
    assert.equal(Boolean(m.pr(locked).disabled), false, 'the locked preview is selectable');
    await m.press(locked);
    assert.match(m.text(m.by('pitch-new-template-structure')), /Sequoia Classic/);
    assert.equal(m.pr(m.by('pitch-new-use-template')).disabled, true);
    await m.press(m.by('pitch-new-option-blank-blank'));
    assert.ok(m.by('pitch-new-outline'), 'Blank restores the outline');
    assert.equal(Boolean(m.by('pitch-new-template-structure')), false);
  } finally { await m.unmount(); }
});
