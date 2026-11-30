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
 *   no_recent_success    #9052: the newest successful run of a watched job started longer ago than its `successWindow`.
 *                        A run being created is not a sign of life: a job whose every run is created, then sits
 *                        `pending` and is cancelled, never succeeds and is named here (the backup's own check is
 *                        `backup_stale`, with its 26-hour objective);
 *   queued_behind        #9052: a run has been `pending` longer than QUEUED_GRACE_MS while an older run of the same
 *                        workflow is `waiting` on an approval; the waiting run's id is named (`blockingRunIds`).
 *
 * The success windows are provisional defaults (24 hours for jobs that run hourly or every few hours, 8 days for the
 * weekly drift check), set from the cadence and not from GitHub's measured delivery; #9051 owns that measurement.
 *
 * Unreadable evidence is `active: null`, never a recovery: an open alert stays open until a read proves it healthy.
 */
export const APPROVAL_GRACE_MS = 60 * 60_000;
export const BACKUP_MAX_AGE_MS = 26 * 60 * 60_000;
/** #9052: how long a run may sit `pending` behind an older `waiting` run before it is named. */
export const QUEUED_GRACE_MS = 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
export const OPS_REASONS = Object.freeze(['approval_pending', 'backup_stale', 'schedule_missed', 'credentials_missing', 'release_stale', 'no_recent_success', 'queued_behind']);

/**
 * The scheduled jobs this alert watches. `window` is how long a missing run is tolerated; `successWindow` how long
 * since the newest success (#9052); `backup` judges its success by `backup_stale` instead.
 */
export const WATCHED = Object.freeze([
  // `credentialStep` names the workflow's own guard that fails when an environment secret is absent.
  Object.freeze({ workflow: 'backup-d1.yml', label: 'D1 backup', window: BACKUP_MAX_AGE_MS, successWindow: BACKUP_MAX_AGE_MS, backup: true, credentialStep: /assert required secrets/i }),
  Object.freeze({ workflow: 'magic-link-insert-probe.yml', label: 'magic-link probe', window: 9 * 60 * 60_000, successWindow: DAY_MS, backup: false, credentialStep: null }),
  Object.freeze({ workflow: 'admin-drift.yml', label: 'admin drift', window: 8 * DAY_MS, successWindow: 8 * DAY_MS, backup: false, credentialStep: /token cannot read/i }),
  // #9052: hourly (cron :31), no reviewer, no credential guard step.
  Object.freeze({ workflow: 'pr-overlap.yml', label: 'PR overlap report', window: 6 * 60 * 60_000, successWindow: DAY_MS, backup: false, credentialStep: null }),
  // #9052: the round-trip probe, every four hours (cron 30 */4).
  Object.freeze({ workflow: 'magic-link-probe.yml', label: 'magic-link round trip', window: 9 * 60 * 60_000, successWindow: DAY_MS, backup: false, credentialStep: null }),
]);

const time = (value) => Date.parse(value || '');
const scheduled = (run) => run?.head_branch === 'main' && ['schedule', 'workflow_dispatch'].includes(run.event);

/**
 * One watched workflow. `runs` is `GET /actions/workflows/<file>/runs?branch=main` newest first; `failedSteps` names
 * the failed steps of the newest finished run when it failed (null when unread).
 */
export function workflowHealth(spec, runs, failedSteps, now) {
  if (!Array.isArray(runs) || !Number.isFinite(now)) return { workflow: spec.workflow, readable: false, reasons: [] };
  const own = runs.filter(scheduled);
  const reasons = [];
  const waiting = own.filter((run) => run.status === 'waiting' && now - time(run.created_at) > APPROVAL_GRACE_MS);
  if (waiting.length) reasons.push('approval_pending');
  // #9052: a run pending past the grace while an older run of the workflow waits is held by that run.
  const blockingRunIds = [];
  for (const held of own.filter((run) => run.status === 'pending' && now - time(run.created_at) > QUEUED_GRACE_MS)) {
    const blocker = own.find((run) => run.status === 'waiting' && time(run.created_at) < time(held.created_at));
    if (blocker && !blockingRunIds.includes(blocker.id)) blockingRunIds.push(blocker.id);
  }
  const newest = own.map((run) => time(run.created_at)).filter(Number.isFinite).sort((a, b) => b - a)[0];
  if (!Number.isFinite(newest) || now - newest > spec.window) reasons.push('schedule_missed');
  let ageHours = null;
  if (spec.backup) {
    const success = own.filter((run) => run.conclusion === 'success').map((run) => time(run.run_started_at || run.created_at))
      .filter(Number.isFinite).sort((a, b) => b - a)[0];
    if (Number.isFinite(success)) ageHours = Math.max(0, Math.floor((now - success) / 3_600_000));
    // The listing is a page: a success older than every listed run is still a stale backup.
    if (!Number.isFinite(success) || now - success > BACKUP_MAX_AGE_MS) reasons.push('backup_stale');
  } else if (Number.isFinite(spec.successWindow)) {
    // #9052: judged by its newest success, not its newest run. The listing is a page: no success listed is none recent.
    const success = own.filter((run) => run.conclusion === 'success').map((run) => time(run.run_started_at || run.created_at))
      .filter(Number.isFinite).sort((a, b) => b - a)[0];
    if (!Number.isFinite(success) || now - success > spec.successWindow) reasons.push('no_recent_success');
  }
  const finished = own.find((run) => run.status === 'completed');
  let readable = true;
  if (finished && finished.conclusion === 'failure') {
    if (failedSteps === null || failedSteps === undefined) readable = false;
    else if (spec.credentialStep && failedSteps.some((name) => spec.credentialStep.test(name))) reasons.push('credentials_missing');
  }
  if (blockingRunIds.length) reasons.push('queued_behind');
  return { workflow: spec.workflow, label: spec.label, readable, reasons, waiting: waiting.length, ageHours, blockingRunIds };
}

/** Every watched workflow together. Active when any has a reason; null when any could not be read and none has one. */
export function opsScheduleHealth(results) {
  if (!Array.isArray(results) || results.length === 0) return { active: null, reasons: [], workflows: [] };
  const failing = results.filter((r) => r.reasons.length);
  const reasons = OPS_REASONS.filter((reason) => failing.some((r) => r.reasons.includes(reason)));
  const backup = results.find((r) => r.workflow === 'backup-d1.yml');
  const blockingRunIds = [...new Set(failing.flatMap((r) => (Array.isArray(r.blockingRunIds) ? r.blockingRunIds : [])))];
  const facts = { reasons, workflows: failing.map((r) => r.workflow), ageHours: backup?.ageHours ?? null, blockingRunIds };
  if (failing.length) return { active: true, ...facts };
  if (results.some((r) => !r.readable)) return { active: null, ...facts };
  return { active: false, ...facts };
}
