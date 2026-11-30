/**
 * #8977 review A and B (D7729-p2) — Research Markets says what a failed write did.
 *
 * A: New market research says "Nothing was created" only when the Worker says every write was undone (or refused
 * it). An unknown outcome (`save_outcome_unknown`, `rolled_back: null`, or no answer at all) keeps the draft and the
 * request id, and Create again sends that same request id, so a project the lost answer hid is found, not made twice.
 * B: Mark as beachhead is one request (`replaceBeachhead`), never a clear and a set; a conflict keeps the original
 * beachhead; a write that succeeded and whose reload failed says it was saved.
 *
 * The pages are the real files, mounted; only lib/api modules are stubbed. Made-up data.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/research_markets_review_8977.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { Route, Routes } from 'react-router-dom';
import MyResearch from '../src/pages/research/MyResearch.jsx';
import ResearchProject from '../src/pages/research/ResearchProject.jsx';
import { api } from '../src/lib/api.js';
import { researchProjectsApi } from '../src/lib/api/researchProjects.js';
import { researchStudiesApi } from '../src/lib/api/researchStudies.js';
import { researchMarketsApi } from '../src/lib/api/researchMarkets.js';
import { researchProjectFindingsApi } from '../src/lib/api/researchProjectFindings.js';
import { newMarketResearchHref } from '../src/pages/research/marketDirectoryExport.js';
import { beachheadBody, writeOutcome } from '../src/pages/research/study/studyModel.js';
import { mountContracts } from './_contracts_dom.mjs';

const h = React.createElement;
const byTid = (ui, id) => ui.nodes().find((n) => ui.props(n)?.['data-testid'] === id) || null;
const textOf = (n) => (!n ? '' : n.nodeType === 3 ? n.textContent || '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
const settle = async (m) => { for (let i = 0; i < 6; i += 1) await m.flush(); };
const press = async (m, id) => { await act(async () => { m.props(byTid(m, id)).onClick({ preventDefault() {}, stopPropagation() {} }); }); await settle(m); };
const submit = async (m) => { await act(async () => { m.props(byTid(m, 'form-new-research')).onSubmit({ preventDefault() {} }); }); await settle(m); };

function stub(obj, over) {
  const real = { ...obj };
  Object.assign(obj, over);
  return () => Object.assign(obj, real);
}
/** An error as lib/api.js throws it: the sentence, the status, the code and the body. */
const apiError = (status, code, message, data = {}) => Object.assign(new Error(message), { status, code, data: { error: code, message, ...data } });
const studyRead = (over = {}) => ({ study: null, venture: null, segments: [], archived_segments: [], ...over });
const ORIGIN = { market: 'dental-practice-software', sector: null, country: ['DE', 'FR'], fresh: '30', src: 'named' };
const UNKNOWN = () => apiError(503, 'save_outcome_unknown', 'The save may not have finished. Check My Research before saving again.', { rolled_back: null });

test('writeOutcome: only an undone batch or a refusal is "nothing"; an unknown outcome or no answer is unknown', () => {
  // Mutations checked: rolled_back: null read as undone; a network failure read as refused; a 500 save_rolled_back read as unknown.
  assert.equal(writeOutcome(UNKNOWN()), 'unknown');
  assert.equal(writeOutcome(apiError(500, 'save_rolled_back', 'Nothing was saved.', { rolled_back: true })), 'rolled_back');
  assert.equal(writeOutcome(apiError(409, 'beachhead_changed', 'The segments changed.')), 'refused');
  assert.equal(writeOutcome(new TypeError('Failed to fetch')), 'unknown', 'no answer at all');
  assert.equal(writeOutcome(apiError(500, 'internal', 'Server error')), 'unknown', 'a 500 that does not say it was undone');
  assert.deepEqual(beachheadBody({ uid: 'b', version: 3 }, [{ uid: 'a', beachhead: true, version: 7 }, { uid: 'b', beachhead: false, version: 3 }]),
    { version: 3, replaces: { uid: 'a', version: 7 } });
  assert.deepEqual(beachheadBody({ uid: 'b', version: 3 }, [{ uid: 'b', beachhead: false, version: 3 }]), { version: 3, replaces: null });
});

