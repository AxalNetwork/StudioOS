/**
 * D10614 part 5 (#10614): the withdrawals on the Corrections page. Two of three confirmed reads incomplete, a failed
 * retry says so and keeps the state, evidence is kept when it does not save, and a failed read is never shown as none.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/library_removals_10614.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import CorrectionsPage from '../src/pages/research/CorrectionsPage.jsx';
import { EVIDENCE_LIMIT, EVIDENCE_MIN, progressLine, targetState, withdrawnLine } from '../src/pages/research/removalWords.js';
import { withdrawalReceipt } from '../src/pages/research/roomLibraryModel.js';
import { researchLibraryRemovalsApi as client } from '../src/lib/api/researchLibraryRemovals.js';
import { researchReviewRequestsApi } from '../src/lib/api/researchReviewRequests.js';
import * as worker from '../../cloudflare-worker/src/services/libraryRemovals.ts';
import { LOST_REASONS } from '../../cloudflare-worker/src/services/roomLibrary.ts';
import { installDocument } from './_contracts_dom.mjs';

const h = React.createElement;
const textOf = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
const DAY = '2026-12-02 09:00:00';
const item = (index, outside = null, uid = 'w1') => {
  const targets = [
    { key: 'index', confirmed_at: index ? DAY : null, attempts: 2, attempted_at: DAY }, { key: 'link', confirmed_at: DAY },
    { key: 'outside', confirmed_at: outside ? DAY : null, evidence: outside, confirmed_by: outside ? { id: 1, name: 'Reviewer' } : null },
  ];
  return { uid, source: 'doc-1', reason: 'revoked', withdrawn_at: DAY, targets, confirmed: targets.filter((t) => t.confirmed_at).length, complete: targets.every((t) => t.confirmed_at) };
};

async function mount(stubs) {
  const original = { ...client }, { list } = researchReviewRequestsApi;
  Object.assign(client, stubs);
  researchReviewRequestsApi.list = async () => ({ items: [], open: 0, next_cursor: null });
  const restore = installDocument('', { focus: true });
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const nodes = () => walk(container);
  const props = (n) => Object.entries(n).find(([key]) => key.startsWith('__reactProps$'))?.[1];
  const settle = async () => { for (let i = 0; i < 3; i += 1) await act(async () => { await new Promise((r) => setImmediate(r)); }); };
  const m = {
    settle, nodes, props, focused: () => textOf(document.activeElement),
    tid: (id) => nodes().find((n) => props(n)?.['data-testid'] === id) || null,
    tag: (name) => nodes().filter((n) => n.nodeName === name),
    button: (label) => nodes().find((n) => n.nodeName === 'BUTTON' && textOf(n) === label) || null,
    async press(label) { const b = m.button(label); assert.ok(b, `no button ${label}`); assert.ok(!props(b).disabled, `${label} is disabled`); await act(async () => { await props(b).onClick(); }); await settle(); },
    async close() { await act(async () => root.unmount()); restore(); Object.assign(client, original); researchReviewRequestsApi.list = list; },
  };
  await act(async () => { root.render(h(MemoryRouter, { initialEntries: ['/research'] }, h(CorrectionsPage))); });
  await settle();
  await m.press('Withdrawals');
  return m;
}
const page = (items, over = {}) => ({ items, incomplete: items.length, index_owed: 1, next_cursor: null, ...over });

test('the words hold the Worker’s limits and reasons, and confirm only what it confirmed', () => {
  assert.deepEqual([EVIDENCE_MIN, EVIDENCE_LIMIT], [worker.EVIDENCE_MIN, worker.EVIDENCE_LIMIT]);
  for (const reason of LOST_REASONS) assert.doesNotMatch(withdrawnLine({ reason, withdrawn_at: DAY }), /no longer gives/, reason);
  assert.equal(withdrawnLine({ reason: 'revoked', withdrawn_at: DAY }), 'Withdrawn 2026-12-02, because the grant was revoked.');
  assert.deepEqual(item(false).targets.map((t) => targetState(t).label), ['Pending', 'Confirmed', 'Unconfirmed']);
  assert.equal(targetState(item(false).targets[0]).note, 'Not yet gone from the index, tried 2 times');
  assert.deepEqual([item(true), item(true, 'x')].map(progressLine), ['Incomplete: 2 of 3 removals confirmed.', 'Complete: 3 of 3 removals confirmed.']);
  assert.match(withdrawalReceipt({ document_uid: 'doc-1', withheld: { reason: 'revoked', withdrawn_at: '2026-12-02T09:00:00.000Z' } }), /^Receipt: source doc-1, withdrawn .*2026\.$/);
  assert.equal(withdrawalReceipt({ document_uid: 'doc-1', withheld: { reason: 'removed_from_library' } }), null);
});

test('a retry that fails keeps the state and says so; one that works shows two of three, still incomplete', async () => {
  let answer = null;
  const m = await mount({ list: async () => page([item(false)]), retry: async () => { if (!answer) throw new Error('down'); return { item: answer }; } });
  try {
    assert.match(textOf(m.tid('research-removals-owed')), /1 withdrawn source still has text in the search index/);
    await m.press('Retry cleanup');
    assert.match(textOf(m.tid('research-removal-w1')), /Incomplete: 1 of 3.*That was not confirmed/);
    answer = item(false);
    await m.press('Retry cleanup');
    assert.match(m.focused(), /still in the index/);
    answer = item(true);
    await m.press('Retry cleanup');
    assert.match(m.focused(), /gone from the index/);
    assert.match(textOf(m.tid('research-removal-w1')), /Incomplete: 2 of 3/);
    assert.ok(!m.button('Retry cleanup'));
  } finally { await m.close(); }
});

test('evidence is sent once, and kept in the form when it does not save', async () => {
  const sent = [];
  let fail = true;
  const m = await mount({
    list: async () => page([item(true)], { index_owed: 0 }),
    evidence: async (uid, text) => { sent.push([uid, text]); if (fail) throw Object.assign(new Error('Our sentence.'), { status: 503 }); return { item: item(true, text) }; },
  });
  const save = async () => { await act(async () => { await m.props(m.tag('FORM')[0]).onSubmit({ preventDefault() {} }); }); await m.settle(); };
  try {
    assert.ok(!m.tid('research-removals-owed'));
    await m.press('Add removal evidence');
    assert.equal(m.props(m.button('Record evidence')).disabled, true);
    await act(async () => { m.props(m.tag('TEXTAREA')[0]).onChange({ target: { value: 'They confirmed it.' } }); });
    await save();
    assert.match(textOf(m.tid('research-removal-w1')), /Our sentence\./);
    assert.equal(m.props(m.tag('TEXTAREA')[0]).value, 'They confirmed it.');
    fail = false;
    await save();
    assert.deepEqual(sent, Array(2).fill(['w1', 'They confirmed it.']));
    assert.match(textOf(m.tid('research-removal-w1')), /Complete: 3 of 3.*2026-12-02 by Reviewer.*They confirmed it\./);
    assert.ok(!m.button('Add removal evidence') && !m.tag('FORM').length);
  } finally { await m.close(); }
});

test('the list pages, switches to the completed ones, and tells an empty list from a failed read and a refusal', async () => {
  const asked = [];
  const m = await mount({ list: async (state, cursor) => { asked.push([state, cursor ?? null]); return state === 'complete' ? page([], { index_owed: 0 }) : page([item(false, null, cursor ? 'w0' : 'w1')], { next_cursor: cursor ? null : 'c' }); } });
  try {
    await m.press('Show older');
    assert.ok(m.tid('research-removal-w1') && m.tid('research-removal-w0'));
    await act(async () => { m.props(m.tag('INPUT')[0]).onChange({ target: { checked: true } }); }); await m.settle();
    assert.match(textOf(m.tid('research-removals-empty')), /No withdrawal is complete yet/);
    assert.deepEqual(asked, [['incomplete', null], ['incomplete', 'c'], ['complete', null]]);
  } finally { await m.close(); }
  const failed = await mount({ list: async () => { throw Object.assign(new Error('x'), { status: 503 }); } });
  try {
    assert.match(textOf(failed.tid('research-removals')), /not a claim that there are none/);
    assert.ok(!failed.tid('research-removals-empty'));
  } finally { await failed.close(); }
  const refused = await mount({ list: async () => { throw Object.assign(new Error('x'), { status: 403 }); } });
  try { assert.ok(!refused.tid('research-corrections')); } finally { await refused.close(); }
});
