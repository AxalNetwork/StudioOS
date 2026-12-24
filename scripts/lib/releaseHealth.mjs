/**
 * D9050 (#9050): whether production has actually shipped, from GitHub's own run records only.
 *
 * A run of `cloudflare-worker-deploy.yml` whose publish job was skipped (admission did not verify the candidate) still
 * ends `success`, so the workflow-failure reporter never sees it. Production stood still from 2026-11-21 to 2026-11-27
 * (#8932) and only the red post-deploy smoke said so. This reads the deploy workflow's `main` runs and, newest first,
 * the jobs of each run until one published, and names what is wrong:
 *
 *   release_stale     the newest publish finished longer ago than RELEASE_MAX_AGE_MS (D10489: the publish step's own
 *                     end, not the run's start), and the `main` tip is not the commit it published (nothing waiting
 *                     to ship is not stale);
 *   approval_pending  the deploy job has waited on the production environment's approval longer than
 *                     APPROVAL_GRACE_MS (the reason `opsScheduleHealth` already names);
 *   release_followup_pending
 *                     D10488: the newest run that published still has a follow-up job (FOLLOW_UP_JOBS: the live
 *                     chunk smoke, the rollback decision, the schema rebuild check, the branch redeploys) queued,
 *                     waiting or pending longer than FOLLOW_UP_GRACE_MS. `followUpPending` names the jobs;
 *   release_unverified
 *                     D10489: a required follow-up (REQUIRED_FOLLOW_UPS in `releaseRecord.mjs`) of that release failed.
 *
 * D10489: healthy is the release published AND verified. `verified` is false while `unmet` names a requirement: a
 * required follow-up that is not verified, or any follow-up that has not finished. One that failed opens the alert.
 * One that is missing, unfinished or could not be checked does neither: `active` is null, so an open alert is not
 * closed by a read that found nothing.
 *
 * What counts as published, and which run published last, is `releaseRecord.mjs`'s answer.
 *
 * Unreadable evidence is `active: null`, never a recovery: an open alert stays open until a read proves it healthy.
 */
import { APPROVAL_GRACE_MS } from './opsScheduleHealth.mjs';
import { DEPLOY_JOB, PUBLISH_STEP, lastPublished, runPublished, unmetRequirements } from './releaseRecord.mjs';

export { DEPLOY_JOB, PUBLISH_STEP, runPublished };

export const DEPLOY_WORKFLOW = 'cloudflare-worker-deploy.yml';
/** Production may stand still this long while `main` moves before the alert opens. */
export const RELEASE_MAX_AGE_MS = 24 * 60 * 60_000;
/** The runs one read lists; the jobs are read only for the runs up to the newest that published. */
export const RELEASE_RUNS_READ = 30;
/**
 * D10488: the deploy workflow's follow-up jobs, by job key and the name GitHub lists. Each runs after the publish; a
 * release is not finished while one of them has not started.
 */
export const FOLLOW_UP_JOBS = Object.freeze({
  'spa-smoke': 'live current and previous lazy chunks',
  rollback: 'automatic rollback decision',
  'schema-drift': "repo can still rebuild production's schema",
  branches: 'redeploy every provisioned branch',
});
/**
 * D10488: how long a follow-up job may sit unstarted after it was created. Three hours: the slowest CI queue the
 * overlap reporter measured on open PRs in December was about 146 minutes, so a longer wait is not the queue. The owner's
 * decision on follow-up approvals may replace it.
 */
export const FOLLOW_UP_GRACE_MS = 3 * 60 * 60_000;
const UNSTARTED = new Set(['queued', 'waiting', 'pending', 'requested']);

/** D10488: the keys of the FOLLOW_UP_JOBS that sat unstarted past the grace in this run's jobs, in FOLLOW_UP_JOBS order. */
export function followUpsPending(jobs, now) {
  if (!Array.isArray(jobs) || !Number.isFinite(now)) return [];
  return Object.entries(FOLLOW_UP_JOBS).filter(([, name]) => jobs.some((job) => job?.name === name && UNSTARTED.has(job.status)
    && now - Date.parse(job.created_at || job.started_at || '') > FOLLOW_UP_GRACE_MS)).map(([key]) => key);
}

const time = (value) => Date.parse(value || '');
const SHA = /^[0-9a-f]{40}$/;

/** When the run's deploy job started waiting on approval, or NaN when it is not waiting. */
function waitingSince(run, jobs) {
  const job = Array.isArray(jobs) ? jobs.find((j) => j?.name === DEPLOY_JOB && j.status === 'waiting') : undefined;
  if (job) return time(job.created_at || job.started_at || run.created_at);
  return run?.status === 'waiting' ? time(run.created_at) : NaN;
}

/**
 * `runs` is `GET /actions/workflows/cloudflare-worker-deploy.yml/runs?branch=main` newest first; `jobsByRun` maps a run
 * id to its jobs (`filter=all`), or to null when they could not be read, and has no entry for a run not read;
 * `main` is `{ sha, at }` of the `main` tip (the decision reads `sha`; `at` is reported), or null when it could not be read.
 */
