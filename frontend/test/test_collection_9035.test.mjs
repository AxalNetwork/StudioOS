/**
 * #9035 — scripts/check-test-collection.mjs: every test file and browser spec is run by a
 * workflow step, or by a run test that imports or starts it, or is listed in
 * scripts/baselines/test-collection.json with a reason. A synthetic repository exercises each
 * way of being run, and each way the list goes stale.
 *
 * #10240 — a mention is not a run. A package.json script counts only when a step reaches it (or
 * it is on BY_HAND with a reason); a step counts only for a command that executes tests; a job or
 * step whose `if:` is the literal false counts for nothing; an import in a comment or a string
 * is not an import.
 *
 *   node --test frontend/test/test_collection_9035.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collect, compare, listFiles, main, isTestFile, importsOf, npmWords, testExecution, neverRuns, deadJobs, LIST, RUNNERS } from '../../scripts/check-test-collection.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

const WORKFLOW = `name: synthetic
on: push
permissions: {}
jobs:
  unit:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - name: The frontend suite
        run: npm run test:frontend
      - name: Named node test
        run: node --test scripts/ci/named.test.mjs
      - name: Python discovery
        run: python -m unittest discover -s scripts -p test_gate.py
      - name: An npm script
        run: npm run test:py
      - name: Named spec after cd
        run: |
          cd frontend
          npx --no-install playwright test tests/e2e/named.spec.js --retries=0
  visual:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    defaults:
      run:
        working-directory: frontend
    steps:
      - name: Whole visual config
        run: npx --no-install playwright test -c tests/visual/pw.config.mjs
`;

const BASE = {
  'package.json': JSON.stringify({ scripts: { 'test:frontend': "node --test 'frontend/test/*.test.mjs'", 'test:py': 'cd scripts && python3 -m unittest discover -p test_npm.py' } }),
  'frontend/package.json': JSON.stringify({ scripts: { 'test:e2e': 'playwright test' } }),
  'frontend/playwright.config.js': "export default { testDir: './tests/e2e' };\n",
  'frontend/tests/visual/pw.config.mjs': "export default { testDir: '.', testMatch: /.*\\.spec\\.mjs$/ };\n",
  'frontend/tests/visual/page.spec.mjs': '// synthetic spec\n',
  'frontend/tests/e2e/named.spec.js': '// synthetic spec\n',
  'frontend/tests/e2e/other.spec.js': '// synthetic spec, run by nothing\n',
  'frontend/test/wrapper.test.mjs': "// scripts/test_commented.py is only cited here, with python in the comment\nimport '../../scripts/ci/wrapped.test.mjs';\n",
  'frontend/test/spawn.test.mjs': "import { spawnSync } from 'node:child_process';\nspawnSync('python3', ['scripts/test_spawned.py']);\n",
  'scripts/ci/wrapped.test.mjs': '// synthetic\n',
  'scripts/ci/named.test.mjs': '// synthetic\n',
  'scripts/test_gate.py': '# synthetic\n',
  'scripts/test_npm.py': '# synthetic\n',
  'scripts/test_spawned.py': '# synthetic\n',
  'scripts/test_commented.py': '# synthetic\n',
  '.github/workflows/unit.yml': WORKFLOW,
};
const LISTED = {
  'frontend/tests/e2e/other.spec.js': 'synthetic: needs a preview',
  'scripts/test_commented.py': 'synthetic: only a comment names it',
};

const inOrder = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
function fixture(extra = {}, files = LISTED, ordered = true) {
  const root = mkdtempSync(join(tmpdir(), 'test-collection-9035-'));
  const all = { ...BASE, [LIST]: JSON.stringify({ files: ordered ? inOrder(files) : files }), ...extra };
  for (const [p, body] of Object.entries(all)) {
    if (body == null) continue;
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), body);
  }
  return root;
}
function check(extra, files, ordered) {
  const root = fixture(extra, files, ordered);
  try {
    const { tests, how } = collect(root, listFiles(root));
    const list = JSON.parse(readFileSync(join(root, LIST), 'utf8'));
    return { how, ...compare(tests, how, list), code: quiet(() => main(root)) };
  } finally { rmSync(root, { recursive: true, force: true }); }
}
function quiet(fn) {
  const { log, error } = console;
  console.log = console.error = () => {};
  try { return fn(); } finally { console.log = log; console.error = error; }
}

test('names test files by pattern: JS/TS test and spec files, Python test_*.py and *_test.py', () => {
  for (const f of ['a/b.test.mjs', 'a/b.spec.ts', 'a/b.visual.spec.js', 'a/test_x.py', 'a/x_test.py', 'a/b.test.tsx']) assert.ok(isTestFile(f), f);
  for (const f of ['a/b.fixture.mjs', 'a/_helpers.js', 'a/conftest.py', 'a/testing.py', 'a/__screenshots__/b.spec.mjs/x.png']) assert.ok(!isTestFile(f), f);
});

test('the synthetic repository passes: every way of being run is recognised, and the list holds the rest', () => {
  const r = check();
  assert.deepEqual(r.errors, []);
  assert.equal(r.code, 0);
  assert.match(r.how.get('frontend/test/wrapper.test.mjs'), /^unit\.yml › unit › The frontend suite$/);
  assert.match(r.how.get('scripts/ci/wrapped.test.mjs'), /^imported by frontend\/test\/wrapper\.test\.mjs$/);
  assert.match(r.how.get('scripts/ci/named.test.mjs'), /unit\.yml › unit › Named node test/);
  assert.match(r.how.get('scripts/test_gate.py'), /Python discovery/);
  assert.match(r.how.get('scripts/test_npm.py'), /An npm script/);
  assert.match(r.how.get('scripts/test_spawned.py'), /^started by frontend\/test\/spawn\.test\.mjs$/);
  assert.match(r.how.get('frontend/tests/e2e/named.spec.js'), /Named spec after cd/);
  assert.match(r.how.get('frontend/tests/visual/page.spec.mjs'), /visual › Whole visual config/);
  assert.deepEqual(r.unrun, ['frontend/tests/e2e/other.spec.js', 'scripts/test_commented.py']);
});

test('a new scripts/ci test with no runner and no reason fails, naming the file', () => {
  const r = check({ 'scripts/ci/x.test.mjs': '// synthetic, run by nothing\n' });
  assert.equal(r.code, 1);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0], /^scripts\/ci\/x\.test\.mjs is run by no workflow step, run test or hand-run script/);
});

test('a new frontend/tests/e2e spec with no runner and no reason fails, naming the file', () => {
  const r = check({ 'frontend/tests/e2e/x.spec.js': '// synthetic, run by nothing\n' });
  assert.equal(r.code, 1);
  assert.equal(r.errors.length, 1);
  assert.match(r.errors[0], /^frontend\/tests\/e2e\/x\.spec\.js is run by no/);
});

test('a listed file that no longer exists fails as stale', () => {
  const r = check({}, { ...LISTED, 'scripts/ci/gone.test.mjs': 'synthetic: deleted since' });
  assert.equal(r.code, 1);
  assert.deepEqual(r.errors, [`${LIST}: stale entry "scripts/ci/gone.test.mjs": no such test file any more — delete the entry`]);
});

test('a listed file that is now run fails as stale, saying what runs it', () => {
  const r = check({}, { ...LISTED, 'scripts/ci/wrapped.test.mjs': 'synthetic: was unrun' });
  assert.equal(r.code, 1);
  assert.deepEqual(r.errors, [`${LIST}: stale entry "scripts/ci/wrapped.test.mjs": now run (imported by frontend/test/wrapper.test.mjs) — delete the entry`]);
});

test('the list is kept in key order and every entry has a reason', () => {
  const unordered = { 'scripts/test_commented.py': LISTED['scripts/test_commented.py'], 'frontend/tests/e2e/other.spec.js': LISTED['frontend/tests/e2e/other.spec.js'] };
  const r = check({}, unordered, false);
  assert.equal(r.code, 1);
  assert.deepEqual(r.errors, [`${LIST}: "scripts/test_commented.py" is out of key order (D4134); insert each entry at its place`]);
  const blank = check({}, { ...LISTED, 'scripts/test_commented.py': ' ' });
  assert.deepEqual(blank.errors, [`${LIST}: "scripts/test_commented.py" has no reason`]);
});

test('the repository passes, and the four files #9035 wired in are run', () => {
  assert.equal(quiet(() => main(ROOT)), 0);
  const { how } = collect(ROOT, listFiles(ROOT));
  assert.equal(how.get('scripts/ci/queue-capacity-audit-8013.test.mjs'), 'imported by frontend/test/queue_capacity_audit_8013.test.mjs');
  for (const py of ['scripts/test_fund_lp_flags.py', 'scripts/test_import_research_funds.py', 'backend/test_deals_scope.py']) {
    assert.equal(how.get(py), 'started by frontend/test/script_python_tests_9035.test.mjs', py);
  }
});

// ---------------------------------------------------------------------------
// #10240: a test counts as run only when an active step executes or imports it.
// A passing parent that a step runs, and a child that only the case under test names.
// ---------------------------------------------------------------------------

const childWorkflow = (steps, jobIf = null) => `name: child
on: push
jobs:
  kids:
    runs-on: ubuntu-latest
${jobIf == null ? '' : `    if: ${jobIf}\n`}    steps:
${steps.map(([name, run, stepIf]) => `      - name: ${name}\n${stepIf == null ? '' : `        if: ${stepIf}\n`}        run: ${run}`).join('\n')}
`;
const PARENT_STEP = ['Parent', 'node --test t/parent.test.mjs'];
function childCase({ parent = '// parent\n', steps = [PARENT_STEP], jobIf = null, scripts = null } = {}) {
  const extra = {
    't/parent.test.mjs': parent,
    't/child.test.mjs': '// child, fails when run\n',
    '.github/workflows/child.yml': childWorkflow(steps, jobIf),
  };
  if (scripts) extra['package.json'] = JSON.stringify({ scripts: { ...JSON.parse(BASE['package.json']).scripts, ...scripts } });
  const r = check(extra);
  return { r, child: r.how.get('t/child.test.mjs') ?? null };
}
const unrunChild = (r) => r.errors.some((e) => e.startsWith('t/child.test.mjs is run by no'));

test('#10240 control: the child is unrun when nothing names it, and the parent is run by its step', () => {
  const { r, child } = childCase();
  assert.equal(child, null);
  assert.equal(r.how.get('t/parent.test.mjs'), 'child.yml › kids › Parent');
  assert.ok(unrunChild(r));
  assert.equal(r.code, 1);
});

test('#10240: an import in a line or block comment does not run the child', () => {
  for (const parent of ["// import './child.test.mjs'\n", "/* import './child.test.mjs' */\n", "/**\n * await import('./child.test.mjs');\n */\n"]) {
    const { r, child } = childCase({ parent });
    assert.equal(child, null, parent);
    assert.ok(unrunChild(r), parent);
  }
});

