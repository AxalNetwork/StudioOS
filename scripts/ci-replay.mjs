#!/usr/bin/env node
/**
 * D5506 part 2 (#5506): saves one merge-queue window to a file, and replays saved windows offline.
 *
 *   node scripts/ci-replay.mjs collect --start <ISO> --end <ISO> --out window.json [--entries N --deadline N] [--pr-sample 40]
 *   node scripts/ci-replay.mjs report window.json [--start <ISO> --end <ISO>] [--deadline N] [--json]
 *   node scripts/ci-replay.mjs compare before.json after.json [--json]
 *
 * `collect` needs GITHUB_REPOSITORY and GITHUB_TOKEN and sends only GET requests. Behind a proxy set NODE_USE_ENV_PROXY=1.
 * The API gives today's queue settings, never past ones: pass --entries and --deadline for a window under older settings.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { QUEUE_WORKFLOWS, evenlySpaced, mergeCommit, queueEntries } from './lib/ciScorecard.mjs';
import { SCHEMA, compare, renderCohort, renderComparison, replay, slimRun } from './lib/ciReplay.mjs';

const PAGE = 100;
// GitHub lists at most 1000 runs for one filter.
const LIST_PAGES = 10;
// Listings reach this far past each edge, so a candidate's sibling workflows are never cut off; `replay` trims by request time.
const PAD = 10 * 60_000;
const PR_NUMBER = /^gh-readonly-queue\/main\/pr-(\d+)-/;

async function pages(get, path, limit, list) {
  const rows = [];
  for (let page = 1; page <= limit; page++) {
    const body = await get(`${path}${path.includes('?') ? '&' : '?'}per_page=${PAGE}&page=${page}`);
    const items = list(body);
    if (!Array.isArray(items)) throw new Error('GitHub returned an unexpected list response');
    rows.push(...items);
    if (items.length < PAGE) return { rows, complete: !(body.total_count > rows.length) };
  }
  return { rows, complete: false };
}

/** `work` over every item, at most eight at a time, results in item order. */
async function each(items, work, size = 8) {
  const out = Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await work(items[i]); }
  }));
  return out;
}

/** Reads one window through `get(path)`. What could not be read is counted in `coverage`, never dropped silently. */
export async function collect({ get, start, end, now, entries = null, deadline = null, prSample = 40 }) {
  const [from, to] = [Date.parse(start), Date.parse(end)];
  if (!(from < to)) throw new Error('--start must be before --end');
  if (to > now) throw new Error('--end is in the future');
  const coverage = { incompleteListings: [], unreadJobs: 0, unreadTimelines: 0 };
  const range = (a, b) => encodeURIComponent(`${new Date(a).toISOString()}..${new Date(b).toISOString()}`);
  const listing = async (file, event, a, b) => {
    const found = await pages(get, `actions/workflows/${file}/runs?event=${event}&created=${range(a, b)}`, LIST_PAGES, v => v.workflow_runs);
    if (!found.complete) coverage.incompleteListings.push(`${file} ${event}`);
    return found.rows;
  };
  const withJobs = async run => {
    try {
      const found = await pages(get, `actions/runs/${run.id}/jobs?filter=all`, LIST_PAGES, v => v.jobs);
      if (found.complete) return slimRun(run, found.rows);
    } catch { /* counted below */ }
    coverage.unreadJobs++;
    return slimRun(run);
  };

  const queue = [];
  for (const path of QUEUE_WORKFLOWS) queue.push(...await listing(path.split('/').pop(), 'merge_group', from - PAD, to + PAD));
  const runs = (await each(queue, withJobs)).flat();

  const numbers = [...new Set(queue.map(r => Number(PR_NUMBER.exec(r.head_branch || '')?.[1])).filter(Number.isSafeInteger))];
  const prs = (await each(numbers, async number => {
    try {
      const { rows: events, complete } = await pages(get, `issues/${number}/timeline`, LIST_PAGES, v => v);
      if (!complete) throw new Error('timeline too long');
      return { number, mergedAt: events.findLast(e => e.event === 'merged')?.created_at ?? null, mergeCommit: mergeCommit(events), allEntries: queueEntries(events) };
    } catch { coverage.unreadTimelines++; return null; }
  })).filter(Boolean);

  const prRuns = prSample > 0 ? (await each(evenlySpaced(await listing('ci.yml', 'pull_request', from, to), prSample), withJobs)).flat() : [];

  let settings = { entries, deadlineMinutes: deadline, source: 'given by the operator' };
  if (entries === null && deadline === null) {
    const queueRule = (await get('rules/branches/main')).find(r => r.type === 'merge_queue')?.parameters;
    settings = { entries: queueRule?.max_entries_to_build ?? null, deadlineMinutes: queueRule?.check_response_timeout_minutes ?? null, source: 'live when collected' };
  }
  return { schema: SCHEMA, window: { start: new Date(from).toISOString(), end: new Date(to).toISOString() }, observedAt: new Date(now).toISOString(), settings, coverage, runs, prs, prRuns };
}

