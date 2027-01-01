/**
 * D6885 (#6885, canvas D6294 DDL20 to DDL26) — Eadwyn on a diligence case and on the subject's own requests.
 *
 *   - the rules: which stored run stands, where a summary line sits (read from the records it cites), sources in
 *     words, a draft gone out of date, the memo's limit, a viewer's own sections, and where the rail's Review leads;
 *   - the cards, mounted: nothing runs or is sent on mount; Send is the member's click and goes once; a memo draft
 *     never replaces words already there and saves nothing; an untouched case says Not recorded, never Green, and
 *     runs nothing; an observer sees only the summary; a reviewer sees only their section, and the verdict note
 *     only once the NDA is on file; a failed read is not "none"; a failed run leaves what stood;
 *   - the subject's Help me answer: the request alone is named, files can be left out, nothing is sent by using it.
 *
 * Every call is stubbed. Every name and id is invented.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/dd_eadwyn_6885.test.mjs
 */
import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { CaseSummary, MemoDraft, MemoDraftsCard, MySections, RequestDrafts, useMemoDrafts } from '../src/pages/duediligence/DdEadwyn.jsx';
import DdHelpAnswer from '../src/pages/duediligence/DdHelpAnswer.jsx';
import DueDiligenceRequestsPage from '../src/pages/DueDiligenceRequestsPage.jsx';
import WorkerRail from '../src/ui/WorkerRail.jsx';
import { ComposeDialog, VerdictDialog } from '../src/pages/duediligence/DdCaseDialogs.jsx';
import { railProposalsApi } from '../src/lib/api/railProposals.js';
import { pageKeyFor } from '../src/lib/railPages.js';
import { oncePerRun, watchRailProposals } from '../src/ui/railShell.js';
import {
  ANSWER, DD_RAIL, MEMO, REQUESTS, SECTION, SUMMARY, answerOf, intoMemo, mySections, railProposalsChanged, requestDraft, runOutcome, sourceView, standing, summaryGroups, untouched,
} from '../src/pages/duediligence/ddEadwynModel.js';

const h = React.createElement;
const UID = 'case7f3a00000021c9';
const DATA = (over = {}) => ({
  case: { uid: UID, status: 'in_review', scoped: false, ...(over.case || {}) },
  allowed: { requests: true, memo_read: true, decide: true, verdict: { 11: true, 12: true }, ...(over.allowed || {}) },
  sections: [{ id: 11, title: 'Financial health', blocking: 1, status: 'in_review' }, { id: 12, title: 'Reputation', blocking: 0, status: 'completed', verdict: 'pass' }],
  checklist: [{ id: 501, section_id: 11, title: 'Bank statements', status: 'pending' }, { id: 502, section_id: 11, title: 'Runway', status: 'pass' }],
  flags: [{ kind: 'finding', id: 90, section_id: 11, severity: 'high', title: 'Runway is short', state: 'open' }, { kind: 'finding', id: 91, section_id: 12, severity: 'high', title: 'Old story', state: 'open' }],
  requests: [{ id: 5, title: 'Board minutes', state: 'reviewed' }], reviewers: [], ...(over.top || {}),
});
const row = (uid, text, sources, extra = {}) => ({ ...(uid ? { uid } : {}), text, citations: sources.map((source) => ({ source })), ...extra });
const stored = (uid, option, payload, extra = {}) => ({ uid, rail_option: option, status: 'proposed', usage_log_id: 1, created_at: '2026-12-10 09:00:00', payload, ...extra });

// ------------------------------------------------------------------ the rules

