/**
 * D10276 (#10276): which pull requests start the release rehearsal, and which of its two jobs they get.
 *
 * The isolated job packages the production Worker and profiles its startup. Its selectors have to name every file
 * that packaging reads directly (the owner's answer A, 2026-12-13: the build inputs, not every Worker source file), or
 * a change to one of them first meets `wrangler deploy --dry-run` in the production deploy.
 *
 * The workflow is a protected path that the owner lands (T2). Until that edit is on this branch the cases that need
 * it are skipped by name; they run, with nothing to switch on, from the commit that lands it.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../.github/workflows/release-rehearsal.yml', import.meta.url), 'utf8');

const block = source.split(/^    paths:\n/m)[1].split(/^\S/m)[0];
const globs = [...block.matchAll(/^      - '([^']+)'$/gm)].map((m) => m[1]);
const toRegex = (glob) => new RegExp(`^${glob.split(/(\*\*|\*)/).map((p) => (p === '**' ? '.*' : p === '*' ? '[^/]*' : p.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))).join('')}$`);
const starts = (file) => globs.some((g) => toRegex(g).test(file));
const selector = (name) => new RegExp(new RegExp(`^          ${name}='([^']+)'$`, 'm').exec(source)[1]);
const [release, window] = [selector('release'), selector('window')];
const picks = (file) => ({ starts: starts(file), release: release.test(file), window: window.test(file) });

const landed = release.test('wrangler.toml') ? false : 'the workflow edit is the owner\'s to land (T2, #10276)';

test('the selectors are read from the workflow, and a document starts nothing', () => {
  assert.ok(globs.length > 10, 'the paths list was read');
  assert.deepEqual(picks('documentation/README.md'), { starts: false, release: false, window: false });
  assert.deepEqual(picks('frontend/src/App.jsx'), { starts: false, release: false, window: false });
});

test('the packaging script starts the isolated job alone; an ordinary Worker file starts the window job alone', () => {
  assert.deepEqual(picks('scripts/prepare-production-worker.sh'), { starts: true, release: true, window: false });
  assert.deepEqual(picks('cloudflare-worker/src/routes/health.ts'), { starts: true, release: false, window: true });
  assert.deepEqual(picks('cloudflare-worker/sql/migrations/202612010000_1_x.sql'), { starts: true, release: false, window: true });
});

test('every build input starts the isolated job, and the Worker\'s own also keep the window job', { skip: landed }, () => {
  for (const file of ['wrangler.toml', 'cloudflare-worker/package-lock.json', 'cloudflare-worker/package.json', 'cloudflare-worker/src/index.ts']) {
    assert.deepEqual(picks(file), { starts: true, release: true, window: true }, file);
  }
  for (const file of ['scripts/build-generated.mjs', 'scripts/lib/productionQueues.test.mjs']) {
    assert.deepEqual(picks(file), { starts: true, release: true, window: false }, file);
  }
  // Answer A: the entry point, not the tree under it.
  for (const near of ['cloudflare-worker/src/index.test.ts', 'cloudflare-worker/src/routes/index.ts', 'frontend/package.json', 'wranglerXtoml']) {
    assert.equal(release.test(near), false, near);
  }
});

test('every script the isolated job runs is one that starts it', { skip: landed }, () => {
  const job = source.split(/^  rehearse:\n/m)[1].split(/^  [a-z-]+:\n/m)[0];
  const files = [...new Set(job.match(/scripts\/[\w./-]+\.(?:mjs|sh)/g))];
  assert.ok(files.length >= 4, `the job names its scripts: ${files.join(', ')}`);
  for (const file of files) assert.deepEqual([file, starts(file), release.test(file)], [file, true, true]);
});

test('no selector accepts a file the paths list would not start the workflow for', { skip: landed }, () => {
  // A literal the regexes accept, spelled out from their alternations, must be reachable through `paths:`.
  const known = ['.github/workflows/release-rehearsal.yml', '.github/workflows/cloudflare-worker-deploy.yml', 'scripts/check-production-queues.mjs',
    'scripts/check-worker-startup.mjs', 'scripts/prepare-production-worker.sh', 'scripts/verify-production-candidate.mjs', 'scripts/lib/productionAdmission.test.mjs',
    'scripts/lib/productionQueues.test.mjs', 'scripts/build-generated.mjs', 'wrangler.toml', 'cloudflare-worker/package.json', 'cloudflare-worker/package-lock.json',
    'cloudflare-worker/src/index.ts', 'scripts/migrate-d1.mjs', 'scripts/lib/migrationPlan.mjs', 'scripts/lib/rollbackClass.mjs', 'scripts/lib/releaseWindow.mjs',
    'scripts/release-window-rehearsal.mjs', 'cloudflare-worker/test/_d1_sqlite.mjs', 'cloudflare-worker/test/_mem_kv.mjs', 'cloudflare-worker/test/_ts-loader.mjs'];
  for (const file of known) assert.ok((release.test(file) || window.test(file)) && starts(file), file);
  // And the other way: a listed literal that no job wants would start a run that does nothing.
  for (const g of globs.filter((x) => !x.includes('*'))) assert.ok(release.test(g) || window.test(g), g);
});
