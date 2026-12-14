/**
 * D9051 part A (#9051, #10268): what the Cloudflare Cron Trigger on this Worker will dispatch, once part A is
 * built, so the time-critical checks do not wait for GitHub's delayed crons. Plain data, like `classify.mjs`, so
 * the Worker and `frontend/test/scheduled_crons_9051.test.mjs` read the same list. The GitHub crons stay as a
 * fallback. Nothing imports this at runtime yet: part A is not built (it waits for an `actions: write` token).
 *
 * Every `github-alerts.yml` job that runs on the 5- or 15-minute cron has its `check` here or in
 * `PART_A_EXEMPT` with the reason; the test fails on a new short-cron job that is in neither.
 */
export const PART_A_DISPATCH = Object.freeze([
  Object.freeze({ workflow: 'github-alerts.yml', check: 'main-red' }),
  Object.freeze({ workflow: 'github-alerts.yml', check: 'workflow-failures' }),
  Object.freeze({ workflow: 'github-alerts.yml', check: 'queue' }),
  Object.freeze({ workflow: 'github-alerts.yml', check: 'ops-schedules' }),
  // #10268 (owner answer A): the check with the shortest useful window, 36 minutes at the default threshold.
  Object.freeze({ workflow: 'github-alerts.yml', check: 'queue-deadline' }),
  Object.freeze({ workflow: 'landing-feeder.yml', check: null }),
]);

/** Short-cron `github-alerts.yml` checks part A leaves out on purpose, each with its reason. */
export const PART_A_EXEMPT = Object.freeze({
  // #10268 (owner answer A): queue-stalled.yml already runs this check on every completed CI run (workflow_run),
  // which is the merge-queue event it watches, so it does not depend on the 15-minute cron.
  'queue-stalled': 'queue-stalled.yml runs it on each completed CI run (workflow_run on CI, merge_group only)',
});
