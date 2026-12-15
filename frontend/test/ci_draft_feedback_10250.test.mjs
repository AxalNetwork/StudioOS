/** D10250 (#10250): a draft gets a diagnostic before another runner; verdict lag measures the actual prerequisite boundary. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { verdictLag, report, requiredContextRows, eligibilityCounts, rulesetContexts, requiredDrift } from '../../scripts/lib/ciScorecard.mjs';
import { REQUIRED } from '../../scripts/lib/requiredChecks.mjs';

const at = minutes => new Date(Date.UTC(2026, 11, 13) + minutes * 60_000).toISOString();
function run(lag, tier = 'draft', event = 'pull_request') {
  return { path: '.github/workflows/ci.yml', event, jobs: [
    { name: 'merge-queue run lookup', conclusion: 'skipped', completed_at: at(0) },
    { name: 'ci / fast', completed_at: at(10) },
    { name: 'suite (rest)', completed_at: at(20) },
    { name: 'landing gate', runner_id: 7, created_at: at(21), started_at: at(20 + lag) },
    { name: `test:drift (${tier === 'draft' ? 'draft fast tier' : 'full suite'})` },
    { name: 'unrelated advisory', completed_at: at(2000) },
  ] };
}

test('lag starts at the last prerequisite, not job creation, and separates event/tier with p95', () => {
  const real = run(1);
  real.jobs[2].completed_at = '2026-12-13T01:31:31Z';
  real.jobs[3].started_at = '2026-12-13T03:02:05Z';
  assert.equal(verdictLag([real])['pull_request / draft'].p50.value, 90 + 34 / 60);
  const values = verdictLag([run(1), run(5), run(100), run(2, 'full'), run(3, 'full', 'push'),
    { ...run(999), priorAttempt: true }, { ...run(999), path: '.github/workflows/other.yml' }]);
  assert.deepEqual(values['pull_request / draft'], { n: 3, p50: { value: 5, n: 3 }, p95: { value: 100, n: 3 }, waiting: 0, oldestWaitingMinutes: null });
  assert.equal(values['pull_request / full'].p95.value, 2);
  assert.equal(values['push / full'].p50.value, 3);
  const incomplete = run(4); incomplete.jobs[1].completed_at = null;
  assert.deepEqual(verdictLag([incomplete]), {}, 'an unsampled prerequisite is not measured as zero');
  const skipped=run(4);for(const j of skipped.jobs.slice(0,3)){j.completed_at=null;j.conclusion='skipped';}
  assert.deepEqual(verdictLag([skipped]), {}, 'all-skipped prerequisites with no timestamps do not throw');
  const backwards = run(-1);
  assert.deepEqual(verdictLag([backwards]), {}, 'inconsistent timestamps are not a negative wait');
  // The suite part was cancelled at minute 22 (later than fast, at 10); the gate got a runner at minute 26.
  const cancelledPart = run(6); cancelledPart.jobs[2] = { ...cancelledPart.jobs[2], conclusion: 'cancelled', completed_at: at(22) };
  assert.equal(verdictLag([cancelledPart])['pull_request / draft'].p50.value, 4, 'a cancelled prerequisite ends at its recorded completion');
  for (const runner_id of [0, null, undefined]) {
    const noRunner = run(3); noRunner.jobs[3] = { ...noRunner.jobs[3], runner_id, conclusion: 'cancelled' };
    assert.deepEqual(verdictLag([noRunner]), {}, `a landing gate with runner id ${runner_id} never started, whatever started_at says`);
    const queued = run(3); queued.jobs[3] = { ...queued.jobs[3], runner_id, started_at: null, status: 'queued' };
    assert.deepEqual(verdictLag([queued], { now: Date.parse(at(50)) })['pull_request / draft'],
      { n: 0, p50: { value: null, n: 0 }, p95: { value: null, n: 0 }, waiting: 1, oldestWaitingMinutes: 30 },
      `a queued landing gate with runner id ${runner_id} is still waiting, counted and aged from its last prerequisite`);
  }
  const noGate = run(3); noGate.jobs.splice(4, 1);
  assert.deepEqual(Object.keys(verdictLag([noGate])), ['pull_request / unknown'], 'an absent gate job leaves the tier unknown, never guessed');
  assert.match(report({ runs: [real], prs: [], start: Date.parse(at(0)), now: Date.parse(at(200)), requests: 0 }), /Landing verdict lag.*pull_request \/ draft: 90\.6/);
});

function driftRun(lag, { draft = false, event = 'pull_request', gate = {} } = {}) {
  const name = draft ? 'test:drift (draft fast tier)' : 'test:drift (full suite)';
  return { path: '.github/workflows/ci.yml', event, jobs: [
    { name: 'merge-queue run lookup', conclusion: 'skipped', completed_at: null },
    { name: 'suite plan', completed_at: at(5) },
    { name: 'capacity route', conclusion: 'skipped', completed_at: null },
    { name: 'ci / fast', completed_at: at(60) },
    { name: 'suite (worker-1-of-6)', completed_at: at(20) },
    { name: 'suite (rest)', completed_at: at(30) },
    { name, runner_id: 9, status: 'completed', started_at: at(30 + lag), ...gate },
    { name: 'landing gate', runner_id: 9, started_at: at(70) },
  ] };
}

test('the required full-suite gate is measured from its own prerequisites, with n and the waiting backlog', () => {
  // #10352 run 49531558183: last suite part 13:16:56Z, test:drift (full suite) runner 14:43:38Z = 86m42s.
  const real = driftRun(0);
  real.jobs[5].completed_at = '2026-12-15T13:16:56Z';
  real.jobs[6].started_at = '2026-12-15T14:43:38Z';
  for (const j of real.jobs.slice(1, 5)) if (j.completed_at) j.completed_at = '2026-12-15T12:40:00Z';
  assert.equal(verdictLag([real], { gate: 'test:drift' })['pull_request / full'].p50.value, 86 + 42 / 60);
  // ci / fast (minute 60) is a landing prerequisite, not one of test:drift's: lag runs from suite (rest) at 30.
  assert.equal(verdictLag([driftRun(2)], { gate: 'test:drift' })['pull_request / full'].p50.value, 2);
  assert.equal(verdictLag([driftRun(2)])['pull_request / full'].p50.value, 10, 'the landing gate keeps ci / fast as a prerequisite');
  const lags = verdictLag([driftRun(1), driftRun(3), driftRun(4, { draft: true }), driftRun(7, { event: 'merge_group' })], { gate: 'test:drift' });
  assert.deepEqual(Object.keys(lags), ['merge_group / full', 'pull_request / draft', 'pull_request / full']);
  assert.equal(lags['pull_request / full'].n, 2);
  assert.equal(lags['pull_request / draft'].p50.value, 4, 'the draft name of the same job is measured under the draft tier');
  const waiting = [driftRun(0, { gate: { runner_id: 0, started_at: null, status: 'queued' } }),
    driftRun(0, { gate: { runner_id: null, started_at: null, status: 'queued' } }), driftRun(5)];
  waiting[1].jobs[5].completed_at = at(90);
  const pending = verdictLag(waiting, { gate: 'test:drift', now: Date.parse(at(150)) })['pull_request / full'];
  assert.deepEqual([pending.n, pending.waiting, pending.oldestWaitingMinutes], [1, 2, 120]);
  assert.equal(verdictLag(waiting, { gate: 'test:drift' })['pull_request / full'].oldestWaitingMinutes, null, 'no clock, no age');
  const cancelled = driftRun(0, { gate: { runner_id: 0, conclusion: 'cancelled', started_at: at(31) } });
  assert.deepEqual(verdictLag([cancelled], { gate: 'test:drift' }), {}, 'a gate cancelled before a runner is no sample and no wait');
  const unfinished = driftRun(0, { gate: { runner_id: 0, started_at: null, status: 'queued' } }); unfinished.jobs[5].completed_at = null;
  assert.deepEqual(verdictLag([unfinished], { gate: 'test:drift' }), {}, 'a gate whose parts still run is not waiting for a runner');
  const noPlan = driftRun(2); noPlan.jobs.splice(1, 1);
  assert.deepEqual(verdictLag([noPlan], { gate: 'test:drift' }), {}, 'an unread prerequisite is no sample');
  assert.throws(() => verdictLag([], { gate: 'visual' }), /Unknown verdict gate/);
  const text = report({ runs: waiting, prs: [], start: Date.parse(at(0)), now: Date.parse(at(150)), requests: 0 });
  assert.match(text, /\| Required full-suite verdict lag[^|]*\| pull_request \/ full: 5\.0 \(n=1\) \/ 5\.0 \(n=1\); waiting with no runner 2, oldest 120\.0 \|/);
});

const sha = c => c.repeat(40);
const reported = (event, head, file, jobs, extra = {}) => ({ event, head_sha: head, path: `.github/workflows/${file}`, created_at: at(extra.minute || 0), jobs, ...extra });
const allGreen = (event, head, overrides = {}) => {
  const byFile = new Map();
  for (const [context, file] of Object.entries(REQUIRED)) {
    if (!byFile.has(file)) byFile.set(file, []);
    if (overrides[context] !== 'drop') byFile.get(file).push({ name: overrides[context]?.name || context, status: 'completed', conclusion: 'success', ...(overrides[context] || {}) });
  }
  return [...byFile].map(([file, jobs]) => reported(event, head, file, jobs));
};

test('each head SHA gets a required-context row, and only seven successes make it eligible', () => {
  const runs = [
    ...allGreen('merge_group', sha('a')),
    ...allGreen('pull_request', sha('b'), { 'test:drift (full suite)': { name: 'test:drift (draft fast tier)' } }),
    ...allGreen('pull_request', sha('c'), { scan: { conclusion: 'skipped' }, 'worker (typecheck)': { conclusion: null, status: 'in_progress' } }),
    ...allGreen('pull_request', sha('d')).filter(r => r.path !== '.github/workflows/dependency-review.yml'),
    ...allGreen('merge_group', sha('e'), { 'frontend (build)': { conclusion: 'failure' } }),
  ];
  // The collector appends a prior attempt with the run's own created_at; listed first, it must still not decide.
  runs.unshift({ ...runs.find(r => r.head_sha === sha('e') && r.path.endsWith('ci.yml')), priorAttempt: true, jobs: [] });
  const rows = requiredContextRows(runs);
  const of = h => rows.find(r => r.headSha === h);
  assert.equal(rows.length, 5);
  assert.equal(of(sha('a')).eligible, true);
  assert.deepEqual(Object.keys(of(sha('a')).states), Object.keys(REQUIRED));
  assert.equal(of(sha('b')).states['test:drift (full suite)'], 'absent', 'a draft run publishes another context, so the required one is absent');
  assert.equal(of(sha('b')).eligible, false);
  assert.equal(of(sha('c')).states.scan, 'skipped');
  assert.equal(of(sha('c')).states['worker (typecheck)'], 'pending');
  assert.equal(of(sha('d')).states['Dependency Review'], 'unsampled', 'a workflow with no run read is unsampled, never a pass');
  assert.equal(of(sha('e')).states['frontend (build)'], 'failure');
  const noJobs = requiredContextRows([{ ...reported('merge_group', sha('f'), 'ci.yml', undefined), jobs: undefined }]);
  assert.equal(noJobs[0].states['worker (typecheck)'], 'unsampled', 'a run whose jobs were not read is unsampled');
  // A rerun after a failure: the latest run of the workflow at that SHA decides.
  const retried = [...allGreen('merge_group', sha('9'), { 'frontend (build)': { conclusion: 'failure' } }),
    reported('merge_group', sha('9'), 'ci.yml', Object.entries(REQUIRED).filter(([, f]) => f === 'ci.yml').map(([name]) => ({ name, status: 'completed', conclusion: 'success' })), { minute: 5 })];
  assert.equal(requiredContextRows(retried)[0].eligible, true);
  const counts = eligibilityCounts(rows);
  assert.deepEqual(counts.pull_request, { n: 3, eligible: 0, failure: 0, cancelled: 0, skipped: 1, pending: 1, absent: 1, unsampled: 1 });
  assert.deepEqual(counts.merge_group, { n: 2, eligible: 1, failure: 1, cancelled: 0, skipped: 0, pending: 0, absent: 0, unsampled: 0 });
  assert.equal(requiredContextRows([reported('push', sha('a'), 'ci.yml', [])]).length, 0, 'push runs carry no required context row');
});

test('the ruleset contexts are read and compared with requiredChecks.mjs', () => {
  const rules = [{ type: 'merge_queue', parameters: {} }, { type: 'required_status_checks', parameters: {
    required_status_checks: Object.keys(REQUIRED).map(context => ({ context, integration_id: 15368 })) } }];
  assert.deepEqual(rulesetContexts(rules), Object.keys(REQUIRED).sort());
  assert.equal(rulesetContexts(null), null);
  assert.equal(rulesetContexts([{ type: 'merge_queue' }]), null, 'no required_status_checks rule is unread, not zero contexts');
  assert.deepEqual(requiredDrift(rulesetContexts(rules)), { missing: [], extra: [] });
  assert.deepEqual(requiredDrift(['scan', 'new check']), { missing: ['new check'], extra: Object.keys(REQUIRED).filter(n => n !== 'scan') });
  assert.equal(requiredDrift(null), null);
  const runs = allGreen('merge_group', sha('a'));
  const base = { runs, prs: [], start: Date.parse(at(0)), now: Date.parse(at(60)), requests: 0 };
  assert.match(report(base), /\| Required contexts per head SHA[^|]*\| pull_request: eligible 0 of 0<br>merge_group: eligible 1 of 1<br>Ruleset: unread, contexts from requiredChecks\.mjs \|/);
  assert.match(report({ ...base, contexts: rulesetContexts(rules) }), /Ruleset: matches requiredChecks\.mjs/);
  assert.match(report({ ...base, contexts: ['scan', 'new check'] }), /Ruleset: differs from requiredChecks\.mjs; not in the map: new check; not in the ruleset: test:drift/);
  const absent = report({ ...base, contexts: ['scan', 'new check'] });
  assert.match(absent, /merge_group: eligible 0 of 1, unsampled 1/, 'a ruleset context with no known workflow is unsampled');
});

const workflow = parse(readFileSync('.github/workflows/ci.yml', 'utf8'));
test('diagnostic always runs last on draft PRs, without changing permissions or required gates', () => {
  const suite = workflow.jobs.suite;
  const step = suite.steps.at(-1);
  assert.equal(step.name, 'Report draft suite result (D10250)');
  assert.match(step.if, /always\(\)/);
  assert.match(step.if, /github\.event_name == 'pull_request'/);
  assert.match(step.if, /github\.event\.pull_request\.draft/);
  assert.match(step.run, /GITHUB_STEP_SUMMARY/);
  assert.match(step.run, /::notice/);
  assert.equal(step.env.SUITE_RESULT, '${{ job.status }}');
  assert.deepEqual(suite.permissions, { contents: 'read', actions: 'write', checks: 'read' });
  assert.deepEqual(workflow.jobs.landing.needs, ['verified', 'fast', 'suite']);
  assert.equal(workflow.jobs.landing.if, 'always()');
  assert.match(workflow.jobs.gate.name, /test:drift/);
});

test('success, failure and cancellation are reported without failing or hiding the result', () => {
  const dir = mkdtempSync(join(tmpdir(), 'draft-feedback-10250-'));
  try {
    for (const result of ['success', 'failure', 'cancelled']) {
      const summary = join(dir, result);
      const out = spawnSync('bash', ['-e', '-c', workflow.jobs.suite.steps.at(-1).run], {
        encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: summary, SUITE_PART: 'rest', SUITE_RESULT: result },
      });
      assert.equal(out.status, 0, out.stderr);
      assert.match(out.stdout, new RegExp(`::notice.*rest: ${result}`));
      assert.match(readFileSync(summary, 'utf8'), new RegExp(`\\*\\*${result}\\*\\*`));
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
