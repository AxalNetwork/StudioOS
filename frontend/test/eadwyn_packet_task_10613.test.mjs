/**
 * D10613 part 3 (#10613, canvas RST-39, RST-46 and RST-41 step 6) — a decision packet as a task in Eadwyn's Tasks tab.
 * The shapes copy what `research_packets.ts` answers; the browser check is
 * `tests/visual/eadwyn_packet_task_10613.spec.mjs`. Everything is made up.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { TasksPanel } from '../src/components/advisor/EadwynPanels.jsx';
import { communityTasksApi } from '../src/lib/api/communityTasks.js';
import { researchPacketsApi } from '../src/lib/api/researchPackets.js';
import { installDocument } from './_contracts_dom.mjs';

const refusal = (status, code, data = {}) => Object.assign(new Error('refused'), { status, code, data });
const none = { state: 'not_recorded' };
const RECEIPT = { receipt_uid: 'abcdef0123456789', kind: 'accept', version: 5, reviewer_name: 'Reviewer R', item: null, reason: null, next_owner_name: null, rubric_met: [0], recorded_at: '2026-12-14 09:12:00', reopened: null };
const RETURNED = { ...RECEIPT, receipt_uid: '1111111122222222', kind: 'return', version: 4, item: { key: 'b', title: 'Fund B' }, reason: 'Confirm it still invests.', next_owner_name: 'Analyst P', recorded_at: '2026-12-12 17:05:00' };
const PACKET = { uid: 'p1', as: 'reviewer', producer_name: 'Analyst P', reviewer_name: 'Reviewer R',
  stages: { work: { state: 'done', at: '2026-12-13 11:40:00', version: 5 }, verdict: { state: 'not_yet' }, buyer_acceptance: none, payment: none, investment_decision: none },
  version: { version: 5, frozen_at: '2026-12-13 11:40:00', report_version: 1, title: 'Sample shortlist', purpose: 'Choose', question: 'Which?', recipient_name: 'Founder A', rubric: ['Fits', 'Dated', 'Owned'] },
  items: [], earlier_versions: [{ version: 4, frozen_at: '2026-12-12 16:20:00' }], decision: null, history: [], work: { minutes: null, versions_without: 2 }, locked: null, next_owners: [] };
const ROW = { uid: 'p1', title: 'Sample shortlist', version: 5, frozen_at: '2026-12-13 11:40:00', producer_name: 'Analyst P', as: 'reviewer', verdict: null };

async function mount(t, { naming = () => [ROW], packet = () => PACKET, variant } = {}) {
  const calls = { naming: 0, packet: 0 };
  t.mock.method(researchPacketsApi, 'naming', async () => { calls.naming += 1; return { packets: naming(calls.naming) }; });
  t.mock.method(researchPacketsApi, 'packet', async () => { calls.packet += 1; return packet(calls.packet); });
  t.mock.method(researchPacketsApi, 'decide', async () => { throw new Error('the Tasks tab must never decide'); });
  t.mock.method(communityTasksApi, 'list', async () => ({ tasks: [], my_suggestions: [], my_suggestions_next: null }));
  t.mock.method(communityTasksApi, 'rewards', async () => ({}));
  const restore = installDocument('', { focus: true });
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  const settle = async () => { for (let i = 0; i < 6; i += 1) await act(async () => { await new Promise((r) => setImmediate(r)); }); };
  await act(async () => { root.render(React.createElement(MemoryRouter, null, React.createElement(TasksPanel, { onSuggest() {}, onStart() {}, variant }))); });
  await settle();
  t.after(async () => { await act(async () => root.unmount()); restore(); });
  const nodes = () => { const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)]; return walk(document.body); };
  const propsOf = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1];
  const textOf = (n) => (!n ? '' : n.childNodes?.length ? n.childNodes.map(textOf).join(' ') : n.textContent || '').replace(/\s+/g, ' ');
  const byTid = (id) => nodes().find((n) => propsOf(n)?.['data-testid'] === id) || null;
  const pressNode = async (n) => { await act(async () => { propsOf(n).onClick({ preventDefault() {}, currentTarget: n }); }); await settle(); };
  const press = async (id) => { const n = byTid(id); assert.ok(n, id); await pressNode(n); };
  return { calls, press, byTid, propsOf, text: (id) => textOf(byTid(id)), focused: () => textOf(document.activeElement),
    again: () => pressNode(nodes().find((n) => n.tagName === 'BUTTON' && /Try again/.test(textOf(n)))),
    controls: (id) => { const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)]; return walk(byTid(id)).filter((n) => ['BUTTON', 'A', 'INPUT', 'TEXTAREA'].includes(n.tagName)).map((n) => textOf(n).trim()); } };
}

for (const variant of [undefined, 'phone']) {
  test(`a packet I review is a task beside the community tasks, and opens alone (${variant ?? 'desktop'})`, async (t) => {
    const p = await mount(t, { variant, packet: () => ({ ...PACKET, decision: RECEIPT, history: [RETURNED] }) });
    assert.match(p.text('packet-task-p1'), /Review Sample shortlist Version 5 · from Analyst P Waiting for your decision/);
    assert.ok(p.byTid('eadwyn-tasks-panel'));
    await p.press('packet-task-p1');
    assert.equal(p.byTid('eadwyn-tasks-panel'), null);
    assert.match(p.focused(), /Review Sample shortlist/);
    const task = p.text('packet-task');
    for (const words of [/Version 5 · frozen 13 Dec 2026/, /For Founder A/, /Named reviewer Reviewer R/, /Rubric 3 criteria/]) assert.match(task, words);
    assert.match(p.text('packet-task-receipt'), /Accepted .*Receipt RCPT-ABCDEF01 Decision Accepted version 5 By Reviewer R Recorded on 14 Dec 2026, 09:12 UTC/);
    assert.match(p.text('packet-task-earlier'), /Returned one item on version 4: Fund B · 12 Dec 2026/);
    // It reads and leads to the packet; nothing on it decides.
    assert.deepEqual(p.controls('packet-task'), ['‹ All tasks', 'Open the packet']);
    assert.equal(p.propsOf(p.byTid('packet-task-open')).href, '/research/reviews?packet=p1');
    await p.press('packet-task-back');
    assert.ok(p.byTid('eadwyn-tasks-panel'));
    assert.equal(p.calls.naming, 2, 'the list is read again, since the packet may have changed');
    assert.match(p.focused(), /Review Sample shortlist/);
  });
}

test('no decision yet, a return and a reopened acceptance each read as what they are', async (t) => {
  const answers = [PACKET, { ...PACKET, decision: { ...RETURNED, version: 5 } }, { ...PACKET, history: [{ ...RECEIPT, reopened: { at: '2026-12-15 08:00:00', by: 'Analyst P', reason: 'New data.' } }] }, { ...PACKET, locked: 'project_archived' }];
  const p = await mount(t, { packet: (n) => answers[n - 1] });
  await p.press('packet-task-p1');
  assert.match(p.text('packet-task-receipt'), /No decision yet Version 5 is waiting for your decision/);
  assert.doesNotMatch(p.text('packet-task-receipt'), /RCPT/);
  assert.equal(p.byTid('packet-task-earlier'), null);
  await p.press('packet-task-back'); await p.press('packet-task-p1');
  assert.match(p.text('packet-task-receipt'), /Returned .*Item Fund B Reason Confirm it still invests\. Next owner Analyst P/);
  await p.press('packet-task-back'); await p.press('packet-task-p1');
  assert.match(p.text('packet-task-receipt'), /No decision yet/);
  assert.match(p.text('packet-task-earlier'), /Accepted version 5 · 14 Dec 2026 · reopened 15 Dec 2026/);
  await p.press('packet-task-back'); await p.press('packet-task-p1');
  assert.match(p.text('packet-task-receipt'), /This study is archived/);
  assert.doesNotMatch(p.text('packet-task-receipt'), /waiting for your decision/);
});

test('a payment, a buyer’s acceptance and an investment are never said to be pending, and a missing recipient is Not recorded', async (t) => {
  const p = await mount(t, { packet: () => ({ ...PACKET, version: { ...PACKET.version, recipient_name: null } }) });
  await p.press('packet-task-p1');
  assert.match(p.text('packet-task'), /StudioOS keeps no record of them for a packet/);
  assert.doesNotMatch(p.text('packet-task'), /not yet|not happened/i);
  assert.match(p.text('packet-task'), /For Not recorded/);
  assert.match(p.text('packet-task'), /Eadwyn cannot accept, return or decline on anyone’s behalf/);
});

test('a packet that names me as its recipient is not a task, and its answer is never drawn as one', async (t) => {
  const p = await mount(t, { naming: () => [{ ...ROW, uid: 'p2', as: 'recipient' }] });
  assert.equal(p.byTid('packet-task-p2'), null);
  assert.match(p.text('packet-tasks-none'), /No packet names you as its reviewer/);
});

test('a reviewer who is only the recipient by the time the task opens sees no task details', async (t) => {
  const mine = { uid: 'p1', as: 'recipient', producer_name: 'Analyst P', reviewer_name: 'Someone Else', stages: PACKET.stages, history: [], version: { rubric: [], version: 5, frozen_at: '2026-12-13 11:40:00', title: 'Sample shortlist', purpose: 'Choose' } };
  const p = await mount(t, { packet: () => mine });
  await p.press('packet-task-p1');
  assert.match(p.text('packet-task-gone'), /not this packet’s reviewer now/);
  assert.equal(p.byTid('packet-task-receipt'), null);
});

test('a list that cannot be read is not "none", and the community tasks stay on screen', async (t) => {
  const p = await mount(t, { naming: (n) => { if (n === 1) throw refusal(500); return [ROW]; } });
  assert.match(p.text('packet-tasks-unavailable'), /not the same as none naming you/);
  assert.equal(p.byTid('packet-tasks-none'), null);
  assert.ok(p.byTid('eadwyn-tasks-panel'));
  await p.again();
  assert.ok(p.byTid('packet-task-p1'));
});

test('another reviewer, ended access and a failed read are three readings', async (t) => {
  const p = await mount(t, { packet: (n) => { if (n === 4) return PACKET; throw [refusal(409, 'packet_reassigned', { reviewer_name: 'Reviewer S', reassigned_at: '2026-12-14 10:00:00' }), refusal(404, 'packet_not_found'), refusal(500)][n - 1]; },
    naming: () => [ROW] });
  await p.press('packet-task-p1');
  assert.match(p.text('packet-task-reassigned'), /Reviewer S is the reviewer now ?, since 14 Dec 2026, 10:00 UTC/);
  await p.press('packet-task-back'); await p.press('packet-task-p1');
  assert.ok(p.byTid('packet-task-gone'));
  await p.press('packet-task-back'); await p.press('packet-task-p1');
  assert.match(p.text('packet-task-unavailable'), /not a sign it is empty/);
  for (const id of ['packet-task-receipt', 'packet-task-gone', 'packet-task-reassigned']) assert.equal(p.byTid(id), null);
  await p.again();
  assert.ok(p.byTid('packet-task-receipt'));
});

test('back to a list the packet has left puts focus on the list’s heading', async (t) => {
  const p = await mount(t, { naming: (n) => (n === 1 ? [ROW] : []) });
  await p.press('packet-task-p1');
  await p.press('packet-task-back');
  assert.match(p.focused(), /^\s*Packets to review/);
});
