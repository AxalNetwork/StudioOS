/**
 * D7125-p2 (#7125): the pure half of the stall check's own watchdog, `../queue-stall-checker.mjs`.
 *
 * The `queue-stalled` job runs `scripts/github-alerts.mjs queue-stalled`. When that step crashes
 * (2026-11-22 to 11-24 it failed four times with ERR_MODULE_NOT_FOUND, #8374) no stall alert can open, and
 * nothing said so. A later step of the same job, run with `if: always()`, counts the check step's outcomes
 * in a row and opens `[alert] merge queue stall check failing` at the second failure; the next successful
 * check closes it.
 *
 * This file imports nothing, and the watchdog imports only this file and `node:` modules, so whatever broke
 * the check's own import graph cannot break the watchdog too (`frontend/test/queue_stall_trigger_7125.test.mjs`).
 *
 * The title is not `[alert] merge queue stalled`. A broken check means the stall state is unknown, and
 * D7125 never turns unknown into a transition; that exact title closes land-pr gate 7 and the feeder
 * breaker, which match titles exactly, so this alert tells the channel without pausing the queue.
 */

export const CHECKER_ALERT_TITLE = '[alert] merge queue stall check failing';
/** Consecutive failed checks that open the alert. */
export const FAILURES_TO_OPEN = 2;
/** The check step's outcomes (`steps.<id>.outcome`). Skipped means an earlier step failed: no reading either. */
const FAILED = new Set(['failure', 'cancelled', 'skipped']);

/** The most consecutive failures a saved count may carry; a larger number is not a count this job wrote. */
const MAX_FAILURES = 10_000;
/** Only a run link of this shape and an ISO time survive a read: the cache is file data, so nothing else from it
 *  reaches the issue body. The Slack line carries no cached value at all (CodeQL js/file-access-to-http). */
const RUN_URL = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/actions\/runs\/\d{1,20}$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

/** The saved count, or a fresh one when the file is missing or unreadable (a lost count only delays the alert). */
export function readCheckerState(text) {
  try {
    const v = JSON.parse(String(text ?? ''));
    if (v?.schema === 1 && Number.isSafeInteger(v.failures) && v.failures >= 0 && v.failures <= MAX_FAILURES) {
      return {
        schema: 1,
        failures: v.failures,
        since: typeof v.since === 'string' && ISO_TIME.test(v.since) ? v.since : null,
        runs: Array.isArray(v.runs) ? v.runs.filter(r => typeof r === 'string' && RUN_URL.test(r)).slice(-5) : [],
      };
    }
  } catch { /* fresh state */ }
  return { schema: 1, failures: 0, since: null, runs: [] };
}

/**
 * One observation of the check step. `outcome` is the step's outcome, `runUrl` this run, `at` an ISO time,
 * `issueOpen` whether the checker alert is open now. Returns the next state and one action:
 * `open` (second failure in a row, alert not open), `close` (a successful check while it is open), or `none`.
 */
export function checkerTransition(state, { outcome, runUrl = null, at = null, issueOpen = false }) {
  const prev = state?.schema === 1 ? state : readCheckerState('');
  if (outcome === 'success') {
    return { state: { schema: 1, failures: 0, since: null, runs: [] }, action: issueOpen ? 'close' : 'none' };
  }
  if (!FAILED.has(outcome)) throw new Error(`check_outcome_invalid: ${JSON.stringify(outcome)}`);
  const failures = prev.failures + 1;
  const runs = [...prev.runs, ...(runUrl ? [String(runUrl)] : [])].slice(-5);
  const next = { schema: 1, failures, since: prev.failures === 0 ? at : prev.since, runs };
  return { state: next, action: failures >= FAILURES_TO_OPEN && !issueOpen ? 'open' : 'none' };
}

/**
 * D7125-p3: the count before this run, rebuilt from GitHub's own run records. A job started by `workflow_run`
 * gets a read-only cache ("Cache mode: read"), so queue-stalled.yml's runs restore the scheduled job's count and
 * never save their own: two failed checks in a row on that path each counted 1 and the alert could not open.
 */
