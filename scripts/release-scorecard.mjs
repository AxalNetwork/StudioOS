#!/usr/bin/env node
/**
 * D10497 (#10497): prints the release scorecard of the last seven days, from GitHub's own records only.
 *
 *   node scripts/release-scorecard.mjs
 *
 * Reads GITHUB_TOKEN or GH_TOKEN (`contents: read` and `actions: read`; `deployments: read` for the approval times,
 * which are `unavailable` without it) and GITHUB_REPOSITORY. Prints the scorecard as JSON and appends the Markdown
 * summary to GITHUB_STEP_SUMMARY when that is set (else to stderr).
 *
 * Every request is a GET. A listing that is capped, short or unread makes the measures that need it `unavailable`;
 * it is never read as a shorter list. Exit 1 on bad usage, or when the deploy runs themselves could not be listed;
 * the scorecard is still printed then.
 */
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { publishedAt, releaseRecord, runPublished } from './lib/releaseRecord.mjs';
import { rangeKey, rangesNeeded, releaseEntry, releaseScorecard, scorecardMarkdown } from './lib/releaseScorecard.mjs';
import { deployJobOf, letGoAt, publishingJobOf } from './lib/releaseTimings.mjs';
import { readRelease } from './release-record.mjs';

const DAY = 24 * 60 * 60_000;
export const WINDOW_MS = 7 * DAY;
/** How far before the window to look for the last publication before it. */
export const LOOKBACK_MS = 14 * DAY;
/** GitHub answers at most 1,000 rows of a filtered run listing, so ten full pages may be a cut list. */
const MAX_PAGES = 10;
/** Requests one read may make. Reads past it fail, so the measures they feed are `unavailable`. */
export const MAX_REQUESTS = 900;
const PAGE = 100;
const SHA = /^[0-9a-f]{40}$/;

/** One page's rows and total, or a throw when the answer has not the shape of a listing. */
function pageOf(body, key, totalKey = 'total_count') {
  if (!Array.isArray(body?.[key]) || !Number.isSafeInteger(body[totalKey])) throw new Error('Listing unreadable.');
  return { rows: body[key], total: body[totalKey] };
}

/** Every row of a paged listing. Throws when it is capped, or when its pages do not add up to its own total. */
async function listAll(get, path, key, totalKey) {
  const rows = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const got = pageOf(await get(`${path}${path.includes('?') ? '&' : '?'}per_page=${PAGE}&page=${page}`), key, totalKey);
    if (got.total >= MAX_PAGES * PAGE) throw new Error('Listing capped.');
    rows.push(...got.rows);
    if (rows.length >= got.total) return rows;
    if (!got.rows.length) throw new Error('Listing short.');
  }
  throw new Error('Listing capped.');
}

const second = (ms) => `${new Date(ms).toISOString().slice(0, 19)}Z`;
const runsPath = (workflow, from, to, more = '') => `/actions/workflows/${workflow}/runs?branch=main${more}&created=${second(from)}..${second(to)}`;

/** When the production environment let this run's deploy job go: ms, null when it has not, NaN when it cannot be read. */
async function readApproval(get, run, jobs) {
  const job = Array.isArray(jobs) ? deployJobOf(jobs) : null;
  if (!job || job.conclusion === 'skipped') return null;
  try {
    const rows = await get(`/deployments?environment=production&sha=${run.head_sha}&per_page=${PAGE}`);
    if (!Array.isArray(rows)) return NaN;
    // Four jobs of a run use this environment, and a commit can have two runs: the status names the job it is for.
    // The deploy job's is the oldest of its run, so the oldest is read first.
    for (const row of [...rows].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))) {
      const statuses = await get(`/deployments/${row.id}/statuses?per_page=${PAGE}`);
      if (!Array.isArray(statuses) || statuses.length >= PAGE) return NaN;
      if (statuses.some((s) => String(s?.log_url ?? '').endsWith(`/job/${job.id}`))) return letGoAt(statuses, row.created_at);
    }
    // None: the environment was never asked, unless the page is full and may be cut. For a job that did run,
    // `releaseTimings` reads null as unread.
    return rows.length >= PAGE ? NaN : null;
  } catch { return NaN; }
}

/**
 * The commits of `main` between two of its commits, oldest first, on the first-parent line: one per landing. Each
 * landed when the push that brought it did, so a commit pushed together with a later one has that push's time.
 */
async function readRange(get, from, to, pushedAt) {
  const path = `/compare/${from}...${to}`;
  const { status } = await get(`${path}?per_page=${PAGE}&page=1`);
  if (status !== 'ahead') return { status, commits: [] };
  const parents = new Map((await listAll(get, path, 'commits', 'total_commits')).map((row) => [row.sha, row.parents?.[0]?.sha]));
  const commits = [];
  let landedAt = null;
  for (let sha = to; sha !== from; sha = parents.get(sha)) {
    if (!parents.has(sha) || commits.length > parents.size) throw new Error('The range is not on main.');
    landedAt = pushedAt.get(sha) ?? landedAt;
    commits.unshift({ sha, landedAt });
  }
  return { status, commits };
}

