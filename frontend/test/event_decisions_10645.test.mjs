/**
 * D10645 part 3 (#10645, boards EVD-01 to EVD-23): the event decision on My events. The rules, then each screen mounted over a
 * stub with the Worker's own shapes (D10645-p2). Every organisation, person and event is made up.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/event_decisions_10645.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { act } from 'react';
import { Route, Routes } from 'react-router-dom';
import { h, mountForm, propsOf, textOf } from './_form_d695.mjs';
import * as m from '../src/pages/events/eventBriefModel.js';
import { DecideCard, PastBriefs } from '../src/pages/events/EventBriefCard.jsx';
import EventBriefSheet from '../src/pages/events/EventBriefSheet.jsx';
import EventAfter from '../src/pages/events/EventAfterPages.jsx';

const NOW = Date.parse('2026-12-20T12:00:00Z');
const opt = (o = {}) => ({ money_minor: null, days: null, resolves: null, access: null, note: null, ...o });
const brief = (o = {}) => ({
  uid: 'b1', event_id: null, title: 'Example logistics summit', place: 'Lisbon', questions: [{ index: 0, text: 'Do operators lose money to downtime?' }], access: { confidence: 'medium', reason: null }, rights: { text: null, source: null },
  date: { state: 'verified', source: { kind: 'official', url: 'https://organiser.example/date', read_on: '2026-12-01' }, starts_at: '2027-01-12 09:00:00', ends_at: '2027-01-12 18:00:00', timezone: 'Europe/Lisbon', announced_for: null },
  reminder: { allowed: true, reason: null }, alternative: null, currency: 'EUR', options: { in_person: opt({ money_minor: 77000, days: 2.5 }), remote: opt(), host: opt(), decline: opt() }, decision: null, revision: 3, updated_at: '2026-12-01 10:00:00', ...o,
});
const announced = brief({ uid: 'b2', title: 'Example investor day', questions: [], date: { state: 'unconfirmed', source: { kind: 'announcement', url: null, read_on: '2026-12-02' }, starts_at: null, ends_at: null, timezone: null, announced_for: 'spring 2027' }, reminder: { allowed: false, reason: 'date_not_verified' } });
const declined = brief({ uid: 'b3', title: 'Example breakfast', alternative: 'Two calls', decision: { choice: 'decline', decided_at: '2026-12-09 10:00:00' } });
const PAST = { state: 'verified', source: { kind: 'official', url: 'https://organiser.example/date', read_on: '2026-10-01' }, starts_at: '2026-11-12 09:00:00', ends_at: '2026-11-12 18:00:00', timezone: 'Europe/Lisbon', announced_for: null };
const note = (o) => ({ uid: 'n', kind: 'observation', body: 'Seen', organisation: 'Operator X', org_key: 'operator x', question: null, happened_at: '2026-11-12 10:42:00', timezone: 'Europe/Lisbon', permission: null, sharing: { state: 'private' }, ...o });
const follow = (o) => ({ uid: 'f1', organisation: 'Operator X', org_key: 'operator x', owner: { id: 1, name: 'Example Founder', me: true }, purpose: 'Get the estimate', permitted_use: 'One call', due_at: '2026-11-19 10:00:00', timezone: 'Europe/Lisbon', status: 'open', outcome: null, closed_at: null, ...o });
const full = brief({
  date: PAST, decision: { choice: 'in_person', decided_at: '2026-10-14 09:00:00' },
  notes: [note({ uid: 'n1', question: 0 }), note({ uid: 'n2', kind: 'next_step', body: 'A call', permission: { how: 'said in person', for: 'one call' } }), note({ uid: 'n3', kind: 'badge_scan', body: null, organisation: 'Operator Y', org_key: 'operator y' }),
    note({ uid: 'n4', organisation: 'Insurer Z', org_key: 'insurer z', sharing: { state: 'revoked', at: '2026-11-13 09:00:00' } }), note({ uid: 'n5', organisation: null, org_key: null, body: 'General' })],
  followups: [follow()], notes_per_question: [{ index: 0, count: 1 }],
  organisations: [{ key: 'operator x', spellings: ['Operator X', 'Operator-X BV'], permission: 'recorded' }, { key: 'operator y', spellings: ['Operator Y'], permission: 'not_recorded' }, { key: 'insurer z', spellings: ['Insurer Z'], permission: 'not_recorded' }],
});

test('addresses: the sheet over Upcoming, three pages under Past, nothing elsewhere', () => {
  assert.deepEqual(m.briefAt('/my/events', '?brief=b1'), { uid: 'b1', eventId: null });
  assert.deepEqual(m.briefAt('/my/events/', '?brief=new&event=7'), { uid: null, eventId: 7 });
  assert.deepEqual(m.briefAt('/my/events', '?brief=new&event=-7'), { uid: null, eventId: null });
  assert.deepEqual(m.briefAt('/my/events/past', '?brief=b1&view=review'), { uid: 'b1', view: 'review' });
  assert.deepEqual(m.briefAt('/my/events/past', '?brief=b1&view=nonsense'), { uid: 'b1', view: 'notes' });
  for (const [p, q] of [['/my/events/past', '?brief=new'], ['/my/events/hosting', '?brief=b1'], ['/my/events', '']]) assert.equal(m.briefAt(p, q), null);
  assert.deepEqual(m.briefAt(...m.viewHref('a b', 'followups').split(/(?=\?)/)), { uid: 'a b', view: 'followups' });
});

test('a wall time is read in the event’s zone, and one the clocks skipped is refused', () => {
  assert.equal(m.instantIn('2026-11-12T09:00', 'Europe/Lisbon'), '2026-11-12T09:00:00.000Z');
  assert.equal(m.instantIn('2026-07-12T09:00', 'Europe/Lisbon'), '2026-07-12T08:00:00.000Z');
  assert.equal(m.instantIn('2026-11-12T09:00', 'America/New_York'), '2026-11-12T14:00:00.000Z');
  assert.equal(m.instantIn('2027-03-28T01:30', 'Europe/Lisbon'), null);
  assert.equal(m.instantIn('2026-11-12T09:00', 'Not/AZone'), null);
});

test('a save: nothing typed is null and 0 is 0; a cost needs its currency; a linked event sends no date', () => {
  const f = m.formOf(brief(), 'UTC');
  const { body } = m.bodyOf(f, false);
  assert.equal(body.options.in_person.money_minor, 77000);
  assert.deepEqual(body.options.remote, opt());
  assert.equal(body.starts_at, '2027-01-12T09:00:00.000Z');
  assert.equal(body.date_source_kind, 'official');
  const free = m.bodyOf({ ...f, currency: '', options: { ...f.options, in_person: { ...f.options.in_person, money: '0' } } }, false);
  assert.equal(free.body.options.in_person.money_minor, 0);
  assert.match(m.bodyOf({ ...f, currency: '' }, false).error, /Say which currency/);
  assert.match(m.bodyOf({ ...f, title: ' ' }, false).error, /name/);
  const linked = m.bodyOf(f, true).body;
  for (const k of ['starts_at', 'timezone', 'date_source_kind', 'cancelled']) assert.ok(!(k in linked), k);
  assert.deepEqual(Object.keys(m.dateBodyOf(f).body).sort(), ['announced_for', 'cancelled', 'date_read_on', 'date_source_kind', 'date_source_url', 'ends_at', 'starts_at', 'timezone']);
});

test('a decision waits for a question, a choice, and an alternative to decline', () => {
  const f = m.formOf(brief(), 'UTC');
  assert.match(m.decisionHold({ ...f, primary: '' }, 'remote'), /question/);
  assert.match(m.decisionHold(f, ''), /four options/);
  assert.match(m.decisionHold(f, 'decline'), /instead/);
  assert.equal(m.decisionHold({ ...f, alternative: 'Calls' }, 'decline'), null);
  assert.equal(m.decisionHold(f, 'host'), null);
});

test('order: open decisions first, then undated, then decided; a past event leaves Upcoming', () => {
  const list = [declined, announced, brief(), full];
  assert.deepEqual(m.briefRows(list, NOW).map((b) => b.uid + (b.date.starts_at ?? '')), ['b12027-01-12 09:00:00', 'b2', 'b32027-01-12 09:00:00']);
  assert.deepEqual(m.pastBriefs(list, NOW), [full]);
  assert.deepEqual(m.withoutBrief([{ id: 4 }, { id: 5 }], [{ event_id: 4 }]), [{ id: 5 }]);
});

test('the queue: one row per organisation; a scan with no permission is blocked', () => {
  assert.deepEqual(m.queueOf(full).map((r) => [r.name, r.follow?.uid ?? null, r.hold]), [['Operator X', 'f1', null], ['Operator Y', null, 'blocked'], ['Insurer Z', null, 'blocked']]);
  assert.equal(m.permittedFor(full, 'operator x'), 'said in person, for one call');
  assert.equal(m.permittedFor(full, 'operator y'), '');
  assert.deepEqual(m.groupsOf(full).map((g) => [g.name, g.notes.length]), [['Operator X', 2], ['Operator Y', 1], ['Insurer Z', 1], ['No organisation named', 1]]);
});

test('a rate nobody could measure is not 0', () => {
  assert.deepEqual(m.commercialOf({ rate: 0, confirmed: 0, eligible: 2 }), { count: '0 of 2', reason: null });
  assert.equal(m.commercialOf({ rate: null, reason: 'no_followups' }).count, null);
  const waits = m.commercialOf({ rate: null, reason: 'result_not_recorded' });
  assert.equal(waits.count, null); assert.match(waits.reason, /no result recorded yet/); assert.doesNotMatch(waits.reason, /none was held/);
  assert.match(m.commercialOf({ rate: null, reason: 'no_eligible_meetings' }).reason, /none was held/);
  assert.match(m.reviewClosed({ state: 'not_yet', opens_on: '2027-02-11' }), /11 Feb 2027/);
  assert.equal(m.reviewClosed({ state: 'open' }), null);
});

test('a brief changed elsewhere: what was typed here stays, the rest is the saved one, and what both changed is named', () => {
  const was = m.formOf(brief(), 'UTC');
  const saved = m.formOf(brief({ place: 'Porto', alternative: 'Two calls', currency: 'USD', access: { confidence: 'high', reason: null } }), 'UTC');
  const typed = { ...was, primary: 'Mine?', access: 'low' };
  const { form, both } = m.rebaseForm(typed, was, saved);
  assert.deepEqual([form.primary, form.place, form.alternative, form.currency, form.access], ['Mine?', 'Porto', 'Two calls', 'USD', 'low']);
  assert.deepEqual(both, ['the access']);
  assert.deepEqual(Object.keys(form).sort(), Object.keys(saved).sort(), 'every field is in it');
  // A cost is read with its currency and a time with its zone, so neither is mixed with the saved one.
  const cost = m.rebaseForm({ ...was, options: { ...was.options, remote: { ...was.options.remote, money: '5' } } }, was, saved);
  assert.deepEqual([cost.form.currency, cost.form.options.remote.money, cost.both], ['EUR', '5', ['the costs']]);
  const moved = m.formOf(brief({ date: { ...brief().date, timezone: 'Asia/Tokyo' } }), 'UTC');
  const time = m.rebaseForm({ ...was, starts: '2027-01-12T08:00' }, was, moved);
  assert.deepEqual([time.form.timezone, time.form.starts, time.both], ['Europe/Lisbon', '2027-01-12T08:00', ['the date']]);
  // Once it is decided only a typed date can still be saved, so nothing else typed is left to block it.
  const late = m.rebaseForm({ ...typed, starts: '2027-01-13T09:00' }, was, saved, true);
  assert.deepEqual([late.form.primary, late.form.access, late.form.starts, late.both], [saved.primary, 'high', '2027-01-13T09:00', []]);
  assert.equal(m.againWords(false, ['the date', 'the costs']), 'Read again. What you typed is kept, and the rest is the saved brief. The date and the costs changed in both places: yours is on screen and replaces the saved one when you save.');
  assert.deepEqual(m.rebaseForm(saved, was, saved).both, [], 'the same change twice is no clash');
});

// ───────────────────────────────────────────────────────────── the screens

async function show(el, opts = {}) {
  const ui = await mountForm(h(Routes, { location: opts.at || '/my/events' }, h(Route, { path: '*', element: el })), { modal: true, phone: !!opts.phone });
  const settle = async () => { for (let i = 0; i < 4; i += 1) await ui.flush(); };
  await settle();
  const all = (id) => ui.nodes().filter((n) => propsOf(n)['data-testid'] === id);
  const button = (label) => ui.nodes().find((n) => n.tagName === 'BUTTON' && textOf(n).trim() === label);
  const type = async (id, value) => { const n = all(id)[0]; assert.ok(n, id); await act(async () => propsOf(n).onChange({ target: { value, checked: value } })); };
  const press = async (n) => { const node = typeof n === 'string' ? all(n)[0] : n; assert.ok(node, String(n)); await act(async () => { const p = propsOf(node); await (p.onClick ?? p.onChange)({ preventDefault() {}, target: {} }); }); await settle(); };
  return { ...ui, all, button, type, press, settle };
}
const stub = (o = {}) => {
  const calls = [];
  const api = {}; for (const [k, v] of Object.entries({ brief: { brief: full }, review: { review: null }, update: { brief: brief({ revision: 4 }) }, create: { brief: brief({ uid: 'b9', revision: 1 }) }, decide: { brief: brief({ decision: { choice: 'remote' } }) }, addNote: { note: { uid: 'n9', organisation: 'Operator Q' } }, shareNote: {}, revokeNote: {}, deleteNote: {}, addFollowup: {}, closeFollowup: {}, merge: { reminders_merged: 2 }, followups: { followups: [] }, shared: { notes: [] }, ...o })) {
    api[k] = async (...a) => { calls.push([k, ...a]); const r = typeof v === 'function' ? v(...a) : v; if (r instanceof Error) throw r; return r; };
  }
  return { api, calls, of: (k) => calls.filter((c) => c[0] === k) };
};

test('EVD-01: each brief says its date and decision in words; an announcement has no reminder; a failed read is not an empty list', async () => {
  const ui = await show(h(DecideCard, { read: { status: 'ready', data: { briefs: [brief(), announced, declined] } }, tickets: [{ id: 7, title: 'Example workshop' }], now: NOW }));
  try {
    const rows = ui.all('event-brief-row').map(textOf);
    assert.match(rows[0], /Date verified · official source, read 1 Dec 2026.*No decision yet.*Compare options/);
    assert.match(rows[1], /Announced for spring 2027.*Date not verified.*Reminders wait for an official date.*Draft a brief.*Set reminders/);
    assert.equal(propsOf(ui.button('Set reminders'))['aria-disabled'], 'true');
    assert.match(rows[2], /Declined · recorded 9 Dec 2026.*Alternative: Two calls.*Open brief/);
    assert.match(textOf(ui.all('event-decide-bare')[0]), /Example workshop: you hold a place, with no brief/);
  } finally { await ui.unmount(); }
  const bad = await show(h(DecideCard, { read: { status: 'error', reload() {} }, tickets: [{ id: 7, title: 'Example workshop' }], now: NOW }));
  try { assert.equal(bad.all('event-decide-none').length, 0); assert.equal(bad.all('event-decide-bare').length, 0); assert.match(bad.text(), /not the same as having none/); } finally { await bad.unmount(); }
});

test('EVD-02: Record decision saves what is on screen first, then records the choice on the saved revision', async () => {
  const s = stub({ brief: { brief: brief() } }), saved = [];
  const ui = await show(h(EventBriefSheet, { target: { uid: 'b1', eventId: null }, api: s.api, onClose() {}, onSaved: (...a) => saved.push(a) }));
  try {
    assert.equal(propsOf(ui.all('event-sheet-decide')[0])['aria-disabled'], 'true');
    await ui.press('event-sheet-decide');
    assert.equal(s.of('update').length, 0, 'a held button does nothing');
    await ui.press('event-choice-remote');
    await ui.type('event-sheet-primary', 'A sharper question?');
    await ui.press('event-sheet-decide');
    assert.equal(s.of('update')[0][2].primary_question, 'A sharper question?');
    assert.equal(s.of('update')[0][2].expected_revision, 3);
    assert.deepEqual(s.of('decide')[0].slice(1), ['b1', { choice: 'remote', expected_revision: 4 }]);
    assert.match(saved[0][1], /Decision recorded: attend remotely\. Only you can see it\./);
  } finally { await ui.unmount(); }
});

test('EVD-02: a refusal stays on the sheet, and says when only the decision failed', async () => {
  const s = stub({ brief: { brief: brief() }, decide: () => new Error('This event was cancelled.') }), saved = [];
  const ui = await show(h(EventBriefSheet, { target: { uid: 'b1' }, api: s.api, onClose() {}, onSaved: (...a) => saved.push(a) }));
  try {
    await ui.press('event-choice-host'); await ui.press('event-sheet-decide');
    assert.match(textOf(ui.all('event-sheet-refusal')[0]), /Your draft was saved\. The decision was not: This event was cancelled\./);
    assert.deepEqual(saved.map((x) => x.slice(1)), [[null, true]]);
  } finally { await ui.unmount(); }
});

const stale = () => Object.assign(new Error('This brief was changed since you opened it. Nothing was saved. Read it again.'), { status: 409, code: 'brief_changed' });
test('EVD-02: a brief changed elsewhere can be read again from the refusal, and what was typed is kept', async () => {
  let reads = 0, refusing = true;
  const s = stub({ brief: () => { reads += 1; return { brief: reads === 1 ? brief() : brief({ revision: 7, place: 'Porto' }) }; }, update: () => (refusing ? stale() : { brief: brief({ revision: 8 }) }) });
  const ui = await show(h(EventBriefSheet, { target: { uid: 'b1' }, api: s.api, onClose() {}, onSaved() {} }));
  try {
    await ui.press('event-choice-remote'); await ui.type('event-sheet-primary', 'Mine?'); await ui.press('event-sheet-save');
    assert.match(textOf(ui.all('event-sheet-refusal')[0]), /Read it again\./);
    assert.equal(reads, 1);
    await ui.press('event-sheet-reread');
    assert.equal(reads, 2);
    assert.equal(ui.all('event-sheet-refusal').length, 0); assert.equal(ui.all('event-sheet-reread').length, 0);
    const said = ui.all('event-sheet-again')[0];
    assert.match(textOf(said), /Read again\. What you typed is kept/); assert.equal(propsOf(said).role, 'status'); assert.ok(document.activeElement === said, 'focus is not lost with the button');
    assert.equal(propsOf(ui.all('event-sheet-primary')[0]).value, 'Mine?');
    assert.equal(propsOf(ui.all('event-choice-remote')[0]).checked, true);
    refusing = false;
    await ui.press('event-sheet-save');
    const [, , body] = s.of('update').at(-1);
    assert.deepEqual([body.expected_revision, body.primary_question, body.place], [7, 'Mine?', 'Porto']);
    assert.equal(ui.all('event-sheet-again').length, 0, 'a save ends the notice');
  } finally { await ui.unmount(); }
});

test('EVD-02: only a brief changed elsewhere offers to read it again; a decided one offers it for its date', async () => {
  const s = stub({ brief: { brief: brief() }, update: () => new Error('The connection was lost.') });
  const ui = await show(h(EventBriefSheet, { target: { uid: 'b1' }, api: s.api, onClose() {}, onSaved() {} }));
  try { await ui.press('event-sheet-save'); assert.equal(ui.all('event-sheet-refusal').length, 1); assert.equal(ui.all('event-sheet-reread').length, 0); } finally { await ui.unmount(); }
  let reads = 0;
  const d = stub({ brief: () => { reads += 1; return { brief: { ...declined, revision: 3 + reads } }; }, update: stale });
  const done = await show(h(EventBriefSheet, { target: { uid: 'b3' }, api: d.api, onClose() {}, onSaved() {} }));
  try {
    await done.press('event-sheet-save-date'); await done.press('event-sheet-reread');
    assert.equal(reads, 2); assert.match(textOf(done.all('event-sheet-again')[0]), /What you typed is kept/, 'it was decided before, so that is not news');
  } finally { await done.unmount(); }
});

test('EVD-02: read again, a brief decided elsewhere says so; a decision overtaken by a change says it was read again', async () => {
  let reads = 0;
  const s = stub({ brief: () => { reads += 1; return { brief: reads === 1 ? brief() : { ...declined, uid: 'b1', revision: 9 } }; }, update: stale });
  const ui = await show(h(EventBriefSheet, { target: { uid: 'b1' }, api: s.api, onClose() {}, onSaved() {} }));
  try {
    await ui.type('event-sheet-primary', 'Mine?'); await ui.press('event-sheet-save'); await ui.press('event-sheet-reread');
    assert.match(textOf(ui.all('event-sheet-again')[0]), /decision was recorded elsewhere, so only the date can change/);
  } finally { await ui.unmount(); }
  const o = stub({ brief: { brief: brief() }, decide: stale });
  const over = await show(h(EventBriefSheet, { target: { uid: 'b1' }, api: o.api, onClose() {}, onSaved() {} }));
  try {
    await over.press('event-choice-host'); await over.press('event-sheet-decide');
    assert.match(textOf(over.all('event-sheet-refusal')[0]), /Your draft was saved\. The decision was not: the brief was then changed elsewhere\. The newest version is on screen/);
    assert.equal(over.all('event-sheet-reread').length, 0);
  } finally { await over.unmount(); }
});

test('EVD-02: a new brief for a StudioOS event names the event and sends no date; a decided one has no fields', async () => {
  const s = stub(), saved = [];
  const ui = await show(h(EventBriefSheet, { target: { uid: null, eventId: 7 }, event: { id: 7, title: 'Example workshop' }, api: s.api, onClose() {}, onSaved: (...a) => saved.push(a) }));
  try {
    assert.equal(ui.all('event-sheet-title').length, 0);
    await ui.press('event-sheet-save');
    const body = s.of('create')[0][1];
    assert.equal(body.event_id, 7); assert.equal(body.title, 'Example workshop'); assert.ok(!('starts_at' in body));
    assert.equal(saved[0][2], true);
  } finally { await ui.unmount(); }
  const done = await show(h(EventBriefSheet, { target: { uid: 'b3' }, api: stub({ brief: { brief: declined } }).api, onClose() {}, onSaved() {} }));
  try { assert.equal(done.all('event-sheet-primary').length, 0); assert.equal(done.all('event-sheet-decide').length, 0); assert.match(done.text(), /€0|Not recorded/); assert.equal(done.all('event-sheet-save-date').length, 1, 'only the date can still move'); } finally { await done.unmount(); }
});

const after = (view, s, more = {}) => h(EventAfter, { uid: 'b1', view, api: s.api, members: async () => ({ members: [{ user_id: 1, name: 'Example Founder', role: 'owner' }, { user_id: 2, name: 'Example Cofounder', role: 'cofounder' }, { user_id: 3, name: 'Example Advisor', role: 'advisor' }] }), ventures: [{ id: 5, name: 'Example Labs' }], me: { id: 1 }, now: NOW, onDone() {}, ...more });

test('EVD-03: notes sit under one organisation, a scan is not permission, and 0 is a count', async () => {
  const s = stub(), ui = await show(after('notes', s));
  try {
    const orgs = ui.all('event-org').map(textOf);
    assert.match(orgs[0], /1 organisation · 2 spellings merged/); assert.match(orgs[0], /answers the primary question · only you/); assert.match(orgs[0], /Permitted: said in person · for one call/);
    assert.match(orgs[1], /A scan grants no permission to contact anyone/); assert.match(orgs[1], /Record how they agreed to be contacted/);
    assert.match(orgs[2], /Sharing revoked 13 Nov 2026/);
    assert.match(textOf(ui.all('event-notes-per-question')[0]), /Primary1 note$/);
  } finally { await ui.unmount(); }
});

test('EVD-13: a note is private unless Share is on, and a next step needs how and what for', async () => {
  const s = stub(), ui = await show(after('notes', s));
  try {
    await ui.press('event-add-note');
    await ui.type('event-note-body', 'They log weekly');
    await ui.press('event-note-kind-next_step');
    await ui.type('event-note-org', 'Operator Q');
    assert.match(textOf(ui.all('event-note-dialog-hold')[0]), /how they agreed and what for/);
    await ui.press('event-note-dialog-save'); assert.equal(s.of('addNote').length, 0);
    await ui.type('event-note-how', 'in person'); await ui.type('event-note-for', 'one call');
    await ui.press('event-note-dialog-save');
    const body = s.of('addNote')[0][2];
    assert.equal(body.kind, 'next_step'); assert.equal(body.permitted_how, 'in person'); assert.equal(body.timezone, 'Europe/Lisbon'); assert.equal(body.happened_at, '2026-12-20T12:00:00.000Z');
    assert.equal(s.of('shareNote').length, 0);
    assert.match(textOf(ui.all('event-after-said')[0]), /Private to you/);
    await ui.press('event-add-note'); await ui.type('event-note-body', 'Seen'); await ui.type('event-note-share', true); await ui.press('event-note-dialog-save');
    assert.deepEqual(s.of('shareNote')[0].slice(1), ['n9', 5]);
  } finally { await ui.unmount(); }
});

test('ventures that could not be read are said, with a Retry, wherever sharing would be; a note is never shared in name only', async () => {
  let retried = 0;
  const failed = { status: 'error', data: null, reload: () => { retried += 1; } };
  const s = stub(), el = (view, more) => after(view, s, { ventures: [], venturesRead: failed, ...more });
  const ui = await show(el('notes'));
  try {
    assert.match(textOf(ui.all('event-ventures-unread')[0]), /Your ventures could not be read/);
    await ui.press(ui.button('Retry')); assert.equal(retried, 1);
    await ui.press('event-add-note');
    assert.equal(ui.all('event-ventures-unread').length, 2, 'in the note’s own dialog too');
    // They are read while the dialog is open: ticking Share then shares.
    await ui.render(h(Routes, { location: '/my/events' }, h(Route, { path: '*', element: el('notes', { ventures: [{ id: 5, name: 'Example Labs' }], venturesRead: { status: 'ready', reload() {} } }) })));
    assert.equal(ui.all('event-ventures-unread').length, 0);
    await ui.type('event-note-body', 'Seen'); await ui.type('event-note-share', true); await ui.press('event-note-dialog-save');
    assert.deepEqual(s.of('shareNote')[0].slice(1), ['n9', 5]);
  } finally { await ui.unmount(); }
  const queue = await show(el('followups'));
  try {
    assert.equal(queue.all('event-ventures-unread').length, 1); assert.ok(!queue.text().includes('Example Cofounder'));
    await queue.render(h(Routes, { location: '/my/events' }, h(Route, { path: '*', element: el('followups', { ventures: [{ id: 5, name: 'Example Labs' }], venturesRead: { status: 'ready', reload() {} } }) })));
    await queue.settle();
    assert.ok(queue.text().includes('Example Cofounder'), 'the team can own one once it is read');
  } finally { await queue.unmount(); }
  const none = await show(after('notes', s, { ventures: [], venturesRead: { status: 'ready', reload() {} } }));
  try { await none.press('event-add-note'); assert.equal(none.all('event-ventures-unread').length, 0, 'having no venture is not a failed read'); } finally { await none.unmount(); }
  const past = await show(h(PastBriefs, { read: { status: 'ready', data: { briefs: [] } }, api: s.api, ventures: [], venturesRead: failed, now: NOW, onDone() {} }));
  try { assert.equal(past.all('event-ventures-unread').length, 1); assert.equal(past.all('event-shared').length, 0); } finally { await past.unmount(); }
});

test('EVD-14: a badge keeps the organisation and the time, and nothing about the person', async () => {
  const s = stub(), ui = await show(after('notes', s));
  try {
    await ui.press(ui.button('Record a badge')); await ui.type('event-badge-org', ' Operator Q '); await ui.press('event-badge-dialog-save');
    assert.deepEqual(Object.keys(s.of('addNote')[0][2]).sort(), ['happened_at', 'kind', 'organisation', 'timezone']);
    assert.match(textOf(ui.all('event-after-said')[0]), /grants no permission/);
  } finally { await ui.unmount(); }
});

test('EVD-04: a follow-up waits for a purpose and a permitted use; an outside advisor cannot own one', async () => {
  const s = stub(), ui = await show(after('followups', s));
  try {
    const rows = ui.all('event-queue-row').map(textOf);
    assert.match(rows[0], /Get the estimateOne callYou19 Nov 2026 10:00.*OpenRecord result/);
    assert.match(rows[1], /BlockedA badge scan is not permission/); assert.match(rows[2], /BlockedNo permitted next step is recorded/);
    assert.equal(propsOf(ui.all('event-follow-save')[0])['aria-disabled'], 'true');
    assert.ok(ui.text().includes('Example Cofounder')); assert.ok(!ui.text().includes('Example Advisor'));
    const submit = () => act(async () => propsOf(ui.all('event-follow-form')[0]).onSubmit({ preventDefault() {} }));
    await ui.type('event-follow-due', '2027-01-05T10:00');
    await submit(); assert.equal(s.of('addFollowup').length, 0);
    await ui.type('event-follow-purpose', 'Ask'); await ui.type('event-follow-use', 'They asked');
    await submit(); await ui.settle();
    assert.deepEqual(s.of('addFollowup')[0][2], { organisation: 'Operator Y', purpose: 'Ask', permitted_use: 'They asked', due_at: '2027-01-05T10:00:00.000Z', timezone: 'Europe/Lisbon' });
  } finally { await ui.unmount(); }
});

test('EVD-05: outcomes and answers apart; nothing called accepted; no eligible meeting is Rate unmeasured', async () => {
  const open = (c) => ({ review: { state: 'open', opens_on: '2026-12-12', research: { accepted: null, reason: 'no_answer_linked', questions: [{ index: 0, text: 'Q', notes: 0, answer: null }] }, commercial: { meetings: [], scanned_only: ['Operator Y'], ...c }, decision: { choice: 'in_person', decided_at: '2026-10-14 09:00:00', planned: { money_minor: 77000, currency: 'EUR', days: 2.5 }, spent: null } } });
  const a = await show(after('review', stub({ review: open({ eligible: 2, confirmed: 1, rate: 0.5, reason: null, meetings: [{ uid: 'f1', organisation: 'Operator X', status: 'missed', outcome: null, eligible: false }] }) })));
  try {
    assert.match(textOf(a.all('event-review-commercial')[0]), /1 of 2 eligible meetings.*missed, so not eligible.*badge scan, no permission/);
    assert.match(textOf(a.all('event-review-research')[0]), /Not recorded.*0 notes.*none is called accepted or refused/);
    assert.match(a.text(), /€770 \+ 2.5 days/);
  } finally { await a.unmount(); }
  const b = await show(after('review', stub({ review: open({ eligible: 0, confirmed: 0, rate: null, reason: 'no_followups' }) })));
  try { assert.match(textOf(b.all('event-review-commercial')[0]), /Rate unmeasured.*no follow-up was recorded/); assert.doesNotMatch(textOf(b.all('event-review-commercial')[0]), /0 of 0|0%/); } finally { await b.unmount(); }
  const w = await show(after('review', stub({ review: open({ eligible: 0, confirmed: 0, rate: null, reason: 'result_not_recorded', meetings: [{ uid: 'f1', organisation: 'Operator X', status: 'open', outcome: null, eligible: false }] }) })));
  try { assert.match(textOf(w.all('event-review-commercial')[0]), /Rate unmeasured.*no result recorded yet/); assert.doesNotMatch(w.text(), /none was held/); } finally { await w.unmount(); }
  const c = await show(after('review', stub({ review: { review: { state: 'not_yet', opens_on: '2027-02-11' } } })));
  try { assert.match(c.text(), /opens on 11 Feb 2027/); assert.equal(c.all('event-review').length, 0); } finally { await c.unmount(); }
});

const packetAnswer = (o = {}) => ({ state: 'accepted', packet_uid: 'p1', title: 'Pilot packet', version: 1, latest_version: 1, evidence: null, decided_at: '2026-11-20 09:00:00', reviewer: 'Example Reviewer', ...o });
const reviewed = (questions, accepted, reason = null) => ({ review: { state: 'open', opens_on: '2026-12-12', research: { accepted, reason, questions }, commercial: { eligible: 0, confirmed: 0, rate: null, reason: 'no_followups', meetings: [], scanned_only: [] },
  decision: { choice: 'in_person', decided_at: '2026-10-14 09:00:00', planned: { money_minor: null, currency: null, days: null }, spent: null } } });
const asked = (index, answer) => ({ index, text: `Q${index}`, notes: 1, answer });

test('EVD-05: only the packet’s reviewer accepts an answer; each other state says so, and an unlinked question is not recorded', async () => {
  const ui = await show(after('review', stub({ review: reviewed([asked(0, packetAnswer({ evidence: 'Signed pilot' })), asked(1, packetAnswer({ state: 'returned', latest_version: 2 })), asked(2, null)], 1) })));
  try {
    const [a, b, c] = ui.all('event-answer-row').map(textOf);
    assert.match(textOf(ui.all('event-review-research')[0]), /1 of 3 accepted.*It is not refused/);
    assert.match(a, /Accepted · 20 Nov 2026.*From Pilot packet, version 1 · Signed pilot · decided by Example Reviewer/);
    assert.match(b, /Returned, not accepted.*Version 2 is newer/); assert.doesNotMatch(a, /is newer/);
    assert.match(c, /Not recorded.*Link an answer/); assert.doesNotMatch(c, /ccepted|Unlink/);
  } finally { await ui.unmount(); }
  assert.deepEqual(['declined', 'not_decided', 'unavailable'].map((state) => m.answerChip({ state, decided_at: '2026-11-20 09:00:00' }).label), ['Declined, not accepted · 20 Nov 2026', 'Linked, not decided yet', 'Packet unavailable']);
  assert.match(m.answerLine({ state: 'unavailable' }), /not counted/);
  assert.deepEqual([m.researchOf({ accepted: 0, questions: [asked(0, packetAnswer())] }), m.researchOf({ accepted: null, reason: 'answers_unavailable', questions: [] }).count], [{ count: '0 of 1', reason: null }, null]);
});

test('EVD-05: an answer is linked at the version shown; a failed read of packets is not an empty list; unlinking says so', async () => {
  const packets = { more: false, packets: [{ uid: 'p1', title: 'Pilot packet', version: 2, study: 'Example study', evidence: [{ key: 'a', label: 'Signed pilot' }] }, { uid: 'p2', title: 'Bare packet', version: 1, study: 'Example study', evidence: [] }] };
  const s = stub({ review: reviewed([asked(0, null), asked(1, packetAnswer())], 1), packets, linkAnswer: {}, unlinkAnswer: {} });
  const ui = await show(after('review', s));
  try {
    await ui.press('event-answer-link-0');
    await ui.press('event-answer-dialog-save'); assert.equal(s.of('linkAnswer').length, 0, 'held until a packet is chosen');
    assert.match(textOf(ui.all('event-answer-dialog-hold')[0]), /Choose a packet/); assert.equal(ui.all('event-answer-dialog-refusal').length, 0);
    await ui.type('event-answer-packet', 'p1'); await ui.type('event-answer-item', 'a');
    await ui.press('event-answer-dialog-save');
    assert.deepEqual(s.of('linkAnswer')[0].slice(1), ['b1', 0, { packet_uid: 'p1', version: 2, item_key: 'a' }]);
    assert.match(textOf(ui.all('event-after-said')[0]), /Answer linked to Pilot packet, version 2/); assert.equal(s.of('review').length, 2, 'the review is read again');
    await ui.press('event-answer-link-0'); await ui.type('event-answer-packet', 'p1'); await ui.type('event-answer-item', 'a'); await ui.type('event-answer-packet', 'p2');
    assert.equal(ui.all('event-answer-item').length, 0); await ui.press('event-answer-dialog-save');
    assert.deepEqual(s.of('linkAnswer')[1].slice(1), ['b1', 0, { packet_uid: 'p2', version: 1 }], 'evidence of another packet is not sent');
    await ui.press('event-answer-unlink-1');
    assert.deepEqual(s.of('unlinkAnswer')[0].slice(1), ['b1', 1]); assert.match(textOf(ui.all('event-after-said')[0]), /Answer unlinked/);
  } finally { await ui.unmount(); }
  const bad = await show(after('review', stub({ review: reviewed([asked(0, null), asked(1, packetAnswer())], 1), packets: new Error('x'), unlinkAnswer: new Error('Try again in a moment.') })));
  try {
    await bad.press('event-answer-unlink-1'); assert.match(textOf(bad.all('event-after-said')[0]), /Try again in a moment/);
    await bad.press('event-answer-link-0'); assert.match(textOf(bad.all('event-answer-dialog')[0]), /not the same as having none/); assert.equal(bad.all('event-answer-none').length, 0);
  } finally { await bad.unmount(); }
  const none = await show(after('review', stub({ review: reviewed([asked(0, null)], null, 'no_answer_linked'), packets: { more: false, packets: [] } })));
  try { await none.press('event-answer-link-0'); assert.match(textOf(none.all('event-answer-none')[0]), /not frozen a decision packet yet/); } finally { await none.unmount(); }
});

test('Past: a teammate’s shared note and a follow-up given to you; your own note is not repeated', async () => {
  const s = stub({ followups: { followups: [follow({ organisation: 'Buyer W' })] }, shared: { notes: [{ uid: 'a', kind: 'observation', body: 'Theirs', organisation: null, happened_at: '2026-11-12 10:00:00', timezone: 'UTC', permission: null, author: 'Example Cofounder', mine: false }, { uid: 'b', kind: 'observation', body: 'Mine', happened_at: '2026-11-12 10:00:00', timezone: 'UTC', permission: null, mine: true }] } });
  const ui = await show(h(PastBriefs, { read: { status: 'ready', data: { briefs: [full] } }, api: s.api, ventures: [{ id: 5, name: 'Example Labs' }], now: NOW, onDone() {} }));
  try {
    assert.match(textOf(ui.all('event-shared')[0]), /Theirs/); assert.doesNotMatch(textOf(ui.all('event-shared')[0]), /Mine/);
    assert.match(textOf(ui.all('event-given')[0]), /Buyer W/); assert.equal(ui.all('event-past-brief').length, 1);
    await ui.press(ui.button('Record result'));
    await ui.press('event-followup-end-save'); assert.equal(s.of('closeFollowup').length, 0);
    await ui.press(ui.nodes().find((n) => propsOf(n).value === 'missed'));
    await ui.press('event-followup-end-save'); assert.deepEqual(s.of('closeFollowup')[0].slice(1), ['f1', { status: 'missed' }]);
  } finally { await ui.unmount(); }
});
