/**
 * D5501: require a main SHA and its six trusted Actions check results.
 *
 * D5501: admit a main commit with all six trusted Actions checks. D8932: that
 * commit is the tip, or an ancestor of it within a bound and not older than the
 * Worker production serves. D9253: a Worker built before the version route is
 * measured against the commit that added it. D10491: while it waits, a candidate
 * behind the tip stands down once a newer main commit has its six checks.
 */
import { resolve } from 'node:path';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { VERSION_PATH, versionVerdict } from './lib/deployProvenance.mjs';

const repo = 'AxalNetwork/StudioOS';
const workflows = {
  'ci.yml': ['frontend (build)', 'worker (typecheck)', 'api ↔ worker drift', 'test:drift (full suite)'],
  'migration-immutability.yml': ['applied migrations unchanged'],
  'gitleaks.yml': ['scan'],
};
const fullSha = /^[0-9a-f]{40}$/;
const apiRoot = `/repos/${repo}`;
// D8932: how far a verified candidate may trail the main tip and still ship.
export const MAX_BEHIND_COMMITS = 30;
export const MAX_BEHIND_MS = 6 * 60 * 60_000;
// D10041 (#10041): how long the Worker release's `--wait-for-decision` waits for a missing or pending check (95
// minutes before, D5501). Under a hosted-runner backlog main's CI can start more than 95 minutes after the push, so
// every candidate timed out and production stopped moving. The admission job's timeout-minutes (255) leaves a
// nominal 15 minutes for setup, the shadow provenance step and a polling round that is in flight at the deadline.
export const ADMISSION_WAIT_MS = 240 * 60_000;
// `--wait` keeps D5501's 95 minutes: the Meeting bot runs it inside its 125-minute whole deploy job.
export const CHECK_WAIT_MS = 95 * 60_000;
export const waitFor = mode => mode === '--wait-for-decision' ? ADMISSION_WAIT_MS : mode === '--wait' ? CHECK_WAIT_MS : 0;
// D10491 (#10491): the most API reads one polling round spends on the main commits ahead of a candidate. A round
// already reads up to nine (the tip, two comparisons, three workflows and their jobs) and repeats every minute.
export const MAX_NEWER_READS = 13;
// The workflow whose run ships a commit. A newer commit replaces a candidate only while its own run has not ended.
const RELEASE_WORKFLOW = 'cloudflare-worker-deploy.yml';
// D8932: the Worker production serves, as GET /api/public/version names it (D8073).
const DEPLOYED_VERSION_URL = `https://axal.vc${VERSION_PATH}`;
// D9253: GET /api/public/version arrived with this main commit (#8094, D8073). A Worker that answers
// that path with the generic API 404 was built before it, so it is older than this commit, and a
// candidate that descends from it is not older than production. Any other unreadable answer
// (timeout, 5xx, a malformed or null `sha`) still refuses a non-tip candidate.
export const VERSION_ROUTE_COMMIT = '4b837124b93c1c84c9dfd39ce2539b1b63ef22ef';
export const PRE_VERSION_ROUTE = 'pre-version-route';
// D9253: a runner's first request to axal.vc can draw Cloudflare's 403 HTML page (the post-deploy smoke
// retries for the same reason), and the lock recheck reads the version once. Retry only these statuses.
export const VERSION_READ_ATTEMPTS = 3;
export const VERSION_READ_RETRY_MS = 1_000;
const RETRY_STATUSES = new Set([403, 429, 500, 502, 503, 504]);
// D9253 part 3: the request the post-deploy smoke sends (scripts/check-spa-live.mjs fetchOnce), which reads
// this path from a runner; the admission's own request (no User-Agent, redirect: 'error') never did.
export const VERSION_READ_USER_AGENT = 'axal-spa-smoke/1.0';

// D9253: true only for the generic API 404 a pre-#8094 Worker returns for an unknown /api path.
export function servesNoVersionRoute(status, body) {
  if (status !== 404) return false;
  let v = null;
  try { v = typeof body === 'string' ? JSON.parse(body) : body; } catch { return false; }
  return !!v && typeof v === 'object' && Object.keys(v).length === 1 && v.detail === 'Not found';
}

function commitTime(commit) {
  const time = Date.parse(commit?.commit?.committer?.date ?? '');
  if (!Number.isFinite(time)) throw new Error('Commit time unreadable.');
  return time;
}