function parse(argv) {
  const files = [], options = {};
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) { files.push(argv[i]); continue; }
    const name = argv[i].slice(2);
    if (name === 'json') { options.json = true; continue; }
    if (!['start', 'end', 'out', 'entries', 'deadline', 'pr-sample'].includes(name)) throw new Error(`Unknown option --${name}`);
    const value = argv[++i];
    if (value === undefined || value.startsWith('--')) throw new Error(`--${name} needs a value`);
    if (['entries', 'deadline', 'pr-sample'].includes(name)) {
      if (!/^\d+$/.test(value) || (name !== 'pr-sample' && Number(value) === 0)) throw new Error(`--${name} needs a whole number`);
      options[name] = Number(value);
    } else {
      if (name !== 'out' && !Number.isFinite(Date.parse(value))) throw new Error(`--${name} needs an ISO time`);
      options[name] = value;
    }
  }
  return { files, options };
}

const load = file => JSON.parse(readFileSync(file, 'utf8'));

export async function main([command, ...argv], env = process.env) {
  const { files, options } = parse(argv);
  if (command === 'collect') {
    const { GITHUB_REPOSITORY: repo, GITHUB_TOKEN: token } = env;
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo || '') || !token) throw new Error('GITHUB_REPOSITORY and GITHUB_TOKEN are required');
    if (!options.start || !options.end || !options.out) throw new Error('collect needs --start, --end and --out');
    let requests = 0;
    const get = async path => {
      requests++;
      const response = await fetch(`https://api.github.com/repos/${repo}/${path}`, { signal: AbortSignal.timeout(30_000),
        headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' } });
      if (!response.ok) throw new Error(`GitHub API returned HTTP ${response.status} for ${path.split('?')[0]}`);
      return response.json();
    };
    const snapshot = await collect({ get, start: options.start, end: options.end, now: Date.now(), entries: options.entries ?? null, deadline: options.deadline ?? null, prSample: options['pr-sample'] ?? 40 });
    writeFileSync(options.out, `${JSON.stringify(snapshot)}\n`);
    return `Saved ${snapshot.runs.length} queue run rows, ${snapshot.prs.length} PRs and ${snapshot.prRuns.length} pull-request run rows to ${options.out} (${requests} GET requests).`;
  }
  if (command === 'report' && files.length === 1) {
    const cohort = replay(load(files[0]), options);
    return options.json ? JSON.stringify(cohort, null, 2) : renderCohort(cohort);
  }
  if (command === 'compare' && files.length === 2) {
    if (options.start || options.end || options.deadline) throw new Error('compare replays each snapshot at its own window and settings');
    const [before, after] = files.map(f => replay(load(f)));
    return options.json ? JSON.stringify({ before, after, ...compare(before, after) }, null, 2) : renderComparison(before, after);
  }
  throw new Error('Usage: ci-replay.mjs collect | report <file> | compare <before> <after> (see the header of this file)');
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2)).then(console.log, error => { console.error(error.message); process.exitCode = 1; });
}
