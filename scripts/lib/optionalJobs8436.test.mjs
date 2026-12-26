/**
 * #8436: the optional-job decision. Every case it cannot decide runs all three jobs; a job is skipped
 * only when every changed path is known not to be one of its inputs. Synthetic file lists only.
 *
 *   node --test scripts/lib/optionalJobs8436.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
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
  for (const path of ['.github/workflows/ci.yml', '.github/actions/setup/action.yml', 'scripts/lib/optionalJobs8436.mjs', 'scripts/ci/optional-jobs.mjs']) {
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
  // dev-backend: requirements.txt, backend/ and what its tests open outside backend/ (next test).
  const dev = ci.slice(ci.indexOf('\n  dev-backend:\n'), ci.indexOf('\n  ', ci.indexOf('\n  dev-backend:\n') + 20) + 2000);
  assert.match(dev, /pip install --require-hashes -r requirements\.txt/);
  assert.match(dev, /backend\.app\.main/);
  assert.deepEqual(OPTIONAL_JOBS, ['visual', 'og-tags', 'dev-backend']);
  for (const job of ['visual', 'visual-2', 'og-tags', 'dev-backend']) assert.match(ci, new RegExp(`\\n  ${job}:\\n`), job);
});

test('every file dev-backend\'s tests open outside backend/ runs it, and still runs the web jobs', () => {
  const ci = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
  const run = parse(ci).jobs['dev-backend'].steps.map(step => step.run || '').join('\n');
  const tests = [...new Set(run.match(/backend\/tests\/\w+\.py/g))];
  assert.equal(tests.length, 2, 'dev-backend runs another set of tests: read what they open');
  const opened = [];
  for (const file of tests) {
    const source = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
    const literal = [...source.matchAll(/ROOT \/ "([^"]+)"/g)].map(m => m[1]);
    // Each use of the repository root is one literal path, so none is built where this cannot see it.
    assert.equal((source.match(/\bROOT\b/g) || []).length, literal.length ? literal.length + 1 : 0, `${file} uses ROOT another way`);
    if (!literal.length) assert.doesNotMatch(source, /parents\[|cloudflare-worker|frontend\/|scripts\//, `${file} reaches outside backend/`);
    opened.push(...literal.filter(path => !path.startsWith('backend/')));
  }
  assert.deepEqual(opened.sort(), ['cloudflare-worker/src/services/companyProfileFields.ts', 'cloudflare-worker/test/fixtures/company_field_cases.json']);
  for (const path of opened) {
    const r = decide(rows(path), 1);
    assert.deepEqual(r.jobs, ALL, path);
    assert.equal(r.cause['dev-backend'], path);
    assert.deepEqual(jobs([{ filename: 'documentation/moved.md', previous_filename: path }]), ALL, `${path} moved away`);
  }
  assert.deepEqual(jobs(rows('cloudflare-worker/src/services/companyProfile.ts')), WEB, 'a neighbour is not an input');
});

/* ── D8436-p2: ci.yml reads the decision. ── */

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const workflow = parse(readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8')).jobs;
const step = workflow.optional.steps.find((s) => s.id === 'decide');

/** Runs the workflow step itself against a `gh` that answers from `pages`; returns the outputs it wrote. */
function runStep({ head = 'abc', changed, pages, failPage = 0 }) {
  const dir = mkdtempSync(join(tmpdir(), 'optional-jobs-'));
  pages.forEach((page, i) => writeFileSync(join(dir, `page-${i + 1}`), JSON.stringify(page)));
  writeFileSync(join(dir, 'gh'), `#!/bin/bash
case "$2" in
  */pulls/7) echo "${head} ${changed}" ;;
  */pulls/7/files*) n="\${2##*page=}"; [ "$n" = "${failPage}" ] && exit 1; cat "${dir}/page-$n" ;;
  *) exit 1 ;;
esac
`);
  chmodSync(join(dir, 'gh'), 0o755);
  const out = join(dir, 'output');
  spawnSync('bash', ['-c', step.run], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}`,
    RUNNER_TEMP: dir, GITHUB_OUTPUT: out, GITHUB_REPOSITORY: 'o/r', PR: '7', HEAD: 'abc' } });
  return existsSync(out) ? readFileSync(out, 'utf8').trim().split('\n') : [];
}

test('D8436-p2: the workflow step writes skip or run per job, over more than one page of files', () => {
  assert.deepEqual(runStep({ changed: 1, pages: [rows('documentation/a.md')] }), ['visual=skip', 'og-tags=skip', 'dev-backend=skip']);
  assert.deepEqual(runStep({ changed: 1, pages: [rows('backend/app/main.py')] }), ['visual=skip', 'og-tags=skip', 'dev-backend=run']);
  const first = Array.from({ length: 100 }, (_, i) => ({ filename: `documentation/f${i}.md` }));
  assert.deepEqual(runStep({ changed: 101, pages: [first, rows('frontend/src/App.jsx')] }), ['visual=run', 'og-tags=run', 'dev-backend=skip']);
});

test('D8436-p2: a moved head, a failed read or a short list never writes skip', () => {
  const docs = [rows('documentation/a.md')];
  for (const [why, input] of [['the head moved', { head: 'def', changed: 1, pages: docs }], ['the list failed', { changed: 1, pages: docs, failPage: 1 }],
    ['the list is short', { changed: 2, pages: docs }]]) {
    assert.ok(!runStep(input).some((line) => line.endsWith('=skip')), why);
  }
});

test('D8436-p2: each job is skipped only by the word skip, and only on a pull request', () => {
  for (const [job, output] of [['visual', 'visual'], ['visual-2', 'visual'], ['og-tags', 'og-tags'], ['dev-backend', 'dev-backend']]) {
    const { needs, if: when } = workflow[job];
    assert.equal(needs, 'optional', job);
    const runs = (event, draft, value, cancelled = false) => Function('cancelled', 'github', 'needs', `return ${when.slice(3, -2)
      .replace(/needs\.optional\.outputs\.([\w-]+)/, "needs['$1']")}`)(() => cancelled,
      { event_name: event, event: { pull_request: { draft } } }, { [output]: value });
    assert.equal(runs('pull_request', false, 'skip'), false, `${job}: skip`);
    assert.equal(runs('pull_request', false, 'run'), true, `${job}: run`);
    assert.equal(runs('pull_request', false, ''), true, `${job}: no output, as when the plan failed`);
    assert.equal(runs('push', undefined, ''), true, `${job}: push to main`);
    assert.equal(runs('pull_request', true, 'run'), false, `${job}: a draft`);
    assert.equal(runs('merge_group', undefined, 'run'), false, `${job}: the merge queue`);
    assert.equal(runs('push', undefined, '', true), false, `${job}: a cancelled run`);
  }
});

test('D8436-p2: the decision is made by the base revision, with read-only access and no failure of its own', () => {
  const { permissions, outputs, steps, if: when } = workflow.optional;
  assert.equal(when, "github.event_name == 'pull_request' && !github.event.pull_request.draft");
  assert.deepEqual(permissions, { contents: 'read', 'pull-requests': 'read' });
  assert.equal(steps.length, 2);
  assert.deepEqual(steps[0].with, { ref: '${{ github.event.pull_request.base.sha }}', 'persist-credentials': false });
  assert.equal(step['continue-on-error'], true);
  assert.deepEqual(outputs, Object.fromEntries(OPTIONAL_JOBS.map((job) => [job, `\${{ steps.decide.outputs.${job} }}`])));
});
