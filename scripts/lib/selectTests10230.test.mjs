// D10230: an incomplete dependency trace is never used for test selection or timing weights.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { select, score, traceAtOrBefore, replayInputs } from './selectTests.mjs';
import { newestMainArtifact, runEvidence } from './shardPlan.mjs';
import { mergeTraces } from '../ci/merge-test-deps.mjs';
import { timingsOf, buildPlan } from '../test-drift-parts.mjs';

const now = Date.parse('2026-12-13T12:00:00Z');
const tests = Array.from({ length: 5 }, (_, i) => `test/${i}.test.mjs`);
const row = (files = []) => ({ files, directories: [] });
const sha = (i) => i.toString(16).padStart(40, '0');

test('fixture: a trace with rows for 1 of 5 tests is a full fallback, never a narrowed empty selection', () => {
  // Test 3 reads config/x.json with fs; nothing imports it, and test 3 has no row.
  const deps = { generatedAt: '2026-12-13T11:00:00Z', complete: true, tests: { [tests[0]]: row() } };
  const r = select({ changed: ['config/x.json'], deps, tests, meta: { now, ageCommits: 0 } });
  assert.equal(r.mode, 'full'); assert.equal(r.reason, 'incomplete-trace'); assert.deepEqual(r.files, tests);
  // The failing untraced test is therefore never a miss.
  assert.deepEqual(score(r, { verdict: 'pr_failure', failures: [{ file: tests[3] }] }).misses, []);
});

test('fixture: rows for every test but no complete flag, or complete: false, is a full fallback', () => {
  const tests5 = Object.fromEntries(tests.map((t) => [t, row()]));
  for (const extra of [{}, { complete: false }, { complete: 'true' }, { complete: 1 }]) {
    const deps = { generatedAt: '2026-12-13T11:00:00Z', ...extra, tests: tests5 };
    assert.equal(select({ changed: ['config/x.json'], deps, tests, meta: { now, ageCommits: 0 } }).reason, 'incomplete-trace');
  }
  const whole = { generatedAt: '2026-12-13T11:00:00Z', complete: true, tests: { ...tests5, [tests[3]]: row(['config/x.json']) } };
  assert.deepEqual(select({ changed: ['config/x.json'], deps: whole, tests, meta: { now, ageCommits: 0 } }).files, [tests[3]]);
});

test('fixture: a test this change adds needs no row, but a test added since the trace does', () => {
  const deps = { generatedAt: '2026-12-13T11:00:00Z', complete: true, tests: Object.fromEntries(tests.map((t) => [t, row()])) };
  const added = 'test/new.test.mjs';
  const own = select({ changed: [{ status: 'A', path: added }], deps, tests: [...tests, added], meta: { now, ageCommits: 0 } });
  assert.deepEqual([own.mode, own.files], ['selected', [added]]);
  const since = select({ changed: ['config/x.json'], deps, tests: [...tests, added], meta: { now, ageCommits: 0 } });
  assert.equal(since.reason, 'incomplete-trace');
});

test('fixture: a trace artifact from a run that failed or was cancelled is never chosen', () => {
  const art = (id, s, conclusion, extra = {}) => ({ id, name: `test-deps-${s}`, expired: false, created_at: `2026-12-13T1${id}:00:00Z`, workflow_run: { head_sha: s, ...(conclusion ? { conclusion } : {}) }, ...extra });
  const line = [sha(1), sha(2)];
  assert.equal(traceAtOrBefore(line, [art(1, sha(1), 'failure')]), null);
  assert.equal(traceAtOrBefore(line, [art(1, sha(1), 'cancelled')]), null);
  assert.deepEqual(traceAtOrBefore(line, [art(1, sha(1), 'failure'), art(2, sha(2), 'success')]), { id: 2, created_at: '2026-12-13T12:00:00Z', sha: sha(2), ageCommits: 1 });
  assert.equal(traceAtOrBefore(line, [art(3, sha(1), undefined)]).id, 3);
  assert.equal(traceAtOrBefore(line, [{ ...art(4, sha(1)), name: `test-deps-partial-${sha(1)}-1` }]), null);
});

