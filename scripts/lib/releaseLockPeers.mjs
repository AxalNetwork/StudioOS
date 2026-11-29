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
