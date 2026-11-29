/**
 * D251 — the production deploy step retries Cloudflare error 10013, and
 * nothing else.
 *
 * The step's `run:` script is RUN here, not only read: it is lifted out of the
 * workflow and executed by bash with a fake `npx` (and a no-op `sleep`) first
 * on PATH. The fake prints what each attempt should print and exits as the
 * attempt should, so the loop, the code filter and `pipefail` are exercised
 * as the runner would exercise them. The text assertions pin what cannot be
 * executed: the step's position after the migrations, and that it is the one
 * deploy line that ships HQ.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, chmodSync, existsSync, readFileSync as rf } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const WF = readFileSync(resolve(process.cwd(), '.github/workflows/cloudflare-worker-deploy.yml'), 'utf8');

/** The `run: |` body of the named step, de-indented. */
function stepScript(name) {
  const at = WF.indexOf(`- name: ${name}\n`);
  assert.ok(at >= 0, `no step named ${name}`);
  const rest = WF.slice(at);
  // The step ends at the next step, or at the next job (D253 added two).
  const ends = [rest.indexOf('\n      - ', 1), rest.search(/\n  \S/)].filter((i) => i > 0);
  const step = ends.length ? rest.slice(0, Math.min(...ends)) : rest;
  const m = /\n(\s+)run: \|\n([\s\S]*)$/.exec(step);
  assert.ok(m, `${name} is not a run: | block`);
  const indent = m[1].length + 2;
  return m[2].split('\n').map((l) => l.slice(indent)).join('\n');
}

/**
 * Run the deploy script with a fake npx. `outcomes` is one entry per attempt:
 * { code: exit status, out: what wrangler prints }. Returns the exit status
 * and how many times npx was called.
 */
