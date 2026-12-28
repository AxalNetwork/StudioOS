// D8517 (#8517): the release's provenance report is SHADOW MODE. These tests pin the one admission step
// that runs it: it sits in the admission job, widens no permission, reads no secret beyond the job's own
// token, and cannot fail the job, both by its text (continue-on-error, exit 0) and by running its script
// with every command it calls broken.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SHADOW_MAX_CHANGES, batchedFetch, liveReads, servedBaseline, shadowRelease, shadowRows, shadowTotals } from '../ci/agent-provenance.mjs';
import { ADMISSION_JOB, DEPLOY_JOB, PUBLISH_STEP } from './releaseRecord.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const source = readFileSync(join(ROOT, '.github/workflows/cloudflare-worker-deploy.yml'), 'utf8');
const admission = source.split('\n  admission:\n')[1].split('\n  deploy:\n')[0];
const steps = admission.split('\n    steps:\n')[1].split(/\n(?=      - )/);
const NAME = 'Report commit provenance (shadow)';
const step = steps.find((s) => s.includes(`name: ${NAME}\n`));

test('the shadow step is one step of the admission job, ahead of the candidate wait', () => {
  assert.ok(step, 'the admission job has the step');
  assert.equal(source.split(`name: ${NAME}`).length, 2, 'it appears once in the workflow');
  const at = (frag) => steps.findIndex((s) => s.includes(frag));
  assert.ok(at(NAME) < at('name: Wait for all six required checks'));
  // D10490: the owner's workflow change swaps the last flag; either form runs the same script.
  assert.match(step, /node scripts\/ci\/agent-provenance\.mjs --shadow --candidate "\$GITHUB_SHA" (?:--previous "\$previous"|--baseline served --inventory "\$RUNNER_TEMP\/[\w.-]+")/);
});

test('the step widens no access: the job keeps contents and actions read, and the step reads only its own token', () => {
  assert.match(admission, /\n    permissions:\n      contents: read\n      actions: read\n    steps:/);
  assert.doesNotMatch(admission, /^ {6}(?:\w+-?\w*): write$|pull-requests:|id-token:/m);
  assert.doesNotMatch(step, /secrets\./);
  assert.deepEqual([...step.matchAll(/^ {10}([A-Z_]+): (.+)$/gm)].map((m) => [m[1], m[2]]),
    [['GH_TOKEN', '${{ github.token }}'], ['REPO', '${{ github.repository }}']]);
  assert.doesNotMatch(step, /environment:/);
});

test('the step cannot fail the job: continue-on-error, a bounded time, `|| true` on every command and a closing exit 0', () => {
  assert.match(step, /^ {8}continue-on-error: true$/m);
  assert.match(step, /^ {8}timeout-minutes: 5$/m);
  assert.doesNotMatch(step, /^ {8}if:/m, 'it runs on every candidate');
  const script = step.split('        run: |\n')[1].split('\n').map((l) => l.replace(/^ {10}/, ''));
  assert.equal(script.filter(Boolean).at(-1), 'exit 0');
  for (const l of script.filter((x) => /^(?:node|git fetch|previous=\$\(gh)/.test(x))) assert.match(l, /\|\| true\)?$/, l);
});

test('run for real with gh, git and node all broken, the step script still exits 0', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'shadow-step-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const tool of ['gh', 'git', 'node']) {
    writeFileSync(join(dir, tool), '#!/bin/sh\necho "$0 broken" >&2\nexit 1\n');
    chmodSync(join(dir, tool), 0o755);
  }
  const script = step.split('        run: |\n')[1].split('\n').map((l) => l.replace(/^ {10}/, '')).join('\n');
  const r = spawnSync('/bin/bash', ['-e', '-o', 'pipefail', '-c', script], { encoding: 'utf8', cwd: dir,
    env: { PATH: `${dir}:/usr/bin:/bin`, GH_TOKEN: 'fixture-not-a-token', REPO: 'example/example', GITHUB_SHA: 'a'.repeat(40) } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /node broken/, 'the broken node really ran');
});

// ---- D10490 (#10490): the range starts at what production serves, and nothing in it is left uncounted ----

const DEPLOYED_AT = 5, SKIPPED_AT = 60, CHANGES = 150, MIGRATIONS = 13;
let release = null;
/**
 * One repository: commit 5 is what production serves, commit 60 is the head of a newer deploy run that ended green
 * with its publisher skipped, and the candidate is 150 changes after commit 5. 13 of those add a migration file.
 */
