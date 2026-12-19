/**
 * #9165 — the Stripe webhook fulfilment test cannot go dark again.
 *
 * billing_webhook_fulfilment.test.mjs is skipped unless RUN_BILLING_WEBHOOK_TEST
 * is set. Nothing set it, so its seed broke (it re-applied migrations the
 * baseline already holds) and nobody saw. This guard fails unless some
 * workflow step sets the variable and runs that file, on the pull requests
 * that change the webhook route, and unless the test still gates on that same
 * variable name.
 *
 * The first three tests read the workflows as text (they predate the yaml reader in
 * scripts/lib/contractWorkflowPaths.mjs), with the two-space layout every workflow uses.
 *
 *   node --test cloudflare-worker/test/billing_webhook_ci_9165.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SHARED, directImports, matchedBy, readWorkflow } from '../../scripts/lib/contractWorkflowPaths.mjs';

const VAR = 'RUN_BILLING_WEBHOOK_TEST';
const TEST_FILE = 'cloudflare-worker/test/billing_webhook_fulfilment.test.mjs';
const DIR = new URL('../../.github/workflows/', import.meta.url);
const FILES = readdirSync(DIR).filter((f) => /\.ya?ml$/.test(f)).sort();
const SRC = Object.fromEntries(FILES.map((f) => [f, readFileSync(new URL(f, DIR), 'utf8')]));

/** The workflow without comments, so a comment naming the variable does not count. */
const code = (src) => src.split('\n').map((l) => l.replace(/(^|\s)#.*$/, '')).join('\n');

/** Each step of every job: the text from one `- ` step item at six spaces to the next. */
function steps(src) {
  return code(src).split(/^ {6}- /m).slice(1);
}

/** A step that sets the variable to a non-empty, non-false value and runs the test file. */
function runsTheTest(step) {
  const set = new RegExp(`^ {10}${VAR}:\\s*['"]?([^'"\\s]+)['"]?\\s*$`, 'm').exec(step);
  return Boolean(set && !['0', 'false', ''].includes(set[1].toLowerCase()) && step.includes(`--test ${TEST_FILE}`));
}

const RUNNERS = FILES.filter((f) => steps(SRC[f]).some(runsTheTest));

test(`#9165: a workflow step sets ${VAR} and runs the fulfilment test`, () => {
  assert.ok(RUNNERS.length > 0, `no workflow under .github/workflows sets ${VAR} on a step that runs ${TEST_FILE}`);
});

test('#9165: that workflow runs on the pull requests that change the webhook route', () => {
  const covering = RUNNERS.filter((f) => {
    const src = code(SRC[f]);
    if (!/^ {2}pull_request:/m.test(src)) return false;
    const paths = /^ {4}paths:\n((?: {6}- .*\n?)*)/m.exec(src);
    // No paths filter means every pull request, which covers the route too.
    if (!paths) return true;
    return /- 'cloudflare-worker\/src\/routes\/billing\*\.ts'/.test(paths[1]) && paths[1].includes(TEST_FILE.replace('fulfilment.test.mjs', ''));
  });
  assert.ok(covering.length > 0, `${RUNNERS.join(', ') || 'no workflow'} must run on pull requests touching routes/billing*.ts and the test`);
});

test(`#9165: the fulfilment test still gates on ${VAR}`, () => {
  const src = readFileSync(new URL('./billing_webhook_fulfilment.test.mjs', import.meta.url), 'utf8');
  const gates = src.match(new RegExp(`skip: !process\\.env\\.${VAR}\\b`, 'g')) ?? [];
  assert.equal(gates.length, 2, `both fulfilment tests must gate on ${VAR}, the variable the workflow sets`);
});

// #10265 (owner answer B, as on #10279): the job starts when anything the test depends on directly changes. That is
// each file routes/billing*.ts imports (static or `await import`), the D1 the test builds from the SQL folder, and
// the files that build and load it. The shared entry points in SHARED stay off the filter on purpose.
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const WORKFLOW = '.github/workflows/billing-webhook-contracts.yml';
const ROUTES = readdirSync(new URL('../src/routes/', import.meta.url)).filter((f) => /^billing.*\.ts$/.test(f)).sort()
  .map((f) => `cloudflare-worker/src/routes/${f}`);

/** What the filter misses: route imports, the SQL the test builds from, and the files that build and load it. */
function unselected(root = ROOT, workflow = WORKFLOW, routes = ROUTES) {
  const { paths } = readWorkflow(root, workflow);
  const imports = [...new Set(routes.flatMap((r) => directImports(root, r)))].filter((f) => f.startsWith('cloudflare-worker/src/'));
  const needed = [
    ...routes, ...imports,
    'cloudflare-worker/sql/schema_baseline.sql', 'cloudflare-worker/sql/migrations/209912312359_9999_any_new_migration.sql',
    TEST_FILE, 'cloudflare-worker/test/_schema_once.mjs', 'scripts/lib/migrationPlan.mjs', 'cloudflare-worker/test/_ts-loader.mjs',
    // What the test, the D1 builder and the loader read directly: the loader's resolver hook and migration budget run
    // inside the test process too.
    ...[TEST_FILE, 'cloudflare-worker/test/_schema_once.mjs', 'cloudflare-worker/test/_ts-loader.mjs']
      .flatMap((f) => (existsSync(join(root, f)) ? directImports(root, f) : [])),
  ];
  return [...new Set(needed)].filter((f) => !SHARED[f] && !matchedBy(paths, f)).sort();
}

test('#10265: the billing webhook job starts on every route import, the SQL folder and the files that build the D1', () => {
  assert.ok(ROUTES.includes('cloudflare-worker/src/routes/billing.ts'), 'the webhook route is read');
  const imports = ROUTES.flatMap((r) => directImports(ROOT, r));
  assert.ok(imports.length >= 40, `routes/billing*.ts import ${imports.length} local files directly`);
  assert.ok(imports.includes('cloudflare-worker/src/services/billingAlerts.ts'), 'a dynamic `await import` is read');
  assert.deepEqual(unselected(), [], 'add each to billing-webhook-contracts.yml paths, or put a shared entry point on SHARED');
});

test('#10265: the test still builds its D1 from the SQL folder through _schema_once.mjs and migrationPlan.mjs', () => {
  assert.deepEqual(directImports(ROOT, TEST_FILE).filter((f) => f.endsWith('_schema_once.mjs')), ['cloudflare-worker/test/_schema_once.mjs']);
  assert.ok(directImports(ROOT, 'cloudflare-worker/test/_schema_once.mjs').includes('scripts/lib/migrationPlan.mjs'));
  assert.match(readFileSync(new URL('./_schema_once.mjs', import.meta.url), 'utf8'), /new URL\('\.\.\/sql\/', import\.meta\.url\)/);
});

test('#10265: a changed route dependency or a dropped schema path is named (fixture repository)', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'billing-paths-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (file, text) => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); };
  const route = 'cloudflare-worker/src/routes/billing.ts';
  put('cloudflare-worker/src/services/plans.ts', 'export const plans = 1;\n');
  put('cloudflare-worker/src/services/alerts.ts', 'export const alerts = 1;\n');
  put('cloudflare-worker/src/services/tax.ts', 'export const tax = 1;\n');
  put('cloudflare-worker/src/auth.ts', 'export const auth = 1;\n');
  const routeText = (extra = '') => [
    "import { plans } from '../services/plans';",
    "import { auth } from '../auth';",
    "export async function alert() { return (await import('../services/alerts')).alerts; }",
    extra, '',
  ].join('\n');
  put(route, routeText());
  const workflow = '.github/workflows/billing-webhook-contracts.yml';
  const writeWorkflow = (paths) => put(workflow, [
    'on:', '  pull_request:', '    paths:', ...paths.map((p) => `      - '${p}'`),
    'jobs:', '  contracts:', '    steps:', `      - run: node --test ${TEST_FILE}`, '',
  ].join('\n'));
  const base = [route, 'cloudflare-worker/src/services/plans.ts', 'cloudflare-worker/src/services/alerts.ts', 'cloudflare-worker/sql/**',
    TEST_FILE, 'cloudflare-worker/test/_schema_once.mjs', 'scripts/lib/migrationPlan.mjs', 'cloudflare-worker/test/_ts-loader.mjs'];
  writeWorkflow(base);
  assert.deepEqual(unselected(root, workflow, [route]), [], 'the shared auth.ts needs no path; everything else is listed');

  // A new service import (the dependency changed) and the filter did not follow: named.
  put(route, routeText("import { tax } from '../services/tax';"));
  assert.deepEqual(unselected(root, workflow, [route]), ['cloudflare-worker/src/services/tax.ts']);
  writeWorkflow([...base, 'cloudflare-worker/src/services/tax.ts']);
  assert.deepEqual(unselected(root, workflow, [route]), []);

  // A new `await import(...)` the filter did not follow: named (the #10265 acceptance case).
  put('cloudflare-worker/src/services/late.ts', 'export const late = 1;\n');
  put(route, routeText("import { tax } from '../services/tax';\nexport const late = async () => (await import('../services/late')).late;"));
  assert.deepEqual(unselected(root, workflow, [route]), ['cloudflare-worker/src/services/late.ts']);
  put(route, routeText("import { tax } from '../services/tax';"));

  // A dynamic import dropped from the list: named.
  writeWorkflow([...base.filter((p) => !p.endsWith('alerts.ts')), 'cloudflare-worker/src/services/tax.ts']);
  assert.deepEqual(unselected(root, workflow, [route]), ['cloudflare-worker/src/services/alerts.ts']);

  // The schema folder narrowed to one file: the baseline and any new migration are named.
  writeWorkflow([...base.filter((p) => p !== 'cloudflare-worker/sql/**'), 'cloudflare-worker/sql/migrations/0001_x.sql',
    'cloudflare-worker/src/services/tax.ts']);
  assert.deepEqual(unselected(root, workflow, [route]), [
    'cloudflare-worker/sql/migrations/209912312359_9999_any_new_migration.sql', 'cloudflare-worker/sql/schema_baseline.sql',
  ]);

  // The loader starts reading a hook file: the hook is named until it is listed.
  writeWorkflow([...base, 'cloudflare-worker/src/services/tax.ts']);
  put('cloudflare-worker/test/_ts-loader.mjs', "register(new URL('./_ts-loader-hook.mjs', import.meta.url));\n");
  put('cloudflare-worker/test/_ts-loader-hook.mjs', 'export async function resolve() {}\n');
  assert.deepEqual(unselected(root, workflow, [route]), ['cloudflare-worker/test/_ts-loader-hook.mjs']);
  writeWorkflow([...base, 'cloudflare-worker/src/services/tax.ts', 'cloudflare-worker/test/_ts-loader-hook.mjs']);
  assert.deepEqual(unselected(root, workflow, [route]), []);

  // A later `!` pattern that unselects the D1 builder: named.
  writeWorkflow([...base, 'cloudflare-worker/src/services/tax.ts', 'cloudflare-worker/test/_ts-loader-hook.mjs', '!scripts/lib/migrationPlan.mjs']);
  assert.deepEqual(unselected(root, workflow, [route]), ['scripts/lib/migrationPlan.mjs']);
});
