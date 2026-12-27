#!/usr/bin/env node
/**
 * D5602: scan admission, authenticated prior-run artifact proof, opaque SARIF
 * snapshots and main baseline preparation.
 *
 * D5602: GitHub file inventory, bounded SARIF snapshots and prior-main artifact
 * reads for scan policy.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, closeSync, mkdirSync, mkdtempSync, openSync, readSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { advanceScan, findingSnapshot, readScanAlert, ruleCounts, SCAN_ALERT_TITLE, SCANNERS, scanScope } from './lib/scanScope.mjs';

const MAX_JSON = 8 * 1024 * 1024;
// D6514: CodeQL SARIF contains query metadata and data-flow traces, unlike the
// compact event/state JSON. Keep that larger input bounded independently.
const MAX_SARIF = 64 * 1024 * 1024;
class ScanInputLimitError extends Error {}
function jsonFile(file, limit = MAX_JSON) {
  const fd = openSync(file, 'r');
  try {
    // Read at most one byte past the limit from the same opened file. A path
    // replacement or growth after a separate stat cannot bypass this bound.
    const bytes = Buffer.alloc(limit + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length > limit) throw new ScanInputLimitError('Scan artifact exceeds its size bound');
    return JSON.parse(bytes.subarray(0, length).toString('utf8'));
  } finally { closeSync(fd); }
}
function gh(args) {
  try { return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: MAX_JSON, stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch { throw new Error('GitHub scan inventory/artifact request failed'); }
}
const api = path => JSON.parse(gh(['api', path]));
function context(env) {
  const repo = env.GITHUB_REPOSITORY;
  const runId = Number(env.GITHUB_RUN_ID);
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo || '') || !Number.isSafeInteger(runId) || runId < 1) throw new Error('Invalid scan run identity');
  return { repo, runId, runUrl: `https://github.com/${repo}/actions/runs/${runId}` };
}

/**
 * D10425: a label event for a label the workflow does not read does nothing.
 * The scanners read one label, `security-scan`; each gate reads its own
 * (`changelog`, `prompt-eval-waiver`). Any other label added or removed is
 * ignored: it starts no scan or gate and never replaces a run under way. The
 * workflows apply the same rule in their concurrency group and job conditions.
 */
export const SCAN_LABEL = 'security-scan';
export function ignoredLabelEvent(payload, ownLabel) {
  const action = payload?.action;
  if (action !== 'labeled' && action !== 'unlabeled') return false;
  return payload?.label?.name !== ownLabel;
}

export async function selectScope(env = process.env, readApi = api) {
  const payload = jsonFile(env.GITHUB_EVENT_PATH);
  const event = env.GITHUB_EVENT_NAME;
  const pull = payload.pull_request;
  // The initial GITHUB_TOKEN PR event precedes labeling. Its approved run must already select both scanners.
  if (event === 'pull_request' && env.GITHUB_REPOSITORY === 'AxalNetwork/StudioOS'
      && pull?.head?.repo?.full_name === env.GITHUB_REPOSITORY && pull.user?.login === 'github-actions[bot]'
      && /^alert-(?:auto)?fix-[1-9]\d*$/.test(pull.head.ref)) return true;
  // D10425: another label's event re-lists nothing and scans nothing.
  if (event === 'pull_request' && ignoredLabelEvent(payload, SCAN_LABEL)) return false;
  const labels = pull?.labels || [];
  if (event !== 'pull_request' || labels.some(label => label?.name === 'security-scan')) return scanScope({ event, labels });
  const { repo } = context(env);
  const number = Number(payload.pull_request?.number || payload.number);
  if (!Number.isSafeInteger(number) || number < 1) throw new Error('Missing PR identity');
  const files = [];
  for (let page = 1; page <= 30; page++) {
    const rows = await readApi(`repos/${repo}/pulls/${number}/files?per_page=100&page=${page}`);
    if (!Array.isArray(rows)) throw new Error('Unreadable PR inventory');
    files.push(...rows);
    if (rows.length < 100) break;
  }
  return scanScope({ event, labels, files, truncated: files.length >= 3000
    || (Number.isSafeInteger(payload.pull_request?.changed_files) && payload.pull_request.changed_files > files.length) });
}

