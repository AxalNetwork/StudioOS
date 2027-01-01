/**
 * D7512 (#7512, boards RAC16, RAC20, RAC20C) — Calls follow-through's three "with Eadwyn" controls on the page: the
 * price after the press, the source rows, Keep, Edit and Discard, rows that went stale, a refused quote and run, and
 * Eadwyn off. Above all: nothing here reminds, saves a call or sets an audience. The API modules are stubbed; every
 * person and call is invented.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/call_eadwyn_7512.test.mjs
 */
import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { seedAssistModes, __resetAssistModeForTest } from '../src/hooks/useAssistMode.js';
import { NAMED_MODELS, controlModelName } from '../src/ui/controlModelNames.js';
import { modelName } from '../src/ui/railModels.js';
import { aiBudgetApi } from '../src/lib/api/aiBudget.js';
import { railControlsApi } from '../src/lib/api/railControls.js';
import { railProposalsApi } from '../src/lib/api/railProposals.js';
import { roundCallFollowThroughApi } from '../src/lib/api/roundCallFollowThrough.js';
import { roundCallsApi } from '../src/lib/api/roundCalls.js';
import CallEadwyn from '../src/pages/founder/CallEadwyn.jsx';
import { FollowThroughView } from '../src/pages/founder/CallFollowThrough.jsx';
import { NewCallSheet } from '../src/pages/founder/CallFollowThroughSheets.jsx';
import { CALL_CONTROLS, CALLS_EADWYN_PAGE, liveRows, proposalFrom, readProposal, sourceRow, waitingProposal } from '../src/pages/founder/callEadwynModel.js';

const h = React.createElement;
const RM = 'propose:reminders';
const person = (id, o = {}) => ({ recipient_id: id, named: true, name: `Investor ${id}`, origin: 'chosen', reasons: [], group: 'not_opened', delivery_state: 'notified', opened_at: null, responded_at: null, last_reminded_at: null, reminder_count: 0, block: null, ...o });
const DATA = (o = {}) => ({
  venture: { name: 'Tidewell' }, relation: 'owner', source: null, exports: [], start_new: null,
  call: { uid: 'open', name: 'Bridge', state: 'sent', target_close: '2027-01-15', sent_at: '2026-12-10', closed_at: null, project_id: 41 },
  can: { remind: true, export: true, record: true, start_new: false }, remind: { on: true, reason: null, sentence: null, limit: 2, spacing_days: 3 },
  counts: { recipients: 4, not_opened: 3, opened_unanswered: 1, not_delivered: 0, responded: 0 },
  recipients: [person(1, { group: 'opened_unanswered', opened_at: '2026-12-11' }), person(2), person(3, { named: false, name: undefined, origin: 'match', reasons: ['Climate'] }), person(4, { block: 'limit', reminder_count: 2 })], ...o });
const PICKS = { uid: 'p1', title: 'Who to remind', value: 'Tick 3 of the 3 who can be reminded.', why: 'Opened some days ago.', picks: [1, 3, 4],
  rows: [{ recipient_id: 1, group: 'opened_unanswered', opened_at: '2026-12-11', reminder_count: 0, last_reminded_at: null }, { recipient_id: 3, group: 'not_opened', opened_at: null, reminder_count: 1, last_reminded_at: '2026-12-15' }, { recipient_id: 4, group: 'not_opened', opened_at: null, reminder_count: 1, last_reminded_at: '2026-12-15' }] };
const done = (data) => [{ event: 'done', data: { proposals: [], dropped: [], charged_microusd: null, ...data } }];
const refusal = (status, code, message) => Object.assign(new Error(message), { status, code });

