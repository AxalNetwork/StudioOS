// #10257: scripts/check-test-imports.mjs fails on a test file that imports another test file
// (which re-runs the imported file's tests in the importer's process), and on nothing else.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkTestImports, importsOf } from '../../scripts/check-test-imports.mjs';
import { GUARDS } from '../../scripts/lib/guardCatalog.mjs';

const A = 'cloudflare-worker/test/a.test.ts';
const flagged = (files) => checkTestImports(files);

test('a static named import of another test file is flagged with importer, line and target', () => {
  const errors = flagged({ [A]: "import test from 'node:test';\nimport { fixture } from './b.test.ts';\n" });
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^cloudflare-worker\/test\/a\.test\.ts:2 imports test file cloudflare-worker\/test\/b\.test\.ts \(import\)/);
});

test('a dynamic import(), an export … from and a require of a test file are flagged', () => {
  const errors = flagged({
    'frontend/test/x.test.mjs': [
      "const m = await import('./y.test.mjs');",
      "export { page } from './z.spec.mjs';",
      "export * from '../tests/w.spec.js';",
      "const r = require(`./v.test.js`);",
    ].join('\n'),
  });
  assert.deepEqual(errors.map((e) => e.replace(/ imports test file (\S+) \((.+)\); .*/, ' $1 $2')), [
    'frontend/test/x.test.mjs:1 frontend/test/y.test.mjs import()',
    'frontend/test/x.test.mjs:2 frontend/test/z.spec.mjs export from',
    'frontend/test/x.test.mjs:3 frontend/tests/w.spec.js export from',
    'frontend/test/x.test.mjs:4 frontend/test/v.test.js require',
  ]);
});

test('an import inside a string literal or template is not an import', () => {
  const source = [
    "const fixture = \"import { x } from './other.test.mjs';\";",
    'const tpl = `export * from "./other.test.ts"; await import("./other.test.ts")`;',
    "// import { y } from './commented.test.mjs';",
  ].join('\n');
  assert.deepEqual(importsOf(source, 'frontend/test/s.test.mjs'), []);
  assert.deepEqual(flagged({ 'frontend/test/s.test.mjs': source }), []);
});

test('the two real string-literal cases the issue names are not flagged', () => {
  for (const path of ['frontend/test/landing_bot_conflict_6475.test.mjs', 'scripts/lib/addWorkerEndpoint.test.mjs']) {
    const source = readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
    assert.match(source, /\.test\.(mjs|ts)/, `${path} still mentions a test file in a string`);
    assert.deepEqual(flagged({ [path]: source }), [], path);
  }
});

test('helpers, packages and non-test files are not flagged; TypeScript is stripped before parsing', () => {
  assert.deepEqual(flagged({
    [A]: [
      "import type { X } from './types.ts';",
      "import { fixture } from './_mcp_server_d666_fixture.ts';",
      "import { test } from 'node:test';",
      "import worker from '../src/index.ts';",
      'const n: number = 1 as number;',
      'enum E { A }',
    ].join('\n'),
  }), []);
});

test('the frontend/test wrapper form for scripts/** tests is allowed, and only that form', () => {
  assert.deepEqual(flagged({ 'frontend/test/w.test.mjs': "import '../../scripts/scan-remediation/run.test.mjs';" }), []);
  assert.equal(flagged({ 'frontend/test/w.test.mjs': "import { x } from '../../scripts/scan-remediation/run.test.mjs';" }).length, 1, 'named import');
  assert.equal(flagged({ 'frontend/test/w.test.mjs': "import './other.test.mjs';" }).length, 1, 'bare import of a suite test');
  assert.equal(flagged({ 'cloudflare-worker/test/w.test.ts': "import '../../scripts/scan-remediation/run.test.mjs';" }).length, 1, 'wrapper outside frontend/test');
});

test('a file that is not a test file may import test files (only test files are checked)', () => {
  assert.deepEqual(flagged({ 'cloudflare-worker/test/_helper.ts': "import { x } from './b.test.ts';" }), []);
});