test('#10240: an import inside a string or a template (a fixture a test writes) does not run the child', () => {
  for (const parent of ["const fixture = \"import './child.test.mjs';\";\n", 'const fixture = `import \'./child.test.mjs\';`;\n', "const re = /import '.\\/child.test.mjs'/;\n"]) {
    const { child } = childCase({ parent });
    assert.equal(child, null, parent);
  }
});

test('#10240 control: a real static import, re-export or dynamic import runs the child', () => {
  for (const parent of ["import './child.test.mjs';\n", "import { x } from './child.test.mjs';\n", "export * from './child.test.mjs';\n", "await import('./child.test.mjs');\n", 'await import(`./child.test.mjs`);\n', "require('./child.test.mjs');\n"]) {
    const { r, child } = childCase({ parent });
    assert.equal(child, 'imported by t/parent.test.mjs', parent);
    assert.ok(!unrunChild(r), parent);
  }
});

test('#10240: a package.json script no step reaches does not run the child', () => {
  const { r, child } = childCase({ scripts: { 'never:called': 'node --test t/child.test.mjs' } });
  assert.equal(child, null);
  assert.ok(unrunChild(r));
});

test('#10240 control: a script a step reaches through npm run, directly or through another script, runs the child', () => {
  const direct = childCase({ scripts: { 'test:child': 'node --test t/child.test.mjs' }, steps: [PARENT_STEP, ['Child suite', 'npm run test:child']] });
  assert.equal(direct.child, 'child.yml › kids › Child suite');
  const chained = childCase({ scripts: { 'test:all': 'npm run test:child && echo done', 'test:child': 'node --test t/child.test.mjs' }, steps: [PARENT_STEP, ['All', 'npm run test:all']] });
  assert.equal(chained.child, 'child.yml › kids › All');
  const hook = childCase({ scripts: { pretest: 'node --test t/child.test.mjs', test: 'echo ok' }, steps: [PARENT_STEP, ['npm test', 'npm test']] });
  assert.equal(hook.child, 'child.yml › kids › npm test', 'npm runs pretest before test');
});