let close = null;
async function mount(t, element, { stubs = {}, off = false } = {}) {
  // One page at a time: a test that draws a second one closes the first.
  await close?.(); t.mock.restoreAll();
  const calls = { quote: [], run: [], list: [], decide: [], wrote: [] };
  const answers = { quote: () => ({ ok: true, quote: { uid: 'q1', model: 'synthetic', hold_microusd: 1200 } }), run: () => done({ proposals: [PICKS], charged_microusd: 900 }), list: () => ({ proposals: [] }), decide: () => ({}), ...stubs };
  for (const [api, name] of [[railControlsApi, 'quote'], [railControlsApi, 'run'], [railProposalsApi, 'list'], [railProposalsApi, 'decide']]) {
    t.mock.method(api, name, async (...a) => { calls[name].push(a); return answers[name](...a); });
  }
  // Every founder-side write of the area. None may be called by a proposal.
  for (const [api, names] of [[roundCallFollowThroughApi, ['remind', 'startFromClosed', 'recordCommitment']], [roundCallsApi, ['audience', 'send', 'manage']]]) {
    for (const name of names) { assert.equal(typeof api[name], 'function', name); t.mock.method(api, name, async (...a) => { calls.wrote.push([name, ...a]); return {}; }); }
  }
  t.mock.method(aiBudgetApi, 'mine', async () => ({ monthly_microusd: 5_000_000, month_spend_microusd: 1_000_000, month_reserved_microusd: 0 }));
  const restore = installDocument();
  __resetAssistModeForTest();
  if (off) seedAssistModes({ raise: false });
  const el = document.createElement('div'); document.body.appendChild(el);
  const root = createRoot(el);
  const settle = () => act(async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setImmediate(r)); });
  await act(async () => { root.render(h(MemoryRouter, null, element)); }); await settle();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const pr = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const by = (id) => walk(document.body).find((n) => pr(n)['data-testid'] === id);
  const txt = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(txt).join(' ') : n.textContent || '');
  const shut = async () => { if (close !== shut) return; close = null; await act(async () => root.unmount()); restore(); __resetAssistModeForTest(); };
  close = shut; t.after(shut);
  const fire = async (id, name, event) => { const n = by(id); assert.ok(n, `missing ${id}`); await act(async () => { await pr(n)[name]?.(event); }); await settle(); };
  return { calls, by, pr, has: (id) => !!by(id), text: (id) => txt(id ? by(id) : document.body).replace(/\s+/g, ' ').trim(),
    click: (id) => fire(id, 'onClick', { preventDefault() {} }), change: (id, value) => fire(id, 'onChange', { target: { value } }),
    ticked: () => [1, 2, 3, 4].filter((n) => pr(by(`ft-check-${n}`) || {}).checked) };
}
const board = (d = DATA()) => h(FollowThroughView, { d, callId: 7, result: null, on: { remind() {}, export() {}, startNew() {}, record() {} } });
async function propose(m, key = RM) { await m.click(`button-call-${key}`); await m.click('button-eadwyn-run'); }

test('who to remind: the price after the press, the source rows by the page\'s own names, and Keep only ticks', async (t) => {
  const m = await mount(t, board());
  assert.doesNotMatch(m.text(), /\$0\.0012/);
  assert.deepEqual([m.ticked(), m.calls.quote.length], [[], 0]);
  await m.click(`button-call-${RM}`);
  assert.deepEqual(m.calls.quote[0][0], { page: CALLS_EADWYN_PAGE, control: RM, space: { scope: 'project', id: 41 }, record: 7 });
  assert.match(m.text('eadwyn-run-confirm'), /up to \$0\.0012/);
  assert.equal(m.calls.run.length, 0);
  await m.click('button-eadwyn-run');
  assert.deepEqual(m.calls.run[0][0], { page: CALLS_EADWYN_PAGE, control: RM, quote: 'q1', space: { scope: 'project', id: 41 } });
  // A match who has not responded stays unnamed; the one at the limit since is named as left out.
  assert.match(m.text(`call-eadwyn-rows-${RM}`), /^Investor 1 Opened 11 Dec, not answered · never reminded Matching investor · Climate Not opened · reminded once, last 15 Dec$/);
  assert.match(m.text('call-eadwyn-gone'), /^1 can no longer be reminded/);
  assert.match(m.text('eadwyn-proposal'), /Nothing is sent until you press Remind\./);
  assert.deepEqual(m.ticked(), [], 'a proposal ticks nothing');
  assert.equal(m.text('ft-remind'), 'Remind (0)');
  await m.click('button-eadwyn-keep');
  assert.deepEqual([m.calls.decide, m.ticked(), m.text('ft-remind')], [[['p1', 'accept']], [1, 3], 'Remind (2)']);
  assert.deepEqual(m.calls.wrote, [], 'nothing was sent');
  assert.equal(m.has('eadwyn-proposal'), false);
});

test('Keep shows every row it ticked, whatever the chips were filtering', async (t) => {
  const d = DATA(); d.recipients[1] = person(2, { group: 'not_delivered', delivery_state: 'not_delivered' });
  const m = await mount(t, board(d), { stubs: { run: () => done({ proposals: [{ ...PICKS, picks: [2], rows: [{ recipient_id: 2, group: 'not_delivered', opened_at: null, reminder_count: 0 }] }] }) } });
  assert.equal(m.has('ft-check-2'), false, 'not delivered is not in the default filter');
  await propose(m); await m.click('button-eadwyn-keep');
  assert.deepEqual(m.ticked(), [2]);
});

