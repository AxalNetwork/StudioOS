/**
 * D7735 (#7735) — Report and monitoring, first slice: versions, opening a version, Take version and the two files.
 * The fixtures copy the shapes the Worker returned for #7727's harness (captured on main 6bb787cf28): a parts map keyed
 * by name, `state` on eleven parts, `recorded` on needs_review, `later_version_exists` on a version read, and the
 * Worker's own filenames on each file.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import React, { act } from 'react';
import { readFileSync } from 'node:fs';
import ReportAndMonitoring from '../src/pages/research/study/sections/ReportAndMonitoring.jsx';
import { researchStudyReportsApi } from '../src/lib/api/researchStudyReports.js';
import { researchStudyReviewsApi } from '../src/lib/api/researchStudyReviews.js';
import { researchStudyStatusApi } from '../src/lib/api/researchStudyStatus.js';
import { researchStudyRefsApi } from '../src/lib/api/researchStudyRefs.js';
import {
  REPORT_PARTS, exportTarget, historyView, needsReviewView, partRow, reasonWords, reportView, reviewRef, takeLabel, takenDate,
  versionsView, withheldReason, exportScope, EXPORT_FILES, readFor } from '../src/pages/research/study/studyReportRead.js';
import { mountContracts } from './_contracts_dom.mjs';
import MyResearch from '../src/pages/research/MyResearch.jsx';
import { researchProjectsApi } from '../src/lib/api/researchProjects.js';
import { mergeReviewCounts, reviewBadge, reviewBatches } from '../src/pages/research/researchProjects.js';

const textOf = (n) => (!n ? '' : n.childNodes?.length ? n.childNodes.map(textOf).join('') : n.textContent || '');
const ok = (value) => ({ status: 'ok', value });

const PARTS = {
  scope: { state: 'recorded', project: { title: '[Sample study]' }, study: { product: 'Ledger tool' } },
  decision: { state: 'not_recorded', reason: 'No decision recorded' },
  questions: { state: 'recorded', counts: { total: 1, answered: 1, open: 0, set_aside: 0 }, answered: [] },
  findings: { state: 'recorded', source_facts: [] },
  observations: { state: 'recorded', items: [{ ref_uid: 'r1', kind: 'market_observation', state: 'ok' }] },
  sizing: { state: 'not_recorded', reason: 'No sizing version referenced' },
  alternatives: { state: 'recorded', items: [{ uid: 'a1' }, { uid: 'a2' }] },
  customer_evidence: { venture_project_id: 81, state: 'recorded', groups: [{ segment: 'Segment A' }], withheld: { gone: 1, refused: 2 } },
  entry_plan: { state: 'withheld', reason: 'venture_not_readable' },
  brief: { state: 'recorded', brief_version: 1, sections: [] },
  completeness: { state: 'recorded', recorded: true, topics: [] },
  needs_review: { recorded: true, references: [{ uid: 'x' }], findings_question_changed: [] },
};
const VERSIONS = { versions: [
  { uid: 'v2uid', version: 2, part_count: 12, bytes: 8532, taken_at: '2026-12-10 00:25:48', taken_by: '[Owner]' },
  { uid: 'v1uid', version: 1, part_count: 12, bytes: 8532, taken_at: '2026-11-02 09:00:00', taken_by: '[Owner]' },
] };
const versionRead = (n, latest = 2) => ({ uid: `v${n}uid`, version: n, part_count: 12, bytes: 8532, taken_at: '2026-11-02 09:00:00',
  taken_by: '[Owner]', later_version_exists: latest > n, latest_version: latest, parts: PARTS });
// Needs review, shaped as #7726's read returned it (captured on main 6bb787cf28).
const NR_EMPTY = { recorded: true, references: [], findings_question_changed: [] };
const REF_NEWER = { ref_uid: 'ref-obs', kind: 'market_observation', state: 'ok', reasons: ['newer_version'], topic: 'size',
  label: 'Population · FRA · 2024', pinned_version: '1', current_version: '2', superseded_inputs: [],
  questions: [{ uid: 'q1', topic: 'size', status: 'open', text: 'What about size?', direction: 'supports' }],
  decisions: [{ uid: 'd1', outcome: 'Test further', direction: 'context' }], can_acknowledge: true, can_remove: true };
const REF_SIZING = { ref_uid: 'ref-size', kind: 'sizing_version', state: 'ok', reasons: ['inputs_superseded'], label: 'Sizing version 1',
  pinned_version: '1', current_version: '1', superseded_inputs: [{ scenario: 'base', input_key: 'population', estimate_no: 1, used: true,
    observation_id: 3, newest_observation_id: 4, newest_vintage: 'v2', newest_period: '2027' }], questions: [], decisions: [], can_acknowledge: true, can_remove: true };
const REF_REFUSED = { ref_uid: 'ref-refused', kind: 'sizing_version', state: 'refused', reasons: ['refused'], superseded_inputs: [],
  questions: [{ uid: 'q2', topic: 'size', status: 'open', text: 'Q2', direction: 'supports' }], decisions: [], can_acknowledge: false, can_remove: true };
const REF_GONE = { ref_uid: 'ref-gone', kind: 'channel_reading', state: 'gone', reasons: ['gone'], label: 'Search ads, 2026-09',
  pinned_version: '2026-09', current_version: null, superseded_inputs: [], questions: [], decisions: [], can_acknowledge: false, can_remove: true };
const FINDING = { link_uid: 'link-1', finding_uid: 'finding-one', finding_kind: 'conclusion', direction: 'supports', question_uid: 'q3',
  question_topic: 'demand', question_text: 'Who pays, and how often?', finding_removed: false };
const HISTORY = { reviews: [{ uid: 'rv1', ref_uid: 'ref-obs', kind: 'market_observation', ref_removed: false, earlier_version: '1', new_version: '2',
  inputs_seen: 0, note: 'Checked v2; the decision holds.', reviewed_at: '2026-12-10 00:41:25', earlier: { state: 'ok', label: 'Population · FRA · 2024' } }],
  total: 1, limit: 20, offset: 0 };

const refused = (status, code, message) => Object.assign(new Error(message), { status, code });

// ── The pure reading ──────────────────────────────────────────────────────────────────

test('the twelve parts keep the Worker’s order and read each state as the Worker gives it', () => {
  assert.deepEqual(REPORT_PARTS.map(([k]) => k), ['scope', 'decision', 'questions', 'findings', 'observations', 'sizing',
    'alternatives', 'customer_evidence', 'entry_plan', 'brief', 'completeness', 'needs_review']);
  const v = reportView(ok({ version: null, parts: PARTS }));
  assert.equal(v.state, 'value');
  assert.equal(v.frozen, false);
  assert.deepEqual(v.rows.map((r) => [r.key, r.state, r.reason, r.count, r.withheldItems]), [
    ['scope', 'recorded', null, null, 0],
    ['decision', 'not_recorded', 'No decision recorded', null, 0],
    ['questions', 'recorded', null, 1, 0],
    ['findings', 'recorded', null, null, 0],
    ['observations', 'recorded', null, 1, 0],
    ['sizing', 'not_recorded', 'No sizing version referenced', null, 0],
    ['alternatives', 'recorded', null, 2, 0],
    ['customer_evidence', 'recorded', null, 1, 3],
    ['entry_plan', 'withheld', 'you cannot read this part of the linked venture', null, 0],
    ['brief', 'recorded', null, null, 0],
    ['completeness', 'recorded', null, null, 0],
    ['needs_review', 'recorded', null, 1, 0],
  ]);
});

test('a part missing from the read says so, needs_review is read on its own shape, an unknown reason is kept', () => {
  assert.equal(partRow('decision', undefined, 2).state, 'missing');
  assert.equal(partRow('decision', { state: 'mystery' }, 2).state, 'missing');
  // Mutation checked: reading needs_review by `state` turns a recorded read into "missing".
  assert.deepEqual(partRow('needs_review', { recorded: true, references: [], findings_question_changed: [{}, {}] }, 12).count, 2);
  assert.equal(partRow('needs_review', { recorded: false }, 12).state, 'not_recorded');
  assert.equal(withheldReason('venture_gone'), 'the linked venture was deleted');
  assert.equal(withheldReason('source_said_no'), 'source said no');
});

test('a failed or shapeless read is Unavailable, never an empty report or an empty list', () => {
  assert.equal(reportView({ status: 'failed', error: new Error('x') }).state, 'unavailable');
  assert.equal(reportView(ok({ version: 1 })).state, 'unavailable');
  assert.equal(versionsView({ status: 'failed' }).state, 'unavailable');
  assert.equal(versionsView(ok({})).state, 'unavailable');
  assert.deepEqual(versionsView(ok({ versions: [] })), { state: 'none', rows: [], latest: 0 });
  assert.equal(reportView({ status: 'loading' }).state, 'loading');
});

test('versions newest first; the next number, and which version exports', () => {
  const v = versionsView(ok({ versions: [...VERSIONS.versions].reverse() }));
  assert.deepEqual(v.rows.map((r) => [r.version, r.date, r.author]), [[2, '10 Dec 2026', '[Owner]'], [1, '2 Nov 2026', '[Owner]']]);
  assert.equal(takeLabel(v), 'Take version 3');
  assert.equal(takeLabel(versionsView(ok({ versions: [] }))), 'Take version 1');
  assert.equal(takeLabel(versionsView({ status: 'failed' })), 'Take version');
  assert.equal(exportTarget(null, v), 2);
  assert.equal(exportTarget(1, v), 1);
  assert.equal(exportTarget(null, versionsView(ok({ versions: [] }))), null);
  assert.equal(exportTarget(null, versionsView({ status: 'failed' })), null);
  assert.equal(takenDate('not a date'), 'not a date');
  assert.equal(takenDate(null), null);
});

test('a frozen version names itself and a newer one; the newest does not', () => {
  const old = reportView(ok(versionRead(1)));
  assert.deepEqual([old.frozen, old.version, old.later, old.author], [true, 1, 2, '[Owner]']);
  assert.equal(reportView(ok(versionRead(2))).later, null);
});

// ── Mounted ───────────────────────────────────────────────────────────────────────────

async function mount(t, over = {}, props = {}) {
  const calls = { versions: 0, live: 0, version: [], take: 0, md: [], csv: [], signals: [], review: 0, history: 0, ack: [], remove: [] };
  const fn = (name, impl) => t.mock.method(researchStudyReportsApi, name, impl);
  t.mock.method(researchStudyStatusApi, 'needsReview', async () => { calls.review += 1; return over.review ? over.review(calls.review) : NR_EMPTY; });
  t.mock.method(researchStudyStatusApi, 'reviewHistory', async () => { calls.history += 1; return over.history ? over.history(calls.history) : { reviews: [], total: 0, limit: 20, offset: 0 }; });
  t.mock.method(researchStudyStatusApi, 'acknowledge', async (uid, ref, note) => { calls.ack.push([uid, ref, note]); return over.ack ? over.ack() : { review: { uid: 'rv1' } }; });
  t.mock.method(researchStudyRefsApi, 'remove', async (uid, ref) => { calls.remove.push([uid, ref]); return over.remove ? over.remove() : { removed: true }; });
  // The reviewers of a version have their own suite (study_reviewers_7735): here nobody is named.
  t.mock.method(researchStudyReviewsApi, 'reviewers', async (uid, n) => ({ version: n, limit: 20, shares: [], reviews: [] }));
  t.mock.method(researchStudyReviewsApi, 'candidates', async (uid, n) => ({ version: n, candidates: [] }));
  fn('versions', async (uid) => { calls.versions += 1; assert.equal(uid, 'study-one'); return over.versions ? over.versions(calls.versions) : VERSIONS; });
  fn('live', async () => { calls.live += 1; return over.live ? over.live(calls.live) : { version: null, parts: PARTS }; });
  fn('version', async (uid, n) => { calls.version.push(n); return over.version ? over.version(n, calls.version.length) : versionRead(n); });
  fn('takeVersion', async () => { calls.take += 1; return over.take ? over.take() : { uid: 'v3uid', version: 3, parts: REPORT_PARTS.map(([k]) => k) }; });
  fn('downloadMarkdown', async (uid, n, opts) => { calls.md.push([uid, n]); calls.signals.push(opts?.signal); return over.md ? over.md(n) : { filename: `study-report-${uid}-v${n}.md` }; });
  fn('downloadEvidenceCsv', async (uid, n, opts) => { calls.csv.push([uid, n]); calls.signals.push(opts?.signal); return over.csv ? over.csv(n, calls.csv.length) : { filename: `study-report-${uid}-v${n}-evidence.csv` }; });
  const ui = await mountContracts(React.createElement(ReportAndMonitoring, { projectUid: 'study-one', archived: false, ...props }));
  t.after(() => ui.unmount());
  for (let i = 0; i < 4; i += 1) await ui.flush();
  const byTid = (id) => ui.nodes().find((n) => ui.props(n)?.['data-testid'] === id) || null;
  const press = async (id) => {
    const node = byTid(id); assert.ok(node, id);
    await act(async () => { ui.props(node).onClick({ preventDefault() {}, stopPropagation() {} }); });
    for (let i = 0; i < 4; i += 1) await ui.flush();
  };
  const retry = async (scope) => {
    const node = scope ? ui.nodes().find((n) => n.tagName === 'BUTTON' && /Retry/.test(textOf(n)) && isIn(n, scope)) : null;
    assert.ok(node, 'Retry in ' + scope);
    await act(async () => { ui.props(node).onClick({ preventDefault() {}, stopPropagation() {} }); });
    for (let i = 0; i < 4; i += 1) await ui.flush();
  };
  const isIn = (n, id) => { for (let p = n; p; p = p.parentNode) if (ui.props(p)?.['data-testid'] === id) return true; return false; };
  return { ui, calls, byTid, press, retry, text: (id) => textOf(byTid(id)) };
}

test('on screen: the live assembly, the versions with number, date and author, and Take version 3', async (t) => {
  const m = await mount(t);
  assert.match(m.text('report-eyebrow'), /Assembled now · not a version/);
  assert.match(m.text('report-version-2'), /2.*10 Dec 2026.*\[Owner\]/);
  assert.match(m.text('report-version-1'), /1.*2 Nov 2026/);
  assert.equal(m.text('report-take'), 'Take version 3');
  assert.match(m.text('report-part-decision'), /Not recorded/);
  assert.match(m.text('report-part-entry_plan'), /Withheld: you cannot read this part of the linked venture/);
  assert.match(m.text('report-part-customer_evidence'), /1 item · 3 withheld/);
  // The live assembly exports the newest version; only a numbered version downloads.
  assert.equal(m.text('report-export').startsWith('Export version 2'), true);
});

test('opening an older version reads it, says a newer one exists, and exports that version under the Worker’s filenames', async (t) => {
  const m = await mount(t);
  await m.press('report-open-1');
  assert.deepEqual(m.calls.version, [1]);
  assert.match(m.text('report-eyebrow'), /Version 1 · frozen/);
  assert.match(m.text('report-later-version'), /A newer version exists: 2/);
  assert.match(m.text('report-export'), /^Export version 1/);
  await m.press('report-download-md');
  await m.press('report-download-csv');
  assert.deepEqual(m.calls.md, [['study-one', 1]]);
  assert.deepEqual(m.calls.csv, [['study-one', 1]]);
  assert.match(m.text('report-download-saved-md'), /Saved study-report-study-one-v1\.md/);
  assert.match(m.text('report-download-saved-csv'), /Saved study-report-study-one-v1-evidence\.csv/);
  await m.press('report-show-live');
  assert.match(m.text('report-eyebrow'), /Assembled now/);
  assert.equal(m.calls.live, 2);
});

test('a refused download shows the Worker’s sentence and saves nothing', async (t) => {
  const m = await mount(t, { md: () => { throw refused(404, 'report_version_not_found', 'This project has no report version with that number.'); } });
  await m.press('report-download-md');
  assert.match(m.text('report-download-failed-md'), /Download unavailable: This project has no report version with that number\./);
  assert.equal(m.byTid('report-download-saved-md'), null);
});

test('failed reads are Unavailable with Retry, never an empty list or report; Retry reads again', async (t) => {
  const m = await mount(t, {
    versions: (n) => { if (n === 1) throw refused(503, null, 'read failed'); return VERSIONS; },
    live: (n) => { if (n === 1) throw refused(503, null, 'read failed'); return { version: null, parts: PARTS }; },
  });
  assert.match(m.text('report-versions'), /Report versions could not be read/);
  assert.equal(m.byTid('report-version-list'), null);
  assert.match(m.text('study-report'), /could not be read/);
  assert.equal(m.byTid('report-parts'), null);
  assert.equal(m.text('report-take'), 'Take version', 'no guessed number while the list is unreadable');
  assert.match(m.text('report-export'), /Only a numbered version downloads/);
  await m.retry('report-versions');
  assert.equal(m.calls.versions, 2);
  assert.ok(m.byTid('report-version-2'));
  await m.retry('study-report');
  assert.equal(m.calls.live, 2);
  assert.ok(m.byTid('report-parts'));
});

test('no version yet: None in the list, no download, Take version 1', async (t) => {
  const m = await mount(t, { versions: () => ({ versions: [] }) });
  assert.match(m.text('report-versions'), /No version taken yet/);
  assert.equal(m.byTid('report-download-md'), null);
  assert.match(m.text('report-export-none'), /Only a numbered version downloads/);
  assert.equal(m.text('report-take'), 'Take version 1');
});

test('taking a version freezes it, re-reads the list and opens the new version', async (t) => {
  let list = VERSIONS;
  const m = await mount(t, {
    versions: () => list,
    take: () => { list = { versions: [{ uid: 'v3uid', version: 3, taken_at: '2026-12-10 01:00:00', taken_by: '[Owner]' }, ...VERSIONS.versions] }; return { uid: 'v3uid', version: 3 }; },
    version: (n) => versionRead(n, 3),
  });
  await m.press('report-take');
  assert.equal(m.calls.take, 1);
  assert.equal(m.calls.versions, 2);
  assert.match(m.text('report-taken'), /Version 3 taken and frozen/);
  assert.deepEqual(m.calls.version, [3]);
  assert.match(m.text('report-eyebrow'), /Version 3 · frozen/);
  assert.equal(m.byTid('report-later-version'), null);
  assert.equal(m.text('report-take'), 'Take version 4');
});

test('a refused take shows the Worker’s sentence', async (t) => {
  const m = await mount(t, { take: () => { throw refused(403, 'support_read_only', 'Support sessions cannot change research studies.'); } });
  await m.press('report-take');
  assert.match(m.text('report-take-failed'), /Support sessions cannot change research studies\./);
  assert.equal(m.calls.versions, 1, 'a refused take does not pretend a new version exists');
});

test('an archived project offers no take but still downloads its versions', async (t) => {
  const a = await mount(t, {}, { archived: true });
  assert.equal(a.byTid('report-take'), null);
  assert.ok(a.byTid('report-download-md'), 'an archived project still downloads its versions');
});

test('switching versions quickly never lets an older answer land over the newer choice', async (t) => {
  const gates = {};
  const m = await mount(t, {
    version: (n) => new Promise((resolve) => { gates[n] = () => resolve(versionRead(n)); }),
  });
  await m.press('report-open-1');
  await m.press('report-open-2');
  await act(async () => { gates[2](); });
  for (let i = 0; i < 3; i += 1) await m.ui.flush();
  await act(async () => { gates[1](); });
  for (let i = 0; i < 3; i += 1) await m.ui.flush();
  // Mutation checked: dropping the sequence check in useRead lets version 1 land last.
  assert.match(m.text('report-eyebrow'), /Version 2 · frozen/);
  assert.equal(m.byTid('report-version-2').getAttribute?.('aria-current') ?? m.ui.props(m.byTid('report-version-2'))['aria-current'], 'true');
});

// ── Needs review (RST-28) ─────────────────────────────────────────────────────────────

test('needs review reads the Worker’s reasons, versions and dependants; a refused reference shows nothing its source holds', () => {
  const v = needsReviewView(ok({ recorded: true, references: [REF_NEWER, REF_SIZING, REF_REFUSED, REF_GONE], findings_question_changed: [FINDING] }));
  assert.equal(v.state, 'value');
  assert.equal(v.count, 5);
  const [newer, sizing, refusedRef, gone] = v.refs;
  assert.deepEqual([newer.kind, newer.label, newer.reasons, newer.versions, newer.canAck], ['Observation', 'Population · FRA · 2024', ['A later version exists'], 'pinned 1 · now 2', true]);
  assert.deepEqual(newer.questions.map((q) => [q.text, q.direction]), [['What about size?', 'supports']]);
  assert.deepEqual(newer.decisions.map((d) => d.outcome), ['Test further']);
  assert.deepEqual(sizing.inputs, ['population (base) · newer figure v2, 2027']);
  assert.equal(sizing.versions, 'pinned 1');
  assert.deepEqual([refusedRef.label, refusedRef.versions, refusedRef.canAck, refusedRef.canRemove], [null, null, false, true]);
  assert.deepEqual([gone.reasons, gone.canAck], [['No longer available'], false]);
  assert.equal(reasonWords('brand_new_reason'), 'brand new reason');
  assert.deepEqual(v.findings.map((f) => [f.question, f.direction, f.removed]), [['Who pays, and how often?', 'supports', false]]);
  // Mutation checked: a refused entry that kept a stray label would draw it; the reading drops it.
  assert.equal(reviewRef({ ...REF_REFUSED, label: 'leaked' }).label, null);
});

test('needs review: failed or shapeless is Unavailable, no study is None, a recorded empty read is a real zero', () => {
  assert.equal(needsReviewView({ status: 'failed' }).state, 'unavailable');
  assert.equal(needsReviewView(ok({ recorded: true })).state, 'unavailable');
  assert.equal(needsReviewView(ok({ recorded: false })).state, 'none');
  assert.deepEqual([needsReviewView(ok(NR_EMPTY)).state, needsReviewView(ok(NR_EMPTY)).count], ['value', 0]);
  const h = historyView(ok(HISTORY));
  assert.deepEqual(h.rows.map((r) => [r.date, r.kind, r.earlier, r.change, r.note]),
    [['10 Dec 2026', 'Observation', 'Population · FRA · 2024', 're-pinned from version 1 to 2', 'Checked v2; the decision holds.']]);
  assert.equal(historyView(ok({ reviews: [{ ...HISTORY.reviews[0], new_version: '1', earlier_version: '1', inputs_seen: 1 }] })).rows[0].change, 'kept version 1, 1 newer input seen');
  assert.equal(historyView({ status: 'failed' }).state, 'unavailable');
  assert.equal(historyView(ok({ reviews: [] })).state, 'none');
});

test('on screen: acknowledge needs a note, sends it, then the entry leaves the list and appears in the history', async (t) => {
  let acked = false;
  const m = await mount(t, {
    review: () => (acked ? NR_EMPTY : { recorded: true, references: [REF_NEWER], findings_question_changed: [] }),
    history: () => (acked ? HISTORY : { reviews: [], total: 0 }),
    ack: () => { acked = true; return { review: { uid: 'rv1' } }; },
  });
  assert.equal(m.text('report-view-review'), 'Needs review · 1');
  assert.match(m.text('review-ref-ref-obs'), /Observation · Population · FRA · 2024.*pinned 1 · now 2.*A later version exists/);
  assert.match(m.text('review-ref-ref-obs'), /What depends on it.*What about size\?.*supports.*Test further/);
  const ack = m.byTid('review-ack-ref-obs');
  assert.equal(m.ui.props(ack).disabled, true, 'no note, no acknowledgement');
  await act(async () => { m.ui.props(m.byTid('review-note-ref-obs')).onChange({ target: { value: '  Checked v2; the decision holds.  ' } }); });
  await m.press('review-ack-ref-obs');
  assert.deepEqual(m.calls.ack, [['study-one', 'ref-obs', 'Checked v2; the decision holds.']]);
  assert.equal(m.byTid('review-ref-ref-obs'), null);
  assert.match(m.text('study-needs-review'), /Nothing needs review/);
  assert.match(m.text('review-history-rv1'), /10 Dec 2026 · Observation · Population · FRA · 2024: re-pinned from version 1 to 2.*Checked v2/);
  assert.equal(m.text('report-view-review'), 'Needs review · 0');
});

test('on screen: a gone or refused reference offers Remove only, with a confirmation; a refused acknowledgement shows the Worker’s sentence', async (t) => {
  let removed = false;
  const m = await mount(t, {
    review: () => ({ recorded: true, references: removed ? [REF_SIZING] : [REF_SIZING, REF_REFUSED], findings_question_changed: [FINDING] }),
    remove: () => { removed = true; return { removed: true }; },
    ack: () => { throw refused(409, 'ref_already_current', 'This reference is already pinned to the current version and nothing under it changed.'); },
  });
  assert.equal(m.byTid('review-ack-ref-refused'), null);
  assert.equal(m.byTid('review-note-ref-refused'), null);
  assert.match(m.text('review-ref-ref-refused'), /Its source allows nothing more to be shown.*Refused under its source’s rule.*removed from the study, not acknowledged/);
  await m.press('review-remove-ref-refused');
  assert.deepEqual(m.calls.remove, [], 'a confirmation comes first');
  await m.press('review-remove-confirm-ref-refused');
  assert.deepEqual(m.calls.remove, [['study-one', 'ref-refused']]);
  assert.equal(m.byTid('review-ref-ref-refused'), null);
  assert.match(m.text('review-findings'), /question now reads “Who pays, and how often\?”.*remove this link under Scope and questions, then link the finding again.*Linking again without removing it leaves this entry/);
  assert.match(m.text('review-inputs-ref-size'), /Input population \(base\) · newer figure v2, 2027/);
  await act(async () => { m.ui.props(m.byTid('review-note-ref-size')).onChange({ target: { value: 'Seen' } }); });
  await m.press('review-ack-ref-size');
  assert.match(m.text('review-error-ref-size'), /already pinned to the current version/);
  assert.ok(m.byTid('review-ref-ref-size'), 'a refused acknowledgement leaves the entry');
});

test('on screen: needs review failed is Unavailable with Retry and no count; archived offers no write', async (t) => {
  const m = await mount(t, { review: (n) => { if (n === 1) throw refused(503, null, 'x'); return { recorded: true, references: [REF_NEWER], findings_question_changed: [] }; } });
  assert.match(m.text('study-needs-review'), /Needs review could not be read/);
  assert.equal(m.text('report-view-review'), 'Needs review', 'no guessed count');
  await m.retry('study-needs-review');
  assert.equal(m.text('report-view-review'), 'Needs review · 1');
});

test('on screen: an archived project reads needs review but cannot acknowledge or remove', async (t) => {
  const m = await mount(t, { review: () => ({ recorded: true, references: [REF_NEWER, REF_GONE], findings_question_changed: [] }) }, { archived: true });
  assert.ok(m.byTid('review-ref-ref-obs'));
  assert.equal(m.byTid('review-ack-ref-obs'), null);
  assert.equal(m.byTid('review-remove-ref-gone'), null);
});

test('the section adds no /api method and rebuilds no file in the browser', () => {
  const src = readFileSync(new URL('../src/pages/research/study/sections/ReportAndMonitoring.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /\bfetch\(|new Blob|createObjectURL/);
  assert.match(src, /researchStudyReportsApi\.downloadMarkdown/);
});

// ── Export: purpose, scope, Retry, older versions ─────────────────────────────────────

test('the export scope names the version the files are, beside what is on screen', () => {
  const v = versionsView(ok(VERSIONS));
  assert.match(exportScope(null, v).note, /assembled now and is not a version\. These files are version 2, the latest/);
  assert.match(exportScope(1, v).note, /Version 1 is not the latest \(2\)\. These files are version 1/);
  assert.equal(exportScope(2, v).note, null, 'the latest version says nothing more');
  assert.deepEqual(exportScope(null, versionsView({ status: 'failed' })), { target: null, note: null });
  assert.equal(exportScope(1, versionsView({ status: 'failed' })).note, null, 'no "older" claim while the list is unread');
  assert.equal(exportScope(1, versionsView({ status: 'failed' })).target, 1);
  assert.ok(EXPORT_FILES.md.purpose && EXPORT_FILES.csv.purpose);
});

test('the card says which version the files are and what each file holds', async (t) => {
  const m = await mount(t);
  assert.match(m.text('report-export-scope'), /These files are version 2, the latest/);
  assert.match(m.text('report-export'), /The report, part by part/);
  assert.match(m.text('report-export'), /one row per item/);
  await m.press('report-open-1');
  assert.match(m.text('report-export-scope'), /Version 1 is not the latest \(2\)/);
  await m.press('report-open-2');
  assert.equal(m.byTid('report-export-scope'), null);
});

test('a failed download offers Retry for the same file and version, and Retry saves it', async (t) => {
  const m = await mount(t, { csv: (n, k) => { if (k === 1) throw refused(503, null, 'The file could not be prepared.'); return { filename: `study-report-study-one-v${n}-evidence.csv` }; } });
  await m.press('report-open-1');
  await m.press('report-download-csv');
  assert.match(m.text('report-download-failed-csv'), /Download unavailable: The file could not be prepared\./);
  await m.press('report-download-retry-csv');
  assert.deepEqual(m.calls.csv, [['study-one', 1], ['study-one', 1]]);
  assert.deepEqual(m.calls.md, [], 'Retry repeats the failed file only');
  assert.match(m.text('report-download-saved-csv'), /Saved study-report-study-one-v1-evidence\.csv/);
  assert.equal(m.byTid('report-download-failed-csv'), null);
});

test('a download still running when another version is opened is aborted: no file saved, nothing said about the new one', async (t) => {
  let release;
  const m = await mount(t, { md: (n) => new Promise((res) => { release = () => res({ filename: `study-report-study-one-v${n}.md` }); }) });
  await m.press('report-download-md');
  assert.match(m.text('report-download-md'), /Downloading/);
  const [signal] = m.calls.signals;
  assert.equal(signal?.aborted, false, 'the download carries a live abort signal');
  await m.press('report-open-1');
  assert.equal(signal.aborted, true, 'opening another version aborts the running download, so the helper saves no file');
  await act(async () => { release(); });
  for (let i = 0; i < 4; i += 1) await m.ui.flush();
  assert.equal(m.byTid('report-download-saved-md'), null, 'version 2’s file is not reported under version 1');
  assert.match(m.text('report-export'), /^Export version 1/);
  assert.match(m.text('report-download-md'), /Download report/);
});

// ── Transitions: unavailable ↔ value, across downloads and versions ───────────────────

test('versions unreadable, then Retry: the Export card goes from no download to version 2 with its scope', async (t) => {
  const m = await mount(t, { versions: (n) => { if (n === 1) throw refused(503, null, 'read failed'); return VERSIONS; } });
  assert.equal(m.byTid('report-download-md'), null);
  assert.equal(m.byTid('report-export-scope'), null);
  await m.retry('report-versions');
  assert.match(m.text('report-export'), /^Export version 2/);
  assert.match(m.text('report-export-scope'), /These files are version 2, the latest/);
  assert.equal(m.text('report-take'), 'Take version 3');
});

test('a take whose re-read of the list fails: the new version stays on screen and downloads, with no guessed number or "older" claim', async (t) => {
  const m = await mount(t, { versions: (n) => { if (n === 2) throw refused(503, null, 'read failed'); return VERSIONS; } });
  await m.press('report-take');
  assert.match(m.text('report-taken'), /Version 3 taken/);
  assert.deepEqual(m.calls.version, [3]);
  assert.match(m.text('report-versions'), /could not be read/);
  assert.equal(m.text('report-take'), 'Take version');
  assert.match(m.text('report-export'), /^Export version 3/);
  assert.equal(m.byTid('report-export-scope'), null, 'the list is unread, so "not the latest" is not claimed');
  await m.press('report-download-csv');
  assert.deepEqual(m.calls.csv, [['study-one', 3]]);
});

test('an older version whose read fails: Unavailable with Retry, its files still offered as that version; Retry shows it frozen', async (t) => {
  const m = await mount(t, { version: (n, k) => { if (k === 1) throw refused(503, null, 'read failed'); return versionRead(n); } });
  await m.press('report-open-1');
  assert.match(m.text('study-report'), /Version 1 could not be read/);
  assert.equal(m.byTid('report-parts'), null);
  assert.match(m.text('report-export-scope'), /Version 1 is not the latest \(2\)/);
  await m.retry('study-report');
  assert.match(m.text('report-eyebrow'), /Version 1 · frozen/);
  assert.deepEqual(m.calls.version, [1, 1]);
});

test('a failed download is cleared when another version is opened, and Retry is not offered for it there', async (t) => {
  const m = await mount(t, { md: (n) => { if (n === 2) throw refused(503, null, 'The file could not be prepared.'); return { filename: `study-report-study-one-v${n}.md` }; } });
  await m.press('report-download-md');
  assert.ok(m.byTid('report-download-retry-md'));
  await m.press('report-open-1');
  assert.equal(m.byTid('report-download-failed-md'), null);
  assert.equal(m.byTid('report-download-retry-md'), null);
  await m.press('report-download-md');
  assert.match(m.text('report-download-saved-md'), /study-report-study-one-v1\.md/);
});

test('keyboard: Open moves focus to the row now on screen, and Show the report as assembled now to the versions heading', async (t) => {
  const m = await mount(t);
  // Open and Show-live are replaced by what they asked for. Every node records focus here, so the test reads where it went.
  let focused = null;
  const give = (n) => Object.defineProperty(n, 'focus', { configurable: true, writable: true, value() { focused = this; } });
  m.ui.nodes().forEach(give);
  const doc = document;
  const make = doc.createElement;
  doc.createElement = (tag) => give(make.call(doc, tag));
  t.after(() => { doc.createElement = make; });
  await m.press('report-open-1');
  assert.equal(focused, m.byTid('report-version-1'), 'focus is on the row now on screen');
  assert.equal(m.ui.props(focused).tabIndex, -1);
  assert.equal(m.ui.props(focused)['aria-current'], 'true');
  await m.press('report-open-2');
  assert.equal(focused, m.byTid('report-version-2'));
  await m.press('report-show-live');
  const heading = m.ui.nodes().find((n) => n.tagName === 'H3' && textOf(n) === 'Report versions');
  assert.equal(focused, heading, 'focus is on the versions heading once the live assembly is back');
  assert.equal(m.ui.props(heading).tabIndex, -1);
  // A take opens its new version without moving focus: that was not a choice made in this list.
  focused = null;
  await m.press('report-take');
  assert.equal(focused, null);
});

test('keyboard: a download keeps its button focusable while it runs, and Retry hands focus to that file’s button', async (t) => {
  let release;
  const m = await mount(t, {
    md: () => new Promise((resolve) => { release = () => resolve({ filename: 'study-report-study-one-v2.md' }); }),
    csv: (n, k) => { if (k === 1) throw refused(503, 'export_failed', 'The file could not be built.'); return { filename: `study-report-study-one-v${n}-evidence.csv` }; },
  });
  let focused = null;
  const give = (n) => Object.defineProperty(n, 'focus', { configurable: true, writable: true, value() { focused = this; } });
  m.ui.nodes().forEach(give);
  const doc = document;
  const make = doc.createElement;
  doc.createElement = (tag) => give(make.call(doc, tag));
  t.after(() => { doc.createElement = make; });
  // While the Markdown file is fetched its button stays focusable (a disabled button drops focus to the page) and a
  // second press sends nothing.
  await m.press('report-download-md');
  const md = m.byTid('report-download-md');
  assert.equal(m.ui.props(md).disabled, undefined);
  assert.equal(m.ui.props(md)['aria-disabled'], 'true');
  assert.equal(m.text('report-download-md'), 'Downloading…');
  await m.press('report-download-md');
  assert.equal(m.calls.md.length, 1, 'a second press of a running file sends nothing');
  // The other file is its own download: a slow Markdown file does not hold the CSV back.
  await m.press('report-download-csv');
  assert.equal(m.calls.csv.length, 1);
  assert.match(m.text('report-download-failed-csv'), /The file could not be built/);
  await act(async () => { release(); });
  for (let i = 0; i < 4; i += 1) await m.ui.flush();
  assert.equal(m.ui.props(m.byTid('report-download-md'))['aria-disabled'], undefined);
  assert.match(m.text('report-download-saved-md'), /Saved study-report-study-one-v2\.md/);
  assert.ok(m.byTid('report-download-retry-csv'), 'the Markdown file succeeding leaves the CSV’s failure and Retry');
  assert.equal(m.ui.props(m.byTid('report-download-retry-csv'))['aria-label'], `Retry ${EXPORT_FILES.csv.label}`);
  // Retry is replaced by the download it starts, so focus moves to that file's own button first.
  await m.press('report-download-retry-csv');
  assert.equal(focused, m.byTid('report-download-csv'));
  assert.deepEqual(m.calls.csv, [['study-one', 2], ['study-one', 2]]);
  assert.match(m.text('report-download-saved-csv'), /v2-evidence\.csv/);
  assert.match(m.text('report-download-saved-md'), /v2\.md/, 'each file keeps its own outcome');
});

test('a take in progress keeps its button focusable and a second press takes nothing', async (t) => {
  let release;
  const m = await mount(t, { take: () => new Promise((resolve) => { release = () => resolve({ uid: 'v3uid', version: 3, parts: [] }); }) });
  await m.press('report-take');
  assert.equal(m.ui.props(m.byTid('report-take')).disabled, undefined);
  assert.equal(m.ui.props(m.byTid('report-take'))['aria-disabled'], 'true');
  await m.press('report-take');
  assert.equal(m.calls.take, 1);
  await act(async () => { release(); });
  for (let i = 0; i < 4; i += 1) await m.ui.flush();
  assert.match(m.text('report-taken'), /Version 3 taken and frozen/);
});

// ── Independent review on 4847571859: abort, selection-bound reads, read-Retry focus, names and tabs ──────────────

/** Every node records focus, so a test reads where it went (the harness has no focus of its own). */
function trackFocus(t, m) {
  const at = { node: null };
  const give = (n) => Object.defineProperty(n, 'focus', { configurable: true, writable: true, value() { at.node = this; } });
  m.ui.nodes().forEach(give);
  const doc = document;
  const make = doc.createElement;
  doc.createElement = (tag) => give(make.call(doc, tag));
  t.after(() => { doc.createElement = make; });
  return at;
}
const settle = async (m) => { for (let i = 0; i < 4; i += 1) await m.ui.flush(); };

