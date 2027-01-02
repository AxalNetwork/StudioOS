/**
 * #10486 (D10486): the publisher's own identity check. A fake clock and fake hosts: no network.
 *   node --test scripts/lib/releaseCriticalProbe.test.mjs
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  EXIT_CODES, PROBE_BUDGET_MS, PROBE_HOSTS, PROBE_INTERVAL_MS, REQUEST_TIMEOUT_MS, START_OBJECTIVE_MS,
  overallOutcome, probeSummary, readAnswer, runProbe,
} from './releaseCriticalProbe.mjs';

const GOOD = 'a'.repeat(40);
const OLD = 'b'.repeat(40);
const VID = '11111111-2222-3333-4444-555555555555';
const VID2 = '99999999-2222-3333-4444-555555555555';
const [APEX, APP] = PROBE_HOSTS;
const PUBLISHED = Date.UTC(2026, 11, 22, 12, 0, 0);
const serves = (sha, version_id = VID) => ({ status: 200, body: JSON.stringify({ sha, version_id, built_at: null, missing: [] }) });
const silent = { error: 'connect timeout' };

/** Each host's answers in turn; the last one repeats. The clock moves only in `sleep`, and `started` ms after publication. */
async function probe(script, options = {}) {
  let clock = PUBLISHED + 20_000;
  const asked = { [APEX]: 0, [APP]: 0 };
  const result = await runProbe({
    expectedSha: GOOD, expectedVersionId: VID, publishedAt: PUBLISHED,
    now: () => clock, sleep: async (ms) => { clock += ms; },
    request: async (host) => {
      const answers = script[host];
      const answer = answers[Math.min(asked[host]++, answers.length - 1)];
      if (answer instanceof Error) throw answer;
      return answer;
    },
    ...options,
  });
  return { result, asked, by: Object.fromEntries(result.hosts.map((h) => [h.host, h.outcome])) };
}

test('both hosts serve the commit: verified in one round, with its times from publication', async () => {
  const { result, asked } = await probe({ [APEX]: [serves(GOOD)], [APP]: [serves(GOOD)] });
  assert.equal(result.outcome, 'verified');
  assert.deepEqual(asked, { [APEX]: 1, [APP]: 1 }, 'a healthy release waits for nothing');
  assert.deepEqual([result.published_at, result.started_at, result.finished_at], ['2026-12-22T12:00:00.000Z', '2026-12-22T12:00:20.000Z', '2026-12-22T12:00:20.000Z']);
  assert.deepEqual([result.started_after_publish_ms, result.finished_after_publish_ms], [20_000, 20_000]);
  assert.deepEqual(result.objectives, { started_in_time: true, finished_in_time: true });
  assert.deepEqual(result.warnings, []);
});

test('stale, then correct inside the budget: verified', async () => {
  const { result } = await probe({ [APEX]: [serves(OLD), serves(OLD), serves(GOOD)], [APP]: [serves(OLD), serves(GOOD)] });
  assert.equal(result.outcome, 'verified');
  assert.equal(result.rounds, 3);
  assert.equal(result.finished_after_publish_ms, 20_000 + 2 * PROBE_INTERVAL_MS);
});

test('a host that goes back to the old commit is not verified: both must be right in the same round', async () => {
  const { result, by } = await probe({ [APEX]: [serves(GOOD), serves(OLD)], [APP]: [serves(OLD), serves(GOOD)] });
  assert.equal(result.outcome, 'failed');
  assert.deepEqual(by, { [APEX]: 'failed', [APP]: 'verified' });
});

test('stale past the budget: failed on both, inside the budget and not after it', async () => {
  const { result, by } = await probe({ [APEX]: [serves(OLD)], [APP]: [serves(OLD)] });
  assert.deepEqual(by, { [APEX]: 'failed', [APP]: 'failed' });
  assert.equal(result.outcome, 'failed');
  assert.match(result.hosts[0].reason, /served sha bbbbbbbbbbbb is not the deployed sha aaaaaaaaaaaa/);
  const took = result.finished_after_publish_ms - result.started_after_publish_ms;
  assert.ok(took + REQUEST_TIMEOUT_MS <= PROBE_BUDGET_MS && took > PROBE_BUDGET_MS - 3 * PROBE_INTERVAL_MS, `took ${took} ms`);
  assert.equal(result.objectives.finished_in_time, true);
});

test('split hosts: failed, and it names the one that is wrong', async () => {
  const { result, by } = await probe({ [APEX]: [serves(GOOD)], [APP]: [serves(OLD)] });
  assert.equal(result.outcome, 'failed');
  assert.deepEqual(by, { [APEX]: 'verified', [APP]: 'failed' });
});

