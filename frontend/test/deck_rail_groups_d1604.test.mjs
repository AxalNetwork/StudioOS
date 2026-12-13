/**
 * D1604 (#3716, aird1, aird3, aird5) — the AIRail on the pitch pages: models
 * and consumption only.
 *
 *   · every option key `deckRailGroups.js` names is a Pitch deck option in
 *     `lib/railOptions/founder.js`; D1503 (#3754): on a deck, every element
 *     group reads and picks through `GET/PUT /api/decks/:id/element-models`
 *     (the adapter's `elementModels`), and on a page with no deck one with
 *     no option says models are picked per deck; Safety is the guard, never
 *     picked;
 *   · "Held now" is read from `GET /api/ai-budget/holds`, and the deck's
 *     estimate and spend (#3776) are not drawn while the adapter says they
 *     are off, never as $0.00; with no deck the presets are greyed, and on
 *     a deck they read the preset in force (D1549, #3796);
 *   · `WorkerRail` with `groups`: one block per group, a group's models read
 *     only when it is opened, at most three suggestions, a pick stored for
 *     each option of the group, and no button that runs a model, takes words
 *     or acts on the page; without `groups`, the rail draws as before;
 *   · the three pitch pages pass `groups`.
 *
 * Every model, price and amount here is synthetic.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import WorkerRail from '../src/ui/WorkerRail.jsx';
import { RailPageProvider } from '../src/ui/railCrumbs.js';
import { __resetEadwynPanelForTest } from '../src/ui/eadwynPanel.js';
import { __resetRailPrefsSyncForTest } from '../src/ui/railModelChoice.js';
import { __resetAssistModeForTest } from '../src/hooks/useAssistMode.js';
import { api } from '../src/lib/api.js';
import { aiBudgetApi } from '../src/lib/api/aiBudget.js';
import { railPrefsApi } from '../src/lib/api/railPrefs.js';
import { FOUNDER_OPTIONS } from '../src/lib/railOptions/founder.js';
import { DECK_RAIL_GROUPS, DECK_RAIL_PAGE, ONE_VOICE, PRESETS, deckRail, groupAnswer, heldNow, railItems, usedBy, voiceAnswer } from '../src/pages/raise/pitch/deckRailGroups.js';
import { deckVoiceApi } from '../src/lib/api/deckVoice.js';
import { deckElementModelsApi } from '../src/lib/api/deckElementModels.js';
import { deckModelPresetsApi } from '../src/lib/api/deckModelPresets.js';
import { deckUsageApi } from '../src/lib/api/deckUsage.js';

const h = React.createElement;
const read = (p) => readFileSync(resolve(process.cwd(), p), 'utf8');

/* ------------------------------------------------------------------ *
 * The pure data
 * ------------------------------------------------------------------ */

