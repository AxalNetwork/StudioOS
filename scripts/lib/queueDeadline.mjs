/**
 * D5974: bounded, read-only current merge-queue evidence; no absent/partial read implies recovery.
 *
 * #10897: every refusal has a fixed reason code (`DEADLINE_REASONS`), so the log names the read that failed without
 * a PR title, a branch name or API text. The queue changing under the read is retried a bounded number of times.
 * A queue longer than the check budget is still judged: every candidate's age comes from one run listing, the checks
 * are read for the oldest ones, and the count not read is reported.
 */
import { queueDeadline } from './ciScorecard.mjs';
/** `candidates` is how many heads have their checks read in one poll, retries included; `attempts` is the whole read. */
export const DEADLINE_READ_LIMITS = Object.freeze({ pages: 3, checksPages: 2, candidates: 10, attempts: 3, retryMs: 2_000 });
/** Reason code -> what it says in the log and the step summary. Codes and sentences are fixed text. */
export const DEADLINE_REASONS = Object.freeze({
  repository_invalid: 'the repository name is not valid',
  warn_share_invalid: 'QUEUE_DEADLINE_WARN_SHARE must be greater than 0 and at most 1',
  rules_unreadable: "main's rules could not be read",
  rules_incomplete: "main's rules name no response deadline or no required check",
  queue_unreadable: 'the queue membership could not be read',
  queue_response_invalid: 'the queue membership answer had an unexpected shape',
  queue_entry_unreadable: 'a queue entry had no readable pull request or head',
  queue_page_limit: 'the queue has more pages than one check reads',
  queue_partial: 'Partial queue membership: fewer entries than the queue counts',
  queue_moved: 'the queue kept changing while it was read',
  runs_unreadable: 'the merge-queue CI runs could not be read',
  candidate_run_missing: 'a candidate has no CI run to measure its age from',
  alert_unreadable: 'the open alert could not be read',
  alert_unwritten: 'the alert could not be saved',
  notification_unconfirmed: 'the notification was not confirmed as delivered',
  unexpected: 'the check stopped on an unexpected error',
});
/** What an HTTP or GraphQL failure may add to its reason: a status, `timeout`, or one of GitHub's own error types. */
const GRAPHQL_TYPES = new Set(['RATE_LIMITED', 'FORBIDDEN', 'NOT_FOUND', 'INSUFFICIENT_SCOPES', 'SERVICE_UNAVAILABLE']);
export function readFailureDetail(error) {
  if (error?.name === 'TimeoutError') return 'timeout';
  const status = /^github_http_(\d{3})$/.exec(String(error?.message ?? ''));
  if (status) return `http_${status[1]}`;
  return GRAPHQL_TYPES.has(error?.graphqlType) ? `graphql_${error.graphqlType.toLowerCase()}` : null;
}
export class DeadlineReadError extends Error {
  constructor(reason, detail = null) {
    super(`${reason}${detail ? ` (${detail})` : ''}: ${DEADLINE_REASONS[reason]}`);
    this.reason = reason;
    this.detail = detail;
  }
}
/** Any error as `{ reason, detail }`, both fixed text; `fallback` names the stage of an error that has no code. */
export function deadlineFailure(error, fallback = 'unexpected') {
  return error instanceof DeadlineReadError ? { reason: error.reason, detail: error.detail } : { reason: fallback, detail: readFailureDetail(error) };
}
const reading = async (reason, read) => {
  try { return await read(); } catch (error) { throw error instanceof DeadlineReadError ? error : new DeadlineReadError(reason, readFailureDetail(error)); }
};

/** The refusals a second read can clear: the queue changed while it was read. */
const MOVING = new Set(['queue_moved', 'queue_partial']);
const SHA = /^[a-f0-9]{40}$/;
const query = `query($owner:String!,$name:String!,$cursor:String){repository(owner:$owner,name:$name){mergeQueue(branch:"main"){entries(first:100,after:$cursor){totalCount pageInfo{hasNextPage endCursor} nodes{headCommit{oid} pullRequest{number}}}}}}`;

