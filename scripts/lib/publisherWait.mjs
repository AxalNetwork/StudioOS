// D10495 (#10495): how long the production deploy job waited for approval, then for a runner, and which run held the release lock meanwhile; one alert when an approved job has had no runner too long. Pure.
//
// A deploy job that is approved but has no runner looks, in the run list, like
// one that is running. The natural reactions (approve again, re-run, dispatch
// another release) start more candidates and fix nothing, so this module
// tells the two apart and the alert says to wait or free runner capacity.
//
// Execution is a runner id above 0 and a first step with a start time. A job's
// own `started_at` is not: GitHub sets it when the job is created, before it is
// approved or picked up. Every wait is measured from the approval, never from
// that earlier start. Anything that could not be read is `unknown` with null
// waits, never 0.

import { DEPLOY_JOB, deployRunning, peers } from './releaseLockPeers.mjs';

/** An approved job with no runner for longer than this opens the alert. */
export const NO_RUNNER_ALERT_MS = 30 * 60_000;
export const ALERT_TITLE = '[alert] approved production release has no runner';
export const STATES = Object.freeze(['awaiting_approval', 'approved_no_runner', 'running', 'finished', 'unknown']);

const ms = (iso) => (typeof iso === 'string' && iso ? Date.parse(iso) : NaN);
const UNFINISHED = new Set(['queued', 'pending', 'requested', 'in_progress']);

/**
 * When the production environment let this run's deploy job go, from the
 * deployment's status history (newest first or oldest first, either).
 * - a `waiting` status followed by another status: that next status's time;
 * - still `waiting` last: null (not approved yet);
 * - no `waiting` status at all: the deployment's own creation (no review was required);
 * - unreadable (not an array, a bad time): NaN.
 * @param statuses [{ state, created_at }]
 * @param deploymentCreatedAt ISO time of the deployment
 */
export function approvalTime(statuses, deploymentCreatedAt) {
  if (!Array.isArray(statuses)) return NaN;
  const sorted = statuses.map((s) => ({ state: s?.state, at: ms(s?.created_at) }));
  if (sorted.some((s) => !Number.isFinite(s.at) || typeof s.state !== 'string')) return NaN;
  sorted.sort((a, b) => a.at - b.at);
  let lastWaiting = -1;
  sorted.forEach((s, i) => { if (s.state === 'waiting') lastWaiting = i; });
  if (lastWaiting === -1) return ms(deploymentCreatedAt);
  return lastWaiting === sorted.length - 1 ? null : sorted[lastWaiting + 1].at;
}

/** The deploy job of the newest attempt, or null. */
function deployJob(jobs) {
  const mine = jobs.filter((j) => j?.name === DEPLOY_JOB);
  if (!mine.length) return null;
  return mine.reduce((a, b) => ((Number(b.run_attempt) || 0) >= (Number(a.run_attempt) || 0) ? b : a));
}

/** A runner picked the job up and ran its first step. */
export function hasExecuted(job) {
  const first = Array.isArray(job?.steps) ? job.steps[0] : null;
  return Number.isSafeInteger(job?.runner_id) && job.runner_id > 0 && Number.isFinite(ms(first?.started_at));
}

const unknown = (why, extra = {}) => ({ state: 'unknown', approvalWaitMs: null, runnerWaitMs: null, alert: false, why, ...extra });

/**
 * @param run { id } the deploy run
 * @param jobs its jobs, all attempts (GitHub's `filter=all`)
 * @param approvedAt from `approvalTime`: ms, null (not approved yet) or NaN (unreadable)
 * @param peerRuns [{ id, jobs }] the other runs of the workflow, or null when unread
 * @param now ms
 * @returns { runId, state, approvalWaitMs, runnerWaitMs, lockHolder, lockRead, alert, why }
 */
export function publisherWait({ run, jobs, approvedAt, peerRuns, now, thresholdMs = NO_RUNNER_ALERT_MS }) {
  const runId = Number.isSafeInteger(run?.id) && run.id > 0 ? run.id : null;
  const lockRead = Array.isArray(peerRuns);
  const holder = lockRead && runId ? peers(peerRuns, deployRunning, runId)[0]?.run ?? null : null;
  const base = { runId, lockHolder: holder, lockRead };
  if (!runId || !Array.isArray(jobs) || !Number.isFinite(now)) return { ...base, ...unknown('the run or its jobs could not be read') };
  const job = deployJob(jobs);
  if (!job) return { ...base, ...unknown('the run has no deploy job yet') };
  const created = ms(job.created_at);
  if (!Number.isFinite(created)) return { ...base, ...unknown('the deploy job has no creation time') };

  if (job.status === 'waiting') {
    return { ...base, state: 'awaiting_approval', approvalWaitMs: Math.max(0, now - created), runnerWaitMs: null, alert: false, why: 'waiting on the production environment' };
  }
  if (approvedAt === null || !Number.isFinite(approvedAt)) return { ...base, ...unknown('the approval time could not be read') };
  const approvalWaitMs = Math.max(0, approvedAt - created);

  if (hasExecuted(job)) {
    const runnerWaitMs = Math.max(0, ms(job.steps[0].started_at) - approvedAt);
    const state = job.status === 'completed' ? 'finished' : 'running';
    return { ...base, state, approvalWaitMs, runnerWaitMs, alert: false, why: null };
  }
  if (job.status === 'completed') {
    // Finished without a runner (skipped, cancelled while queued): no runner wait to report.
    return { ...base, state: 'finished', approvalWaitMs, runnerWaitMs: null, alert: false, why: 'finished without running' };
  }
  if (!UNFINISHED.has(job.status)) return { ...base, ...unknown(`the deploy job's status "${String(job.status)}" is not one this reads`) };
  const runnerWaitMs = Math.max(0, now - approvedAt);
  return { ...base, state: 'approved_no_runner', approvalWaitMs, runnerWaitMs, alert: runnerWaitMs > thresholdMs, why: 'approved, no runner has started it' };
}

/**
 * The alert across the runs read: true when any run alerts, null when none
 * does but one could not be read (the issue stays as it is), else false.
 */
export function alertActive(results) {
  if (!Array.isArray(results)) return null;
  if (results.some((r) => r?.alert === true)) return true;
  if (results.some((r) => r?.state === 'unknown' && r?.why !== 'the run has no deploy job yet')) return null;
  return false;
}

const minutes = (v) => (v === null ? 'not measured' : `${Math.round(v / 60_000)} min`);

/** The alert issue body. It names runs, never a person. */
export function alertBody(results, { runUrl = null, now } = {}) {
  const firing = (results ?? []).filter((r) => r?.alert);
  const lines = [
    'An approved production release has had no runner for longer than ' + `${Math.round(NO_RUNNER_ALERT_MS / 60_000)} minutes (D10495).`,
    '',
    '**Do not approve again, do not re-run and do not dispatch another release.** Each starts another candidate and none of them frees a runner. Wait, or free runner capacity.',
    '',
  ];
  for (const r of firing) {
    lines.push(`- Run ${r.runId}: waited ${minutes(r.approvalWaitMs)} for approval, then ${minutes(r.runnerWaitMs)} for a runner so far.`
      + (r.lockHolder ? ` Run ${r.lockHolder} holds the release lock (its deploy job is in progress).` : r.lockRead ? ' No other run holds the release lock.' : ' The lock holder could not be read.'));
  }
  lines.push('', `Read at ${new Date(now ?? Date.now()).toISOString()}.` + (runUrl ? ` Checked by ${runUrl}.` : ''));
  lines.push('This issue closes when a later read shows a runner or a finished job.');
  return lines.join('\n');
}