test('the shared download helper saves nothing for an aborted fetch, and the fallback name keeps the project uid', async (t) => {
  const { api } = await import('../src/lib/api.js');
  const clicks = [];
  const saved = { fetch: globalThis.fetch, ls: globalThis.localStorage, doc: globalThis.document, create: URL.createObjectURL, revoke: URL.revokeObjectURL };
  t.after(() => { Object.assign(globalThis, { fetch: saved.fetch, localStorage: saved.ls, document: saved.doc }); URL.createObjectURL = saved.create; URL.revokeObjectURL = saved.revoke; });
  globalThis.localStorage = { getItem: () => null };
  URL.createObjectURL = () => 'blob:x';
  URL.revokeObjectURL = () => {};
  // Only what the helper touches: a link it clicks to save, and the body it hangs it on.
  globalThis.document = { body: { appendChild() {} },
    createElement: () => { const n = { remove() {} }; n.click = () => clicks.push(n.download); return n; } };
  let header = null;
  let abortMid = null;
  globalThis.fetch = async (url, init) => ({ ok: true, headers: { get: (k) => (k === 'Content-Disposition' ? header : null) },
    blob: async () => { abortMid?.abort(); return new Blob(['x']); }, url, init });
  // With the Worker's header the file is saved under the Worker's name.
  header = 'attachment; filename="study-report-study-one-v2.md"';
  assert.equal((await researchStudyReportsApi.downloadMarkdown('study-one', 2)).filename, 'study-report-study-one-v2.md');
  // Without it, two studies' version 1 files still differ: the fallback carries the project uid, as the Worker's does.
  header = null;
  const a = await researchStudyReportsApi.downloadEvidenceCsv('study-one', 1);
  const b = await researchStudyReportsApi.downloadEvidenceCsv('study-two', 1);
  assert.equal(a.filename, 'study-report-study-one-v1-evidence.csv');
  assert.equal(b.filename, 'study-report-study-two-v1-evidence.csv');
  assert.deepEqual(clicks, ['study-report-study-one-v2.md', 'study-report-study-one-v1-evidence.csv', 'study-report-study-two-v1-evidence.csv']);
  // Aborted while the body is read: it throws AbortError and no link is clicked.
  abortMid = new AbortController();
  await assert.rejects(api._downloadCsv('/x', 'x.md', { signal: abortMid.signal }), { name: 'AbortError' });
  assert.equal(clicks.length, 3, 'an aborted download saves no file');
});

