// D10495 (#10495): approval wait and runner wait reported apart; one alert for an approved deploy job with no runner.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEPLOY_JOB } from './releaseLockPeers.mjs';
import { ALERT_TITLE, NO_RUNNER_ALERT_MS, alertActive, alertBody, approvalTime, hasExecuted, publisherWait } from './publisherWait.mjs';

const T0 = Date.parse('2026-12-15T10:15:39Z');
const at = (min) => new Date(T0 + min * 60_000).toISOString();
const MIN = 60_000;

// Shapes recorded from the deploy workflow's jobs API on 2026-12-15 (ids replaced): a deploy job
// GitHub has created but no runner has taken has `runner_id: null`, no steps, and a `started_at`
// equal to its `created_at`.
const queuedJob = (over = {}) => ({ id: 11, name: DEPLOY_JOB, status: 'pending', conclusion: null, run_attempt: 1,
  runner_id: null, created_at: at(0), started_at: at(0), completed_at: null, steps: [], ...over });
const runningJob = (over = {}) => queuedJob({ status: 'in_progress', runner_id: 1000559035,
  steps: [{ name: 'Set up job', status: 'completed', started_at: at(50), completed_at: at(50) }], ...over });
const run = (id = 7001) => ({ id });

test('an approved job with runner id 0 and no steps is approved_no_runner, waits, and alerts past the threshold', () => {
  for (const job of [queuedJob(), queuedJob({ runner_id: 0 }), queuedJob({ status: 'in_progress', runner_id: 0 }), queuedJob({ status: 'queued', runner_id: 0, steps: [{ name: 'Set up job', started_at: null }] })]) {
    const r = publisherWait({ run: run(), jobs: [job], approvedAt: T0 + 5 * MIN, peerRuns: [], now: T0 + 45 * MIN });
    assert.equal(r.state, 'approved_no_runner', JSON.stringify(job));
    assert.equal(r.approvalWaitMs, 5 * MIN);
    assert.equal(r.runnerWaitMs, 40 * MIN);
    assert.equal(r.alert, true, 'past the threshold');
  }
  const early = publisherWait({ run: run(), jobs: [queuedJob()], approvedAt: T0, peerRuns: [], now: T0 + NO_RUNNER_ALERT_MS });
  assert.equal(early.state, 'approved_no_runner');
  assert.equal(early.alert, false, 'at the threshold, not past it');
  assert.equal(hasExecuted(queuedJob({ runner_id: 0, steps: runningJob().steps })), false, 'runner id 0 never counts as execution');
  assert.equal(hasExecuted(queuedJob({ runner_id: 5 })), false, 'no steps never counts as execution');
});

test('a job awaiting review yields approval wait only and no alert', () => {
  const r = publisherWait({ run: run(), jobs: [queuedJob({ status: 'waiting' })], approvedAt: null, peerRuns: [], now: T0 + 90 * MIN });
  assert.deepEqual({ s: r.state, a: r.approvalWaitMs, w: r.runnerWaitMs, alert: r.alert }, { s: 'awaiting_approval', a: 90 * MIN, w: null, alert: false });
});

test('a job whose recorded start predates its approval is measured from the approval', () => {
  // started_at = created_at = T0; approved at T0+20; first step at T0+50.
  const r = publisherWait({ run: run(), jobs: [runningJob()], approvedAt: T0 + 20 * MIN, peerRuns: [], now: T0 + 60 * MIN });
  assert.equal(r.state, 'running');
  assert.equal(r.approvalWaitMs, 20 * MIN);
  assert.equal(r.runnerWaitMs, 30 * MIN, 'from the approval, not from started_at');
  const stuck = publisherWait({ run: run(), jobs: [queuedJob()], approvedAt: T0 + 20 * MIN, peerRuns: [], now: T0 + 60 * MIN });
  assert.equal(stuck.runnerWaitMs, 40 * MIN);
  const done = publisherWait({ run: run(), jobs: [runningJob({ status: 'completed', conclusion: 'success' })], approvedAt: T0 + 20 * MIN, peerRuns: [], now: T0 + 90 * MIN });
  assert.deepEqual([done.state, done.runnerWaitMs, done.alert], ['finished', 30 * MIN, false]);
});

test('an unreadable run, jobs or approval time is unknown with null waits, never 0', () => {
  const cases = {
    'no run id': { run: {}, jobs: [queuedJob()], approvedAt: T0 },
    'jobs unreadable': { run: run(), jobs: null, approvedAt: T0 },
    'approval unreadable': { run: run(), jobs: [queuedJob()], approvedAt: NaN },
    'approval missing': { run: run(), jobs: [queuedJob()], approvedAt: null },
    'no creation time': { run: run(), jobs: [queuedJob({ created_at: null })], approvedAt: T0 },
    'odd status': { run: run(), jobs: [queuedJob({ status: 'mystery' })], approvedAt: T0 },
  };
  for (const [name, input] of Object.entries(cases)) {
    const r = publisherWait({ ...input, peerRuns: [], now: T0 + 120 * MIN });
    assert.equal(r.state, 'unknown', name);
    assert.equal(r.approvalWaitMs, null, name);
    assert.equal(r.runnerWaitMs, null, name);
    assert.equal(r.alert, false, name);
  }
  assert.equal(alertActive([publisherWait({ run: run(), jobs: null, approvedAt: T0, peerRuns: [], now: T0 })]), null, 'unknown leaves the issue as it is');
  assert.equal(alertActive(null), null);
});

