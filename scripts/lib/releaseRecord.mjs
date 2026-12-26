/**
 * D10489 (#10489): one classified record per run of the production deploy workflow. Pure.
 *
 * A run that ended green may have shipped nothing, and a cancelled one may have been approved and never picked up.
 * From the run, its jobs (every attempt) and its artifacts this says which it was (`outcome`), and for each follow-up
 * whether it was verified. The vocabulary is in `documentation/architecture/decisions/D10489.md`.
 *
 * Nothing here guesses: what could not be read is `unavailable` with a reason, never a pass and never a failure.
 */
import { hasExecuted } from './publisherWait.mjs';

export const ADMISSION_JOB = 'Verify the exact main candidate';
export const DEPLOY_JOB = 'build and deploy studioos Worker';
export const PUBLISH_STEP = 'Deploy to Cloudflare Worker';
/** Runs only when no saved build was restored: the smoke then has no previous build to check (DEPLOY.md §2.1). */
export const NO_PREVIOUS_BUILD_STEP = 'Say when retention restarted';

export const OUTCOMES = Object.freeze(['published', 'verified_awaiting_execution', 'verified_then_cancelled', 'rejected', 'admission_failed', 'superseded']);
export const STATUSES = Object.freeze(['verified', 'failed', 'unavailable', 'not_applicable']);

/** The follow-up jobs the record reads: the job's name, and the step that is the check itself. */
export const RECORD_JOBS = Object.freeze({
  smoke: Object.freeze({ job: 'live current and previous lazy chunks', step: 'Check current and previous lazy chunks on both hosts' }),
  schema: Object.freeze({ job: "repo can still rebuild production's schema", step: "Repo can still rebuild production's schema" }),
  branches: Object.freeze({ job: 'redeploy every provisioned branch', step: 'Render, migrate and deploy each branch' }),
});
/** The follow-ups a release must verify, beside publication itself. The owner's timing objectives may change the list. */
export const REQUIRED_FOLLOW_UPS = Object.freeze(['publication', 'smoke']);

const SHA = /^[0-9a-f]{40}$/;
const DECISIONS = new Set(['verified', 'superseded', 'stale']);
const time = (value) => (typeof value === 'string' && value ? Date.parse(value) : NaN);
const iso = (value) => (Number.isFinite(time(value)) ? value : null);
const attemptOf = (job) => Number(job?.run_attempt) || 0;
const stepOf = (job, name) => (Array.isArray(job?.steps) ? job.steps.find((step) => step?.name === name) : undefined);
/** The job of that name from the newest attempt, or null. */
const newest = (jobs, name) => jobs.filter((job) => job?.name === name)
  .reduce((best, job) => (!best || attemptOf(job) >= attemptOf(best) ? job : best), null);

/** Whether one deploy job published: its publish step succeeded, or (no such step listed) the whole job did. */
function jobPublished(job) {
  const step = stepOf(job, PUBLISH_STEP);
  return step ? step.conclusion === 'success' : job.conclusion === 'success';
}

/** The deploy job that published, from the newest attempt that did, or null. */
function publisher(jobs) {
  return jobs.filter((job) => job?.name === DEPLOY_JOB && jobPublished(job))
    .reduce((best, job) => (!best || attemptOf(job) >= attemptOf(best) ? job : best), null);
}

/** Whether one run published: true, false, or null when its jobs could not be read. Every attempt counts. */
export function runPublished(jobs) {
  return Array.isArray(jobs) ? publisher(jobs) !== null : null;
}

/** When the run's publish step finished (the job, when no such step is listed), as an ISO time, or null. */
export function publishedAt(jobs) {
  const job = Array.isArray(jobs) ? publisher(jobs) : null;
  if (!job) return null;
  const step = stepOf(job, PUBLISH_STEP);
  return iso(step ? step.completed_at : job.completed_at);
}

/**
 * The last commit that was actually published. `runs` is the workflow's `main` listing; `jobsByRun` maps a run id to
 * its jobs of every attempt, or to null when they could not be read. A run that ended green with its publisher
 * skipped, superseded or cancelled never counts. A newer run whose jobs were not read makes the answer `unreadable`:
 * it may have been the one.
 */
export function lastPublished({ runs, jobsByRun = {} }) {
  const none = { state: 'none', run: null, sha: null, publishedAt: null };
  if (!Array.isArray(runs)) return { ...none, state: 'unreadable' };
  const own = runs.filter((run) => run?.head_branch === 'main').sort((a, b) => time(b.created_at) - time(a.created_at));
  for (const run of own) {
    const jobs = jobsByRun[run.id];
    const did = runPublished(jobs);
    if (did === null) return { ...none, state: 'unreadable' };
    if (did) return { state: 'found', run, sha: SHA.test(run.head_sha || '') ? run.head_sha : null, publishedAt: publishedAt(jobs) };
  }
  return none;
}

const status = (value, reason, job = null) => ({ status: value, reason, startedAt: iso(job?.started_at), completedAt: iso(job?.completed_at) });

