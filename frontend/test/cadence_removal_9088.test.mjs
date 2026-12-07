/**
 * D9088 (#9088, canvas BD38 to BD44 in D4846-p3) — Build › Cadence: retire or delete a ritual, delete one review.
 * The model's arithmetic first, then the page mounted on a stubbed fetch: the ⋯ menus only for a reader the Worker
 * says may write, the checkbox gate, the figures that move, Eadwyn's proposals, and a refused delete that keeps its
 * choices.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/cadence_removal_9088.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { mountContracts } from './_contracts_dom.mjs';
import FounderBuildCadence from '../src/pages/founder/FounderBuildCadence.jsx';
import {
  adherence, archiveTruncated, figuresAfter, moveWords, removalError, reviewCountWords, ritualProposal, ritualReviews, runProposal,
} from '../src/pages/founder/cadenceRemovalModel.js';

const text = (n) => (n.childNodes?.length ? n.childNodes.map(text).join('') : n.textContent || '');

const RITUALS = [
  { id: 1, name: 'Monday plan', kind: 'plan', frequency: 'weekly', weekday: 1, active: 1 },
  { id: 2, name: 'Friday retro', kind: 'retro', frequency: 'weekly', weekday: 5, active: 1 },
  { id: 3, name: 'Old sync', kind: 'other', frequency: 'weekly', weekday: null, active: 0 },
];
const RUNS = [
  { id: 11, ritual_id: 1, ritual_name: 'Monday plan', ritual_kind: 'plan', run_date: '2026-11-30', state: 'done', outcome: 'Shipped' },
  { id: 12, ritual_id: 1, ritual_name: 'Monday plan', ritual_kind: 'plan', run_date: '2026-11-23', state: 'done', outcome: null },
  { id: 21, ritual_id: 2, ritual_name: 'Friday retro', ritual_kind: 'retro', run_date: '2026-11-27', state: 'done', outcome: 'ok' },
  { id: 22, ritual_id: 2, ritual_name: 'Friday retro', ritual_kind: 'retro', run_date: '2026-11-20', state: 'missed', outcome: null },
];
const STATS = { runs_recorded: 4, done: 3, missed: 1, adherence_pct: 75, templates: 0, templates_customised: 0, avg_retro_minutes: null, retro_target_minutes: null };

// ---------------------------------------------------------------- the model

test('adherence is done over decided, and nothing decided is null, not 0', () => {
  assert.equal(adherence(3, 1), 75);
  assert.equal(adherence(0, 0), null);
  assert.equal(adherence(1, 2), 33);
});

test('a ritual’s reviews are counted from the archive, and a cut archive makes the count a floor', () => {
  assert.deepEqual(ritualReviews(RUNS, 2), { count: 2, done: 1, missed: 1 });
  assert.deepEqual(ritualReviews(RUNS, 3), { count: 0, done: 0, missed: 0 });
  assert.equal(archiveTruncated(STATS, RUNS), false);
  assert.equal(archiveTruncated({ runs_recorded: 600 }, RUNS), true);
  assert.equal(reviewCountWords(1, false), '1 review');
  assert.equal(reviewCountWords(6, true), 'at least 6 reviews');
});

test('the figures after a delete are computed, or Not recorded when the archive is cut', () => {
  const { before, after } = figuresAfter(STATS, { count: 2, done: 2, missed: 0 }, false);
  assert.deepEqual(before, { reviews: 4, adherence: 75 });
  assert.deepEqual(after, { reviews: 2, adherence: 50 });
  assert.equal(moveWords(before.adherence, after.adherence, '%'), '75% → 50%');
  const cut = figuresAfter(STATS, { count: 2, done: 2, missed: 0 }, true);
  assert.deepEqual(cut.after, { reviews: null, adherence: null });
  assert.equal(moveWords(4, null), '4 → Not recorded');
  // Removing the last decided review leaves no adherence, never 0%.
  assert.equal(figuresAfter({ runs_recorded: 1, done: 1, missed: 0, adherence_pct: 100 }, { count: 1, done: 1, missed: 0 }, false).after.adherence, null);
});

test('Eadwyn proposes from the counts only: retire for an active ritual with reviews, Done for a Missed review', () => {
  assert.equal(ritualProposal(RITUALS[0], { count: 0 }), null, 'nothing to keep, nothing proposed');
  assert.equal(ritualProposal(RITUALS[2], { count: 3 }), null, 'a retired ritual is not proposed for retirement');
  const p = ritualProposal(RITUALS[0], { count: 2 });
  assert.equal(p.kind, 'retire');
  assert.match(p.text, /^Retire instead\. Monday plan stops taking reviews, and its 2 reviews stay/);
  assert.match(p.source, /no model run/);
  assert.equal(runProposal(RUNS[0]), null);
  assert.equal(runProposal(RUNS[3]).kind, 'mark_done');
});

test('a refused write is said in words by status, never a bare error', () => {
  assert.match(removalError({ status: 401 }, 'x'), /signed out/);
  assert.match(removalError({ status: 403 }, 'delete this ritual'), /^You can’t delete this ritual: only the venture’s founder or an Admin can\.$/);
  assert.match(removalError({ status: 404 }, 'x'), /already removed/);
  assert.match(removalError({ status: 500 }, 'delete this review'), /^Delete this review failed\. Nothing was removed/);
});

// ---------------------------------------------------------------- mounted

async function page({ canWrite = true, fail = {} } = {}) {
  const previous = globalThis.fetch;
  const calls = [];
  let reads = 0;
  globalThis.fetch = async (u, init = {}) => {
    const p = new URL(String(u), 'http://x').pathname;
    const method = (init.method || 'GET').toUpperCase();
    calls.push(`${method} ${p}${init.body ? ` ${init.body}` : ''}`);
    const key = `${method} ${p}`;
    if (fail[key]) return Response.json({ detail: 'refused' }, { status: fail[key] });
    if (p === '/api/projects') return Response.json([{ id: 7, name: 'Acme' }]);
    if (p === '/api/founder/cadence/starters') return Response.json({ starters: [] });
    if (key === 'GET /api/founder/cadence/7') {
      reads += 1;
      return Response.json({ project_id: 7, store_ready: true, can_write: canWrite, rituals: RITUALS, runs: RUNS, templates: [], stats: STATS });
    }
    return Response.json({ ok: true });
  };
  const m = await mountContracts(React.createElement(FounderBuildCadence), '/build/cadence?project_id=7');
  for (let i = 0; i < 6; i += 1) await m.flush();
  const by = (id) => m.nodes().find((n) => m.props(n)?.['data-testid'] === id);
  const press = async (id) => {
    const n = by(id); assert.ok(n, `no ${id}`);
    assert.ok(!m.props(n).disabled, `${id} is disabled`);
    await act(async () => { await m.props(n).onClick({ stopPropagation() {} }); });
    for (let i = 0; i < 4; i += 1) await m.flush();
  };
  return {
    ...m, calls, by, press, reads: () => reads,
    of: (id) => { const n = by(id); assert.ok(n, `no ${id}`); return text(n); },
    async done() { await m.unmount(); globalThis.fetch = previous; },
  };
}

test('mounted: a reader the Worker says may not write sees no Retire or Delete, and the line that says why', async () => {
  const m = await page({ canWrite: false });
  try {
    assert.equal(m.by('menu-ritual-1'), undefined);
    assert.equal(m.by('menu-run-11'), undefined);
    assert.ok(m.by('button-ritual-edit-1'), 'the page keeps its Edit for the Worker to answer');
    assert.match(m.of('cadence-readonly-note'), /Only the venture’s founder or an Admin can retire or delete\./);
  } finally { await m.done(); }
});

test('mounted: deleting a ritual with reviews names them, moves the figures, and waits for the box', async () => {
  const m = await page();
  try {
    assert.equal(m.by('cadence-readonly-note'), undefined);
    await m.press('menu-ritual-1-open');
    await m.press('menu-ritual-1-delete');
    assert.match(m.of('cadence-delete-leaves'), /^2 reviews leave with it\.$/);
    assert.match(m.of('cadence-moves'), /Reviews archived4 → 2/);
    assert.match(m.of('cadence-moves'), /75% → 50%/);
    assert.ok(m.by('cadence-proposal-retire'), 'Eadwyn proposes Retire instead');
    assert.equal(m.props(m.by('cadence-delete-ritual-go')).disabled, true, 'Delete ritual waits for the box');
    await act(async () => { m.props(m.by('cadence-delete-tick')).onChange({ target: { checked: true } }); });
    await m.press('cadence-delete-ritual-go');
    assert.ok(m.calls.includes('DELETE /api/founder/cadence/rituals/1'));
    assert.match(m.of('cadence-removal-notice'), /Deleted Monday plan and its reviews\. There is no undo\./);
    assert.equal(m.reads(), 2, 'the page is read again after the delete');
  } finally { await m.done(); }
});

test('mounted: a ritual with nothing filed is a plain confirm, and Retire instead goes to the retire write', async () => {
  const m = await page();
  try {
    await m.press('menu-ritual-3-open');
    assert.ok(m.by('menu-ritual-3-restore'), 'a retired ritual offers Restore, not Retire');
    await m.press('menu-ritual-3-delete');
    assert.equal(m.by('cadence-delete-tick'), undefined);
    assert.match(m.text(), /Weekday not recorded/);
    assert.equal(m.props(m.by('cadence-delete-ritual-go')).disabled, false);
    await m.click('Cancel');
    await m.press('menu-ritual-2-open');
    await m.press('menu-ritual-2-delete');
    await m.press('cadence-retire-instead');
    await m.press('cadence-retire-go');
    assert.ok(m.calls.includes('PUT /api/founder/cadence/rituals/2 {"active":0}'));
    assert.ok(!m.calls.some((c) => c.startsWith('DELETE')), 'retire deleted nothing');
  } finally { await m.done(); }
});

test('mounted: a refused delete keeps the confirm and its choices, and says why', async () => {
  const m = await page({ fail: { 'DELETE /api/founder/cadence/runs/22': 403 } });
  try {
    await m.press('menu-run-22-open');
    await m.press('menu-run-22-delete');
    assert.ok(m.by('cadence-proposal-mark_done'), 'a Missed review is proposed for Done');
    await m.press('cadence-delete-run-go');
    assert.match(m.of('cadence-confirm-error'), /only the venture’s founder or an Admin can/);
    assert.ok(m.by('cadence-delete-run-confirm'), 'the confirm stays open');
    assert.equal(m.props(m.by('cadence-delete-run-go')).disabled, false, 'and can be pressed again');
    assert.equal(m.by('cadence-removal-notice'), undefined);
  } finally { await m.done(); }
});

test('mounted: Accept on Mark it Done instead writes Done and deletes nothing', async () => {
  const m = await page();
  try {
    await m.press('menu-run-22-open');
    await m.press('menu-run-22-delete');
    await m.click('Accept');
    for (let i = 0; i < 4; i += 1) await m.flush();
    assert.ok(m.calls.includes('PUT /api/founder/cadence/runs/22 {"state":"done"}'));
    assert.ok(!m.calls.some((c) => c.startsWith('DELETE')));
    assert.match(m.of('cadence-removal-notice'), /marked Done and stays in the archive/);
  } finally { await m.done(); }
});

test('mounted: deleting one Done review names its facts, Not recorded where none', async () => {
  const m = await page();
  try {
    await m.press('menu-run-12-open');
    await m.press('menu-run-12-delete');
    const facts = m.of('cadence-delete-run-confirm');
    assert.match(facts, /StateDone/);
    assert.match(facts, /OutcomeNot recorded/);
    assert.match(facts, /4 → 3/);
    assert.match(facts, /75% → 67%/);
    assert.equal(m.by('cadence-proposal-mark_done'), undefined, 'a Done review gets no Done proposal');
    await m.press('cadence-delete-run-go');
    assert.ok(m.calls.includes('DELETE /api/founder/cadence/runs/12'));
  } finally { await m.done(); }
});