test('leaving the section aborts a running download', async (t) => {
  const m = await mount(t, { csv: () => new Promise(() => {}) });
  await m.press('report-download-csv');
  const [signal] = m.calls.signals;
  assert.equal(signal.aborted, false);
  await act(async () => { m.ui.unmount(); });
  assert.equal(signal.aborted, true);
});

test('an answer for the previous selection is never drawn under the new one; the live region names what is on screen', async (t) => {
  const gates = {};
  const gate = (k, value) => new Promise((res) => { gates[k] = () => res(value); });
  const m = await mount(t, {
    live: (n) => (n === 1 ? gate('live', { version: null, parts: PARTS }) : { version: null, parts: PARTS }),
    version: (n) => gate(`v${n}`, versionRead(n)),
  });
  assert.match(m.text('report-announce'), /The report is loading\./);
  await m.press('report-open-1');
  // The live answer arrives after version 1 was chosen: it is not drawn, and the report stays loading for version 1.
  await act(async () => { gates.live(); });
  await settle(m);
  assert.equal(m.byTid('report-parts'), null, 'the live assembly is not drawn while version 1 is On screen');
  assert.match(m.text('report-announce'), /Version 1 is loading\./);
  assert.match(m.text('report-version-1'), /On screen/);
  await act(async () => { gates.v1(); });
  await settle(m);
  assert.match(m.text('report-eyebrow'), /Version 1 · frozen/);
  assert.match(m.text('report-announce'), /Version 1 is on screen\./);
  assert.equal(m.ui.props(m.byTid('report-announce'))['aria-live'], 'polite');
  // Back to live: the version 1 report is not left on screen under the live label.
  await m.press('report-show-live');
  assert.match(m.text('report-eyebrow'), /Assembled now/);
  assert.match(m.text('report-announce'), /The report as assembled now is on screen\./);
});