test('Edit keeps only the rows the founder left ticked; Discard and a refused decision change nothing', async (t) => {
  const m = await mount(t, board());
  await propose(m); await m.click('button-eadwyn-edit');
  await m.change('call-eadwyn-pick-3');
  await m.click(`button-call-eadwyn-save-${RM}`);
  assert.deepEqual(m.calls.decide[0], ['p1', 'edit', { title: 'Who to remind', value: 'Kept 1 of 3 proposed.', picks: [1] }]);
  assert.deepEqual(m.ticked(), [1]);
  let refuse = true;
  const n = await mount(t, board(), { stubs: { decide: () => { if (refuse) throw refusal(409, 'not_open', 'Already decided.'); return {}; } } });
  await propose(n); await n.click('button-eadwyn-keep');
  assert.match(n.text('text-eadwyn-proposal-error'), /Already decided/);
  assert.deepEqual(n.ticked(), []);
  refuse = false; await n.click('button-eadwyn-discard');
  assert.deepEqual([n.ticked(), n.has('eadwyn-proposal'), n.calls.wrote], [[], false, []]);
});

test('a short record, a refused quote, a failed run and an unusable answer leave the board as it was', async (t) => {
  const cases = [
    [{ quote: () => { throw refusal(409, 'evidence_short', 'Everyone you asked has answered.'); } }, false, /Nobody to propose Everyone you asked has answered\./],
    [{ quote: () => { throw refusal(503, 'x', 'no'); } }, false, /The price could not be read\. Nothing ran and nothing was charged\./],
    [{ run: () => { throw refusal(409, 'quote_stale', 'That price has expired.'); } }, true, /Nothing ran That price has expired\./],
    [{ run: () => done({ refusal: { status: 503, code: 'model_unavailable', message: 'Off.' } }) }, true, /The run did not finish\. Nothing was kept\./],
    [{ run: () => done({ dropped: [{ field: '', why: 'unreadable_answer' }], charged_microusd: 5 }) }, true, /did not match this call’s record, so it was not kept\. The run was charged\./],
    [{ run: () => done({ dropped: [{ field: '', why: 'record_changed' }] }) }, true, /This call changed while Eadwyn read it/],
  ];
  for (const [stubs, runs, line] of cases) {
    const m = await mount(t, board(), { stubs });
    await m.click(`button-call-${RM}`);
    if (runs) await m.click('button-eadwyn-run');
    assert.match(m.text(), line);
    assert.deepEqual([m.ticked(), m.has('eadwyn-proposal'), m.calls.wrote, m.calls.decide], [[], false, [], []]);
  }
});

test('a waiting proposal is read back, also with Eadwyn off; when no row is left it can only be discarded', async (t) => {
  const stored = { uid: 's1', status: 'proposed', payload: PICKS };
  const m = await mount(t, board(), { off: true, stubs: { list: () => ({ proposals: [stored] }) } });
  assert.deepEqual(m.calls.list[0][0], { option: `control:${RM}`, page: CALLS_EADWYN_PAGE, record: 'round_calls:7' });
  assert.equal(m.has(`button-call-${RM}`), false, 'off draws no control');
  await m.click('button-eadwyn-keep');
  assert.deepEqual([m.calls.decide[0], m.ticked()], [['s1', 'accept'], [1, 3]]);
  const n = await mount(t, board(), { stubs: { list: () => ({ proposals: [{ ...stored, payload: { ...PICKS, picks: [4], rows: [PICKS.rows[2]] } }] }) } });
  assert.match(n.text(`call-eadwyn-spent-${RM}`), /None of these recipients can be reminded now\./);
  assert.equal(n.has('button-eadwyn-keep'), false);
  await n.click(`button-call-eadwyn-spent-${RM}`);
  assert.deepEqual([n.calls.decide[0], n.ticked()], [['s1', 'discard'], []]);
  const u = await mount(t, board(), { stubs: { list: () => { throw refusal(500, 'x', 'no'); } } });
  assert.match(u.text(), /waiting proposal for this call/);
  assert.ok(u.has('ft-table'), 'the board stays');
});

test('a co-founder, a call that takes no reminders and one nobody is left to remind on are offered nothing', async (t) => {
  for (const d of [DATA({ relation: 'member' }), DATA({ remind: { on: false, sentence: 'Past its close date.', limit: 2, spacing_days: 3 } }),
    DATA({ counts: { recipients: 4, not_opened: 0, opened_unanswered: 0, not_delivered: 0, responded: 4 }, recipients: [] })]) {
    const m = await mount(t, board(d));
    assert.deepEqual([m.has(`button-call-${RM}`), m.calls.list.length], [false, 0]);
  }
});