function runDeploy(outcomes, recipient = '') {
  const dir = mkdtempSync(join(tmpdir(), 'd251-'));
  const plan = join(dir, 'plan.json');
  const calls = join(dir, 'calls');
  const secretPath = join(dir, 'secret-path');
  writeFileSync(plan, JSON.stringify(outcomes));
  writeFileSync(calls, '');
  writeFileSync(join(dir, 'npx'), `#!/usr/bin/env node
const fs = require('fs');
const assert = require('node:assert/strict');
const arg = process.argv.indexOf('--secrets-file');
assert.ok(arg > 0);
const path = process.argv[arg + 1];
assert.equal(fs.statSync(path).mode & 0o777, 0o600);
assert.deepEqual(JSON.parse(fs.readFileSync(path, 'utf8')), {
  MAGIC_INSERT_CANARY_EMAIL: ${JSON.stringify(recipient.trim() || 'disabled')},
});
assert.equal(process.env.MAGIC_INSERT_CANARY_EMAIL, undefined);
fs.writeFileSync(${JSON.stringify(secretPath)}, path);
const plan = JSON.parse(fs.readFileSync(${JSON.stringify(plan)}, 'utf8'));
const n = fs.readFileSync(${JSON.stringify(calls)}, 'utf8').length;
fs.appendFileSync(${JSON.stringify(calls)}, 'x');
const o = plan[Math.min(n, plan.length - 1)];
process.stdout.write(o.out + '\\n');
process.exit(o.code);
`);
  writeFileSync(join(dir, 'sleep'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(dir, 'npx'), 0o755);
  chmodSync(join(dir, 'sleep'), 0o755);
  const r = spawnSync('bash', ['-e', '-c', stepScript('Deploy to Cloudflare Worker')], {
    cwd: dir,
    env: { ...process.env, RUNNER_TEMP: dir, MAGIC_INSERT_CANARY_EMAIL: recipient, PATH: `${dir}:${process.env.PATH}` },
    encoding: 'utf8',
  });
  assert.ok(existsSync(secretPath), r.stderr);
  assert.equal(existsSync(rf(secretPath, 'utf8')), false, 'release left its temporary secret file behind');
  if (recipient.trim()) assert.ok(!(r.stdout + r.stderr).includes(recipient.trim()));
  return { status: r.status, calls: rf(calls, 'utf8').length, out: r.stdout };
}

const E10013 = { code: 1, out: '✘ [ERROR] Trigger configuration for "studioos" was only partially updated:\n  - An unknown error has occurred. [code: 10013]' };
const OK = { code: 0, out: 'Deployed studioos triggers' };
const CONFIG = { code: 1, out: '✘ [ERROR] Could not resolve "./missing" [code: 10021]' };

test('a transient 10013 is retried, and a later success makes the step green', () => {
  const r = runDeploy([E10013, E10013, OK], '  monitor+fixture@example.invalid  ');
  assert.equal(r.status, 0, 'two 10013s then a success still failed the step');
  assert.equal(r.calls, 3);
});

test('any other error fails at once, with no retry', () => {
  const r = runDeploy([CONFIG, OK]);
  assert.notEqual(r.status, 0, 'a non-transient error was retried into a green step');
  assert.equal(r.calls, 1, 'a non-transient error was retried');
});

test('three 10013s fail the step after exactly three attempts', () => {
  const r = runDeploy([E10013, E10013, E10013, OK]);
  assert.notEqual(r.status, 0);
  assert.equal(r.calls, 3, 'the retry is not bounded at three');
});

test('a failed deploy is not turned green by tee (pipefail)', () => {
  // With no retryable code the first failure must fail the step. Without
  // pipefail, `npx … | tee` takes tee's status (0) and the step goes green.
  const r = runDeploy([{ code: 1, out: 'boom' }]);
  assert.notEqual(r.status, 0, 'a failed wrangler deploy exited 0 through tee');
});

test('the step runs after the migrations, and is the one line that deploys HQ', () => {
  const migrate = WF.search(/^\s+run: node scripts\/migrate-d1\.mjs --remote\s*$/m);
  const deploy = WF.search(/^\s+if npx --no-install wrangler deploy --config \.\.\/wrangler\.toml --env production\b/m);
  assert.ok(migrate > -1 && deploy > -1);
  assert.ok(migrate < deploy, 'the deploy runs before the migrations');
  // The lines that RUN it: npx and the command, as topology_d209 counts them.
  // An echo that names "wrangler deploy" in a message runs nothing.
  const code = WF.split('\n').filter((l) => !/^\s*#/.test(l) && /\bnpx\b.*\bwrangler(?:@[\d.]+)?\s+deploy\b/.test(l));
  // D253 added the branch redeploys: exactly one line ships HQ, and every
  // other names a branch config.
  const hq = code.filter((l) => /--env production\b/.test(l));
  assert.equal(hq.length, 1, 'more than one line runs npx … wrangler deploy for HQ');
  assert.match(hq[0], /--config \.\.\/wrangler\.toml --env production\b/);
  for (const l of code.filter((x) => x !== hq[0])) assert.match(l, /--config "?wrangler\.branch\./, `a deploy line that is neither HQ nor a branch: ${l.trim()}`);
  const script = stepScript('Deploy to Cloudflare Worker');
  assert.match(script, /^set -o pipefail$/m);
  assert.match(script, /grep -qE '\\\[code: 10013\\\]' deploy\.log/, 'the retry is no longer limited to 10013');
});

// The job-level header (name … concurrency) of one job, up to its steps.
const jobHead = (name) => WF.split(`\n  ${name}:\n`)[1].split('\n    steps:')[0];
const concurrencyOf = (name) => /\n    concurrency:\n((?: {6}\S.*\n?)+)/.exec(jobHead(name) + '\n')?.[1] ?? '';

test('a running deploy is never cancelled by a newer push', () => {
  // 2026-10-12: with cancel-in-progress, #1557's push killed #1558's deploy
  // 29s into `wrangler deploy` and production was left half-published.
  // D9053: and only the newest pending candidate waits (no `queue: max`), so
  // superseded candidates do not each ask for a production approval.
  for (const job of ['deploy', 'branches']) {
    const c = concurrencyOf(job);
    assert.match(c, /^ {6}cancel-in-progress: false$/m, `${job}: a newer run may cancel the running one`);
    assert.doesNotMatch(c, /queue:/, `${job}: superseded pending runs are kept again (queue)`);
  }
  assert.match(concurrencyOf('deploy'), /^ {6}group: studioos-production-release$/m);
  assert.match(concurrencyOf('branches'), /^ {6}group: studioos-branch-rollout$/m);
});

test('the rollback has its own group, which a newer pending deploy cannot replace (D9053)', () => {
  const c = concurrencyOf('rollback');
  assert.match(c, /^ {6}group: studioos-production-rollback$/m, 'the rollback shares a group again');
  assert.match(c, /^ {6}queue: max$/m);
  assert.match(c, /^ {6}cancel-in-progress: false$/m);
  // The deploy waits on a rollback that is underway, before it restores the
  // retention ledger or writes anything; the rollback yields to a running deploy.
  const steps = WF.split('\n  deploy:\n')[1].split('\n  spa-smoke:\n')[0];
  const wait = steps.indexOf('- name: Wait for another run\'s automatic rollback\n');
  assert.ok(wait > -1, 'the deploy no longer waits on a rollback');
  assert.match(steps.slice(wait).split('\n      - ')[0], /run: node scripts\/release-lock-peers\.mjs wait-for-rollbacks\n/);
  for (const later of ['Restore the previous deploy\'s assets', 'Apply pending D1 migrations', 'Deploy to Cloudflare Worker']) {
    assert.ok(wait < steps.indexOf(`- name: ${later}\n`), `the wait comes after "${later}"`);
  }
  const rollback = WF.split('\n  rollback:\n')[1].split('\n  schema-drift:\n')[0];
  const yieldAt = rollback.indexOf('- name: Yield to a release that is running\n');
  assert.ok(yieldAt > -1 && yieldAt < rollback.indexOf('- name: Decide, and in act mode roll back and verify\n'), 'the rollback decides before it yields');
  assert.match(rollback, /run: node scripts\/release-lock-peers\.mjs yield-to-deploy\n/);
  assert.match(rollback, /RELEASE_ROLLBACK_MODE: \$\{\{ steps\.peers\.outputs\.mode \}\}\n {10}FIRST_SMOKE/, 'decide ignores the yield');
});
