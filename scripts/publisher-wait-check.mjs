#!/usr/bin/env node
// D10495 (#10495): reads the newest main runs of the production deploy workflow and reports, per unfinished run, the approval wait, the runner wait and the release-lock holder; with --alert, reconciles one `[alert] approved production release has no runner` issue. Rules in `lib/publisherWait.mjs`.
//
// Usage:
//   node scripts/publisher-wait-check.mjs           # JSON to stdout, no writes
//   node scripts/publisher-wait-check.mjs --alert   # also opens, updates or closes the issue
//
// Reads GITHUB_TOKEN (actions: read, deployments: read; issues: write for
// --alert) and GITHUB_REPOSITORY. Without deployments: read the approval time
// is unreadable and every approved run reports `unknown`: the issue is then
// left as it is. A failed read exits 1 and changes no issue.

import { transition } from './lib/githubAlerts.mjs';
import { WORKFLOW_FILE } from './lib/releaseLockPeers.mjs';
import { ALERT_TITLE, alertActive, alertBody, approvalTime, publisherWait } from './lib/publisherWait.mjs';

const RUNS_READ = 20;

async function main() {
  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  const alert = process.argv.includes('--alert');
  if (!token || !/^[\w.-]+\/[\w.-]+$/.test(repo ?? '')) {
    console.error('Usage: publisher-wait-check.mjs [--alert], with GITHUB_TOKEN and GITHUB_REPOSITORY set.');
    process.exitCode = 1;
    return;
  }
  const gh = async (path, init = {}) => {
    const response = await fetch(`https://api.github.com/repos/${repo}${path}`, { redirect: 'error', signal: AbortSignal.timeout(15_000), ...init,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' } });
    if (!response.ok) { const e = new Error(`GitHub ${init.method ?? 'GET'} failed (${response.status}).`); e.status = response.status; throw e; }
    return response.status === 204 ? null : response.json();
  };
  const jobsOf = async (id, filter) => {
    const page = await gh(`/actions/runs/${id}/jobs?filter=${filter}&per_page=100`);
    if (!Array.isArray(page?.jobs)) throw new Error('Jobs unreadable.');
    return page.jobs;
  };

  const listed = await gh(`/actions/workflows/${WORKFLOW_FILE}/runs?branch=main&per_page=${RUNS_READ}`);
  if (!Array.isArray(listed?.workflow_runs)) throw new Error('Runs unreadable.');
  const open = listed.workflow_runs.filter((r) => r?.status !== 'completed');

  // The release lock: another run whose deploy job is in progress.
  let peerRuns = null;
  try { peerRuns = await Promise.all(open.map(async (r) => ({ id: r.id, jobs: await jobsOf(r.id, 'latest') }))); }
  catch { peerRuns = null; }

  const now = Date.now();
  const results = [];
  for (const run of open) {
    let jobs = null;
    try { jobs = await jobsOf(run.id, 'all'); } catch { jobs = null; }
    let approvedAt = NaN;
    try {
      const deployments = await gh(`/deployments?environment=production&sha=${encodeURIComponent(run.head_sha)}&per_page=100`);
      // The run's deployment: created at or after the run, the earliest such.
      const mine = (Array.isArray(deployments) ? deployments : [])
        .filter((d) => Date.parse(d?.created_at) >= Date.parse(run.created_at))
        .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))[0];
      if (mine) approvedAt = approvalTime(await gh(`/deployments/${mine.id}/statuses?per_page=100`), mine.created_at);
    } catch { approvedAt = NaN; }
    results.push(publisherWait({ run, jobs, approvedAt, peerRuns, now }));
  }
  const active = alertActive(results);
  console.log(JSON.stringify({ kind: 'publisher-wait', readAt: new Date(now).toISOString(), active, runs: results }, null, 2));
  if (!alert) return;

  let issue = null;
  for (let page = 1; page <= 10; page++) {
    const rows = await gh(`/issues?state=open&per_page=100&page=${page}`);
    if (!Array.isArray(rows)) throw new Error('Issues unreadable.');
    issue = rows.find((i) => !i.pull_request && i.title === ALERT_TITLE) ?? null;
    if (issue || rows.length < 100) break;
  }
  const runUrl = process.env.GITHUB_RUN_ID ? `${process.env.GITHUB_SERVER_URL || 'https://github.com'}/${repo}/actions/runs/${process.env.GITHUB_RUN_ID}` : null;
  const step = transition(active, Boolean(issue));
  if (step === 'open') {
    await gh('/issues', { method: 'POST', body: JSON.stringify({ title: ALERT_TITLE, body: alertBody(results, { runUrl, now }) }) });
  } else if (step === 'close') {
    await gh(`/issues/${issue.number}/comments`, { method: 'POST', body: JSON.stringify({ body: 'A later read shows a runner or a finished job; closing (D10495).' }) });
    await gh(`/issues/${issue.number}`, { method: 'PATCH', body: JSON.stringify({ state: 'closed', state_reason: 'completed' }) });
  } else if (active === true && issue) {
    const body = alertBody(results, { runUrl, now });
    if (body !== issue.body) await gh(`/issues/${issue.number}`, { method: 'PATCH', body: JSON.stringify({ body }) });
  }
  console.log(`[publisher-wait] alert ${step}`);
}

main().catch((e) => {
  console.error(`::error::publisher-wait read failed (${e?.status ?? 'unreadable'}); no issue changed`);
  process.exitCode = 1;
});
