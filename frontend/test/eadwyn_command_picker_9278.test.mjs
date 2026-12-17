// D9278 (#9278): Eadwyn's command picker, Choose project, the module form it opens and the receipt it leaves.
// The model is pure (`lib/commands/pickerModel.js`); the picker and the form are mounted in the contracts DOM, the
// form with a stand-in sheet that calls `onSubmit`, `onSaved` and `onClose` exactly as `FormLightbox` does (D4630).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { installDocument } from './_contracts_dom.mjs';
import {
  NO_SPACE, announce, countLine, destinationHold, failedSentence, firstOpen, moveActive, pickerList, receiptFor, spaceOf, uncertain,
} from '../src/lib/commands/pickerModel.js';
import { ENTRIES } from '../src/lib/commands/registry.js';
import { CommandForm, CommandPicker, ChooseProject, PAGE_ONLY_FORMS, sheetFormFor } from '../src/components/advisor/CommandPicker.jsx';

const h = React.createElement;
const founder = { role: 'founder', spinoutLabActive: false };
const PROJECT = { scope: 'project', id: '41', name: 'Synthetic Atlas' };
const OTHER = { scope: 'project', id: '42', name: 'Synthetic Birch' };
const COMPANY = { scope: 'company', id: '7', uid: 'co-synthetic', name: 'Synthetic Labs' };
const SEGMENT = 'validate.ideal-customer-profile.create-segment';
const settle = async () => { for (let i = 0; i < 6; i += 1) await act(async () => { await new Promise((r) => setImmediate(r)); }); };
const row = (id, space = PROJECT) => pickerList({ text: '', viewer: founder, space }).rows.find((r) => r.id === id);

test('"/" alone lists the shortcuts first, then the cycles, and counts what the viewer can use', () => {
  const list = pickerList({ text: '/', viewer: founder, space: PROJECT });
  assert.equal(list.mode, 'browse');
  assert.equal(list.title, 'Actions in Synthetic Atlas');
  assert.deepEqual(list.groups.map((g) => g.label), ['Shortcuts', 'Validate', 'Build', 'Raise', 'Grow']);
  assert.ok(list.groups[0].rows.every((r) => r.entry.kind === 'shortcut'));
  const usable = list.rows.filter((r) => !r.off).length;
  assert.equal(countLine(list, 0), `${usable} you can use · shortcuts first`);
  // An investor sees nothing the routes would refuse them: no cycle module, no founder-only ticket.
  const investor = pickerList({ text: '/', viewer: { role: 'investor' }, space: PROJECT });
  assert.deepEqual(investor.rows.map((r) => r.id), ['shortcut.explain']);
});

test('typing finds the alias first, the full command is the exact match, and no match says nothing was sent', () => {
  const alias = pickerList({ text: '/segment', viewer: founder, space: PROJECT });
  assert.equal(alias.rows[0].id, SEGMENT);
  assert.equal(alias.rows[0].name, 'Create customer segment');
  assert.equal(alias.rows[0].crumb, 'Validate › Ideal customer profile');
  assert.equal(alias.exact, false);
  const full = pickerList({ text: '/validate/ideal-customer-profile<create-segment>', viewer: founder, space: PROJECT });
  assert.equal(full.title, 'Exact match');
  assert.equal(full.rows[0].id, SEGMENT);
  assert.match(countLine(full, 0), /^\d+ results? · exact · Create customer segment, 1 of \d+$/);
  const none = pickerList({ text: '/orchard-yield', viewer: founder, space: PROJECT });
  assert.equal(none.rows.length, 0);
  assert.equal(none.none, '/orchard-yield');
  assert.equal(announce(none, -1), 'No action matches /orchard-yield. Nothing was sent.');
  assert.equal(announce(alias, 0), `${alias.rows.length} ${alias.rows.length === 1 ? 'result' : 'results'}. Create customer segment, Validate › Ideal customer profile, 1 of ${alias.rows.length}.`);
});