/** The check step's name in both queue-stalled jobs, and the jobs' name. */
export const CHECK_STEP = 'Check the merge queue for a stall';
export const CHECK_JOB = 'Merge queue stalled';
/** The two files whose `Merge queue stalled` job runs the check (one concurrency group). */
export const HISTORY_WORKFLOWS = Object.freeze(['queue-stalled.yml', 'github-alerts.yml']);
/** Completed runs listed per file, and job lists read in all: bounded, newest first. */
export const HISTORY_LIMITS = Object.freeze({ runsPerWorkflow: 10, jobReads: 20 });
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/**
 * One earlier job's reading of the check: 'success', 'failure', or null when it carries none (another job, still
 * running, skipped, or replaced in the concurrency group before any step ran). A job that failed before any step
 * (2026-11-30 19:52 to 20:27Z every workflow's jobs failed in 2 s with no runner) is a check that did not run.
 */
export function checkObservation(job) {
  if (!job || job.name !== CHECK_JOB || job.status !== 'completed' || job.conclusion === 'skipped') return null;
  const steps = Array.isArray(job.steps) ? job.steps : [];
  const step = steps.find(s => s?.name === CHECK_STEP);
  if (step) {
    if (step.status !== 'completed') return null;
    if (step.conclusion === 'success') return 'success';
    return FAILED.has(step.conclusion) ? 'failure' : null;
  }
  return steps.length === 0 && job.conclusion === 'failure' ? 'failure' : null;
}

/**
 * The saved-count shape rebuilt from earlier jobs of both files (any order): the failed readings since the newest
 * success, newest last. This run (`currentRunId`) is left out: its outcome is the observation added next. Returns
 * null when no earlier job carries a reading, or the repository is not a name; the caller then keeps the cache.
 */
export function historyState(jobs, { currentRunId = null, repo = '' } = {}) {
  if (!REPO.test(String(repo))) return null;
  const readings = (Array.isArray(jobs) ? jobs : [])
    .filter(j => Number.isSafeInteger(j?.run_id) && String(j.run_id) !== String(currentRunId))
    .map(j => ({ j, o: checkObservation(j), t: Date.parse(j.completed_at ?? '') }))
    .filter(x => x.o && Number.isFinite(x.t))
    .sort((a, b) => b.t - a.t);
  if (!readings.length) return null;
  const failed = [];
  for (const x of readings) { if (x.o === 'success') break; failed.push(x); }
  if (!failed.length) return { schema: 1, failures: 0, since: null, runs: [] };
  const oldest = failed[failed.length - 1];
  return {
    schema: 1,
    failures: failed.length,
    since: new Date(oldest.t).toISOString(),
    runs: [...new Set(failed.map(x => `https://github.com/${repo}/actions/runs/${x.j.run_id}`))].reverse().slice(-5),
  };
}

/** The alert issue's body. */
export function checkerIssueBody(state) {
  const runs = state.runs.length ? state.runs.map(u => `- ${u}`).join('\n') : '- (no run link recorded)';
  return [
    `The merge queue stall check (\`scripts/github-alerts.mjs queue-stalled\`) has failed ${state.failures} times in a row${state.since ? `, the first at ${state.since}` : ''}.`,
    'While it fails, `[alert] merge queue stalled` cannot open, so a stalled queue goes unannounced.',
    '',
    'Failed checks (newest last):',
    runs,
    '',
    'Read the newest run\'s `queue-stalled` step log. This alert does not close land-pr gate 7 or the feeder breaker; it closes by itself at the next successful check (D7125-p2).',
  ].join('\n');
}

/** The one Slack line for an open or a close: this run's link and the issue GitHub returned, never a cached value. */
export function checkerSlackText(action, { issueUrl = null, runUrl = null } = {}) {
  const issue = issueUrl ? ` <${issueUrl}|issue>` : '';
  const run = runUrl ? ` <${runUrl}|run>` : '';
  if (action === 'close') return `:white_check_mark: *Merge queue stall check recovered.*${run}${issue} Closing the alert.`;
  return `:warning: *The merge queue stall check has failed ${FAILURES_TO_OPEN} or more times in a row.*${run}${issue}\nUntil it passes, a stalled queue opens no alert. The issue lists the runs (D7125-p2).`;
}
