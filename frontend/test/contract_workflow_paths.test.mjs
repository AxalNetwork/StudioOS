// #10279 (owner answer B, 2026-12-13): each supplemental `*-contracts.yml` starts on a path filter, and that filter must
// select every test the workflow runs and every `src` file those tests import or read directly. The four shared entry
// points in `SHARED` stay off the filters on purpose. Transitive and computed imports are out of scope (#10279).
// The billing workflow's route imports and SQL folder are #10265's guard, in billing_webhook_ci_9165.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import {
  SHARED, contractWorkflows, directImports, gaps, matchedBy, pathMatcher, readWorkflow, stripComments, testRunner,
} from '../../scripts/lib/contractWorkflowPaths.mjs';
import { REQUIRED } from '../../scripts/lib/requiredChecks.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

test('every contract workflow selects the tests it runs and the src files they import', () => {
  const workflows = contractWorkflows(ROOT);
  assert.ok(workflows.length >= 8, `found ${workflows.length} contract workflows`);
  const problems = [];
  for (const file of workflows) {
    const g = gaps(ROOT, file);
    assert.ok(g.paths.length, `${file} has a pull_request paths list`);
    assert.ok(g.tests.length, `${file} names at least one test in a run step`);
    for (const p of g.pathsIgnore) problems.push(`${file}: paths-ignore ${p} is not read by the guard; use a later !pattern in paths`);
    for (const t of g.missingTests) problems.push(`${file}: runs ${t}, which does not exist`);
    for (const r of g.missingRunners) problems.push(`${file}: runs its tests with ${r}, which does not exist`);
    for (const f of g.unselectedRunners) problems.push(`${file}: its tests run through ${f}, which no path pattern selects`);
    for (const t of g.unselectedTests) problems.push(`${file}: runs ${t}, which no path pattern selects`);
    for (const f of g.unselectedSrc) problems.push(`${file}: a named test imports ${f}, which no path pattern selects`);
  }
  assert.deepEqual(problems, [], `add the path, or put a shared entry point on SHARED with its reason:\n${problems.join('\n')}`);
});

test('the shared allow-list is the owner\'s four entry points, each with a reason and a file behind it', () => {
  assert.deepEqual(Object.keys(SHARED).sort(), [
    'cloudflare-worker/src/auth.ts', 'cloudflare-worker/src/index.ts', 'cloudflare-worker/src/util/authErrors.ts', 'frontend/src/ui/index.js',
  ]);
  for (const [file, why] of Object.entries(SHARED)) {
    assert.ok(existsSync(join(ROOT, file)), `${file} exists`);
    assert.ok(why.length > 20, `${file} says why it stays off the filters`);
  }
});

test('GitHub path patterns: * stays in one folder, ** crosses folders, a negation selects nothing', () => {
  assert.ok(pathMatcher('frontend/test/*d695*').test('frontend/test/add_lightbox_d695.test.mjs'));
  assert.ok(!pathMatcher('frontend/test/*d695*').test('frontend/test/lightbox_d685.test.mjs'));
  assert.ok(!pathMatcher('cloudflare-worker/src/*.ts').test('cloudflare-worker/src/services/x.ts'));
  assert.ok(pathMatcher('cloudflare-worker/src/services/channels/**').test('cloudflare-worker/src/services/channels/a/b.ts'));
  assert.ok(pathMatcher('cloudflare-worker/**/x.ts').test('cloudflare-worker/x.ts'));
  assert.ok(pathMatcher('cloudflare-worker/sql/migrations/*channel*').test('cloudflare-worker/sql/migrations/0400_channel_x.sql'));
  assert.ok(!matchedBy(['!cloudflare-worker/src/x.ts'], 'cloudflare-worker/src/x.ts'), 'a negation alone selects nothing');
  assert.ok(!matchedBy(['cloudflare-worker/src/**', '!cloudflare-worker/src/x.ts'], 'cloudflare-worker/src/x.ts'), 'a later negation unselects');
  assert.ok(matchedBy(['cloudflare-worker/src/**', '!cloudflare-worker/src/x.ts'], 'cloudflare-worker/src/y.ts'));
  assert.ok(matchedBy(['!cloudflare-worker/src/x.ts', 'cloudflare-worker/src/**'], 'cloudflare-worker/src/x.ts'), 'a later pattern selects again');
  for (const p of ['frontend/test/[ab].test.mjs', 'frontend/test/a+.test.mjs']) {
    assert.throws(() => pathMatcher(p), /not modelled/, `${p} is refused, not read as literal text`);
  }
});

