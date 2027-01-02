/**
 * D10497 (#10497): where one production release spent its time, from its run, job and step timestamps, and the
 * percentiles of many. Pure.
 *
 * Every interval is milliseconds, or null when it does not apply to the release (nothing published, no runner yet),
 * or `unavailable` when what it needs could not be read. A null is left out of a distribution; one `unavailable`
 * makes the whole distribution `unavailable`, because a sample that could not be read is not a sample that was not
 * there. The definitions are in `documentation/architecture/decisions/D10497.md`.
 */
import { percentile } from './actionsConcurrency.mjs';
import { approvalTime, hasExecuted, publisherWait } from './publisherWait.mjs';
import { DEPLOY_JOB, RECORD_JOBS, REQUIRED_FOLLOW_UPS, followUpStatus, publishedAt, runPublished } from './releaseRecord.mjs';

export const UNAVAILABLE = 'unavailable';
/** The jobs that check a release after it is published: the job's name and the step that is the check itself. */
export const POST_PUBLISH_CHECKS = Object.freeze([
  RECORD_JOBS.smoke, RECORD_JOBS.schema,
  Object.freeze({ job: 'production queues have their consumers attached', step: 'Production queues have their consumers attached' }),
]);
/** The four intervals of a release, and the approval wait D10495 keeps apart from them. */
export const INTERVALS = Object.freeze(['approvalToRunner', 'publishToFirstCheck', 'publishToChecksComplete', 'scheduledSmokeAge']);
const PUBLISHED_INTERVALS = INTERVALS.slice(1);

const time = (value) => (typeof value === 'string' && value ? Date.parse(value) : NaN);
const newest = (rows) => rows.reduce((best, job) => (!best || (Number(job.run_attempt) || 0) >= (Number(best.run_attempt) || 0) ? job : best), null);

/** The deploy job of the newest attempt, or null: the one `publisherWait` measures. */
export const deployJobOf = (jobs) => newest(jobs.filter((job) => job?.name === DEPLOY_JOB));
/** The deploy job that published, from the newest attempt that did, or null. */
export const publishingJobOf = (jobs) => newest(jobs.filter((job) => runPublished([job])));

/**
 * Whether a smoke follow-up confirmed that both hosts serve the build that was just published. It did when it passed,
 * and also when it passed with no previous build to check: only the old-bundle half of that check did not run.
 */
export const servesPublished = (smoke) => smoke?.status === 'verified' || smoke?.reason === 'previous_build_unavailable';

/**
 * `{ n, p50, p95 }` of the samples, or of the percentiles named in `points`. Null samples are left out. No sample at
 * all, or one that is `unavailable`, is `unavailable`: never 0.
 */
export function distribution(samples, points = [50, 95]) {
  if (!Array.isArray(samples) || samples.some((value) => value !== null && !Number.isFinite(value))) return UNAVAILABLE;
  const known = samples.filter((value) => value !== null);
  if (!known.length) return UNAVAILABLE;
  return { n: known.length, ...Object.fromEntries(points.map((p) => [`p${p}`, percentile(known, p)])) };
}

/** Age at `at` (ms) of the newest scheduled smoke that had finished its check by then, or `unavailable`. */
export function scheduledSmokeAge(runs, at) {
  if (!Array.isArray(runs) || !Number.isFinite(at)) return UNAVAILABLE;
  const ended = runs.filter((run) => run?.event === 'schedule' && run.status === 'completed' && ['success', 'failure'].includes(run.conclusion))
    .map((run) => time(run.updated_at)).filter((end) => end <= at);
  return ended.length ? at - Math.max(...ended) : UNAVAILABLE;
}

/**
 * When the production environment let a deploy job go, from its deployment's statuses: `approvalTime`'s answer, or
 * null when the job was never handed to a runner queue. A candidate cancelled behind the release lock has a
 * deployment with an `error` status alone, which `approvalTime` would read as a release that needed no review.
 */
export function letGoAt(statuses, deploymentCreatedAt) {
  if (Array.isArray(statuses) && !statuses.some((row) => ['queued', 'in_progress'].includes(row?.state))) return null;
  return approvalTime(statuses, deploymentCreatedAt);
}

/** The publisher's approval wait and its wait from approval to a runner, from D10495's measurement. */
function publisherWaits({ run, jobs, approvedAt, now }) {
  const none = { publisher: null, approvalWait: null, approvalToRunner: null };
  const deploy = deployJobOf(jobs);
  if (!deploy || deploy.conclusion === 'skipped') return none;
  // Never let go by the environment, and no runner: still behind the release lock, or cancelled there or in review.
  if (approvedAt === null && !hasExecuted(deploy) && deploy.status !== 'waiting') return none;
  const wait = publisherWait({ run, jobs, approvedAt, peerRuns: null, now });
  if (wait.state === 'unknown') return { publisher: 'unknown', approvalWait: UNAVAILABLE, approvalToRunner: UNAVAILABLE };
  // Approved and still without a runner is a wait that has not ended, so it is a state and not an interval.
  return { publisher: wait.state, approvalWait: wait.approvalWaitMs, approvalToRunner: hasExecuted(deploy) ? wait.runnerWaitMs : null };
}

/** From the publish to the first check step that ran on a runner, or null when none has. */
function firstCheckWait(jobs, end) {
  const starts = jobs.filter((job) => hasExecuted(job) && !(time(job.created_at) < end)).flatMap((job) => {
    const check = POST_PUBLISH_CHECKS.find((row) => row.job === job.name);
    return check ? job.steps.filter((step) => step?.name === check.step).map((step) => time(step.started_at)) : [];
  }).filter(Number.isFinite);
  return starts.length ? Math.min(...starts) - end : null;
}

/** From the publish to the end of the last required check, or null while one of them has not run its check. */
function checksCompleteWait(jobs, published, end) {
  const rows = REQUIRED_FOLLOW_UPS.filter((key) => key in RECORD_JOBS).map((key) => followUpStatus(key, jobs, published));
  if (!rows.every((row) => row.status === 'failed' || servesPublished(row))) return null;
  const last = Math.max(...rows.map((row) => time(row.completedAt)));
  return Number.isFinite(last) ? last - end : UNAVAILABLE;
}

/**
 * The intervals of one run. `jobs` is every attempt's (`filter=all`), or null when unread; `approvedAt` is
 * `approvalTime`'s answer (ms, null when the environment has not let it go, NaN when unread); `smokeRuns` the runs of
 * `post-deploy-smoke.yml`, or null when unread. The smoke's age is taken at the moment the release was published.
 */
export function releaseTimings({ run, jobs, approvedAt, smokeRuns, now }) {
  if (!Array.isArray(jobs)) return { publisher: 'unknown', approvalWait: UNAVAILABLE, ...Object.fromEntries(INTERVALS.map((key) => [key, UNAVAILABLE])) };
  const waits = publisherWaits({ run, jobs, approvedAt, now });
  const published = publishingJobOf(jobs);
  if (!published) return { ...waits, ...Object.fromEntries(PUBLISHED_INTERVALS.map((key) => [key, null])) };
  const end = time(publishedAt(jobs));
  if (!Number.isFinite(end)) return { ...waits, ...Object.fromEntries(PUBLISHED_INTERVALS.map((key) => [key, UNAVAILABLE])) };
  return { ...waits, publishToFirstCheck: firstCheckWait(jobs, end), publishToChecksComplete: checksCompleteWait(jobs, published, end),
    scheduledSmokeAge: scheduledSmokeAge(smokeRuns, end) };
}
