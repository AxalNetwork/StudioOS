#!/usr/bin/env node
/**
 * D10422 (#10422): keeps one maintenance issue per container image from the weekly scan of main. The rules are
 * `lib/imageScanAlert.mjs`; this is the half that reads the report files and calls GitHub.
 *
 *   node scripts/image-scan-alert.mjs <folder>
 *
 * Reads `<folder>/image-scan-<image>/scan.json` for every image. Needs GITHUB_TOKEN (issues: write),
 * GITHUB_REPOSITORY and GITHUB_RUN_ID. A report that is missing or not recognised leaves the image's issue as it
 * is and fails the run, after the other images are handled.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { IMAGES, decide, issueFor, readReport } from './lib/imageScanAlert.mjs';

const MAX_PAGES = 50;

export function githubApi({ token, base = 'https://api.github.com', fetcher = fetch }) {
  return async (path, init = {}) => {
    const res = await fetcher(base + path, {
      ...init, redirect: 'error', signal: AbortSignal.timeout(20_000),
      headers: {
        authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28',
        ...(init.body ? { 'content-type': 'application/json' } : {}),
      },
    });
    if (!res.ok) throw new Error(`github_http_${res.status}`);
    return res.json();
  };
}

/** Every open issue. A list that cannot be read to its end throws: a missed issue would become a duplicate. */
async function openIssues(api, root) {
  const rows = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const items = await api(`${root}/issues?state=open&sort=created&direction=asc&per_page=100&page=${page}`);
    if (!Array.isArray(items)) throw new Error('issues_unreadable');
    rows.push(...items);
    if (items.length < 100) return rows;
  }
  throw new Error('issues_unreadable');
}

/** Applies one action per image and returns `{ image, action, reason }` for each. */
export async function run({ api, repository, runUrl, read, log = console.log }) {
  const root = `/repos/${repository}`;
  const issues = await openIssues(api, root);
  const send = (method, path, body) => api(root + path, { method, body: JSON.stringify(body) });
  const results = [];
  for (const image of Object.keys(IMAGES)) {
    let raw = '';
    try { raw = read(image); } catch { /* a missing file is an unreadable report */ }
    const act = decide(image, readReport(image, raw), issueFor(image, issues), runUrl);
    if (act.action === 'open') await send('POST', '/issues', { title: act.title, body: act.body, labels: act.labels });
    if (act.action === 'update') await send('PATCH', `/issues/${act.number}`, { body: act.body });
    if (act.comment) await send('POST', `/issues/${act.number}/comments`, { body: act.comment });
    if (act.action === 'close') await send('PATCH', `/issues/${act.number}`, { state: 'closed', state_reason: 'completed' });
    log(`${image}: ${act.action}${act.number ? ` #${act.number}` : ''}${act.reason ? ` (${act.reason})` : ''}`);
    results.push({ image, action: act.action, reason: act.reason ?? null });
  }
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repository, GITHUB_RUN_ID: runId, GITHUB_API_URL: base } = process.env;
  const folder = process.argv[2];
  if (!token || !repository || !runId || !folder) {
    console.error('usage: GITHUB_TOKEN, GITHUB_REPOSITORY and GITHUB_RUN_ID set, then image-scan-alert.mjs <folder>');
    process.exit(2);
  }
  const results = await run({
    api: githubApi({ token, base }), repository, runUrl: `https://github.com/${repository}/actions/runs/${runId}`,
    read: image => readFileSync(join(folder, `image-scan-${image}`, 'scan.json'), 'utf8'),
  });
  if (results.some(r => r.action === 'unknown')) process.exitCode = 1;
}