test('the newest waiting run stands, then the last one kept; a card reads only its own section or request', () => {
  const list = [stored('a', SUMMARY, row(null, 'old', ['item:501'])), stored('b', SUMMARY, row(null, 'new', ['item:501']), { usage_log_id: 2, created_at: '2026-12-11 09:00:00' }), stored('c', MEMO, { text: 'm' })];
  const s = standing(list, SUMMARY);
  assert.deepEqual([s.state, s.rows.map((r) => r.uid), s.older], ['open', ['b'], ['a']]);
  const kept = standing(list.map((p) => ({ ...p, status: p.uid === 'a' ? 'edited' : 'discarded', decided_payload: { text: 'mine' }, decided_at: 'd' })), SUMMARY);
  assert.deepEqual([kept.state, kept.rows[0].text], ['kept', 'mine']);
  assert.equal(standing(list, SECTION).state, 'none');
  const mine = [stored('x', SECTION, { text: 't', section_id: 11, mode: 'summary' }), stored('y', SECTION, { text: 'v', section_id: 11, mode: 'verdict_note' })];
  assert.deepEqual(standing(mine, SECTION, { section_id: 11, mode: 'verdict_note' }).rows.map((r) => r.uid), ['y']);
  assert.equal(standing(mine, SECTION, { section_id: 12, mode: 'summary' }).state, 'none');
  assert.equal(standing([stored('z', SUMMARY, { text: 't', section_id: 11 })], SUMMARY, { section_id: '' }).state, 'none', 'a section reading is not the case summary');
});

test('where a line sits is read from the records it cites, by the page\'s own Proceed rule', () => {
  const g = summaryGroups([row(1, 'a', ['flag:90']), row(2, 'b', ['item:502', 'section:12']), row(3, 'c', ['item:501']), row(4, 'd', ['flag:91']), row(5, 'e', ['request:5']), row(6, 'f', ['item:502', 'item:501'])], DATA());
  assert.deepEqual(g.map((x) => [x.key, x.rows.map((r) => r.text)]), [['worked', ['b', 'e']], ['open', ['c', 'd', 'f']], ['blocks', ['a']]]);
  assert.deepEqual(sourceView('item:501', DATA()), { text: 'Checklist · Bank statements', tab: 'checklist' });
  assert.equal(sourceView('item:999', DATA()).text, 'A record no longer on this case');
});

test('drafts: out of date when the item was settled; into the memo without losing words or passing the limit', () => {
  const d = requestDraft(row('r', 'Please share.', ['item:501']), DATA());
  assert.deepEqual([d.title, d.sectionId, d.stale], ['Bank statements', '11', null]);
  assert.match(requestDraft(row('r', 'x', ['item:502']), DATA()).stale, /marked Pass after this draft was made\. Nothing was sent/);
  assert.match(requestDraft(row('r', 'x', ['item:9']), DATA()).stale, /no longer on this case/);
  assert.deepEqual(intoMemo('', 'New'), { text: 'New' }); assert.deepEqual(intoMemo('Mine\n', 'New'), { text: 'Mine\n\nNew' });
  assert.match(intoMemo('a'.repeat(7999), 'New').error, /8,004 characters.*8,000/);
});

test('what a run answered, each said as itself; money refusals offer Add tokens', () => {
  assert.equal(runOutcome({ proposals: [{ uid: 'a', text: 't' }] }).rows.length, 1);
  assert.deepEqual(runOutcome({ proposals: [], reason: 'nothing_to_summarise' }), { empty: true });
  assert.ok(runOutcome({ proposals: [], refusal: { code: 'spend_limit', message: 'Over your limit.' } }).note.link);
  assert.deepEqual(runOutcome({ proposals: [], refusal: { code: 'assist_off', message: 'Off here.' } }).note, { text: 'Off here.', link: null });
  assert.match(runOutcome({ proposals: [], dropped: [{ why: 'record_changed' }] }).note.text, /case changed/);
  assert.match(runOutcome({ proposals: [], reason: 'no_pending_items' }).note.text, /nothing to ask for/);
});