test('every option a group names is a Pitch deck option on main; on a deck every element group reads #3754\'s routes; Safety is never picked', () => {
  const deckKeys = new Set(FOUNDER_OPTIONS.filter((o) => o.page === DECK_RAIL_PAGE).map((o) => o.key));
  assert.ok(deckKeys.size > 5, 'the founder options are read');
  for (const g of DECK_RAIL_GROUPS) for (const k of g.options) assert.ok(deckKeys.has(k), `${g.id}: ${k} is not a Pitch deck rail option`);
  assert.deepEqual(DECK_RAIL_GROUPS.filter((g) => g.elements).map((g) => g.id), ['text', 'images', 'graphics', 'data', 'diagrams', 'venture']);
  // On a deck: no element group is greyed, and each reads and picks through the per-element routes.
  for (const g of railItems(31)) {
    if (!g.elements) continue;
    assert.equal(g.unavailable, undefined, `${g.id} is not greyed on a deck`);
    assert.equal(typeof g.read, 'function'); assert.equal(typeof g.pick, 'function');
  }
  // With no deck (New deck, Templates), a group with no option says models are picked per deck; the rest keep their options.
  const none = Object.fromEntries(railItems(null).map((g) => [g.id, g]));
  for (const id of ['graphics', 'diagrams', 'venture']) assert.match(none[id].unavailable.reason, /picked per deck/);
  assert.equal(none.text.read, undefined); assert.equal(none.text.unavailable, undefined);
  // D1569 (#3816): Voice, the AI voice-over's model, before Safety.
  assert.deepEqual(DECK_RAIL_GROUPS.map((g) => g.label), ['Text', 'Images', 'Graphics', 'Data', 'Diagrams', 'Venture records', 'Vision and checks', 'Voice', 'Safety']);
  assert.match(none.voice.unavailable.reason, /picked per deck/, 'with no deck, the voice is per deck too');
  assert.deepEqual(DECK_RAIL_GROUPS.find((g) => g.id === 'images').options, ['deck:image']);
  assert.deepEqual(DECK_RAIL_GROUPS.find((g) => g.id === 'data').options, ['deck:chart', 'deck:table', 'deck:timeline']);
  assert.ok(DECK_RAIL_GROUPS.find((g) => g.id === 'safety').safety);
  assert.equal(usedBy(['text']), 'Title, Kicker, Body, Bullets…');
  assert.equal(usedBy(['nothing']), null);
  assert.deepEqual([...PRESETS.options], ['Fast', 'Balanced', 'Best', 'Custom']);
});

test('groupAnswer: a group\'s block from the per-element reply, in the rail\'s shape; off or unreadable is thrown, never empty', () => {
  // Mutation checked: groupAnswer reading `more` as `models` → the models assert fails.
  const value = { billing: 'cost', groups: [
    { group: 'text', suggested: [{ id: M('a') }, { id: M('b') }], more: [{ id: M('c') }], pick: M('b'), resolved: { model: M('b'), source: 'deck_group', locked: false, notice: null } },
    { group: 'graphics', elements: [], suggested: [], more: [], pick: null, resolved: null, free: 'No model · free' },
  ] };
  const text = groupAnswer({ available: true, value }, 'text');
  assert.deepEqual(text.models.map((m) => m.id), [M('a'), M('b')]);
  assert.deepEqual(text.more.map((m) => m.id), [M('c')]);
  assert.equal(text.pick, M('b'));
  assert.equal(groupAnswer({ available: true, value }, 'graphics').free, 'No model · free');
  assert.throws(() => groupAnswer({ available: false, reason: 'Not switched on yet.', issue: 3754 }, 'text'), (e) => e.status === 404);
  assert.throws(() => groupAnswer({ available: false, unreadable: true, reason: 'x', issue: 3754 }, 'text'), (e) => e.status === 500);
  assert.throws(() => groupAnswer({ available: true, value }, 'venture'), (e) => e.status === 404);
});

test('Held now is the holds read summed; a reply that is not a list is not $0.00', () => {
  assert.equal(heldNow({ holds: [{ included_microusd: 40000, topup_microusd: 0 }, { included_microusd: 10000, topup_microusd: 10000 }] }), '$0.06 · 2 runs in progress');
  assert.equal(heldNow({ holds: [] }), 'Nothing held · no run in progress');
  assert.equal(heldNow({}), null);
  assert.equal(heldNow(null), null);
});

test('the deck\'s estimate and spend read the adapter: off while the route answers 404, drawn from GET /api/decks/:id/usage (D1524)', async () => {
  const rail = deckRail(31);
  const rows = Object.fromEntries(rail.usage.map((r) => [r.id, r]));
  assert.ok(rows.estimated.hideUnavailable && rows.spent.hideUnavailable && rows.units.hideUnavailable, 'not drawn while off');
  const real = deckUsageApi.usage;
  try {
    deckUsageApi.usage = async () => { throw Object.assign(new Error('nope'), { status: 404 }); };
    assert.deepEqual(await rows.estimated.read(), { available: false, reason: 'Not switched on yet.', issue: 3776 });
    assert.deepEqual(await rows.spent.read(), { available: false, reason: 'Not switched on yet.', issue: 3776 });
    deckUsageApi.usage = async () => ({ estimated: { available: true, value_microusd: 350000 }, spent: { available: true, value_microusd: 210000 }, units: {} });
    assert.deepEqual(await rows.estimated.read(), { available: true, value: '$0.35' });
    assert.deepEqual(await rows.spent.read(), { available: true, value: '$0.21' });
  } finally { deckUsageApi.usage = real; }
  assert.equal((await PRESETS.read()).issue, 3796);
  assert.match((await PRESETS.read()).reason, /picked per deck/, 'with no deck nothing is read, and the segment says why');
});

