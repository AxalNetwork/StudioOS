// D5663: real episode effects exercised against paginated, fault-injected GitHub and Slack fakes.
//
// From frontend/test/README.md (moved by #6472): D5663: health episode concurrency, crash/retry
// and future-clock evidence regressions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHealthMonitor, ensureMainRedIssue, runSource, safeHealthFacts } from '../../scripts/health-alert-episodes.mjs';
import { webhookDelivery } from '../../scripts/health-alert-transport.mjs';
import { inspectTap, assessFutureClock } from '../../scripts/lib/futureClockEvidence.mjs';
import { produce } from '../../scripts/future-clock-producer.mjs';
import { ALERT_KINDS } from '../../scripts/lib/githubAlerts.mjs';
const kind = 'future-clock', repo = 'AxalNetwork/StudioOS';
const facts = { days: 7, failedCount: 1, runUrl: `https://github.com/${repo}/actions/runs/42996752605` };
const state = issue => JSON.parse(/<!-- studioos-health:v1 ([^\n]+) -->/.exec(issue.body)[1]);
function fixture(initial = []) {
  let rows = structuredClone(initial), calls = [], sent = [], clock = 10_000, failSaveAfterAck = false;
  let outcome = { state: 'acknowledged', receipt: { transport: 'webhook', status: 200 } };
  const api = async (path, init = {}) => {
    calls.push({ path, ...init }); const body = init.body && JSON.parse(init.body);
    if (init.method === 'POST') { const issue = { ...body, number: Math.max(0, ...rows.map(r => r.number)) + 1, state: 'open', user: { login: 'github-actions[bot]' } }; rows.push(issue); return structuredClone(issue); }
    if (init.method === 'PATCH') {
      if (failSaveAfterAck && body.body.includes('"acknowledged"')) { failSaveAfterAck = false; throw new Error('persist unavailable'); }
      const issue = rows.find(r => r.number === Number(path.split('/').at(-1)));
      for (const key of ['body', 'state', 'labels', 'title']) if (Object.hasOwn(body, key)) issue[key] = body[key];
      return structuredClone(issue);
    }
    const url = new URL(path, 'https://api.github.com'), page = Number(url.searchParams.get('page'));
    let list = rows.filter(r => url.searchParams.get('state') === 'all' || r.state === 'open');
    if (url.searchParams.has('labels')) list = list.filter(r => ['ci', 'observability'].every(n => (r.labels || []).includes(n)));
    return structuredClone(list.slice((page - 1) * 100, page * 100));
  };
  const make = () => createHealthMonitor({ repo, api, now: () => clock, deliver: async value => { sent.push(value); return outcome; } });
  return { api, make, rows, calls, sent, tick: n => clock += n, outcome: v => outcome = v, crashAck: () => failSaveAfterAck = true };
}
const legacy = number => ({ number, title: ALERT_KINDS[kind].title, body: 'Historical episode', state: 'open', labels: [], user: { login: 'github-actions[bot]' } });
test('simultaneous callbacks produce one episode/open and one recovery; unknown and old failure never reopen', async () => {
  const f = fixture(), monitor = f.make();
  await Promise.all([monitor.apply(kind, true, facts, 100), monitor.apply(kind, true, facts, 100)]);
  assert.equal(f.rows.length, 1); assert.equal(f.sent.length, 1); assert.deepEqual(f.rows[0].labels, ['ci', 'observability']);
  assert.deepEqual(JSON.parse(f.calls.find(c => c.method === 'POST').body).labels, ['ci', 'observability']);
  await monitor.apply(kind, null, {}, 101); assert.equal(f.rows[0].state, 'open');
  await Promise.all([monitor.apply(kind, false, facts, 102), monitor.apply(kind, false, facts, 102)]);
  assert.equal(f.rows[0].state, 'closed'); assert.deepEqual(f.sent.map(s => s.phase), ['open', 'recovery']);
  await monitor.apply(kind, true, facts, 101); assert.equal(f.rows.length, 1);
  await monitor.apply(kind, true, facts, 103); assert.equal(f.rows.length, 2); assert.equal(f.sent.length, 3);
});
test('pagination finds old incidents after 100 unrelated issues and adopts/collapses duplicates without replaying open', async () => {
  const f = fixture([...Array.from({ length: 102 }, (_, i) => ({ ...legacy(i + 1), title: 'unrelated' })), legacy(103), legacy(104)]);
  await f.make().apply(kind, true, facts, 100);
  assert.equal(f.rows[102].state, 'open'); assert.equal(f.rows[103].state, 'closed');
  assert.deepEqual(state(f.rows[102]).duplicates, [104]); assert.equal(state(f.rows[103]).duplicateOf, 103);
  assert.equal(f.sent.length, 0); assert.ok(f.calls.some(c => c.path.includes('page=2')));
  assert.equal(state(f.rows[102]).intents[0].state, 'ambiguous');
});
test('429 and 5xx intent survives restart and recovery retains its own evidence', async () => {
  const f = fixture(); f.outcome({ state: 'retry', code: 'rate_limited', retryAfterMs: 5000 });
  await f.make().apply(kind, true, facts, 100); assert.equal(state(f.rows[0]).intents[0].state, 'retry');
  await f.make().apply(kind, true, facts, 100); assert.equal(f.sent.length, 1);
  f.tick(5000); f.outcome({ state: 'retry', code: 'provider_unavailable' }); await f.make().apply(kind, true, facts, 100);
  assert.equal(state(f.rows[0]).intents[0].attempts, 2);
  f.tick(10000); f.outcome({ state: 'acknowledged', receipt: { transport: 'webhook', status: 200 } });
  await f.make().apply(kind, false, { ...facts, runUrl: `https://github.com/${repo}/actions/runs/42996752606` }, 101);
  assert.match(f.sent.at(-2).text, /42996752605/); assert.match(f.sent.at(-1).text, /42996752606/);
  assert.deepEqual(state(f.rows[0]).intents.map(i => i.state), ['acknowledged', 'acknowledged']);
});
test('crash after issue write retries pending; crash after accepted Slack is ambiguous and is never falsely acknowledged', async () => {
  const f = fixture(); let writes = 0;
  const failing = createHealthMonitor({ repo, api: async (...args) => { if (args[1]?.method === 'PATCH' && ++writes === 1) throw new Error('crash'); return f.api(...args); }, deliver: () => { throw new Error('must not reach'); } });
  await assert.rejects(failing.apply(kind, true, facts, 100)); assert.equal(f.rows.length, 1); assert.equal(state(f.rows[0]).intents[0].state, 'pending');
  f.crashAck(); await assert.rejects(f.make().apply(kind, true, facts, 100)); assert.equal(f.sent.length, 1);
  await f.make().apply(kind, true, facts, 100); assert.equal(state(f.rows[0]).intents[0].state, 'ambiguous'); assert.equal(f.sent.length, 1);
});
test('permission failure is visible and cannot emit Slack or infer recovery; unsafe content is excluded', async () => {
  let sent = 0; const monitor = createHealthMonitor({ repo, api: async () => { throw new Error('github_http_401'); }, deliver: () => sent++ });
  await assert.rejects(monitor.apply(kind, false, facts, 100), /401/); assert.equal(sent, 0);
  const value = safeHealthFacts({ title: '<!channel>', failures: { names: ['secret'] }, runUrl: 'https://evil.example/', outcome: '<@U1>', sha: 'bad', pr: 'x' });
  assert.deepEqual(value, {});
  assert.match(safeHealthFacts({ fingerprint: 'suite (worker-1-of-6)/Run actions/setup-node@v6' }).fingerprint, /setup-node at v6/);
  const child = spawnSync(process.execPath, ['scripts/github-alerts.mjs', 'future-clock'], { encoding: 'utf8', env: { ...process.env, GITHUB_REPOSITORY: repo, GITHUB_TOKEN: '' } });
  assert.equal(child.status, 1); assert.match(child.stderr, /no recovery inferred/);
  const preload = 'data:text/javascript,' + encodeURIComponent("globalThis.fetch = async () => new Response('', { status: 401 });");
  const denied = spawnSync(process.execPath, ['--import', preload, 'scripts/github-alerts.mjs', 'future-clock'], { encoding: 'utf8', env: { ...process.env, GITHUB_REPOSITORY: repo, GITHUB_TOKEN: 'fixture-not-a-token', GITHUB_RUN_ID: '42996752605', GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: 'a'.repeat(40) } });
  assert.equal(denied.status, 1); assert.match(denied.stderr, /no recovery inferred/); assert.doesNotMatch(denied.stderr, /fixture-not-a-token/); assert.doesNotMatch(child.stderr, /undefined|Bearer/);
});
test('legacy webhook acknowledges only ok; HTTP200 errors, revoked destination, 429, 5xx and timeout stay explicit', async () => {
  const url = 'https://hooks.slack.com/services/fake/fake/fake';
  const send = response => webhookDelivery({ url, fetchImpl: async () => response })({ text: 'fixture' });
  assert.equal((await send(new Response('ok'))).state, 'acknowledged');
  assert.equal((await send(new Response('{"ok":false}'))).state, 'dead');
  assert.equal((await send(new Response('revoked', { status: 403 }))).state, 'dead');
  assert.deepEqual(await send(new Response('', { status: 429, headers: { 'retry-after': '3' } })), { state: 'retry', code: 'rate_limited', retryAfterMs: 3000 });
  assert.equal((await send(new Response('', { status: 503 }))).state, 'retry');
  assert.equal((await webhookDelivery({ url, fetchImpl: async () => { throw new Error('accepted then timeout'); } })({ text: 'fixture' })).state, 'ambiguous');
});
const tap = fail => `TAP version 13\n${fail ? 'not ok' : 'ok'} 1 - fixture\n1..1\n# tests 1\n# suites 0\n# pass ${fail ? 0 : 1}\n# fail ${fail ? 1 : 0}\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 10\n`;
const sha = 'a'.repeat(40), expected = ['frontend-1-of-2', 'worker-1-of-6'];
const blob = (part, fail = false) => ({ part, tap: tap(fail), manifest: { schema: 1, part, runId: '42996752605', attempt: 1, sha, days: 7, exitCode: fail ? 1 : 0, bytes: Buffer.byteLength(tap(fail)), sha256: createHash('sha256').update(tap(fail)).digest('hex') } });
const evidence = blobs => ({ expected, blobs, runId: '42996752605', attempt: 1, sha, jobs: expected.map(part => ({ name: `future clock (${part})`, status: 'completed', conclusion: 'success', steps: [{ name: 'Run the part 7 days ahead', status: 'completed', conclusion: 'success' }] })) });
test('only complete executed same-attempt TAP recovers; partial verified failure may open but cannot recover', () => {
  const all = expected.map(p => blob(p)); assert.equal(assessFutureClock(evidence(all)).active, false);
  assert.equal(assessFutureClock(evidence([blob(expected[0], true)])).active, true);
  assert.equal(assessFutureClock(evidence([blob(expected[0])])).active, null);
  for (const mutate of [x => x.blobs[0].tap += 'corrupt', x => x.blobs[0].manifest.sha256 = '0'.repeat(64), x => x.blobs[0].manifest.attempt++, x => x.blobs[0].manifest.exitCode = 1, x => x.blobs[0].manifest.sha = 'b'.repeat(40), x => x.jobs[0].steps = [], x => x.jobs[0].conclusion = 'failure', x => x.blobs.push(x.blobs[0])]) {
    const x = evidence(expected.map(p => blob(p))); mutate(x); const result = assessFutureClock(x); assert.equal(result.active, null, JSON.stringify(result)); assert.equal(result.complete, false);
  }
  for (const incomplete of ['', 'not ok 1 - partial', tap(false).replace('1..1\n', ''), tap(false).replace('# fail 0\n', ''), tap(false) + tap(false), tap(false).replace('ok 1', 'ok 2'), tap(false).replace('# skipped 0', '# skipped 1'), tap(false).replace('ok 1', 'not ok 1'), tap(true).replace('not ok 1', 'ok 1'), tap(false).replace('# tests 1', '# tests 9007199254740992').replace('# pass 1', '# pass 9007199254740992')]) assert.equal(inspectTap(incomplete).state, 'unknown');
  assert.equal(inspectTap(tap(true)).state, 'failure');
});
test('future-clock evidence accepts only the existing opt-in Wrangler skip markers', () => {
  const optional = [
    'runtime drift — every derived /api path is mounted (no 404)',
    'Stripe webhook fulfilment invariants (MI Pro)',
    'Stripe webhook fulfilment invariants (founder tier + investor)',
  ];
  const withSkips = (names, fail = false) => tap(fail)
    .replace('1..1\n', `${names.map((name, i) => `ok ${i + 2} - ${name} # SKIP\n`).join('')}1..${names.length + 1}\n`)
    .replace('# tests 1', `# tests ${names.length + 1}`)
    .replace('# skipped 0', `# skipped ${names.length}`);
  assert.equal(inspectTap(withSkips(optional)).state, 'green');
  assert.equal(inspectTap(withSkips(optional, true)).state, 'failure');
  for (const report of [
    withSkips([...optional, 'unexpected skip']),
    withSkips([optional[0], optional[0]]),
    withSkips([optional[0]]).replace('# SKIP', '# SKIP Wrangler unavailable'),
    tap(false).replace('fixture', `${optional[0]} # SKIP`).replace('# pass 1', '# pass 0').replace('# skipped 0', '# skipped 1'),
  ]) assert.equal(inspectTap(report).code, 'tests_not_executed');
});
// D8920 (#8920): the nightly's frontend parts each carried one of these skips, so
// both read as tests_not_executed (run 45987090967). Each is accepted only by its
// exact name AND its exact reason, as the test source prints it.
const FRONTEND_SKIPS = [
  { file: 'frontend/test/d1_backup_stream_d7142.test.mjs',
    name: "bounded memory: a >600 MiB export, past Node's string limit, under --max-old-space-size=512 (D7142_LARGE=1)",
    reason: 'set D7142_LARGE=1 to write and read a 600+ MiB export' },
  { file: 'frontend/test/runner_executor_isolation_7905.test.mjs',
    name: 'D7905 behaviour: under umask 0077 the candidate UID reads the staged inputs and nothing else of the listener',
    reason: 'needs root, setfacl and setpriv to switch to the candidate UID' },
];
const withMarkers = (markers, fail = false) => tap(fail)
  .replace('1..1\n', `${markers.map((m, i) => `ok ${i + 2} - ${m}\n`).join('')}1..${markers.length + 1}\n`)
  .replace('# tests 1', `# tests ${markers.length + 1}`)
  .replace('# skipped 0', `# skipped ${markers.length}`);
test('D8920: future-clock evidence accepts the frontend opt-in skips only with their exact reason', () => {
  const [large, acl] = FRONTEND_SKIPS.map(s => `${s.name} # SKIP ${s.reason}`);
  const wrangler = 'Stripe webhook fulfilment invariants (MI Pro) # SKIP';
  assert.equal(inspectTap(withMarkers([large])).code, 'complete_green');
  assert.equal(inspectTap(withMarkers([acl])).code, 'complete_green');
  assert.equal(inspectTap(withMarkers([large, acl, wrangler])).code, 'complete_green');
  assert.equal(inspectTap(withMarkers([large, acl], true)).code, 'assertion_failure');
  for (const markers of [
    [`${FRONTEND_SKIPS[0].name} # SKIP`],                                       // bare marker: the reason is part of the match
    [`${FRONTEND_SKIPS[0].name} # SKIP ${FRONTEND_SKIPS[1].reason}`],           // another test's reason
    [`${FRONTEND_SKIPS[0].name} # SKIP ${FRONTEND_SKIPS[0].reason} now`],       // reason with a suffix
    [`${FRONTEND_SKIPS[1].name} # SKIP flaky`],
    [`Stripe webhook fulfilment invariants (MI Pro) # SKIP ${FRONTEND_SKIPS[0].reason}`], // bare-only names stay bare
    [`${FRONTEND_SKIPS[0].name} copy # SKIP ${FRONTEND_SKIPS[0].reason}`],      // a near-name
    [large, large],                                                             // a duplicate marker
    [`unexpected # SKIP ${FRONTEND_SKIPS[0].reason}`],
  ]) assert.equal(inspectTap(withMarkers(markers)).code, 'tests_not_executed', markers.join(' | '));
  // An exact marker on a nested subtest is not a top-level skip: the count no longer matches.
  const nested = tap(false).replace('ok 1 - fixture\n', `    ok 1 - ${large}\n    1..1\nok 1 - fixture\n`).replace('# tests 1', '# tests 2').replace('# skipped 0', '# skipped 1');
  assert.equal(inspectTap(nested).code, 'tests_not_executed');
});
test('D8920: each accepted frontend skip is still declared, with that reason, by its test file', () => {
  for (const { file, name, reason } of FRONTEND_SKIPS) {
    const source = readFileSync(file, 'utf8');
    assert.ok(source.includes(name.replace(/\\/g, '\\\\').replace(/'/g, "\\'")) || source.includes(name), `${file} no longer names "${name}"`);
    assert.ok(source.includes(`'${reason}'`), `${file} no longer skips with "${reason}"`);
  }
});
test('D8920: real Node TAP for the frontend skip markers reads as complete green', () => {
  const dir = mkdtempSync(join(tmpdir(), 's8920-real-skip-'));
  try {
    const file = join(dir, 'fixture.test.mjs');
    writeFileSync(file, `import test from 'node:test';\ntest('ran', () => {});\n${FRONTEND_SKIPS.map(s => `test(${JSON.stringify(s.name)}, { skip: ${JSON.stringify(s.reason)} }, () => {});`).join('\n')}\n`);
    const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
    const child = spawnSync(process.execPath, ['--test', '--test-reporter=tap', file], { encoding: 'utf8', env });
    assert.equal(child.status, 0, child.stdout + child.stderr);
    assert.deepEqual(inspectTap(child.stdout), { state: 'green', code: 'complete_green', tests: 3, failed: 0 });
  } finally { rmSync(dir, { recursive: true }); }
});
test('producer records the actual child exit and digest atomically without swallowing clock verification', () => {
  const dir = mkdtempSync(join(tmpdir(), 's38-fc-'));
  try {
    const env = { ...process.env, RUNNER_TEMP: dir, GITHUB_RUN_ID: '42996752605', GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: sha, FUTURE_CLOCK_DAYS: '7' };
    const result = produce('frontend-1-of-2', env, (cmd, args, options) => { assert.deepEqual(args, ['scripts/test-drift-parts.mjs', 'frontend-1-of-2', '--plan-file', 'suite-plan.json']); writeFileSync(options.stdio[1], tap(true)); renameSync(join(dir, 'future-clock/future-clock.tap'), join(dir, 'future-clock/original.tap')); writeFileSync(join(dir, 'future-clock/future-clock.tap'), tap(false)); return { status: 1 }; });
    assert.equal(result.exitCode, 1); assert.equal(result.sha256, blob('frontend-1-of-2', true).manifest.sha256);
    assert.equal(JSON.parse(readFileSync(join(dir, 'future-clock/manifest.json'))).runId, '42996752605');
    assert.throws(() => produce('worker-1-of-6', { ...env, FUTURE_CLOCK_DAYS: '0' }), /identity/);
  } finally { rmSync(dir, { recursive: true }); }
});
test('trusted report has explicit token, minimal write permissions and fixed detector serialization; producers remain isolated', () => {
  const wf = readFileSync('.github/workflows/github-alerts.yml', 'utf8'), producers = wf.split('  future-clock-part:\n')[1].split('  future-clock:\n')[0], reporter = wf.split('  future-clock:\n')[1];
  assert.doesNotMatch(producers, /issues: write|SLACK_GITHUB_WEBHOOK|GITHUB_TOKEN/);
  assert.match(reporter, /contents: read\n\s+actions: read\n\s+issues: write/); assert.match(reporter, /GITHUB_TOKEN: \$\{\{ github.token \}\}/);
  assert.doesNotMatch(reporter, /cat .*tap|\|\| true/);
  for (const detector of ['main-red', 'queue', 'future-clock']) assert.ok(wf.includes(`group: github-health-${detector}\n`));
  assert.match(readFileSync('.github/workflows/claude-review.yml', 'utf8'), /group: github-health-review-blocked/);
});

test('TAP completeness accepts actual Node output for both green and assertion failure', () => {
  const dir = mkdtempSync(join(tmpdir(), 's38-real-tap-'));
  try {
    const file = join(dir, 'fixture.test.mjs');
    for (const fail of [false, true]) {
      writeFileSync(file, `import test from 'node:test'; import assert from 'node:assert/strict'; test('fixture', () => assert.equal(${fail ? 1 : 2}, 2));`);
      const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
      const child = spawnSync(process.execPath, ['--test', '--test-reporter=tap', file], { encoding: 'utf8', env });
      assert.equal(child.status, fail ? 1 : 0);
      assert.equal(inspectTap(child.stdout).state, fail ? 'failure' : 'green');
    }
  } finally { rmSync(dir, { recursive: true }); }
});

test('a queue response without count or oldest evidence cannot mutate its episode', () => {
  const issue = { number: 7, title: ALERT_KINDS.queue.title, state: 'open', body: '', labels: [], user: { login: 'github-actions[bot]' } };
  for (const queue of [{ workflow_runs: [] }, { total_count: 1, workflow_runs: [] }]) {
    const code = "const {issue, queue} = JSON.parse(process.env.S38_QUEUE_FIXTURE); globalThis.fetch = async (url, init={}) => { if (init.method && init.method !== 'GET') { console.log('UNEXPECTED_MUTATION'); return Response.json(issue); } return Response.json(String(url).includes('/issues?') ? [issue] : queue); };";
    const preload = 'data:text/javascript,' + encodeURIComponent(code);
    const result = spawnSync(process.execPath, ['--import', preload, 'scripts/github-alerts.mjs', 'queue'], { encoding: 'utf8', env: { ...process.env, GITHUB_REPOSITORY: repo, GITHUB_TOKEN: 'fixture', S38_QUEUE_FIXTURE: JSON.stringify({issue, queue}) } });
    assert.equal(result.status, 1); assert.match(result.stderr, /no recovery inferred/); assert.doesNotMatch(result.stdout, /UNEXPECTED_MUTATION/);
  }
});

test('producer refuses a missing planner contract before starting any test child', () => {
  const dir = mkdtempSync(join(tmpdir(), 's38-plan-contract-'));
  try {
    const hook = `import cp from 'node:child_process'; import {syncBuiltinESMExports} from 'node:module'; cp.spawnSync=()=>{console.log('UNEXPECTED_CHILD');return {status:0}};syncBuiltinESMExports();`;
    const result = spawnSync(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(hook), 'scripts/future-clock-producer.mjs', 'frontend-1-of-2'], { encoding: 'utf8', env: { ...process.env, RUNNER_TEMP: dir, GITHUB_RUN_ID: '42996752605', GITHUB_RUN_ATTEMPT: '1', GITHUB_SHA: sha, FUTURE_CLOCK_DAYS: '7' } });
    assert.equal(result.status, 1); assert.doesNotMatch(result.stdout, /UNEXPECTED_CHILD/); assert.match(result.stderr, /producer evidence unavailable/);
  } finally { rmSync(dir, { recursive: true }); }
});

test('complete TAP can prove a failure even when a different test did not execute; partial evidence never recovers', () => {
  const partial = blob(expected[0], true);
  partial.tap = 'TAP version 13\nnot ok 1 - failed\nok 2 - unavailable # SKIP\n1..2\n# tests 2\n# suites 0\n# pass 0\n# fail 1\n# cancelled 0\n# skipped 1\n# todo 0\n# duration_ms 10\n';
  partial.manifest.bytes = Buffer.byteLength(partial.tap); partial.manifest.sha256 = createHash('sha256').update(partial.tap).digest('hex');
  const result = assessFutureClock(evidence([partial, blob(expected[1])])); assert.equal(result.active, true); assert.equal(result.failed, 1); assert.equal(result.complete, false); assert.equal(result.state, 'incomplete');
  for (const exitCode of [-1, 256]) { const invalid = blob(expected[0], true); invalid.manifest.exitCode = exitCode; assert.equal(assessFutureClock(evidence([invalid, blob(expected[1])])).active, null); }
});

test('Actions and health checks share the same main incident and deliver one open and recovery in either order', async () => {
  const run = { id: 45, run_attempt: 2, repository: { full_name: repo }, head_repository: { full_name: repo },
    path: '.github/workflows/ci.yml', event: 'push', head_branch: 'main', status: 'completed', conclusion: 'failure', head_sha: sha };
  const mainFacts = { sha, runUrl: `https://github.com/${repo}/actions/runs/45` };
  for (const issueFirst of [true, false]) {
    const f = fixture(), monitor = f.make();
    const openRepair = () => ensureMainRedIssue({ api: f.api, repository: repo, run, labels: ['bug', 'priority:high', 'workflow-failure'] });
    if (issueFirst) {
      assert.equal(await openRepair(), 1);
      assert.equal(f.sent.length, 0);
      assert.equal(state(f.rows[0]).intents[0].state, 'pending');
    }
    await monitor.apply('main-red', true, mainFacts, runSource(45, 2));
    assert.equal(await openRepair(), 1);
    assert.ok(f.rows[0].labels.includes('bug') && f.rows[0].labels.includes('priority:high'));
    await monitor.apply('main-red', false, { ...mainFacts, sha: 'c'.repeat(40) }, runSource(47));
    assert.equal(f.rows.length, 1); assert.equal(f.rows[0].state, 'closed');
    assert.deepEqual(f.sent.map(s => s.phase), ['open', 'recovery']);
    assert.equal(await openRepair(), null, 'stale callback after recovery cannot reopen closed main episode');
  }
});

test('a unique SHA-bound operator repair keeps its assignment and stays open after the health episode recovers', async () => {
  const title = '[alert] main is red: import guard at ' + sha.slice(0, 10);
  const human = { number: 6381, title, state: 'open', user: { login: 'guillaumelauzier' },
    labels: ['slot:S39', 'state:review', 'priority:urgent'], body: 'Operator repair details' };
  const run = { id: 45, run_attempt: 1, repository: { full_name: repo }, head_repository: { full_name: repo },
    path: '.github/workflows/ci.yml', event: 'push', head_branch: 'main', status: 'completed', conclusion: 'failure', head_sha: sha };
  const mainFacts = { sha, runUrl: `https://github.com/${repo}/actions/runs/45` };
  const f = fixture([human]), monitor = f.make();
  assert.equal(await ensureMainRedIssue({ api: f.api, repository: repo, run, labels: ['slot:S01', 'state:ready', 'priority:high'] }), 6381);
  assert.deepEqual(f.rows[0].labels.sort(), [...human.labels, 'ci', 'observability'].sort());
  assert.equal(f.rows[0].title, title); assert.ok(f.rows[0].body.startsWith(human.body));
  await monitor.apply('main-red', true, mainFacts, runSource(45));
  f.outcome({ state: 'retry', code: 'rate_limited', retryAfterMs: 5000 });
  await monitor.apply('main-red', false, { ...mainFacts, sha: 'c'.repeat(40) }, runSource(46));
  assert.equal(f.rows[0].state, 'open'); assert.equal(state(f.rows[0]).recovered, true);
  f.tick(5000); f.outcome({ state: 'acknowledged', receipt: { transport: 'webhook', status: 200 } });
  await monitor.apply('main-red', false, { ...mainFacts, sha: 'c'.repeat(40) }, runSource(46));
  assert.deepEqual(state(f.rows[0]).intents.map(i => i.state), ['acknowledged', 'acknowledged']);
  assert.deepEqual(f.sent.map(s => s.phase), ['open', 'recovery', 'recovery']);
  assert.equal(await ensureMainRedIssue({ api: f.api, repository: repo, run }), null);
  assert.equal(await ensureMainRedIssue({ api: f.api, repository: repo, run: { ...run, id: 48, head_sha: 'd'.repeat(40) } }), 6382);
  assert.equal(f.rows[1].title, '[alert] main is red'); assert.equal(f.rows[0].state, 'open');
  for (const variant of [
    { title: '[alert] main is red: import guard at ' + 'c'.repeat(10) },
    { user: { login: 'someone-else' } }, { pull_request: {} },
  ]) {
    const other = fixture([{ ...human, ...variant }]);
    assert.equal(await ensureMainRedIssue({ api: other.api, repository: repo, run }), 6382);
    assert.equal(other.rows[0].body, human.body);
  }
  const ambiguous = fixture([human, { ...human, number: 6382 }]);
  assert.equal(await ensureMainRedIssue({ api: ambiguous.api, repository: repo, run }), 6383);
});