function sarifFiles(path) {
  const stat = statSync(path);
  if (stat.isFile()) return path.endsWith('.sarif') ? [path] : [];
  if (!stat.isDirectory()) throw new Error('Invalid SARIF input');
  return readdirSync(path, { withFileTypes: true }).flatMap(entry => {
    if (entry.isSymbolicLink()) throw new Error('SARIF input may not be a symlink');
    return entry.isDirectory() ? sarifFiles(join(path, entry.name)) : entry.name.endsWith('.sarif') ? [join(path, entry.name)] : [];
  });
}

/** Only a completed successful, earlier main-push run from this same workflow supplies a baseline. */
export async function previousState({ scanner, repo, runId, workflowId, readApi, download }) {
  const list = await readApi(`repos/${repo}/actions/workflows/${workflowId}/runs?branch=main&event=push&status=completed&per_page=100`);
  if (!Array.isArray(list?.workflow_runs)) throw new Error('Unreadable prior scan runs');
  const prior = list.workflow_runs.find(run => run.id < runId && run.head_branch === 'main' && run.event === 'push'
    && run.status === 'completed' && run.conclusion === 'success');
  if (!prior) return null;
  const inventory = await readApi(`repos/${repo}/actions/runs/${prior.id}/artifacts?per_page=100`);
  if (!Array.isArray(inventory?.artifacts)) throw new Error('Unreadable scan artifacts');
  const artifact = inventory.artifacts.find(item => item.name === `scan-state-${scanner}` && !item.expired);
  if (!artifact) return null;
  if (!Number.isSafeInteger(artifact.size_in_bytes) || artifact.size_in_bytes > MAX_JSON) throw new Error('Prior scan artifact too large');
  const state = await download(prior.id, artifact.name);
  if (state.repository !== repo || state.scanner !== scanner || state.run_id !== prior.id) throw new Error('Prior artifact identity mismatch');
  return state;
}

async function incidentExists(repo, scanner, readApi) {
  for (let page = 1; page <= 100; page++) {
    const issues = await readApi(`repos/${repo}/issues?state=open&per_page=100&page=${page}`);
    if (!Array.isArray(issues)) throw new Error('Unreadable incident inventory');
    const issue = issues.find(item => !item.pull_request && item.title === SCAN_ALERT_TITLE);
    if (issue) return Object.keys(readScanAlert(issue.body)[scanner]?.counts || {}).length > 0;
    if (issues.length < 100) return false;
  }
  throw new Error('Incident inventory cap reached');
}

export async function prepareState({ scanner, repo, runId, runUrl, current, readApi = api, download }) {
  const run = await readApi(`repos/${repo}/actions/runs/${runId}`);
  if (run.head_branch !== 'main' || run.event !== 'push' || !Number.isSafeInteger(run.workflow_id)) throw new Error('Only main push runs may report');
  const previous = await previousState({ scanner, repo, runId, workflowId: run.workflow_id, readApi, download });
  const state = advanceScan(current, previous);
  // Losing an incident's artifact is unknown, not a licence to close it on the next run.
  state.history_unknown = Boolean(previous?.history_unknown || (!previous && await incidentExists(repo, scanner, readApi)));
  if (state.history_unknown) state.baseline = false;
  return { state: { ...state, repository: repo, scanner, run_id: runId },
    facts: { scanner, baseline: state.baseline, runUrl, counts: ruleCounts(state.open) } };
}