test('a second run in progress in the release group is named as the lock holder', () => {
  const holder = { id: 6999, jobs: [{ id: 3, name: DEPLOY_JOB, status: 'in_progress' }] };
  const idle = { id: 6998, jobs: [{ id: 4, name: DEPLOY_JOB, status: 'pending' }] };
  const self = { id: 7001, jobs: [{ id: 11, name: DEPLOY_JOB, status: 'in_progress' }] };
  const r = publisherWait({ run: run(), jobs: [queuedJob()], approvedAt: T0, peerRuns: [self, idle, holder], now: T0 + 40 * MIN });
  assert.equal(r.lockHolder, 6999);
  assert.equal(publisherWait({ run: run(), jobs: [queuedJob()], approvedAt: T0, peerRuns: [self, idle], now: T0 }).lockHolder, null);
  const unread = publisherWait({ run: run(), jobs: [queuedJob()], approvedAt: T0, peerRuns: null, now: T0 });
  assert.deepEqual([unread.lockHolder, unread.lockRead], [null, false]);
});

test('the newest attempt of the deploy job is the one measured', () => {
  const old = runningJob({ id: 10, run_attempt: 1, status: 'completed', conclusion: 'failure' });
  const retry = queuedJob({ id: 12, run_attempt: 2 });
  const r = publisherWait({ run: run(), jobs: [retry, old], approvedAt: T0, peerRuns: [], now: T0 + 40 * MIN });
  assert.equal(r.state, 'approved_no_runner');
  assert.equal(publisherWait({ run: run(), jobs: [{ id: 1, name: 'Verify the exact main candidate', status: 'in_progress' }], approvedAt: T0, peerRuns: [], now: T0 }).why, 'the run has no deploy job yet');
});

test('approval time comes from the deployment status history', () => {
  const created = at(0);
  assert.equal(approvalTime([{ state: 'waiting', created_at: at(0) }, { state: 'queued', created_at: at(12) }, { state: 'in_progress', created_at: at(40) }], created), T0 + 12 * MIN);
  assert.equal(approvalTime([{ state: 'in_progress', created_at: at(40) }, { state: 'queued', created_at: at(12) }, { state: 'waiting', created_at: at(0) }], created), T0 + 12 * MIN, 'newest-first order');
  assert.equal(approvalTime([{ state: 'waiting', created_at: at(0) }], created), null, 'still waiting');
  assert.equal(approvalTime([{ state: 'error', created_at: at(0) }], created), T0, 'no review required: the deployment itself');
  assert.equal(approvalTime([], created), T0);
  assert.ok(Number.isNaN(approvalTime(null, created)));
  assert.ok(Number.isNaN(approvalTime([{ state: 'queued', created_at: 'garbage' }], created)));
});

test('the alert body says what was measured and not to re-approve, and names no person', () => {
  const holder = { id: 6999, jobs: [{ id: 3, name: DEPLOY_JOB, status: 'in_progress' }] };
  const r = publisherWait({ run: run(), jobs: [queuedJob({ actor: { login: 'someone-approving' } })], approvedAt: T0 + 5 * MIN, peerRuns: [holder], now: T0 + 50 * MIN });
  const body = alertBody([r], { now: T0 + 50 * MIN, runUrl: 'https://github.com/o/r/actions/runs/1' });
  assert.match(body, /Do not approve again, do not re-run and do not dispatch another release/);
  assert.match(body, /Run 7001: waited 5 min for approval, then 45 min for a runner/);
  assert.match(body, /Run 6999 holds the release lock/);
  assert.doesNotMatch(body, /someone-approving|@\w/);
  assert.equal(ALERT_TITLE, '[alert] approved production release has no runner');
});

test('the alert is active on any alerting run, off when every run is read and none alerts', () => {
  const a = publisherWait({ run: run(), jobs: [queuedJob()], approvedAt: T0, peerRuns: [], now: T0 + 40 * MIN });
  const ok = publisherWait({ run: run(7002), jobs: [runningJob()], approvedAt: T0, peerRuns: [], now: T0 + 60 * MIN });
  const none = publisherWait({ run: run(7003), jobs: [], approvedAt: T0, peerRuns: [], now: T0 });
  assert.equal(alertActive([ok, a]), true);
  assert.equal(alertActive([ok, none]), false, 'a run with no deploy job yet does not hold the alert open');
  assert.equal(alertActive([]), false);
});
