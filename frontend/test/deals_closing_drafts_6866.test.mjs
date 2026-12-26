/**
 * D6866 part 4 (#6866, canvas D6158 DX17, DX18 and DX21) — Eadwyn's three drafts on the closing workspace.
 *
 *   - the pure rules: which record a draft is about, which stored proposal stands, what a run answered, and an
 *     owner the screen can name;
 *   - the card, mounted: nothing runs on mount; a press runs once with this record's ids; an owner and due date is
 *     decided on its own route (D5918), a kept note on the rail's; Accept waits while the member has unsaved
 *     edits; a failed read says Unavailable, never "none"; a decision someone else already made is read again; an
 *     answer that lands after the card moved to another record is dropped;
 *   - only the checklist's writers are offered a draft.
 *
 * Every call is stubbed; nothing reaches the Worker.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/deals_closing_drafts_6866.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import { codeOnly } from './_codeOnly.mjs';
import { RailPageProvider } from '../src/ui/railCrumbs.js';
import { closingDraftsApi } from '../src/lib/api/closingDrafts.js';
import { railProposalsApi } from '../src/lib/api/railProposals.js';
import ClosingDraft from '../src/pages/investor/deals/ClosingDraft.jsx';
import {
  CONDITION, OWNER_DUE, PAPER, draftFromList, draftTarget, ownerDueEdit, ownerDueView, runOutcome,
} from '../src/pages/investor/deals/closingDraftModel.js';

const h = React.createElement;
const err = (code, message) => Object.assign(new Error(message), { code });

// ------------------------------------------------------------------ the rules

test('each draft names its record the way the Worker stores it', () => {
  const ids = { dealId: 4, itemUid: 'it1', conditionUid: 'c1' };
  assert.deepEqual(draftTarget(PAPER, ids), { ids: { deal_id: 4 }, record: 'deal:4' });
  assert.deepEqual(draftTarget(OWNER_DUE, ids), { ids: { deal_id: 4, item_uid: 'it1' }, record: 'closing-item:it1' });
  assert.deepEqual(draftTarget(CONDITION, ids), { ids: { deal_id: 4, condition_uid: 'c1' }, record: 'ic-condition:c1' });
  const worker = readFileSync('cloudflare-worker/src/routes/closing_rail_run.ts', 'utf8');
  for (const type of ['deal:', 'closing-item:', 'ic-condition:']) assert.ok(worker.includes(`\`${type}$`), `the Worker stores no ${type} record`);
});

test('an open draft stands first, then the last one kept, with the words the member kept', () => {
  const kept = { uid: 'k', rail_option: PAPER, status: 'edited', payload: { text: 'Drafted' }, decided_payload: { text: 'Kept' }, decided_at: '2026-12-10 09:00:00' };
  const open = { uid: 'o', rail_option: PAPER, status: 'proposed', payload: { text: 'New' } };
  assert.deepEqual(draftFromList([kept, open], PAPER), { state: 'open', uid: 'o', payload: { text: 'New' } });
  assert.deepEqual(draftFromList([kept], PAPER), { state: 'kept', uid: 'k', payload: { text: 'Kept' }, at: '2026-12-10' });
  assert.deepEqual(draftFromList([{ ...kept, status: 'discarded' }], PAPER), { state: 'none' });
  assert.deepEqual(draftFromList([open], CONDITION), { state: 'none' }, 'another option\'s draft is not this one');
  assert.deepEqual(draftFromList([{ ...kept, rail_option: OWNER_DUE }], OWNER_DUE), { state: 'none' }, 'a kept owner and due date is the item\'s own');
});

test('a run with no draft says why, in the Worker\'s words when it sent some', () => {
  assert.deepEqual(runOutcome({ proposals: [{ uid: 'p', text: 'T' }] }), { draft: { state: 'open', uid: 'p', payload: { text: 'T' } } });
  assert.equal(runOutcome({ proposals: [], refusal: { message: 'Withheld.' } }).note, 'Withheld.');
  assert.equal(runOutcome({ proposals: [], reason: 'no_envelopes', message: 'No envelope yet.' }).note, 'No envelope yet.');
  assert.match(runOutcome({ proposals: [], dropped: [{ why: 'record_changed' }] }).note, /records changed/);
  assert.match(runOutcome({ proposals: [] }).note, /nothing usable/);
});

test('an owner is named, or said to be unread, never shown as a number; an unchanged owner stays that person', () => {
  const p = { owner_user_id: 12, owner_label: null, owner_name: 'Name A', due_date: '2026-12-30' };
  assert.equal(ownerDueView(p).owner, 'Name A');
  assert.equal(ownerDueView({ owner_user_id: 12 }).owner, 'A person on this deal, name not read');
  assert.deepEqual(ownerDueView({}), { owner: 'No owner', due: 'No due date', reason: null });
  assert.deepEqual(ownerDueEdit(p, { owner: ' Name A ', due: '2027-01-04' }), { owner_user_id: 12, owner_label: null, due_date: '2027-01-04' });
  assert.deepEqual(ownerDueEdit(p, { owner: 'Counsel', due: '' }), { owner_user_id: null, owner_label: 'Counsel', due_date: null });
  assert.deepEqual(ownerDueEdit(p, { owner: '', due: '' }), { owner_user_id: null, owner_label: null, due_date: null });
});

// ------------------------------------------------------------------ the card

const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
const props = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};

async function mount(first, stubs = {}) {
  const saved = [{ ...closingDraftsApi }, { ...railProposalsApi }];
  const calls = [];
  const stub = (api, name, fallback) => { api[name] = async (...a) => { calls.push([name, ...a]); return (stubs[name] || fallback)(...a); }; };
  stub(closingDraftsApi, 'run', async () => ({ proposals: [] }));
  stub(closingDraftsApi, 'decideOwnerDue', async () => ({}));
  stub(railProposalsApi, 'list', async () => ({ proposals: [] }));
  stub(railProposalsApi, 'decide', async () => ({}));
  const restore = installDocument();
  const container = document.createElement('div'); document.body.appendChild(container);
  const root = createRoot(container);
  // Microtasks only: every stub resolves at once, so no timer (and no clock) is needed.
  const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
  const button = (label) => walk(container).find((n) => n.tagName?.toLowerCase() === 'button' && (n.textContent || '').trim() === label);
  const byId = (id) => walk(container).find((n) => props(n)['data-testid'] === id);
  const text = () => walk(container).map((n) => (n.nodeType === 3 ? (n.nodeValue ?? n.textContent ?? '') : (n.childNodes.length ? '' : n.textContent || ''))).join(' ');
  const press = async (label) => {
    assert.ok(button(label), `no "${label}" button in: ${text()}`);
    await act(async () => { props(button(label)).onClick(); }); await settle();
  };
  const type = async (id, value) => { await act(async () => { props(byId(id)).onChange({ target: { value } }); }); };
  const render = async (p) => {
    await act(async () => { root.render(h(MemoryRouter, null, h(RailPageProvider, { role: 'investor' }, h(ClosingDraft, { dealId: 4, run: 'Draft it', label: 'The draft', sources: 'S', empty: 'Nothing drafted.', ...p })))); });
    await settle();
  };
  await render(first);
  const done = async () => {
    await act(async () => root.unmount());
    restore(); Object.assign(closingDraftsApi, saved[0]); Object.assign(railProposalsApi, saved[1]);
  };
  return { calls, button, byId, text, press, type, render, settle, done, named: (n) => calls.filter(([k]) => k === n) };
}
const paper = { 'data-rail-option': PAPER };
const item = { 'data-rail-option': OWNER_DUE, itemUid: 'it1' };
const OPEN_ITEM = { uid: 'p1', rail_option: OWNER_DUE, status: 'proposed', payload: { owner_user_id: 12, owner_label: null, owner_name: 'Name A', due_date: '2026-12-30', reason: 'R' } };
const OPEN_PAPER = { uid: 'p2', rail_option: PAPER, status: 'proposed', payload: { text: 'One envelope waits.', record: 'keep-me' } };

test('nothing runs on mount; a press runs once for this record, and the draft says it is not saved', async () => {
  const m = await mount(paper, { run: async () => ({ proposals: [{ uid: 'p', text: 'Two envelopes wait.' }] }) });
  try {
    assert.deepEqual(m.calls, [['list', { option: PAPER, record: 'deal:4' }]]);
    assert.match(m.text(), /Nothing drafted\./);
    await m.press('Draft it');
    assert.deepEqual(m.named('run'), [['run', PAPER, { deal_id: 4 }]]);
    assert.match(m.text(), /Draft · not saved/);
    assert.match(m.text(), /Two envelopes wait\./);
    assert.equal(m.button('Draft it'), undefined, 'an open draft is decided before another is run');
    assert.equal(m.named('decide').length + m.named('decideOwnerDue').length, 0);
  } finally { await m.done(); }
});

test('an owner and due date is kept on its own route, and the page is told to read the item again', async () => {
  let kept = 0;
  const m = await mount({ ...item, onSaved: () => { kept += 1; } }, { list: async () => ({ proposals: [OPEN_ITEM] }) });
  try {
    assert.match(m.text(), /Name A/); assert.doesNotMatch(m.text(), /\b12\b(?!-)/);
    await m.press('Accept');
    assert.deepEqual(m.named('decideOwnerDue'), [['decideOwnerDue', 'p1', 'accept', undefined]]);
    assert.equal(m.named('decide').length, 0);
    assert.equal(kept, 1);
    await m.press('Edit');
    await m.type('closing-draft-edit-due', '2027-01-04');
    await m.press('Keep my edit');
    assert.deepEqual(m.named('decideOwnerDue')[1], ['decideOwnerDue', 'p1', 'edit', { owner_user_id: 12, owner_label: null, due_date: '2027-01-04' }]);
    await m.press('Discard');
    assert.equal(kept, 2, 'a discard writes no item');
  } finally { await m.done(); }
});

test('Accept waits, with its reason, while the member has unsaved edits of their own', async () => {
  const m = await mount({ ...item, acceptBlocked: 'Save or cancel your own edits first.' }, { list: async () => ({ proposals: [OPEN_ITEM] }) });
  try {
    const accept = m.button('Accept');
    assert.equal(props(accept).disabled, true);
    assert.equal(props(accept)['aria-describedby'], props(m.byId('closing-draft-blocked')).id);
    assert.match(m.text(), /Save or cancel your own edits first\./);
    assert.equal(props(m.button('Discard')).disabled, false);
    await m.press('Edit');
    assert.equal(props(m.button('Keep my edit')).disabled, true, 'an edit writes the item too');
  } finally { await m.done(); }
});

test('a note is kept on the rail\'s own route, edited words and all, and nothing else is written', async () => {
  const m = await mount(paper, { list: async () => ({ proposals: [OPEN_PAPER] }) });
  try {
    await m.press('Edit');
    await m.type('closing-draft-edit-text', '  ');
    assert.equal(props(m.button('Keep my edit')).disabled, true, 'an empty note cannot be kept');
    await m.type('closing-draft-edit-text', ' My words. ');
    await m.press('Keep my edit');
    assert.deepEqual(m.named('decide'), [['decide', 'p2', 'edit', { text: 'My words.', record: 'keep-me' }]]);
    assert.equal(m.named('decideOwnerDue').length, 0);
    assert.match(m.text(), /nothing on this deal changes/);
  } finally { await m.done(); }
});

test('a failed read says Unavailable with Try again, never that there is no draft', async () => {
  let fail = true;
  const m = await mount(paper, { list: async () => { if (fail) throw new Error('500'); return { proposals: [OPEN_PAPER] }; } });
  try {
    assert.match(m.text(), /Unavailable: your earlier drafts could not be read/);
    assert.doesNotMatch(m.text(), /Nothing drafted\./);
    fail = false;
    await m.press('Try again');
    assert.match(m.text(), /One envelope waits\./);
  } finally { await m.done(); }
});

test('a draft already decided elsewhere is read again; a stale one stays, with the Worker\'s sentence', async () => {
  let rows = [OPEN_ITEM]; let refusal = err('closing_proposal_stale', 'The item changed after this was drafted.');
  const m = await mount(item, { list: async () => ({ proposals: rows }), decideOwnerDue: async () => { throw refusal; } });
  try {
    await m.press('Accept');
    assert.match(m.text(), /The item changed after this was drafted\./);
    assert.ok(m.button('Discard'), 'a stale draft can still be discarded');
    assert.equal(m.named('list').length, 1);
    refusal = err('proposal_decided', 'Already decided.'); rows = [];
    await m.press('Accept');
    assert.equal(m.named('list').length, 2);
    assert.equal(m.button('Accept'), undefined);
    assert.match(m.text(), /Nothing drafted\./);
  } finally { await m.done(); }
});

test('an answer that lands after the card moved to another record is dropped', async () => {
  let answer;
  const m = await mount(item, { run: () => new Promise((r) => { answer = r; }) });
  try {
    await m.press('Draft it');
    assert.match(m.text(), /Eadwyn is reading…/);
    await m.render({ ...item, itemUid: 'it2' });
    answer({ proposals: [{ uid: 'late', owner_name: 'Name Z' }] });
    await m.settle();
    assert.doesNotMatch(m.text(), /Name Z/);
    assert.equal(props(m.button('Draft it')).disabled, false);
  } finally { await m.done(); }
});

// ------------------------------------------------------------------ where it is offered

test('only the checklist\'s writers are offered a draft, and a condition only while it is open', () => {
  const ws = codeOnly(readFileSync('frontend/src/pages/investor/deals/ClosingWorkspace.jsx', 'utf8'));
  assert.equal(ws.split('<ClosingDraft').length - 1, 3);
  assert.match(ws, /\{canEditChecklist \? \(\s*<ClosingDraft data-draft-surface="closing\/paper-summary"/);
  assert.match(ws, /\{canEditChecklist && r\.status\.key === 'open' \? \(\s*<div><button type="button" aria-expanded=\{evidenceFor === r\.uid\}/);
  assert.match(ws, /const evidence = conditions\.rows\?\.find\(\(r\) => r\.uid === evidenceFor && r\.status\.key === 'open'\) \|\| null;/);
  // The item sheet, and so its draft, opens only from a writer's own control.
  assert.match(ws, /\{canEditChecklist\s*\? <button type="button"[^>]*[\s\S]{0,120}?onClick=\{\(\) => setSheet\(\{/);
  assert.match(ws, /acceptBlocked=\{patch \? /);
  assert.match(ws, /onKept=\{\(\) => \{ setSheet\(null\); load\(\); \}\}/);
});