test('path patterns: every wildcard and its boundary, literal punctuation, and a whole-path match', () => {
  for (const [glob, file, want] of [
    ['a/**/b.ts', 'a/b.ts', true], ['a/**/b.ts', 'a/x/y/b.ts', true], ['a/**/b.ts', 'a/xb.ts', false], ['a/**/b.ts', 'ab.ts', false],
    ['**/b.ts', 'b.ts', true], ['**/b.ts', 'x/b.ts', true], ['**/b.ts', 'xb.ts', false], ['a/**', 'a/', true], ['a/**', 'a', false],
    ['a*c', 'ac', true], ['a*c', 'abbc', true], ['a*c', 'a/c', false], ['a**c', 'a/b/c', true],
    ['a?c', 'abc', true], ['a?c', 'ac', false], ['a?c', 'a/c', false],
    ['a.ts', 'a.ts', true], ['a.ts', 'axts', false], ['a$(b)|c^', 'a$(b)|c^', true], ['a.ts', 'a.tsx', false], ['a.ts', 'xa.ts', false], ['', '', true],
  ]) assert.equal(pathMatcher(glob).test(file), want, `${glob} on ${file}`);
  // 40 wildcards over a long near miss: a backtracking matcher would not finish this.
  assert.equal(pathMatcher(`${'**a'.repeat(40)}b`).test('a'.repeat(4000)), false);
});

/** A throwaway repository with one contract workflow and one test. */
function fixture({ paths, testSource, run = 'node --test cloudflare-worker/test/x_contract.test.ts', files = {} }) {
  const root = mkdtempSync(join(tmpdir(), 'contract-paths-'));
  const put = (p, text) => { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), text); };
  put('cloudflare-worker/src/services/x.ts', 'export const x = 1;\n');
  put('cloudflare-worker/src/services/y.ts', 'export const y = 1;\n');
  put('cloudflare-worker/src/services/z.ts', 'export const z = 1;\n');
  put('cloudflare-worker/src/index.ts', 'export default {};\n');
  put('cloudflare-worker/test/x_contract.test.ts', testSource);
  for (const [file, text] of Object.entries(files)) put(file, text);
  put('.github/workflows/x-contracts.yml', [
    'name: X contracts', 'on:', '  pull_request:', '    paths:', ...paths.map((p) => `      - '${p}'`),
    'jobs:', '  contracts:', '    runs-on: ubuntu-latest', '    steps:',
    `      - run: ${run}`, '',
  ].join('\n'));
  return root;
}

test('a named test that imports an unlisted src file fails the guard, naming the file; listing it passes', (t) => {
  const testSource = "import { x } from '../src/services/x.ts';\nimport worker from '../src/index.ts';\n";
  const bare = fixture({ paths: ['cloudflare-worker/test/x_contract.test.ts'], testSource });
  t.after(() => rmSync(bare, { recursive: true, force: true }));
  const g = gaps(bare, '.github/workflows/x-contracts.yml');
  assert.deepEqual(g.unselectedSrc, ['cloudflare-worker/src/services/x.ts'], 'index.ts is shared and never named');
  const listed = fixture({ paths: ['cloudflare-worker/test/x_contract.test.ts', 'cloudflare-worker/src/services/x.ts'], testSource });
  t.after(() => rmSync(listed, { recursive: true, force: true }));
  assert.deepEqual(gaps(listed, '.github/workflows/x-contracts.yml').unselectedSrc, []);
});