test('the open space decides each row: a company asks Choose project, no space turns project rows off, /team says why', () => {
  assert.equal(row(SEGMENT, COMPANY).needsProject, true);
  assert.equal(row(SEGMENT, COMPANY).off, null);
  assert.equal(row(SEGMENT, PROJECT).needsProject, false);
  assert.equal(row(SEGMENT, null).off, NO_SPACE);
  assert.equal(row('shortcut.ticket', null).off, null, 'a shortcut with no scope works anywhere');
  const team = row('shortcut.team');
  assert.match(team.off, /#9282/);
  // The keyboard skips rows that are off.
  const rows = [{ off: 'x' }, { off: null }, { off: 'y' }, { off: null }];
  assert.equal(firstOpen(rows), 1);
  assert.equal(moveActive(rows, 1, 1), 3);
  assert.equal(moveActive(rows, 3, 1), 1);
  assert.equal(moveActive(rows, 1, -1), 3);
});

test('a space is the open project, else the open company; the form re-checks it at Save', () => {
  assert.deepEqual(spaceOf({ project: { id: 41, name: 'Synthetic Atlas' }, company: { id: 7, company_name: 'Synthetic Labs' } }), { scope: 'project', id: '41', name: 'Synthetic Atlas', companyUid: null });
  assert.deepEqual(spaceOf({ company: { id: 7, uid: 'co-synthetic', company_name: 'Synthetic Labs' } }), COMPANY);
  assert.equal(spaceOf({}), null);
  const dest = { id: '41', name: 'Synthetic Atlas' };
  assert.equal(destinationHold({ openedIn: PROJECT, now: { ...PROJECT }, dest, confirmed: false }), null);
  assert.equal(destinationHold({ openedIn: PROJECT, now: OTHER, dest, confirmed: false }),
    'Not saved yet. You switched to Synthetic Birch. This form still saves to Synthetic Atlas. Press Save to Synthetic Atlas to save it there, or Cancel.');
  assert.match(destinationHold({ openedIn: PROJECT, now: null, dest, confirmed: false }), /You closed the project/);
  assert.equal(destinationHold({ openedIn: PROJECT, now: OTHER, dest, confirmed: true }), null);
});

test('receipts: Saved only from the writer\'s answer, an existing record is not called new, Failed keeps the draft', () => {
  const r = row(SEGMENT);
  const dest = { id: '41', name: 'Synthetic Atlas' };
  const at = new Date(2026, 11, 5, 14, 32);
  const saved = receiptFor({ state: 'saved', row: r, dest, who: 'Synthetic Founder', at, result: { id: 9, name: 'Synthetic segment', created: true } });
  assert.equal(saved.title, 'Saved · Create customer segment');
  assert.equal(saved.where, 'Synthetic segment · in Synthetic Atlas · Validate › Ideal customer profile');
  assert.equal(saved.by, 'Requested by Synthetic Founder · 14:32');
  assert.deepEqual(saved.link, { href: '/validate/ideal-customer-profile?project_id=41', text: 'Open Ideal customer profile ›' });
  const again = receiptFor({ state: 'saved', row: r, dest, at, result: { id: 9, name: 'Synthetic segment', created: false } });
  assert.equal(again.title, 'Already saved · Create customer segment');
  assert.match(again.where, /nothing new was made/);
  const prepared = receiptFor({ state: 'prepared', row: r, dest, at });
  assert.equal(prepared.title, 'Draft · Create customer segment');
  assert.doesNotMatch(prepared.title, /Saved|created/i);
  assert.match(prepared.where, /not saved/);
  const dropped = receiptFor({ state: 'failed', row: r, dest, at, error: new TypeError('Failed to fetch') });
  assert.equal(dropped.role, 'alert');
  assert.equal(dropped.where, 'Synthetic Atlas did not answer before the connection dropped. Your draft is kept. Saving again checks Synthetic Atlas for the same name first, so a second one is never made.');
  const theme = row('validate.problem-discovery.create-theme');
  assert.match(failedSentence(theme, dest, new TypeError('x')), /It may have been saved: check Problem discovery before saving again\.$/);
  assert.equal(failedSentence(theme, dest, Object.assign(new Error('You can view this project but not edit it.'), { status: 403 })), 'You can view this project but not edit it.');
  assert.equal(uncertain({ status: 503 }), false);
  assert.equal(receiptFor({ state: 'cancelled', row: r, dest, at }).where, 'Nothing was saved. The interview question is still waiting.');
});

test('a form entry opens in the sheet unless its page draws the form itself; then it opens at its own address', () => {
  const seg = ENTRIES.find((e) => e.id === SEGMENT);
  assert.equal(sheetFormFor(seg).key, 'segment');
  for (const id of PAGE_ONLY_FORMS) {
    const e = ENTRIES.find((x) => x.id === id);
    assert.ok(e, `${id} is a registry entry`);
    assert.equal(sheetFormFor(e), null);
  }
  assert.equal(sheetFormFor(ENTRIES.find((e) => e.kind === 'module')), null);
});

async function mount(element) {
  const restore = installDocument('', { focus: true });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => root.render(h(MemoryRouter, null, element)));
  await settle();
  const walk = (n) => [n, ...(n.childNodes || []).flatMap(walk)];
  const pr = (n) => Object.entries(n).find(([k]) => k.startsWith('__reactProps$'))?.[1] || {};
  const text = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(text).join('') : n.textContent || '');
  const all = (id) => walk(container).filter((n) => pr(n)['data-testid'] === id);
  return {
    all, text: (id) => (id ? all(id).map(text).join('|') : text(container)), pr,
    async click(node) { await act(async () => { await pr(node).onClick?.({ preventDefault() {}, stopPropagation() {} }); }); await settle(); },
    async close() { await act(async () => root.unmount()); restore(); },
  };
}
const keyEvent = (key, extra = {}) => ({ key, shiftKey: false, isComposing: false, defaultPrevented: false, propagationStopped: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.propagationStopped = true; }, ...extra });

