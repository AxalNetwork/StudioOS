// D5610-p5 (#10228): the 300-run gate counts distinct narrowed selections, never full fallbacks or copies.
import test from 'node:test';
import assert from 'node:assert/strict';
import { select, score, report, runKey, GATE_RUNS } from './selectTests.mjs';

const now = Date.parse('2026-12-13T12:00:00Z');
const tests = Array.from({ length: 10 }, (_, i) => `test/${i}.test.mjs`);
const deps = { generatedAt: '2026-12-13T11:00:00Z', complete: true, tests: Object.fromEntries(tests.map((t, i) => [t, { files: [`src/${i}.mjs`], directories: [] }])) };
const pr = (file) => ({ verdict: 'pr_failure', failures: [{ file }] });
const sha = (i) => i.toString(16).padStart(40, '0');

// A real selection: one changed source file narrows to its one reader, which is also the failing test.
const narrowed = (i, extra = {}) => {
  const selection = select({ changed: ['src/0.mjs'], deps, tests, meta: { now, ageCommits: 0 } });
  assert.equal(selection.mode, 'selected');
  return { kind: 'selection-shadow', run: String(1000 + i), attempt: '1', sha: sha(i + 1), ...selection, ...score(selection, pr(tests[0])), ...extra };
};
// A full fallback: package.json changed, so every file is listed and nothing can miss.
const fallback = (i) => {
  const selection = select({ changed: ['package.json'], deps, tests, meta: { now, ageCommits: 0 } });
  assert.equal(selection.mode, 'full');
  return { kind: 'selection-shadow', run: String(5000 + i), attempt: '1', sha: sha(i + 1), ...selection, ...score(selection, pr(tests[0])) };
};

test('fixture: 300 scored full fallbacks are reported as fallbacks and do not meet the gate', () => {
  const r = report(Array.from({ length: GATE_RUNS }, (_, i) => fallback(i)));
  assert.equal(r.failing, 300); assert.equal(r.misses, 0); assert.equal(r.fallbackFraction, 1);
  assert.equal(r.counted, 0); assert.equal(r.fullFallbacks, 300);
  assert.equal(r.gate, 'not-met');
});

test('fixture: 300 copies of one scored selected record count once, with 299 duplicates', () => {
  const one = narrowed(0);
  const r = report(Array.from({ length: GATE_RUNS }, () => ({ ...one })));
  assert.equal(r.duplicates, 299); assert.equal(r.counted, 1);
  assert.equal(r.gate, 'not-met');
});

test('300 distinct scored selected records with no misses still require the backtest', () => {
  const r = report(Array.from({ length: GATE_RUNS }, (_, i) => narrowed(i)));
  assert.equal(r.counted, 300); assert.equal(r.duplicates, 0); assert.equal(r.misses, 0);
  assert.equal(r.gate, 'backtest-required');
});

test('the threshold is not lowered: 299 distinct selected records plus full fallbacks stay not-met', () => {
  const r = report([...Array.from({ length: GATE_RUNS - 1 }, (_, i) => narrowed(i)), ...Array.from({ length: 50 }, (_, i) => fallback(i))]);
  assert.equal(r.counted, 299); assert.equal(r.fullFallbacks, 50);
  assert.equal(r.gate, 'not-met');
});

test('one miss anywhere, a full-mode miss included, fails the gate', () => {
  const rows = Array.from({ length: GATE_RUNS }, (_, i) => narrowed(i));
  assert.equal(report([...rows, { ...narrowed(400), ...score({ files: [] }, pr(tests[3])) }]).gate, 'not-met');
  // A failing file outside the inventory misses even in full mode.
  const outside = { ...fallback(0), ...score({ files: tests }, pr('merge-control/test/x.test.ts')) };
  assert.equal(outside.misses.length, 1);
  assert.equal(report([...rows, outside]).gate, 'not-met');
});

test('attempts are distinct runs; a record with no run id falls back to its head SHA; no identity never counts', () => {
  assert.equal(runKey({ run: '7', attempt: '2' }), 'run:7:2');
  assert.equal(runKey({ run: '7' }), 'run:7:1');
  assert.equal(runKey({ run: null, sha: sha(9) }), `sha:${sha(9)}`);
  assert.equal(runKey({ run: 'x', sha: 'nope' }), null);
  const retried = [narrowed(0), narrowed(0, { attempt: '2' })];
  assert.equal(report(retried).counted, 2);
  const bySha = [narrowed(0, { run: null }), narrowed(0, { run: null })];
  assert.equal(report(bySha).duplicates, 1);
  const anonymous = Array.from({ length: GATE_RUNS }, () => narrowed(0, { run: null, sha: null }));
  const r = report(anonymous);
  assert.equal(r.unidentified, 300); assert.equal(r.counted, 0); assert.equal(r.gate, 'not-met');
});

test('unscored and malformed records never count', () => {
  const rows = Array.from({ length: GATE_RUNS }, (_, i) => ({ ...narrowed(i), scoring: 'unscored', misses: null, failing: null }));
  assert.equal(report(rows).counted, 0);
  const odd = Array.from({ length: GATE_RUNS }, (_, i) => ({ ...narrowed(i), mode: 'partial' }));
  assert.equal(report(odd).gate, 'not-met');
});

test('the shadow record carries its run id and attempt, so a re-run is its own run and a copy is a duplicate', async () => {
  const { spawnSync } = await import('node:child_process');
  const { mkdtempSync, readFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 's22-10228-'));
  try {
    const output = join(dir, 'record.json');
    const r = spawnSync(process.execPath, ['scripts/select-tests.mjs', '--deps', join(dir, 'missing.json'), '--failures', dir, '--output', output],
      { encoding: 'utf8', env: { ...process.env, BASE_SHA: '0'.repeat(40), GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '2' } });
    assert.equal(r.status, 0, r.stderr);
    const record = JSON.parse(readFileSync(output, 'utf8'));
    assert.equal(record.attempt, '2');
    assert.equal(runKey(record), 'run:123:2');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