test('fixture: the timing artifact picker skips failed runs and partial or suffixed names', () => {
  const art = (id, s, extra = {}) => ({ id, name: `test-deps-${s}`, expired: false, created_at: `2026-12-13T1${id}:00:00Z`, workflow_run: { head_sha: s }, ...extra });
  const commits = [{ sha: sha(1) }, { sha: sha(2) }];
  assert.equal(newestMainArtifact([art(1, sha(1)), art(2, sha(2), { workflow_run: { head_sha: sha(2), conclusion: 'failure' } })], commits).id, 1);
  assert.equal(newestMainArtifact([art(1, sha(1)), art(2, sha(2), { name: `test-deps-partial-${sha(2)}-1` })], commits).id, 1);
  assert.equal(newestMainArtifact([art(2, sha(2), { name: 'test-deps-other' })], commits), null);
  assert.equal(newestMainArtifact([art(2, sha(2), { workflow_run: { head_sha: sha(2), conclusion: 'success' } })], commits).id, 2);
});

test('mergeTraces: 941 expected files without a root record give complete: false in both files', () => {
  const expected = Array.from({ length: 941 }, (_, i) => `frontend/test/t${i}.test.mjs`);
  const { dependencies, timings } = mergeTraces([], expected, { sha: sha(1), node: 'v22' });
  for (const out of [dependencies, timings]) {
    assert.equal(out.complete, false); assert.equal(out.expectedCount, 941); assert.equal(out.untracedCount, 941);
  }
  assert.equal(timings.untraced.length, 941);
});

test('mergeTraces: complete only with a root for every expected test and no invalid record', () => {
  const rec = (t, isTest = true) => ({ test: t, isTest, opaque: false, wallMs: 5, exitCode: 0, reads: [], directories: [], modules: [], sqlite: [], children: [], probes: { hits: [], misses: [] } });
  const expected = ['a.test.mjs', 'b.test.mjs'];
  assert.equal(mergeTraces([rec('a.test.mjs'), rec('b.test.mjs')], expected, { sha: sha(1), node: 'v22' }).dependencies.complete, true);
  assert.equal(mergeTraces([rec('a.test.mjs'), rec('b.test.mjs', false)], expected, { sha: sha(1), node: 'v22' }).dependencies.complete, false);
  const invalid = mergeTraces([rec('a.test.mjs'), rec('b.test.mjs')], expected, { sha: sha(1), node: 'v22', invalid: 1 });
  assert.equal(invalid.dependencies.complete, false); assert.equal(invalid.timings.invalid, 1);
  assert.equal(mergeTraces([], [], { sha: sha(1), node: 'v22' }).dependencies.complete, false);
});

test('timing weights: an incomplete timings file plans with equal weights, a complete one with its durations', () => {
  const tests = { 'a.test.mjs': { wallMs: 120, exitCode: 0 } };
  assert.deepEqual(timingsOf({ complete: true, tests, untraced: [] }), { 'a.test.mjs': 120 });
  for (const extra of [{}, { complete: false }, { complete: 'yes' }]) assert.deepEqual(timingsOf({ ...extra, tests, untraced: ['b.test.mjs'] }), {});
  const scripts = JSON.parse(readFileSync('package.json', 'utf8')).scripts;
  const equal = buildPlan(scripts, {});
  const partial = buildPlan(scripts, timingsOf({ complete: false, tests: { 'frontend/test/a.test.mjs': { wallMs: 9e9, exitCode: 0 } } }));
  assert.deepEqual(partial, equal);
});

test('replay: a recorded trace is complete only when its own timings listed no untraced test', () => {
  const deps = { sha: sha(1), tests: Object.fromEntries(tests.map((t, i) => [t, row(i ? [] : ['x.sql'])])) };
  const base = { changed: [{ status: 'M', path: 'x.sql' }], deps, traceCreatedAt: '2026-12-13T11:00:00Z', ageCommits: 0 };
  assert.equal(select(replayInputs({ ...base, untraced: [] })).mode, 'selected');
  for (const untraced of [['test/9.test.mjs'], null, undefined, 'none']) assert.equal(select(replayInputs({ ...base, untraced })).reason, 'incomplete-trace');
  assert.equal(select(replayInputs({ ...base, deps: { ...deps, complete: false }, untraced: [] })).reason, 'incomplete-trace');
});