/* ------------------------------------------------------------------ *
 * WorkerRail with and without groups
 * ------------------------------------------------------------------ */

const M = (n) => `@cf/synthetic/model-${n}`;
const ANSWER = (option) => ({
  ok: true, page: DECK_RAIL_PAGE, kind: 'write', options: [], pick: null, mode: null, billing: 'cost', guard: { every_run: false },
  models: [1, 2, 3, 4].map((n) => ({ id: M(`${option}-${n}`), name: `Synthetic ${n}`, role: n === 1 ? 'Default' : 'Alternative', line: '', price: { cost: {}, billed: {} } })),
  more: [],
});
const BUDGET = {
  licence: 'founder:growth', daily_microusd: 1000000, monthly_microusd: 5000000, day_spend_microusd: 1, month_spend_microusd: 2,
  balance_microusd: 4200000, day_reserved_microusd: 0, month_reserved_microusd: 30000, topup_reserved_microusd: 0, held_for_review: [],
};

/** A synthetic per-element reply: every element group with four suggestions (the rail draws three), Graphics free. */
const ELEMENTS_REPLY = () => ({
  deck_id: 31, billing: 'cost',
  groups: ['text', 'images', 'graphics', 'data', 'diagrams', 'venture'].map((g) => (g === 'graphics'
    ? { group: g, elements: [], suggested: [], more: [], pick: null, resolved: null, free: 'No model · free' }
    : { group: g, suggested: [1, 2, 3, 4].map((n) => ({ id: M(`${g}-${n}`), name: `Synthetic ${g} ${n}`, role: n === 1 ? 'Default' : 'Alternative', line: '', price: { cost: {}, billed: {} } })), more: [], pick: null, resolved: { model: M(`${g}-1`), source: 'default', locked: false, notice: null } })),
});