test('the picker: Up and Down move past rows that are off, Enter selects and never sends, Escape closes and stops there', async () => {
  const picked = [];
  let closed = 0;
  const ref = React.createRef();
  const actives = [];
  const ui = await mount(h(CommandPicker, { ref, text: '/', viewer: founder, space: PROJECT, listId: 'L', onPick: (r, d) => picked.push([r.id, d]), onClose: () => { closed += 1; }, onActive: (id) => actives.push(id) }));
  assert.equal(ui.all('command-option').length, pickerList({ text: '/', viewer: founder, space: PROJECT }).rows.length);
  assert.equal(ui.pr(ui.all('command-option')[0])['aria-selected'], true, 'focus starts on the first row');
  assert.equal(actives.at(-1), 'L-opt-0');
  const down = keyEvent('ArrowDown');
  await act(async () => { assert.equal(ref.current.key(down), true); });
  assert.equal(down.defaultPrevented, true);
  assert.equal(actives.at(-1), 'L-opt-1');
  assert.match(ui.text('command-picker-live'), /2 of \d+\.$/);
  const enter = keyEvent('Enter');
  await act(async () => { assert.equal(ref.current.key(enter), true); });
  assert.equal(enter.defaultPrevented, true, 'Enter never reaches the composer\'s Send');
  assert.equal(picked.length, 1);
  assert.equal(picked[0][1], null);
  const esc = keyEvent('Escape');
  await act(async () => { ref.current.key(esc); });
  assert.equal(closed, 1);
  assert.equal(esc.propagationStopped, true, 'Escape closes the list only, never the full screen behind it');
  assert.equal(ref.current.key(keyEvent('a')), false, 'typing goes to the field');
  await ui.close();
});