test('an untouched case, a viewer\'s own sections, the answer\'s files once each, and the rail\'s one row a run', () => {
  const bare = DATA({ top: { sections: [{ id: 11, title: 'F', status: 'pending' }], checklist: [{ id: 1, status: 'pending' }], flags: [], requests: [] } });
  assert.equal(untouched(bare), true); assert.equal(untouched(DATA()), false);
  assert.equal(untouched({ ...bare, flags: DATA().flags }), false, 'a flag is something to summarise');
  assert.equal(untouched({ ...bare, checklist: [{ id: 1, status: 'pass' }] }), false);
  const scoped = DATA({ case: { scoped: true }, top: { reviewers: [{ user_id: 9, section_id: 11, role: 'observer' }, { user_id: 8, section_id: 12, role: 'reviewer', nda_signed_at: 'x' }] } });
  assert.deepEqual(mySections(scoped, 9).map((s) => [s.id, s.observer, s.nda]), [[11, true, false]]);
  assert.deepEqual(mySections(DATA({ top: { reviewers: scoped.reviewers } }), 9), [], 'the deal team has no section cards');
  const a = answerOf([{ text: 'A', citations: [{ source: 'request:1' }, { source: 'passage:0', file_uid: 'f', file_name: 'F.pdf', passage: 'p' }] }, { text: 'B', citations: [{ source: 'passage:0', file_uid: 'f' }] }]);
  assert.deepEqual(a, { note: 'A\n\nB', files: [{ uid: 'f', name: 'F.pdf', passage: 'p' }] });
  assert.deepEqual(oncePerRun([{ uid: 1, rail_option: 'o', record_ref: 'r', usage_log_id: 1 }, { uid: 2, rail_option: 'o', record_ref: 'r', usage_log_id: 1 }, { uid: 3, rail_option: 'o', record_ref: 'q', usage_log_id: 1 }, { uid: 4 }, { uid: 5 }]).map((p) => p.uid), [1, 3, 4, 5]);
  const at = (p, path) => DD_RAIL.href({ record_ref: `dd_case:${UID}`, rail_option: p }, path);
  assert.equal(at(REQUESTS, '/due-diligence'), `/due-diligence/${UID}/requests`);
  assert.equal(at(MEMO, '/admin/due-diligence/x'), `/admin/due-diligence/${UID}/sign-off`);
  assert.equal(DD_RAIL.href({ record_ref: 'dd_request:1', rail_option: ANSWER }, '/due-diligence'), '/due-diligence');
});

// ------------------------------------------------------------------ mounted

const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
const words = (root) => walk(root).map((n) => (n.nodeType === 3 ? (n.nodeValue ?? n.textContent ?? '') : (n.childNodes.length ? '' : n.textContent || ''))).join(' ').replace(/\s+/g, ' ');

function stub({ list = [], run = async () => ({ proposals: [] }), decide = async () => ({}) } = {}) {
  const calls = [];
  return { calls, did: (n) => calls.filter(([k]) => k === n).map(([, ...a]) => a),
    list: async (...a) => { calls.push(['list', ...a]); return typeof list === 'function' ? list(...a) : { proposals: list }; },
    run: async (...a) => { calls.push(['run', ...a]); return run(...a); }, decide: async (...a) => { calls.push(['decide', ...a]); return decide(...a); } };
}
async function mount(element) {
  const undo = installDocument();
  // The rail hears a page's news as a window event, so this window delivers them.
  const bus = new EventTarget();
  for (const k of ['addEventListener', 'removeEventListener', 'dispatchEvent']) globalThis[k] = bus[k].bind(bus);
  const restore = () => { undo(); delete globalThis.dispatchEvent; };
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  // Microtasks only: every stub resolves at once.
  const settle = () => act(async () => { for (let i = 0; i < 25; i += 1) await Promise.resolve(); });
  const all = () => walk(container);
  const byId = (id) => all().find((n) => props(n)['data-testid'] === id);
  const button = (label) => all().find((n) => n.tagName?.toLowerCase() === 'button' && (props(n)['aria-label'] || words(n)).trim() === label);
  const press = async (n, what) => { assert.ok(n, `${what} is not drawn: ${words(container)}`); await act(async () => { props(n).onClick({ preventDefault() {} }); }); await settle(); };
  await act(async () => { root.render(h(MemoryRouter, null, element)); }); await settle();
  return { byId, button, settle, text: () => words(container), tap: (id) => press(byId(id), id), press: (l) => press(button(l), l),
    type: (id, value) => act(async () => { props(byId(id)).onChange({ target: { value } }); }), submit: async (id) => { await act(async () => { props(byId(id)).onSubmit({ preventDefault() {} }); }); await settle(); },
    done: async () => { await act(async () => root.unmount()); restore(); } };
}
const LINES = [stored('s1', SUMMARY, row(null, 'Runway is short and open.', ['flag:90'])), stored('s2', SUMMARY, row(null, 'Statements are pending.', ['item:501']))];

