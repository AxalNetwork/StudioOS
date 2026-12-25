/**
 * D10958 (#10958, board INC19E) — "Tell me where my case is" on the case tracker: the price after the press, the
 * read-out, Keep, Edit and Discard, a read-out the case has moved past, refused and failed runs, and Eadwyn off. Above
 * all: nothing here answers a request, approves a pack or moves the case. The API modules are stubbed; every case is
 * invented.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/case_eadwyn_10958.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { seedAssistModes, __resetAssistModeForTest } from '../src/hooks/useAssistMode.js';
import { aiBudgetApi } from '../src/lib/api/aiBudget.js';
import { railControlsApi } from '../src/lib/api/railControls.js';
import { railProposalsApi } from '../src/lib/api/railProposals.js';
import CaseTracker from '../src/pages/incorporate/CaseTracker.jsx';
import { CASE_EADWYN_PAGE, CASE_READOUT, READS, caseSpace, movedSince, proposalFrom, storedReadouts } from '../src/pages/incorporate/caseEadwynModel.js';

const h = React.createElement;
const VALUE = 'Your case is at Being prepared since 3 Nov 2026.';
const PRIOR = { stage: 'preparing', waiting_on: 'partner', held: false, open_total: 1, requests: [{ uid: 'r1' }] };
const CASE = (o = {}) => ({ case: { id: 5, uid: 'case-1', project_id: 7, company_id: null, stage: 'preparing', waiting_on: 'partner', held: false, filings: [], ...o } });
const REQUEST = { uid: 'r1', kind: 'answer', title: 'Proof of address', state: 'open', asked_by: 'partner', created_at: '2026-11-12 09:00:00' };
const row = (o = {}) => ({ uid: 's1', status: 'proposed', created_at: '2026-11-15 10:00:00', payload: { title: 'Where your case is', value: 'Stored words.', prior: PRIOR }, ...o });
const done = (data) => [{ event: 'done', data: { proposals: [], dropped: [], charged_microusd: null, ...data } }];
const refusal = (status, code, message) => Object.assign(new Error(message), { status, code });

let close = null;
async function mount(t, { stubs = {}, off = false, view = CASE(), requests = [REQUEST], unreadRequests = false } = {}) {
  await close?.(); t.mock.restoreAll();
  const calls = { quote: [], run: [], list: [], decide: [], wrote: [] };
  const answers = { quote: () => ({ quote: { uid: 'q1', model: 'synthetic', hold_microusd: 1200 } }),
    run: () => done({ proposals: [{ uid: 'p1', title: 'Where your case is', value: VALUE }], charged_microusd: 900 }), list: () => ({ proposals: [] }), decide: () => ({ ok: true }), ...stubs };
  for (const [api, name] of [[railControlsApi, 'quote'], [railControlsApi, 'run'], [railProposalsApi, 'list'], [railProposalsApi, 'decide']]) {
    t.mock.method(api, name, async (...a) => { calls[name].push(a); return answers[name](...a); });
  }
  t.mock.method(aiBudgetApi, 'mine', async () => ({ monthly_microusd: 5_000_000, month_spend_microusd: 1_000_000, month_reserved_microusd: 0 }));
  const client = { cases: { get: async () => view }, documents: { list: async () => ({ documents: [] }) }, ventureDocuments: async () => [],
    requests: { list: async () => { if (unreadRequests) throw new Error('x'); return { requests }; }, timeline: async () => ({ events: [] }), answer: async (...a) => { calls.wrote.push(a); } } };
  const restore = installDocument();
  __resetAssistModeForTest();
  if (off) seedAssistModes({ build: false });
  const el = document.createElement('div'); document.body.appendChild(el);
  const root = createRoot(el);
  const settle = () => act(async () => { for (let i = 0; i < 6; i += 1) await new Promise((r) => setImmediate(r)); });
  await act(async () => { root.render(h(MemoryRouter, null, h(CaseTracker, { caseUid: 'case-1', projectId: 7, client }))); }); await settle();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const pr = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const by = (id) => walk(document.body).find((n) => pr(n)['data-testid'] === id);
  const txt = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(txt).join(' ') : n.textContent || '');
  const shut = async () => { if (close !== shut) return; close = null; await act(async () => root.unmount()); restore(); __resetAssistModeForTest(); };
  close = shut; t.after(shut);
  const fire = async (id, name, event) => { const n = by(id); assert.ok(n, `missing ${id}`); await act(async () => { await pr(n)[name]?.(event); }); await settle(); };
  return { calls, has: (id) => !!by(id), text: (id) => txt(id ? by(id) : document.body).replace(/\s+/g, ' ').trim(),
    click: (id) => fire(id, 'onClick', { preventDefault() {} }), change: (id, value) => fire(id, 'onChange', { target: { value } }) };
}

test('nothing is asked until the press, nothing runs until the price is accepted, and Keep writes only the note', async (t) => {
  const p = await mount(t);
  assert.deepEqual([p.calls.quote.length, p.calls.run.length], [0, 0]);
  assert.equal(p.text('case-eadwyn-reads'), READS);
  assert.deepEqual(p.calls.list[0][0], { option: `control:${CASE_READOUT.key}`, page: CASE_EADWYN_PAGE, record: 'formation_cases:5' });
  await p.click('button-case-eadwyn');
  assert.deepEqual(p.calls.quote[0][0], { page: CASE_EADWYN_PAGE, control: 'read:formation_case', space: { scope: 'project', id: 7 }, record: 5 });
  assert.match(p.text('eadwyn-run-confirm'), /up to \$0\.0012/);
  assert.equal(p.calls.run.length, 0);
  await p.click('button-eadwyn-run');
  assert.deepEqual(p.calls.run[0][0], { page: CASE_EADWYN_PAGE, control: 'read:formation_case', quote: 'q1', space: { scope: 'project', id: 7 } });
  assert.equal(p.text('case-eadwyn-readout'), VALUE);
  assert.match(p.text('eadwyn-proposal'), /From the case step, who has it and your open requests/);
  await p.click('button-eadwyn-keep');
  assert.deepEqual(p.calls.decide[0].slice(0, 2), ['p1', 'accept']);
  assert.match(p.text('case-eadwyn-kept'), new RegExp(VALUE));
  assert.deepEqual(p.calls.wrote, []);
});

test('Edit keeps the founder\u2019s own words; Discard keeps nothing; a decision that fails changes nothing', async (t) => {
  const stubs = { list: () => ({ proposals: [row()] }) };
  let p = await mount(t, { stubs });
  await p.click('button-eadwyn-edit');
  await p.change('case-eadwyn-text', '  My words.  ');
  await p.click('button-case-eadwyn-save');
  assert.deepEqual(p.calls.decide[0], ['s1', 'edit', { title: 'Where your case is', value: 'My words.' }]);
  assert.match(p.text('case-eadwyn-kept'), /My words\./);
  p = await mount(t, { stubs });
  await p.click('button-eadwyn-discard');
  assert.deepEqual([p.has('eadwyn-proposal'), p.has('case-eadwyn-kept')], [false, false]);
  p = await mount(t, { stubs: { ...stubs, decide: () => { throw new Error('Already decided.'); } } });
  await p.click('button-eadwyn-keep');
  assert.match(p.text('eadwyn-proposal'), /Already decided\./);
  await p.click('button-eadwyn-edit'); await p.click('button-case-eadwyn-save');
  assert.match(p.text('case-eadwyn-editor'), /Already decided\./);
  assert.deepEqual(p.calls.wrote, []);
});

test('a refused price and a failed run say so, keep the tracker, and offer no read-out', async (t) => {
  const cases = [
    [{ quote: () => { throw refusal(409, 'evidence_short', 'This case has no recorded payment yet. Nothing ran; nothing was charged.'); } }, false, /Nothing to read out yet .*nothing was charged/],
    [{ quote: () => { throw refusal(403, 'assist_off', 'x'); } }, false, /Eadwyn is off on this page .*nothing was charged/],
    [{ quote: () => { throw refusal(404, 'record_not_found', 'That record is not in this company or project.'); } }, false, /Nothing ran That record is not/],
    [{ run: () => done({ dropped: [{ why: 'record_changed' }], charged_microusd: 900 }) }, true, /Your case changed while Eadwyn read it.*The run was charged\./],
    [{ run: () => done({ dropped: [{ why: 'unreadable_answer' }] }) }, true, /said something the case does not record, so it was not kept\. The case above is current\.$/],
  ];
  for (const [stubs, runs, says] of cases) {
    const p = await mount(t, { stubs });
    await p.click('button-case-eadwyn');
    if (runs) await p.click('button-eadwyn-run');
    assert.match(p.text('case-eadwyn-answer'), says);
    assert.deepEqual([p.has('eadwyn-proposal'), p.has('tracker-top'), p.has('tracker-needs'), p.calls.decide.length], [false, true, true, 0]);
  }
  const p = await mount(t, { stubs: { run: () => done({ refusal: { status: 503, code: 'model_unavailable', message: 'x' } }) } });
  await p.click('button-case-eadwyn'); await p.click('button-eadwyn-run');
  assert.equal(p.has('eadwyn-proposal'), false);
  assert.doesNotMatch(p.text('case-eadwyn'), /Being prepared since/);
});

test('a read-out the case has moved past says so; requests that could not be read are not compared', async (t) => {
  const stubs = { list: () => ({ proposals: [row(), row({ uid: 's0', status: 'accepted' })] }) };
  assert.equal((await mount(t, { stubs })).has('case-eadwyn-moved'), false);
  for (const o of [{ view: CASE({ stage: 'ready_to_file' }) }, { view: CASE({ held: true }) }, { view: CASE({ waiting_on: 'registry' }) }, { requests: [] }, { requests: [{ ...REQUEST, uid: 'r2' }] }]) {
    assert.match((await mount(t, { stubs, ...o })).text('case-eadwyn-moved'), /changed since this was written on 15 Nov 2026\. The case on this page is current\./);
  }
  assert.equal((await mount(t, { stubs, unreadRequests: true })).has('case-eadwyn-moved'), false);
  const p = await mount(t, { stubs: { list: () => ({ proposals: [row({ status: 'accepted' })] }) }, requests: [] });
  assert.equal(p.has('case-eadwyn-moved'), true, 'a kept note too');
});

test('Eadwyn off: no control, and a waiting read-out can still be decided', async (t) => {
  let p = await mount(t, { off: true });
  assert.equal(p.has('case-eadwyn'), false);
  p = await mount(t, { off: true, stubs: { list: () => ({ proposals: [row()] }) } });
  assert.deepEqual([p.has('button-case-eadwyn'), p.has('eadwyn-proposal')], [false, true]);
  await p.click('button-eadwyn-discard');
  assert.equal(p.has('case-eadwyn'), false);
});

test('saved read-outs that cannot be read say so, and never read as none', async (t) => {
  const p = await mount(t, { stubs: { list: () => { throw new Error('x'); } } });
  assert.match(p.text('case-eadwyn'), /saved read-outs for this case/);
});

test('without an id or a space the control is not drawn', async (t) => {
  for (const o of [{ id: undefined }, { project_id: null }]) assert.equal((await mount(t, { view: CASE(o) })).has('case-eadwyn'), false);
  assert.deepEqual(caseSpace({ project_id: null, company_id: 9 }), { scope: 'company', id: 9 });
  assert.deepEqual(caseSpace({ project_id: 7, company_id: 9 }), { scope: 'project', id: 7 }, 'the Worker reads a venture\u2019s case in the venture');
  assert.equal(caseSpace(null), null);
});

test('the model: stored rows, comparisons and an unfinished run', () => {
  const edited = row({ uid: 'e', status: 'edited', decided_payload: { title: 'T', value: 'Mine.' } });
  assert.equal(storedReadouts([edited, row({ uid: 'k', status: 'accepted' })]).kept.value, 'Mine.');
  assert.deepEqual(storedReadouts([row({ status: 'discarded' }), { status: 'proposed', uid: 'x', payload: { value: 4 } }, null]), { waiting: null, kept: null });
  assert.deepEqual(storedReadouts(null), { waiting: null, kept: null });
  assert.equal(movedSince(PRIOR, CASE().case, ['r1', 'r2']), true, 'a request asked since');
  assert.equal(storedReadouts([row({ status: 'accepted' })]).waiting, null, 'a decided read-out is not waiting');
  assert.equal(movedSince(null, CASE().case, []), false);
  assert.throws(() => proposalFrom([]), /did not finish/);
});

test('the panel imports nothing that writes to a case', () => {
  for (const f of ['CaseEadwyn.jsx', 'caseEadwynModel.js']) {
    assert.doesNotMatch(readFileSync(new URL(`../src/pages/incorporate/${f}`, import.meta.url), 'utf8'), /formationCases|formationRequests|formationCaseDocuments|from '[^']*lib\/api'/);
  }
});