test('#10240: a step that only prints, lists or greps the child does not run it', () => {
  for (const run of ['echo t/child.test.mjs', 'printf "%s" t/child.test.mjs', 'ls t/child.test.mjs', 'cat t/child.test.mjs', 'test -f t/child.test.mjs', 'grep -c it t/child.test.mjs', 'node --test t/parent.test.mjs | grep t/child.test.mjs', '|\n          node --test t/parent.test.mjs # t/child.test.mjs is next']) {
    const { r, child } = childCase({ steps: [['npm test', 'npm test'], ['Mention', run], PARENT_STEP] });
    assert.equal(child, null, run);
    assert.ok(unrunChild(r), run);
  }
});

test('#10240 control: a step that executes the child runs it, however the command is wrapped', () => {
  for (const run of ['node --test t/child.test.mjs', 'timeout 5m node --test t/child.test.mjs', 'CI=1 node --import ./x.mjs --test t/child.test.mjs', 'node t/child.test.mjs', 'ls t/*.test.mjs | xargs node --test', 'if node --test t/child.test.mjs; then echo ok; fi']) {
    const { child } = childCase({ steps: [PARENT_STEP, ['Child', run]] });
    assert.equal(child, 'child.yml › kids › Child', run);
  }
});

test('#10240: a job or step whose if: is the literal false does not run the child', () => {
  for (const cond of ['false', "'false'", '${{ false }}']) {
    const job = childCase({ steps: [['Child', 'node --test t/child.test.mjs']], jobIf: cond });
    assert.equal(job.child, null, `job if: ${cond}`);
    const step = childCase({ steps: [PARENT_STEP, ['Child', 'node --test t/child.test.mjs', cond]] });
    assert.equal(step.child, null, `step if: ${cond}`);
    assert.ok(unrunChild(step.r));
  }
  // Any real expression may run, so it still counts.
  const real = childCase({ steps: [PARENT_STEP, ['Child', 'node --test t/child.test.mjs', "github.event_name == 'push'"]] });
  assert.equal(real.child, 'child.yml › kids › Child');
  assert.equal(neverRuns("${{ github.event_name == 'push' && false }}"), false, 'only the literal is dead');
});