function releaseRepo() {
  if (release) return release;
  const dir = mkdtempSync(join(tmpdir(), 'served-baseline-'));
  process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
  const git = (args, input) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'ignore'] }).trim();
  git(['init', '--quiet', '-b', 'main']);
  const files = [];
  let stream = '';
  for (let n = 1; n <= DEPLOYED_AT + CHANGES; n += 1) {
    const message = `change ${n} (#${1000 + n})`;
    stream += `commit refs/heads/main\ncommitter T <t@example.invalid> ${1_800_000_000 + n} +0000\ndata ${message.length}\n${message}\n`;
    stream += `M 644 inline notes/${n}.md\ndata 1\nx\n`;
    // Every eleventh change adds a migration, one of them before the served commit.
    if (n % 11 === 4) {
      const file = `cloudflare-worker/sql/migrations/20270101${String(n).padStart(4, '0')}_1_fixture.sql`;
      if (n > DEPLOYED_AT) files.push(file);
      stream += `M 644 inline ${file}\ndata 1\nx\n`;
    }
    // An edit to a migration production already has is not an added one.
    if (n === 30) stream += 'M 644 inline cloudflare-worker/sql/migrations/202701010004_1_fixture.sql\ndata 1\ny\n';
  }
  git(['fast-import', '--quiet'], stream);
  const line = git(['rev-list', '--first-parent', '--reverse', 'main']).split('\n');
  release = { dir, git, files, served: line[DEPLOYED_AT - 1], skipped: line[SKIPPED_AT - 1], candidate: line.at(-1), line };
  return release;
}

const job = (name, conclusion, steps = []) => ({ name, conclusion, status: 'completed', run_attempt: 1, completed_at: '2026-12-20T10:20:00Z', steps });
const published = [job(ADMISSION_JOB, 'success'), job(DEPLOY_JOB, 'success', [{ name: PUBLISH_STEP, conclusion: 'success', completed_at: '2026-12-20T10:15:00Z' }])];
const notPublished = [job(ADMISSION_JOB, 'success'), job(DEPLOY_JOB, 'skipped')];

/** The two reads: what each host serves, and the deploy runs with their jobs (null: the jobs read fails). */
function reads({ hosts = {}, publishedSha, jobs = {}, listing = null, asked = [], cut = null } = {}) {
  const f = releaseRepo();
  const runs = listing ?? [
    { id: 1, head_branch: 'main', head_sha: publishedSha ?? f.served, conclusion: 'success', created_at: '2026-12-20T10:00:00Z' },
    { id: 3, head_branch: 'main', head_sha: f.candidate, conclusion: null, created_at: '2026-12-22T10:00:00Z' },
    { id: 4, head_branch: 'main', head_sha: f.line[0], conclusion: 'success', created_at: '2026-12-19T10:00:00Z' },
    { id: 2, head_branch: 'main', head_sha: f.skipped, conclusion: 'success', created_at: '2026-12-21T10:00:00Z' }];
  const byRun = { 1: published, 2: notPublished, 3: [job(ADMISSION_JOB, null)], 4: published, ...jobs };
  return {
    readVersion: async (host) => {
      const sha = host in hosts ? hosts[host] : f.served;
      if (sha instanceof Error) throw sha;
      return sha === null ? { status: 503, body: 'down' } : { status: 200, body: JSON.stringify({ sha }) };
    },
    get: async (path) => {
      asked.push(path);
      const id = /^\/actions\/runs\/(\d+)\/jobs\?/.exec(path)?.[1];
      if (!id) { if (runs instanceof Error) throw runs; return { workflow_runs: runs }; }
      if (byRun[id] === null) throw new Error('GitHub GET failed (502)');
      return { total_count: cut === Number(id) ? 101 : byRun[id].length, jobs: byRun[id] };
    },
  };
}

const CHAINED = 'x\n\nAgent-Slot: S08\nAgent-Task: #1\nAgent-Run: manual\nAgent-Session: https://example.org/s';
/** The oldest 50 changes fail the check, so totals over the listed rows alone would say `fail 0`. */
const resolvePr = (number, sha) => [{ sha, parents: ['p'], committedAt: '2026-12-10T00:00:00Z', message: number <= 1000 + DEPLOYED_AT + 50 ? 'x\n\nAgent-Slot: S08' : CHAINED }];