// GET /compare/{base}...{head}: `behind` means head is an ancestor of base, `ahead` that it descends from it.
async function compare(get, base, head) {
  const result = await get(`${apiRoot}/compare/${base}...${head}`);
  if (!['identical', 'ahead', 'behind', 'diverged'].includes(result?.status) || !Number.isSafeInteger(result.ahead_by) ||
      !Number.isSafeInteger(result.behind_by) || result.base_commit?.sha !== base) {
    throw new Error('Commit comparison unreadable.');
  }
  return result;
}

async function checkWorkflow(get, candidate, file, contexts) {
  const { workflow_runs: runs } = await get(`${apiRoot}/actions/workflows/${file}/runs?head_sha=${candidate}&event=push&branch=main&per_page=100`);
  return judgeRuns(get, candidate, file, contexts, runs);
}

// The rule for one workflow, over the runs GitHub listed for `candidate`.
async function judgeRuns(get, candidate, file, contexts, runs) {
  if (!Array.isArray(runs)) throw new Error('Workflow inventory unreadable.');
  if (!runs.length) return { file, state: 'missing' };
  // Do not fall back to a stale green result if the latest run is red or rerunning.
  const run = [...runs].sort((a, b) => b.id - a.id)[0];
  const { id, run_attempt: attempt } = run;
  if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(attempt) || attempt <= 0 ||
      run.path !== `.github/workflows/${file}` || run.repository?.full_name !== repo ||
      run.head_repository?.full_name !== repo || run.head_sha !== candidate || run.head_branch !== 'main' || run.event !== 'push') {
    return { file, state: 'untrusted' };
  }
  if (run.status === 'completed' && ['cancelled', 'timed_out', 'stale', 'action_required', 'startup_failure', 'skipped'].includes(run.conclusion)) {
    return { file, run: id, attempt, state: 'failed', conclusion: run.conclusion };
  }
  const { jobs } = await get(`${apiRoot}/actions/runs/${id}/attempts/${attempt}/jobs?per_page=100`);
  if (!Array.isArray(jobs)) throw new Error('Workflow jobs unreadable.');
  const evidence = { file, run: id, attempt, checks: [] };
  for (const context of contexts) {
    const matches = jobs.filter(job => job.name === context);
    if (matches.length > 1) return { ...evidence, state: 'untrusted', context };
    const job = matches[0];
    if (!job) return { ...evidence, state: 'missing', context };
    if (!Number.isSafeInteger(job.id) || job.id <= 0 || job.run_id !== id || job.run_attempt !== attempt || job.head_sha !== candidate || job.head_branch !== 'main') {
      return { ...evidence, state: 'untrusted', context };
    }
    if (job.status !== 'completed') return { ...evidence, state: 'pending', context };
    if (job.conclusion !== 'success') return { ...evidence, state: 'failed', context, conclusion: job.conclusion };
    evidence.checks.push({ context, job: job.id });
  }
  return { ...evidence, state: 'verified' };
}

// D10491: the main commits after `candidate`, newest first, along main's own (first-parent) line.
async function newerMainCommits(get, candidate, main, behind_by) {
  const ahead = await compare(get, candidate, main);
  const { commits } = ahead;
  if (ahead.status !== 'ahead' || ahead.behind_by !== 0 || ahead.ahead_by !== behind_by || !Array.isArray(commits)) {
    throw new Error('Newer commits unreadable.');
  }
  const known = new Map(commits.map(commit => [commit?.sha, commit]));
  const line = [];
  for (let sha = main; sha !== candidate;) {
    const parent = known.get(sha)?.parents?.[0]?.sha;
    if (!fullSha.test(parent ?? '') || line.includes(sha)) throw new Error('Newer commits unreadable.');
    line.push(sha);
    sha = parent;
  }
  return line;
}