test('a company chat: Choose project lists its projects, opens the form in the one picked, and says when they could not be read', async () => {
  const picked = [];
  const ref = React.createRef();
  const projects = [{ id: 41, name: 'Synthetic Atlas', my_seat: 'owner' }, { id: 42, name: 'Synthetic Birch', my_seat: 'viewer' }];
  const read = async () => ({ available: true, value: { companies: [{ uid: 'co-synthetic', projects: { available: true, value: projects } }], standalone: { available: true, value: [] } } });
  const ui = await mount(h(CommandPicker, { ref, text: '/segment', viewer: founder, space: COMPANY, listId: 'L', onPick: (r, d) => picked.push([r.id, d]), onClose() {}, onActive() {} }));
  await act(async () => { ref.current.key(keyEvent('Enter')); });
  await settle();
  assert.equal(picked.length, 0, 'choosing the action writes and opens nothing yet');
  assert.equal(ui.all('command-choose-project').length, 1);
  await ui.close();

  // The step itself, with a stand-in read.
  const opened = [];
  const step = await mount(h(ChooseProject, { row: row(SEGMENT, COMPANY), space: COMPANY, read, onBack() {}, onOpen: (d) => opened.push(d) }));
  assert.match(step.text(), /This chat is in Synthetic Labs, so pick where it goes\. Nothing is written yet\./);
  assert.equal(step.all('command-project').length, 2);
  assert.equal(step.pr(step.all('command-open-in-project')[0]).disabled, true);
  await step.click(step.all('command-project')[1]);
  assert.equal(step.text('command-open-in-project'), 'Open the form in Synthetic Birch');
  await step.click(step.all('command-open-in-project')[0]);
  assert.deepEqual(opened, [{ id: '42', name: 'Synthetic Birch' }]);
  await step.close();

  let attempts = 0;
  const flaky = async () => { attempts += 1; return attempts === 1 ? { available: false, unreadable: true } : read(); };
  const bad = await mount(h(ChooseProject, { row: row(SEGMENT, COMPANY), space: COMPANY, read: flaky, onBack() {}, onOpen() {} }));
  assert.match(bad.text('command-projects-unreadable'), /^Unreadable: Synthetic Labs’s projects could not be read, so nothing is listed\./);
  assert.equal(bad.all('command-project').length, 0);
  assert.equal(bad.all('command-projects-none').length, 0, 'an unreadable list is never drawn as no projects');
  await bad.click(bad.all('command-projects-unreadable')[0].childNodes.find((n) => n.tagName === 'BUTTON'));
  assert.equal(bad.all('command-project').length, 2);
  await bad.close();
});

/** A stand-in for FormLightbox: keeps its props so the test presses Save and Cancel as the dialog would. */
function harness() {
  const seen = {};
  const Sheet = (props) => { Object.assign(seen, props); return h('div', { 'data-testid': 'sheet' }, props.form.cta); };
  // FormLightbox's Save: `onSubmit`, then `onSaved` and `onClose`; a throw keeps the form open with its sentence.
  const save = async (values) => {
    let out;
    await act(async () => {
      try { const result = await seen.onSubmit(values, {}); seen.onSaved(result); seen.onClose(); out = { result }; }
      catch (error) { out = { error }; }
    });
    return out;
  };
  return { seen, Sheet, save };
}
const segmentForm = (submit) => ({ key: 'segment', cta: 'Create segment', title: 'New segment', fields: [], submit });

