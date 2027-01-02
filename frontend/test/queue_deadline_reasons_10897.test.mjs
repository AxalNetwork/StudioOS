/**
 * D10897 (#10897): the queue-deadline check names why a read failed, still warns when the queue is long, retries a
 * queue that moves a bounded number of times, and never reads as healthy from a partial read. Synthetic GitHub
 * answers only; the last tests run the real command with `fetch` replaced.
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/queue_deadline_reasons_10897.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEADLINE_READ_LIMITS, DEADLINE_REASONS, DeadlineReadError, deadlineFailure, readDeadlineEvidence, readFailureDetail } from '../../scripts/lib/queueDeadline.mjs';
import { queueDeadlineState } from '../../scripts/lib/githubAlerts.mjs';

const NOW = Date.parse('2026-12-23T12:00:00Z');
const sha = (n) => n.toString(16).padStart(40, '0');
const head = (n, age = 10) => ({ n, age });
const entry = (h) => ({ headCommit: { oid: sha(h.n) }, pullRequest: { number: h.n } });
const RULES = [{ type: 'merge_queue', parameters: { check_response_timeout_minutes: 100 } },
  { type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'full suite' }] } }];
const runOf = (h) => ({ id: h.n, event: 'merge_group', head_sha: sha(h.n), head_branch: `gh-readonly-queue/main/pr-${h.n}-x`, created_at: new Date(NOW - h.age * 60_000).toISOString(), status: 'in_progress' });
const page = (nodes, total = nodes.length) => ({ repository: { mergeQueue: { entries: { totalCount: total, pageInfo: { hasNextPage: false }, nodes } } } });

/** `memberships` answers each queue read in turn (the last one repeats); an entry may be a function that throws. */
function world(memberships, { runs = memberships.flat().filter((h) => h?.n), restFail = {} } = {}) {
  const calls = { graph: 0, checks: [], runs: 0, slept: [] };
  const uniqueRuns = [...new Map(runs.map((h) => [h.n, h])).values()];
  return {
    calls, repo: 'AxalNetwork/StudioOS', sleep: async (ms) => { calls.slept.push(ms); },
    graph: async () => {
      const m = memberships[Math.min(calls.graph, memberships.length - 1)];
      calls.graph += 1;
      return typeof m === 'function' ? m() : page(m.map(entry));
    },
    rest: async (path) => {
      for (const [part, error] of Object.entries(restFail)) if (path.includes(part)) throw error;
      if (path === 'rules/branches/main') return RULES;
      if (path.startsWith('actions/')) { calls.runs += 1; return { total_count: uniqueRuns.length, workflow_runs: uniqueRuns.map(runOf) }; }
      calls.checks.push(Number.parseInt(/commits\/([0-9a-f]{40})/.exec(path)[1], 16));
      return { total_count: 1, check_runs: [{ id: 1, name: 'full suite', status: 'in_progress' }] };
    },
  };
}
const judge = (e, patch = {}) => queueDeadlineState({ ...e, now: NOW, ...patch });
const refusal = async (w) => { try { await readDeadlineEvidence(w); } catch (e) { return deadlineFailure(e); } return null; };

test('a queue past the check budget still warns about its oldest candidate, and says how many checks were not read', async () => {
  const young = Array.from({ length: 13 }, (_, i) => head(i + 1, 10 + i));
  const near = head(99, 95);
  const w = world([[...young, near]]);
  const e = await readDeadlineEvidence(w);
  assert.equal(w.calls.checks.length, DEADLINE_READ_LIMITS.candidates);
  assert.equal(w.calls.checks[0], 99, 'the oldest is read first, wherever it sits in the queue');
  assert.ok(!w.calls.checks.includes(1), 'the youngest is the one left out');
  assert.deepEqual([e.activeHeads.length, e.notRead, e.incomplete], [14, 4, null]);
  const s = judge(e);
  assert.deepEqual([s.active, s.candidates.map((c) => c.pr), s.candidates[0].unknown], [true, [99], false]);
});

test('candidates near the deadline beyond the budget are still named, with their checks unknown', async () => {
  const e = await readDeadlineEvidence(world([Array.from({ length: 12 }, (_, i) => head(i + 1, 80 + i))]));
  const s = judge(e);
  assert.deepEqual([s.candidates.length, s.candidates.filter((c) => c.unknown).map((c) => c.pr), e.notRead], [12, [1, 2], 2]);
});

test('a queue that changes once is read again: between pages, and with a head that appeared during the read', async () => {
  const between = world([() => page([entry(head(1))], 2), [head(1, 90)]]);
  assert.equal(judge(await readDeadlineEvidence(between)).active, true);
  assert.deepEqual(between.calls.slept, [DEADLINE_READ_LIMITS.retryMs]);

  const appeared = world([[head(1, 90)], [head(1, 90), head(2, 1)]]);
  const e = await readDeadlineEvidence(appeared);
  assert.deepEqual([e.incomplete, e.activeHeads.map((h) => h.pr), appeared.calls.slept.length], [null, [1, 2], 1]);
  assert.deepEqual(appeared.calls.checks, [1, 2], 'a head already read is not read again');
});