/** How many completed main runs the proof looks back over: a cancelled run can leave no artifact. */
export const ARTIFACT_PROOF_RUNS = 10;
export async function verifyArtifactRead(env = process.env, readApi = api, fetcher = fetch) {
  const { repo } = context(env);
  const runs = await readApi(`repos/${repo}/actions/workflows/ci.yml/runs?branch=main&event=push&status=completed&per_page=${ARTIFACT_PROOF_RUNS}`);
  const prior = (runs.workflow_runs || []).filter(run => Number.isSafeInteger(run?.id)).slice(0, ARTIFACT_PROOF_RUNS);
  if (!prior.length) throw new Error('No prior main CI run for artifact-read proof');
  let artifact;
  for (const run of prior) {
    const inventory = await readApi(`repos/${repo}/actions/runs/${run.id}/artifacts?per_page=100`);
    artifact = inventory.artifacts?.find(item => !item.expired && Number.isSafeInteger(item.id));
    if (artifact) break;
  }
  if (!artifact) throw new Error('No retained main artifact for artifact-read proof');
  const response = await fetcher(`https://api.github.com/repos/${repo}/actions/artifacts/${artifact.id}/zip`, {
    headers: { authorization: `Bearer ${env.GH_TOKEN}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' }, redirect: 'manual',
  });
  if (response.status !== 302) throw new Error('actions:read could not redeem a different run artifact');
  console.log('Verified actions:read can redeem an earlier main-run artifact (redirect only; contents not fetched).');
}

async function main() {
  const [command, scanner, input, output] = process.argv.slice(2);
  if (command === 'scope') {
    // A failed API call fails this admission job rather than silently excluding a scan.
    const scan = await selectScope();
    appendFileSync(process.env.GITHUB_OUTPUT, `scan=${scan}\n`);
    return console.log(`scan=${scan}`);
  }
  if (command === 'verify-artifact-read') return verifyArtifactRead();
  if (!SCANNERS.includes(scanner)) throw new Error('Unknown scanner');
  const ctx = context(process.env);
  if (command === 'snapshot') {
    const current = findingSnapshot(sarifFiles(input).map(file => jsonFile(file, MAX_SARIF)));
    mkdirSync(resolve(output, '..'), { recursive: true });
    writeFileSync(output, JSON.stringify({ version: 1, scanner, repository: ctx.repo, run_id: ctx.runId, current }));
    return;
  }
  if (command === 'prepare') {
    const dir = mkdtempSync(join(tmpdir(), 'scan-state-'));
    try {
      const snapshots = [];
      const files = readdirSync(input, { recursive: true }).filter(file => file.endsWith('.json'));
      if (files.length !== (scanner === 'codeql' ? 2 : 1)) throw new Error('Incomplete scanner matrix');
      for (const file of files) {
        const snapshot = jsonFile(join(input, file));
        if (snapshot.version !== 1 || snapshot.scanner !== scanner || snapshot.repository !== ctx.repo || snapshot.run_id !== ctx.runId) throw new Error('Current artifact identity mismatch');
        snapshots.push(...snapshot.current);
      }
      const current = [...new Map(snapshots.map(row => [row.fingerprint, row])).values()];
      const result = await prepareState({ scanner, ...ctx, current, download: async (runId, name) => {
        gh(['run', 'download', String(runId), '--repo', ctx.repo, '--name', name, '--dir', dir]);
        return jsonFile(join(dir, 'state.json'));
      } });
      mkdirSync(output, { recursive: true });
      writeFileSync(join(output, 'state.json'), JSON.stringify(result.state));
      writeFileSync(join(output, 'facts.json'), JSON.stringify(result.facts));
    } finally { rmSync(dir, { recursive: true, force: true }); }
    return;
  }
  throw new Error('Expected scope, snapshot, prepare or verify-artifact-read');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => {
    // Never print parser messages, paths or excerpts from a scanner payload.
    console.error(error instanceof ScanInputLimitError
      ? 'Scan input exceeds its byte limit; refusing to report a clean scan.'
      : 'Scan policy/inventory unavailable; refusing to report a clean scan.');
    process.exitCode = 1;
  });
}