test('keyboard: both read Retries move focus to what stays on screen while the read is pending', async (t) => {
  const gates = {};
  const m = await mount(t, {
    versions: (n) => { if (n === 1) throw refused(503, null, 'read failed'); return new Promise((res) => { gates.versions = () => res(VERSIONS); }); },
    live: (n) => { if (n === 1) throw refused(503, null, 'read failed'); return new Promise((res) => { gates.live = () => res({ version: null, parts: PARTS }); }); },
  });
  const focus = trackFocus(t, m);
  await m.retry('report-versions');
  const heading = m.ui.nodes().find((n) => n.tagName === 'H3' && textOf(n) === 'Report versions');
  assert.equal(focus.node, heading, 'pending: focus is on the versions heading, not the removed Retry');
  assert.equal(m.calls.versions, 2);
  await m.retry('study-report');
  assert.equal(focus.node, m.byTid('report-area'), 'pending: focus is on the report area, which stays mounted');
  assert.equal(m.ui.props(focus.node).tabIndex, -1);
  assert.equal(m.calls.live, 2);
  await act(async () => { gates.versions(); gates.live(); });
  await settle(m);
  assert.ok(m.byTid('report-parts'));
  assert.ok(m.byTid('report-version-2'));
});

test('each Open names its version, and the two views are tabs with panels and arrow keys', async (t) => {
  const m = await mount(t);
  assert.equal(m.ui.props(m.byTid('report-open-1'))['aria-label'], 'Open version 1');
  const focus = trackFocus(t, m);
  const tab = (k) => m.byTid(`report-view-${k}`);
  assert.equal(m.ui.props(tab('report'))['aria-controls'], 'report-panel-report');
  assert.equal(m.ui.props(tab('report')).tabIndex, 0);
  assert.equal(m.ui.props(tab('review')).tabIndex, -1);
  const panel = m.ui.nodes().find((n) => m.ui.props(n)?.id === 'report-panel-review');
  assert.equal(m.ui.props(panel).role, 'tabpanel');
  assert.equal(m.ui.props(panel)['aria-labelledby'], 'report-tab-review');
  const list = m.ui.nodes().find((n) => m.ui.props(n)?.role === 'tablist');
  const key = async (k) => { await act(async () => { m.ui.props(list).onKeyDown({ key: k, preventDefault() {} }); }); await settle(m); };
  await key('ArrowRight');
  assert.equal(m.ui.props(tab('review'))['aria-selected'], true);
  assert.equal(focus.node, tab('review'));
  await key('ArrowRight');
  assert.equal(m.ui.props(tab('report'))['aria-selected'], true, 'wraps round');
  await key('End');
  assert.equal(focus.node, tab('review'));
  await key('Home');
  assert.equal(focus.node, tab('report'));
});