test('a queue that keeps changing stops at the bound: a refusal between pages, and never "none near" from new heads', async () => {
  const between = world([() => page([entry(head(1))], 2)]);
  assert.equal((await refusal(between)).reason, 'queue_partial');
  assert.equal(between.calls.graph, DEADLINE_READ_LIMITS.attempts);
  let n = 0;
  const growing = world([() => { n += 1; return page(Array.from({ length: n }, (_, i) => entry(head(i + 1)))); }], { runs: Array.from({ length: 9 }, (_, i) => head(i + 1)) });
  const e = await readDeadlineEvidence(growing);
  assert.deepEqual([e.incomplete, judge(e).active], ['queue_moved', false], 'the ages alone say no; the command reports it as unknown');
  assert.equal(growing.calls.graph, DEADLINE_READ_LIMITS.attempts * 2);
});

test('the check budget holds across retries', async () => {
  const batch = (from) => Array.from({ length: 8 }, (_, i) => head(from + i));
  const w = world([batch(1), batch(20), batch(20), batch(40), batch(40), batch(40)]);
  await readDeadlineEvidence(w);
  assert.equal(w.calls.checks.length, DEADLINE_READ_LIMITS.candidates);
});

test('one unreadable entry does not hide the others, and the read is marked incomplete', async () => {
  for (const bad of [{ headCommit: { oid: sha(5) }, pullRequest: null }, { headCommit: { oid: 'x' }, pullRequest: { number: 5 } }, null, {}]) {
    const e = await readDeadlineEvidence(world([() => page([bad, entry(head(1, 90))])], { runs: [head(1, 90)] }));
    assert.deepEqual([e.incomplete, judge(e).active, judge(e).candidates.map((c) => c.pr)], ['queue_entry_unreadable', true, [1]]);
  }
  const unbuilt = await readDeadlineEvidence(world([() => page([{ headCommit: null, pullRequest: { number: 5 } }])]));
  assert.deepEqual([unbuilt.incomplete, judge(unbuilt).active], [null, false], 'an entry with no candidate yet has no clock');
});

test('a candidate with no CI run is retried, then named; it never reads as healthy', async () => {
  const w = world([[head(1), head(2)]], { runs: [head(1)] });
  const e = await readDeadlineEvidence(w);
  assert.deepEqual([e.incomplete, judge(e).active, w.calls.runs], ['candidate_run_missing', null, DEADLINE_READ_LIMITS.attempts]);
});

test('each failed read has its own fixed reason, with only a status, a timeout or a known GitHub type beside it', async () => {
  const http = new Error('github_http_502');
  const timeout = Object.assign(new Error('secret text'), { name: 'TimeoutError' });
  const boom = (e) => () => { throw e; };
  assert.deepEqual(await refusal(world([[]], { restFail: { rules: http } })), { reason: 'rules_unreadable', detail: 'http_502' });
  assert.deepEqual(await refusal(world([[head(1)]], { restFail: { 'actions/': timeout } })), { reason: 'runs_unreadable', detail: 'timeout' });
  assert.deepEqual(await refusal(world([boom(Object.assign(new Error('no'), { graphqlType: 'FORBIDDEN' }))])), { reason: 'queue_unreadable', detail: 'graphql_forbidden' });
  assert.deepEqual(await refusal(world([boom(Object.assign(new Error('PR "private title"'), { graphqlType: 'private title' }))])), { reason: 'queue_unreadable', detail: null });
  assert.equal((await refusal(world([() => ({ repository: { mergeQueue: null } })]))).reason, 'queue_response_invalid');
  assert.equal((await refusal(world([() => ({ repository: { mergeQueue: { entries: { totalCount: 900, pageInfo: { hasNextPage: true, endCursor: `c${Math.random()}` }, nodes: [] } } } })]))).reason, 'queue_page_limit');
  assert.equal((await refusal({ ...world([[]]), rest: async () => [] })).reason, 'rules_incomplete');
  assert.equal((await refusal({ ...world([[]]), repo: 'x' })).reason, 'repository_invalid');
  assert.equal(readFailureDetail(new Error('github_http_502 /repos/private')), null);
  for (const [code, text] of Object.entries(DEADLINE_REASONS)) assert.match(new DeadlineReadError(code).message, new RegExp(`^${code}: `), text);
});

