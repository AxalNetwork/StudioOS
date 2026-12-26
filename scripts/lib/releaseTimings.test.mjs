/** D10497 (#10497): a release's intervals are measured apart, and what was not read or did not happen is never a 0. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEPLOY_JOB, NO_PREVIOUS_BUILD_STEP, PUBLISH_STEP, RECORD_JOBS } from './releaseRecord.mjs';
import { INTERVALS, POST_PUBLISH_CHECKS, UNAVAILABLE, distribution, letGoAt, releaseTimings, scheduledSmokeAge, servesPublished } from './releaseTimings.mjs';

// The times GitHub recorded for run 51059171851 (published) and the shape of run 51259394028 (cancelled behind the
// release lock), 2026-12-22, trimmed to the fields that are read. Ids are made up.
const at = (hhmmss) => `2026-12-22T${hhmmss}Z`;
const ms = (hhmmss) => Date.parse(at(hhmmss));
const MIN = 60_000;
const NOW = ms('16:00:00');
const run = { id: 7 };
const step = (name, started, completed, conclusion = 'success') => ({ name, conclusion, started_at: at(started), completed_at: completed && at(completed) });
const job = (name, created, steps, patch = {}) => ({ id: 1, name, run_attempt: 1, status: 'completed', conclusion: 'success', runner_id: 9, created_at: at(created), started_at: at(created),
  completed_at: steps.at(-1)?.completed_at ?? null, steps, ...patch });
const deploy = (patch) => job(DEPLOY_JOB, '12:40:50', [step('Set up job', '13:35:11', '13:35:12'), step(PUBLISH_STEP, '13:38:17', '13:38:36')], { completed_at: at('13:38:41'), ...patch });
const smoke = (patch) => job(RECORD_JOBS.smoke.job, '13:38:42', [step('Set up job', '13:50:25', '13:50:26'), step(RECORD_JOBS.smoke.step, '13:50:37', '13:51:28')], { completed_at: at('13:51:30'), ...patch });
const schema = (patch) => job(RECORD_JOBS.schema.job, '13:38:42', [step('Set up job', '15:43:15', '15:43:16'), step(RECORD_JOBS.schema.step, '15:43:37', '15:44:15')], patch);
const queues = (patch) => job(POST_PUBLISH_CHECKS[2].job, '13:38:42', [step('Set up job', '15:30:05', '15:30:05'), step(POST_PUBLISH_CHECKS[2].step, '15:30:25', '15:30:27')], patch);
const unrun = (status, conclusion, patch = {}) => deploy({ runner_id: 0, steps: [], status, conclusion, completed_at: conclusion && at('13:00:00'), ...patch });
const scheduled = (ended, patch = {}) => ({ event: 'schedule', status: 'completed', conclusion: 'success', updated_at: at(ended), ...patch });
const smokeRuns = [scheduled('12:11:44'), scheduled('06:10:00'), scheduled('15:00:00')];
const timings = (jobs, patch = {}) => releaseTimings({ run, jobs, approvedAt: ms('13:32:11'), smokeRuns, now: NOW, ...patch });

test('the four intervals of a published release are computed separately', () => {
  assert.deepEqual(timings([deploy(), smoke(), schema(), queues()]), {
    publisher: 'finished',
    approvalWait: 51 * MIN + 21_000, // job created 12:40:50, let go 13:32:11
    approvalToRunner: 3 * MIN, // first step 13:35:11
    publishToFirstCheck: 12 * MIN + 1000, // publish ended 13:38:36, smoke check began 13:50:37
    publishToChecksComplete: 12 * MIN + 54_000, // smoke job ended 13:51:30
    scheduledSmokeAge: 86 * MIN + 52_000, // the 12:11:44 smoke, not the later one
  });
  assert.equal(timings([deploy(), smoke(), schema({ steps: [step('Set up job', '13:39:00', '13:39:01'), step(RECORD_JOBS.schema.step, '13:39:36', '13:40:00')] })]).publishToFirstCheck, MIN, 'any post-publish check may be first');
  assert.equal(timings([deploy(), smoke(), queues({ steps: [step('Set up job', '13:39:00', '13:39:01'), step(POST_PUBLISH_CHECKS[2].step, '13:40:36', '13:41:00')] })]).publishToFirstCheck, 2 * MIN, 'the queue consumer check is one');
});

test('a run awaiting approval contributes to the approval wait only', () => {
  const t = timings([unrun('waiting', null)], { approvedAt: null });
  assert.deepEqual(t, { publisher: 'awaiting_approval', approvalWait: NOW - ms('12:40:50'), approvalToRunner: null, publishToFirstCheck: null, publishToChecksComplete: null, scheduledSmokeAge: null });
});

test('a job with no runner has no approval-to-runner time, whatever its own start time says', () => {
  const queued = timings([unrun('queued', null)]);
  assert.deepEqual([queued.publisher, queued.approvalWait, queued.approvalToRunner], ['approved_no_runner', 51 * MIN + 21_000, null], 'the wait has not ended');
  const cancelled = timings([unrun('completed', 'cancelled')]);
  assert.deepEqual([cancelled.publisher, cancelled.approvalToRunner], ['finished', null]);
  assert.equal(distribution([queued, cancelled, timings([deploy(), smoke()])].map((t) => t.approvalToRunner)).n, 1);
});

test('a candidate held behind the release lock waited for no approval, and one with no publisher waited for nothing', () => {
  const none = { publisher: null, approvalWait: null, approvalToRunner: null, publishToFirstCheck: null, publishToChecksComplete: null, scheduledSmokeAge: null };
  assert.deepEqual(timings([unrun('completed', 'cancelled')], { approvedAt: null }), none);
  assert.deepEqual(timings([unrun('completed', 'skipped')]), none);
  assert.deepEqual(timings([]), none);
});

test('the newest attempt is the one measured', () => {
  const later = (hhmmss, patch) => ({ run_attempt: 2, created_at: at(hhmmss), ...patch });
  const again = deploy(later('14:00:00', { steps: [step('Set up job', '14:11:00', '14:11:01'), step(PUBLISH_STEP, '14:12:00', '14:13:00')] }));
  const t = timings([again, smoke(later('14:13:01', { completed_at: at('14:20:00') })), deploy(), smoke()], { approvedAt: ms('14:10:00') });
  assert.deepEqual([t.approvalWait, t.approvalToRunner, t.publishToChecksComplete], [10 * MIN, MIN, 7 * MIN]);
  assert.equal(timings([deploy(), again, smoke()]).publishToChecksComplete, null, 'the first attempt’s smoke does not check the second publish');
});

test('only a runner queue status says the environment let a job go', () => {
  const s = (state, time) => ({ state, created_at: at(time) });
  assert.equal(letGoAt([s('success', '13:38:42'), s('in_progress', '13:35:11'), s('queued', '13:32:11'), s('waiting', '13:24:03')], at('12:40:50')), ms('13:32:11'));
  assert.equal(letGoAt([s('error', '13:00:00')], at('12:40:50')), null, 'cancelled behind the lock is not approved at once');
  assert.equal(letGoAt([s('error', '13:30:00'), s('waiting', '13:24:03')], at('12:40:50')), null, 'cancelled in review is not approved');
  assert.equal(letGoAt([s('in_progress', '12:41:00')], at('12:40:50')), ms('12:40:50'), 'no review was required');
  assert.ok(Number.isNaN(letGoAt(null, at('12:40:50'))));
});

test('what could not be read is unavailable, never 0 and never left out', () => {
  const unread = timings(null);
  assert.deepEqual([unread.publisher, unread.approvalWait, ...INTERVALS.map((key) => unread[key])], ['unknown', ...Array(5).fill(UNAVAILABLE)]);
  const noTime = timings([deploy(), smoke()], { approvedAt: NaN });
  assert.deepEqual([noTime.approvalWait, noTime.approvalToRunner, noTime.publishToFirstCheck], [UNAVAILABLE, UNAVAILABLE, 12 * MIN + 1000]);
  assert.equal(timings([deploy(), smoke()], { approvedAt: null }).approvalToRunner, UNAVAILABLE, 'it ran, so the missing approval is an unread one');
  assert.equal(timings([deploy(), smoke()], { smokeRuns: null }).scheduledSmokeAge, UNAVAILABLE);
  const noEnd = timings([deploy({ steps: [step('Set up job', '13:35:11', '13:35:12'), step(PUBLISH_STEP, '13:38:17', null)] }), smoke()]);
  assert.deepEqual(INTERVALS.slice(1).map((key) => noEnd[key]), Array(3).fill(UNAVAILABLE));
});

test('the required checks are complete when each has run, passed or failed, and not before', () => {
  const complete = (row, extra = []) => timings([deploy(), row, ...extra]).publishToChecksComplete;
  const failed = [step('Set up job', '13:50:25', '13:50:26'), step(RECORD_JOBS.smoke.step, '13:50:37', '13:51:28', 'failure')];
  assert.equal(complete(smoke({ conclusion: 'failure', steps: failed })), 12 * MIN + 54_000);
  assert.equal(complete(smoke({ status: 'in_progress', conclusion: null })), null);
  assert.equal(complete(smoke({ conclusion: 'cancelled' })), null);
  assert.equal(complete(smoke(), [schema({ status: 'queued', conclusion: null })]), 12 * MIN + 54_000, 'the schema check is not a required one');
  const noPrevious = deploy();
  noPrevious.steps.splice(1, 0, step(NO_PREVIOUS_BUILD_STEP, '13:35:49', '13:35:49'));
  assert.equal(timings([noPrevious, smoke()]).publishToChecksComplete, 12 * MIN + 54_000);
  assert.deepEqual([{ status: 'verified' }, { status: 'unavailable', reason: 'previous_build_unavailable' }, { status: 'failed' }, { status: 'unavailable', reason: 'missing' }, undefined].map(servesPublished), [true, true, false, false, false]);
});

test('a check that never ran on a runner, or ran before this publish, is not the first check', () => {
  assert.equal(timings([deploy(), smoke({ runner_id: 0 })]).publishToFirstCheck, null);
  const republished = deploy({ run_attempt: 2, created_at: at('14:00:00'), steps: [step('Set up job', '14:01:00', '14:01:01'), step(PUBLISH_STEP, '14:02:00', '14:03:00')] });
  assert.equal(timings([deploy(), smoke(), republished]).publishToFirstCheck, null, 'the first attempt’s smoke');
  assert.equal(timings([deploy(), smoke(), republished, schema({ run_attempt: 2, created_at: at('14:03:01') })]).publishToFirstCheck, ms('15:43:37') - ms('14:03:00'));
});

test('distributions show p50, p95 and n, and an empty or part-read one is unavailable', () => {
  const samples = Array.from({ length: 20 }, (_, i) => (i + 1) * MIN);
  assert.deepEqual(distribution([...samples, null]), { n: 20, p50: 10 * MIN, p95: 19 * MIN });
  assert.deepEqual(distribution(samples, [50, 90]), { n: 20, p50: 10 * MIN, p90: 18 * MIN });
  assert.deepEqual(distribution([0]), { n: 1, p50: 0, p95: 0 }, 'a measured 0 is a sample');
  for (const empty of [[], [null, null], null, [MIN, UNAVAILABLE], [MIN, NaN]]) assert.equal(distribution(empty), UNAVAILABLE);
});

test('the scheduled smoke’s age counts scheduled runs that finished their check', () => {
  const age = (runs) => scheduledSmokeAge(runs, NOW);
  assert.equal(age(smokeRuns), 60 * MIN);
  assert.equal(age([...smokeRuns, scheduled('15:30:00', { event: 'workflow_dispatch' }), scheduled('15:40:00', { status: 'in_progress', conclusion: null }), scheduled('15:50:00', { conclusion: 'cancelled' })]), 60 * MIN);
  assert.equal(age([scheduled('15:30:00', { conclusion: 'failure' })]), 30 * MIN, 'a failed smoke checked the site');
  for (const none of [[], null, [scheduled('17:00:00')]]) assert.equal(age(none), UNAVAILABLE);
  assert.equal(scheduledSmokeAge(smokeRuns, NaN), UNAVAILABLE);
});

test('the check names are the deploy workflow’s own', () => {
  const yml = readFileSync(new URL('../../.github/workflows/cloudflare-worker-deploy.yml', import.meta.url), 'utf8');
  for (const row of POST_PUBLISH_CHECKS) assert.ok(yml.includes(`\n    name: ${row.job}\n`) && yml.includes(`\n      - name: ${row.step}\n`), row.job);
});
