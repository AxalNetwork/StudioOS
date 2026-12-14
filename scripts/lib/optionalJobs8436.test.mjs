/**
 * #8436: the optional-job decision. Every case it cannot decide runs all three jobs; a job is skipped
 * only when every changed path is known not to be one of its inputs. Synthetic file lists only.
 *
 *   node --test scripts/lib/optionalJobs8436.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decide, FILE_CAP, OPTIONAL_JOBS } from './optionalJobs8436.mjs';

const rows = (...names) => names.map(n => (typeof n === 'string' ? { filename: n } : n));
const jobs = (list, expected = list.length) => decide(list, expected).jobs;
const ALL = { visual: true, 'og-tags': true, 'dev-backend': true };
const NONE = { visual: false, 'og-tags': false, 'dev-backend': false };
const WEB = { visual: true, 'og-tags': true, 'dev-backend': false };
const PY = { visual: false, 'og-tags': false, 'dev-backend': true };

test('a documents-only pull request skips all three (the #8431 shape)', () => {
  assert.deepEqual(jobs(rows('documentation/architecture/decisions/D8436.md', 'design/incoming/X Page.dc.html', 'README.md',
    'brandtemplates/a/b.html', 'spin-out-lab-pipeline/project/AxalSlide.dc.html')), NONE);
});

test('a frontend change runs visual and Open Graph, not the dev backend', () => {
  assert.deepEqual(jobs(rows('frontend/src/App.jsx')), WEB);
  assert.deepEqual(jobs(rows('frontend/test/some_unit.test.mjs')), WEB, 'Tailwind scans frontend/, so a test there counts');
  assert.deepEqual(jobs(rows('frontend/src/routes/README.md')), WEB, 'only root-level Markdown is nobody\'s input');
});

test('a Worker source change runs visual: its server runs cloudflare-worker/src on SQLite', () => {
  assert.deepEqual(jobs(rows('cloudflare-worker/src/routes/projects.ts')), WEB);
  assert.deepEqual(jobs(rows('cloudflare-worker/sql/migrations/202612131200_9999_x.sql')), WEB);
  assert.deepEqual(jobs(rows('cloudflare-worker/test/_storage_schema.ts')), WEB, 'a `_` helper is imported by the visual server');
  assert.deepEqual(jobs(rows('cloudflare-worker/test/fixtures/oneClickVenture.ts')), WEB);
  assert.deepEqual(jobs(rows('cloudflare-worker/test/projects_d1.test.ts')), NONE, 'a test file is imported by nothing');
});

test('inputs that look like documents or side projects still run: attached_assets, side Workers, scripts', () => {
  for (const path of ['attached_assets/logo.png', 'meeting-bot/src/index.ts', 'merge-control/src/lib/reconcile.ts',
    'agent-compute/Dockerfile', 'cloudflare-worker-tail/src/index.ts', 'scripts/build-frontend.mjs', 'scripts/lib/assetsIgnore.mjs',
    'package-lock.json', '.claude/skills/x/SKILL.md', 'agents/ceo.json', 'CLAUDE.md/odd']) {
    assert.equal(jobs(rows(path)).visual, true, path);
  }
  assert.deepEqual(jobs(rows('scripts/lib/prLane.test.mjs')), NONE, 'a script test is imported by no build');
});

test('the dev backend runs only for backend/ and the Python manifests', () => {
  for (const path of ['backend/app/main.py', 'requirements.txt', 'pyproject.toml', 'uv.lock', '.python-version', 'tests/test_x.py']) {
    assert.deepEqual(jobs(rows(path)), PY, path);
  }
  assert.deepEqual(jobs(rows('backend/app/main.py', 'frontend/src/App.jsx')), ALL);
});

test('a change to the jobs\' own workflow, actions or this module runs all three', () => {
  for (const path of ['.github/workflows/ci.yml', '.github/actions/setup/action.yml', 'scripts/lib/optionalJobs8436.mjs']) {
    const r = decide(rows(path), 1);
    assert.deepEqual(r.jobs, ALL, path);
    assert.equal(r.reason, 'own_inputs');
  }
  assert.deepEqual(jobs(rows('.github/workflows/pr-overlap.yml')), WEB, 'another workflow is not an input of these, but is not known to be nobody\'s');
});

test('every case that cannot be decided runs all three, with its reason', () => {
  const cases = [
    [null, 1, 'unreadable'], ['x', 1, 'unreadable'],
    [rows('README.md'), 2, 'incomplete'], [rows('README.md'), undefined, 'incomplete'], [rows('README.md'), 0, 'incomplete'],
    [[], 0, 'incomplete'], [rows('README.md'), '1', 'incomplete'],
    [Array.from({ length: FILE_CAP }, (_, i) => ({ filename: `documentation/f${i}.md` })), FILE_CAP, 'at_cap'],
    [[null], 1, 'malformed'], [[{}], 1, 'malformed'], [rows('/etc/passwd'), 1, 'malformed'], [rows('documentation/../frontend/x'), 1, 'malformed'],
    [rows(''), 1, 'malformed'], [[{ filename: 'README.md', previous_filename: '' }], 1, 'malformed'], [rows('documentation/a\nb.md'), 1, 'malformed'],
  ];
  for (const [list, expected, reason] of cases) {
    const r = decide(list, expected);
    assert.deepEqual(r.jobs, ALL, `${reason}: ${JSON.stringify(list)?.slice(0, 60)}`);
    assert.equal(r.reason, reason);
  }
});

test('a rename counts under both names: moving a page into documentation/ still runs visual', () => {
  assert.deepEqual(jobs([{ filename: 'documentation/old/App.jsx', previous_filename: 'frontend/src/Old.jsx' }]), WEB);
  assert.deepEqual(jobs([{ filename: 'documentation/b.md', previous_filename: 'documentation/a.md' }]), NONE);
});

test('the cause names the first path that made each job run', () => {
  const r = decide(rows('README.md', 'cloudflare-worker/src/index.ts', 'backend/app/main.py'), 3);
  assert.deepEqual(r.cause, { visual: 'cloudflare-worker/src/index.ts', 'og-tags': 'cloudflare-worker/src/index.ts', 'dev-backend': 'backend/app/main.py' });
});

test('the inputs this module names are the ones the jobs read today', () => {
  const ci = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const server = readFileSync(new URL('../../frontend/tests/visual/server.ts', import.meta.url), 'utf8');
  const vite = readFileSync(new URL('../../frontend/vite.config.js', import.meta.url), 'utf8');
  // visual: the build and a server that runs the Worker with test helpers and fixtures.
  assert.match(server, /from '\.\.\/\.\.\/\.\.\/cloudflare-worker\/src\/index\.ts'/);
  assert.match(server, /from '\.\.\/\.\.\/\.\.\/cloudflare-worker\/test\/_[\w]+\.(ts|mjs)'/);
  assert.match(server, /cloudflare-worker\/test\/fixtures\//);
  assert.match(vite, /'@assets': path\.resolve\(__dirname, '\.\.\/attached_assets'\)/);
  // dev-backend: requirements.txt and backend/ only.
  const dev = ci.slice(ci.indexOf('\n  dev-backend:\n'), ci.indexOf('\n  ', ci.indexOf('\n  dev-backend:\n') + 20) + 2000);
  assert.match(dev, /pip install --require-hashes -r requirements\.txt/);
  assert.match(dev, /backend\.app\.main/);
  assert.deepEqual(OPTIONAL_JOBS, ['visual', 'og-tags', 'dev-backend']);
  for (const job of ['visual', 'visual-2', 'og-tags', 'dev-backend']) assert.match(ci, new RegExp(`\\n  ${job}:\\n`), job);
});