async function mountNew(createWithStudy, create) {
  const restore = [
    stub(researchProjectsApi, { list: async () => ({ items: [], archived_count: 0 }), ...(create ? { create } : {}) }),
    stub(researchMarketsApi, { get: async () => ({ item: { name: 'Dental practice software' } }) }),
    stub(researchStudiesApi, { createWithStudy }),
  ];
  const tree = h(Routes, null,
    h(Route, { path: '/research/projects', element: h(MyResearch) }),
    h(Route, { path: '/research/projects/:uid/study/:section?', element: h('p', { 'data-testid': 'landed' }, 'study') }));
  const m = await mountContracts(tree, newMarketResearchHref('Dental software', ORIGIN), { id: 1, role: 'founder' });
  await settle(m);
  return { m, restore: () => restore.forEach((r) => r()) };
}

for (const [label, failure] of [['save_outcome_unknown with rolled_back: null', UNKNOWN], ['a response lost after commit', () => new TypeError('Failed to fetch')]]) {
  test(`#8977 A: ${label} never says "Nothing was created"; Create again sends the same request id and finds the saved project`, async () => {
    // Mutations checked: writeOutcome(err) === 'unknown' replaced by false → "Nothing was created." is drawn; a fresh
    // request id per press → the two ids differ and the Worker could create twice.
    const sent = [];
    let saved = false;
    const { m, restore } = await mountNew(async (body) => {
      sent.push(body);
      if (sent.length === 1) { saved = true; throw failure(); } // the first press committed; its answer was lost
      return { project: { uid: 'p-first' }, repeat: saved, ...studyRead() };
    });
    try {
      await submit(m);
      const said = textOf(byTid(m, 'status-project-create-failed'));
      assert.match(said, /This may have been created\./);
      assert.doesNotMatch(said, /Nothing was created/);
      assert.match(said, /What you typed is kept/);
      assert.equal(m.props(byTid(m, 'input-project-question')).value, 'Dental software', 'the draft is kept');
      assert.match(textOf(byTid(m, 'button-create-project')), /Check and create again/);
      assert.equal(Boolean(byTid(m, 'landed')), false);
      await submit(m);
      assert.equal(sent.length, 2);
      assert.equal(sent[1].request_id, sent[0].request_id, 'the same request id, so the Worker answers with the first project');
      assert.ok(byTid(m, 'landed'), 'the saved project opens');
    } finally { await m.unmount(); restore(); }
  });
}

test('#8977 A: a confirmed rollback still says "Nothing was created"', async () => {
  const { m, restore } = await mountNew(async () => { throw apiError(500, 'save_rolled_back', 'Nothing was saved: every write of this save was undone.', { rolled_back: true }); });
  try {
    await submit(m);
    assert.match(textOf(byTid(m, 'status-project-create-failed')), /Nothing was created\..*undone/);
    assert.match(textOf(byTid(m, 'button-create-project')), /^Create again$/);
  } finally { await m.unmount(); restore(); }
});

// ---- Mark as beachhead ---------------------------------------------------------------------------------------------

const PROJECT = { uid: 'p1', title: 'Dental study', question: 'Is it a market?', objective: null, scope: 'Germany', exclusions: null, status: 'in_progress', archived_at: null, updated_at: '2026-11-20 10:00:00' };
const STUDY = { product: 'Booking', product_boundary: null, business_model: null, decision: null, horizon_months: null, version: 1, origin: null };
const SEG = (uid, name, beachhead, version) => ({ uid, name, beachhead, customer_countries: [], industry_codes: [], validate_segment: null, version, archived: false });

