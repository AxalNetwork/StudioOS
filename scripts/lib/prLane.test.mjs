/**
 * D10059 (#10059): the pull-request lane classifier, its plan and its shadow score.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { LANES, SIDE_WORKERS, classify, laneOf, score, wouldRun } from './prLane.mjs';

const PARTS = ['frontend-1-of-2', 'frontend-2-of-2', 'worker-1-of-6', 'worker-2-of-6', 'rest'];
const lanes = (files, author) => classify({ files, author }).lanes;

test('each path takes the lane of its folder, and the agent folders win over the Worker', () => {
  for (const [path, lane] of [
    ['frontend/src/App.jsx', 'frontend'], ['tests/e2e/login.spec.ts', 'frontend'], ['playwright.config.ts', 'frontend'],
    ['cloudflare-worker/src/routes/funds.ts', 'worker'], ['cloudflare-worker/sql/migrations/202612080101_1_x.sql', 'worker'],
    ['cloudflare-worker/src/services/agents/skillLibrary.ts', 'agents'], ['cloudflare-worker/src/agents/engine.ts', 'agents'],
    ['agents/eadwyn.json', 'agents'],
    ['cloudflare-worker-tail/package-lock.json', 'side-worker'], ['meeting-bot/src/index.ts', 'side-worker'],
    ['backend/app/main.py', 'backend-dev'], ['tests/test_db_guards.py', 'backend-dev'], ['uv.lock', 'backend-dev'],
    ['scripts/baselines/auth-inventory/routes.json', 'guards'], ['scripts/test-clock-allowlist.txt', 'guards'],
    ['documentation/operations/DEPLOY.md', 'docs'], ['design/incoming/x.html', 'docs'], ['README.md', 'docs'],
  ]) assert.equal(laneOf(path), lane, path);
});

test('anything no rule names is full: CI, scripts, root manifests, agent instructions and odd paths', () => {
  for (const path of ['.github/workflows/ci.yml', 'scripts/run-guards.mjs', 'scripts/baselines-not/x.json', 'scripts/check-test-clock.mjs', 'package.json', 'package-lock.json', 'wrangler.toml',
    'wrangler.meeting-bot.toml', '.claude/skills/land-pr/SKILL.md', '.github/pull_request_template.md', 'infra/branches.json',
    'eslint.config.mjs', 'ventures.json', 'new-top-level/file.ts', '', '/etc/passwd', 'frontend/../scripts/x.mjs', null, 7]) {
    assert.equal(laneOf(path), 'full', String(path));
  }
});

test('the side Worker list is the folders that exist, and none is a prefix trap for the main Worker', () => {
  for (const folder of SIDE_WORKERS) assert.ok(existsSync(new URL(`../../${folder}`, import.meta.url)), folder);
  assert.equal(laneOf('cloudflare-worker-tail/src/index.ts'), 'side-worker');
  assert.equal(laneOf('cloudflare-worker/src/index.ts'), 'worker');
});

test('a pull request is the union of its lanes, in a fixed order, and one unclassified path makes it full', () => {
  assert.deepEqual(lanes(['frontend/src/a.jsx', 'documentation/x.md', 'cloudflare-worker/src/b.ts']), ['docs', 'frontend', 'worker']);
  assert.deepEqual(lanes(['documentation/x.md']), ['docs']);
  const mixed = classify({ files: ['frontend/src/a.jsx', 'scripts/x.mjs'] });
  assert.deepEqual([mixed.lanes, mixed.full, mixed.reason], [['full'], true, 'unclassified:scripts/x.mjs']);
  for (const lane of lanes(['frontend/a', 'agents/b', 'backend/c', 'meeting-bot/d'])) assert.ok(LANES.includes(lane));
});

test('no files, a truncated list and a malformed list all fail open to full', () => {
  for (const input of [undefined, {}, { files: [] }, { files: 'frontend/a' }, { files: ['frontend/a'], complete: false },
    { files: ['frontend/a'], complete: 'yes' }]) {
    assert.equal(classify(input).full, true, JSON.stringify(input));
  }
});

test('a dependency bump is Dependabot changing only manifests, and it keeps the lane of its folder', () => {
  const tail = classify({ files: ['cloudflare-worker-tail/package.json', 'cloudflare-worker-tail/package-lock.json'], author: 'dependabot[bot]' });
  assert.deepEqual([tail.lanes, tail.dependency], [['side-worker'], true]);
  assert.equal(classify({ files: ['frontend/package.json'], author: 'someone' }).dependency, false);
  assert.equal(classify({ files: ['frontend/package.json', 'frontend/src/a.jsx'], author: 'dependabot[bot]' }).dependency, false);
  // The root manifests feed every job, so a root bump is full whoever wrote it.
  assert.equal(classify({ files: ['package-lock.json'], author: 'dependabot[bot]' }).full, true);
});

test('the plan always keeps rest, and runs frontend, Worker and visual work only for their lanes', () => {
  const plan = files => wouldRun(classify({ files }), PARTS);
  assert.deepEqual(plan(['cloudflare-worker-tail/package.json']), { parts: ['rest'], visual: false, promptEval: false });
  assert.deepEqual(plan(['documentation/x.md']), { parts: ['rest'], visual: false, promptEval: false });
  assert.deepEqual(plan(['scripts/baselines/sql-prepare/x.json']), { parts: ['rest'], visual: false, promptEval: false });
  // A guard baseline beside a frontend change adds nothing: the frontend lane decides.
  assert.deepEqual(plan(['scripts/baselines/x.json', 'frontend/src/a.jsx']).parts, ['frontend-1-of-2', 'frontend-2-of-2', 'rest']);
  assert.deepEqual(plan(['frontend/src/a.jsx']), { parts: ['frontend-1-of-2', 'frontend-2-of-2', 'rest'], visual: true, promptEval: false });
  assert.deepEqual(plan(['cloudflare-worker/src/a.ts']), { parts: ['worker-1-of-6', 'worker-2-of-6', 'rest'], visual: false, promptEval: false });
  assert.deepEqual(plan(['agents/a.json']), { parts: ['worker-1-of-6', 'worker-2-of-6', 'rest'], visual: false, promptEval: true });
  assert.deepEqual(plan(['scripts/x.mjs']), { parts: PARTS, visual: true, promptEval: true });
  // A part name the classifier does not know is never skipped.
  assert.deepEqual(wouldRun(classify({ files: ['documentation/x.md'] }), ['rest', 'selected']).parts, ['rest', 'selected']);
});

test('the score counts a failure the lanes would have skipped as a miss, and nothing else', () => {
  const tail = classify({ files: ['cloudflare-worker-tail/package.json'] });
  assert.deepEqual(score(tail, PARTS, ['editor visual regression and axe', 'landing gate']),
    { skipped: 5, misses: ['editor visual regression and axe'] });
  assert.deepEqual(score(tail, PARTS, ['suite (rest)', 'test:drift (full suite)']), { skipped: 5, misses: [] });
  const worker = classify({ files: ['cloudflare-worker/src/a.ts'] });
  assert.deepEqual(score(worker, PARTS, ['suite (worker-1-of-6)', 'suite (frontend-2-of-2)']).misses, ['suite (frontend-2-of-2)']);
  assert.deepEqual(score(classify({ files: ['scripts/x.mjs'] }), PARTS, ['suite (frontend-2-of-2)', 'editor visual regression and axe']),
    { skipped: 0, misses: [] });
});

test('the shadow workflow reads the base copy of the classifier, holds a read-only token and cannot fail a pull request', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/pr-lane-shadow.yml', import.meta.url), 'utf8');
  assert.match(workflow, /^permissions:\n  contents: read\n  pull-requests: read\n\n/m);
  assert.match(workflow, /ref: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/);
  assert.match(workflow, /persist-credentials: false/);
  assert.match(workflow, /^    continue-on-error: true$/m);
  assert.doesNotMatch(workflow, /pull_request_target|secrets\.|id-token|head\.sha \}\}\n\s+path|environment:/);
  for (const uses of workflow.matchAll(/uses: (\S+)/g)) assert.match(uses[1], /@[0-9a-f]{40}$/, uses[1]);
});

// The report as the workflow runs it: the files API rows, the author and the PR's changed_files count.
async function report(t, rows, { author = 'someone', changed = rows.length, failed } = {}) {
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { spawnSync } = await import('node:child_process');
  const dir = mkdtempSync(join(tmpdir(), 'pr-lane-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'files.json'), JSON.stringify(rows));
  const args = [new URL('../ci/pr-lane.mjs', import.meta.url).pathname, join(dir, 'files.json')];
  if (failed) { writeFileSync(join(dir, 'failed.json'), JSON.stringify(failed)); args.push(join(dir, 'failed.json')); }
  const summary = join(dir, 'summary.md');
  writeFileSync(summary, '');
  const root = new URL('../../', import.meta.url).pathname;
  const plan = join(root, 'suite-plan.json');
  const before = existsSync(plan) ? readFileSync(plan, 'utf8') : null;
  const run = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8',
    env: { PATH: process.env.PATH, AUTHOR: author, CHANGED_FILES: String(changed), GITHUB_STEP_SUMMARY: summary } });
  rmSync(join(root, 'pr-lane.json'), { force: true });
  assert.equal(existsSync(plan) ? readFileSync(plan, 'utf8') : null, before, 'the report leaves suite-plan.json as it found it');
  return { code: run.status, record: JSON.parse(run.stdout), summary: readFileSync(summary, 'utf8') };
}

test('the report counts a rename under both names, and a deletion by its path', async t => {
  const into = await report(t, [{ filename: 'documentation/x.md', previous_filename: 'scripts/x.mjs', status: 'renamed' }]);
  assert.deepEqual([into.record.lanes, into.record.reason], [['full'], 'unclassified:scripts/x.mjs']);
  const moved = await report(t, [{ filename: 'documentation/b.md', previous_filename: 'documentation/a.md', status: 'renamed' }]);
  assert.deepEqual(moved.record.lanes, ['docs']);
  const removed = await report(t, [{ filename: 'scripts/old-guard.mjs', status: 'removed' }, { filename: 'frontend/src/a.jsx' }]);
  assert.equal(removed.record.full, true);
  assert.deepEqual((await report(t, [{ filename: 'frontend/src/gone.jsx', status: 'removed' }])).record.lanes, ['frontend']);
});

test('a short, long, missing or non-numeric file count is full: the list cannot be trusted to be whole', async t => {
  const rows = [{ filename: 'documentation/x.md' }];
  for (const changed of [2, 0, '', 'many', 3000]) {
    const { record } = await report(t, rows, { changed });
    assert.deepEqual([record.full, record.reason], [true, 'incomplete-file-list'], String(changed));
  }
  assert.equal((await report(t, rows)).record.full, false);
  for (const bad of [[], [{}], [{ filename: '' }], [{ filename: 7 }]]) {
    assert.equal((await report(t, bad, { changed: bad.length })).record.full, true, JSON.stringify(bad));
  }
});

test('metadata cannot buy a narrower lane: only the bot login marks a bump, and nothing but paths sets the lanes', async t => {
  const bump = [{ filename: 'frontend/package.json' }, { filename: 'frontend/package-lock.json' }];
  assert.equal((await report(t, bump, { author: 'dependabot[bot]' })).record.dependency, true);
  for (const author of ['dependabot', 'Dependabot[bot]', 'dependabot[bot] ', '']) {
    assert.equal((await report(t, bump, { author })).record.dependency, false, author);
  }
  // A bump that also touches a workflow is full, whoever wrote it.
  assert.equal((await report(t, [...bump, { filename: '.github/workflows/ci.yml' }], { author: 'dependabot[bot]' })).record.full, true);
});

test('the report always exits 0, writes a summary that says nothing was skipped, and falls back to full on bad input', async t => {
  const ok = await report(t, [{ filename: 'cloudflare-worker-tail/package.json' }], { failed: ['editor visual regression and axe'] });
  assert.equal(ok.code, 0);
  assert.deepEqual(ok.record.score.misses, ['editor visual regression and axe']);
  assert.match(ok.summary, /Lanes: \*\*side-worker\*\*/);
  assert.match(ok.summary, /Nothing was skipped: this report is shadow only\./);
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { spawnSync } = await import('node:child_process');
  const dir = mkdtempSync((await import('node:os')).tmpdir() + '/pr-lane-bad-');
  writeFileSync(dir + '/files.json', '{not json');
  const root = new URL('../../', import.meta.url).pathname;
  const run = spawnSync(process.execPath, [new URL('../ci/pr-lane.mjs', import.meta.url).pathname, dir + '/files.json'], { cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH } });
  (await import('node:fs')).rmSync(root + 'pr-lane.json', { force: true });
  assert.equal(run.status, 0);
  assert.deepEqual([JSON.parse(run.stdout).full, JSON.parse(run.stdout).reason], [true, 'shadow-setup-failed:SyntaxError']);
});
