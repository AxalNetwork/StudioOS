// D10227: select-tests and the dependency tracer list the same test files, read from one suite list.
import test from 'node:test';
import assert from 'node:assert/strict';
import { globSync, readdirSync } from 'node:fs';
import { testFiles } from '../select-tests.mjs';
import { EXPECTED } from '../ci/merge-test-deps.mjs';
import { driftSuites, suiteGlobs, suiteFiles, packageScripts } from './testSuites.mjs';

test('the selector inventory and the tracer expectation are the same sorted set', () => {
  const selector = testFiles();
  const tracer = [...new Set(globSync(EXPECTED))].sort();
  assert.deepEqual(selector, tracer);
  assert.ok(selector.some((f) => f.startsWith('merge-control/test/')), 'merge-control suites are listed');
  for (const dir of ['frontend/test/', 'cloudflare-worker/test/', 'meeting-bot/test/', 'scripts/lib/']) {
    assert.ok(selector.some((f) => f.startsWith(dir)), `${dir} suites are listed`);
  }
});

test('every --test glob reachable from test:drift is in the shared list', () => {
  // Read independently of testSuites.mjs: each `npm run` step of test:drift, each quoted argument after --test.
  const scripts = packageScripts();
  const reachable = [];
  for (const [, name] of scripts['test:drift'].matchAll(/npm run (\S+)/g)) {
    const cmd = scripts[name] || '';
    const at = cmd.indexOf('--test ');
    if (at < 0) continue;
    for (const token of cmd.slice(at + 7).split('&&')[0].trim().split(/\s+/)) reachable.push(token.replace(/['"]/g, ''));
  }
  assert.ok(reachable.length >= 6);
  assert.deepEqual([...new Set(reachable)].sort(), [...EXPECTED].sort());
  const listed = new Set(testFiles());
  for (const glob of reachable) {
    for (const file of globSync(glob)) assert.ok(listed.has(file), `${file} from ${glob}`);
  }
});

const synthetic = {
  'test:drift': 'npm run test:a && npm run test:b && npm run test:guards && node scripts/check.mjs',
  'test:a': "node --import ./x.mjs --test 'a/test/*.test.mjs' && tsc -p a",
  'test:b': "node --test 'b/*.test.ts' \"b/*.test.mjs\"",
  'test:guards': 'node scripts/run-guards.mjs',
  'test:decks': 'node --test frontend/test/deck.test.mjs',
};

test('fixture: only drift steps that run --test contribute, with every glob of each', () => {
  assert.deepEqual(driftSuites(synthetic), ['test:a', 'test:b']);
  assert.deepEqual(suiteGlobs(synthetic), ['a/test/*.test.mjs', 'b/*.test.ts', 'b/*.test.mjs']);
});

test('fixture: a suite dropped from test:drift leaves both inventories, never only one', () => {
  const without = { ...synthetic, 'test:drift': 'npm run test:a && npm run test:guards' };
  assert.deepEqual(suiteGlobs(without), ['a/test/*.test.mjs']);
  assert.throws(() => driftSuites({}), /no test:drift/);
});

test('fixture: the shared file list is de-duplicated and sorted', () => {
  const twice = { 'test:drift': 'npm run test:x && npm run test:y', 'test:x': "node --test 'scripts/lib/testSuites*.test.mjs'", 'test:y': "node --test 'scripts/lib/testSuites*.test.mjs'" };
  const files = suiteFiles(twice);
  assert.ok(files.includes('scripts/lib/testSuites10227.test.mjs'));
  assert.deepEqual(files, [...new Set(files)].sort());
});

test('every merge-control suite on disk is in both inventories (the 16 the selector used to miss)', () => {
  // Read the folder directly, not through any glob list, so a dropped glob cannot hide a file.
  const onDisk = readdirSync('merge-control/test').filter((f) => f.endsWith('.test.ts')).map((f) => `merge-control/test/${f}`).sort();
  assert.ok(onDisk.length >= 16, `expected at least 16 merge-control suites, found ${onDisk.length}`);
  const selector = new Set(testFiles());
  const tracer = new Set(globSync(EXPECTED));
  assert.deepEqual(onDisk.filter((f) => !selector.has(f)), [], 'missing from select-tests');
  assert.deepEqual(onDisk.filter((f) => !tracer.has(f)), [], 'missing from the tracer');
});