// D10491: the newest commit ahead of `candidate` that passes all six checks by the candidate's own rule and whose release
// run has not ended, or null. A run that ended (cancelled while it waited, failed, stood down) ships nothing, so standing
// down for it could leave neither to ship.
// One listing says which commits have a CI run, and the rest of the reads stop at MAX_NEWER_READS. A null after the
// budget ran out only leaves the candidate on the path it was on. An unreadable answer throws, so it decides nothing.
async function newerVerified(get, candidate, main, behind_by) {
  let reads = 0;
  const read = path => { reads += 1; return get(path); };
  let releases;
  const line = await newerMainCommits(read, candidate, main, behind_by);
  const [[first, firstContexts], ...others] = Object.entries(workflows);
  const { workflow_runs: runs } = await read(`${apiRoot}/actions/workflows/${first}/runs?event=push&branch=main&per_page=100`);
  if (!Array.isArray(runs)) throw new Error('Workflow inventory unreadable.');
  for (const sha of line) {
    const own = runs.filter(run => run?.head_sha === sha);
    if (!own.length) continue;
    // One jobs read here; a commit that passes it needs a listing and a jobs read for each other workflow, and
    // the first one that passes them all needs the listing of release runs.
    if (reads + 1 > MAX_NEWER_READS) return null;
    if ((await judgeRuns(read, sha, first, firstContexts, own)).state !== 'verified') continue;
    if (reads + 2 * others.length + (releases ? 0 : 1) > MAX_NEWER_READS) return null;
    const rest = await Promise.all(others.map(([file, contexts]) => checkWorkflow(read, sha, file, contexts)));
    if (!rest.every(check => check.state === 'verified')) continue;
    releases ??= (await read(`${apiRoot}/actions/workflows/${RELEASE_WORKFLOW}/runs?event=push&branch=main&per_page=100`)).workflow_runs;
    if (!Array.isArray(releases)) throw new Error('Release runs unreadable.');
    if (releases.some(run => run?.head_sha === sha && typeof run.status === 'string' && run.status !== 'completed')) return sha;
  }
  return null;
}

async function readSha(readDeployed) {
  try {
    const sha = await readDeployed();
    if (sha === PRE_VERSION_ROUTE) return sha;
    return fullSha.test(sha ?? '') ? sha : null;
  } catch {
    return null;
  }
}

// D8932: `readDeployed` resolves the commit production serves; anything but a full SHA is unreadable.
// D10491: `standDown` is the admission job's rule only. The rechecks under the production lock leave it off: a job the
// owner approved must not fail because a newer candidate exists, and that candidate's pending job may be gone already.
export async function verifyCandidate(candidate, get, readDeployed = async () => null, { standDown = false } = {}) {
  if (!fullSha.test(candidate ?? '')) return { status: 'untrusted' };
  const tip = await get(`${apiRoot}/git/ref/heads/main`);
  if (tip.ref !== 'refs/heads/main' || tip.object?.type !== 'commit' || !fullSha.test(tip.object?.sha ?? '')) {
    throw new Error('Main ref unreadable.');
  }
  const main = tip.object.sha;
  let behind_by = 0, deployed;
  if (main === candidate) {
    // The tip keeps D5501's rule: it cannot be older than a main commit already served, so the read is evidence only.
    deployed = await readSha(readDeployed);
  } else {
    const ancestry = await compare(get, main, candidate);
    if (!['behind', 'identical'].includes(ancestry.status)) return { candidate, status: 'untrusted', main, comparison: ancestry.status };
    if (ancestry.status === 'behind') {
      if (ancestry.ahead_by !== 0 || ancestry.behind_by < 1 || ancestry.merge_base_commit?.sha !== candidate) {
        throw new Error('Commit comparison unreadable.');
      }
      behind_by = ancestry.behind_by;
      const lag = commitTime(ancestry.base_commit) - commitTime(ancestry.merge_base_commit);
      if (behind_by > MAX_BEHIND_COMMITS || lag > MAX_BEHIND_MS) return { candidate, status: 'superseded', main, behind_by };
    }
    deployed = await readSha(readDeployed);
    if (!deployed) return { candidate, status: 'unreadable', main, behind_by, deployed: null, reason: 'deployed version unreadable' };
    // D9253: a Worker without the version route is older than VERSION_ROUTE_COMMIT, so that commit is the floor.
    const floor = deployed === PRE_VERSION_ROUTE ? VERSION_ROUTE_COMMIT : deployed;
    if (floor !== candidate) {
      const progress = await compare(get, floor, candidate);
      if (!['ahead', 'identical'].includes(progress.status)) return { candidate, status: 'stale', main, behind_by, deployed };
    }
    if (standDown && behind_by > 0) {
      const newer = await newerVerified(get, candidate, main, behind_by);
      if (newer) return { candidate, status: 'superseded', main, behind_by, superseded_by: newer };
    }
  }
  const checks = await Promise.all(Object.entries(workflows).map(([file, contexts]) => checkWorkflow(get, candidate, file, contexts)));
  const terminal = checks.find(check => ['untrusted', 'failed'].includes(check.state));
  return { candidate, status: terminal ? 'blocked' : checks.every(check => check.state === 'verified') ? 'verified' : 'waiting',
    main, behind_by, deployed, checks };
}