/** The queue's built candidates now, and how many entries could not be read. Throws a reason in `MOVING` when it changes between pages. */
async function queueMembers(graph, owner, name) {
  const heads = [];
  let cursor = null, count = 0, total = null, unreadable = 0;
  for (let page = 0; page < DEADLINE_READ_LIMITS.pages; page++) {
    const r = await reading('queue_unreadable', () => graph(query, { owner, name, cursor }));
    const e = r?.repository?.mergeQueue?.entries;
    if (!e || !Array.isArray(e.nodes) || !Number.isSafeInteger(e.totalCount) || e.totalCount < 0 || typeof e.pageInfo?.hasNextPage !== 'boolean') throw new DeadlineReadError('queue_response_invalid');
    if (total !== null && total !== e.totalCount) throw new DeadlineReadError('queue_moved');
    total = e.totalCount;
    count += e.nodes.length;
    for (const n of e.nodes) {
      if (n?.headCommit === null) continue; // No candidate built yet; no response clock to measure.
      if (!Number.isSafeInteger(n?.pullRequest?.number) || n.pullRequest.number < 1 || !SHA.test(n.headCommit?.oid ?? '')) { unreadable += 1; continue; }
      heads.push({ sha: n.headCommit.oid, pr: n.pullRequest.number });
    }
    if (!e.pageInfo.hasNextPage) {
      if (count !== total) throw new DeadlineReadError('queue_partial');
      return { heads, unreadable };
    }
    if (!e.pageInfo.endCursor || e.pageInfo.endCursor === cursor) throw new DeadlineReadError('queue_response_invalid');
    cursor = e.pageInfo.endCursor;
  }
  throw new DeadlineReadError('queue_page_limit');
}

/** The newest merge-group CI runs, read until every head has one or the page bound is reached. */
async function queueRuns(rest, heads) {
  const runs = [];
  for (let page = 1; page <= DEADLINE_READ_LIMITS.pages; page++) {
    const list = await reading('runs_unreadable', () => rest(`actions/workflows/ci.yml/runs?event=merge_group&per_page=100&page=${page}`));
    if (!Array.isArray(list?.workflow_runs) || !Number.isSafeInteger(list.total_count)) throw new DeadlineReadError('runs_unreadable');
    runs.push(...list.workflow_runs);
    if (heads.every(h => runs.some(r => r.head_sha === h.sha)) || runs.length >= list.total_count) break;
  }
  return runs;
}

/** One head's latest checks, or null when they could not all be read: near its deadline it is then unknown, never green. */
async function headChecks(rest, sha) {
  try {
    const rows = [];
    for (let page = 1; page <= DEADLINE_READ_LIMITS.checksPages; page++) {
      const r = await rest(`commits/${sha}/check-runs?filter=latest&per_page=100&page=${page}`);
      if (!Array.isArray(r?.check_runs) || !Number.isSafeInteger(r.total_count)) return null;
      rows.push(...r.check_runs);
      if (rows.length >= r.total_count) return rows;
    }
  } catch { /* unread, below */ }
  return null;
}

/** When a head's response clock started: its first merge-group run. NaN when it has none, or one with no readable time. */
const requestedAt = (runs, sha) => {
  const at = runs.filter(r => r?.head_sha === sha).map(r => Date.parse(r.created_at));
  return at.length ? Math.min(...at) : NaN;
};

/**
 * The evidence `queueDeadlineState` judges, plus what was not read:
 *   notRead     current candidates whose checks were left out by the budget. The oldest are read first, and one near
 *               its deadline is still named, with its checks unknown
 *   incomplete  null, or the reason this read cannot say "none near the deadline"
 * `sleep` waits between attempts.
 */