test('the guard runs in test:guards', () => {
  const guard = GUARDS.find((g) => g.id === 'check-test-imports');
  assert.ok(guard, 'check-test-imports is in scripts/guard-commands.json');
  assert.equal(guard.command.at(-1), 'scripts/check-test-imports.mjs');
});

/** `# tests N` from running one file under node --test, in its own process as the suites do. */
const testsReported = (dir, file) => {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT; // a child of a running test otherwise reports to the parent, not as TAP
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', file], { cwd: dir, encoding: 'utf8', env });
  return Number(/^# tests (\d+)$/m.exec(r.stdout)?.[1]);
};

test('the defect itself: importing a test file re-runs its tests in the importer; a helper module does not', () => {
  const dir = mkdtempSync(join(tmpdir(), 'test-imports-10257-'));
  try {
    writeFileSync(join(dir, 'source.test.mjs'), "import test from 'node:test';\nexport const helper = () => 1;\ntest('s1', () => {});\ntest('s2', () => {});\n");
    writeFileSync(join(dir, 'importer.test.mjs'), "import test from 'node:test';\nimport { helper } from './source.test.mjs';\ntest('i1', () => { if (helper() !== 1) throw new Error('x'); });\n");
    assert.equal(testsReported(dir, 'importer.test.mjs'), 3, 'one declared test reports three: the two imported ones run again');
    assert.equal(flagged({ 'frontend/test/importer.test.mjs': readFileSync(join(dir, 'importer.test.mjs'), 'utf8') }).length, 1);
    // The fix: the helper moves to an _-prefixed module and the importer reports only its own test.
    writeFileSync(join(dir, '_source_fixture.mjs'), 'export const helper = () => 1;\n');
    writeFileSync(join(dir, 'importer.test.mjs'), "import test from 'node:test';\nimport { helper } from './_source_fixture.mjs';\ntest('i1', () => { if (helper() !== 1) throw new Error('x'); });\n");
    assert.equal(testsReported(dir, 'importer.test.mjs'), 1);
    assert.deepEqual(flagged({ 'frontend/test/importer.test.mjs': readFileSync(join(dir, 'importer.test.mjs'), 'utf8') }), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const ROOT = new URL('../../', import.meta.url);
const real = (path) => readFileSync(new URL(path, ROOT), 'utf8');
const SOURCES = ['cloudflare-worker/test/mcp_server_d666.test.ts', 'cloudflare-worker/test/assistant_interviews_d667.test.ts',
  'cloudflare-worker/test/research_company_read_guard_7819.test.ts', 'frontend/test/fund_reports_d631.test.mjs'];
const IMPORTERS = {
  'cloudflare-worker/test/connector_api_d1361.test.ts': ['./_mcp_server_d666_fixture.ts'],
  'cloudflare-worker/test/mcp_api_keys_d842.test.ts': ['./_mcp_server_d666_fixture.ts'],
  'cloudflare-worker/test/mcp_authorization_d669.test.ts': ['./_mcp_server_d666_fixture.ts', './_assistant_interviews_d667_fixture.ts'],
  'cloudflare-worker/test/research_company_reviews_7820.test.ts': ['./_research_company_read_guard_7819.ts'],
  'cloudflare-worker/test/research_organizations_7826.test.ts': ['./_research_company_read_guard_7819.ts'],
  'cloudflare-worker/test/research_record_identity_7825.test.ts': ['./_research_company_read_guard_7819.ts'],
  'frontend/test/fund_page_handoffs_6247.test.mjs': ['./_fund_reports_d631_fixture.mjs'],
};

test('the eight imports #10257 found stay on helper modules, and the four source test files export nothing', () => {
  for (const [path, helpers] of Object.entries(IMPORTERS)) {
    const specs = importsOf(real(path), path).map((r) => r.spec);
    for (const h of helpers) assert.ok(specs.includes(h), `${path} imports ${h}`);
    assert.deepEqual(flagged({ [path]: real(path) }), [], path);
  }
  for (const path of SOURCES) {
    const source = real(path);
    assert.doesNotMatch(source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''), /^\s*export\b/m, `${path} exports nothing`);
  }
});
