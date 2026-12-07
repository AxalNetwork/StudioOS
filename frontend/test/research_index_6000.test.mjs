/**
 * D6000 (#6000, V3 and VA03m): the Customer research index on the page. The
 * labelled counts and their windows, Not recorded where the read sent no
 * value, Unavailable with Retry where the table could not be read, the
 * Needs review / Booked / Failed chips setting the table's own filter, each
 * row's Segment, Review and Informed cells (one link per theme and
 * hypothesis), and Retry on a failed transcription: a writer's only, it calls
 * the processing route with the row's session and reads the table again.
 * Invented interviews only.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/research_index_6000.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { renderedText } from './_renderedText.mjs';
import ResearchIndex, { dayLabel, researchChips, researchPhoneRow, researchTiles, windowLabel } from '../src/pages/cycles/ResearchIndex.jsx';
import { retryTranscriptionAction } from '../src/pages/cycles/researchRetry.jsx';
import PhoneModulePage from '../src/pages/cycles/PhoneModulePage.jsx';
import { RecordsTable } from '../src/pages/cycles/CycleModulePage.jsx';
import { adaptRecords } from '../src/pages/cycles/adapters/index.js';
import { cellView } from '../src/pages/cycles/cycleModel.js';
import { cellState } from '../src/pages/cycles/buildSystemStates.js';
import validate from '../src/pages/cycles/defs/validate.jsx';

const h = React.createElement;
const ssr = (el) => renderToStaticMarkup(h(MemoryRouter, null, el));
const COLS = ['Interviewee', 'Company', 'Date', 'ICP fit', 'Recording consent', 'Quotes OK', 'State', 'Review', 'Informed'];
const STATS = {
  logged: 7,
  held_this_month: { value: 2, from: '2026-12-01', to: '2026-12-05' },
  held_last_30d: { value: 4, from: '2026-11-06', to: '2026-12-05' },
  held_undated: 0, awaiting_review: 2, failed: 1, booked: 1, segment: { assigned: 2, held: 5 },
};
const ROWS = [
  { id: 1, interviewee: 'Ada Ready', company: 'Tidewater Freight', date: '2026-12-05', icp_fit: 'strong', state: 'ready', review: 'needs_review', session_id: 41,
    segment: { id: 301, name: 'Mid-size carriers' }, themes: [{ id: 501, title: 'Carrier invoices' }], hypotheses: [{ id: 601, code: 'H1' }], findings: 2 },
  { id: 4, interviewee: 'Di Failed', company: 'Larkspur Haulage', date: '2026-11-30', state: 'failed', review: 'not_expected', session_id: 44,
    segment: null, themes: [], hypotheses: [], findings: 0 },
  { id: 7, interviewee: 'Gi Logged', company: null, date: '2026-12-03', state: 'logged', review: 'no_session', session_id: null,
    segment: null, themes: [], hypotheses: [], findings: 0 },
];
const records = (rows = ROWS) => adaptRecords('validate', 'customer-research', { cols: COLS, rows, total: rows.length, page: 1, page_size: 25, linkable: true });

test('D6000: every count names who it counts and the days it covers', () => {
  assert.equal(dayLabel('2026-12-05'), '5 Dec 2026');
  assert.equal(dayLabel('5 Dec'), null);
  assert.equal(windowLabel({ from: '2026-11-06', to: '2026-12-05' }), '6 Nov 2026 – 5 Dec 2026');
  const tiles = researchTiles(STATS);
  assert.deepEqual(tiles.map((t) => [t.label, t.value, t.note]), [
    ['Interviews held this month', 2, 'Held interviews, 1 Dec 2026 – 5 Dec 2026'],
    ['Held in the previous 30 days', 4, 'Held interviews, 6 Nov 2026 – 5 Dec 2026'],
    ['Awaiting your review', 2, 'Interviews whose latest session has a transcript ready, all time'],
    ['Assigned to a segment', '2 of 5', 'Held interviews, all time'],
  ]);
  assert.match(researchTiles({ ...STATS, held_undated: 3 })[0].note, /3 held with no date are in neither window$/);
  const text = renderedText(ssr(h(ResearchIndex, { module: { records: records(), parts: { stats: STATS } }, query: {}, onQuery() {} })));
  for (const s of ['Interviews held this month', '2 of 5', 'Awaiting your review', '6 Nov 2026 – 5 Dec 2026']) assert.ok(text.includes(s), s);
});

test('D6000: a count the read did not send is Not recorded, never 0', () => {
  const tiles = researchTiles({ logged: 3 });
  assert.deepEqual(tiles.map((t) => t.value), [null, null, null, null]);
  const out = ssr(h(ResearchIndex, { module: { records: records(), parts: { stats: { logged: 3 } } }, query: {}, onQuery() {} }));
  assert.equal((out.match(/Not recorded/g) || []).length, 4);
  assert.doesNotMatch(renderedText(out), /\b0\b/);
});

test('D6000: an unreadable table reads Unavailable with Retry, and draws no counts and no chips', () => {
  let tried = 0;
  const out = ssr(h(ResearchIndex, { module: { records: { state: 'unreadable', rows: [], cols: [], total: null }, parts: {} }, query: {}, onQuery() {}, reload: () => { tried += 1; } }));
  assert.match(out, /data-state="unreadable"/);
  assert.match(renderedText(out), /Unavailable/);
  assert.match(renderedText(out), /could not be read\. This is not a claim that there are none\. Retry/, 'the shared Unavailable, with its Retry');
  assert.doesNotMatch(out, /research-index-count|research-index-chip/);
});

test('D6000: an empty venture shows its zeros and windows, which it can stand behind', () => {
  const zero = { held_this_month: { value: 0, from: '2026-12-01', to: '2026-12-05' }, held_last_30d: { value: 0, from: '2026-11-06', to: '2026-12-05' },
    held_undated: 0, awaiting_review: 0, failed: 0, booked: 0, segment: { assigned: 0, held: 0 } };
  assert.deepEqual(researchTiles(zero).map((t) => t.value), [0, 0, 0, '0 of 0']);
  assert.doesNotMatch(ssr(h(ResearchIndex, { module: { records: records([]), parts: { stats: zero } }, query: {}, onQuery() {} })), /Not recorded|Unavailable/);
});

test('D6000: the chips are the venture-wide queues, each setting the table\'s own filter', () => {
  const chips = researchChips(STATS, {});
  assert.deepEqual(chips.map((c) => [c.label, c.count, c.active]), [['All', null, true], ['Needs review', 2, false], ['Booked', 1, false], ['Failed', 1, false]]);
  assert.deepEqual(chips.find((c) => c.key === 'needs_review').patch, { review: 'needs_review', stage: '' });
  assert.deepEqual(chips.find((c) => c.key === 'booked').patch, { review: '', stage: 'booked' });
  assert.equal(researchChips(STATS, { review: 'failed' }).find((c) => c.active).key, 'failed');
  // A pressed chip keeps the rest of the query and goes back to page 1.
  let next = null;
  const el = ResearchIndex({ module: { records: records(), parts: { stats: STATS } }, query: { q: 'ada', page: 3, filter: { icp: 'strong' } }, onQuery: (q) => { next = q; } });
  const group = React.Children.toArray(el.props.children)[1];
  const needs = React.Children.toArray(group.props.children).find((b) => b.props['data-key'] === 'needs_review');
  needs.props.onClick();
  assert.deepEqual(next, { q: 'ada', page: 1, filter: { icp: 'strong', review: 'needs_review', stage: '' } });
});

test('D6000: the segment under ICP fit, Review and Informed cells; each theme and hypothesis is its own link', () => {
  const recs = records();
  assert.deepEqual(recs.cols.slice(7).map((c) => c.key), ['review', 'informed']);
  const [ada, di, gi] = recs.rows;
  // V3 draws the segment under the fit ("Fits · Mid-size 3PL"); an unrecorded fit still says Not recorded.
  assert.deepEqual(cellView(ada.cells.icp_fit), { text: 'Strong', tone: 'ok', href: null, note: ['Segment: Mid-size carriers'] });
  assert.deepEqual(cellView(di.cells.icp_fit), { text: 'Not recorded', tone: null, href: null, note: ['No segment'] });
  assert.equal(cellState(di.cells.icp_fit).state, 'not_recorded');
  assert.deepEqual(cellView(ada.cells.review), { text: 'Needs review', tone: 'warn', href: null });
  assert.equal(cellView(di.cells.review).text, 'Not expected yet');
  assert.equal(cellView(gi.cells.review).text, 'No session to review');
  assert.deepEqual(cellView(ada.cells.informed).links, [
    { text: 'Carrier invoices', href: '/validate/problem-discovery/501' },
    { text: 'H1', href: '/validate/experiments/601' },
    { text: '2 findings accepted', href: null },
  ]);
  assert.equal(cellView(di.cells.informed).text, 'Nothing yet');
  // An older read with none of these fields is Not recorded, never "No segment" or "Nothing yet".
  const old = records([{ id: 9, interviewee: 'Old Read', state: 'reviewed' }]).rows[0];
  for (const k of ['icp_fit', 'review', 'informed']) assert.equal(cellView(old.cells[k]).nr, true, k);
  assert.equal(cellView(old.cells.icp_fit).note, undefined, 'no segment field, no note');
  // The row itself opens the interview (as the page links it); the theme and hypothesis links stay drawn above it.
  const html = ssr(h(RecordsTable, { title: 'Interviews', records: recs, rowHref: (r) => `/validate/customer-research/${r.recordId}` }));
  assert.match(html, /href="\/validate\/problem-discovery\/501"/);
  assert.match(html, /href="\/validate\/experiments\/601"/);
  // The note stays under a Not recorded fit, and under a pill.
  assert.match(html, /data-testid="cell-note">No segment</);
  assert.match(html, /data-testid="cell-note">Segment: Mid-size carriers</);
  // The fit and its note take the room the date can spare; the other columns keep their share.
  assert.match(html, /--cols:minmax\(0,1\.6fr\) minmax\(0,1fr\) minmax\(0,0\.8fr\) minmax\(0,1\.3fr\) minmax\(0,1fr\)/);
});

test('D6000: Retry is a writer\'s, on a failed row with a session; it runs the retry, then reads the table again', async () => {
  const rows = records().rows;
  const failed = rows.find((r) => r.state === 'failed');
  assert.equal(failed.sessionId, '44');
  const calls = [];
  let reloads = 0;
  const ctx = { canWrite: true, projectId: 1, openDialog: () => {}, reload: () => { reloads += 1; } };
  const run = async (id) => { calls.push(id); };
  assert.equal(retryTranscriptionAction(failed, { ...ctx, canWrite: false }, run), null, 'a reader gets no Retry');
  assert.equal(retryTranscriptionAction({ ...failed, sessionId: null }, ctx, run), null, 'no session id, no Retry');
  assert.equal(retryTranscriptionAction(rows[0], ctx, run), null, 'only a failed row');
  const act = retryTranscriptionAction(failed, ctx, run);
  assert.equal(act.text, 'Retry');
  assert.equal(act.label, 'Retry the transcription for Di Failed');
  await act.onClick();
  assert.deepEqual(calls, ['44']);
  assert.equal(reloads, 1);
  // The page's own row action: Retry for the failed row, Move stage for the others.
  const viaDef = validate.rowActions.get('customer-research');
  assert.equal(viaDef(failed, ctx).text, 'Retry');
  assert.equal(viaDef(rows[0], ctx).text, 'Move stage');
});

test('D6000: a refused retry shows the Worker\'s sentence and reads nothing again', async () => {
  const failed = records().rows.find((r) => r.state === 'failed');
  let dialog = null, reloads = 0;
  const ctx = { canWrite: true, projectId: 1, openDialog: (d) => { dialog = d; }, reload: () => { reloads += 1; } };
  await retryTranscriptionAction(failed, ctx, async () => { throw new Error('This session is still being processed.'); }).onClick();
  assert.equal(reloads, 0);
  assert.match(renderedText(renderToStaticMarkup(dialog)), /This session is still being processed\./);
});

test('D6000 VA03m: on a phone each interview shows its review state, and a failed row\'s tap is Retry', () => {
  const recs = records();
  assert.deepEqual(researchPhoneRow(recs.cols, recs.rows[0]), { title: 'Ada Ready', description: 'Tidewater Freight · 2026-12-05', pill: { label: 'Needs review', tone: 'warn' } });
  assert.deepEqual(researchPhoneRow(recs.cols, recs.rows[1]).pill, { label: 'Failed', tone: 'danger' });
  const ctx = { canWrite: true, projectId: 1, openDialog: () => {}, reload: () => {} };
  const rowAction = (row) => validate.rowActions.get('customer-research')(row, ctx);
  const out = ssr(h(PhoneModulePage, {
    cycle: 'validate', slug: 'customer-research', search: '?project_id=1', rowAction, phoneRow: researchPhoneRow,
    data: { module: { name: 'Customer research', records_title: 'Interviews' }, card: { slug: 'customer-research', name: 'Customer research', state: 'ok' }, records: recs },
  }));
  const text = renderedText(out);
  assert.match(text, /Di Failed/);
  assert.match(out, /<button[^>]*data-testid="phone-module-row"[^>]*>(?:(?!<\/button>).)*Di Failed(?:(?!<\/button>).)*Retry/s, 'the failed row is a button that says Retry');
  assert.match(out, /<a[^>]*data-testid="phone-module-row"[^>]*href="\/validate\/customer-research\/1\?project_id=1"/, 'the others still open their interview');
  assert.doesNotMatch(out, /href="\/validate\/customer-research\/4/, 'the failed row is not a link');
});
