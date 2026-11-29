#!/usr/bin/env node
// D9053 (#9053): the production deploy and the automatic rollback exclude each other across their two concurrency groups; `wait-for-rollbacks` (deploy) and `yield-to-deploy` (rollback). Rules in `lib/releaseLockPeers.mjs`.
//
// Usage:
//   node scripts/release-lock-peers.mjs wait-for-rollbacks
//   node scripts/release-lock-peers.mjs yield-to-deploy
//
// Reads GH_TOKEN (actions: read), GITHUB_REPOSITORY and GITHUB_RUN_ID.
// `wait-for-rollbacks` exits 0 once no other run of the deploy workflow has a
// rollback underway, and 1 when the wait runs out or the runs stay unreadable,
// before the deploy writes anything. `yield-to-deploy` reads
// RELEASE_ROLLBACK_MODE and writes `mode` (the mode `decide` runs in) and
// `yielded` to $GITHUB_OUTPUT; it always exits 0.

import { appendFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import {
  WORKFLOW_FILE,
  deployRunning,
  peers,
  rollbackModeAfterPeers,
  waitForRollbacks,
} from './lib/releaseLockPeers.mjs';

const say = (msg) => console.log(`[release-lock] ${msg}`);
const append = (file, text) => { if (file) appendFileSync(file, text); };

async function readRuns({ token, repo }) {
  const get = async (path) => {
    const response = await fetch(`https://api.github.com/repos/${repo}${path}`, { redirect: 'error', signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' } });
    if (!response.ok) throw new Error(`GitHub read failed (${response.status}).`);
    return response.json();
  };
  // The newest runs of this workflow; a run with a job still to finish is not `completed`.
  const listed = await get(`/actions/workflows/${WORKFLOW_FILE}/runs?per_page=50`);
  if (!Array.isArray(listed?.workflow_runs)) throw new Error('Runs unreadable.');
  const open = listed.workflow_runs.filter((r) => r?.status !== 'completed');
  const runs = [];
  for (const run of open) {
    const jobs = await get(`/actions/runs/${run.id}/jobs?filter=latest&per_page=100`);
    if (!Array.isArray(jobs?.jobs)) throw new Error('Jobs unreadable.');
    runs.push({ id: run.id, jobs: jobs.jobs });
  }
  return runs;
}

async function main(mode) {
  const token = process.env.GH_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  const own = process.env.GITHUB_RUN_ID;
  if (!['wait-for-rollbacks', 'yield-to-deploy'].includes(mode) || !/^[\w.-]+\/[\w.-]+$/.test(repo ?? '') || !/^[1-9][0-9]*$/.test(own ?? '')) {
    console.error('Usage: release-lock-peers.mjs wait-for-rollbacks|yield-to-deploy, with GITHUB_REPOSITORY and GITHUB_RUN_ID set.');
    process.exitCode = 1;
    return;
  }

  if (mode === 'wait-for-rollbacks') {
    const result = await waitForRollbacks({
      ownRunId: own,
      read: () => (token ? readRuns({ token, repo }) : Promise.reject(new Error('no token'))),
      sleep: async (ms) => { say('a rollback of another run is underway; waiting'); await delay(ms); },
    });
    if (result.ok) { say(`no rollback of another run is underway (${result.polls} read(s))`); return; }
    console.log(`::error title=Release waited on a rollback::${result.why}. Nothing was written to production; re-run this job once the rollback has finished.`);
    for (const p of result.blocking ?? []) say(`blocking: run ${p.run} job ${p.job} (${p.status}) ${p.url ?? ''}`);
    process.exitCode = 1;
    return;
  }

  let running = null;
  try { running = token ? peers(await readRuns({ token, repo }), deployRunning, own) : null; }
  catch { running = null; }
  const decision = rollbackModeAfterPeers(process.env.RELEASE_ROLLBACK_MODE, running);
  append(process.env.GITHUB_OUTPUT, `mode=${decision.mode}\nyielded=${decision.yielded}\n`);
  if (decision.yielded) {
    say(decision.why);
    append(process.env.GITHUB_STEP_SUMMARY, `### Automatic rollback yielded (D9053)\n\n${decision.why}. The decision below runs in \`report\` mode.\n\n`);
  } else {
    say(`deciding in ${decision.mode} mode`);
  }
}

await main(process.argv[2]);
