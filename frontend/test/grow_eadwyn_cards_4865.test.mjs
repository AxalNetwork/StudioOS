/**
 * D4865 (#4865, ERL-19 to ERL-21) — Grow Overview's Channels and Feedback themes cards and their ✦ controls: the
 * price after the press, short evidence answered in the card, a proposal kept, edited and recovered, Eadwyn off,
 * a read-only viewer, a failed read and a venture switch. The API modules are stubbed; every record is invented.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/grow_eadwyn_cards_4865.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { seedAssistModes, __resetAssistModeForTest } from '../src/hooks/useAssistMode.js';
import { aiBudgetApi } from '../src/lib/api/aiBudget.js';
import { railControlsApi } from '../src/lib/api/railControls.js';
import { railProposalsApi } from '../src/lib/api/railProposals.js';
import GrowEadwynCards from '../src/pages/cycles/GrowEadwynCards.jsx';
import { GROW_CONTROLS, channelTable, proposalFrom, storedProposals, themeTable } from '../src/pages/cycles/growEadwynModel.js';

const h = React.createElement;
const CH = 'summarise:channels';
const TH = 'draft:pricing_test';
const RAW = { cards: [
  { slug: 'distribution', state: 'ok', series: { channels: [{ name: 'Newsletter', state: 'active', spend_cents: 0, customers: 2 }, { name: 'Podcast', state: 'testing', spend_cents: null, customers: 0 }] } },
  { slug: 'product-improvement', state: 'ok', series: [{ theme: 'Setup takes too long', open: 2, planned: 1, shipped: 0 }, { theme: 'Not recorded', open: 4, planned: 0, shipped: 0 }] },
] };
const done = (data) => [{ event: 'done', data: { proposals: [], dropped: [], charged_microusd: null, ...data } }];
const refusal = (status, code, message) => Object.assign(new Error(message), { status, code });

async function mount(t, { stubs = {}, props = {}, off = false } = {}) {
  const calls = { quote: [], run: [], list: [], decide: [] };
  const answers = { quote: () => ({ ok: true, quote: { uid: 'q1', model: '@cf/meta/llama-3.1-8b-instruct-fp8', hold_microusd: 1200 } }), run: () => done({ proposals: [{ uid: 'p1', title: 'Channel results', value: 'Newsletter brought 2 customers.' }], charged_microusd: 900 }), list: () => ({ proposals: [] }), decide: () => ({}), ...stubs };
  const stub = (api, name, key = name) => t.mock.method(api, name, async (...a) => { calls[key]?.push(a); return answers[key](...a); });
  stub(railControlsApi, 'quote'); stub(railControlsApi, 'run'); stub(railProposalsApi, 'list'); stub(railProposalsApi, 'decide');
  t.mock.method(aiBudgetApi, 'mine', async () => ({ monthly_microusd: 5_000_000, month_spend_microusd: 1_000_000, month_reserved_microusd: 0 }));
  const restore = installDocument();
  __resetAssistModeForTest();
  if (off) seedAssistModes({ grow: false });
  const el = document.createElement('div'); document.body.appendChild(el);
  const root = createRoot(el);
  const settle = () => act(async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setImmediate(r)); });
  const draw = async (more = {}) => { await act(async () => { root.render(h(MemoryRouter, null, h(GrowEadwynCards, { raw: RAW, projectId: 41, search: '?project_id=41', onRetry() {}, ...props, ...more }))); }); await settle(); };
  await draw();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const pr = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const find = (f) => walk(document.body).find((n) => f(pr(n)));
  const by = (id) => find((p) => p['data-testid'] === id);
  const txt = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(txt).join(' ') : n.textContent || '');
  t.after(async () => { await act(async () => root.unmount()); restore(); __resetAssistModeForTest(); });
  return { calls, by, pr, find, draw, settle, text: (id) => txt(id ? by(id) : document.body).replace(/\s+/g, ' ').trim(),
    async click(id) { const n = by(id); assert.ok(n, `missing ${id}`); await act(async () => { await pr(n).onClick?.({ preventDefault() {} }); }); await settle(); } };
}

test('the tables: a typed zero is $0.00, an untyped spend is not recorded, and a failed read is unreadable, not empty', () => {
  assert.deepEqual(channelTable(RAW).rows.map((r) => [r.name, r.spend_cents, r.customers]), [['Newsletter', 0, 2], ['Podcast', null, 0]]);
  assert.deepEqual([themeTable(RAW).rows, themeTable(RAW).unthemed], [[{ theme: 'Setup takes too long', notes: 3 }], 4]);
  for (const raw of [null, {}, { cards: [{ slug: 'distribution', state: 'unreadable', series: null }, { slug: 'product-improvement', state: 'unreadable', series: null }] }]) {
    assert.deepEqual([channelTable(raw).state, themeTable(raw).state], ['unreadable', 'unreadable']);
  }
  assert.equal(channelTable({ cards: [{ slug: 'distribution', state: 'empty', series: { channels: [] } }] }).state, 'empty');
});

test('the price shows only after the press, and Run files the proposal in the card for this venture', async (t) => {
  const m = await mount(t);
  assert.match(m.text('grow-channels-card'), /Newsletter \$0\.00 2 Podcast .*Not recorded 0/);
  assert.match(m.text('grow-themes-card'), /4 without a theme/);
  assert.doesNotMatch(m.text(), /\$0\.0012|Llama/);
  assert.equal(m.calls.quote.length, 0);
  await m.click(`button-grow-${CH}`);
  assert.deepEqual(m.calls.quote[0][0], { page: 'Founder · Grow', control: CH, space: { scope: 'project', id: 41 } });
  assert.match(m.text('eadwyn-run-confirm'), /Runs Llama 3\.1 8B · up to \$0\.0012 from your allowance \(\$4\.00 left this month\)/);
  assert.equal(m.calls.run.length, 0, 'nothing runs before Run');
  await m.click('button-eadwyn-run');
  assert.deepEqual(m.calls.run[0][0], { page: 'Founder · Grow', control: CH, quote: 'q1', space: { scope: 'project', id: 41 } });
  assert.match(m.text('eadwyn-proposal'), /Channel results · proposed, not kept.*Newsletter brought 2 customers\..*charged \$0\.0009/);
  assert.equal(m.pr(m.by(`button-grow-${CH}`))['aria-disabled'], 'true', 'one proposal is decided before the next');
  await m.click('button-eadwyn-keep');
  assert.deepEqual(m.calls.decide[0], ['p1', 'accept']);
  assert.equal(m.by('eadwyn-proposal'), undefined);
  assert.match(m.text(`grow-eadwyn-kept-${CH}`), /Your kept note · Channel results.*Newsletter brought 2 customers/);
});

test('short evidence is answered in the card with the way to fix it: no price and no Run', async (t) => {
  let short = true;
  const m = await mount(t, { stubs: { quote: () => {
    if (short) throw refusal(409, 'evidence_short', '1 of 2 channels have results. Nothing ran; nothing was charged.');
    return { ok: true, quote: { uid: 'q2', model: 'Synthetic', hold_microusd: 1 } };
  } } });
  await m.click(`button-grow-${CH}`);
  assert.match(m.text(`grow-eadwyn-answer-${CH}`), /Not enough recorded to compare channels 1 of 2 channels have results\. Nothing ran; nothing was charged\./);
  assert.ok(m.find((p) => p.href === '/grow/distribution?project_id=41' || p.to === '/grow/distribution?project_id=41'));
  assert.equal(m.by('button-eadwyn-run'), undefined);
  assert.equal(m.by('eadwyn-run-quote-failed'), undefined);
  short = false;
  await m.click(`button-grow-${CH}`);
  assert.ok(m.by('button-eadwyn-run'), 'once there is enough, the next press shows the price');
  assert.equal(m.by(`grow-eadwyn-answer-${CH}`), undefined);
});

test('a waiting proposal is recovered on load; Edit keeps the member\'s version', async (t) => {
  const m = await mount(t, { stubs: { list: ({ option }) => ({ proposals: option === `control:${TH}` ? [{ uid: 'w1', status: 'proposed', payload: { title: 'Pricing test', value: 'Ask first.' }, created_at: '2026-12-01 10:00:00' }] : [] }) } });
  assert.deepEqual(m.calls.list.map(([q]) => q), [CH, TH].map((k) => ({ option: `control:${k}`, page: 'Founder · Grow', record: 'projects:41' })));
  assert.match(m.text('eadwyn-proposal'), /Pricing test · proposed, not kept.*Ask first\./);
  await m.click('button-eadwyn-edit');
  await act(async () => m.pr(m.find((p) => p.id === 'edit-w1')).onChange({ target: { value: ' My version. ' } }));
  await m.click('button-grow-eadwyn-save');
  assert.deepEqual(m.calls.decide[0], ['w1', 'edit', { title: 'Pricing test', value: 'My version.' }]);
  assert.match(m.text(`grow-eadwyn-kept-${TH}`), /My version\./);
});

test('Eadwyn off: the controls go, the cards stay and a waiting proposal can still be decided', async (t) => {
  const m = await mount(t, { off: true, stubs: { list: ({ option }) => ({ proposals: option === `control:${CH}` ? [{ uid: 'w1', status: 'proposed', payload: { value: 'Waiting text.' } }] : [] }) } });
  assert.equal(m.by(`button-grow-${CH}`), undefined);
  assert.equal(m.by(`button-grow-${TH}`), undefined);
  assert.match(m.text('grow-channels-card'), /Newsletter/);
  assert.match(m.text('eadwyn-proposal'), /Waiting text\./);
  assert.ok(m.by('button-eadwyn-discard'));
});

test('a read-only viewer gets the cards and no control; an unreadable card offers none', async (t) => {
  const m = await mount(t, { props: { readOnly: true } });
  assert.match(m.text('grow-channels-card'), /Newsletter/);
  assert.equal(m.by(`button-grow-${CH}`), undefined);
  assert.equal(m.calls.list.length, 0);
  await m.draw({ readOnly: false, raw: { cards: [{ slug: 'distribution', state: 'unreadable', series: null }, RAW.cards[1]] } });
  assert.equal(m.by(`button-grow-${CH}`), undefined);
  assert.ok(m.by(`button-grow-${TH}`));
  assert.doesNotMatch(m.text('grow-channels-card'), /No channel is recorded/);
});

test('switching venture drops the open price: nothing priced for one venture can run in another', async (t) => {
  const m = await mount(t);
  await m.click(`button-grow-${CH}`);
  assert.ok(m.by('button-eadwyn-run'));
  await m.draw({ projectId: 42, search: '?project_id=42' });
  assert.equal(m.by('button-eadwyn-run'), undefined);
  assert.equal(m.calls.list.at(-1)[0].record, 'projects:42');
});

test('saved proposals that cannot be read say so, and never as none', async (t) => {
  const m = await mount(t, { stubs: { list: () => { throw refusal(500, null, 'down'); } } });
  assert.match(m.text('grow-channels-card'), /saved proposals for this card/);
  assert.ok(m.by(`button-grow-${CH}`), 'the control still works');
});

test('a run that proposed nothing says why and whether it was charged; an unfinished run is a failure', () => {
  const c = GROW_CONTROLS.channels;
  const why = (events) => { try { proposalFrom(events, c); return null; } catch (e) { return e; } };
  assert.match(why(done({ dropped: [{ why: 'unreadable_answer' }], charged_microusd: 900 })).answered.body, /not supported by your records.*The run was charged\.$/);
  assert.match(why(done({ dropped: [{ why: 'record_changed' }], charged_microusd: 0 })).answered.body, /records changed.*current records\.$/);
  assert.equal(why([]).answered, undefined);
  const out = why(done({ refusal: { status: 402, code: 'budget_user_month', message: 'Out.' } }));
  assert.deepEqual([out.status, out.code, out.answered], [402, 'budget_user_month', undefined]);
  assert.deepEqual(storedProposals([{ uid: 'k', status: 'edited', payload: { value: 'Eadwyn’s' }, decided_payload: { value: 'Mine' }, decided_at: '2026-12-02 09:00:00' }], c).kept,
    { uid: 'k', title: 'Channel results', value: 'Mine', at: '2026-12-02', charged: null });
});
