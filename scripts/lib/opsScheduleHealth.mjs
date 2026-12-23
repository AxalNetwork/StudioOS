/**
 * D8754 (#8754): whether the scheduled production jobs ran, from GitHub's own run records only.
 *
 * Four consecutive daily D1 backups sat `waiting` on the production-ops reviewer and nothing said so: the Worker reads
 * the D1 heartbeat only for the admin page. This reads each watched workflow's recent `main` runs (`actions: read`, no
 * production credential) and names what is wrong:
 *
 *   approval_pending     a run has waited on an environment approval longer than APPROVAL_GRACE_MS;
 *   backup_stale         the newest successful D1 backup started longer ago than BACKUP_MAX_AGE_MS (the 24-hour
 *                        recovery-point objective plus the 2-hour slack its schedule needs);
 *   schedule_missed      no run of a watched workflow was created within its window;
 *   credentials_missing  the newest finished run failed at the workflow's own credential guard step;
 *   release_stale        D9050: production has not published for longer than RELEASE_MAX_AGE_MS while `main` moved on
 *                        (`releaseHealth.mjs`, merged in by the `ops-schedules` reporter);
 *   release_followup_pending
 *                        D10488: the newest release's follow-up job (smoke, rollback decision, schema check, branch
 *                        redeploys) has sat unstarted past FOLLOW_UP_GRACE_MS (`releaseHealth.mjs`);
 *   release_unverified   D10489: a required follow-up of the newest release failed (`releaseHealth.mjs`);
 *   no_recent_success    D9052: the newest successful run of a watched job started longer ago than its `successWindow`
 *                        (none listed counts as older than every listed run). A job whose runs are created and then
 *                        cancelled is not healthy just because runs keep being created. For the backup the same check
 *                        is named `backup_stale`, against the recovery-point objective;
 *   backup_interval_exceeded / backup_rpo_warning
 *                        D10258: measured from each recovery point's export start, not the run's start or completion
 *                        (`backupRecoveryPoints.mjs`): the two newest points are over 24 h apart, or the newest is over
 *                        20 h old;
 *   queued_behind        D9052: a run has sat `pending` longer than QUEUED_GRACE_MS while an older run in the same
 *                        concurrency group is `waiting`. The waiting run is named (`blockedBy`): it is the one to decide
 *                        or cancel, not the workflow whose runs queue behind it;
 *   independent_copy_off D10442: the newest successful D1 backup made no independent copy (D4558): the copy step or its
 *                        heartbeat step was skipped, absent or not a success. A STANDING reason: it never opens the
 *                        alert on its own (the owner may knowingly leave the copy off, #1008) and is carried as a line
 *                        on an alert another reason opened.
 *
 * Unreadable evidence is `active: null`, never a recovery: an open alert stays open until a read proves it healthy.
 */
export const APPROVAL_GRACE_MS = 60 * 60_000;
export const BACKUP_MAX_AGE_MS = 26 * 60 * 60_000;
export const QUEUED_GRACE_MS = 60 * 60_000;
export const OPS_REASONS = Object.freeze(['approval_pending', 'backup_stale', 'schedule_missed', 'credentials_missing', 'release_stale',
  'release_followup_pending', 'release_unverified', 'no_recent_success', 'queued_behind', 'backup_interval_exceeded', 'backup_rpo_warning', 'independent_copy_off']);
