/**
 * D10613 (#10613, canvas RST-36 to RST-46) — the decision packet's words and its page's rules. The shapes copy what
 * `research_packets.ts` answers; the browser flow is `tests/visual/research_packet_10613.spec.mjs`. Everything is made up.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { readFileSync } from 'node:fs';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import AskedToReview from '../src/pages/research/packet/PacketsNamingMe.jsx';
import { researchPacketsApi } from '../src/lib/api/researchPackets.js';
import { researchStudyReviewsApi } from '../src/lib/api/researchStudyReviews.js';
import { REASON_MAX, bodyOf, changedWords, decisionLine, formOf, lockOf, namingView, namingWords, packetView, previewOf, receiptCode, stageRows, stamp, timeOf, workWords } from '../src/pages/research/packet/packetRead.js';
import { installDocument } from './_contracts_dom.mjs';

const SERVICE = readFileSync(new URL('../../cloudflare-worker/src/services/researchPackets.ts', import.meta.url), 'utf8');
const refusal = (status, code, data = {}) => Object.assign(new Error('refused'), { status, code, data });
const none = { state: 'not_recorded' };
const STAGES = { work: { state: 'done', at: '2026-12-12 16:20:00', version: 4 }, verdict: { state: 'not_yet' }, buyer_acceptance: none, payment: none, investment_decision: none };
const PACKET = { uid: 'p1', as: 'reviewer', producer_name: 'Analyst P', reviewer_name: 'Reviewer R', stages: STAGES,
  version: { version: 4, frozen_at: '2026-12-12 16:20:00', report_version: 1, title: 'Sample shortlist', purpose: 'Choose', question: 'Which five?', recipient_name: 'Founder A', rubric: ['Fits', 'Dated'] },
  items: [{ key: 'a', kind: 'evidence', title: 'Fund A', body: 'Leads', source_label: 'Site', source_date: '2026-12-09', gap: null }], earlier_versions: [], decision: null, history: [],
  work: { minutes: null, versions_without: 1 }, locked: null, next_owners: [{ user_id: 1, name: 'Analyst P' }] };
const RECEIPT = { receipt_uid: 'abcdef0123456789', kind: 'accept', version: 4, reviewer_name: 'Reviewer R', item: null, reason: null, next_owner_name: null, rubric_met: [], recorded_at: '2026-12-14 09:12:00', reopened: null };

test('five records: only work and the verdict can be "not yet"; the three with no store are Not recorded', () => {
  assert.deepEqual(stageRows(STAGES).map((s) => [s.key, s.state, s.words]), [['work', 'done', 'Done 12 Dec 2026 · version 4'], ['verdict', 'not_yet', 'No verdict yet'],
    ['buyer_acceptance', 'not_recorded', undefined], ['payment', 'not_recorded', undefined], ['investment_decision', 'not_recorded', undefined]]);
  assert.deepEqual(stageRows({ ...STAGES, verdict: { state: 'decline', at: '2026-12-14 09:12:00', version: 4 } })[1], { key: 'verdict', name: 'Reviewer verdict', state: 'stopped', words: 'Declined version 4 · 14 Dec 2026' });
  // A stage the answer leaves out is not claimed either way.
  assert.ok(stageRows(undefined).every((s) => s.state === 'not_recorded'));
});

test('a failed read, lost access and a replaced reviewer are three readings, and a broken answer is Unavailable', () => {
  assert.equal(packetView({ status: 'failed', error: refusal(500) }).state, 'unavailable');
  assert.equal(packetView({ status: 'failed', error: refusal(404, 'packet_not_found') }).state, 'gone');
  assert.deepEqual(packetView({ status: 'failed', error: refusal(409, 'packet_reassigned', { reviewer_name: 'S', reassigned_at: 'x' }) }), { state: 'reassigned', to: 'S', at: 'x' });
  for (const over of [{ version: null }, { stages: null }, { items: null }]) assert.equal(packetView({ status: 'ok', value: { ...PACKET, ...over } }).state, 'unavailable');
  assert.equal(packetView({ status: 'ok', value: PACKET }).state, 'value');
  assert.deepEqual([namingView({ status: 'ok', value: { packets: [] } }).state, namingView({ status: 'failed' }).state, namingView({ status: 'ok', value: {} }).state], ['none', 'unavailable', 'unavailable']);
});

test('time, dates and receipts never invent a value', () => {
  assert.equal(workWords({ minutes: 380, versions_without: 0 }), '6 h 20 min');
  assert.equal(workWords({ minutes: 120, versions_without: 1 }), '2 h, with no time recorded on 1 version');
  assert.equal(workWords({ minutes: 0, versions_without: 0 }), '0 min');
  assert.equal(workWords({ minutes: null, versions_without: 2 }), null);
  assert.equal(stamp('2026-12-12 16:20:00'), '12 Dec 2026, 16:20 UTC');
  assert.equal(stamp(null), 'date not recorded');
  assert.equal(receiptCode('abcdef0123456789'), 'RCPT-ABCDEF01');
  assert.equal(decisionLine({ kind: 'return', version: 3 }), 'Returned one item on version 3');
  assert.equal(changedWords(['source_date', 'gap']), 'source date, gap');
});

test('a missing recipient locks only the acceptance; an archived study and a support session lock everything', () => {
  assert.equal(lockOf(PACKET), null);
  assert.equal(lockOf({ ...PACKET, locked: 'recipient_not_recorded' }).all, false);
  for (const locked of ['project_archived', 'support_read_only']) assert.equal(lockOf({ ...PACKET, locked }).all, true);
  assert.match(namingWords({ state: 'ok', people: [] }), /no other founder/);
  assert.match(namingWords({ state: 'no_venture', people: [] }), /Link this study/);
  assert.equal(namingWords({ state: 'ok', people: [{}] }), null);
});

test('the preview holds the fields the Worker freezes, and no others', () => {
  const draft = { report_version: 1, summary: 'S', next_action: null, work_minutes: 30, items: [{ key: 'a', kind: 'evidence', title: 'Fund A', body: 'WHY_MARK', source_label: 'Site', source_date: '2026-12-09', gap: 'Size', owner_user_id: null, due_on: null },
    { key: 'q', kind: 'question', title: null, body: 'OPEN_MARK', owner_user_id: 4, due_on: null }] };
  const form = formOf(draft);
  assert.deepEqual([form.work_minutes, form.next_action, form.items[0].due_on, form.items[1].owner_user_id], ['30', '', '', 4]);
  const preview = previewOf({ title: 'T', purpose: 'P', question: 'Q', notes: 'NOTE_MARK' }, form);
  assert.deepEqual(preview, { title: 'T', purpose: 'P', question: 'Q', summary: 'S', next_action: null, entries: [{ title: 'Fund A', source_label: 'Site', source_date: '2026-12-09' }], gaps: [{ title: 'Fund A', gap: 'Size' }] });
  const body = /export function renditionOf[\s\S]*?\n}/.exec(SERVICE)[0];
  for (const key of Object.keys(preview)) assert.match(body, new RegExp(`\\b${key}:`), key);
  assert.match(body, /entries: evidence\.map\(\(i\) => \(\{ title: i\.title, source_label: i\.source_label, source_date: i\.source_date \}\)\)/);
  assert.match(SERVICE, new RegExp(`reason: ${REASON_MAX}\\b`));
  assert.equal(bodyOf(form).work_minutes, 30);
  assert.equal(bodyOf({ ...form, work_minutes: ' ' }).work_minutes, null);
  assert.equal(bodyOf({ ...form, work_minutes: 'two' }).work_minutes, 'two');
});

async function mount(t, path, { packet = () => PACKET, decide, summary } = {}) {
  const calls = { packet: 0, decide: [] };
  t.mock.method(researchPacketsApi, 'packet', async () => { calls.packet += 1; return packet(calls.packet); });
  t.mock.method(researchPacketsApi, 'naming', async () => ({ packets: [{ uid: 'p1', title: 'Sample shortlist', version: 4, frozen_at: '2026-12-12 16:20:00', producer_name: 'Analyst P', as: 'reviewer', verdict: null }] }));
  t.mock.method(researchPacketsApi, 'recipientSummary', async () => summary());
  t.mock.method(researchPacketsApi, 'decide', async (_, body) => { calls.decide.push(body); return decide(calls.decide.length); });
  t.mock.method(researchStudyReviewsApi, 'shared', async () => ({ reviews: [] }));
  const restore = installDocument('', { focus: true });
  const old = globalThis.matchMedia;
  globalThis.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  const settle = async () => { for (let i = 0; i < 6; i += 1) await act(async () => { await new Promise((r) => setImmediate(r)); }); };
  await act(async () => { root.render(React.createElement(MemoryRouter, { initialEntries: [path] }, React.createElement(Routes, null, React.createElement(Route, { path: '/research/reviews', element: React.createElement(AskedToReview) })))); });
  await settle();
  t.after(async () => { await act(async () => root.unmount()); globalThis.matchMedia = old; restore(); });
  const nodes = () => { const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)]; return walk(document.body); };
  const propsOf = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1];
  const textOf = (n) => (!n ? '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
  const byTid = (id) => nodes().find((n) => propsOf(n)?.['data-testid'] === id) || null;
  const press = async (id) => { const n = byTid(id); assert.ok(n, id); await act(async () => { propsOf(n).onClick({ preventDefault() {}, currentTarget: n }); }); await settle(); };
  return { calls, press, byTid, propsOf, text: (id) => textOf(byTid(id)), all: () => textOf(document.body) };
}

test('Asked to review lists the packets that name me under the report versions', async (t) => {
  const p = await mount(t, '/research/reviews');
  assert.ok(p.byTid('study-review-list'));
  assert.match(p.text('packet-row-p1'), /Sample shortlist.*Version 4.*You are the reviewer · Waiting for your decision/);
});

test('a send with no answer keeps its request id for Send again; the same press twice sends once', async (t) => {
  let release;
  const p = await mount(t, '/research/reviews?packet=p1', { decide: (n) => { if (n === 1) throw new Error('network'); if (n === 2) throw refusal(503); return new Promise((r) => { release = () => r({ replay: false, decision: RECEIPT }); }); } });
  await p.press('packet-accept');
  assert.ok(p.byTid('packet-lost'));
  await p.press('packet-send-again');
  await p.press('packet-send-again');
  await p.press('packet-accept'); // still sending: ignored
  assert.equal(p.calls.decide.length, 3);
  assert.equal(new Set(p.calls.decide.map((b) => b.request_id)).size, 1);
  assert.match(p.calls.decide[0].request_id, /^[a-f0-9]{32}$/);
  release(); await act(async () => { await new Promise((r) => setImmediate(r)); });
  assert.match(p.text('packet-receipt'), /Accepted version 4.*RCPT-ABCDEF01/);
  assert.equal(p.byTid('packet-replay'), null);
  assert.match(p.text('packet-stage-verdict'), /Accepted version 4/);
});

test('two presses before the page redraws send one decision', async (t) => {
  const p = await mount(t, '/research/reviews?packet=p1', { decide: () => ({ replay: false, decision: RECEIPT }) });
  const accept = p.byTid('packet-accept');
  await act(async () => { p.propsOf(accept).onClick({}); p.propsOf(accept).onClick({}); await new Promise((r) => setImmediate(r)); });
  assert.equal(p.calls.decide.length, 1);
});

test('changed words are another request, not a replay of the first', async (t) => {
  const p = await mount(t, '/research/reviews?packet=p1', { decide: () => { throw new Error('network'); } });
  await p.press('packet-accept');
  await act(async () => { p.propsOf(p.byTid('packet-rubric-0')).onChange({}); });
  await p.press('packet-accept');
  assert.deepEqual(p.calls.decide.map((b) => b.rubric_met), [[], [0]]);
  assert.notEqual(p.calls.decide[0].request_id, p.calls.decide[1].request_id);
});

test('a decision someone already recorded is shown with its receipt; a stale one is not applied', async (t) => {
  const p = await mount(t, '/research/reviews?packet=p1', { decide: (n) => { throw n === 1 ? refusal(409, 'packet_version_stale', { latest_version: 5 }) : refusal(409, 'already_decided', { decision: RECEIPT }); } });
  await p.press('packet-accept');
  assert.match(p.text('packet-stale'), /Version 5 is newer/);
  assert.equal(p.byTid('packet-receipt'), null);
  await p.press('packet-accept');
  assert.match(p.text('packet-replay'), /already recorded/);
});

test('the recipient’s page offers no decision, and a summary that cannot be read is Unavailable', async (t) => {
  const mine = { uid: 'p1', as: 'recipient', producer_name: 'Analyst P', reviewer_name: 'Reviewer R', stages: STAGES, version: { version: 4, frozen_at: '2026-12-12 16:20:00', title: 'Sample shortlist', purpose: 'Choose' } };
  const p = await mount(t, '/research/reviews?packet=p1', { packet: () => mine, summary: () => { throw refusal(503, 'packet_unreadable'); } });
  assert.equal(p.byTid('packet-accept'), null);
  assert.match(p.text('packet-not-reviewer'), /Only Reviewer R can decide/);
  assert.match(p.text('packet-summary-unavailable'), /not a sign it is empty/);
});

test('the reviewer\'s minutes go with the decision when written, and nothing goes when blank (D10615)', async (t) => {
  assert.deepEqual([timeOf(''), timeOf('  '), timeOf(' 25 '), timeOf('0')], [{}, {}, { review_minutes: 25 }, { review_minutes: 0 }]);
  assert.deepEqual([timeOf('half an hour'), timeOf('-5'), timeOf('1.5')], [{ review_minutes: 'half an hour' }, { review_minutes: '-5' }, { review_minutes: '1.5' }], 'sent as written, so the Worker refuses it');
  const p = await mount(t, '/research/reviews?packet=p1', { decide: () => { throw refusal(400, 'review_minutes_invalid'); } });
  await p.press('packet-accept');
  await act(async () => { p.propsOf(p.byTid('packet-minutes')).onChange({ target: { value: '25' } }); });
  await p.press('packet-accept');
  assert.deepEqual(p.calls.decide.map((b) => b.review_minutes), [undefined, 25]);
  assert.equal('review_minutes' in p.calls.decide[0], false);
});