test('the summary: nothing runs on mount; each line links its source; Keep keeps every line and changes no case record', async () => {
  const api = stub({ list: LINES }); const m = await mount(h(CaseSummary, { uid: UID, data: DATA(), base: '/due-diligence', api }));
  try {
    assert.deepEqual(api.calls, [['list', SUMMARY, `dd_case:${UID}`]]);
    assert.match(m.text(), /Proposal · not saved/); assert.match(m.text(), /Open Statements are pending\. Checklist · Bank statements/); assert.match(m.text(), /Blocks Proceed Runway is short/);
    let told = 0; const stop = watchRailProposals(() => { told += 1; });
    await m.tap('dd-eadwyn-summary-keep'); stop();
    assert.equal(told, 1, 'the rail is told');
    railProposalsChanged(); assert.equal(told, 1, 'a rail that is gone is not');
    assert.deepEqual(api.did('decide').map(([u, d]) => [u, d]).sort(), [['s1', 'accept'], ['s2', 'accept']]);
    assert.match(m.text(), /Kept · only you see it/);
  } finally { await m.done(); }
});

test('a fresh run replaces what waited; a run that failed leaves it in place and says why', async () => {
  let answer = async () => { throw Object.assign(new Error('x'), { data: { detail: 'Diligence records are unavailable right now.' } }); };
  const api = stub({ list: LINES, run: (...a) => answer(...a) }); const m = await mount(h(CaseSummary, { uid: UID, data: DATA(), base: '/due-diligence', api }));
  try {
    await m.tap('dd-eadwyn-summary-run');
    assert.match(m.text(), /unavailable right now/); assert.match(m.text(), /Runway is short/); assert.equal(api.did('decide').length, 0);
    answer = async () => ({ proposals: [{ uid: 'n1', ...row(null, 'Fresh line.', ['item:501']) }] });
    await m.tap('dd-eadwyn-summary-run');
    assert.deepEqual(api.did('run')[1], [SUMMARY, { case_uid: UID }]);
    assert.match(m.text(), /Fresh line/); assert.doesNotMatch(m.text(), /Runway is short/);
    assert.deepEqual(api.did('decide').sort(), [['s1', 'discard'], ['s2', 'discard']]);
  } finally { await m.done(); }
});

test('an untouched case says Nothing to summarise yet and risk Not recorded, never Green, and runs nothing', async () => {
  const bare = DATA({ top: { sections: [{ id: 11, title: 'F', status: 'pending' }], checklist: [], flags: [], requests: [] } });
  const api = stub(); const m = await mount(h(CaseSummary, { uid: UID, data: bare, base: '/due-diligence', api }));
  try {
    assert.match(m.text(), /Nothing to summarise yet.*Risk: Not recorded/); assert.doesNotMatch(m.text(), /Green/);
    assert.equal(m.byId('dd-eadwyn-summary-run'), undefined); assert.deepEqual(api.calls, []);
  } finally { await m.done(); }
});

test('a failed read says Unavailable with Try again, never that there is nothing', async () => {
  let fail = true; const api = stub({ list: async () => { if (fail) throw new Error('500'); return { proposals: LINES }; } });
  const m = await mount(h(CaseSummary, { uid: UID, data: DATA(), base: '/due-diligence', api }));
  try { assert.match(m.text(), /Unavailable: your earlier proposals could not be read/); fail = false; await m.press('Try again'); assert.match(m.text(), /Runway is short/); } finally { await m.done(); }
});

const DRAFTS = [stored('r1', REQUESTS, row(null, 'Please share the statements.', ['item:501'])), stored('r2', REQUESTS, row(null, 'Please explain the runway.', ['item:502']))];
test('a request goes only on Send, once, as the member\'s own; one that failed is kept; one out of date cannot go', async () => {
  const sent = []; const told = []; let refuse = true;
  const createRequest = async (...a) => { if (refuse) throw new Error('500'); sent.push(a); };
  const api = stub({ list: DRAFTS, decide: async () => { throw new Error('lost'); } });
  const m = await mount(h(RequestDrafts, { uid: UID, data: DATA(), open: () => {}, onSent: (l) => told.push(l), api, createRequest }));
  try {
    assert.match(m.text(), /Nothing is sent until you send it/); assert.equal(sent.length, 0);
    assert.equal(m.button('Send: Runway'), undefined); assert.match(m.text(), /Out of date\. The item was marked Pass/);
    await m.press('Send: Bank statements');
    assert.match(m.text(), /was not sent\. The draft is kept and nothing reached the subject/); assert.ok(m.button('Send: Bank statements')); assert.equal(api.did('decide').length, 0);
    refuse = false; await m.press('Send: Bank statements');
    assert.deepEqual(sent, [[UID, { title: 'Bank statements', details: 'Please share the statements.', section_id: 11, draft_uid: 'r1' }]]);
    assert.equal(m.button('Send: Bank statements'), undefined, 'a sent draft leaves the card');
    assert.equal(api.did('decide').length, 0, 'the Worker marks it with the send');
    assert.deepEqual(told, ['The request is sent to the subject.']);
  } finally { await m.done(); }
});