/**
 * One follow-up job of the release `published` (the deploy job that published). Only a job created since that publish
 * is its follow-up: a re-run that published again is not covered by the smoke of the attempt before it.
 */
export function followUpStatus(key, jobs, published) {
  const { job: name, step: check } = RECORD_JOBS[key];
  const shippedAt = time(stepOf(published, PUBLISH_STEP)?.completed_at ?? published.completed_at);
  const job = newest(jobs.filter((row) => !(time(row?.created_at) < shippedAt)), name);
  if (!job) return status('unavailable', 'missing');
  if (job.status !== 'completed') return { ...status('unavailable', 'not_finished', job), completedAt: null };
  if (job.conclusion === 'success') {
    if (key === 'smoke' && stepOf(published, NO_PREVIOUS_BUILD_STEP)?.conclusion === 'success') {
      return status('unavailable', 'previous_build_unavailable', job);
    }
    return status('verified', null, job);
  }
  // A job that broke before its check says nothing about the release.
  if (job.conclusion === 'failure') {
    return stepOf(job, check)?.conclusion === 'failure' ? status('failed', 'check_failed', job) : status('unavailable', 'check_not_run', job);
  }
  return status('unavailable', String(job.conclusion || 'unknown'), job);
}

/**
 * What keeps the release that `jobs` published from being verified: each required follow-up that is not `verified`,
 * and any other follow-up that has not finished. `[{ key, status, reason }]`, in RECORD_JOBS order.
 */
export function unmetRequirements(jobs) {
  const published = Array.isArray(jobs) ? publisher(jobs) : null;
  if (!published) return [];
  return Object.keys(RECORD_JOBS).map((key) => ({ key, ...followUpStatus(key, jobs, published) }))
    .filter((row) => (REQUIRED_FOLLOW_UPS.includes(row.key) ? row.status !== 'verified' : row.reason === 'not_finished'))
    .map(({ key, status: value, reason }) => ({ key, status: value, reason }));
}

/** The release evidence artifact. Missing, expired or an unread listing is `evidence_missing`, never a pass or a failure. */
function evidenceStatus(sha, artifacts) {
  const prefix = `production-release-${sha}-`;
  const isRelease = (name) => name.startsWith(prefix) && /^\d+$/.test(name.slice(prefix.length));
  const kept = Array.isArray(artifacts) && SHA.test(sha || '') ? artifacts.find((row) => isRelease(String(row?.name || '')) && row.expired === false) : null;
  return kept ? { status: 'verified', reason: null, startedAt: iso(kept.created_at), completedAt: iso(kept.created_at) } : status('unavailable', 'evidence_missing');
}

/** The outcome when nothing was published: `[outcome or null, reason]`. */
function unpublishedOutcome(jobs, decision) {
  const admission = newest(jobs, ADMISSION_JOB);
  if (!admission) return [null, 'admission_missing'];
  if (admission.status !== 'completed') return [null, 'admission_not_finished'];
  // D7887 part 2: a pending candidate that a newer one replaced never had a runner. A person cancelling the run that
  // early looks the same; either way nothing was judged, and its commits ship with a newer candidate.
  if (admission.conclusion === 'cancelled' && !hasExecuted(admission)) return ['superseded', 'cancelled_before_admission'];
  if (admission.conclusion !== 'success') return ['admission_failed', `admission_${admission.conclusion || 'unknown'}`];
  // Too far behind the tip (D8932), or behind a newer verified commit (D10491): the decision alone does not say which.
  if (decision === 'superseded') return ['superseded', 'newer_commit_on_main'];
  if (decision === 'stale') return ['superseded', 'older_than_production'];
  const deploy = newest(jobs, DEPLOY_JOB);
  // The deploy job starts only on a `verified` decision, so a skipped or absent one with no decision read says nothing.
  if (!deploy || deploy.conclusion === 'skipped') return [null, decision ? 'publisher_not_created' : 'decision_unreadable'];
  const executed = hasExecuted(deploy);
  if (deploy.status !== 'completed') {
    if (executed) return [null, 'publisher_running'];
    return ['verified_awaiting_execution', deploy.status === 'waiting' ? 'awaiting_approval' : 'awaiting_runner'];
  }
  if (deploy.conclusion === 'cancelled') return ['verified_then_cancelled', executed ? 'cancelled_while_running' : 'no_publisher_execution'];
  return ['rejected', !executed ? 'refused_before_execution' : stepOf(deploy, PUBLISH_STEP)?.conclusion === 'failure' ? 'publish_failed' : 'stopped_before_publish'];
}

/** The publication status when nothing was confirmed published. */
function unpublishedStatus(outcome, reason, deploy) {
  if (outcome === null || outcome === 'verified_awaiting_execution') return { ...status('unavailable', reason, hasExecuted(deploy) ? deploy : null), completedAt: null };
  const step = stepOf(deploy, PUBLISH_STEP);
  if (reason === 'publish_failed') return status('failed', reason, step);
  // Cancelled during the publish step itself: the provider may have taken it. Only a read of production can say.
  if (step?.conclusion === 'cancelled') return status('unavailable', 'publish_interrupted', step);
  return status('not_applicable', reason);
}