test('an unreachable host is unavailable, never verified and never failed', async () => {
  for (const [label, answer] of [['no response', silent], ['a request that throws', new Error('getaddrinfo ENOTFOUND')], ['a 503', { status: 503, body: 'down' }],
    ['a 503 that still carries the commit', { ...serves(GOOD), status: 503 }],
    ['a page that is not JSON', { status: 200, body: '<!doctype html>' }], ['nothing at all', undefined]]) {
    const { result, by } = await probe({ [APEX]: [serves(GOOD)], [APP]: [answer] });
    assert.deepEqual(by, { [APEX]: 'verified', [APP]: 'unavailable' }, label);
    assert.equal(result.outcome, 'unavailable', label);
    assert.ok(result.hosts[1].reason, `${label}: says why`);
    assert.ok(result.started_at && result.finished_at, `${label}: still records its times`);
  }
});

test('the last identity a host gave decides when it then goes quiet', async () => {
  const wrong = await probe({ [APEX]: [serves(OLD), silent], [APP]: [serves(GOOD)] });
  assert.equal(wrong.by[APEX], 'failed', 'a wrong commit is not forgotten because the host stopped answering');
  const right = await probe({ [APEX]: [serves(GOOD), silent], [APP]: [serves(OLD), serves(OLD)] });
  assert.equal(right.by[APEX], 'unavailable', 'a right commit does not cover for a host that is down now');
  const back = await probe({ [APEX]: [silent, serves(GOOD)], [APP]: [serves(GOOD)] });
  assert.equal(back.result.outcome, 'verified');
});

test('a build that carries no commit is a wrong answer, not silence', () => {
  assert.equal(readAnswer(serves(null), GOOD).outcome, 'failed');
});

test('overall: any wrong commit is failed, else any silence is unavailable; no host is not a pass', () => {
  assert.equal(overallOutcome(['verified', 'verified']), 'verified');
  assert.equal(overallOutcome(['failed', 'unavailable']), 'failed');
  assert.equal(overallOutcome(['verified', 'unavailable']), 'unavailable');
  assert.equal(overallOutcome([]), 'unavailable');
});

test('D10405 question 4: a missing or different version id warns and changes no outcome', async () => {
  const { result } = await probe({ [APEX]: [serves(GOOD, null)], [APP]: [serves(GOOD, VID2)] });
  assert.equal(result.outcome, 'verified');
  assert.deepEqual(result.warnings, [`${APEX}: no Worker version id in the answer`, `${APP}: Worker version ${VID2}, published ${VID}`]);
  assert.equal((await probe({ [APEX]: [serves(GOOD, VID2)], [APP]: [serves(GOOD, VID2)] }, { expectedVersionId: null })).result.warnings.length, 0, 'with no published id known there is nothing to compare');
});

test('an unknown publication time is null, never a pass or a zero', async () => {
  const { result } = await probe({ [APEX]: [serves(GOOD)], [APP]: [serves(GOOD)] }, { publishedAt: null });
  assert.deepEqual([result.published_at, result.started_after_publish_ms, result.finished_after_publish_ms, result.objectives.started_in_time], [null, null, null, null]);
  assert.match(probeSummary(result), /Started not recorded after publication/);
});

test('a start after the objective is recorded as late', async () => {
  const { result } = await probe({ [APEX]: [serves(GOOD)], [APP]: [serves(GOOD)] }, { publishedAt: PUBLISHED - START_OBJECTIVE_MS });
  assert.equal(result.objectives.started_in_time, false);
});

test('the adopted numbers are D10405\'s, and each outcome has its own exit code', () => {
  assert.deepEqual([START_OBJECTIVE_MS, PROBE_BUDGET_MS], [5 * 60_000, 10 * 60_000]);
  assert.equal(new Set(Object.values(EXIT_CODES)).size, 3);
  assert.equal(EXIT_CODES.verified, 0);
});

test('the summary names the outcome, both hosts and the reason, and a table cell cannot be broken', async () => {
  const { result } = await probe({ [APEX]: [serves(GOOD)], [APP]: [{ error: 'a | b\nc' }] });
  const text = probeSummary(result);
  assert.match(text, /Critical release probe: unavailable/);
  assert.ok(text.includes(`| ${APP} | unavailable | not read | not read | a b c |`), text);
});

test('the script refuses to run without a commit, before any request', () => {
  const run = spawnSync(process.execPath, ['scripts/release-critical-probe.mjs', '/nonexistent'], { env: { ...process.env, GITHUB_SHA: '' }, encoding: 'utf8' });
  assert.equal(run.status, 3);
  assert.match(run.stderr, /usage/);
});

/** Loaded before the command: both hosts become the local server, its clock runs 1,000 times faster and the wait between rounds is short. */
const LOCAL = `const { fetch, setTimeout: wait } = globalThis, limit = AbortSignal.timeout.bind(AbortSignal), clock = Date.now, zero = clock();
globalThis.fetch = (url, init) => fetch(process.env.PROBE_TEST_ORIGIN + new URL(url).pathname, init);
globalThis.setTimeout = (done, ms, ...rest) => wait(done, ms === ${PROBE_INTERVAL_MS} ? 10 : ms, ...rest);
AbortSignal.timeout = (ms) => limit(ms / 50);
Date.now = () => zero + (clock() - zero) * 1000;`;