test('a draft another tab already sent leaves the card, and says nothing was sent again', async () => {
  const told = []; const api = stub({ list: DRAFTS });
  const createRequest = async () => { throw Object.assign(new Error('x'), { code: 'not_open' }); };
  const m = await mount(h(RequestDrafts, { uid: UID, data: DATA(), open: () => {}, onSent: (l) => told.push(l), api, createRequest }));
  try {
    await m.press('Send: Bank statements');
    assert.match(m.text(), /already sent or discarded\. Nothing was sent again/); assert.doesNotMatch(m.text(), /The draft is kept/);
    assert.equal(m.button('Send: Bank statements'), undefined); assert.deepEqual(told, []);
  } finally { await m.done(); }
});

test('Edit opens the compose form with the draft, and names it for the send', async () => {
  const opened = []; const api = stub({ list: DRAFTS });
  const m = await mount(h(RequestDrafts, { uid: UID, data: DATA(), open: (...a) => opened.push(a), api, createRequest: async () => assert.fail('Edit sends nothing') }));
  try {
    await m.press('Edit: Bank statements');
    assert.equal(opened[0][0], 'compose'); assert.deepEqual(opened[0][1].initial, { title: 'Bank statements', details: 'Please share the statements.', sectionId: '11' });
    assert.equal(api.did('decide').length, 0);
    let told = 0; const stop = watchRailProposals(() => { told += 1; });
    await act(async () => opened[0][1].onSent()); await m.settle(); stop();
    assert.equal(told, 1, 'the rail is told');
    assert.equal(opened[0][1].draftUid, 'r1'); assert.equal(api.did('decide').length, 0);
    assert.equal(m.button('Edit: Bank statements'), undefined);
  } finally { await m.done(); }
});

function MemoProbe({ api, writes, start = '', put }) {
  const ead = useMemoDrafts({ uid: UID, api }); const [now, setNow] = React.useState(start);
  return h('div', null, h(MemoDraftsCard, { ead, writes }), h(MemoDraft, { ead, part: 'summary', label: 'Summary', data: DATA(), writes, current: now, savedAt: 'later', onPut: (t) => { put(t); setNow(t); } }));
}
const MEMO_ROW = [stored('m1', MEMO, row(null, 'Five of eight are done.', ['section:12'], { part: 'summary', base_revision: 'earlier' }))];
test('a memo draft goes into the field on a press, below what is there, and saves nothing; a reader gets no action', async () => {
  const puts = []; const api = stub({ list: MEMO_ROW }); const m = await mount(h(MemoProbe, { api, writes: true, start: 'My own start.', put: (t) => puts.push(t) }));
  try {
    assert.match(m.text(), /Only Save memo saves/); assert.match(m.text(), /saved after this draft was made/); assert.deepEqual(puts, []);
    await m.press('Use the draft: Summary');
    assert.deepEqual(puts, ['My own start.\n\nFive of eight are done.']); assert.deepEqual(api.did('decide'), [['m1', 'accept', undefined]]);
  } finally { await m.done(); }
  const r = await mount(h(MemoProbe, { api: stub({ list: MEMO_ROW }), writes: false, put: () => assert.fail() }));
  try { assert.match(r.text(), /Read only for you/); for (const l of ['Use the draft: Summary', 'Edit the draft: Summary', 'Discard the draft: Summary']) assert.equal(r.button(l), undefined, l); } finally { await r.done(); }
});

