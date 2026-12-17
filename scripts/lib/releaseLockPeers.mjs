// D9053 (#9053): deploy and rollback hold separate concurrency groups, so they exclude each other here: a deploy waits while another run's rollback is underway, and a rollback that finds another run's deploy running yields (it does not act). Pure.
//
// Why two sides and not one lock: a job holds one concurrency group, and the
// release group (`studioos-production-release`) now keeps only the newest
// pending deploy (queue single), which would cancel a pending rollback in the
// same group. So the rollback has `studioos-production-rollback`, and these
// two rules restore mutual exclusion without a deadlock:
//
// - deploy: before any production read-modify-write (the retention ledger
//   restore, migrations, publish) it waits while another run's `rollback` job
//   is anything but `completed` or `waiting` (a rollback awaiting a reviewer
//   may never be approved, and touches nothing until it is).
// - rollback: immediately before deciding, if another run's `deploy` job is
//   `in_progress`, it decides in `report` mode instead of `act` and pages.
//
// Each job is `in_progress` before its first step runs, and each reads the
// other only after that, so in every interleaving at least one sees the other.
// The rollback never waits, so the two can never wait on each other.

/** The job names as cloudflare-worker-deploy.yml gives them. */
export const DEPLOY_JOB = 'build and deploy studioos Worker';
export const ROLLBACK_JOB = 'automatic rollback decision';
export const WORKFLOW_FILE = 'cloudflare-worker-deploy.yml';

/** Statuses of a rollback job a deploy waits for: everything that may still run without a person. */
export function rollbackUnderway(job) {
  return job?.name === ROLLBACK_JOB && job.status !== 'completed' && job.status !== 'waiting';
}

/** A deploy job that may be writing production right now. */
export function deployRunning(job) {
  return job?.name === DEPLOY_JOB && job.status === 'in_progress';
}

/**
 * The jobs of other runs that match `pick`.
 * @param runs [{ id, jobs: [{ id, name, status, html_url }] }]
 * @param ownRunId this run's id (its own jobs never count)
 */
export function peers(runs, pick, ownRunId) {
  const own = String(ownRunId ?? '');
  const out = [];
  for (const run of runs ?? []) {
    if (String(run?.id) === own) continue;
    for (const job of run?.jobs ?? []) if (pick(job)) out.push({ run: run.id, job: job.id, status: job.status, url: job.html_url ?? null });
  }
  return out;
}

/**
 * The mode the rollback decides in.
 * @param configured vars.RELEASE_ROLLBACK_MODE
 * @param running deploy peers, or null when they could not be read
 * @returns { mode, yielded, why }
 */
export function rollbackModeAfterPeers(configured, running) {
  const mode = configured === 'act' || configured === 'report' ? configured : 'off';
  if (mode !== 'act') return { mode, yielded: false, why: null };
  if (running === null) return { mode: 'report', yielded: true, why: 'the other deploy runs could not be read, so this rollback does not act' };
  if (running.length) return { mode: 'report', yielded: true, why: `a newer release is running (run ${running.map((p) => p.run).join(', ')}), so this rollback does not act: that release replaces the build, or fix forward if it fails` };
  return { mode, yielded: false, why: null };
}

/**
 * Wait until no other run's rollback is underway.
 * @param read async () => runs with jobs; throws on an unreadable answer
 * @param sleep async (ms) => void
 * @returns { ok: true, polls } | { ok: false, polls, why, blocking }
 */
export async function waitForRollbacks({ read, sleep, ownRunId, pollMs = 30_000, maxPolls = 62, maxErrors = 5 }) {
  let errors = 0;
  let blocking = [];
  for (let poll = 1; poll <= maxPolls; poll++) {
    let runs;
    try { runs = await read(); errors = 0; }
    catch {
      errors++;
      if (errors >= maxErrors) return { ok: false, polls: poll, why: `the other runs could not be read ${errors} times in a row`, blocking };
      await sleep(pollMs);
      continue;
    }
    blocking = peers(runs, rollbackUnderway, ownRunId);
    if (!blocking.length) return { ok: true, polls: poll };
    if (poll < maxPolls) await sleep(pollMs);
  }
  return { ok: false, polls: maxPolls, why: 'a rollback was still underway when the wait ran out', blocking };
}

// D10496 (#10496): peer discovery reads every unfinished run of the deploy
// workflow, by status and to the last page, instead of one page of the 50
// newest runs. A short, malformed or runaway listing throws (unreadable), so
// `waitForRollbacks` fails closed and `rollbackModeAfterPeers` gets null
// (report); it is never read as "no peer".

/** The run statuses GitHub gives a run that has not finished. */
export const UNFINISHED_STATUSES = ['queued', 'in_progress', 'waiting', 'pending', 'requested'];
export const RUNS_PER_PAGE = 100;
/** Pages read per status before the listing counts as runaway (1,000 runs). */
export const MAX_RUN_PAGES = 10;

const isRunId = (id) => Number.isSafeInteger(id) && id > 0;

/**
 * Every unfinished run of the workflow, once each, newest listing order kept.
 * @param get async (path) => parsed JSON; throws on an HTTP failure
 * @returns [{ id, status }]
 */
export async function listUnfinishedRuns(get, { workflow = WORKFLOW_FILE, statuses = UNFINISHED_STATUSES, perPage = RUNS_PER_PAGE, maxPages = MAX_RUN_PAGES } = {}) {
  const seen = new Map();
  for (const status of statuses) {
    const ids = new Set();
    let first = null;
    for (let page = 1; ; page++) {
      if (page > maxPages) throw new Error(`Runs unreadable: more than ${maxPages} pages of ${status} runs.`);
      const listed = await get(`/actions/workflows/${workflow}/runs?status=${status}&per_page=${perPage}&page=${page}`);
      const runs = listed?.workflow_runs;
      const total = listed?.total_count;
      if (!Array.isArray(runs) || !Number.isSafeInteger(total) || total < 0) throw new Error('Runs unreadable.');
      // A run that finishes between two pages shifts a later run onto a page
      // already read, where it would be missed; a count that moved is unreadable
      // and the caller reads again.
      first ??= total;
      if (total !== first) throw new Error(`Runs unreadable: the ${status} count changed during the read.`);
      for (const r of runs) {
        if (!isRunId(r?.id)) throw new Error('Runs unreadable: a run without an id.');
        ids.add(r.id);
        if (!seen.has(r.id)) seen.set(r.id, { id: r.id, status: r.status ?? status });
      }
      if (ids.size >= total) break;
      // A page short of a full one ends the listing; fewer runs than total_count
      // says is a truncated answer, not a complete one.
      if (runs.length < perPage) throw new Error(`Runs unreadable: ${ids.size} of ${total} ${status} runs listed.`);
    }
  }
  return [...seen.values()];
}

/**
 * The unfinished runs with their latest jobs, the input `peers` takes.
 * @param get as for listUnfinishedRuns
 * @returns [{ id, jobs }]
 */
export async function readPeerRuns(get, options = {}) {
  const runs = [];
  for (const run of await listUnfinishedRuns(get, options)) {
    const jobs = await get(`/actions/runs/${run.id}/jobs?filter=latest&per_page=100`);
    if (!Array.isArray(jobs?.jobs)) throw new Error('Jobs unreadable.');
    runs.push({ id: run.id, jobs: jobs.jobs });
  }
  return runs;
}
