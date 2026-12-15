// D10270: the workflow-failure reporter's scheduled checkpoint: read before cache, saved after reporting, loss raises one alert.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runScheduledReconciliation, workflowOutcomeSummary } from '../workflow-failure-reconcile.mjs';

const now = Date.parse('2026-11-15T12:00:00Z');
const hour = 3600000;
const snapshot = { version: 1, activation: now - 20 * hour, until: now - 10 * hour, auditBefore: now - 12 * hour, tracked: [] };
const bot = { login: 'github-actions[bot]' };
const root = '/repos/AxalNetwork/StudioOS';
const marker = state => '<!-- studioos-workflow-failure-checkpoint:v1 ' + JSON.stringify(state) + ' -->';

async function fixture(t, { durable, cache, rejectRead, rejectReport, rejectWrite } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'workflow-checkpoint-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const env = { CURSOR_FILE: join(directory, 'cursor.json'), GITHUB_STEP_SUMMARY: join(directory, 'summary'),
    GITHUB_OUTPUT: join(directory, 'output'), WORKFLOW_FAILURE_STATE_ISSUE: '99' };
  if (cache) await writeFile(env.CURSOR_FILE, JSON.stringify(cache));
  const calls = [], writes = [], issues = [];
  let comment = durable ? { id: 80, user: bot, body: marker(durable) } : null;
  const options = { async api(path, init = {}) {
    calls.push(path);
    const u = new URL(path, 'https://api.github.com');
    if (u.pathname === root + '/issues/99') return { number: 99 };
    if (u.pathname === root + '/issues/99/comments' && !init.method) {
      if (rejectRead) throw new Error('github_http_503');
      return comment ? [comment] : [];
    }
    if (u.pathname === root + '/issues/99/comments' || u.pathname === root + '/issues/comments/80') {
      if (rejectWrite) throw new Error('github_http_503');
      const payload = JSON.parse(init.body);
      if (comment) assert.equal(init.method, 'PATCH');
      else assert.equal(init.method, 'POST');
      writes.push(payload);
      comment = { id: 80, user: bot, body: payload.body };
      return comment;
    }
    if (u.pathname === root + '/issues') {
      if (!init.method) return issues;
      const issue = { ...JSON.parse(init.body), number: 102, user: bot };
      issues.push(issue);
      return issue;
    }
    if (path.includes('/jobs?')) return { total_count: 0, jobs: [] };
    assert.equal(u.pathname, root + '/actions/runs');
    if (rejectReport) {
      return { total_count: 1, workflow_runs: [{ id: 1, run_attempt: 1, workflow_id: 1,
        repository: { full_name: 'AxalNetwork/StudioOS' }, status: 'completed', conclusion: 'failure',
        created_at: new Date(now - 1000).toISOString(), updated_at: new Date(now).toISOString() }] };
    }
    return { total_count: 0, workflow_runs: [] };
  }, hints: async () => ({}), reporter: { async report() { throw new Error('unconfirmed_issue_write'); } } };
  return { env, calls, writes, issues, run: () => runScheduledReconciliation(options, workflowOutcomeSummary(), env, now) };
}

test('durable state restores without cache and is patched only after the complete scan', async t => {
  const f = await fixture(t, { durable: snapshot });
  await f.run();
  const query = new URL(f.calls.find(p => p.includes('/actions/runs?')), 'https://api.github.com').searchParams;
  assert.equal(Date.parse(query.get('created').split('..')[0]), snapshot.until - 120000);
  const next = JSON.parse(await readFile(f.env.CURSOR_FILE, 'utf8'));
  assert.equal(next.activation, snapshot.activation);
  assert.equal(next.until, now);
  assert.deepEqual(f.writes, [{ body: marker(next) }]);
  assert.equal(await readFile(f.env.GITHUB_OUTPUT, 'utf8'), 'checkpoint_saved=true\n');
});

