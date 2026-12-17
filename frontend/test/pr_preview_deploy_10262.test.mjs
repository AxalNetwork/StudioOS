/**
 * D10262 (#10262): the trusted PR-preview deploy retries only what a retry can
 * fix, and proves the preview serves the pull request's head commit before the
 * comment says "built from" it.
 *
 * Runs `scripts/pr-preview-deploy.mjs` for real, with a fake wrangler that
 * records each call; no network, no credential, no Cloudflare. The commit
 * check runs against a simulated preview, and the preview Worker is called
 * directly with a fake assets binding.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import * as deploy from '../../scripts/pr-preview-deploy.mjs';
import worker from '../../scripts/pr-preview-worker.mjs';

const root = resolve(process.cwd());
const at = (p) => readFileSync(resolve(root, p), 'utf8');
const SCRIPT = resolve(root, 'scripts/pr-preview-deploy.mjs');
const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const URL_ = 'https://studioos-pr-7.example.workers.dev';

/** Run the real CLI against a fake wrangler that answers from `script` (one entry per call; the last repeats). */
function deployWith(script) {
  const dir = mkdtempSync(join(tmpdir(), 'pr-preview-deploy-10262-'));
  try {
    const calls = join(dir, 'calls');
    const answers = join(dir, 'answers.json');
    const out = join(dir, 'github_output');
    writeFileSync(calls, ''); writeFileSync(out, ''); writeFileSync(answers, JSON.stringify(script));
    const fake = join(dir, 'wrangler');
    writeFileSync(fake, `#!/usr/bin/env node
const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(process.argv.slice(2)) + '\\n');
const n = fs.readFileSync(${JSON.stringify(calls)}, 'utf8').trim().split('\\n').length;
const all = JSON.parse(fs.readFileSync(${JSON.stringify(answers)}, 'utf8'));
const a = all[Math.min(n, all.length) - 1];
process.stdout.write(a.out + '\\n');
process.exit(a.code);
`);
    chmodSync(fake, 0o755);
    const r = spawnSync(process.execPath, [SCRIPT, 'deploy', '--', fake, 'deploy', '--config', 'wrangler.pr-preview.toml', '--name', 'studioos-pr-7', '--var', `PREVIEW_COMMIT:${HEAD}`], {
      env: { ...process.env, PREVIEW_DEPLOY_RETRY_MS: '0', GITHUB_OUTPUT: out },
      encoding: 'utf8',
    });
    const made = readFileSync(calls, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    return { status: r.status, stdout: r.stdout + r.stderr, calls: made, output: readFileSync(out, 'utf8') };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const REFUSAL = '✘ [ERROR] A request to the Cloudflare API (/accounts/x/workers/scripts/studioos-pr-7) failed.\n  No access to the specified resource. [code: 10000]';
const RACE = '✘ [ERROR] This Worker does not exist on your account. [code: 10007]';
const DONE = `Uploaded studioos-pr-7\nDeployed studioos-pr-7 triggers\n  ${URL_}`;

test('a refused credential is called exactly once and fails, naming the preview environment secret and #10049', () => {
  const r = deployWith([{ out: REFUSAL, code: 1 }]);
  assert.equal(r.calls.length, 1, 'today\'s loop calls it three times');
  assert.notEqual(r.status, 0);
  assert.match(r.stdout, /::error::Cloudflare refused the preview credential \(PR_PREVIEW_CLOUDFLARE_API_TOKEN, a secret of the `preview` environment\)/);
  assert.match(r.stdout, /#10049/);
  assert.equal(r.output, '', 'no URL is published');
});

test('code 10007 once, then success: two calls, exit 0, and the URL reaches the step output', () => {
  const r = deployWith([{ out: RACE, code: 1 }, { out: DONE, code: 0 }]);
  assert.equal(r.calls.length, 2);
  assert.equal(r.status, 0, r.stdout);
  assert.equal(r.output, `url=${URL_}\n`);
  assert.match(r.stdout, /::warning::wrangler deploy attempt 1 of 3 failed on a transient error/);
  assert.deepEqual(r.calls[1].slice(-2), ['--var', `PREVIEW_COMMIT:${HEAD}`], 'the command is passed through unchanged, commit stamp included');
});

test('retries are bounded: three transient failures stop at three; any other error stops at one', () => {
  const busy = deployWith([{ out: 'GET /accounts/x/workers/scripts/studioos-pr-7 -> 503 Service Unavailable', code: 1 }]);
  assert.equal(busy.calls.length, 3);
  assert.notEqual(busy.status, 0);
  assert.match(busy.stdout, /failed 3 times on transient errors/);
  const broken = deployWith([{ out: '✘ [ERROR] Could not resolve "./missing.mjs"', code: 1 }]);
  assert.equal(broken.calls.length, 1, 'an unknown error is not retried');
  assert.match(broken.stdout, /a retry does not fix/);
  const noUrl = deployWith([{ out: 'Uploaded studioos-pr-7', code: 0 }]);
  assert.equal(noUrl.calls.length, 1);
  assert.notEqual(noUrl.status, 0, 'a deploy whose link is unknown is not a success');
});

test('classification: refusals win, the known transients retry, everything else is permanent', () => {
  const c = deploy.classifyDeployFailure;
  for (const s of [REFUSAL, 'Authentication error [code: 10000]', 'Invalid access token [code: 9109]', 'PUT /accounts/x/workers/scripts/y -> 403 Forbidden',
    `${RACE}\nNo access to the specified resource.`]) assert.equal(c(s, 1), 'refused', s);
  for (const s of [RACE, 'POST /accounts/x -> 429 Too Many Requests', '502 Bad Gateway', 'Error: socket hang up', 'connect ETIMEDOUT']) assert.equal(c(s, 1), 'transient', s);
  assert.equal(c('', deploy.TIMED_OUT), 'transient', 'a timed-out attempt');
  assert.equal(c('', 137), 'transient', 'a killed attempt');
  for (const s of ['', 'Could not resolve', 'Error 400: bad request', 'service exceeded size']) assert.equal(c(s, 1), 'permanent', s);
});

// ── the served commit ──────────────────────────────────────────────────────

/** A simulated preview: `commits` is what /__preview/commit answers on each poll (the last repeats). */
function preview(commits, { login = 200 } = {}) {
  const seen = [];
  let polls = 0;
  const fetchImpl = async (url) => {
    seen.push(url);
    if (url.endsWith('/login')) return { ok: login < 400, status: login, json: async () => ({}) };
    const commit = commits[Math.min(polls++, commits.length - 1)];
    return commit === 404 ? { ok: false, status: 404, json: async () => ({ commit: null }) } : { ok: true, status: 200, json: async () => ({ commit }) };
  };
  return { fetchImpl, seen, polls: () => polls };
}
const verify = (p, o = {}) => deploy.verifyServedCommit({ url: URL_, expected: HEAD, fetchImpl: p.fetchImpl, sleep: async () => {}, attempts: 4, ...o });

test('verify: the head commit served and /login answering passes; a stale build that catches up passes', async () => {
  const p = preview([HEAD]);
  const r = await verify(p);
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(p.seen, [`${URL_}/__preview/commit`, `${URL_}/login`]);
  const late = preview([OTHER, 404, HEAD]);
  assert.equal((await verify(late)).ok, true);
  assert.equal(late.polls(), 3);
});

test('verify: a mismatched commit is never accepted, however long it is served', async () => {
  const p = preview([OTHER]);
  const r = await verify(p);
  assert.equal(r.ok, false);
  assert.match(r.message, /serves bbbbbbbbb, not aaaaaaaaa after 4 tries; the comment is not posted/);
  assert.ok(!p.seen.some((u) => u.endsWith('/login')), '/login is not even asked while the commit is wrong');
});

test('verify: no stamp, /login down, a bad URL or a bad expected commit all fail', async () => {
  assert.match((await verify(preview([404]))).message, /\/__preview\/commit answered 404/);
  assert.match((await verify(preview([HEAD], { login: 503 }))).message, /\/login answered 503/);
  assert.match((await verify(preview([HEAD]), { url: 'https://evil.example.com' })).message, /not a workers\.dev origin/);
  assert.match((await verify(preview([HEAD]), { expected: 'HEAD' })).message, /not a 40-character commit/);
  const thrower = { fetchImpl: async () => { throw new Error('offline'); } };
  assert.match((await verify(thrower)).message, /request failed: offline/);
});

test('the preview Worker answers its stamped commit, and only a well-formed one, without touching assets', async () => {
  let assets = 0;
  const env = (commit) => ({ PREVIEW_COMMIT: commit, ASSETS: { fetch: async () => { assets++; return new Response('x'); } } });
  const ask = async (commit) => {
    const res = await worker.fetch(new Request(`${URL_}/__preview/commit`), env(commit));
    return { status: res.status, body: await res.json(), cache: res.headers.get('cache-control') };
  };
  assert.deepEqual(await ask(HEAD), { status: 200, body: { commit: HEAD }, cache: 'no-store' });
  for (const bad of [undefined, '', 'main', HEAD.toUpperCase(), HEAD + 'a']) assert.deepEqual(await ask(bad), { status: 404, body: { commit: null }, cache: 'no-store' }, String(bad));
  const other = await worker.fetch(new Request(`${URL_}/__preview/commit.json`), env(HEAD));
  assert.equal(other.status, 404, 'no other path under /__preview/ reaches the artifact');
  assert.equal(assets, 0);
  const config = at('wrangler.pr-preview.toml');
  assert.match(config, /^run_worker_first = \[[^\]]*"\/__preview\/\*"/m, 'the path must reach the Worker before the assets binding');
});

// ── the workflow ───────────────────────────────────────────────────────────

const WF = '.github/workflows/pr-preview-deploy.yml';
const code = (src) => src.split('\n').filter((l) => !l.trimStart().startsWith('#')).join('\n');
function jobOf(src, id) {
  const lines = src.split('\n');
  const start = lines.indexOf(`  ${id}:`);
  assert.ok(start > 0, `job ${id} is gone`);
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) if (/^ {2}[A-Za-z0-9_-]+:\s*$/.test(lines[i]) || /^\S/.test(lines[i])) { end = i; break; }
  return lines.slice(start, end).join('\n');
}

function workflowChecks(src) {
  const job = jobOf(code(src), 'deploy');
  assert.doesNotMatch(job, /for attempt in/, 'the deploy has no unclassified retry loop of its own');
  assert.match(job, /node scripts\/pr-preview-deploy\.mjs deploy -- \\\n\s+npx --yes wrangler@[\d.]+ deploy --config wrangler\.pr-preview\.toml --name "\$PREVIEW_NAME" --var "PREVIEW_COMMIT:\$HEAD_SHA"/);
  assert.match(job, /HEAD_SHA: \$\{\{ needs\.resolve\.outputs\.head_sha \}\}/, 'the stamp is the resolved head commit, never a value from the artifact');
  const ship = job.indexOf('node scripts/pr-preview-deploy.mjs deploy');
  const check = job.indexOf('node scripts/pr-preview-deploy.mjs verify --url "$PREVIEW_URL" --expect "$HEAD_SHA"');
  const comment = job.indexOf("marker='<!-- pr-preview -->'");
  assert.ok(ship > 0 && check > ship && comment > check, 'deploy, then compare the served commit with HEAD_SHA, then post the comment');
  assert.doesNotMatch(job.slice(check, comment), /continue-on-error|\|\| true/, 'a failed comparison stops the job');
  assert.match(code(src), /if \(artifact\.workflow_run\?\.head_sha !== run\.head_sha\) throw/, 'the artifact must name its run\'s commit');
}

test('the workflow compares the served commit with HEAD_SHA before the comment is posted, and the delete job is untouched', () => {
  const src = at(WF);
  workflowChecks(src);
  const del = jobOf(code(src), 'delete');
  assert.match(del, /for attempt in 1 2 3; do/, 'the delete job keeps its own classified retry (#5527)');
  assert.doesNotMatch(del, /pr-preview-deploy\.mjs/);
});

test('mutations: retrying a refusal, retrying every error, accepting another commit or dropping the check must fail', async () => {
  const src = at('scripts/pr-preview-deploy.mjs');
  const load = async (text) => import('data:text/javascript;base64,' + Buffer.from(text).toString('base64'));
  const mutants = [
    ['refusal retried', "if (kind === 'refused') {", "if (false) {", async (m) => {
      let calls = 0;
      const r = await m.deployWithRetry({ run: async () => { calls++; return { status: 1, output: REFUSAL }; }, sleep: async () => {}, log: () => {} });
      assert.equal(calls, 1);
      assert.equal(r.kind, 'refused');
    }],
    ['every error retried', "if (kind === 'permanent') {", "if (false) {", async (m) => {
      let calls = 0;
      await m.deployWithRetry({ run: async () => { calls++; return { status: 1, output: 'Could not resolve' }; }, sleep: async () => {}, log: () => {} });
      assert.equal(calls, 1);
    }],
    ['any commit accepted', 'if (served === expected) {', 'if (served) {', async (m) => {
      assert.equal((await m.verifyServedCommit({ url: URL_, expected: HEAD, fetchImpl: preview([OTHER]).fetchImpl, sleep: async () => {}, attempts: 2 })).ok, false);
    }],
  ];
  for (const [name, before, after, check] of mutants) {
    assert.ok(src.includes(before), name);
    await check(deploy);
    await assert.rejects(async () => check(await load(src.replace(before, after))), `must kill: ${name}`);
  }
  const wf = at(WF);
  for (const [name, before, after] of [
    ['verify step removed', /\n {6}- name: Verify the preview serves this commit\n[\s\S]*?--expect "\$HEAD_SHA"\n/, '\n'],
    ['unconditional retry loop back', /node scripts\/pr-preview-deploy\.mjs deploy -- \\\n\s+/, 'for attempt in 1 2 3; do '],
    ['stamp dropped', / --var "PREVIEW_COMMIT:\$HEAD_SHA"/, ''],
    ['artifact commit optional again', 'if (artifact.workflow_run?.head_sha !== run.head_sha) throw', 'if (artifact.workflow_run?.head_sha && artifact.workflow_run.head_sha !== run.head_sha) throw'],
  ]) {
    const broken = wf.replace(before, after);
    assert.notEqual(broken, wf, name);
    assert.throws(() => workflowChecks(broken), `must kill: ${name}`);
  }
});
