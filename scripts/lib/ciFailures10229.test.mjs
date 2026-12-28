// D10229: failure-evidence completeness is tracked per file, so one nested test does not make a whole part unknown.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import reporter from './ciFailureReporter.mjs';
import { compareEvidence, failureReport } from './ciFailures.mjs';
import { spawnSync } from 'node:child_process';
import { runPart } from '../test-drift-parts.mjs';

const sha = 'a'.repeat(40);
const A = 'scripts/lib/a.test.mjs', B = 'scripts/lib/b.test.mjs';
async function stream(events) { const rows = []; for await (const line of reporter((async function* () { yield* events; })())) rows.push(JSON.parse(line)); return rows; }
const pass = (file, nesting = 0, name = 'passes') => ({ type: 'test:pass', data: { file, name, nesting, details: { type: 'test' } } });
const fail = (file, nesting = 0, name = 'fails') => ({ type: 'test:fail', data: { file, name, nesting, details: { type: 'test', error: { code: 'ERR_ASSERTION' } } } });
/** Where runPart told the failure reporter to write. */
const destination = (cmd) => /--test-reporter-destination=["']?([^\s"']*ci-evidence[^\s"']*)/.exec(cmd)[1];
// The same path test-drift-parts takes: reporter rows, then the end record, into failureReport.
const asReport = (rows, extra = {}) => {
  const end = rows.at(-1);
  return failureReport({ failures: rows.filter((r) => r.file), files: end.files, uncertainFiles: end.uncertainFiles, complete: end.end === true && end.complete === true && Array.isArray(end.uncertainFiles), status: 1, testedSha: sha, ...extra });
};
// A complete base report on the exact base that ran a.test.mjs and b.test.mjs and failed nothing.
const cleanBase = () => asReport([{ end: true, files: [A, B], uncertainFiles: [], complete: true }], { status: 0 });

test('fixture: a top-level failure in a.test.mjs is the PR\'s own although b.test.mjs passed a nested test', async () => {
  const rows = await stream([fail(A), pass(B, 1)]);
  assert.equal(rows.at(-1).complete, true);
  assert.deepEqual(rows.at(-1).uncertainFiles, [B]);
  const r = compareEvidence({ current: [asReport(rows)], base: [cleanBase()], baseSha: sha });
  assert.equal(r.verdict, 'pr_failure');
  assert.deepEqual(r.own.map((f) => f.file), [A]);
  assert.deepEqual(r.unknown, []);
});

test('fixture: a nested failure in b.test.mjs stays unknown', async () => {
  const rows = await stream([fail(A), fail(B, 1)]);
  const r = compareEvidence({ current: [asReport(rows)], base: [cleanBase()], baseSha: sha });
  assert.deepEqual(r.own.map((f) => f.file), [A]);
  assert.deepEqual(r.unknown.map((f) => f.file), [B]);
});

test('fixture: a top-level failure in a file that also had a nested result is unknown, never inferred from a sibling', async () => {
  const rows = await stream([fail(B), pass(B, 1), pass(A)]);
  const r = compareEvidence({ current: [asReport(rows)], base: [cleanBase()], baseSha: sha });
  assert.deepEqual(r.unknown.map((f) => f.file), [B]);
  assert.equal(r.verdict, 'main_health_unknown');
});

test('fixture: a file uncertain in the base report is not evidence for that file, but stays evidence for its siblings', async () => {
  const base = asReport([{ end: true, files: [A, B], uncertainFiles: [B], complete: true }], { status: 0 });
  const r = compareEvidence({ current: [asReport(await stream([fail(A), fail(B)]))], base: [base], baseSha: sha });
  assert.deepEqual(r.own.map((f) => f.file), [A]);
  assert.deepEqual(r.unknown.map((f) => f.file), [B]);
  // The same failure in the base's certain file is inherited, not own.
  const failedBase = asReport([{ file: A, test: 'fails' }, { end: true, files: [A, B], uncertainFiles: [B], complete: true }]);
  assert.equal(compareEvidence({ current: [asReport(await stream([fail(A)]))], base: [failedBase], baseSha: sha }).verdict, 'inherited_main_failure');
});