test('#10240: the summary counts each way a file is run, and the real repository credits every suite through a step', () => {
  const lines = [];
  const { log } = console;
  console.log = (line) => lines.push(line);
  try { assert.equal(main(ROOT), 0); } finally { console.log = log; }
  const m = /(\d+) run by a workflow step .*?, (\d+) imported by a run test, (\d+) started by a run test, (\d+) by a script run by hand; (\d+) listed/.exec(lines.join('\n'));
  assert.ok(m, lines.join('\n'));
  assert.ok(Number(m[1]) > 5000, `${m[1]} run by a step`);
  const { how } = collect(ROOT, listFiles(ROOT));
  assert.match(how.get('frontend/test/test_collection_9035.test.mjs'), /^ci\.yml › suite › /, 'the frontend suite is reached through test-drift-parts');
});

test('#10240: a declared runner must still run what RUNNERS says, or the check fails', () => {
  const runner = 'scripts/test-drift-parts.mjs';
  const { proof } = RUNNERS[runner];
  assert.ok(readFileSync(join(ROOT, runner), 'utf8').includes(proof), 'the real runner contains its proof');
  const base = {
    't/child.test.mjs': '// child\n',
    'package.json': JSON.stringify({ scripts: { 'test:drift': 'npm run test:child', 'test:child': 'node --test t/child.test.mjs' } }),
    '.github/workflows/child.yml': childWorkflow([['Parts', 'node scripts/test-drift-parts.mjs rest']]),
  };
  const ok = check({ ...base, [runner]: `const steps = scripts['test:drift'];\n` });
  assert.equal(ok.how.get('t/child.test.mjs'), 'child.yml › kids › Parts');
  assert.throws(() => check({ ...base, [runner]: 'console.log("runs nothing now");\n' }), /RUNNERS says scripts\/test-drift-parts\.mjs runs test:drift/);
});

