// #10266: the Build Worker contracts workflow must fail when an expected contract file is
// missing, runs no test or skips one. Before this change each step carried
// `if: hashFiles(<file>) != ''`, so deleting a contract file skipped its step and the job
// stayed green, having run nothing.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { verdict } from '../../scripts/ci/run-counted-tests.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const WORKFLOWS = join(ROOT, '.github/workflows');
const FILE = join(WORKFLOWS, 'build-worker-contracts.yml');
const RUNNER = 'scripts/ci/run-counted-tests.mjs';
// A `run:` token naming a test file. Commands are split on spaces and checked token by token, so no
// regex runs over the whole line (CodeQL: a repeated group with an optional space backtracks).
const isTestFile = (token) => /^[\w./-]+$/.test(token) && (token.endsWith('.test.ts') || token.endsWith('.test.mjs'));

/** Steps of a workflow as { name, if, run } from its block YAML (no YAML dependency). */
function steps(text) {
  const out = [];
  let step = null;
  for (const line of text.split('\n')) {
    const start = /^ {6}- (?:name: (.*)|uses: .*)$/.exec(line);
    if (start) { step = { name: start[1] || '', if: null, run: '' }; out.push(step); continue; }
    if (!step) continue;
    const cond = /^ {8}if: (.*)$/.exec(line);
    if (cond) step.if = cond[1];
    const run = /^ {8}run: (.*)$/.exec(line);
    if (run) step.run = run[1];
  }
  return out;
}

const contractSteps = text => steps(text).filter(s => (s.run || '').trim().split(' ').some(isTestFile));

test('no contract step is conditional on hashFiles, in this workflow or any *-contracts.yml', () => {
  const files = readdirSync(WORKFLOWS).filter(f => f.endsWith('-contracts.yml'));
  assert.ok(files.includes('build-worker-contracts.yml'));
  for (const file of files) {
    for (const step of steps(readFileSync(join(WORKFLOWS, file), 'utf8'))) {
      assert.doesNotMatch(step.if || '', /hashFiles/, `${file}: step "${step.name}" is skipped when its file is absent`);
    }
  }
});

test('each contract step names files that exist and runs them through the counted runner', () => {
  const found = contractSteps(readFileSync(FILE, 'utf8'));
  assert.deepEqual(found.map(s => s.name), ['Connector contract', 'Mapping and local D1 contract']);
  for (const step of found) {
    const [node, runner, ...named] = step.run.trim().split(' ');
    assert.deepEqual([node, runner], ['node', RUNNER], step.name);
    assert.ok(named.length > 0 && named.every(isTestFile), `${step.name}: ${step.run}`);
    for (const file of named) assert.ok(existsSync(join(ROOT, file)), `${step.name}: ${file} does not exist`);
  }
});

test('verdict: zero tests, skips, todos and a failed run each fail; a clean run passes', () => {
  const f = 'a.test.ts';
  const row = (tests, extra = {}) => ({ [resolve(f)]: { tests, failed: 0, skipped: 0, todo: 0, ...extra } });
  assert.deepEqual(verdict([f], row(3), 0), []);
  assert.deepEqual(verdict([f], row(0), 0), [`${f} ran no test`]);
  assert.deepEqual(verdict([f], {}, 0), [`${f} ran no test`]);
  assert.deepEqual(verdict([f], row(3, { skipped: 1 }), 0), [`${f} skipped 1 test(s)`]);
  assert.deepEqual(verdict([f], row(3, { todo: 2 }), 0), [`${f} left 2 test(s) as todo`]);
  assert.deepEqual(verdict([f], row(0, { skippedSuites: 1 }), 0), [`${f} ran no test`, `${f} skipped 1 suite(s)`]);
  assert.deepEqual(verdict([f], row(1, { todoSuites: 2 }), 0), [`${f} left 2 suite(s) as todo`]);
  assert.deepEqual(verdict([f], row(3), 1), ['node --test exited 1']);
  assert.deepEqual(verdict([], {}, 0), ['no test file was named']);
});

// The two step commands from the workflow, run against fixture files in place of the contracts.
test('the workflow\'s own step commands fail for a missing, empty, skipping or failing file', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'contracts-10266-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const fixture = (name, body) => { const p = join(dir, name); writeFileSync(p, body); return p; };
  const good = fixture('good.test.ts', "import test from 'node:test';\nconst n: number = 1;\ntest('one', () => {});\ntest('two', () => { if (n !== 1) throw new Error('x'); });\n");
  const good2 = fixture('good2.test.mjs', "import test from 'node:test';\ntest.describe('group', () => { test.it('three', () => {}); });\n");
  const empty = fixture('empty.test.ts', 'export {};\n');
  const skipped = fixture('skip.test.mjs', "import test from 'node:test';\ntest('ran', () => {});\ntest('skipped', t => t.skip());\n");
  const todo = fixture('todo.test.mjs', "import test from 'node:test';\ntest('ran', () => {});\ntest.todo('later');\n");
  // #11071: a passing sibling must not hide a directive on the suite itself.
  const skippedSuite = fixture('skip-suite.test.mjs', "import test from 'node:test';\ntest('ran', () => {});\ntest.describe.skip('group', () => { test.it('inside', () => {}); });\n");
  const todoSuite = fixture('todo-suite.test.mjs', "import test from 'node:test';\ntest('ran', () => {});\ntest.describe.todo('later', () => {});\n");
  const failing = fixture('fail.test.mjs', "import test from 'node:test';\ntest('red', () => { throw new Error('red'); });\n");
  const crashing = fixture('crash.test.ts', "import 'no-such-package-10266';\n");
  const gone = join(dir, 'gone.test.ts');
  const commands = contractSteps(readFileSync(FILE, 'utf8')).map(s => s.run);
  const run = (command, files) => {
    const args = command.trim().split(' ').slice(1).filter(token => !isTestFile(token));
    return spawnSync(process.execPath, [...args, ...files], { cwd: ROOT, encoding: 'utf8' });
  };
  for (const command of commands) {
    const ok = run(command, [good, good2]);
    assert.equal(ok.status, 0, ok.stderr);
    const lines = ok.stdout.split('\n');
    assert.ok(lines.includes(`discovered: 2 file(s): ${good}, ${good2}`), ok.stdout);
    assert.ok(lines.includes(`executed: 3 test(s): ${good} 2, ${good2} 1`), ok.stdout);
    for (const [file, reason] of [[skippedSuite, 'skipped 1 suite(s)'], [todoSuite, 'left 1 suite(s) as todo']]) {
      const res = run(command, [good, file]);
      assert.equal(res.status, 1, res.stdout + res.stderr);
      assert.ok(res.stdout.split('\n').includes(`executed: 3 test(s): ${good} 2, ${file} 1`), res.stdout);
      assert.ok(res.stderr.split('\n').includes(`::error::${file} ${reason}`), res.stderr);
    }
    for (const [label, files] of [['one expected file missing', [good, gone]], ['both expected files missing', [gone, gone.replace('gone', 'gone2')]],
      ['a file with no test', [empty]], ['a skipped test', [skipped]], ['a todo test', [todo]], ['a failing test', [failing]],
      ['a file that cannot load', [crashing]], ['no file named', []]]) {
      const res = run(command, files);
      assert.notEqual(res.status, 0, `${label} must fail:\n${res.stdout}\n${res.stderr}`);
      assert.match(res.stderr, /::error::/, label);
    }
  }
});