test('durable cursor outranks a cache and cache can seed an empty issue', async t => {
  const cache = { ...snapshot, until: snapshot.until + hour };
  const first = await fixture(t, { durable: snapshot, cache });
  const second = await fixture(t, { cache });
  for (const [f, state] of [[first, snapshot], [second, cache]]) {
    await f.run();
    const range = new URL(f.calls.find(p => p.includes('/actions/runs?')), 'https://api.github.com').searchParams.get('created');
    assert.equal(Date.parse(range.split('..')[0]), state.until - 120000);
    assert.equal(f.writes.length, 1);
  }
});

test('missing checkpoint without a fixed rollout time alerts and refuses to write', async t => {
  const f = await fixture(t);
  await assert.rejects(f.run(), /invalid_checkpoint_recovery_configuration/);
  await assert.rejects(f.run(), /invalid_checkpoint_recovery_configuration/);
  assert.equal(f.issues.length, 1);
  assert.match(f.issues[0].body, /unknown.*2026-11-15T12:00:00.000Z/);
  assert.match(await readFile(f.env.GITHUB_STEP_SUMMARY, 'utf8'), /No workflow failure checkpoint/);
  assert.equal(f.writes.length, 0);
  await assert.rejects(readFile(f.env.CURSOR_FILE), { code: 'ENOENT' });
  await assert.rejects(readFile(f.env.GITHUB_OUTPUT), { code: 'ENOENT' });
});

test('unreadable or invalid authoritative state fails loudly even with a cache', async t => {
  for (const failure of [{ rejectRead: true }, { durable: { ...snapshot, activation: now + hour } }]) {
    const f = await fixture(t, { cache: snapshot, ...failure });
    await assert.rejects(f.run());
    assert.match(await readFile(f.env.GITHUB_STEP_SUMMARY, 'utf8'), /could not be read or verified/);
    assert.equal(f.calls.some(p => p.includes('/actions/')), false);
    assert.equal(f.writes.length, 0);
  }
});

test('reporter failure or failed durable write leaves the old cache unchanged', async t => {
  for (const failure of [{ rejectReport: true }, { rejectWrite: true }]) {
    const f = await fixture(t, { durable: snapshot, cache: snapshot, ...failure });
    await assert.rejects(f.run());
    assert.deepEqual(JSON.parse(await readFile(f.env.CURSOR_FILE)), snapshot);
    assert.equal(f.writes.length, 0);
    await assert.rejects(readFile(f.env.GITHUB_OUTPUT), { code: 'ENOENT' });
  }
});

test('workflow has a pinned issue input and only saves refreshed cache output', async () => {
  const config = await readFile(new URL('../../.github/workflows/github-alerts.yml', import.meta.url), 'utf8');
  const job = config.split('\n  workflow-failures:\n')[1].split('\n  queue-stalled:\n')[0];
  assert.match(job, /WORKFLOW_FAILURE_STATE_ISSUE: \$\{\{ vars\.WORKFLOW_FAILURE_STATE_ISSUE \}\}/);
  assert.match(job, /steps\.reconcile-failures\.outputs\.checkpoint_saved == 'true'/);
});

test('a cold recovery reports the uncovered interval and persists the separate rollout and recovery floors', async t => {
  const f = await fixture(t);
  f.env.WORKFLOW_FAILURE_ACTIVATION = '2026-11-13T12:00:00Z';
  await f.run();
  const summary = await readFile(f.env.GITHUB_STEP_SUMMARY, 'utf8');
  assert.match(summary, /Potentially uncovered completion interval: \[2026-11-13T12:00:00.000Z, 2026-11-14T12:00:00.000Z\)/);
  assert.equal(f.issues.length, 1);
  const next = JSON.parse(await readFile(f.env.CURSOR_FILE, 'utf8'));
  assert.equal(next.activation, now - 48 * hour);
  assert.equal(next.recoveryFloor, now - 24 * hour);
  assert.deepEqual(f.writes, [{ body: marker(next) }]);
});