test('a test the workflow runs but its patterns miss is named (the lightbox_d685 case)', (t) => {
  const root = fixture({ paths: ['cloudflare-worker/src/services/x.ts'], testSource: "import '../src/services/x.ts';\n" });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const g = gaps(root, '.github/workflows/x-contracts.yml');
  assert.deepEqual(g.tests, ['cloudflare-worker/test/x_contract.test.ts']);
  assert.deepEqual(g.unselectedTests, ['cloudflare-worker/test/x_contract.test.ts']);
});

test('direct inputs: static, side-effect, dynamic and new URL reads count; comments and bare packages do not', (t) => {
  const root = fixture({ paths: [], testSource: [
    "import test from 'node:test';",
    "import { x } from '../src/services/x';",
    "// import { z } from '../src/services/z.ts';",
    "/* import('../src/services/z.ts') */",
    "const text = new URL('../src/index.ts', import.meta.url);",
    "const later = () => import('../src/services/y.ts');",
    '',
  ].join('\n') });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(directImports(root, 'cloudflare-worker/test/x_contract.test.ts'), [
    'cloudflare-worker/src/index.ts', 'cloudflare-worker/src/services/x.ts', 'cloudflare-worker/src/services/y.ts',
  ]);
  assert.deepEqual(readWorkflow(root, '.github/workflows/x-contracts.yml').paths, []);
});

test('a test run through a counted runner is found, and the runner and the reporter it reads must be selected (#10266)', (t) => {
  const run = 'npm ci --prefix cloudflare-worker && node scripts/ci/run-counted-tests.mjs cloudflare-worker/test/x_contract.test.ts';
  const files = {
    'scripts/ci/run-counted-tests.mjs': "const REPORTER = new URL('./test-count-reporter.mjs', import.meta.url);\n",
    'scripts/ci/test-count-reporter.mjs': 'export default async function* reporter() {}\n',
  };
  const testPaths = ['cloudflare-worker/test/x_contract.test.ts'];
  const bare = fixture({ paths: testPaths, testSource: "import 'node:test';\n", run, files });
  t.after(() => rmSync(bare, { recursive: true, force: true }));
  const g = gaps(bare, '.github/workflows/x-contracts.yml');
  assert.deepEqual(g.tests, ['cloudflare-worker/test/x_contract.test.ts'], 'no --test, and the test is still found');
  assert.deepEqual(g.runners, ['scripts/ci/run-counted-tests.mjs']);
  assert.deepEqual(g.unselectedRunners, ['scripts/ci/run-counted-tests.mjs', 'scripts/ci/test-count-reporter.mjs']);
  const listed = fixture({ paths: [...testPaths, 'scripts/ci/run-counted-tests.mjs', 'scripts/ci/test-count-reporter.mjs'], testSource: "import 'node:test';\n", run, files });
  t.after(() => rmSync(listed, { recursive: true, force: true }));
  assert.deepEqual(gaps(listed, '.github/workflows/x-contracts.yml').unselectedRunners, []);

  const gone = fixture({ paths: testPaths, testSource: '', run: 'node scripts/ci/run-counted-tests.mjs cloudflare-worker/test/gone.test.ts' });
  t.after(() => rmSync(gone, { recursive: true, force: true }));
  const missing = gaps(gone, '.github/workflows/x-contracts.yml');
  assert.deepEqual(missing.missingTests, ['cloudflare-worker/test/gone.test.ts'], 'a named test that does not exist is named');
  assert.deepEqual(missing.missingRunners, ['scripts/ci/run-counted-tests.mjs'], 'a runner that does not exist is named');
});

test('only the script node runs on a named test is a runner', () => {
  assert.equal(testRunner('node scripts/ci/run-counted-tests.mjs a/x.test.ts b/y.test.mjs'), 'scripts/ci/run-counted-tests.mjs');
  assert.equal(testRunner('node --no-warnings ./scripts/ci/run-counted-tests.mjs a/x.test.ts'), 'scripts/ci/run-counted-tests.mjs');
  assert.equal(testRunner('node --experimental-strip-types --import ./cloudflare-worker/test/_ts-loader.mjs --test a/x.test.ts'), null);
  assert.equal(testRunner('node scripts/build-generated.mjs'), null, 'names no test');
  assert.equal(testRunner('node --test scripts/lib/branchConfig.test.mjs'), null);
  assert.equal(testRunner('npm ci --prefix cloudflare-worker'), null);
});