async function mount(el, { holds = { holds: [{ included_microusd: 60000, topup_microusd: 0 }, { included_microusd: 0, topup_microusd: 0 }] }, pick = () => Promise.resolve({ ok: true }), elementPick = () => Promise.resolve({ ok: true }) } = {}) {
  __resetEadwynPanelForTest(); __resetAssistModeForTest(); __resetRailPrefsSyncForTest();
  const restore = installDocument();
  const real = { ...api, ...{} };
  const realBudget = { ...aiBudgetApi };
  const realPrefs = { ...railPrefsApi };
  const realElements = { ...deckElementModelsApi };
  const realPresets = { ...deckModelPresetsApi };
  const realVoice = { ...deckVoiceApi };
  // D1569 (#3816): the voice the Voice group reads.
  deckVoiceApi.read = async () => ({ model: { id: '@cf/synthetic/voice', name: 'synthetic-voice', label: 'AI voice' }, cards: [] });
  // D1549 (#3796): the deck's presets, Balanced in force, nothing locked.
  deckModelPresetsApi.read = async () => ({ deck_id: 31, project_id: 1, preset: 'balanced', stored: null, options: [], groups: [], locks: [] });
  const calls = { page: [], pick: [], elements: [], elementPick: [] };
  deckElementModelsApi.read = async (id) => { calls.elements.push(id); return ELEMENTS_REPLY(); };
  deckElementModelsApi.pick = (id, body) => { calls.elementPick.push([id, body]); return elementPick(body); };
  api.myAiSpend = async () => ({ recorded: true, month: { spend_usd: 1, calls: 1 }, by_task: [] });
  aiBudgetApi.mine = async () => BUDGET;
  aiBudgetApi.topUp = async () => ({ configured: true, state: 'ready', product: { price_id: 'price_Synthetic', currency: 'usd', unit_amount: 1000 } });
  aiBudgetApi.rates = async () => ({ ok: true, billing: 'cost', models: [] });
  aiBudgetApi.holds = async () => holds;
  railPrefsApi.read = async () => ({ ok: true, modes: {}, models: {} });
  railPrefsApi.page = async (page, option) => { calls.page.push([page, option ?? null]); return ANSWER(option || 'page'); };
  railPrefsApi.setPagePick = (page, model, option) => { calls.pick.push([page, model, option]); return pick(option); };
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  const settle = () => act(async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setTimeout(r, 0)); });
  await act(async () => { root.render(h(MemoryRouter, { initialEntries: ['/raise/pitch/edit'] }, h(RailPageProvider, { role: 'founder' }, el))); });
  await settle();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const pr = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const nodes = () => walk(container);
  const by = (id) => nodes().find((n) => pr(n)['data-testid'] === id);
  const txt = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(txt).join(' ') : n.textContent || '');
  const m = {
    calls, by, pr, nodes,
    text: (n = container) => txt(n).replace(/\s+/g, ' ').trim(),
    buttons: () => nodes().filter((n) => n.tagName === 'BUTTON'),
    async click(id) { const n = by(id); if (!n) throw new Error(`Missing ${id}`); await act(async () => { await pr(n).onClick?.({ preventDefault() {} }); }); await settle(); },
    async unmount() {
      await act(async () => root.unmount()); restore();
      Object.assign(api, real); Object.assign(aiBudgetApi, realBudget); Object.assign(railPrefsApi, realPrefs); Object.assign(deckElementModelsApi, realElements); Object.assign(deckModelPresetsApi, realPresets); Object.assign(deckVoiceApi, realVoice);
      __resetEadwynPanelForTest(); __resetAssistModeForTest(); __resetRailPrefsSyncForTest();
    },
  };
  // D9834 (ERL-03): the groups, the models and the usage are in the settings sheet; open it.
  await m.click('button-worker-rail-settings');
  return m;
}

test('with groups: one block per group, no model read until a group opens, at most three suggestions, Held now from the holds read', async () => {
  const m = await mount(h(WorkerRail, { workspace: 'Raise', groups: deckRail(31) }));
  try {
    for (const g of DECK_RAIL_GROUPS) assert.ok(m.by(`worker-rail-group-${g.id}`), `${g.id} is drawn`);
    assert.ok(!m.by('text-worker-rail-model-note'), 'the page\'s one block is not drawn beside the groups');
    assert.deepEqual(m.calls.page.filter(([, o]) => o), [], 'no group\'s models are read before it is opened');
    assert.deepEqual(m.calls.elements, [], 'nor the per-element reply');
    assert.ok(!m.by('text-worker-rail-group-off-graphics'), 'on a deck no element group is greyed');
    assert.match(m.text(m.by('worker-rail-group-safety')), /Required Always on\. Not pickable\./);
    // D1549 (#3796): on a deck the presets read the one in force, pressed.
    assert.equal(m.text(m.by('worker-rail-presets')), 'Models Fast Balanced Best Custom');
    assert.equal(m.pr(m.by('button-worker-rail-preset-balanced'))['aria-pressed'], true);
    // Usage: Held now from the holds read; the deck's estimate and spend are off, so not drawn at all.
    assert.equal(m.text(m.by('text-worker-rail-usage-held')), 'Held now $0.06 · 2 runs in progress');
    assert.ok(!m.by('text-worker-rail-usage-estimated') && !m.by('text-worker-rail-usage-spent'));
    assert.doesNotMatch(m.text(m.by('worker-rail-usage')), /Estimated for this deck|Spent on this deck|Held by runs in progress/);
    // A closed group points aria-controls at nothing: its body is not in the page.
    assert.equal(m.pr(m.by('button-worker-rail-group-text'))['aria-controls'], undefined, 'a collapsed group names no body');
    await m.click('button-worker-rail-group-text');
    assert.deepEqual(m.calls.elements, [31], 'the deck\'s per-element reply, once opened');
    assert.deepEqual(m.calls.page.filter(([, o]) => o), [], 'no rail option list is read on a deck');
    const controls = m.pr(m.by('button-worker-rail-group-text'))['aria-controls'];
    assert.ok(controls && m.nodes().some((n) => m.pr(n).id === controls), 'an open group names the body it shows');
    const cards = m.nodes().filter((n) => /^card-worker-rail-group-text-/.test(String(m.pr(n)['data-testid'] || '')));
    assert.equal(cards.length, 3, 'Suggested shows at most three models');
    assert.match(m.text(m.by('worker-rail-group-text')), /Used by: Title, Kicker, Body, Bullets…/);
    await m.click('button-worker-rail-group-graphics');
    assert.equal(m.text(m.by('text-worker-rail-group-free-graphics')), 'No model · free', 'the Worker\'s words for a group that runs none');
  } finally { await m.unmount(); }
});