// The read allows a verdict here even for the observer: the card holds the role's rule on its own.
const SCOPED = (reviewer) => DATA({ case: { scoped: true }, allowed: { verdict: { 11: true } }, top: { sections: [DATA().sections[0]], reviewers: [{ user_id: 9, section_id: 11, ...reviewer }] } });
test('an observer gets the summary of their section only; a reviewer also a verdict note, once the NDA is on file', async () => {
  const at = (r, api, open = () => {}) => mount(h(MySections, { uid: UID, data: SCOPED(r), base: '/due-diligence', viewerId: 9, open, api }));
  const o = stub(); const ob = await at({ role: 'observer' }, o);
  try {
    await ob.tap('dd-eadwyn-section-11-run'); assert.deepEqual(o.did('run'), [[SUMMARY, { case_uid: UID, section_id: 11 }]]);
    assert.equal(ob.byId('dd-eadwyn-verdict-11'), undefined); assert.doesNotMatch(ob.text(), /verdict note/);
  } finally { await ob.done(); }
  const no = await at({ role: 'reviewer' }, stub());
  try { assert.match(no.text(), /once your signed NDA is on file/); assert.equal(no.byId('dd-eadwyn-verdict-11'), undefined); } finally { await no.done(); }
  const opened = []; const api = stub({ run: async (_o, b) => ({ proposals: [{ uid: 'v1', ...row(null, 'Two items are pending.', ['item:501'], { section_id: 11, mode: b.mode }) }] }) });
  const re = await at({ role: 'reviewer', nda_signed_at: '2026-12-01' }, api, (...a) => opened.push(a));
  try {
    await re.tap('dd-eadwyn-verdict-11-run');
    assert.deepEqual(api.did('run'), [[SECTION, { case_uid: UID, section_id: 11, mode: 'verdict_note' }]]);
    await re.tap('dd-eadwyn-verdict-11-use');
    assert.equal(opened[0][0], 'verdict'); assert.equal(opened[0][1].notes, 'Two items are pending.');
    assert.equal('verdict' in opened[0][1], false, 'no verdict is suggested'); assert.equal(api.did('decide').length, 0, 'kept only once the verdict is recorded');
    await act(async () => opened[0][1].after()); await re.settle(); assert.deepEqual(api.did('decide').map((d) => d.slice(0, 2)), [['v1', 'accept']]);
  } finally { await re.done(); }
});

const ANSWERED = { proposals: [{ uid: 'h1', request_id: 5, text: 'Attached are the statements.', citations: [{ source: 'passage:0', file_uid: 'f1', file_name: 'Q3.pdf', passage: 'Statement period' }, { source: 'passage:1', file_uid: 'f2', file_name: 'Notes.docx', passage: 'Aside' }] }] };
test('Help me answer names the request alone; a file can be left out; using it fills the form and sends nothing', async () => {
  const used = []; const api = stub({ run: async () => ANSWERED });
  const m = await mount(h(DdHelpAnswer, { requestId: 5, note: '', onUse: (a) => used.push(a), api }));
  try {
    await m.tap('dd-help-5-run');
    assert.deepEqual(api.did('run'), [[ANSWER, { request_id: 5 }]]); assert.match(m.text(), /Statement period/); assert.deepEqual(used, []);
    await m.press('Leave out: Notes.docx'); await m.tap('dd-help-5-use');
    assert.deepEqual(used, [{ note: 'Attached are the statements.', files: [{ uid: 'f1', name: 'Q3.pdf', passage: 'Statement period' }] }]);
    assert.deepEqual(api.did('decide').map((d) => d.slice(0, 2)), [['h1', 'accept']]);
  } finally { await m.done(); }
});

test('the subject\'s own Send carries each file once, then the note; a break part-way sends only what is left', async () => {
  const { ddEadwynApi } = await import('../src/lib/api/ddEadwyn.js'); const saved = { ...ddEadwynApi };
  Object.assign(ddEadwynApi, { list: async () => ({ proposals: [] }), run: async () => ANSWERED, decide: async () => ({}) });
  const sent = []; let failOn = 'f2';
  const respond = async (id, body) => { if (body.file_uid === failOn) throw new Error('The connection dropped.'); sent.push([id, body]); };
  const m = await mount(h(DueDiligenceRequestsPage, { load: async () => ({ items: [{ id: 5, title: 'Statements', state: 'requested', project_uid: 'p1', project_id: 1, subject_type: 'project' }] }), respond, readRoom: async () => ({}), today: '2026-12-10' }));
  try {
    await m.tap('dd-request-open-5'); await m.tap('dd-help-5-run'); await m.tap('dd-help-5-use');
    assert.deepEqual(sent, [], 'using the proposal sends nothing');
    await m.submit('dd-request-form-5');
    assert.deepEqual(sent, [[5, { file_uid: 'f1' }]]); assert.match(m.text(), /1 of 2 files reached the team/);
    failOn = null; await m.submit('dd-request-form-5');
    assert.deepEqual(sent, [[5, { file_uid: 'f1' }], [5, { file_uid: 'f2' }], [5, { response_note: 'Attached are the statements.' }]]);
  } finally { await m.done(); Object.assign(ddEadwynApi, saved); }
});