test('equal timestamps: the versions keep their number order', () => {
  const same = '2026-12-10 00:25:48';
  const v = versionsView(ok({ versions: [{ uid: 'a', version: 1, taken_at: same }, { uid: 'c', version: 3, taken_at: same }, { uid: 'b', version: 2, taken_at: same }] }));
  assert.deepEqual(v.rows.map((r) => r.version), [3, 2, 1]);
});

test('a read is drawn only under the selection it was made for', () => {
  const live = { status: 'ok', value: { version: null, parts: PARTS }, key: 'study-one:live' };
  assert.equal(readFor(live, 'study-one:live'), live);
  assert.deepEqual(readFor(live, 'study-one:1'), { status: 'loading' }, 'version 1 chosen, its read not started: loading, not the live report');
  assert.deepEqual(readFor({ ...live, key: 'study-two:live' }, 'study-one:live'), { status: 'loading' }, 'another study’s answer is not drawn');
  assert.deepEqual(readFor({ status: 'failed', error: new Error('x'), key: 'study-one:2' }, 'study-one:1'), { status: 'loading' });
  assert.deepEqual(readFor(undefined, 'study-one:live'), { status: 'loading' });
});

// ── Continuation checks (S08 N02–N08): the selected version is the one every file and label names ───────────────

test('a take during a download: the running file stays the version it was asked for and is aborted, nothing saved under the new one', async (t) => {
  let release;
  const m = await mount(t, { md: (n) => new Promise((res) => { release = () => res({ filename: `study-report-study-one-v${n}.md` }); }) });
  await m.press('report-download-md');
  assert.deepEqual(m.calls.md, [['study-one', 2]], 'the live assembly downloads the latest version, 2');
  const [signal] = m.calls.signals;
  await m.press('report-take');
  assert.equal(m.calls.versions, 2, 'the list was read again');
  assert.match(m.text('report-export'), /^Export version 3/);
  assert.equal(signal.aborted, true, 'the version-2 file is aborted once version 3 is on screen');
  await act(async () => { release(); });
  await settle(m);
  assert.equal(m.byTid('report-download-saved-md'), null);
  await m.press('report-download-md');
  assert.deepEqual(m.calls.md, [['study-one', 2], ['study-one', 3]], 'the next press asks for the version now on screen');
});

