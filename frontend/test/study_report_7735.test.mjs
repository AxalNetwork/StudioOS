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
import {
  REPORT_PARTS, exportTarget, partRow, reportView, takeLabel, takenDate, versionsView, withheldReason,
} from '../src/pages/research/study/studyReportRead.js';
import { mountContracts } from './_contracts_dom.mjs';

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
    ['entry_plan', 'withheld', 'you can no longer read the linked venture', null, 0],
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
  const calls = { versions: 0, live: 0, version: [], take: 0, md: [], csv: [] };
  const fn = (name, impl) => t.mock.method(researchStudyReportsApi, name, impl);
  fn('versions', async (uid) => { calls.versions += 1; assert.equal(uid, 'study-one'); return over.versions ? over.versions(calls.versions) : VERSIONS; });
  fn('live', async () => { calls.live += 1; return over.live ? over.live(calls.live) : { version: null, parts: PARTS }; });
  fn('version', async (uid, n) => { calls.version.push(n); return over.version ? over.version(n, calls.version.length) : versionRead(n); });
  fn('takeVersion', async () => { calls.take += 1; return over.take ? over.take() : { uid: 'v3uid', version: 3, parts: REPORT_PARTS.map(([k]) => k) }; });
  fn('downloadMarkdown', async (uid, n) => { calls.md.push([uid, n]); return over.md ? over.md(n) : { filename: `study-report-${uid}-v${n}.md` }; });
  fn('downloadEvidenceCsv', async (uid, n) => { calls.csv.push([uid, n]); return { filename: `study-report-${uid}-v${n}-evidence.csv` }; });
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
  assert.match(m.text('report-part-entry_plan'), /Withheld: you can no longer read the linked venture/);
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
  assert.match(m.text('report-download-saved'), /Saved study-report-study-one-v1-evidence\.csv/);
  await m.press('report-show-live');
  assert.match(m.text('report-eyebrow'), /Assembled now/);
  assert.equal(m.calls.live, 2);
});

test('a refused download shows the Worker’s sentence and saves nothing', async (t) => {
  const m = await mount(t, { md: () => { throw refused(404, 'report_version_not_found', 'This project has no report version with that number.'); } });
  await m.press('report-download-md');
  assert.match(m.text('report-download-failed'), /Download unavailable: This project has no report version with that number\./);
  assert.equal(m.byTid('report-download-saved'), null);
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

test('the section adds no /api method and rebuilds no file in the browser', () => {
  const src = readFileSync(new URL('../src/pages/research/study/sections/ReportAndMonitoring.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /\bfetch\(|new Blob|createObjectURL/);
  assert.match(src, /researchStudyReportsApi\.downloadMarkdown/);
});
