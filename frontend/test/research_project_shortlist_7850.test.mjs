/**
 * D7850 (#7850, board RCQ-04) — the Shortlist panel on a Research Project's
 * Overview: two reads joined (the page's comparisons read for the subjects,
 * #7818's notes read for rationale, note, status, next action and due date),
 * edited in place and saved through the notes route. The status offers
 * Considering, Shortlisted and Set aside and nothing else; a refused or failed
 * save loses nothing typed; a held or withdrawn subject says so; an archived
 * project is read-only; a failed read is never an empty list. Every read is
 * stubbed with bracketed samples; nothing reaches a Worker.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { Route, Routes } from 'react-router-dom';
import ResearchProject from '../src/pages/research/ResearchProject.jsx';
import { api } from '../src/lib/api.js';
import { researchProjectsApi } from '../src/lib/api/researchProjects.js';
import { researchStudyQuestionsApi } from '../src/lib/api/researchStudyQuestions.js';
import { researchProjectFindingsApi } from '../src/lib/api/researchProjectFindings.js';
import { researchProjectComparisonsApi } from '../src/lib/api/researchProjectComparisons.js';
import { researchProjectSubjectNotesApi } from '../src/lib/api/researchProjectSubjectNotes.js';
import {
  SHORTLIST_STATUSES, canSave, dayWords, draftFrom, filterRows, noteOf, readState, saveBody, saveFailure,
  shortlistRows, statusCounts,
} from '../src/pages/research/projectShortlistRead.js';
import { mountContracts } from './_contracts_dom.mjs';

const h = React.createElement;
const byTid = (ui, id, root = null) => ui.nodes().filter((n) => !root || within(root, n)).find((n) => ui.props(n)?.['data-testid'] === id) || null;
const allTid = (ui, id) => ui.nodes().filter((n) => ui.props(n)?.['data-testid'] === id);
const within = (root, n) => { for (let p = n; p; p = p.parentNode) if (p === root) return true; return false; };
const textOf = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
const settle = async (m) => { for (let i = 0; i < 6; i += 1) await m.flush(); };
const press = async (m, node) => { await act(async () => { m.props(node).onClick({ preventDefault() {}, stopPropagation() {} }); }); await settle(m); };
const change = async (m, node, value) => { await act(async () => { m.props(node).onChange({ target: { value } }); }); await settle(m); };
const submit = async (m, form) => { await act(async () => { await m.props(form).onSubmit({ preventDefault() {} }); }); await settle(m); };

const PROJECT = { uid: 'p1', title: '[Inspection robotics]', question: '[Who inspects blades?]', objective: null, scope: null, exclusions: null, status: 'in_progress', archived_at: null, created_at: '2026-11-08 10:00:00', updated_at: '2026-11-09 14:02:00' };
const READ = (item = PROJECT) => ({ item, evidence: [], passages_unattributed: 0, collections: [], sessions: [], answers: [] });
const SUBJECTS = [
  { kind: 'company', uid: 'co_a', name: '[Company A Robotics]', state: 'listed', added_at: '2026-11-12 09:00:00', comparisons: 1 },
  { kind: 'company', uid: 'co_h', name: '[Halden Grid]', state: 'listed', added_at: '2026-11-12 10:00:00', comparisons: 0 },
  { kind: 'company', uid: 'co_f', name: '[Ferrow Systems]', state: 'held', added_at: '2026-11-13 09:00:00', comparisons: 0 },
  { kind: 'company', uid: 'co_l', name: '[Lintel Vision]', state: 'removed', added_at: '2026-11-14 09:00:00', comparisons: 0 },
  { kind: 'company', uid: 'co_b', name: '[Brackwater Optics]', state: 'withdrawn', added_at: '2026-11-14 10:00:00', comparisons: 0 },
  { kind: 'fund', uid: 'fu_l', name: '[Larchmont Ventures II]', state: 'listed', added_at: '2026-11-15 09:00:00', comparisons: 0 },
];
const COMPARED = { project: { uid: 'p1' }, directory: { company: 'ok', fund: 'ok' }, attributes: {}, limits: {}, subjects: SUBJECTS, comparisons: [] };
const NOTE_A = { rationale: '[The only vendor with a sourced use case]', private_note: '[Met their CTO in October]', status: 'shortlisted', next_action: '[Read their integration listing]', due_day: '2026-11-27', revision: 2, updated_at: '2026-11-20 10:00:00' };
const NOTES = () => ({
  notes: { company: { co_a: { ...NOTE_A }, co_f: { rationale: null, private_note: null, status: 'considering', next_action: '[Wait for the record review]', due_day: null, revision: 1 } }, fund: { fu_l: { rationale: '[Seed industrial robotics]', private_note: null, status: 'set_aside', next_action: null, due_day: null, revision: 1 } } },
  statuses: ['considering', 'shortlisted', 'set_aside'],
  limits: {},
});

async function mountShortlist({ item = PROJECT, compared = async () => COMPARED, list = async () => NOTES(), save = async () => ({ item: {} }) } = {}) {
  const real = {
    read: researchProjectsApi.read, q: researchStudyQuestionsApi.list, f: researchProjectFindingsApi.list,
    c: researchProjectComparisonsApi.list, nl: researchProjectSubjectNotesApi.list, ns: researchProjectSubjectNotesApi.save,
    docs: api.research.documents, cols: api.research.collections,
  };
  researchProjectsApi.read = async () => READ(item);
  researchStudyQuestionsApi.list = async () => ({ recorded: false, counts: null, questions: [] });
  researchProjectFindingsApi.list = async () => ({ items: [], proposals: [], passages: [], evidence: [] });
  researchProjectComparisonsApi.list = compared;
  researchProjectSubjectNotesApi.list = list;
  researchProjectSubjectNotesApi.save = save;
  api.research.documents = async () => ({ items: [] });
  api.research.collections = async () => ({ items: [] });
  const tree = h(Routes, null, h(Route, { path: '/research/projects/:uid', element: h(ResearchProject, { tab: 'overview' }) }));
  const m = await mountContracts(tree, '/research/projects/p1', { id: 1, role: 'founder' });
  await settle(m);
  return {
    m,
    restore() {
      researchProjectsApi.read = real.read; researchStudyQuestionsApi.list = real.q; researchProjectFindingsApi.list = real.f;
      researchProjectComparisonsApi.list = real.c; researchProjectSubjectNotesApi.list = real.nl; researchProjectSubjectNotesApi.save = real.ns;
      api.research.documents = real.docs; api.research.collections = real.cols;
    },
  };
}

const subject = (m, uid) => byTid(m, `shortlist-subject-${uid}`);

// ---------------------------------------------------------------- the model

test('the status offers Considering, Shortlisted and Set aside, and nothing else', () => {
  assert.deepEqual(SHORTLIST_STATUSES.map((s) => [s.value, s.label]), [['considering', 'Considering'], ['shortlisted', 'Shortlisted'], ['set_aside', 'Set aside']]);
  // A status the store does not hold is not shown as one.
  assert.equal(noteOf({ company: { x: { status: 'maybe', revision: 1 } } }, 'company', 'x').status, null);
  assert.equal(noteOf({ company: {} }, 'company', 'x'), null);
  // Save is offered only once a status is picked: the Worker would otherwise choose Considering for the member.
  assert.equal(canSave(draftFrom(null)), false);
  assert.equal(canSave({ ...draftFrom(null), status: 'set_aside' }), true);
  assert.equal(canSave({ ...draftFrom(null), status: 'archived' }), false);
});

test('two reads joined: the subjects keep their order and record state; a failed notes read is not "no notes"', () => {
  const rows = shortlistRows(COMPARED, NOTES(), true);
  assert.deepEqual(rows.map((r) => [r.uid, r.state, r.stateWords.label, Boolean(r.href), r.note?.status ?? null]), [
    ['co_a', 'listed', null, true, 'shortlisted'],
    ['co_h', 'listed', null, true, null],
    ['co_f', 'held', 'On hold', true, 'considering'],
    ['co_l', 'removed', 'No longer in the directory', false, null],
    ['co_b', 'withdrawn', 'Withdrawn', false, null],
    ['fu_l', 'listed', null, true, 'set_aside'],
  ]);
  assert.equal(rows[0].href, '/research/companies/company/co_a');
  assert.equal(rows[5].href, '/research/funds/catalog/fu_l');
  const unread = shortlistRows(COMPARED, null, false);
  assert.ok(unread.every((r) => r.note === undefined), 'a failed notes read leaves every note unknown, not empty');
  assert.equal(shortlistRows({ subjects: [{ kind: 'company', uid: 'z', name: 'Z', state: 'mystery' }] }, NOTES(), true)[0].stateWords.label, 'Unavailable');
  const counts = statusCounts(rows);
  assert.deepEqual(counts, { all: 6, considering: 1, shortlisted: 1, set_aside: 1 });
  assert.deepEqual(filterRows(rows, 'shortlisted').map((r) => r.uid), ['co_a']);
  assert.equal(filterRows(rows, 'all').length, 6);
  assert.equal(readState({ status: 'failed', value: null }), 'failed');
  assert.equal(readState({ status: 'loading', value: null }), 'loading');
  assert.equal(readState({ status: 'loading', value: COMPARED }), 'ok', 'a re-read keeps what is on screen');
});

test('the save body sends the revision read and every field, blank as null', () => {
  const note = noteOf(NOTES().notes, 'company', 'co_a');
  assert.deepEqual(saveBody({ rationale: ' R ', private_note: '', status: 'shortlisted', next_action: 'N', due_day: '2026-12-02' }, note), {
    expected_revision: 2, rationale: 'R', private_note: null, status: 'shortlisted', next_action: 'N', due_day: '2026-12-02',
  });
  assert.equal(saveBody({ status: 'considering' }, null).expected_revision, 0);
  assert.equal(saveFailure({ status: 409, code: 'subject_notes_conflict' }).kind, 'conflict');
  assert.equal(saveFailure({ status: 409, code: 'project_archived' }).kind, 'archived');
  assert.equal(saveFailure({ status: 503 }).kind, 'failed');
  assert.equal(saveFailure(new Error('network')).kind, 'failed');
  assert.equal(dayWords('2026-12-02'), '2 Dec 2026');
  assert.equal(dayWords('2026-02-30T00'), null);
});

// ---------------------------------------------------------------- the panel

test('Overview: the panel sits beside the Progress card, not inside it, and shows each subject as recorded', async () => {
  const { m, restore } = await mountShortlist();
  try {
    const panel = byTid(m, 'project-shortlist');
    const progress = byTid(m, 'project-progress');
    assert.ok(panel && progress, 'both the Shortlist and the Progress card are on Overview');
    assert.equal(within(progress, panel), false);
    assert.equal(panel.parentNode, progress.parentNode, 'siblings in the Overview grid');
    const a = subject(m, 'co_a');
    assert.match(textOf(a), /\[Company A Robotics\].*Company.*added 12 Nov 2026/);
    assert.equal(textOf(byTid(m, 'shortlist-subject-status', a)), 'Shortlisted');
    assert.equal(textOf(byTid(m, 'shortlist-subject-rationale', a)), NOTE_A.rationale);
    assert.equal(textOf(byTid(m, 'shortlist-subject-next', a)), `${NOTE_A.next_action} · due 27 Nov 2026`);
    assert.equal(textOf(byTid(m, 'shortlist-subject-note', a)), `Only you see this ${NOTE_A.private_note}`);
    // No note: Not recorded, never blank.
    assert.match(textOf(byTid(m, 'shortlist-subject-status', subject(m, 'co_h'))), /Not recorded/);
    assert.match(textOf(byTid(m, 'shortlist-subject-rationale', subject(m, 'co_h'))), /Not recorded/);
    // Held and withdrawn say so; withdrawn and removed show the kept name and no link.
    assert.match(textOf(byTid(m, 'shortlist-subject-state', subject(m, 'co_f'))), /On hold/);
    assert.match(textOf(byTid(m, 'shortlist-subject-state', subject(m, 'co_b'))), /Withdrawn.*name as kept when added/);
    assert.match(textOf(byTid(m, 'shortlist-subject-state', subject(m, 'co_l'))), /No longer in the directory/);
    assert.equal(byTid(m, 'shortlist-subject-name', subject(m, 'co_b')).tagName, 'B');
    assert.equal(byTid(m, 'shortlist-subject-name', subject(m, 'co_a')).tagName, 'A');
    assert.ok(byTid(m, 'shortlist-add'), 'Add companies');
  } finally { await m.unmount(); restore(); }
});

test('the filters: All and one per status, with counts; a filter shows only its status', async () => {
  const { m, restore } = await mountShortlist();
  try {
    assert.deepEqual(allTid(m, 'shortlist-filters').length, 1);
    const labels = ['all', 'considering', 'shortlisted', 'set_aside'].map((f) => textOf(byTid(m, `shortlist-filter-${f}`)));
    assert.deepEqual(labels, ['All 6', 'Considering 1', 'Shortlisted 1', 'Set aside 1']);
    assert.equal(m.props(byTid(m, 'shortlist-filter-all'))['aria-pressed'], true);
    await press(m, byTid(m, 'shortlist-filter-set_aside'));
    assert.equal(m.props(byTid(m, 'shortlist-filter-set_aside'))['aria-pressed'], true);
    assert.deepEqual(m.nodes().filter((n) => /^shortlist-subject-[a-z]{2}_/.test(m.props(n)?.['data-testid'] || '')).map((n) => m.props(n)['data-testid']), ['shortlist-subject-fu_l']);
  } finally { await m.unmount(); restore(); }
});

test('edit in place: a save sends the revision and the fields, then the re-read shows them', async () => {
  const saved = [];
  let stored = NOTES();
  const { m, restore } = await mountShortlist({
    list: async () => stored,
    save: async (uid, kind, directoryUid, body) => {
      saved.push([uid, kind, directoryUid, body]);
      stored = NOTES();
      stored.notes.company.co_h = { ...body, revision: 1 };
      return { item: { ...body, revision: 1 } };
    },
  });
  try {
    await press(m, byTid(m, 'shortlist-edit', subject(m, 'co_h')));
    const ed = byTid(m, 'shortlist-editor-co_h');
    assert.ok(ed);
    // No status yet: Save waits for one, nothing is set for the member.
    assert.equal(m.props(byTid(m, 'shortlist-save', ed)).disabled, true);
    await change(m, byTid(m, 'shortlist-input-rationale', ed), '[Thermal inspection overlaps our audits]');
    await change(m, byTid(m, 'shortlist-input-next', ed), '[Book a call]');
    await change(m, byTid(m, 'shortlist-input-due', ed), '2026-12-02');
    await change(m, byTid(m, 'shortlist-status-considering', ed), 'considering');
    assert.equal(m.props(byTid(m, 'shortlist-save', ed)).disabled, false);
    await submit(m, ed);
    assert.deepEqual(saved, [['p1', 'company', 'co_h', {
      expected_revision: 0, rationale: '[Thermal inspection overlaps our audits]', private_note: null, status: 'considering', next_action: '[Book a call]', due_day: '2026-12-02',
    }]]);
    assert.equal(byTid(m, 'shortlist-editor-co_h'), null, 'the editor closes on a save');
    const h1 = subject(m, 'co_h');
    assert.equal(textOf(byTid(m, 'shortlist-subject-status', h1)), 'Considering');
    assert.equal(textOf(byTid(m, 'shortlist-subject-next', h1)), '[Book a call] · due 2 Dec 2026');
  } finally { await m.unmount(); restore(); }
});

test('a save refused because the note changed elsewhere keeps what was typed; Load the newer note shows it', async () => {
  let stored = NOTES();
  const { m, restore } = await mountShortlist({
    list: async () => stored,
    save: async () => { throw Object.assign(new Error('changed'), { status: 409, code: 'subject_notes_conflict' }); },
  });
  try {
    await press(m, byTid(m, 'shortlist-edit', subject(m, 'co_a')));
    const ed = byTid(m, 'shortlist-editor-co_a');
    await change(m, byTid(m, 'shortlist-input-note', ed), '[My unsaved words]');
    await submit(m, ed);
    const failure = byTid(m, 'shortlist-save-failure');
    assert.equal(m.props(failure)['data-kind'], 'conflict');
    assert.match(textOf(failure), /Refused.*changed in another tab.*Nothing was saved/);
    assert.equal(m.props(byTid(m, 'shortlist-input-note')).value, '[My unsaved words]', 'nothing typed is lost');
    stored = NOTES();
    stored.notes.company.co_a = { ...NOTE_A, private_note: '[Newer words from the other tab]', revision: 3 };
    await press(m, byTid(m, 'shortlist-load-newer'));
    assert.equal(m.props(byTid(m, 'shortlist-input-note')).value, '[Newer words from the other tab]');
    assert.equal(byTid(m, 'shortlist-save-failure'), null);
  } finally { await m.unmount(); restore(); }
});

test('a save that fails keeps what was typed and offers Try again', async () => {
  let calls = 0;
  const { m, restore } = await mountShortlist({ save: async () => { calls += 1; throw Object.assign(new Error('down'), { status: 503 }); } });
  try {
    await press(m, byTid(m, 'shortlist-edit', subject(m, 'co_a')));
    const ed = byTid(m, 'shortlist-editor-co_a');
    await change(m, byTid(m, 'shortlist-input-rationale', ed), '[Typed and kept]');
    await submit(m, ed);
    assert.match(textOf(byTid(m, 'shortlist-save-failure')), /Not saved.*did not answer.*kept/);
    assert.equal(m.props(byTid(m, 'shortlist-input-rationale')).value, '[Typed and kept]');
    assert.equal(textOf(byTid(m, 'shortlist-save')), 'Try again');
    assert.equal(calls, 1);
  } finally { await m.unmount(); restore(); }
});

test('a failed notes read keeps the subjects, says Unavailable and offers no edit; Try again reads again', async () => {
  let reads = 0;
  const { m, restore } = await mountShortlist({ list: async () => { reads += 1; if (reads === 1) throw Object.assign(new Error('down'), { status: 503 }); return NOTES(); } });
  try {
    assert.ok(byTid(m, 'shortlist-notes-unavailable'));
    assert.ok(subject(m, 'co_a'), 'the subjects stay');
    assert.match(textOf(byTid(m, 'shortlist-subject-rationale', subject(m, 'co_a'))), /Unavailable/);
    assert.doesNotMatch(textOf(byTid(m, 'shortlist-subject-rationale', subject(m, 'co_a'))), /Not recorded/);
    assert.equal(allTid(m, 'shortlist-edit').length, 0);
    await press(m, byTid(m, 'shortlist-notes-retry'));
    assert.equal(reads, 2);
    assert.equal(textOf(byTid(m, 'shortlist-subject-status', subject(m, 'co_a'))), 'Shortlisted');
  } finally { await m.unmount(); restore(); }
});

test('a failed subjects read is never an empty shortlist; Try again reads again', async () => {
  let reads = 0;
  const { m, restore } = await mountShortlist({ compared: async () => { reads += 1; if (reads === 1) throw Object.assign(new Error('down'), { status: 503 }); return COMPARED; } });
  try {
    assert.ok(byTid(m, 'shortlist-unavailable'));
    assert.equal(byTid(m, 'shortlist-empty'), null);
    await press(m, byTid(m, 'shortlist-retry'));
    assert.equal(reads, 2);
    assert.ok(subject(m, 'co_a'));
  } finally { await m.unmount(); restore(); }
});

test('empty: nothing in the project yet', async () => {
  const { m, restore } = await mountShortlist({ compared: async () => ({ ...COMPARED, subjects: [] }) });
  try {
    assert.match(textOf(byTid(m, 'shortlist-empty')), /Nothing in this project yet/);
    assert.equal(byTid(m, 'shortlist-unavailable'), null);
  } finally { await m.unmount(); restore(); }
});

test('an archived project is read-only: no Edit and no Add companies', async () => {
  const { m, restore } = await mountShortlist({ item: { ...PROJECT, status: 'archived', archived_at: '2026-11-30 10:00:00' } });
  try {
    assert.match(textOf(byTid(m, 'shortlist-archived')), /read-only/);
    assert.equal(allTid(m, 'shortlist-edit').length, 0);
    assert.equal(byTid(m, 'shortlist-add'), null);
    assert.equal(textOf(byTid(m, 'shortlist-subject-status', subject(m, 'co_a'))), 'Shortlisted', 'what is recorded still shows');
  } finally { await m.unmount(); restore(); }
});