/** The real command with `fetch` answered from `fx`; returns its output, its summary and the issues it opened. */
function cli(fx, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'deadline-10897-'));
  const summary = join(dir, 'summary.md');
  const code = `
    const fx = JSON.parse(process.env.FX); const issues = []; Date.now = () => fx.now;
    globalThis.setTimeout = (f) => { queueMicrotask(f); return 0; };
    globalThis.fetch = async (url, init = {}) => {
      const p = new URL(String(url)).pathname;
      if (fx.fail && p.includes(fx.fail)) return new Response('private API text', { status: 502 });
      if (p.endsWith('/graphql')) return Response.json(fx.graph);
      if (p.endsWith('/rules/branches/main')) return Response.json(fx.rules);
      if (p.endsWith('/actions/workflows/ci.yml/runs')) return Response.json({ total_count: fx.runs.length, workflow_runs: fx.runs });
      if (p.endsWith('/check-runs')) return Response.json({ total_count: 1, check_runs: [{ id: 1, name: 'full suite', status: 'in_progress' }] });
      if (init.method === 'POST' && p.endsWith('/issues')) { if (fx.failWrite) return new Response('', { status: 503 }); const b = JSON.parse(init.body); const i = { number: 900, title: b.title, state: 'open', body: b.body, labels: [], user: { login: 'github-actions[bot]' } }; issues.push(i); console.log('OPENED'); return Response.json(i, { status: 201 }); }
      if (init.method === 'PATCH') { Object.assign(issues[0], JSON.parse(init.body)); return Response.json(issues[0]); }
      if (p.endsWith('/issues')) return Response.json([]);
      return Response.json({});
    };`;
  try {
    const r = spawnSync(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(code)}`, 'scripts/github-alerts.mjs', 'queue-deadline'], { encoding: 'utf8',
      env: { ...process.env, GITHUB_REPOSITORY: 'AxalNetwork/StudioOS', GITHUB_TOKEN: 'fixture', SLACK_GITHUB_WEBHOOK_URL: '', GITHUB_RUN_ID: '77', GITHUB_STEP_SUMMARY: summary, QUEUE_DEADLINE_WARN_SHARE: '', ...env, FX: JSON.stringify({ now: NOW, rules: RULES, ...fx }) } });
    let text = '';
    try { text = readFileSync(summary, 'utf8'); } catch { /* nothing written */ }
    return { status: r.status, out: r.stdout, err: r.stderr, summary: text, opened: r.stdout.includes('OPENED') };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const queueOf = (heads) => ({ graph: { data: page(heads.map(entry)) }, runs: heads.map(runOf) });

test('CLI: a failed read exits 1 with its reason in the log and the summary, and no API text', () => {
  const r = cli({ ...queueOf([head(1)]), fail: '/actions/' });
  assert.equal(r.status, 1);
  for (const text of [r.err, r.summary]) assert.match(text, /runs_unreadable \(http_502\): the merge-queue CI runs could not be read; no recovery inferred/);
  assert.match(r.out, /"reason":"runs_unreadable","detail":"http_502"/);
  assert.doesNotMatch(r.out + r.err + r.summary, /private API text|no near-deadline/);
  const g = cli({ graph: { data: null, errors: [{ type: 'FORBIDDEN', message: 'private API text' }] }, runs: [] });
  assert.match(g.err, /queue_unreadable \(graphql_forbidden\)/);
  assert.doesNotMatch(g.out + g.err + g.summary, /private API text/);
  assert.match(cli(queueOf([]), { QUEUE_DEADLINE_WARN_SHARE: '7' }).err, /warn_share_invalid/);
  assert.match(cli({ ...queueOf([]), fail: '/issues' }).err, /alert_unreadable \(http_502\)/);
});

test('CLI: a long queue warns and reports its coverage; an incomplete read is never "no near-deadline candidates"', () => {
  const long = cli(queueOf([...Array.from({ length: 12 }, (_, i) => head(i + 1)), head(99, 95)]));
  assert.ok(long.opened, long.err);
  assert.match(long.summary, /#99 .*Candidates in the queue: 13; checks not read for 3\./s);
  assert.match(cli(queueOf([head(1)])).summary, /no near-deadline candidates\.\nCandidates in the queue: 1; checks not read for 0\./);
  const partial = cli({ graph: { data: page([entry(head(1)), { headCommit: { oid: sha(2) }, pullRequest: null }]) }, runs: [runOf(head(1))] });
  assert.equal(partial.status, 1);
  assert.match(partial.summary, /check failed: queue_entry_unreadable: /);
  assert.doesNotMatch(partial.summary, /no near-deadline/);
  assert.match(partial.out, /"active":null/);
});

test('CLI: an alert that cannot be saved, and a notification that was not confirmed, each say so', () => {
  assert.match(cli({ ...queueOf([head(1, 95)]), failWrite: true }).err, /alert_unwritten \(http_503\)/);
  const unsent = cli(queueOf([head(1, 95)]));
  assert.ok(unsent.opened);
  assert.match(unsent.err, /notification_unconfirmed/);
  assert.equal(unsent.status, 1);
});