test('plain terms: Keep fills the field and saves nothing; what the founder typed stays until then', async (t) => {
  const source = { id: 9, project_id: 41, name: 'Seed extension', terms: 'Long terms.', amount_cents: 1000000, minimum_cheque_cents: 100000, closed_at: '2026-10-12' };
  const run = () => done({ proposals: [{ uid: 'p2', title: 'Plain terms', value: 'Short terms.' }] });
  const started = [];
  const m = await mount(t, h(NewCallSheet, { source, today: '2026-12-24', onClose() {}, onStart: async (b) => { started.push(b); } }), { stubs: { run } });
  const field = () => m.pr(m.by('ft-new-terms')).value;
  await m.change('ft-new-terms', 'My words.');
  await propose(m, CALL_CONTROLS.terms.key);
  assert.equal(m.calls.quote[0][0].record, 9);
  assert.equal(field(), 'My words.');
  await m.click('button-eadwyn-edit'); await m.change('call-eadwyn-text', ' Mine, shorter. '); await m.click(`button-call-eadwyn-save-${CALL_CONTROLS.terms.key}`);
  assert.deepEqual([m.calls.decide[0], field()], [['p2', 'edit', { title: 'Plain terms', value: 'Mine, shorter.' }], 'Mine, shorter.']);
  await propose(m, CALL_CONTROLS.terms.key); await m.click('button-eadwyn-keep');
  assert.deepEqual([field(), started, m.calls.wrote], ['Short terms.', [], []]);
});

test('who to leave out: only rows ticked now, handed back as the audience\'s own ids', async (t) => {
  const kept = [];
  const rows = [{ recipient_id: 21, prospect_id: 521, group: 'not_opened', opened_at: null, reminder_count: 0 }, { recipient_id: 22, prospect_id: 522, group: 'not_opened', opened_at: null, reminder_count: 0 }];
  const run = () => done({ proposals: [{ uid: 'p3', title: 'Who to leave out', value: 'Leave out 2.', picks: [521, 522], rows }] });
  const m = await mount(t, h(CallEadwyn, { control: CALL_CONTROLS.leaveOut, projectId: 41, callId: 3, live: new Map([[522, 'Investor J']]), onKeep: (v) => kept.push(v) }), { stubs: { run } });
  await propose(m, CALL_CONTROLS.leaveOut.key);
  assert.match(m.text('eadwyn-proposal'), /Investor J Not opened · never reminded 1 already left out, so not included\./);
  assert.deepEqual(kept, []);
  await m.click('button-eadwyn-keep');
  assert.deepEqual([kept, m.calls.wrote], [[[522]], []]);
});

test('a payload that is not this control\'s proposal is never drawn', () => {
  const c = CALL_CONTROLS.remind;
  for (const p of [null, {}, { value: 'x' }, { value: 'x', picks: [] , rows: [] }, { value: 'x', picks: [1, 2], rows: [{}] }, { value: 'x', picks: ['1'], rows: [{}] }]) assert.equal(readProposal('u', p, c), null);
  assert.equal(waitingProposal([{ uid: 'a', status: 'accepted', payload: PICKS }], c), null);
  assert.throws(() => proposalFrom([], c), /did not finish/);
  assert.equal(sourceRow({ group: 'not_delivered', reminder_count: 2 }), 'Not delivered · reminded 2 times, last day not recorded');
  assert.deepEqual(liveRows(readProposal('u', PICKS, c), new Map()), { rows: [], gone: 3 });
});

test('the confirmation names a model exactly as the rail does, for every model these controls run on', () => {
  for (const id of NAMED_MODELS) assert.equal(controlModelName(id), modelName(id), id);
  const router = readFileSync(new URL('../../cloudflare-worker/src/services/aiRouter.ts', import.meta.url), 'utf8');
  for (const task of ['rail_synth', 'rail_write']) {
    const row = new RegExp(`^  ${task}:.*$`, 'm').exec(router)[0];
    const ids = row.match(/@cf\/[a-z0-9./-]+/g);
    assert.ok(ids.length >= 2, task);
    for (const id of ids) assert.ok(NAMED_MODELS.includes(id), `${task}: ${id}`);
  }
  assert.ok(NAMED_MODELS.includes(/MID_LLAMA\s*= '([^']+)'/.exec(router)[1]));
  assert.deepEqual([controlModelName('@cf/x/new-model'), controlModelName(null)], ['new-model', null]);
});