test('live → older → live while a file runs: the first file never reports completion, even back on the same version', async (t) => {
  const pending = [];
  const m = await mount(t, { csv: (n) => new Promise((res) => { pending.push(() => res({ filename: `study-report-study-one-v${n}-evidence.csv` })); }) });
  await m.press('report-download-csv');
  await m.press('report-open-1');
  await m.press('report-show-live');
  assert.match(m.text('report-export'), /^Export version 2/);
  assert.equal(m.calls.signals[0].aborted, true);
  await act(async () => { pending[0](); });
  await settle(m);
  assert.equal(m.byTid('report-download-saved-csv'), null, 'the version-2 file asked before the round trip is not reported');
  assert.match(m.text('report-download-csv'), /Download evidence|CSV/i);
  assert.equal(m.ui.props(m.byTid('report-download-csv'))['aria-disabled'], undefined, 'and its button is free again');
});

test('two versions taken the same minute: each row opens its own number', async (t) => {
  const same = '2026-12-10 00:25:48';
  const m = await mount(t, { versions: () => ({ versions: [
    { uid: 'v2uid', version: 2, taken_at: same, taken_by: '[Owner]' }, { uid: 'v1uid', version: 1, taken_at: same, taken_by: '[Owner]' }] }) });
  assert.equal(m.text('report-version-2').replace(/^2/, ''), m.text('report-version-1').replace(/^1/, ''), 'the rows read alike apart from the number');
  await m.press('report-open-1');
  await m.press('report-open-2');
  assert.deepEqual(m.calls.version, [1, 2]);
  assert.match(m.text('report-eyebrow'), /Version 2 · frozen/);
});