test('fixture: a cancelled summary, over 200 failures or a missing end record still make every failure unknown', async () => {
  const cancelled = await stream([fail(A), { type: 'test:summary', data: { counts: { cancelled: 1 } } }]);
  assert.equal(compareEvidence({ current: [asReport(cancelled)], base: [cleanBase()], baseSha: sha }).verdict, 'main_health_unknown');
  const flood = await stream(Array.from({ length: 201 }, (_, i) => fail(A, 0, `fails ${i}`)));
  assert.equal(flood.at(-1).complete, false);
  assert.equal(compareEvidence({ current: [asReport(flood)], base: [cleanBase()], baseSha: sha }).own.length, 0);
  // A stream with no end record, or an end record with no per-file list, read through runPart's own path.
  const dir = mkdtempSync(join(tmpdir(), 's22-10229-'));
  try {
    for (const lines of [[{ file: A, test: 'fails' }], [{ file: A, test: 'fails' }, { end: true, files: [A], complete: true }]]) {
      const status = runPart({ commands: [`node --test ${A}`], env: { CI_FAILURE_DIR: dir, GITHUB_SHA: sha }, flakyList: () => [], changedFiles: () => [], log() {}, error() {},
        sh: (cmd) => { writeFileSync(destination(cmd), lines.map((l) => JSON.stringify(l)).join('\n')); return { status: 1 }; } });
      assert.equal(status, 1);
      const [report] = JSON.parse(readFileSync(join(dir, 'failures.json'), 'utf8'));
      assert.equal(report.complete, false);
      assert.equal(compareEvidence({ current: [report], base: [cleanBase()], baseSha: sha }).verdict, 'main_health_unknown');
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('format: version 2 carries the list; a version 2 base without it, or a version 1 incomplete base, is never evidence', () => {
  const r = failureReport({ complete: true, files: [A], uncertainFiles: [B, '../x'] });
  assert.equal(r.version, 2); assert.deepEqual(r.uncertainFiles, [B]); assert.equal(r.complete, false);
  assert.equal(failureReport({ complete: true, files: [A], uncertainFiles: 'all' }).complete, false);
  const current = asReport([{ file: A, test: 'fails' }, { end: true, files: [A], uncertainFiles: [], complete: true }]);
  const { uncertainFiles, ...noList } = cleanBase();
  assert.equal(compareEvidence({ current: [current], base: [noList], baseSha: sha }).verdict, 'main_health_unknown');
  const { uncertainFiles: dropped, ...currentNoList } = current;
  assert.equal(compareEvidence({ current: [currentNoList], base: [cleanBase()], baseSha: sha }).verdict, 'main_health_unknown');
  const oldIncomplete = { version: 1, testedSha: sha, status: 0, complete: false, files: [A, B], failures: [] };
  assert.equal(compareEvidence({ current: [current], base: [oldIncomplete], baseSha: sha }).verdict, 'main_health_unknown');
  const oldComplete = { version: 1, testedSha: sha, status: 0, complete: true, files: [A, B], failures: [] };
  assert.equal(compareEvidence({ current: [current], base: [oldComplete], baseSha: sha }).verdict, 'pr_failure');
});

test('end to end: real node --test, a failing top-level test beside a file with a passing describe block', () => {
  const dir = mkdtempSync(join(tmpdir(), 's22-10229-real-'));
  try {
    writeFileSync(join(dir, 'a.test.mjs'), "import { test } from 'node:test'; import assert from 'node:assert/strict'; test('a fails', () => assert.equal(1, 2));");
    writeFileSync(join(dir, 'b.test.mjs'), "import { describe, it } from 'node:test'; describe('group', () => { it('b passes', () => {}); });");
    const status = runPart({ commands: ['node --test a.test.mjs b.test.mjs'], env: { CI_FAILURE_DIR: dir, GITHUB_SHA: sha, GITHUB_RUN_ID: '10', GITHUB_RUN_ATTEMPT: '1', CI_FAILURE_PART: 'rest' }, root: process.cwd(),
      sh: (cmd) => { const env = { ...process.env }; delete env.NODE_TEST_CONTEXT; return spawnSync('sh', ['-c', cmd], { encoding: 'utf8', env, cwd: dir }); },
      flakyList: () => [], changedFiles: () => [], log() {}, error() {} });
    assert.equal(status, 1);
    const [report] = JSON.parse(readFileSync(join(dir, 'failures.json'), 'utf8'));
    assert.equal(report.complete, true);
    assert.deepEqual(report.uncertainFiles, ['b.test.mjs']);
    const base = failureReport({ complete: true, status: 0, files: ['a.test.mjs', 'b.test.mjs'], uncertainFiles: [], testedSha: sha });
    const r = compareEvidence({ current: [report], base: [base], baseSha: sha });
    assert.equal(r.verdict, 'pr_failure'); assert.deepEqual(r.own.map((f) => f.test), ['a fails']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the reporter file sits in a new private folder for each run, and the folder is gone afterwards', () => {
  const dir = mkdtempSync(join(tmpdir(), 's22-10229-private-')), seen = [];
  const run = (sh) => runPart({ commands: [`node --test ${A}`], env: { CI_FAILURE_DIR: dir, GITHUB_SHA: sha }, flakyList: () => [], changedFiles: () => [], log() {}, error() {}, sh });
  try {
    const look = (cmd) => { const folder = dirname(destination(cmd)); seen.push(folder); assert.equal(statSync(folder).mode & 0o077, 0, 'no other user may read or write it'); };
    run((cmd) => { look(cmd); return { status: 1 }; });
    run((cmd) => { look(cmd); return { status: 0 }; });
    assert.throws(() => run((cmd) => { look(cmd); throw new Error('synthetic'); }), /synthetic/);
    assert.equal(new Set(seen).size, 3, 'no two runs share a folder');
    for (const folder of seen) { assert.notEqual(folder, tmpdir()); assert.ok(!existsSync(folder), 'removed, even when the run throws'); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