export function releaseHealth({ runs, jobsByRun = {}, main = null, now }) {
  const unknown = { active: null, ageHours: null, lastPublishedSha: null, waitingApproval: false, followUpPending: [], verified: null, unmet: [], awaitingFollowUps: false, reasons: [] };
  if (!Array.isArray(runs) || !Number.isFinite(now)) return unknown;
  const own = runs.filter((run) => run?.head_branch === 'main')
    .sort((a, b) => time(b.created_at) - time(a.created_at));
  const waitingApproval = own.some((run) => now - waitingSince(run, jobsByRun[run.id]) > APPROVAL_GRACE_MS);
  const reasons = waitingApproval ? ['approval_pending'] : [];

  const last = lastPublished({ runs, jobsByRun });
  if (last.state === 'unreadable') return { ...unknown, waitingApproval, reasons };
  const tipKnown = Boolean(main && SHA.test(main.sha || ''));
  if (last.state === 'found') {
    // D10488: the published run's follow-ups that never started. Its jobs were read: it was found.
    const followUpPending = followUpsPending(jobsByRun[last.run.id], now);
    if (followUpPending.length) reasons.push('release_followup_pending');
    const unmet = unmetRequirements(jobsByRun[last.run.id]);
    const failed = unmet.some((row) => row.status === 'failed');
    if (failed) reasons.push('release_unverified');
    const wrong = followUpPending.length > 0 || failed;
    const state = { waitingApproval, followUpPending, verified: unmet.length === 0, unmet };
    const shippedAt = time(last.publishedAt);
    if (!Number.isFinite(shippedAt)) return { ...unknown, ...state, active: wrong || null, reasons };
    const found = { ...unknown, ...state, ageHours: Math.max(0, Math.floor((now - shippedAt) / 3_600_000)), lastPublishedSha: last.sha };
    // Missing evidence is not health: with nothing wrong named, an unmet requirement leaves the answer open.
    const settled = wrong || (unmet.length ? null : false);
    const awaitingFollowUps = settled === null;
    if (now - shippedAt <= RELEASE_MAX_AGE_MS) return { ...found, active: settled, awaitingFollowUps, reasons };
    if (!tipKnown) return { ...found, active: wrong || null, reasons };
    // Nothing newer on `main` is nothing to ship, however old the release. Every push to `main` starts a run of this
    // workflow, so a tip other than the published commit is newer than it. Commit times are not compared: the merge
    // queue builds a candidate before the run ahead of it starts, so a newer commit can carry an earlier time.
    const stale = main.sha !== last.run.head_sha;
    return { ...found, active: stale || settled, awaitingFollowUps, reasons: stale ? ['release_stale', ...reasons] : reasons };
  }
  // No listed run published. The last release is older than every listed run, so it is stale once the oldest listed
  // run is past the bound; a listing that spans less than the bound cannot say how old it is.
  const oldest = own.length ? time(own[own.length - 1].created_at) : NaN;
  if (!Number.isFinite(oldest) || now - oldest <= RELEASE_MAX_AGE_MS || !tipKnown) return { ...unknown, waitingApproval, reasons };
  return { ...unknown, active: true, waitingApproval, reasons: ['release_stale', ...reasons] };
}

/**
 * The release as one entry beside `workflowHealth`'s, for `opsScheduleHealth`. `awaiting` (D10489) marks a release
 * that was read and is not verified yet: it keeps an open alert open, but the read itself did not fail.
 */
export function releaseWorkflowResult(state) {
  return { workflow: DEPLOY_WORKFLOW, label: 'production release', readable: state.active !== null, awaiting: state.awaitingFollowUps === true, reasons: state.reasons, waiting: state.waitingApproval ? 1 : 0, ageHours: null };
}

/**
 * Read the evidence with `gh(path)` (a GitHub REST GET returning parsed JSON): the deploy runs on `main`, the jobs of
 * each run newest first until one published, and the `main` tip. A failed read leaves that piece unread, never empty.
 */
export async function readReleaseEvidence({ gh, repo }) {
  let runs = null;
  const jobsByRun = {};
  let main = null;
  try {
    const listing = await gh(`/repos/${repo}/actions/workflows/${DEPLOY_WORKFLOW}/runs?branch=main&per_page=${RELEASE_RUNS_READ}`);
    runs = Array.isArray(listing?.workflow_runs) ? listing.workflow_runs : null;
  } catch { runs = null; }
  for (const run of (runs || []).filter((r) => r?.head_branch === 'main').sort((a, b) => time(b.created_at) - time(a.created_at))) {
    if (!Number.isSafeInteger(run.id)) break;
    try {
      const body = await gh(`/repos/${repo}/actions/runs/${run.id}/jobs?filter=all&per_page=100`);
      jobsByRun[run.id] = Array.isArray(body?.jobs) ? body.jobs : null;
    } catch { jobsByRun[run.id] = null; }
    if (runPublished(jobsByRun[run.id]) !== false) break;
  }
  try {
    const tip = await gh(`/repos/${repo}/commits/main`);
    if (SHA.test(tip?.sha || '')) main = { sha: tip.sha, at: tip.commit?.committer?.date || null };
  } catch { main = null; }
  return { runs, jobsByRun, main };
}