async function mountSegments({ read, over }) {
  const restore = [
    stub(researchProjectsApi, { read: async () => ({ item: PROJECT, evidence: [], collections: [], sessions: [], answers: [] }) }),
    stub(researchProjectFindingsApi, { list: async () => ({ items: [], proposals: [], passages: [], evidence: [] }) }),
    stub(researchStudiesApi, { read, ...over }),
    stub(api.research, { documents: async () => ({ items: [] }), collections: async () => ({ items: [] }) }),
  ];
  const tree = h(Routes, null, h(Route, { path: '/research/projects/:uid/study/:section?', element: h(ResearchProject, { tab: 'study' }) }));
  const m = await mountContracts(tree, '/research/projects/p1/study/scope', { id: 1, role: 'founder' });
  await settle(m);
  return { m, restore: () => restore.forEach((r) => r()) };
}

test('#8977 B: Mark as beachhead is one request naming the beachhead it replaces; a conflict keeps the original', async () => {
  // Mutations checked: the old clear-then-set (two saveSegment calls) → saveSegment is called; beachheadBody without
  // replaces → the Worker cannot version-check the old row.
  const calls = [];
  let rows = [SEG('a', 'Solo practices', true, 4), SEG('b', 'Group practices', false, 2)];
  const { m, restore } = await mountSegments({
    read: async () => studyRead({ study: STUDY, segments: rows }),
    over: {
      saveSegment: async (...a) => { calls.push(['saveSegment', ...a]); return { segment: {} }; },
      replaceBeachhead: async (uid, segUid, body) => {
        calls.push(['replaceBeachhead', uid, segUid, body]);
        throw apiError(409, 'beachhead_changed', 'The segments changed since you read them. Nothing was changed: read them again before choosing the beachhead.');
      },
    },
  });
  try {
    await press(m, 'button-beachhead-b');
    assert.deepEqual(calls, [['replaceBeachhead', 'p1', 'b', { version: 2, replaces: { uid: 'a', version: 4 } }]], 'one request, no separate clear');
    const failed = textOf(byTid(m, 'status-segments-failed'));
    assert.match(failed, /Nothing was changed/);
    assert.ok(byTid(m, 'segment-beachhead-a'), 'the original beachhead is still drawn after the reload');
    assert.equal(Boolean(byTid(m, 'segment-beachhead-b')), false);
  } finally { await m.unmount(); restore(); }
});

test('#8977 B: an unknown outcome says it may have been saved; a write whose reload failed says Saved, never "Nothing was changed"', async () => {
  // Mutation checked: run() with the reload inside the write's try → the failed reload reads "Nothing was changed."
  let rows = [SEG('a', 'Solo practices', true, 4), SEG('b', 'Group practices', false, 2)];
  let readFails = false;
  let outcome = 'unknown';
  const { m, restore } = await mountSegments({
    read: async () => { if (readFails) throw new TypeError('Failed to fetch'); return studyRead({ study: STUDY, segments: rows }); },
    over: {
      replaceBeachhead: async () => {
        if (outcome === 'unknown') throw UNKNOWN();
        rows = [SEG('a', 'Solo practices', false, 5), SEG('b', 'Group practices', true, 3)];
        readFails = true;
        return { segment: rows[1], replaced: rows[0], rolled_back: false };
      },
    },
  });
  try {
    await press(m, 'button-beachhead-b');
    const unknown = textOf(byTid(m, 'status-segments-failed'));
    assert.match(unknown, /may have been saved/);
    assert.doesNotMatch(unknown, /Nothing was changed/);
    outcome = 'saved';
    await press(m, 'button-beachhead-b');
    const saved = textOf(byTid(m, 'status-segments-failed'));
    assert.match(saved, /Saved\..*could not be read again/);
    assert.doesNotMatch(saved, /Nothing was changed/);
  } finally { await m.unmount(); restore(); }
});