test('the files stay offered when the report itself cannot be read', async (t) => {
  const m = await mount(t, { live: () => { throw refused(503, null, 'read failed'); } });
  assert.match(m.text('study-report'), /could not be read/);
  assert.match(m.text('report-export'), /^Export version 2/);
  await m.press('report-download-md');
  assert.match(m.text('report-download-saved-md'), /study-report-study-one-v2\.md/);
});

test('one version, both files: the card, the filenames and the version agree', async (t) => {
  const m = await mount(t);
  await m.press('report-open-1');
  await m.press('report-download-md');
  await m.press('report-download-csv');
  const n = /^Export version (\d+)/.exec(m.text('report-export'))[1];
  assert.equal(n, '1');
  assert.ok(m.text('report-download-saved-md').endsWith(`-v${n}.md`), m.text('report-download-saved-md'));
  assert.ok(m.text('report-download-saved-csv').endsWith(`-v${n}-evidence.csv`), m.text('report-download-saved-csv'));
  assert.ok(m.text('report-eyebrow').includes(`Version ${n} · frozen`), m.text('report-eyebrow'));
});

test('Retry after a failure repeats the same file type on the same version, whatever the other file did', async (t) => {
  const m = await mount(t, { md: (n) => { if (m.calls.md.length === 1) throw refused(503, null, 'The file could not be prepared.'); return { filename: `study-report-study-one-v${n}.md` }; } });
  await m.press('report-open-1');
  await m.press('report-download-md');
  await m.press('report-download-csv');
  await m.press('report-download-retry-md');
  assert.deepEqual(m.calls.md, [['study-one', 1], ['study-one', 1]]);
  assert.deepEqual(m.calls.csv, [['study-one', 1]]);
  assert.match(m.text('report-download-saved-md'), /v1\.md/);
});