test('on a deck a pick is the deck\'s group pick (PUT …/element-models); one the Worker refuses is undone and says why', async () => {
  // Mutation checked: RailGroup ignoring `group.pick` (storing per option) → the elementPick assert fails.
  const m = await mount(h(WorkerRail, { workspace: 'Raise', groups: deckRail(31) }), {
    elementPick: (body) => (body.key === 'group:images' ? Promise.reject(Object.assign(new Error('Set by Axal VC HQ. This model cannot be changed here.'), { status: 403 })) : Promise.resolve({ ok: true })),
  });
  try {
    await m.click('button-worker-rail-group-data');
    await m.click('card-worker-rail-group-data-model-data-2');
    assert.deepEqual(m.calls.elementPick, [[31, { scope: 'deck', key: 'group:data', model: M('data-2') }]]);
    assert.deepEqual(m.calls.pick, [], 'no rail option pick on a deck');
    assert.equal(m.calls.elements.length, 2, 'the reply is read again after the pick');
    await m.click('button-worker-rail-group-images');
    await m.click('card-worker-rail-group-images-model-images-2');
    assert.equal(m.text(m.by('text-worker-rail-group-refused-images')), 'Set by Axal VC HQ. This model cannot be changed here.');
    assert.equal(m.pr(m.by('card-worker-rail-group-images-model-images-2'))['aria-checked'], false, 'the refused pick is undone');
  } finally { await m.unmount(); }
});

test('with no deck: a pick is stored for every option of the group; one that refuses keeps its own and the block says so', async () => {
  const m = await mount(h(WorkerRail, { workspace: 'Raise', groups: deckRail(null) }), {
    pick: (option) => (option === 'deck:timeline' ? Promise.reject(Object.assign(new Error('model_not_offered'), { status: 400 })) : Promise.resolve({ ok: true })),
  });
  try {
    await m.click('button-worker-rail-group-data');
    await m.click('card-worker-rail-group-data-model-deck:chart-2');
    assert.deepEqual(m.calls.pick, [
      [DECK_RAIL_PAGE, M('deck:chart-2'), 'deck:chart'], [DECK_RAIL_PAGE, M('deck:chart-2'), 'deck:table'], [DECK_RAIL_PAGE, M('deck:chart-2'), 'deck:timeline'],
    ]);
    assert.equal(m.text(m.by('text-worker-rail-group-kept-data')), 'Kept its own model: deck:timeline.');
  } finally { await m.unmount(); }
});