test('a later ! pattern that unselects an imported file is named', (t) => {
  const root = fixture({
    paths: ['cloudflare-worker/test/x_contract.test.ts', 'cloudflare-worker/src/services/**', '!cloudflare-worker/src/services/x.ts'],
    testSource: "import { x } from '../src/services/x.ts';\nimport { y } from '../src/services/y.ts';\n",
  });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(gaps(root, '.github/workflows/x-contracts.yml').unselectedSrc, ['cloudflare-worker/src/services/x.ts']);
});

test('comments are dropped but strings, templates and regular expressions are kept whole', (t) => {
  assert.equal(stripComments("a(); // import '../x'\nb();"), 'a();  \nb();', 'a trailing comment is dropped');
  assert.equal(stripComments("const g = 'a/*'; c(); const h = '*/b';"), "const g = 'a/*'; c(); const h = '*/b';");
  assert.equal(stripComments('const u = `//x`; /* c */ d();'), 'const u = `//x`;   d();');
  assert.equal(stripComments("const re = /['\"]/; e();"), "const re = /['\"]/; e();", 'a quote inside a regex opens no string');
  assert.equal(stripComments("const re = /'/; // it's\nf();"), "const re = /'/;  \nf();", 'so the comment after it is still dropped');
  assert.equal(stripComments('const r = a / b; // c'), 'const r = a / b;  ', 'a division is not a regex');
  const root = fixture({ paths: [], testSource: [
    "const glob = 'cloudflare-worker/src/*.ts';",
    "import { x } from '../src/services/x.ts'; // import '../src/services/z.ts'",
    "const done = '*/';",
    "const re = /['\"]/g;",
    'const later = () => import(`../src/services/y.ts`);',
    'const computed = (n) => import(`../src/services/${n}.ts`);',
    '',
  ].join('\n') });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(directImports(root, 'cloudflare-worker/test/x_contract.test.ts'), [
    'cloudflare-worker/src/services/x.ts', 'cloudflare-worker/src/services/y.ts',
  ], 'a /* in a string hides no import, a trailing comment adds none, a template with ${} is not followed');
});

test('removing a pattern that alone selects a required file fails the guard, naming that file', () => {
  let checked = 0;
  for (const file of contractWorkflows(ROOT)) {
    const g = gaps(ROOT, file);
    const required = [...g.tests, ...g.runnerInputs, ...g.srcInputs.filter((f) => !SHARED[f])];
    for (const pattern of g.paths) {
      if (!required.includes(pattern)) continue;
      const rest = g.paths.filter((p) => p !== pattern);
      if (matchedBy(rest, pattern)) continue;
      const after = gaps(ROOT, file, { paths: rest });
      const named = [...after.unselectedTests, ...after.unselectedRunners, ...after.unselectedSrc];
      assert.deepEqual(named, [pattern], `${file} without ${pattern}`);
      checked++;
    }
  }
  assert.ok(checked > 0, 'at least one literal path was removed and named');
});

test('every contract workflow stays advisory: pull requests only, and no job is a required check', () => {
  const requiredNames = new Set(Object.keys(REQUIRED));
  const requiredFiles = new Set(Object.values(REQUIRED));
  for (const file of contractWorkflows(ROOT)) {
    const doc = parse(readFileSync(join(ROOT, file), 'utf8'));
    assert.deepEqual(Object.keys(doc.on), ['pull_request'], `${file} adds no push, merge_group, schedule or dispatch trigger`);
    assert.ok(!requiredFiles.has(file.replace('.github/workflows/', '')), `${file} reports no required check`);
    for (const [id, job] of Object.entries(doc.jobs)) {
      assert.ok(!requiredNames.has(job.name ?? id), `${file} job ${job.name ?? id} is not a required check`);
    }
  }
});
