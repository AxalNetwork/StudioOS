// #11372: a failing todo test never fails the run, so it is no failure in the CI evidence and never hides a real one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { compareEvidence } from './ciFailures.mjs';
import { digest } from './ciDigest.mjs';
import { artifactForDigest } from '../ci-digest.mjs';
import { runPart } from '../test-drift-parts.mjs';

const sha = 'a'.repeat(40), PART = 'worker-1-of-6', FILE = 'a.test.mjs';
const HEAD = "import { describe, it, test } from 'node:test'; import assert from 'node:assert/strict'; const fails = () => assert.equal(1, 2);\n";
// Every way node:test marks a todo: a reason, `true`, an empty reason, t.todo(), and children of a todo test or suite.
const TODOS = [
  "test('todo with a reason', { todo: '#7832' }, fails);",
  "test('todo true', { todo: true }, fails);",
  "test('todo with an empty reason', { todo: '' }, fails);",
  "test('todo from the context', (t) => { t.todo('later'); fails(); });",
].join('\n');
const NESTED = "test('todo parent', { todo: 'x' }, async (t) => { await t.test('child', fails); });\ndescribe('todo suite', { todo: 'x' }, () => { it('in suite', fails); });";

/** Run one real node --test file down the path CI takes, and return its exit status and evidence report. */
function run(body) {
  const dir = mkdtempSync(join(tmpdir(), 's10-11372-'));
  try {
    writeFileSync(join(dir, FILE), HEAD + body);
    const status = runPart({ commands: [`node --test ${FILE}`], root: process.cwd(), flakyList: () => [], changedFiles: () => [], log() {}, error() {},
      env: { CI_FAILURE_DIR: dir, GITHUB_SHA: sha, GITHUB_RUN_ID: '10', GITHUB_RUN_ATTEMPT: '1', CI_FAILURE_PART: PART },
      sh: (cmd) => { const env = { ...process.env }; delete env.NODE_TEST_CONTEXT; return spawnSync('sh', ['-c', cmd], { encoding: 'utf8', env, cwd: dir }); } });
    const [report] = JSON.parse(readFileSync(join(dir, 'failures.json'), 'utf8'));
    return { status, report };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const names = (report) => report.failures.map((f) => f.test);

test('todo tests before a real failure: only the real one is evidence, and `todo: false` is a real one', () => {
  const { status, report } = run(`${TODOS}\n${NESTED}\ntest('real failure', fails);\ntest('not a todo', { todo: false }, fails);`);
  assert.equal(status, 1);
  assert.deepEqual(names(report), ['real failure', 'not a todo']);
});

test('the digest names the real failure of a suite whose todo test failed first', () => {
  const { report } = run(`${TODOS}\ntest('real failure', fails);`);
  const evidence = compareEvidence({ current: [report], base: [], baseSha: sha });
  const d = digest({ classification: { verdict: evidence.verdict }, headSha: sha, artifact: artifactForDigest(evidence, sha),
    jobs: [{ name: `suite (${PART})`, conclusion: 'failure', html_url: 'https://github.com/o/r/actions/runs/1/job/2', steps: [] }] });
  assert.equal(d.failures.length, 1);
  assert.match(d.failures[0].detail, /real failure/);
  assert.doesNotMatch(d.failures[0].detail, /todo/);
});

test('a test that is a failing todo on the base and really fails on the PR is the PR\'s own, not inherited', () => {
  // The base part is red for another reason: a part that passes records no failures at all.
  const base = run("test('refund is idempotent', { todo: '#1' }, fails); test('something else', fails);").report;
  const current = run("test('refund is idempotent', fails);").report;
  const r = compareEvidence({ current: [current], base: [base], baseSha: sha });
  assert.equal(r.verdict, 'pr_failure');
  assert.deepEqual(r.own.map((f) => f.test), ['refund is idempotent']);
});