/** `get(path)` returns parsed JSON and `getText(path)` text, each a GET under `/repos/<repo>`; either may throw. */
export async function readScorecard({ get: fetchJson, getText: fetchText, now }) {
  const window = { from: now - WINDOW_MS, to: now };
  const answers = new Map();
  let requests = 0;
  // One answer per path: the record reader asks again for jobs, artifacts and logs this one has read.
  const once = (read) => (path) => {
    if (!answers.has(path)) answers.set(path, (requests += 1) <= MAX_REQUESTS ? read(path) : Promise.reject(new Error('Request budget spent.')));
    return answers.get(path);
  };
  const [get, getText] = [once(fetchJson), once(fetchText)];
  const attempt = async (read) => { try { return await read(); } catch { return null; } };

  const listed = await attempt(() => listAll(get, runsPath('cloudflare-worker-deploy.yml', window.from, window.to), 'workflow_runs'));
  const smokeRuns = await attempt(() => listAll(get, runsPath('post-deploy-smoke.yml', window.from - 2 * DAY, window.to, '&event=schedule'), 'workflow_runs'));
  const tip = await attempt(async () => { const { sha } = await get('/commits/main'); return SHA.test(sha) ? sha : null; });
  if (!listed) return releaseScorecard({ window, releases: null, tip, smokeRuns });

  const pushedAt = new Map();
  const note = (rows) => rows.forEach((run) => { if (run.event === 'push') pushedAt.set(run.head_sha, Date.parse(run.created_at)); });
  const readEntry = async (run) => {
    answers.set(`/actions/runs/${run.id}`, Promise.resolve(run));
    const jobs = await attempt(() => listAll(get, `/actions/runs/${run.id}/jobs?filter=all`, 'jobs'));
    const published = runPublished(jobs) === true;
    const own = Date.parse(run.created_at) >= window.from || Date.parse(publishedAt(jobs) ?? '') >= window.from;
    let record = releaseRecord({ run, jobs });
    // The jobs alone classify most runs. The rest need the admission log, or (published) the artifacts and the log.
    if (own && (published || record.reason === 'decision_unreadable')) record = await readRelease({ get, getText, runId: run.id });
    const artifacts = published ? await attempt(() => listAll(get, `/actions/runs/${run.id}/artifacts`, 'artifacts')) : null;
    if (!own) return releaseEntry({ run, jobs, artifacts, record, now });
    const deployLog = published ? await attempt(() => getText(`/actions/jobs/${publishingJobOf(jobs).id}/logs`)) : null;
    return releaseEntry({ run, jobs, artifacts, record, deployLog, approvedAt: await readApproval(get, run, jobs), smokeRuns, now });
  };

  const releases = [];
  note(listed);
  for (const run of listed) releases.push(await readEntry(run));

  // Back to the last publication before the window. Admission refuses a candidate older than what production serves,
  // so no run older than that one can have published after it.
  let complete = false;
  const older = runsPath('cloudflare-worker-deploy.yml', window.from - LOOKBACK_MS, window.from - 1000);
  for (let page = 1; page <= MAX_PAGES && !complete; page += 1) {
    const got = await attempt(async () => pageOf(await get(`${older}&per_page=${PAGE}&page=${page}`), 'workflow_runs'));
    if (!got?.rows.length) break;
    note(got.rows);
    for (const run of got.rows) {
      const entry = await readEntry(run);
      releases.push(entry);
      complete = !entry.unread && entry.publications.length > 0 && entry.publications.at(-1) < window.from && entry.rolledBack === false;
      if (complete) break;
    }
  }

  const ranges = {};
  for (const [from, to] of complete ? rangesNeeded({ window, releases, tip }) : []) ranges[rangeKey(from, to)] = await attempt(() => readRange(get, from, to, pushedAt));
  return releaseScorecard({ window, releases, complete, ranges, tip, smokeRuns });
}

async function main() {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  if (process.argv.length > 2 || !token || !/^[\w.-]+\/[\w.-]+$/.test(repo || '')) {
    console.error('Usage: release-scorecard.mjs, with GITHUB_TOKEN and GITHUB_REPOSITORY set.');
    return 1;
  }
  const request = async (path, redirect) => {
    for (let tries = 1; ; tries += 1) {
      const response = await fetch(`https://api.github.com/repos/${repo}${path}`, { redirect, signal: AbortSignal.timeout(20_000),
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' } }).catch(() => null);
      if (response?.ok) return response;
      // One unread run makes a week's measures unavailable, so a passing server fault gets two more tries.
      if (tries === 3 || (response && response.status < 500)) throw new Error(`GitHub GET failed (${response?.status ?? 'network'}).`);
    }
  };
  const card = await readScorecard({ now: Date.now(),
    get: async (path) => (await request(path, 'error')).json(),
    // A log answers with a redirect to storage; fetch drops the token on the way to another origin.
    getText: async (path) => (await request(path, 'follow')).text() });
  console.log(JSON.stringify(card, null, 2));
  const summary = `${scorecardMarkdown(card)}\n`;
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  else console.error(summary);
  return card.candidates === 'unavailable' ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main();
}