test('with groups the rail has no button that runs a model, takes words or acts on the page', async () => {
  const m = await mount(h(WorkerRail, { workspace: 'Raise', groups: deckRail(31) }));
  try {
    for (const g of DECK_RAIL_GROUPS) if (m.by(`button-worker-rail-group-${g.id}`)) await m.click(`button-worker-rail-group-${g.id}`);
    // D9834: the gear and the sheet's ‹ Back open and close the settings sheet; Retry reads the proposals again.
    const allowed = /^(button-worker-rail-(toggle|group-[a-z]+|preset-[a-z]+|all-models|fab|add-tokens|settings|settings-back|retry)|switch-worker-rail-ai|card-worker-rail-group-.+)$/;
    for (const b of m.buttons()) {
      const id = String(m.pr(b)['data-testid'] || '');
      assert.match(id, allowed, `a button the rail should not have: ${id || m.text(b)}`);
      assert.doesNotMatch(m.text(b), /\b(Generate|Run|Build|Send|Fill|Ask|Apply|Rewrite)\b/, `a button that acts: ${m.text(b)}`);
    }
    assert.equal(m.nodes().filter((n) => ['TEXTAREA', 'INPUT'].includes(n.tagName)).length, 0, 'no field to type into');
  } finally { await m.unmount(); }
});

test('without groups the rail draws as before: the page\'s one block, its safety line and the held row', async () => {
  const m = await mount(h(WorkerRail, { workspace: 'Raise' }));
  try {
    assert.ok(!m.by('worker-rail-groups'), 'no group blocks');
    assert.ok(!m.by('worker-rail-presets'));
    assert.ok(m.by('text-worker-rail-safety'));
    assert.match(m.text(m.by('text-worker-rail-usage-held')), /^Held by runs in progress/);
    assert.match(m.text(m.by('worker-rail-suggestions')), /Suggested for this page/);
  } finally { await m.unmount(); }
});

test('the three pitch pages pass the deck\'s groups, and the shared rail runs nothing', () => {
  for (const f of ['PitchStudio.jsx', 'NewDeck.jsx', 'PitchEditor.jsx']) {
    const src = read(`frontend/src/pages/raise/pitch/${f}`);
    assert.match(src, /<WorkerRail\s[^>]*groups=\{(railGroups|groups)\}/, `${f} passes groups`);
    assert.match(src, /deckRail\(/, `${f} builds them`);
  }
  const rail = read('frontend/src/ui/RailGroups.jsx');
  assert.doesNotMatch(rail, /\b(deckAssistApi|deckImagesApi|newDeckApi|railPressHeaders|request\()/, 'the rail runs nothing');
  assert.doesNotMatch(read('frontend/src/ui/RailGroups.jsx'), /from '\.\.\/pages\//, 'the shared rail reads no page module');
});

test('D1569: the Voice group shows the one voice the Worker names, labelled AI voice, and a pick is refused with why', async () => {
  assert.deepEqual(voiceAnswer({ model: { id: '@cf/synthetic/voice', name: 'synthetic-voice' } }),
    { ok: true, models: [{ id: '@cf/synthetic/voice', role: 'Default', line: 'AI voice', name: 'synthetic-voice' }], more: [], pick: '@cf/synthetic/voice' });
  assert.throws(() => voiceAnswer({}), /could not be read/, 'an unreadable voice is said, never empty');
  const voice = railItems(31).find((g) => g.id === 'voice');
  await assert.rejects(voice.pick('@cf/other/voice'), (e) => String(e?.message).includes(ONE_VOICE));
  const m = await mount(h(WorkerRail, { workspace: 'Raise', groups: deckRail(31) }));
  try {
    await m.click('button-worker-rail-group-voice');
    assert.match(m.text(m.by('worker-rail-group-voice')), /Voice.*synthetic-voice/);
    assert.ok(m.by('card-worker-rail-group-voice-voice'), 'the one voice, as a card');
  } finally { await m.unmount(); }
  const src = read('frontend/src/pages/raise/pitch/deckRailGroups.js');
  assert.doesNotMatch(src, /@cf\//, 'the rail names no model of its own');
});