async function main(candidate, mode) {
  const token = process.env.GH_TOKEN;
  // Only the initial Worker job consumes a decision. The shared write guards
  // and other workflows continue to require a verified candidate to exit zero.
  const decision = mode === '--wait-for-decision';
  const stage = process.env.STUDIOOS_RELEASE_CHECK;
  const run = process.env.GITHUB_RUN_ID, attempt = process.env.GITHUB_RUN_ATTEMPT;
  const identifiedRun = /^[1-9][0-9]*$/.test(run ?? '') && /^[1-9][0-9]*$/.test(attempt ?? '');
  if (process.env.GITHUB_REPOSITORY !== repo || process.env.GITHUB_REF !== 'refs/heads/main' ||
      !['push', 'workflow_dispatch'].includes(process.env.GITHUB_EVENT_NAME) || process.env.GITHUB_SHA !== candidate ||
      !fullSha.test(candidate ?? '') || !token || !['--wait', '--once', '--wait-for-decision'].includes(mode) ||
      (decision && (stage !== 'initial' || !identifiedRun || !process.env.GITHUB_OUTPUT || !process.env.GITHUB_STEP_SUMMARY))) {
    console.error('Production admission requires the canonical main workflow, exact SHA and Actions read access.');
    process.exitCode = 1;
    return;
  }
  async function get(path) {
    const response = await fetch(`https://api.github.com${path}`, { redirect: 'error', signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' } });
    if (!response.ok) throw new Error(`GitHub verification request failed (${response.status}).`);
    return response.json();
  }
  async function readDeployed() {
    for (let attempt = 1; ; attempt += 1) {
      let status = 0, body = '', type = '';
      try {
        const response = await fetch(DEPLOYED_VERSION_URL, { redirect: 'follow', signal: AbortSignal.timeout(10_000),
          headers: { 'User-Agent': VERSION_READ_USER_AGENT } });
        status = response.status;
        type = response.headers.get('content-type') ?? '';
        body = await response.text();
      } catch (error) {
        console.error(`deployed version: attempt ${attempt} failed (${error?.cause?.code ?? error?.name ?? 'error'})`);
        if (attempt >= VERSION_READ_ATTEMPTS) return null;
        await delay(VERSION_READ_RETRY_MS);
        continue;
      }
      if (servesNoVersionRoute(status, body)) return PRE_VERSION_ROUTE;
      const { sha, reason } = versionVerdict(status, body);
      if (sha) return sha;
      // D9253 part 3: name what the runner saw, so an unreadable admission says why. Status, type and reason only.
      console.error(`deployed version: attempt ${attempt} HTTP ${status} ${type.split(';')[0] || 'no content-type'}: ${reason}`);
      if (attempt >= VERSION_READ_ATTEMPTS || !RETRY_STATUSES.has(status)) return null;
      await delay(VERSION_READ_RETRY_MS);
    }
  }
  const deadline = Date.now() + waitFor(mode);
  let report;
  do {
    try { report = await verifyCandidate(candidate, get, readDeployed, { standDown: decision }); }
    catch { report = { candidate, status: 'unreadable' }; }
    if (!['waiting', 'unreadable'].includes(report.status) || Date.now() >= deadline) break;
    await delay(60_000);
  } while (Date.now() < deadline);
  console.log(JSON.stringify(report));
  // The commit that replaced this one: a newer verified candidate (D10491), or the tip it fell too far behind.
  const replacement = report.superseded_by ?? report.main;
  if (report.status === 'superseded' && report.candidate === candidate && /^[a-z-]+$/.test(stage ?? '') && identifiedRun) {
    console.log('::notice title=StudioOS release outcome v1::' +
      ['superseded', stage, run, attempt, report.candidate, replacement].join(' '));
  }
  if (decision && ['verified', 'superseded', 'stale'].includes(report.status)) {
    if (report.status === 'superseded') {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY,
        `### Deployment skipped\n\nCandidate \`${candidate}\` was superseded by \`${replacement}\` on main before admission.\n` +
        (report.superseded_by ? '\nThat newer commit already has all six required checks, so it is the one to ship.\n' : ''));
    }
    if (report.status === 'stale') {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY,
        `### Deployment skipped\n\nCandidate \`${candidate}\` is older than \`${report.deployed}\`, the version production serves.\n`);
    }
    appendFileSync(process.env.GITHUB_OUTPUT, `decision=${report.status}\n`);
    return;
  }
  if (report.status !== 'verified') process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main(process.argv[2], process.argv[3]);
}