test('#10240: the import reader reads only real import forms', () => {
  assert.deepEqual(importsOf("import a from './a.mjs';\nexport { b } from './b.mjs';\nimport './c.mjs';\nconst d = await import('./d.mjs');\nconst e = require('./e.cjs');\n"), ['./a.mjs', './b.mjs', './c.mjs', './d.mjs', './e.cjs']);
  assert.deepEqual(importsOf("// import './x.mjs'\nconst s = 'import \"./y.mjs\"';\nobj.import('./z.mjs');\nconst from = './w.mjs';\nx = a / 2; y = b / 3; import './v.mjs';\n"), ['./v.mjs']);
  assert.equal(testExecution('echo a.test.mjs'), null);
  assert.deepEqual(testExecution('npx --no-install playwright test x.spec.js'), { kind: 'paths' });
  assert.deepEqual(testExecution('python3 -m unittest discover -s scripts'), { kind: 'paths' });
  assert.deepEqual(testExecution('python3 scripts/build.py'), { kind: 'script', script: 'scripts/build.py' }, 'a script runs a test only if it is one');
});

test('#10240: a script on BY_HAND credits its files with its reason; an entry for a missing script fails', () => {
  const root = fixture({
    't/child.test.mjs': '// child\n',
    'package.json': JSON.stringify({ scripts: { 'test:local': 'node --test t/child.test.mjs' } }),
  });
  try {
    const files = listFiles(root);
    assert.equal(collect(root, files).how.get('t/child.test.mjs'), undefined, 'not on the list: unrun');
    const listed = collect(root, files, { byHand: { '.': { 'test:local': 'needs a signed-in browser' } } });
    assert.equal(listed.how.get('t/child.test.mjs'), 'package.json test:local (run by hand: needs a signed-in browser)');
    assert.equal(listed.category.get('t/child.test.mjs'), 'hand');
    assert.throws(() => collect(root, files, { byHand: { '.': { 'test:gone': 'x' } } }), /BY_HAND names \.\/package\.json test:gone, which does not exist/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------------------
// #10240 adversarial review: forms that mention a test without running it (false positives) and
// forms that run it (controls, so the fixes do not start missing real runs).
// ---------------------------------------------------------------------------

const block = (text) => `|\n${text.split('\n').map((l) => `          ${l}`).join('\n')}`;

test('#10240: a here-document body is data, not a command; one fed to a shell runs', () => {
  for (const run of ["cat <<EOF > notes.txt\nnode --test t/child.test.mjs\nEOF", "cat <<'EOF'\nnode t/child.test.mjs\nEOF", 'cat <<-END\n\tnode --test t/child.test.mjs\n\tEND']) {
    const { r, child } = childCase({ steps: [PARENT_STEP, ['Notes', block(run)]] });
    assert.equal(child, null, run);
    assert.ok(unrunChild(r), run);
  }
  for (const run of ["bash <<'EOF'\nnode --test t/child.test.mjs\nEOF", "cat <<EOF > x\nhi\nEOF\nnode --test t/child.test.mjs", 'grep -q y <<< "y"\nnode --test t/child.test.mjs']) {
    assert.equal(childCase({ steps: [PARENT_STEP, ['Child', block(run)]] }).child, 'child.yml › kids › Child', run);
  }
});

test('#10240: a redirection target or source is not a test the command runs', () => {
  for (const run of ['node --test t/parent.test.mjs > t/child.test.mjs', 'node --test t/parent.test.mjs 2>> t/child.test.mjs', 'node --test t/parent.test.mjs < t/child.test.mjs']) {
    assert.equal(childCase({ steps: [['Redirect', run]] }).child, null, run);
  }
  for (const run of ['node --test t/child.test.mjs > out.log 2>&1', 'node --test t/child.test.mjs 2>&1 | tee out.log']) {
    assert.equal(childCase({ steps: [PARENT_STEP, ['Child', run]] }).child, 'child.yml › kids › Child', run);
  }
});

test('#10240: the value of a node option that loads nothing is not a test file; --import loads its module', () => {
  for (const run of ['node --test --test-reporter-destination t/child.test.mjs t/parent.test.mjs', 'node --test --test-name-pattern=t/child.test.mjs t/parent.test.mjs', 'node --test --test-skip-pattern "t/child.test.mjs" t/parent.test.mjs']) {
    assert.equal(childCase({ steps: [['Options', run]] }).child, null, run);
  }
  for (const run of ['node --import ./t/child.test.mjs --test t/parent.test.mjs', 'node --test --test-reporter=spec --test-reporter-destination=stdout t/child.test.mjs', "node --test --test-name-pattern 'a b' t/child.test.mjs", 'ls t/*.test.mjs | xargs node --test --test-concurrency 2']) {
    assert.equal(childCase({ steps: [PARENT_STEP, ['Child', run]] }).child, 'child.yml › kids › Child', run);
  }
});

test('#10240: listing or syntax-checking tests does not run them', () => {
  for (const run of ['node --check t/child.test.mjs', 'node -c t/child.test.mjs', 'npx playwright test --list t/child.test.mjs', 'jest --listTests t/child.test.mjs', 'python3 -m pytest --collect-only t/child.test.mjs']) {
    assert.equal(childCase({ steps: [PARENT_STEP, ['List', run]] }).child, null, run);
    assert.equal(testExecution(run), null, run);
  }
  assert.deepEqual(testExecution('npx playwright test t/child.test.mjs'), { kind: 'paths' });
  assert.equal(testExecution("python3 -c 'print(1)'"), null, 'python -c is a command string, not a test');
});

test('#10240: a job that needs a job that never runs is skipped too, unless its if: keeps it going', () => {
  const wf = (kidsIf, needs = 'dead') => `on: push
jobs:
  dead:
    if: \${{ false }}
    runs-on: x
    steps:
      - run: echo never
  mid:
    needs: [${needs}]
    runs-on: x
    steps:
      - run: echo
  kids:
    needs: mid
    runs-on: x
${kidsIf ? `    if: ${kidsIf}\n` : ''}    steps:
      - name: Child
        run: node --test t/child.test.mjs
`;
  const run = (text) => check({ 't/child.test.mjs': '// child\n', '.github/workflows/child.yml': text }).how.get('t/child.test.mjs') ?? null;
  assert.equal(run(wf(null)), null, 'two levels below a dead job');
  assert.equal(run(wf("github.ref == 'refs/heads/main'")), null, 'an ordinary if: does not revive it');
  for (const cond of ['always()', '${{ !cancelled() }}', 'failure()']) assert.equal(run(wf(cond)), 'child.yml › kids › Child', cond);
  assert.deepEqual([...deadJobs({ a: { if: false }, b: { needs: 'a' }, c: { needs: ['b'], if: 'always()' }, d: {} })], ['a', 'b']);
});

test('#10240: a TypeScript type-only import or export is erased and runs nothing; a value import with inline types runs', () => {
  assert.deepEqual(importsOf("import type { X } from './a.test.ts';\nexport type { Y } from './b.test.ts';\nimport type * as Z from './c.test.ts';\n"), []);
  assert.deepEqual(importsOf("import type from './d.test.ts';\nimport type, { e } from './e.test.ts';\nimport { type F, g } from './f.test.ts';\nimport { type H } from './h.test.ts';\n"), ['./d.test.ts', './e.test.ts', './f.test.ts', './h.test.ts'], 'node --experimental-strip-types keeps `import { type H }` as a module load');
  const { r, child } = childCase({ parent: "import type { X } from './child.test.mjs';\n" });
  assert.equal(child, null);
  assert.ok(unrunChild(r));
});

test('#10240: resolving or locating a test file is not importing it', () => {
  for (const parent of ["const p = require.resolve('./child.test.mjs');\n", "const p = import.meta.resolve('./child.test.mjs');\n", "const u = new URL('./child.test.mjs', import.meta.url);\n", "await import(`./${name}child.test.mjs`);\n", "await import('./child' + '.test.mjs');\n"]) {
    assert.equal(childCase({ parent }).child, null, parent);
  }
});

test('#10240 limit: a test run inside bash -c or sh -c is not followed, so it fails closed as unrun, naming the file', () => {
  for (const run of ["bash -c 'node --test t/child.test.mjs'", 'sh -c "node t/child.test.mjs"']) {
    const { r, child } = childCase({ steps: [PARENT_STEP, ['Shell', run]] });
    assert.equal(child, null, run);
    assert.ok(unrunChild(r), run);
    assert.equal(r.code, 1, run);
  }
});

test('#10240 part 2: a separator inside quotes is text, and a background & ends a command', () => {
  for (const run of ['echo "done; node --test t/child.test.mjs"', "grep -E 'a|node --test t/child.test.mjs' t/parent.test.mjs", 'echo "a && node --test t/child.test.mjs"', "echo 'x || node t/child.test.mjs'", 'node --test t/parent.test.mjs & echo t/child.test.mjs']) {
    const { r, child } = childCase({ steps: [PARENT_STEP, ['Quoted', run]] });
    assert.equal(child, null, run);
    assert.ok(unrunChild(r), run);
  }
  for (const run of ['node --test t/child.test.mjs &', 'echo start & node --test t/child.test.mjs', 'node --test t/child.test.mjs 2>&1 | tee out.log', 'node --test t/child.test.mjs &> out.log', 'echo "a;b"; node --test t/child.test.mjs']) {
    assert.equal(childCase({ steps: [PARENT_STEP, ['Child', run]] }).child, 'child.yml › kids › Child', run);
  }
});

test('#10240 part 2: a runner option whose value it skips, filters by or writes to is not a test the runner runs', () => {
  // pytest on Python fixtures, so the cases hold unchanged once #10296's pytestCollect reads pytest commands.
  const py = (run) => check({ 't/test_parent.py': '# parent\n', 't/test_child.py': '# child\n', '.github/workflows/child.yml': childWorkflow([['Py', run]]) }).how.get('t/test_child.py') ?? null;
  for (const run of ['pytest t/test_parent.py --ignore=t/test_child.py', 'python -m pytest t/test_parent.py --ignore t/test_child.py', 'pytest t/test_parent.py --deselect t/test_child.py', 'pytest t/test_parent.py --junitxml=t/test_child.py']) assert.equal(py(run), null, run);
  assert.equal(py('pytest --junitxml=out.xml t/test_child.py'), 'child.yml › kids › Py', 'a report option before the file');
  for (const run of ['npx playwright test t/parent.test.mjs --grep t/child.test.mjs', 'npx playwright test t/parent.test.mjs --output t/child.test.mjs', 'npx vitest run t/parent.test.mjs --exclude t/child.test.mjs', 'npx jest t/parent.test.mjs --testPathIgnorePatterns t/child.test.mjs', 'npx mocha t/parent.test.mjs --ignore t/child.test.mjs', 'npx vitest run t/parent.test.mjs --outputFile=t/child.test.mjs']) {
    const { r, child } = childCase({ steps: [['Runner', run]] });
    assert.equal(child, null, run);
    assert.ok(unrunChild(r), run);
  }
  for (const run of ['npx playwright test --reporter=line t/child.test.mjs', 'npx vitest run --reporter dot t/child.test.mjs', 'npx mocha --spec=t/child.test.mjs', 'npx jest -c jest.config.js t/child.test.mjs']) {
    assert.equal(childCase({ steps: [PARENT_STEP, ['Child', run]] }).child, 'child.yml › kids › Child', run);
  }
});

test('#10240 part 2: --ignore-scripts runs no install lifecycle script and no pre/post hook; the named script still runs', () => {
  const hooked = { prepare: 'node --test t/child.test.mjs', 'unit:x': 'node --test t/parent.test.mjs', 'preunit:x': 'node --test t/child.test.mjs' };
  for (const run of ['npm ci --ignore-scripts', 'npm install --ignore-scripts', 'npm run unit:x --ignore-scripts', 'npm --ignore-scripts run unit:x']) {
    const { r, child } = childCase({ steps: [PARENT_STEP, ['Npm', run]], scripts: hooked });
    assert.equal(child, null, run);
    assert.ok(unrunChild(r), run);
  }
  for (const run of ['npm ci', 'npm run unit:x', 'npm run unit:x -- --ignore-scripts']) {
    assert.equal(childCase({ steps: [PARENT_STEP, ['Npm', run]], scripts: hooked }).child, 'child.yml › kids › Npm', run);
  }
  assert.equal(childCase({ steps: [['Npm', 'npm run child:x --ignore-scripts']], scripts: { 'child:x': 'node --test t/child.test.mjs' } }).child, 'child.yml › kids › Npm', 'the named script itself still runs');
});

test('npmWords: npm runs past its environment settings, and a long line of settings answers at once', () => {
  assert.deepEqual(npmWords('CI=1 A=b=c npm run test --prefix x'), ['run', 'test', '--prefix', 'x']);
  assert.deepEqual(npmWords('npm test'), ['test']);
  for (const other of ['npm', 'node npm run x', '=x npm run x', 'npmx run x', '', 'CI=1']) assert.equal(npmWords(other), null, other);
  const started = Date.now();
  assert.equal(npmWords('a=a '.repeat(20000) + 'x'), null);
  assert.ok(Date.now() - started < 1000);
});