async function run(t, options, extra = []) {
  const f = releaseRepo();
  const out = mkdtempSync(join(tmpdir(), 'shadow-inventory-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const lines = [], inventory = join(out, 'inventory.json');
  const status = await shadowRelease(['--shadow', '--candidate', f.candidate, '--baseline', 'served', '--inventory', inventory, ...extra],
    { cwd: f.dir, log: (l) => lines.push(l), summaryFile: '', resolvePr, reads: reads(options) });
  let doc = null;
  try { doc = JSON.parse(readFileSync(inventory, 'utf8')); } catch { /* none written */ }
  return { status, text: lines.join('\n'), doc };
}

test('D10490: past a green run that published nothing, the range starts at the served commit and every change is counted', async (t) => {
  const f = releaseRepo();
  const { status, text, doc } = await run(t);
  assert.equal(status, 0);
  assert.ok(text.includes(`production serves \`${f.served.slice(0, 12)}\``) && !text.includes(f.skipped.slice(0, 12)), text.slice(0, 300));
  assert.ok(text.includes('150 changes in the range: 100 listed, 50 not shown.'));
  const rows = text.split('\n').filter((l) => /^\| #\d+ /.test(l));
  assert.deepEqual([rows.length, rows[0].split(' ')[1], rows.at(-1).split(' ')[1]], [SHADOW_MAX_CHANGES, '#1056', '#1155']);
  // The 50 failing changes are the ones the table does not show.
  assert.ok(text.includes('pass 100, fail 50, human 0, unavailable 0.'), text.slice(-1500));
  assert.equal(f.files.length, MIGRATIONS);
  assert.ok(text.includes(`Migration files added: ${MIGRATIONS}.`));
  for (const file of f.files) assert.ok(text.includes(`- ${file}`), file);
  assert.deepEqual(doc.baseline, { state: 'served', sha: f.served, reason: null });
  assert.deepEqual([doc.counts, doc.totals], [{ changes: 150, listed: 100, omitted: 50 }, { pass: 100, fail: 50, human: 0, unavailable: 0 }]);
  assert.deepEqual([doc.changes.length, doc.changes[0].sha, doc.changes.at(-1).sha, doc.migrations], [150, f.line[DEPLOYED_AT], f.candidate, f.files]);
});

test('D10490: any doubt about what production serves makes the baseline unknown, says why, and exits 0', async (t) => {
  const f = releaseRepo();
  const other = f.line[20];
  const cases = [
    [{ hosts: { 'app.axal.vc': other } }, /the hosts serve different commits/],
    [{ hosts: { 'app.axal.vc': null } }, /app\.axal\.vc did not say/],
    [{ hosts: { 'axal.vc': new Error('offline') } }, /axal\.vc did not say/],
    [{ hosts: { 'axal.vc': 'f'.repeat(40), 'app.axal.vc': 'f'.repeat(40) } }, /not an ancestor of the candidate/],
    // The run history and the version route disagree: neither is believed.
    [{ publishedSha: other }, /but the last published run is/],
    // A listing that says there are more jobs than it returned is not read as the whole run.
    [{ cut: 2 }, /the last published run could not be read/],
    [{ jobs: { 1: notPublished, 4: notPublished } }, /no recent deploy run published/],
    [{ jobs: { 2: null } }, /the last published run could not be read/],
    [{ listing: new Error('GitHub GET failed (500)') }, /the deploy runs could not be read/],
  ];
  for (const [options, reason] of cases) {
    const { status, text, doc } = await run(t, options);
    assert.equal(status, 0);
    assert.match(text, /production serves unknown \(/);
    assert.match(text, reason);
    assert.match(text, /only the candidate commit is reported/);
    assert.deepEqual([doc.baseline.state, doc.baseline.sha, doc.counts.changes, doc.migrations], ['unknown', null, 1, null], String(reason));
  }
});

test('D10490: the last published commit comes from the release record, read from the newest run', async () => {
  const f = releaseRepo();
  const asked = [];
  const baseline = await servedBaseline({ candidate: f.candidate, cwd: f.dir, ...reads({ asked }) });
  assert.equal(baseline.sha, f.served);
  assert.deepEqual(asked.slice(1).map((path) => /runs\/(\d+)/.exec(path)[1]), ['3', '2', '1', '4']);
  const file = readFileSync(join(ROOT, 'scripts/ci/agent-provenance.mjs'), 'utf8');
  assert.match(file, /import\('\.\.\/lib\/releaseRecord\.mjs'\)/);
  assert.doesNotMatch(file, /Deploy to Cloudflare Worker|build and deploy studioos Worker|status=success/, 'no second derivation of a published run');
  // The pull-request check runs a copy of this one file, so nothing beside it may load with it.
  assert.doesNotMatch(file, /^import .* from '\.{1,2}\//m);
});

test('D10490: more than a page of runs that published nothing does not hide the last publish', async () => {
  const f = releaseRepo();
  // Newest first, as GitHub lists them: 111 runs after the one that published, as on 2026-12-25.
  const newer = Array.from({ length: 111 }, (_, i) => ({ id: 1000 - i, head_branch: 'main', head_sha: f.candidate, conclusion: 'cancelled', created_at: new Date(Date.UTC(2026, 11, 22) - i * 60_000).toISOString() }));
  const all = [...newer, { id: 1, head_branch: 'main', head_sha: f.served, conclusion: 'success', created_at: '2026-12-20T10:00:00Z' }];
  const { readVersion } = reads();
  const get = async (path) => {
    const id = /^\/actions\/runs\/(\d+)\/jobs\?/.exec(path)?.[1];
    if (id) return { total_count: 2, jobs: id === '1' ? published : notPublished };
    const page = Number(/[?&]page=(\d+)/.exec(path)?.[1] ?? 1);
    return { workflow_runs: all.slice((page - 1) * 100, page * 100) };
  };
  assert.deepEqual(await servedBaseline({ candidate: f.candidate, cwd: f.dir, readVersion, get }), { state: 'served', sha: f.served, reason: null });
});

test('D10490: a bad flag, a thrown read and an unwritable inventory still exit 0', async (t) => {
  const f = releaseRepo();
  const say = async (argv, options = {}) => {
    const lines = [];
    const status = await shadowRelease(['--shadow', '--candidate', f.candidate, ...argv], { cwd: f.dir, log: (l) => lines.push(l), summaryFile: '', resolvePr, reads: reads(), ...options });
    return [status, lines.join('\n')];
  };
  for (const argv of [['--baseline', 'guess'], ['--baseline', 'served', '--previous', f.served], ['--baseline', 'served', '--inventory', join(f.dir, 'missing', 'x.json')]]) {
    const [status, text] = await say(argv);
    assert.equal(status, 0);
    assert.match(text, /shadow report unavailable/, argv.join(' '));
  }
  const thrown = await say(['--baseline', 'served'], { reads: { readVersion: () => { throw new Error('boom'); }, get: () => { throw new Error('boom'); } } });
  assert.equal(thrown[0], 0);
  assert.match(thrown[1], /production serves unknown/);
  // The command itself, with every network read refused.
  const block = join(mkdtempSync(join(tmpdir(), 'shadow-offline-')), 'offline.mjs');
  t.after(() => rmSync(join(block, '..'), { recursive: true, force: true }));
  writeFileSync(block, "globalThis.fetch = async () => { throw new Error('offline'); };");
  const r = spawnSync(process.execPath, ['--import', block, join(ROOT, 'scripts/ci/agent-provenance.mjs'), '--shadow', '--candidate', f.candidate, '--baseline', 'served'],
    { cwd: f.dir, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: f.dir } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /axal\.vc did not say which commit it serves/);
});

test('D10490: the live reads ask both version routes and the Actions API, and retry a refused version read', async () => {
  const seen = [];
  const { readVersion, get } = liveReads({ env: { REPO: 'example/repo', GH_TOKEN: 'fixture' }, fetchImpl: async (url, init) => {
    seen.push([url, init.headers.Authorization ?? null]);
    if (url.startsWith('https://axal.vc') && seen.length === 1) return new Response('blocked', { status: 403 });
    return url.includes('/bad') ? new Response('', { status: 500 }) : Response.json({ sha: 'a'.repeat(40) });
  } });
  assert.equal((await readVersion('axal.vc')).status, 200);
  await get('/actions/x');
  await assert.rejects(get('/bad'), /500/);
  assert.deepEqual(seen.slice(0, 3), [['https://axal.vc/api/public/version', null], ['https://axal.vc/api/public/version', null],
    ['https://api.github.com/repos/example/repo/actions/x', 'Bearer fixture']]);
});

test('D10490: pull request heads are fetched together, and a missing head costs only itself', () => {
  const f = releaseRepo();
  for (const n of [1, 2]) f.git(['update-ref', `refs/pull/${n}/head`, f.line[n]]);
  const fetchRef = batchedFetch([1, 2], { cwd: f.dir, remote: '.' });
  // Served from the batch: the source ref is gone by the time it is asked for.
  f.git(['update-ref', '-d', 'refs/pull/1/head']);
  fetchRef(1);
  assert.equal(f.git(['rev-parse', 'FETCH_HEAD']), f.line[1]);
  const partial = batchedFetch([2, 9], { cwd: f.dir, remote: '.' });
  partial(2);
  assert.equal(f.git(['rev-parse', 'FETCH_HEAD']), f.line[2]);
  assert.throws(() => partial(9));
});

test('D10490: once the time limit passes, the remaining changes are counted as unavailable, not dropped', () => {
  let reads = 0;
  const rows = shadowRows({ changes: [1, 2, 3].map((n) => ({ sha: 'a'.repeat(40), subject: `c (#${n})` })), resolvePr: (n, sha) => { reads += 1; return resolvePr(2000 + n, sha); }, expired: () => reads >= 1 });
  assert.deepEqual([reads, shadowTotals(rows)], [1, { pass: 1, fail: 0, human: 0, unavailable: 2 }]);
  // A change that names no pull request is in the totals too, so they add up to the range.
  assert.equal(shadowTotals(shadowRows({ changes: [{ sha: 'b'.repeat(40), subject: 'direct change' }], resolvePr })).unavailable, 1);
  assert.match(rows[1].problems[0], /time limit/);
});