// ------------------------------------------------------------------ the rail and the two dialogs

test('every case member\'s profile has the page, and its rail lists the case runs once each; Review opens the tab that decides one', async () => {
  for (const [role, key] of [['investor', 'Investor'], ['advisor', 'Advisor'], ['partner', 'Operating Partner']]) {
    for (const p of ['/due-diligence', `/due-diligence/${UID}/flags`, `/admin/due-diligence/${UID}`]) assert.equal(pageKeyFor(p, role), `${key} · Due diligence`, `${p} ${role}`);
  }
  const saved = railProposalsApi.list; const asked = [];
  railProposalsApi.list = async (q) => { asked.push(q); return { proposals: ['a', 'b'].map((uid) => ({ uid, status: 'proposed', kind: 'proposal', rail_option: REQUESTS, record_ref: `dd_case:${UID}`, usage_log_id: 3, created_at: '2026-12-10 09:00:00' })) }; };
  let at = null; const Where = () => { at = useLocation().pathname; return null; };
  const m = await mount(h(React.Fragment, null, h(Where), h(WorkerRail, { workspace: 'Due diligence', role: 'investor', proposalsAt: DD_RAIL })));
  try {
    assert.ok(asked.some((q) => q.page === 'Due diligence' && q.status === 'proposed'), JSON.stringify(asked));
    assert.match(m.text(), /Request drafts/); assert.equal(m.byId('button-worker-rail-review-b'), undefined, 'one row for the run');
    await m.tap('button-worker-rail-review-a');
    assert.equal(at, `/due-diligence/${UID}/requests`);
    const before = asked.length; await act(async () => railProposalsChanged()); await m.settle();
    assert.equal(asked.length, before + 1, 'a run or a decision on the page is read again');
  } finally { await m.done(); railProposalsApi.list = saved; }
});

test('the compose form opens on the draft and tells it what was sent; the verdict note goes below what is recorded and picks no verdict', async () => {
  const value = (id) => { const f = walk(document.body).filter((n) => ['input', 'textarea', 'select'].includes(n.tagName?.toLowerCase())).map((n) => [n.tagName.toLowerCase(), props(n)]); return f; };
  const m = await mount(h(ComposeDialog, { uid: UID, data: DATA(), initial: { title: 'Bank statements', details: 'Please share.', sectionId: '11' }, onSent: () => {}, onClose: () => {}, onDone: () => {} }));
  try { assert.deepEqual(value().map(([, p]) => p.value).slice(0, 3), ['Bank statements', 'Please share.', '11']); } finally { await m.done(); }
  const v = await mount(h(VerdictDialog, { uid: UID, section: { id: 11, title: 'F', reviewer_notes: 'Mine.' }, notesDraft: 'Drafted.', ndaOnFile: true, onClose: () => {}, onDone: () => {} }));
  try {
    assert.equal(value().find(([t]) => t === 'textarea')[1].value, 'Mine.\n\nDrafted.');
    assert.ok(value().filter(([, p]) => p.type === 'radio').every(([, p]) => p.checked === false));
  } finally { await v.done(); }
});

test('the case page hands the compose form the draft it was opened with', () => {
  const page = readFileSync(new URL('../src/pages/AdminDueDiligenceCasePage.jsx', import.meta.url), 'utf8');
  assert.match(page, /<ComposeDialog [^>]*draftUid=\{props\.draftUid\}/);
  const form = readFileSync(new URL('../src/pages/duediligence/DdCaseDialogs.jsx', import.meta.url), 'utf8');
  assert.match(form, /createRequest\(uid, draftUid \? \{ \.\.\.r\.body, draft_uid: draftUid \} : r\.body\)/);
});