test('the command itself: its exit code, and it follows no redirect and waits for no silent host', async (t) => {
  const json = (res, sha) => { res.setHeader('content-type', 'application/json'); res.end(serves(sha).body); };
  const cases = [
    ['the right commit', 0, (req, res) => json(res, GOOD)],
    ['a wrong commit', 1, (req, res) => json(res, OLD)],
    ['a redirect to a page with the right commit', 2, (req, res) => (req.url === '/moved' ? json(res, GOOD) : res.writeHead(302, { location: '/moved' }).end())],
    ['a host that never answers', 2, () => {}],
  ];
  for (const [label, code, answer] of cases) {
    const server = createServer(answer);
    await new Promise((up) => { server.listen(0, '127.0.0.1', up); });
    const dir = mkdtempSync(join(tmpdir(), 'release-probe-'));
    t.after(() => { rmSync(dir, { recursive: true, force: true }); });
    try {
      const child = spawn(process.execPath, ['--import', `data:text/javascript,${encodeURIComponent(LOCAL)}`, 'scripts/release-critical-probe.mjs', dir], {
        env: { ...process.env, GITHUB_SHA: GOOD, GITHUB_STEP_SUMMARY: '', PROBE_TEST_ORIGIN: `http://127.0.0.1:${server.address().port}` }, stdio: 'ignore', timeout: 20_000 });
      const status = await new Promise((done) => { child.on('exit', done); });
      assert.equal(status, code, label);
      assert.equal(EXIT_CODES[JSON.parse(readFileSync(join(dir, 'critical-probe.json'), 'utf8')).outcome], code, `${label}: the evidence file agrees`);
    } finally { server.closeAllConnections(); server.close(); }
  }
});

// ── The workflow lines the owner lands (T2). Checked on the live file with them added; once landed, on the live file. ──

const STEP = `      # D10486: before this job gives up the release lock, both hosts answer and serve this commit.
      # It reports and never fails the job: a failed deploy job would skip spa-smoke and the rollback decision.
      - name: Check both hosts serve this commit
        id: critical_probe
        if: steps.publish.outcome == 'success'
        continue-on-error: true
        timeout-minutes: 12
        run: node scripts/release-critical-probe.mjs "$RUNNER_TEMP/release-evidence" cloudflare-worker/deploy.log

`;
const AFTER_PUBLISH = '      # D1364 (#3591): stamp the build that just shipped';
function proposed() {
  const live = readFileSync('.github/workflows/cloudflare-worker-deploy.yml', 'utf8');
  if (live.includes('scripts/release-critical-probe.mjs')) return live;
  assert.equal(live.split(AFTER_PUBLISH).length, 2, 'the place for the step is still there, once');
  return live.replace(AFTER_PUBLISH, `${STEP}${AFTER_PUBLISH}`).replace('    timeout-minutes: 52\n', '    timeout-minutes: 64\n');
}

test('workflow: the probe follows the publish step in the job that holds the release lock, and cannot stop the asset save', () => {
  const wf = proposed();
  const job = wf.slice(wf.indexOf('\n  deploy:\n'), wf.indexOf('\n  spa-smoke:\n'));
  assert.match(job, /concurrency:\n\s+group: studioos-production-release/);
  const steps = job.split(/\n {6}- (?=name:|uses:)/).slice(1);
  const at = (name) => { const i = steps.findIndex((s) => s.startsWith(`name: ${name}\n`)); assert.ok(i >= 0, name); return i; };
  const probeAt = at('Check both hosts serve this commit');
  assert.equal(probeAt, at('Deploy to Cloudflare Worker') + 1, 'directly after publication');
  const step = steps[probeAt];
  assert.match(step, /\n {8}if: steps\.publish\.outcome == 'success'\n/);
  assert.match(step, /\n {8}continue-on-error: true\n/, 'a failed probe leaves the job, and so spa-smoke and the rollback decision, running');
  assert.doesNotMatch(step, /secrets\.|API_TOKEN/, 'the probe holds no credential');
  assert.ok(at('Record successful asset deployment') > probeAt && at('Retain release evidence on success or failure') > probeAt);
  assert.match(steps[at('Save the deployed assets for the next deploy')], /if: always\(\) && steps\.publish\.outcome == 'success'/);
  const stepLimit = Number(step.match(/timeout-minutes: (\d+)/)[1]);
  assert.ok(stepLimit * 60_000 > PROBE_BUDGET_MS, 'the step outlives its own budget, so its result is always written');
  assert.ok(Number(job.match(/\n {4}timeout-minutes: (\d+)\n/)[1]) >= 52 + stepLimit, 'the job allows for the probe on top of the release and the rollback wait');
});
