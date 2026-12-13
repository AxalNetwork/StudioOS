/**
 * D6913 part 5 (#6913, RS-15 B): a Research Project's Evidence tab says where each source came from. An upload reads
 * "Uploaded by you"; a data-room file reads "Data room (granted)" with its room and the grant's end; a file the grant no
 * longer reaches stays, reading "Source no longer available" with its reason, out of Ask, its past passages still
 * counted, and a lapsed NDA file has no name and goes back to the room.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/research_project_room_evidence_6913.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { Route, Routes } from 'react-router-dom';
import ResearchProject from '../src/pages/research/ResearchProject.jsx';
import { api } from '../src/lib/api.js';
import { researchProjectsApi } from '../src/lib/api/researchProjects.js';
import { researchStudyQuestionsApi } from '../src/lib/api/researchStudyQuestions.js';
import { researchProjectFindingsApi } from '../src/lib/api/researchProjectFindings.js';
import { ROOM_NOTE, evidenceProvenance, evidenceRows } from '../src/pages/research/researchProjects.js';
import { mountContracts } from './_contracts_dom.mjs';

const h = React.createElement;
const byTid = (ui, id) => ui.nodes().find((n) => ui.props(n)?.['data-testid'] === id) || null;
const textOf = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
const settle = async (m) => { for (let i = 0; i < 5; i += 1) await m.flush(); };

const room = (over = {}) => ({ project_uid: 'p-room', project_name: 'Halverton', added_at: '2026-10-02 09:00:00', lost_at: null, lost_reason: null, access: { until: '2027-01-12T00:00:00Z' }, ...over });
const lost = (reason) => room({ lost_at: '2026-11-20 10:00:00', lost_reason: reason, access: null });
const EVIDENCE = [
  { uid: 'up', title: 'Seed SaaS benchmarks 2026.pdf', kind: 'report', index_state: 'indexed', in_ask: true, direct: true, via_collections: [], passages_used: 2, room: null, read_only: false },
  { uid: 'live', title: 'Cohort retention Q3', kind: 'diligence', index_state: 'indexed', in_ask: true, direct: true, via_collections: [], passages_used: 3, room: room(), read_only: true },
  { uid: 'open', title: 'Pipeline.csv', kind: 'diligence', index_state: 'indexed', in_ask: true, direct: true, via_collections: [], passages_used: 0, room: room({ access: { until: null } }), read_only: true },
  { uid: 'gone', title: 'Board pack Sep', kind: 'diligence', index_state: 'source_lost', in_ask: false, direct: true, via_collections: [], passages_used: 1, room: lost('revoked'), read_only: true },
  { uid: 'nda', title: null, kind: 'diligence', index_state: 'source_lost', in_ask: false, direct: true, via_collections: [], passages_used: 1, room: lost('nda_lapsed'), read_only: true },
];

test('the Origin column: uploaded, a room with its end, a room with no end, and each lapse reason in its own words', () => {
  // Mutation checked: Origin always "Uploaded by you" → the room cases fail; dropping the No expiry branch → "open" fails.
  assert.deepEqual(evidenceProvenance(EVIDENCE[0]), { origin: 'Uploaded by you', room: false });
  const live = evidenceProvenance(EVIDENCE[1]);
  assert.equal(live.origin, 'Data room (granted)');
  assert.equal(live.chip, 'From Halverton data room');
  assert.equal(live.access, 'Available until 12 Jan 2027');
  assert.equal(evidenceProvenance(EVIDENCE[2]).access, 'No expiry set');
  // Live but its grant unreadable: never a guessed end.
  assert.equal(evidenceProvenance({ room: room({ access: null }) }).access, 'Not recorded');
  const words = {
    revoked: /ended your access/, expired: /expired/, removed: /removed this file/, moved: /no longer in the folders/,
    nda_lapsed: /NDA for this room is no longer active/, library_off: /no longer lets investors keep/,
  };
  for (const [reason, re] of Object.entries(words)) {
    const p = evidenceProvenance({ title: 'X', room: lost(reason) });
    assert.equal(p.lost, true, reason);
    assert.equal(p.gone, 'Source no longer available', reason);
    assert.match(p.reason, re, reason);
    assert.equal(p.nameless, reason === 'nda_lapsed', reason);
  }
  const rows = evidenceRows({ evidence: EVIDENCE });
  assert.equal(rows[4].title, 'A file behind an NDA with Halverton', 'a lapsed NDA file is never named');
  assert.equal(rows[3].title, 'Board pack Sep');
  assert.deepEqual(rows.map((r) => r.passages), [2, 3, 0, 1, 1], 'a lapsed row keeps counting its past citations');
});

function mountEvidence(evidence) {
  const real = { ...researchProjectsApi };
  Object.assign(researchProjectsApi, {
    read: async () => ({
      item: { uid: 'p1', title: 'Retention', question: 'Does month-6 retention hold?', status: 'in_progress', created_at: '2026-11-08', updated_at: '2026-11-09' },
      evidence, passages_unattributed: 0, collections: [], sessions: [], answers: [],
    }),
  });
  const realDocs = api.research.documents;
  const realCols = api.research.collections;
  const realFindings = researchProjectFindingsApi.list;
  const realQuestions = researchStudyQuestionsApi.list;
  researchStudyQuestionsApi.list = async () => ({ recorded: false, counts: null, questions: [] });
  researchProjectFindingsApi.list = async () => ({ items: [], proposals: [], passages: [], evidence: [] });
  api.research.documents = async () => ({ items: [] });
  api.research.collections = async () => ({ items: [] });
  const tree = h(Routes, null, h(Route, { path: '/research/projects/:uid/evidence', element: h(ResearchProject, { tab: 'evidence' }) }));
  return mountContracts(tree, '/research/projects/p1/evidence', { id: 3, role: 'investor' }).then((m) => ({
    m,
    restore() {
      Object.assign(researchProjectsApi, real);
      api.research.documents = realDocs; api.research.collections = realCols;
      researchProjectFindingsApi.list = realFindings; researchStudyQuestionsApi.list = realQuestions;
    },
  }));
}

test('the table draws Origin, the gone rows, Back to the room for a lapsed NDA file, and the board’s note', async () => {
  const { m, restore } = await mountEvidence(EVIDENCE);
  try {
    await settle(m);
    assert.equal(textOf(byTid(m, 'evidence-origin-up')), 'Uploaded by you');
    assert.match(textOf(byTid(m, 'evidence-origin-live')), /Data room \(granted\).*From Halverton data room.*Available until 12 Jan 2027/);
    assert.match(textOf(byTid(m, 'evidence-origin-open')), /No expiry set/);
    const gone = textOf(byTid(m, 'evidence-row-gone'));
    assert.match(gone, /Board pack Sep.*Source no longer available · The founder ended your access to this room\./);
    assert.match(gone, /Not answerable/);
    assert.doesNotMatch(textOf(byTid(m, 'evidence-origin-gone')), /Available until|No expiry set/, 'a lost row claims no access');
    assert.ok(byTid(m, 'button-remove-gone'), 'a lapsed row can be removed');
    const nda = textOf(byTid(m, 'evidence-row-nda'));
    assert.match(nda, /A file behind an NDA with Halverton.*Source no longer available/);
    assert.ok(byTid(m, 'evidence-back-to-room-nda'), 'a lapsed NDA file goes back to the room');
    assert.equal(Boolean(byTid(m, 'button-remove-nda')), false);
    assert.match(textOf(byTid(m, 'evidence-table').parentNode), new RegExp(ROOM_NOTE.slice(0, 40).replace(/[()]/g, '\\$&')));
  } finally { await m.unmount(); restore(); }
});

test('a project with no room file reads as before: Uploaded by you, and no room note', async () => {
  const { m, restore } = await mountEvidence([EVIDENCE[0]]);
  try {
    await settle(m);
    assert.equal(textOf(byTid(m, 'evidence-origin-up')), 'Uploaded by you');
    assert.doesNotMatch(textOf(byTid(m, 'evidence-table').parentNode), /Data room \(granted\) sources stay/);
  } finally { await m.unmount(); restore(); }
});