/** D10442: reasons shown on the alert but never opening it alone. */
export const STANDING_REASONS = Object.freeze(['independent_copy_off']);
/** D10442: the two backup-d1.yml steps that make and record the independent copy (D4558), by their names. */
export const INDEPENDENT_COPY_STEPS = Object.freeze([/^Independent encrypted copy \(D4558\)$/, /^Write the independent copy's heartbeat$/]);

/**
 * D10442: whether one backup run made its independent copy, from that run's jobs listing
 * (`GET /actions/runs/<id>/jobs`): 'written' when both INDEPENDENT_COPY_STEPS succeeded, 'off' when either was skipped,
 * absent or anything but a success (the copy is switched off with `DR_SECOND_COPY_ENABLED`, and GitHub then marks both
 * steps skipped), and null when the listing is unread: an unread listing is no observation, never 'copy present'.
 */
export function independentCopyOf(jobs) {
  const list = Array.isArray(jobs?.jobs) ? jobs.jobs : Array.isArray(jobs) ? jobs : null;
  if (!list) return null;
  const steps = list.flatMap((job) => (Array.isArray(job?.steps) ? job.steps : []));
  return INDEPENDENT_COPY_STEPS.every((name) => steps.some((step) => name.test(String(step?.name)) && step.conclusion === 'success'))
    ? 'written' : 'off';
}

const HOUR = 60 * 60_000;
/**
 * The scheduled jobs this alert watches. `window` is how long a missing run is tolerated; `successWindow` how long a
 * missing success is (D9052); `group` is the workflow's concurrency group, so a run waiting in one workflow is named
 * when another's runs queue behind it. `scheduledOutsideGroup` (#10264) marks a workflow whose scheduled runs are not in
 * that group: they only read evidence and each takes a group of its own run, so they neither wait behind nor hold up
 * the group's runs. A manual read-only run of that workflow cannot be told apart in a run listing and counts as in it.
 *
 * The success windows are provisional (D9052): set from the cadence GitHub delivered in the 2026-11-24 to 11-27
 * measurement (D9051's table), not from the cron text, at a day for the hourly and four-hourly jobs. #9051 owns the
 * re-measured cadence; when it lands, the windows follow it.
 */
export const WATCHED = Object.freeze([
  // `credentialStep` names the workflow's own guard that fails when an environment secret is absent.
  Object.freeze({ workflow: 'backup-d1.yml', label: 'D1 backup', window: BACKUP_MAX_AGE_MS, successWindow: BACKUP_MAX_AGE_MS,
    backup: true, credentialStep: /assert required secrets/i, group: null }),
  // #10264: only its sending runs are in the mailbox group; a scheduled run reads D1 evidence in a group of its own run.
  Object.freeze({ workflow: 'magic-link-insert-probe.yml', label: 'magic-link probe', window: 9 * HOUR, successWindow: 24 * HOUR,
    backup: false, credentialStep: null, group: 'production-magic-link-mailbox', scheduledOutsideGroup: true }),
  Object.freeze({ workflow: 'admin-drift.yml', label: 'admin drift', window: 8 * 24 * HOUR, successWindow: 8 * 24 * HOUR,
    backup: false, credentialStep: /token cannot read/i, group: 'admin-drift' }),
  // D9052: hourly cron, delivered every 5 to 10 hours; no secret guard step.
  Object.freeze({ workflow: 'pr-overlap.yml', label: 'PR overlap', window: 12 * HOUR, successWindow: 24 * HOUR,
    backup: false, credentialStep: null, group: 'pr-overlap' }),
  // D9052: four-hourly cron, sharing the mailbox concurrency group with the insert probe.
  Object.freeze({ workflow: 'magic-link-probe.yml', label: 'magic-link round trip', window: 9 * HOUR, successWindow: 24 * HOUR,
    backup: false, credentialStep: null, group: 'production-magic-link-mailbox' }),
  // D10488: six-hourly cron, delivered 8 runs in 84 h in D9051's table, and from 2026-11-21 to 12-19 a median gap of
  // 9.2 h, a 90th percentile of 20.2 h and a largest of 29.0 h (60 scheduled runs). Its successes were 21.3 h apart at
  // the 90th percentile. No secret guard step (its one secret only adds a WARN line) and no concurrency group.
  Object.freeze({ workflow: 'post-deploy-smoke.yml', label: 'scheduled SPA smoke', window: 36 * HOUR, successWindow: 48 * HOUR,
    backup: false, credentialStep: null, group: null }),
]);

import { backupRecoveryPoints } from './backupRecoveryPoints.mjs';

const time = (value) => Date.parse(value || '');
/** #10264: whether `run` of `spec` is in `spec.group` (a scheduled run of a `scheduledOutsideGroup` workflow is not). */
export const inGroup = (spec, run) => !(spec?.scheduledOutsideGroup && run?.event === 'schedule');
const scheduled = (run) => run?.head_branch === 'main' && ['schedule', 'workflow_dispatch'].includes(run.event);

/**
 * One watched workflow. `runs` is `GET /actions/workflows/<file>/runs?branch=main` newest first; `failedSteps` names
 * the failed steps of the newest finished run when it failed (null when unread); `peerRuns` are the listed runs of the
 * other watched workflows in the same concurrency group (D9052), read only for a `waiting` run that blocks this one.
 * `exportTimes` (D10258, the backup only) maps run id to the export's start for the runs `pointsToRead` names; left
 * undefined, the recovery-point checks are not judged. `independentCopy` (D10442, the backup only) is
 * `independentCopyOf` the newest successful run's jobs: 'off' adds `independent_copy_off`, null (read and unreadable)
 * makes the result unreadable, and undefined (not read, or no successful run listed) judges nothing.
 */
export function workflowHealth(spec, runs, failedSteps, now, peerRuns = [], exportTimes = undefined, independentCopy = undefined) {
  if (!Array.isArray(runs) || !Number.isFinite(now)) return { workflow: spec.workflow, readable: false, reasons: [], blockedBy: [] };
  const own = runs.filter(scheduled);
  const reasons = [];
  const waiting = own.filter((run) => run.status === 'waiting' && now - time(run.created_at) > APPROVAL_GRACE_MS);
  if (waiting.length) reasons.push('approval_pending');
  const newest = own.map((run) => time(run.created_at)).filter(Number.isFinite).sort((a, b) => b - a)[0];
  if (!Number.isFinite(newest) || now - newest > spec.window) reasons.push('schedule_missed');
  // D9052: every watched job needs a success within its window, not only a created run. The listing is a page: a
  // success older than every listed run is still too old.
  let ageHours = null;
  const success = own.filter((run) => run.conclusion === 'success').map((run) => time(run.run_started_at || run.created_at))
    .filter(Number.isFinite).sort((a, b) => b - a)[0];
  const successAgeHours = Number.isFinite(success) ? Math.max(0, Math.floor((now - success) / 3_600_000)) : null;
  if (spec.backup) ageHours = successAgeHours;
  if (!Number.isFinite(success) || now - success > spec.successWindow) reasons.push(spec.backup ? 'backup_stale' : 'no_recent_success');
  // D9052: runs pending past the grace behind an older waiting run of the same concurrency group.
  const stuck = own.filter((run) => inGroup(spec, run) && run.status === 'pending' && now - time(run.created_at) > QUEUED_GRACE_MS);
  const holders = [...runs.filter((run) => inGroup(spec, run)), ...(Array.isArray(peerRuns) ? peerRuns : [])]
    .filter((run) => run?.status === 'waiting');
  const blockedBy = [...new Set(holders.filter((h) => stuck.some((p) => time(h.created_at) < time(p.created_at)))
    .sort((a, b) => time(a.created_at) - time(b.created_at)).map((h) => h.id).filter(Number.isSafeInteger))];
  if (blockedBy.length) reasons.push('queued_behind');
  const finished = own.find((run) => run.status === 'completed');
  let readable = true;
  if (finished && finished.conclusion === 'failure') {
    if (failedSteps === null || failedSteps === undefined) readable = false;
    else if (spec.credentialStep && failedSteps.some((name) => spec.credentialStep.test(name))) reasons.push('credentials_missing');
  }
  // D10258: the RPO between recovery points, from export times only.
  let recoveryPoint = null;
  if (spec.backup) {
    const rp = backupRecoveryPoints(runs, exportTimes, now);
    if (!rp.readable) readable = false;
    reasons.push(...rp.reasons);
    recoveryPoint = rp.recoveryPoint;
    // D10442: the newest successful run's independent copy. Unread is neither the reason nor a recovery.
    if (independentCopy === 'off') reasons.push('independent_copy_off');
    else if (independentCopy === null) readable = false;
  }
  return { workflow: spec.workflow, label: spec.label, readable, reasons, waiting: waiting.length, ageHours, successAgeHours, blockedBy, recoveryPoint };
}

/**
 * D9052: the listed runs of the other watched workflows in `spec`'s concurrency group. `listings` is `[{ spec, runs }]`
 * as the reporter read them; an unread listing contributes nothing.
 */
/**
 * #8797: a workflow's listing (its newest page, `per_page=30`) and its `status=waiting` runs, as one list, newest page
 * first and each run once. A run left waiting for weeks falls off the newest page while every run after it sits
 * `pending` behind it in the concurrency group (the magic-link probe from 2026-11-22: 30 listed runs, all pending,
 * the holder not among them), so the holder is read on its own and D9052 can name it. Null when either list is unread:
 * an unread listing is no observation.
 */
export function withWaiting(listed, waiting) {
  if (!Array.isArray(listed) || !Array.isArray(waiting)) return null;
  const seen = new Set(listed.map((run) => run?.id));
  return [...listed, ...waiting.filter((run) => run?.status === 'waiting' && !seen.has(run.id))];
}

export function groupPeerRuns(spec, listings) {
  if (!spec?.group || !Array.isArray(listings)) return [];
  return listings.filter((l) => l.spec !== spec && l.spec?.group === spec.group)
    .flatMap((l) => (Array.isArray(l.runs) ? l.runs.filter((run) => inGroup(l.spec, run)) : []));
}

/**
 * Every watched workflow together. Active when any has a reason other than a STANDING one; null when any could not be
 * read and none has one. A standing reason (D10442) is listed in `reasons`, so an open alert carries its line, but it
 * opens nothing and holds nothing open: with it alone the alert is `active: false`.
 */
export function opsScheduleHealth(results) {
  if (!Array.isArray(results) || results.length === 0) return { active: null, reasons: [], workflows: [] };
  const failing = results.filter((r) => r.reasons.some((reason) => !STANDING_REASONS.includes(reason)));
  const reasons = OPS_REASONS.filter((reason) => results.some((r) => r.reasons.includes(reason)));
  const backup = results.find((r) => r.workflow === 'backup-d1.yml');
  // D9052: the waiting runs that hold others in their concurrency group, oldest first, once each.
  const blockedBy = [...new Set(failing.flatMap((r) => (Array.isArray(r.blockedBy) ? r.blockedBy : [])))];
  const rp = backup?.recoveryPoint;
  const facts = { reasons, workflows: failing.map((r) => r.workflow), ageHours: backup?.ageHours ?? null, blockedBy,
    // D10258: only when the recovery points were read.
    ...(rp ? { backupIntervalSeconds: rp.intervalSeconds, backupPointAgeSeconds: rp.newestAgeSeconds } : {}) };
  if (failing.length) return { active: true, ...facts };
  if (results.some((r) => !r.readable)) return { active: null, ...facts };
  return { active: false, ...facts };
}