/**
 * The record of one run.
 *
 * `run` is the Actions run; `jobs` its jobs with `filter=all`; `artifacts` its artifact rows; `decision` the admission
 * decision (`verified`, `superseded` or `stale`); `versionId` the Worker version the publish log named. Each of the
 * last three is null when it was not read.
 */
export function releaseRecord({ run, jobs, artifacts = null, decision = null, versionId = null }) {
  const sha = SHA.test(run?.head_sha || '') ? run.head_sha : null;
  const base = { schema: 1, runId: Number.isSafeInteger(run?.id) ? run.id : null, attempt: Number.isSafeInteger(run?.run_attempt) ? run.run_attempt : null, candidate: sha };
  const all = (row) => Object.fromEntries(['smoke', 'schema', 'branches', 'evidence'].map((key) => [key, row]));
  if (!sha || !Array.isArray(jobs)) {
    const unread = status('unavailable', 'unreadable');
    return { ...base, outcome: null, reason: sha ? 'jobs_unreadable' : 'run_unreadable', verdict: 'unavailable', versionId: null,
      publisherExecuted: null, queueMs: null, followUps: { publication: unread, ...all(unread) } };
  }
  const published = publisher(jobs);
  const deploy = published ?? newest(jobs, DEPLOY_JOB);
  const executed = hasExecuted(deploy);
  // From the job's creation to its first step, or to its end when no runner ever took it: queue, not release time.
  const queued = deploy && deploy.conclusion !== 'skipped' ? time(executed ? deploy.steps[0].started_at : deploy.completed_at) - time(deploy.created_at) : NaN;
  const shared = { ...base, publisherExecuted: executed, queueMs: Number.isFinite(queued) ? Math.max(0, queued) : null };

  if (!published) {
    const [outcome, reason] = unpublishedOutcome(jobs, DECISIONS.has(decision) ? decision : null);
    const followUps = { publication: unpublishedStatus(outcome, reason, deploy), ...all(status('not_applicable', 'not_published')) };
    if (outcome === null || outcome === 'verified_awaiting_execution') Object.assign(followUps, all(status('unavailable', 'not_published_yet')));
    else if (executed) followUps.evidence = evidenceStatus(sha, artifacts);
    const verdict = followUps.evidence.reason === 'evidence_missing' ? 'evidence_missing' : outcome === null ? 'unavailable' : 'not_published';
    return { ...shared, outcome, reason, verdict, versionId: null, followUps };
  }

  const followUps = {
    publication: status('verified', null, stepOf(published, PUBLISH_STEP) ?? published),
    ...Object.fromEntries(Object.keys(RECORD_JOBS).map((key) => [key, followUpStatus(key, jobs, published)])),
    evidence: evidenceStatus(sha, artifacts),
  };
  const required = REQUIRED_FOLLOW_UPS.map((key) => followUps[key].status);
  const verdict = followUps.evidence.status !== 'verified' ? 'evidence_missing'
    : required.includes('failed') ? 'fail'
      : unmetRequirements(jobs).length ? 'incomplete' : 'pass';
  return { ...shared, outcome: 'published', reason: null, verdict, versionId: versionId || null, followUps };
}

/** The record as a short Markdown summary. Every value is one of this module's words, a number, a SHA or a time. */
export function recordMarkdown(record) {
  const minutes = record.queueMs === null ? 'not recorded' : `${Math.round(record.queueMs / 60_000)} min`;
  return [
    '### Release record', '',
    `Candidate \`${record.candidate ?? 'unreadable'}\` · run ${record.runId ?? 'unreadable'}`, '',
    `**Outcome:** ${record.outcome ?? 'not classified'}${record.reason ? ` (${record.reason})` : ''} · **Verdict:** ${record.verdict}`, '',
    `Publisher ran: ${record.publisherExecuted === null ? 'unreadable' : record.publisherExecuted ? 'yes' : 'no'} · waited ${minutes} · Worker version ${record.versionId ? `\`${record.versionId}\`` : 'not recorded'}`, '',
    '| Follow-up | Status | Reason | Started | Finished |', '| --- | --- | --- | --- | --- |',
    ...Object.entries(record.followUps).map(([key, row]) => `| ${key} | ${row.status} | ${row.reason ?? ''} | ${row.startedAt ?? ''} | ${row.completedAt ?? ''} |`), '',
  ].join('\n');
}

/** The admission decision in the admission job's log: the JSON line `verify-production-candidate.mjs` prints, or null. */
export function decisionFromLog(log, candidate) {
  let found = null;
  for (const line of String(log ?? '').split('\n')) {
    const at = line.indexOf('{"candidate":');
    if (at < 0) continue;
    try {
      const report = JSON.parse(line.slice(at));
      if (report.candidate === candidate && DECISIONS.has(report.status)) found = report.status;
    } catch { /* not the report */ }
  }
  return found;
}