test('Save writes through the module\'s writer to the shown project, once, and the receipt is Saved with its answer', async () => {
  const calls = [];
  let release;
  const form = segmentForm((w, projectId, v) => { calls.push([projectId, v.name]); return new Promise((r) => { release = r; }); });
  const done = [];
  const { seen, Sheet } = harness();
  let space = PROJECT;
  const ui = await mount(h(CommandForm, { row: row(SEGMENT), dest: { id: '41', name: 'Synthetic Atlas' }, openedIn: PROJECT, getSpace: () => space, onDone: (s, d) => done.push([s, d]), form, Sheet, writes: {} }));
  assert.equal(seen.venture, 'Synthetic Atlas', 'the destination project is shown');
  let first; let second;
  await act(async () => {
    first = seen.onSubmit({ name: 'Synthetic segment' }, {});
    second = seen.onSubmit({ name: 'Synthetic segment' }, {});
  });
  assert.equal(calls.length, 1, 'a double press is one write');
  assert.equal(first, second, 'the second press answers the first Save');
  await act(async () => { release({ id: 9, name: 'Synthetic segment', created: true }); const result = await first; seen.onSaved(result); seen.onClose(); });
  assert.deepEqual(calls, [['41', 'Synthetic segment']]);
  assert.equal(done.length, 1);
  assert.equal(done[0][0], 'saved');
  assert.deepEqual(done[0][1].result, { id: 9, name: 'Synthetic segment', created: true });
  await ui.close();
});

test('#9904 review B1: closing while a Save is out (the phone layer\'s Escape) waits for the answer, never says Cancelled', async () => {
  const calls = [];
  let release;
  const form = segmentForm((w, projectId) => { calls.push(projectId); return new Promise((r) => { release = r; }); });
  const done = [];
  const { seen, Sheet } = harness();
  const ui = await mount(h(CommandForm, { row: row(SEGMENT), dest: { id: '41', name: 'Synthetic Atlas' }, openedIn: PROJECT, getSpace: () => PROJECT, onDone: (s) => done.push(s), form, Sheet, writes: {} }));
  let out;
  await act(async () => { out = seen.onSubmit({ name: 'Synthetic segment' }, {}); });
  await act(async () => { seen.onClose(); });
  assert.deepEqual(done, [], 'Escape during the Save ends nothing: no Cancelled receipt while the write may land');
  await act(async () => { release({ id: 5, name: 'Synthetic segment', created: true }); const result = await out; seen.onSaved(result); seen.onClose(); });
  assert.deepEqual(calls, ['41']);
  assert.deepEqual(done, ['saved'], 'the receipt is the Save\'s own answer');
  await ui.close();
  // The phone layer closes through the same guarded `finish`.
  const src = readFileSync('frontend/src/components/advisor/CommandPicker.jsx', 'utf8');
  assert.match(src, /<PhoneFormLayer label=\{base\.title\} onClose=\{finish\}>/);
});

test('switching projects before confirming: Save holds once naming the destination, writes nothing, then saves there', async () => {
  const calls = [];
  const form = segmentForm(async (w, projectId) => { calls.push(projectId); return { id: 3, name: 'Synthetic segment', created: true }; });
  const done = [];
  const { seen, Sheet, save } = harness();
  let space = PROJECT;
  const ui = await mount(h(CommandForm, { row: row(SEGMENT), dest: { id: '41', name: 'Synthetic Atlas' }, openedIn: PROJECT, getSpace: () => space, onDone: (s) => done.push(s), form, Sheet, writes: {} }));
  space = OTHER;
  const held = await save({ name: 'Synthetic segment' });
  await settle();
  assert.equal(held.error.message, 'Not saved yet. You switched to Synthetic Birch. This form still saves to Synthetic Atlas. Press Save to Synthetic Atlas to save it there, or Cancel.');
  assert.deepEqual(calls, [], 'nothing written to either project');
  assert.equal(done.length, 0, 'the form stays open with its draft');
  assert.equal(seen.form.cta, 'Save to Synthetic Atlas');
  await save({ name: 'Synthetic segment' });
  assert.deepEqual(calls, ['41'], 'the explicit second press writes to the shown project, never to the one now open');
  assert.deepEqual(done, ['saved']);
  await ui.close();
});

