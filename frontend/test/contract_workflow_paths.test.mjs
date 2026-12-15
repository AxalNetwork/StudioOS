// #10279 (owner answer B, 2026-12-13): each supplemental `*-contracts.yml` starts on a path filter, and that filter must
// select every test the workflow runs and every `src` file those tests import or read directly. The four shared entry
// points in `SHARED` stay off the filters on purpose. Transitive and computed imports are out of scope (#10279).
// The billing workflow's route imports and SQL folder are #10265's guard, in billing_webhook_ci_9165.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SHARED, contractWorkflows, directImports, gaps, globToRegExp, matchedBy, readWorkflow,
} from '../../scripts/lib/contractWorkflowPaths.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

test('every contract workflow selects the tests it runs and the src files they import', () => {
  const workflows = contractWorkflows(ROOT);
  assert.ok(workflows.length >= 8, `found ${workflows.length} contract workflows`);
  const problems = [];
  for (const file of workflows) {
    const g = gaps(ROOT, file);
    assert.ok(g.paths.length, `${file} has a pull_request paths list`);
    assert.ok(g.tests.length, `${file} names at least one test in a run step`);
    for (const t of g.missingTests) problems.push(`${file}: runs ${t}, which does not exist`);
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
  assert.ok(globToRegExp('frontend/test/*d695*').test('frontend/test/add_lightbox_d695.test.mjs'));
  assert.ok(!globToRegExp('frontend/test/*d695*').test('frontend/test/lightbox_d685.test.mjs'));
  assert.ok(!globToRegExp('cloudflare-worker/src/*.ts').test('cloudflare-worker/src/services/x.ts'));
  assert.ok(globToRegExp('cloudflare-worker/src/services/channels/**').test('cloudflare-worker/src/services/channels/a/b.ts'));
  assert.ok(globToRegExp('cloudflare-worker/**/x.ts').test('cloudflare-worker/x.ts'));
  assert.ok(globToRegExp('cloudflare-worker/sql/migrations/*channel*').test('cloudflare-worker/sql/migrations/0400_channel_x.sql'));
  assert.ok(!matchedBy(['!cloudflare-worker/src/x.ts'], 'cloudflare-worker/src/x.ts'), 'a negation alone selects nothing');
  assert.ok(!matchedBy(['cloudflare-worker/src/**', '!cloudflare-worker/src/x.ts'], 'cloudflare-worker/src/x.ts'), 'a later negation unselects');
  assert.ok(matchedBy(['cloudflare-worker/src/**', '!cloudflare-worker/src/x.ts'], 'cloudflare-worker/src/y.ts'));
  assert.ok(matchedBy(['!cloudflare-worker/src/x.ts', 'cloudflare-worker/src/**'], 'cloudflare-worker/src/x.ts'), 'a later pattern selects again');
});

/** A throwaway repository with one contract workflow and one test. */
function fixture({ paths, testSource }) {
  const root = mkdtempSync(join(tmpdir(), 'contract-paths-'));
  const put = (p, text) => { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), text); };
  put('cloudflare-worker/src/services/x.ts', 'export const x = 1;\n');
  put('cloudflare-worker/src/services/y.ts', 'export const y = 1;\n');
  put('cloudflare-worker/src/services/z.ts', 'export const z = 1;\n');
  put('cloudflare-worker/src/index.ts', 'export default {};\n');
  put('cloudflare-worker/test/x_contract.test.ts', testSource);
  put('.github/workflows/x-contracts.yml', [
    'name: X contracts', 'on:', '  pull_request:', '    paths:', ...paths.map((p) => `      - '${p}'`),
    'jobs:', '  contracts:', '    runs-on: ubuntu-latest', '    steps:',
    '      - run: node --test cloudflare-worker/test/x_contract.test.ts', '',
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
