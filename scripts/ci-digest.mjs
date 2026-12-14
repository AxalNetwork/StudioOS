#!/usr/bin/env node
/** D5619: update one CI digest comment using only trusted base scripts; every error exits zero. */
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { collectEvidence, boundedBody } from './lib/ciFailureCollector.mjs';
import { digest, render, MARKER } from './lib/ciDigest.mjs';

export function githubApi({ repo = process.env.GITHUB_REPOSITORY, token = process.env.GITHUB_TOKEN, fetcher = fetch, maxRequests = 150 } = {}) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('invalid repository');
  let requests = 0;
  return async (method, path, body) => {
    if (++requests > maxRequests) throw new Error('request cap');
    const res = await fetcher(`https://api.github.com/repos/${repo}/${path}`, { method,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    if (!res.ok) throw new Error(`GitHub HTTP ${res.status}`);
    return res.status === 204 ? null : res.json();
  };
}
/** D5502: independent request counters preserve the publication reserve. */
export function digestClients(options = {}) {
  return { api: githubApi(options), evidenceApi: githubApi(options) };
}
/** D5502: use actual Actions job names for setup/build rows; retain prior evidence on collection failure. */
export function artifactForDigest(evidence, headSha, previous = null) {
  if (!evidence) return previous;
  return { headSha, failures: [...evidence.shared, ...evidence.own, ...evidence.unknown].map(f => ({
    job: f.job || `suite (${f.part})`, id: f.id, testNames: [f.test], repro: f.repro, excerpt: f.excerpt,
  })) };
}
async function pages(api, path, key) {
  const result = [];
  for (let page = 1; page <= 30; page++) {
    const data = await api('GET', `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
    const rows = key ? data[key] : data;
    if (!Array.isArray(rows)) throw new Error('invalid GitHub response');
    result.push(...rows);
    if (rows.length < 100) return result;
  }
  throw new Error('pagination cap');
}
export async function publish({ api, pr, d, author = 'github-actions[bot]' }) {
  if (!/^[1-9]\d*$/.test(String(pr))) throw new Error('invalid pull request');
  const comments = await pages(api, `issues/${pr}/comments`);
  const existing = comments.find(c => c.user?.login === author && c.body?.startsWith(MARKER));
  let previous = null;
  try { previous = JSON.parse(/```json\n([\s\S]+?)\n```/.exec(existing?.body ?? '')?.[1]); } catch { /* recreate valid metadata on the same comment */ }
  // D10256: a later attempt of an older run is still older. Legacy comments without identity can be replaced.
  const identity = value => Number.isSafeInteger(value?.runNumber) && value.runNumber > 0
    && Number.isSafeInteger(value?.runId) && value.runId > 0
    && Number.isSafeInteger(value?.runAttempt) && value.runAttempt > 0;
  if (previous?.headSha === d.headSha && identity(previous) && (!identity(d)
    || previous.runNumber > d.runNumber || previous.runNumber === d.runNumber && previous.runAttempt > d.runAttempt)) {
    return { updated: false, created: false };
  }
  if (previous && previous.headSha === d.headSha && previous.fingerprint === d.fingerprint) {
    d.count = previous.digestCount;
    if (render(d) === existing.body) return { updated: false, created: false };
  }
  d.count = (Number.isSafeInteger(previous?.digestCount) ? previous.digestCount : 0) + 1;
  const body = render(d);
  // Read immediately before the write: the PR may have advanced while evidence/comments were fetched.
  const current = await api('GET', `pulls/${pr}`);
  if (current.head?.sha !== d.headSha || !current.head?.repo?.full_name
    || current.head.repo.full_name !== current.base?.repo?.full_name) return { updated: false, created: false };
  if (existing) await api('PATCH', `issues/comments/${existing.id}`, { body });
  else await api('POST', `issues/${pr}/comments`, { body });
  return { updated: Boolean(existing), created: !existing };
}
export async function runDigest({ api, pr, runId, headSha, artifact = null, evidence = null, log = console.log }) {
  try {
    if (!/^[1-9]\d*$/.test(String(runId))) throw new Error('invalid run');
    const run = await api('GET', `actions/runs/${runId}`);
    const pull = await api('GET', `pulls/${pr}`);
    // An older red run must never overwrite a newer push's digest. Forks never write.
    if (run.event !== 'pull_request' || pull.head?.sha !== headSha || pull.head?.repo?.full_name !== pull.base?.repo?.full_name) return 0;
    const jobs = await pages(api, `actions/runs/${runId}/jobs?filter=latest`, 'jobs');
    // D5502: no latest-main fallback. Without exact-base evidence the verdict is unknown.
    let incident = null;
    try {
      const issues = await api('GET', 'issues?state=open&sort=created&direction=desc&per_page=100');
      incident = issues.find(i => !i.pull_request && i.title === '[alert] main is red')?.html_url ?? null;
    } catch { /* optional incident link */ }
    const attempts = [];
    for (let attempt = Math.max(1, (run.run_attempt ?? 1) - 10); attempt < (run.run_attempt ?? 1); attempt++) {
      attempts.push({ headSha: run.head_sha, jobs: await pages(api, `actions/runs/${runId}/attempts/${attempt}/jobs`, 'jobs') });
    }
    const d = digest({ classification: { verdict: evidence?.verdict || 'main_health_unknown', incident }, jobs, artifact, headSha, attempts });
    const runIdentity = { runNumber: run.run_number, runId: run.id, runAttempt: run.run_attempt ?? 1 };
    if (!Object.values(runIdentity).every(v => Number.isSafeInteger(v) && v > 0)) throw new Error('missing run identity');
    Object.assign(d, runIdentity);
    await publish({ api, pr, d });
    log(`CI digest: ${d.verdict}, ${d.failures.length} failed jobs`);
  } catch { log('CI digest unavailable; advisory failure has no effect on CI.'); }
  return 0;
}
export async function pushesToGreen({ api, pr }) {
  if (!/^[1-9]\d*$/.test(String(pr))) throw new Error('invalid pull request');
  const pull = await api('GET', `pulls/${pr}`);
  const runs = await pages(api, `actions/workflows/ci.yml/runs?event=pull_request&branch=${encodeURIComponent(pull.head.ref)}`, 'workflow_runs');
  // D10251: GitHub drops closed PRs from this array. Match their actual commits, never just a reused branch name.
  const commits = runs.some(r => !r.pull_requests?.length) ? await pages(api, `pulls/${pr}/commits`) : [];
  const shas = new Set(commits.map(c => c.sha));
  const ordered = runs.filter(r => r.pull_requests?.length ? r.pull_requests.some(p => p.number === Number(pr))
    : shas.has(r.head_sha)).sort((a,b) => Date.parse(a.created_at) - Date.parse(b.created_at) || a.id - b.id);
  if (!ordered.length) return { pr: Number(pr), pushesToGreen: null, reason: 'unknown: no run could be tied to this pull request' };
  const heads = new Set();
  for (const run of ordered) {
    heads.add(run.head_sha);
    if (run.conclusion !== 'success') continue;
    let jobs;
    try { jobs = await pages(api, `actions/runs/${run.id}/jobs?filter=latest`, 'jobs'); }
    catch { return { pr: Number(pr), pushesToGreen: null, observedPushes: heads.size, reason: 'unknown: full-suite jobs could not be read' }; }
    const full = jobs.find(j => j.name === 'test:drift (full suite)');
    const draft = jobs.some(j => j.name === 'test:drift (draft fast tier)');
    // A non-rest suite part proves the full tier even if the aggregate gate is not in an older run's job list.
    const fullParts = jobs.some(j => /^suite \((?:frontend|worker)-/.test(j.name));
    if (!draft && (full?.conclusion === 'success' || (!full && fullParts && jobs.some(j => j.name === 'landing gate' && j.conclusion === 'success')))) {
      return { pr: Number(pr), pushesToGreen: heads.size };
    }
    // A success whose tier cannot be read may have been the first full green: no later run can settle the count.
    if (!draft && !full && !fullParts) return { pr: Number(pr), pushesToGreen: null, observedPushes: heads.size, reason: 'unknown: a successful run lacks full-suite tier evidence' };
  }
  return { pr: Number(pr), pushesToGreen: null, observedPushes: heads.size, reason: 'No full-suite green run in the bounded history' };
}
export async function main(argv = process.argv.slice(2)) {
  try {
    const { api, evidenceApi } = digestClients();
    if (argv[0] === '--report') { console.log(JSON.stringify(await pushesToGreen({ api, pr: argv[1] }))); return 0; }
    let artifact = process.env.CI_DIGEST_ARTIFACT ? JSON.parse(readFileSync(process.env.CI_DIGEST_ARTIFACT, 'utf8')) : null;
    let evidence = null;
    try {
      const repo = process.env.GITHUB_REPOSITORY;
      evidence = await collectEvidence({ api: path => evidenceApi('GET', path.slice(1)), runId: process.env.RUN_ID, baseSha: process.env.CI_FAILURE_BASE,
        download: async path => boundedBody(await fetch(`https://api.github.com/repos/${repo}${path}`, {
          headers: { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15000),
        })) });
    } catch { /* Advisory API failures leave attribution unknown. */ }
    artifact = artifactForDigest(evidence, process.env.HEAD_SHA, artifact);
    return runDigest({ api, evidence, pr: process.env.PR_NUMBER, runId: process.env.RUN_ID, headSha: process.env.HEAD_SHA, artifact });
  } catch { console.log('CI digest unavailable; advisory failure has no effect on CI.'); return 0; }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().then(code => { process.exitCode = code; }).catch(() => { process.exitCode = 0; });
