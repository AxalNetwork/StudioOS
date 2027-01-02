#!/usr/bin/env node
/**
 * D10206 (#10206): the commit production should serve, for the scheduled smoke's `SMOKE_EXPECT_SHA`.
 *
 *   GH_TOKEN=<actions: read> GITHUB_REPOSITORY=<owner/repo> node scripts/production-expected-sha.mjs
 *
 * It is the newest run of the production deploy workflow whose publish step succeeded and that automatic rollback has
 * not taken off production since. What published is `lib/releaseRecord.mjs`'s answer. Main's tip is never the answer:
 * main is often ahead of production.
 *
 * Reads the GitHub Actions API only, and neither production host. Prints one JSON line and writes `sha` and
 * `rolled_back` (the newer commits it passed over, space separated) to GITHUB_OUTPUT. When a run that may be the
 * answer cannot be read it writes neither and exits 1: an older release is never offered in its place.
 */
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { wasRolledBack } from './lib/releaseIdentity.mjs';
import { publishedAt, runPublished } from './lib/releaseRecord.mjs';
import { markerName } from './lib/releaseRollback.mjs';

const RUNS = '/actions/workflows/cloudflare-worker-deploy.yml/runs?branch=main&per_page=100';
/** How far back it looks, 100 runs a page. A day of merges makes over a hundred runs, and most publish nothing. */
export const MAX_RUN_PAGES = 3;
const SHA = /^[0-9a-f]{40}$/;

/** The rows of a listing that fits one page, or an error: a cut listing is not evidence of absence. */
async function listing(get, path, key) {
  const body = await get(path);
  if (!Array.isArray(body?.[key]) || body.total_count !== body[key].length) throw new Error(`the ${key} listing is incomplete`);
  return body[key];
}

/** The deploy runs on main, newest first, a page at a time. */
async function* deployRuns(get) {
  for (let page = 1; page <= MAX_RUN_PAGES; page += 1) {
    const runs = (await get(`${RUNS}&page=${page}`))?.workflow_runs;
    if (!Array.isArray(runs)) throw new Error('the deploy runs could not be read');
    yield* runs.filter((run) => run?.head_branch === 'main').sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    if (runs.length < 100) return;
  }
}

/** `get(path)` returns parsed JSON under `/repos/<repo>` and may throw. Resolves to `{ sha, rolledBack }` or throws. */
export async function expectedRelease(get) {
  const rolledBack = [];
  let looked = 0;
  for await (const run of deployRuns(get)) {
    looked += 1;
    const jobs = await listing(get, `/actions/runs/${run.id}/jobs?filter=all&per_page=100`, 'jobs');
    if (!runPublished(jobs)) continue;
    const sha = run.head_sha;
    if (!SHA.test(sha ?? '')) throw new Error(`run ${run.id} names no commit`);
    const markers = await listing(get, `/actions/artifacts?name=${markerName(sha)}&per_page=100`, 'artifacts');
    const undone = wasRolledBack({ markers, publishedAt: publishedAt(jobs) });
    if (undone === null) throw new Error(`whether run ${run.id} was rolled back could not be read`);
    if (!undone) return { sha, rolledBack: rolledBack.filter((other) => other !== sha) };
    rolledBack.push(sha);
  }
  throw new Error(`none of the newest ${looked} deploy runs is a release that is still published`);
}

async function main(env) {
  const token = env.GH_TOKEN || env.GITHUB_TOKEN;
  if (!token || !/^[\w.-]+\/[\w.-]+$/.test(env.GITHUB_REPOSITORY || '')) throw new Error('GH_TOKEN and GITHUB_REPOSITORY are required');
  const { sha, rolledBack } = await expectedRelease(async (path) => {
    const response = await fetch(`https://api.github.com/repos/${env.GITHUB_REPOSITORY}${path}`, { redirect: 'error', signal: AbortSignal.timeout(20_000),
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' } });
    if (!response.ok) throw new Error(`GitHub GET failed (HTTP ${response.status})`);
    return response.json();
  });
  console.log(JSON.stringify({ sha, rolled_back: rolledBack }));
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `sha=${sha}\nrolled_back=${rolledBack.join(' ')}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await main(process.env); } catch (error) {
    console.error(`::error title=Expected release unknown::${String(error?.message ?? error).split('\n')[0]}`);
    process.exitCode = 1;
  }
}
