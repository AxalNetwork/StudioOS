#!/usr/bin/env node
/**
 * D10489 (#10489): prints the release record of one production deploy run, from GitHub Actions data only.
 *
 *   node scripts/release-record.mjs <run id> [--out <file.json>]
 *
 * Reads GITHUB_TOKEN or GH_TOKEN (`actions: read` is enough) and GITHUB_REPOSITORY. Prints the record as JSON, writes
 * it to `--out` as well, and appends the Markdown summary to GITHUB_STEP_SUMMARY when that is set (else to stderr).
 * RELEASE_DECISION, the admission job's `decision` output, saves reading it from that job's log.
 *
 * It writes nothing to GitHub. An unread piece is `unavailable` in the record. Exit 1 only on bad usage or when the
 * run itself could not be read; the record is still printed.
 */
import { appendFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { workerVersionId } from './lib/deployProvenance.mjs';
import { ADMISSION_JOB, DEPLOY_JOB, decisionFromLog, recordMarkdown, releaseRecord, runPublished } from './lib/releaseRecord.mjs';

const WORKFLOW_PATH = '.github/workflows/cloudflare-worker-deploy.yml';
const MAX_PAGES = 10;

/** Every row of a paged listing, or null when a page could not be read or the pages do not add up to `total_count`. */
async function listAll(get, path, key) {
  const rows = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const body = await get(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    if (!Array.isArray(body?.[key]) || !Number.isSafeInteger(body.total_count)) return null;
    rows.push(...body[key]);
    if (rows.length >= body.total_count) return rows;
    if (body[key].length === 0) return null;
  }
  return null;
}

/** `get(path)` returns parsed JSON and `getText(path)` text, each under `/repos/<repo>`; either may throw. */
export async function readRelease({ get, getText, runId, decision = null }) {
  const attempt = async (read) => { try { return await read(); } catch { return null; } };
  const row = await attempt(() => get(`/actions/runs/${runId}`));
  // Another workflow's run has none of these jobs: it is unreadable here, not a release that never shipped.
  const run = row?.id === runId && row.path === WORKFLOW_PATH ? row : null;
  if (!run) return releaseRecord({ run: null, jobs: null });
  const [jobs, artifacts] = await Promise.all([
    attempt(() => listAll(get, `/actions/runs/${runId}/jobs?filter=all`, 'jobs')),
    attempt(() => listAll(get, `/actions/runs/${runId}/artifacts`, 'artifacts')),
  ]);
  const logOf = async (name, wanted) => {
    const job = (jobs || []).filter((j) => j?.name === name && j.status === 'completed' && wanted(j)).sort((a, b) => (b.run_attempt || 0) - (a.run_attempt || 0))[0];
    return Number.isSafeInteger(job?.id) ? attempt(() => getText(`/actions/jobs/${job.id}/logs`)) : null;
  };
  const published = runPublished(jobs) === true;
  const decided = decision || (published ? null : decisionFromLog(await logOf(ADMISSION_JOB, (j) => j.conclusion === 'success'), run.head_sha));
  const versionId = published ? workerVersionId({ log: await logOf(DEPLOY_JOB, (j) => runPublished([j])) || '' }) : null;
  return releaseRecord({ run, jobs, artifacts, decision: decided, versionId });
}

async function main(argv) {
  const runId = /^[1-9]\d{0,15}$/.test(argv[0] || '') ? Number(argv[0]) : NaN;
  const out = argv[1] === '--out' ? argv[2] : null;
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!Number.isSafeInteger(runId) || (argv.length > 1 && !out) || !token || !/^[\w.-]+\/[\w.-]+$/.test(repo || '')) {
    console.error('Usage: release-record.mjs <run id> [--out <file.json>], with GITHUB_TOKEN and GITHUB_REPOSITORY set.');
    return 1;
  }
  const request = async (path, redirect) => {
    const response = await fetch(`https://api.github.com/repos/${repo}${path}`, { redirect, signal: AbortSignal.timeout(20_000),
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' } });
    if (!response.ok) throw new Error(`GitHub GET failed (${response.status}).`);
    return response;
  };
  const record = await readRelease({ runId, decision: process.env.RELEASE_DECISION || null,
    get: async (path) => (await request(path, 'error')).json(),
    // A log answers with a redirect to storage; fetch drops the token on the way to another origin.
    getText: async (path) => (await request(path, 'follow')).text() });
  const json = JSON.stringify(record, null, 2);
  console.log(json);
  if (out) writeFileSync(out, `${json}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${recordMarkdown(record)}\n`);
  else console.error(recordMarkdown(record));
  return record.candidate ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
