#!/usr/bin/env node
/**
 * #7148 (D7148): the staging shadow release's gate, record, guard and read-only release baseline; rules in `lib/stagingShadow.mjs`.
 *
 *   node scripts/staging-shadow.mjs check
 *       The guard, on the committed files: the staging workflow (staged or
 *       active) names nothing of production's, and production never waits on
 *       it. Exit 1 on a problem. `lib/stagingShadow.test.mjs` runs the same.
 *   node scripts/staging-shadow.mjs gate --sha <sha> --fixture-run <RUN> [--github-output F] [--summary F]
 *       The workflow's first job. Writes run=true|false; false names why.
 *       Exits 0 either way: disabled is not a failure.
 *   node scripts/staging-shadow.mjs record --dir <dir> [--github-output F] [--summary F]
 *       After the release steps (always). Reads CANDIDATE_SHA, STARTED_AT and
 *       the ISOLATION, PLAN, MIGRATIONS and PUBLISH step outcomes from the
 *       environment (and FIXTURE_RUN) and <dir>/deploy.log; writes <dir>/staging-release.json.
 *   node scripts/staging-shadow.mjs baseline [--count 30] [--json F]
 *       Read-only: GET requests through `gh api` (REST) for the production
 *       deploy workflow's runs and jobs. Prints the summary as JSON.
 *
 * Holds no credential and calls no Cloudflare API.
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACTIVATION, ACTIVE_PATH, PRODUCTION_WORKFLOW, RECORD_FILE, STAGED_PATH,
  buildRecord, gateDecision, productionCallProblems, releaseFromRun, renderSummary, summarize, validateRecord, workflowProblems,
} from './lib/stagingShadow.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const [command, ...args] = process.argv.slice(2);
const value = (name, fallback = null) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback; };
const read = (p) => readFileSync(resolve(ROOT, p), 'utf8');
const append = (file, text) => { if (file) appendFileSync(file, text); };

if (command === 'check') {
  const toml = read('wrangler.toml');
  const problems = [];
  const files = [STAGED_PATH, ACTIVE_PATH].filter((p) => existsSync(resolve(ROOT, p)));
  if (files.length !== 1) problems.push(`expected the staging workflow at exactly one of ${STAGED_PATH}, ${ACTIVE_PATH} (found ${files.length})`);
  for (const f of files) problems.push(...workflowProblems(read(f), toml).map((p) => `${f}: ${p}`));
  problems.push(...productionCallProblems(read(PRODUCTION_WORKFLOW)).map((p) => `${PRODUCTION_WORKFLOW}: ${p}`));
  if (problems.length) {
    console.error('✗ staging-shadow check:');
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(`✓ staging-shadow check: ${files[0]} names nothing of production's, and production does not wait on it. Activation: ${ACTIVATION.active ? 'active' : 'disabled'}.`);
} else if (command === 'gate') {
  const decision = gateDecision({ sha: value('--sha'), fixtureRun: value('--fixture-run'), toml: read('wrangler.toml') });
  append(value('--github-output'), `run=${decision.run}\n`);
  const text = decision.run
    ? '### Staging shadow release: running\n'
    : `### Staging shadow release: disabled\n\n${decision.reasons.map((r) => `- ${r}`).join('\n')}\n`;
  append(value('--summary'), `${text}\n`);
  console.log(text);
} else if (command === 'record') {
  const dir = value('--dir');
  if (!dir) { console.error('record: pass --dir'); process.exit(2); }
  const log = join(dir, 'deploy.log');
  const env = process.env;
  const record = buildRecord({
    sha: env.CANDIDATE_SHA,
    runId: env.GITHUB_RUN_ID ? Number(env.GITHUB_RUN_ID) : null,
    runAttempt: env.GITHUB_RUN_ATTEMPT ? Number(env.GITHUB_RUN_ATTEMPT) : null,
    startedAt: env.STARTED_AT,
    finishedAt: new Date().toISOString(),
    phases: { isolation: env.ISOLATION, plan: env.PLAN, migrations: env.MIGRATIONS, publish: env.PUBLISH },
    deployLog: existsSync(log) ? readFileSync(log, 'utf8') : '',
    fixtureRun: env.FIXTURE_RUN,
  });
  const problems = validateRecord(record);
  writeFileSync(join(dir, RECORD_FILE), `${JSON.stringify(record, null, 2)}\n`);
  append(value('--github-output'), `outcome=${record.outcome}\n`);
  append(value('--summary'), renderSummary(record));
  console.log(renderSummary(record));
  if (problems.length) { console.error(`record does not meet the contract: ${problems.join('; ')}`); process.exit(1); }
  // A failed staging phase is the finding, recorded above; the job is continue-on-error, so exit non-zero to show it red.
  if (record.outcome !== 'published') process.exit(1);
} else if (command === 'baseline') {
  const count = Number(value('--count', '30'));
  const repo = value('--repo', 'AxalNetwork/StudioOS');
  const api = (path) => JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8', maxBuffer: 64 << 20 }));
  const releases = [];
  let scanned = 0;
  for (let page = 1; page <= 30 && releases.length < count; page++) {
    const { workflow_runs: runs } = api(`repos/${repo}/actions/workflows/cloudflare-worker-deploy.yml/runs?branch=main&status=completed&per_page=100&page=${page}`);
    if (!runs.length) break;
    for (const run of runs) {
      if (releases.length >= count) break;
      scanned++;
      const { jobs } = api(`repos/${repo}/actions/runs/${run.id}/jobs?per_page=100&filter=latest`);
      const r = releaseFromRun({ ...run, jobs });
      if (r) releases.push(r);
    }
  }
  const asOf = new Date().toISOString();
  const out = { collected_at: asOf, runs_scanned: scanned, summary: summarize(releases, { asOf }), releases };
  if (value('--json')) writeFileSync(value('--json'), `${JSON.stringify(out, null, 2)}\n`);
  console.log(JSON.stringify(out.summary, null, 2));
} else {
  console.error('usage: node scripts/staging-shadow.mjs check | gate --sha <sha> | record --dir <dir> | baseline [--count 30] [--json F]');
  process.exit(2);
}