test('a refusal stays in the form; closing after it is Failed with the draft, closing untouched is Cancelled', async () => {
  const refusal = Object.assign(new Error('You can view Synthetic Atlas but not edit it.'), { status: 403 });
  const form = segmentForm(async () => { throw refusal; });
  const done = [];
  const { seen, Sheet, save } = harness();
  const ui = await mount(h(CommandForm, { row: row(SEGMENT), dest: { id: '41', name: 'Synthetic Atlas' }, openedIn: PROJECT, getSpace: () => PROJECT, onDone: (s, d) => done.push([s, d]), form, Sheet, writes: {} }));
  const out = await save({ name: 'Synthetic segment' });
  assert.equal(out.error.message, 'You can view Synthetic Atlas but not edit it.');
  assert.equal(out.error.status, 403);
  assert.equal(done.length, 0, 'the refusal is drawn in the form, which stays open');
  seen.onClose();
  seen.onClose();
  assert.equal(done.length, 1, 'one close, one receipt');
  assert.equal(done[0][0], 'failed');
  assert.deepEqual(done[0][1].draft, { name: 'Synthetic segment' });
  assert.equal(done[0][1].error, refusal);
  await ui.close();

  const quiet = [];
  const h2 = harness();
  const ui2 = await mount(h(CommandForm, { row: row(SEGMENT), dest: { id: '41', name: 'Synthetic Atlas' }, openedIn: PROJECT, getSpace: () => PROJECT, onDone: (s) => quiet.push(s), form: segmentForm(async () => ({})), Sheet: h2.Sheet, writes: {} }));
  h2.seen.onClose();
  assert.deepEqual(quiet, ['cancelled']);
  await ui2.close();

  // Reopening a failed draft seeds the form with what was sent.
  const h3 = harness();
  const ui3 = await mount(h(CommandForm, { row: row(SEGMENT), dest: { id: '41', name: 'Synthetic Atlas' }, openedIn: PROJECT, getSpace: () => PROJECT, draft: { name: 'Synthetic segment' }, onDone() {}, form: segmentForm(async () => ({})), Sheet: h3.Sheet, writes: {} }));
  assert.deepEqual(h3.seen.current, { name: 'Synthetic segment' });
  await ui3.close();
});

test('the composer: a command line never sends, Escape keeps the text, and the form and receipts are wired', () => {
  const src = readFileSync('frontend/src/components/advisor/PersonalAdvisor.jsx', 'utf8');
  const composer = src.slice(src.indexOf('function Composer('), src.indexOf('function TutorPanel('));
  // Enter: the open picker takes the key first; a command line the picker was closed on reopens it, never Send.
  assert.match(composer, /if \(slashOpen && picker\.current\?\.key\(e\)\) return;/);
  assert.match(composer, /if \(slash\) \{ setDismissed\(null\); return; \}\s*onSend\(\);/);
  assert.match(composer, /disabled=\{busy \|\| disabled \|\| !input\.trim\(\) \|\| slash\}/);
  // Escape closes the "/" list on this text and leaves it in the field; Actions returns focus to its button.
  assert.match(composer, /if \(browse\) \{ setBrowse\(false\); actionsButton\.current\?\.focus\(\); return; \}\s*setDismissed\(input\);/);
  assert.match(composer, /role=\{slashOpen \? 'combobox' : undefined\}/);
  assert.match(composer, /aria-activedescendant=\{slashOpen && activeId \? activeId : undefined\}/);
  // Picking from Actions keeps what is typed; picking from "/" clears only the command.
  assert.match(composer, /if \(!browse\) setInput\(''\);/);
  // The form saves through the module's writer; Saved comes only from its answer; focus returns to the composer.
  assert.match(src, /if \(state === 'saved'\) setReceipt\(c\.receiptId, \{ state, result: detail\.result \?\? null, at \}\);/);
  assert.match(src, /setTimeout\(\(\) => composerField\.current\?\.focus\?\.\(\), 0\);/);
  assert.equal((src.match(/\{commandSheet\}/g) || []).length, 3, 'one sheet in each of the card, phone and full-screen views');
});