test('after an acknowledgement, revisiting Needs review shows that one decision once, in the view and after a remount', async (t) => {
  let acked = false;
  const over = {
    review: () => (acked ? NR_EMPTY : { recorded: true, references: [REF_NEWER], findings_question_changed: [] }),
    history: () => (acked ? HISTORY : { reviews: [], total: 0 }),
    ack: () => { acked = true; return { review: { uid: 'rv1' } }; },
  };
  const entries = (mm) => mm.ui.nodes().filter((n) => /^review-history-/.test(mm.ui.props(n)?.['data-testid'] ?? '')).length;
  // Each mount in its own subtest: the harness swaps the DOM globals per mount.
  await t.test('acknowledge, then switch away and back', async (st) => {
    const m = await mount(st, over);
    await act(async () => { m.ui.props(m.byTid('review-note-ref-obs')).onChange({ target: { value: 'Checked v2; the decision holds.' } }); });
    await m.press('review-ack-ref-obs');
    assert.equal(entries(m), 1);
    await m.press('report-view-report');
    await m.press('report-view-review');
    assert.equal(entries(m), 1, 'switching away and back neither repeats nor drops it');
    assert.equal(m.calls.ack.length, 1);
  });
  await t.test('a fresh visit reads the one recorded decision', async (st) => {
    assert.equal(acked, true);
    const again = await mount(st, over);
    assert.equal(entries(again), 1);
    assert.equal(again.byTid('review-ref-ref-obs'), null);
  });
});

// ── RST-28 B: the needs-review count on a My Research card ───────────────────────────────────────────────────────
// Shapes as #7726's list-level read returns them: `counts` keyed by project uid, a project with no study absent.
test('card count: a badge only for a read count above 0; no study, a failed batch or 0 draws none, never 0', () => {
  const batches = reviewBatches(Array.from({ length: 45 }, (_, i) => `p${i}`).concat(['p0', '', null]));
  assert.deepEqual(batches.map((b) => b.length), [20, 20, 5], 'at most 20 projects a request, each uid once');
  const settled = [
    { status: 'fulfilled', value: { counts: { p0: 2, p1: 0, p25: 9, other: 4 }, cap: 20 } },
    { status: 'rejected', reason: new Error('down') },
    { status: 'fulfilled', value: { counts: { p44: 1 }, cap: 20 } },
  ];
  const counts = mergeReviewCounts(batches, settled);
  // Mutation checked: keep every key a batch returned → p25 (asked in the failed batch) would draw a badge.
  assert.deepEqual({ ...counts }, { p0: 2, p1: 0, p44: 1 });
  assert.equal(reviewBadge(counts, 'p0'), '2 need review');
  assert.equal(reviewBadge(counts, 'p44'), '1 needs review');
  // Mutation checked: `n < 0` in place of `n <= 0` → "0 need review".
  assert.equal(reviewBadge(counts, 'p1'), null, 'nothing needs review: no badge');
  assert.equal(reviewBadge(counts, 'p2'), null, 'no study: no badge');
  assert.equal(reviewBadge(counts, 'p25'), null, 'the batch failed: no badge, never 0');
  assert.equal(reviewBadge(null, 'p0'), null, 'not read yet: no badge');
  assert.equal(reviewBadge({ p0: '3' }, 'p0'), null, 'a count that is not a whole number is not drawn');
  assert.equal(reviewBadge({ p0: 1.5 }, 'p0'), null);
  assert.equal(mergeReviewCounts([['p0']], [{ status: 'fulfilled', value: { counts: null } }])['p0'], undefined);
});

test('My Research: each card carries its own count; a failed count read leaves the cards and draws no badge', async () => {
  const h = React.createElement;
  const byTid = (ui, id) => ui.nodes().find((n) => ui.props(n)?.['data-testid'] === id) || null;
  const items = [
    { uid: 'p1', title: 'One', status: 'in_progress', counts: { evidence: 1, answerable: 1, sessions: 0, answers: 0 } },
    { uid: 'p2', title: 'Two', status: 'in_progress', counts: { evidence: 0, answerable: 0, sessions: 0, answers: 0 } },
    { uid: 'p3', title: 'Three', status: 'in_progress', counts: { evidence: 0, answerable: 0, sessions: 0, answers: 0 } },
  ];
  const realList = researchProjectsApi.list;
  const realCounts = researchStudyStatusApi.reviewCounts;
  const asked = [];
  let fail = false;
  researchProjectsApi.list = async () => ({ items, archived_count: 0 });
  researchStudyStatusApi.reviewCounts = async (uids) => {
    asked.push(uids);
    if (fail) throw new Error('down');
    return { counts: { p1: 3, p2: 0 }, cap: 20 };
  };
  try {
    let m = await mountContracts(h(MyResearch), '/research/projects', { id: 1, role: 'founder' });
    try {
      for (let i = 0; i < 6; i += 1) await m.flush();
      assert.deepEqual(asked, [['p1', 'p2', 'p3']], 'one read for the listed projects');
      // Mutation checked: drop `review` from ProjectCard → no badge on p1.
      assert.equal(textOf(byTid(m, 'project-review-p1')), '▲3 need review');
      assert.equal(byTid(m, 'project-review-p2'), null, 'a count of 0: no badge');
      assert.equal(byTid(m, 'project-review-p3'), null, 'no study: no badge');
    } finally { await m.unmount(); }
    fail = true;
    m = await mountContracts(h(MyResearch), '/research/projects', { id: 1, role: 'founder' });
    try {
      for (let i = 0; i < 6; i += 1) await m.flush();
      assert.ok(byTid(m, 'project-card-p1'), 'the cards stay when the count cannot be read');
      assert.equal(byTid(m, 'project-review-p1'), null, 'a failed count: no badge, never 0');
    } finally { await m.unmount(); }
  } finally {
    researchProjectsApi.list = realList;
    researchStudyStatusApi.reviewCounts = realCounts;
  }
});