export async function readDeadlineEvidence({ rest, graph, repo, sleep = ms => new Promise(r => setTimeout(r, ms)) }) {
  const [owner, name, ...extra] = String(repo).split('/');
  if (!owner || !name || extra.length || !/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new DeadlineReadError('repository_invalid');
  const rules = await reading('rules_unreadable', () => rest('rules/branches/main'));
  const deadlineMinutes = queueDeadline(rules);
  const required = Array.isArray(rules) ? rules.filter(r => r?.type === 'required_status_checks').flatMap(r => r.parameters?.required_status_checks ?? []) : null;
  if (!deadlineMinutes || !required?.length || required.some(r => typeof r.context !== 'string' || !r.context)) throw new DeadlineReadError('rules_incomplete');

  // Checks are kept across attempts, so the budget holds for the whole poll.
  const checks = new Map();
  const sample = async (runs, heads) => {
    const oldest = heads.map(h => ({ ...h, at: requestedAt(runs, h.sha) })).filter(h => Number.isFinite(h.at)).sort((a, b) => a.at - b.at);
    for (const h of oldest) {
      if (checks.has(h.sha) || checks.size >= DEADLINE_READ_LIMITS.candidates) continue;
      checks.set(h.sha, await headChecks(rest, h.sha));
    }
  };
  for (let attempt = 1; ; attempt++) {
    const last = attempt === DEADLINE_READ_LIMITS.attempts;
    let after, runs = [], moved = false;
    try {
      const before = await queueMembers(graph, owner, name);
      if (!before.heads.length) after = before;
      else {
        runs = await queueRuns(rest, before.heads);
        await sample(runs, before.heads);
        after = await queueMembers(graph, owner, name);
        // A head that appeared during the read was not sampled.
        moved = after.heads.some(h => !before.heads.some(b => b.sha === h.sha));
      }
    } catch (error) {
      if (!MOVING.has(error?.reason) || last) throw error;
      await sleep(DEADLINE_READ_LIMITS.retryMs * attempt);
      continue;
    }
    const runMissing = after.heads.some(h => !Number.isFinite(requestedAt(runs, h.sha)));
    if ((moved || runMissing) && !last) { await sleep(DEADLINE_READ_LIMITS.retryMs * attempt); continue; }
    return {
      runs: runs.map(r => ({ ...r, checks: checks.get(r.head_sha) ?? null })), activeHeads: after.heads, required, deadlineMinutes,
      notRead: after.heads.filter(h => !checks.has(h.sha)).length,
      incomplete: moved ? 'queue_moved' : after.unreadable ? 'queue_entry_unreadable' : runMissing ? 'candidate_run_missing' : null,
    };
  }
}

/** #10269: the job name both queue-deadline jobs carry (github-alerts.yml's schedule, queue-stalled.yml's workflow_run). */
export const DEADLINE_JOB_NAME = 'Merge queue deadline warning';
/**
 * #10269: when the previous queue-deadline check started, from the newest completed runs of the two workflows that
 * carry the job, reading at most `jobReads` job lists. Returns an ISO time, or null when it cannot be read; a null
 * never fails the check, it only makes the late line say the time is unreadable.
 */
export async function previousDeadlineCheck({ rest, currentRunId, jobReads = 10 }) {
  try {
    const lists = await Promise.all(['github-alerts.yml', 'queue-stalled.yml'].map(w => rest(`actions/workflows/${w}/runs?status=completed&per_page=20`)));
    const runs = lists.flatMap(l => (Array.isArray(l?.workflow_runs) ? l.workflow_runs : []))
      .filter(r => Number.isSafeInteger(r?.id) && String(r.id) !== String(currentRunId ?? '') && Number.isFinite(Date.parse(r.created_at)))
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)).slice(0, jobReads);
    for (const r of runs) {
      const { jobs } = await rest(`actions/runs/${r.id}/jobs?filter=latest&per_page=100`);
      const job = (Array.isArray(jobs) ? jobs : []).find(j => j?.name === DEADLINE_JOB_NAME && ['success', 'failure'].includes(j.conclusion));
      if (job && Number.isFinite(Date.parse(job.started_at))) return new Date(Date.parse(job.started_at)).toISOString();
    }
    return null;
  } catch { return null; }
}
