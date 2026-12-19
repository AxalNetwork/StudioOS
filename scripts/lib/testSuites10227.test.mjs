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
  // Every `&&` segment is read, in test:drift itself and in each script it runs, so a second `node --test` in one
  // script or a direct one in test:drift is seen here even if the helper misses it.
  const scripts = packageScripts();
  const reachable = [];
  const segments = (cmd) => cmd.split('&&').map((s) => s.trim());
  for (const segment of segments(scripts['test:drift'])) {
    const name = /^npm run (\S+)/.exec(segment)?.[1];
    assert.ok(!name || typeof scripts[name] === 'string', `test:drift runs ${name}, which package.json lacks`);
    for (const part of name ? segments(scripts[name]) : [segment]) {
      const at = part.indexOf('--test ');
      if (at < 0) continue;
      for (const token of part.slice(at + 7).trim().split(/\s+/)) reachable.push(token.replace(/['"]/g, ''));
    }
  }
  assert.ok(reachable.length > 0);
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

test('every merge-control suite on disk is in both inventories (the selector used to miss all of them)', () => {
  // Read the folder directly, not through any glob list, so a dropped glob cannot hide a file.
  const onDisk = readdirSync('merge-control/test').filter((f) => f.endsWith('.test.ts')).map((f) => `merge-control/test/${f}`).sort();
  assert.ok(onDisk.length > 0, 'merge-control/test holds suites');
  const selector = new Set(testFiles());
  const tracer = new Set(globSync(EXPECTED));
  assert.deepEqual(onDisk.filter((f) => !selector.has(f)), [], 'missing from select-tests');
  assert.deepEqual(onDisk.filter((f) => !tracer.has(f)), [], 'missing from the tracer');
});

test('fixture: a drift step naming a script package.json lacks is an error, never a silently dropped suite', () => {
  const missing = { ...synthetic, 'test:drift': 'npm run test:a && npm run test:gone && npm run test:b' };
  assert.throws(() => suiteGlobs(missing), /npm run test:gone.*does not define/);
  assert.throws(() => driftSuites(missing), /npm run test:gone.*does not define/);
  assert.throws(() => suiteFiles(missing), /does not define/);
});

test('fixture: every --test command counts, in a script that runs two and directly in test:drift', () => {
  const scripts = {
    'test:drift': "npm run test:two && node --test 'direct/*.test.mjs' && node scripts/check.mjs",
    'test:two': "node --test 'one/*.test.mjs' && tsc -p one && node --import ./l.mjs --test 'two/*.test.ts' 'two/*.test.mjs'",
  };
  assert.deepEqual(suiteGlobs(scripts), ['one/*.test.mjs', 'two/*.test.ts', 'two/*.test.mjs', 'direct/*.test.mjs']);
  assert.deepEqual(driftSuites(scripts), ['test:two']);
});

test('fixture: a script reached through npm run inside a suite script is followed, and a cycle is an error', () => {
  const nested = { 'test:drift': 'npm run test:outer', 'test:outer': 'npm run test:inner && tsc', 'test:inner': "node --test 'in/*.test.mjs'" };
  assert.deepEqual(suiteGlobs(nested), ['in/*.test.mjs']);
  assert.deepEqual(driftSuites(nested), ['test:outer']);
  const loop = { 'test:drift': 'npm run test:x', 'test:x': 'npm run test:y', 'test:y': 'npm run test:x' };
  assert.throws(() => suiteGlobs(loop), /reaches itself: test:drift -> test:x -> test:y -> test:x/);
});
