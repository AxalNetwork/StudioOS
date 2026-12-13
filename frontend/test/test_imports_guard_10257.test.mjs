// #10257: scripts/check-test-imports.mjs fails on a test file that imports another test file
// (which re-runs the imported file's tests in the importer's process), and on nothing else.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