test('backtest: a full fallback is printed as FULL, never PASS', () => {
  const dir = mkdtempSync(join(tmpdir(), 's22-10230-'));
  try {
    const episode = JSON.parse(readFileSync('scripts/lib/fixtures/red_main_episodes.json', 'utf8')).episodes[0];
    const deps = { sha: episode.trace.sha, tests: Object.fromEntries(episode.failingFiles.map((f) => [f, row()])) };
    writeFileSync(join(dir, `${episode.firstRedCommit}.json`), JSON.stringify(replayInputs({ changed: [{ status: 'M', path: 'x.sql' }], deps, untraced: null, traceCreatedAt: episode.createdAt, ageCommits: 0 })));
    const out = spawnSync(process.execPath, ['scripts/select-tests.mjs', '--backtest', '--evidence', dir], { encoding: 'utf8' });
    assert.equal(out.status, 0, out.stderr);
    const line = out.stdout.split('\n').find((l) => l.startsWith(episode.firstRedCommit));
    assert.match(line, /: FULL \(incomplete-trace\)/);
    assert.doesNotMatch(line, /PASS/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('run evidence: a listed success is verified, a missing conclusion is only unavailable, anything else refuses', () => {
  const run = (workflow_run) => ({ id: 1, name: `test-deps-${sha(1)}`, workflow_run });
  assert.equal(runEvidence(run({ head_sha: sha(1), conclusion: 'success' })), 'verified-success');
  for (const row of [run({ head_sha: sha(1) }), run({ head_sha: sha(1), conclusion: undefined }), run(undefined), {}, null]) assert.equal(runEvidence(row), 'unavailable');
  for (const conclusion of ['failure', 'cancelled', 'timed_out', 'skipped', 'neutral', null, '']) assert.equal(runEvidence(run({ head_sha: sha(1), conclusion })), 'not-success', String(conclusion));
  // A run that has not concluded yet (conclusion: null) is refused by both pickers, like a failed one.
  const open = { id: 9, name: `test-deps-${sha(1)}`, expired: false, created_at: '2026-12-13T10:00:00Z', workflow_run: { head_sha: sha(1), conclusion: null } };
  assert.equal(traceAtOrBefore([sha(1)], [open]), null);
  assert.equal(newestMainArtifact([open], [{ sha: sha(1) }]), null);
});

test('both picker CLIs keep stdout unchanged and say on stderr whether the run is verified or only unrefuted', () => {
  const dir = mkdtempSync(join(tmpdir(), 's22-10230-cli-'));
  try {
    const listed = (conclusion) => ({ id: 42, name: `test-deps-${sha(1)}`, expired: false, created_at: '2026-12-13T10:00:00Z', workflow_run: { head_sha: sha(1), ...(conclusion ? { conclusion } : {}) } });
    writeFileSync(join(dir, 'line.txt'), `${sha(1)}\n`);
    writeFileSync(join(dir, 'commits.json'), JSON.stringify([{ sha: sha(1) }]));
    for (const [conclusion, note] of [[undefined, /run conclusion unavailable from the artifact listing/], ['success', /run concluded success/]]) {
      writeFileSync(join(dir, `${sha(1)}.json`), JSON.stringify({ artifacts: [listed(conclusion)] }));
      writeFileSync(join(dir, 'artifacts.json'), JSON.stringify({ artifacts: [listed(conclusion)] }));
      const trace = spawnSync(process.execPath, ['scripts/select-tests.mjs', '--trace-artifact', join(dir, 'line.txt'), dir], { encoding: 'utf8' });
      assert.equal(trace.status, 0, trace.stderr);
      assert.deepEqual(JSON.parse(trace.stdout), { id: 42, created_at: '2026-12-13T10:00:00Z', sha: sha(1), ageCommits: 0 });
      assert.match(trace.stderr, note);
      const timing = spawnSync(process.execPath, ['scripts/test-drift-parts.mjs', '--main-artifact', join(dir, 'artifacts.json'), join(dir, 'commits.json')], { encoding: 'utf8' });
      assert.equal(timing.status, 0, timing.stderr);
      assert.equal(timing.stdout, '42\n');
      assert.match(timing.stderr, note);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
