#!/usr/bin/env node
/**
 * D10486 (#10486): run the critical release probe inside the deploy job, right after publication.
 *
 *   GITHUB_SHA=<commit> node scripts/release-critical-probe.mjs <evidence dir> [deploy.log]
 *
 * Reads GET /api/public/version on both production hosts, writes `critical-probe.json` to the evidence directory and
 * a table to the step summary. Exit 0 verified, 1 failed, 2 unavailable, 3 not run (bad input).
 * `deploy.log` is Wrangler's output: its last write is the publication time, and it names the published version id.
 * Without it both are "not recorded". Read-only, no credentials. The rules are in `lib/releaseCriticalProbe.mjs`.
 */
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { workerVersionId } from './lib/deployProvenance.mjs';
import { EXIT_CODES, REQUEST_TIMEOUT_MS, VERSION_PATH, probeSummary, runProbe } from './lib/releaseCriticalProbe.mjs';

const [evidenceDir, deployLog] = process.argv.slice(2);
const expectedSha = String(process.env.GITHUB_SHA ?? '').trim().toLowerCase();
if (!evidenceDir || !/^[0-9a-f]{40}$/.test(expectedSha)) {
  console.error('usage: GITHUB_SHA=<commit> node scripts/release-critical-probe.mjs <evidence dir> [deploy.log]');
  process.exit(3);
}

let publishedAt = null;
let expectedVersionId = null;
if (deployLog) {
  try {
    publishedAt = Math.round(statSync(deployLog).mtimeMs);
    expectedVersionId = workerVersionId({ log: readFileSync(deployLog, 'utf8') });
  } catch { console.warn('[release-probe] the deploy log could not be read: publication time and version id are not recorded'); }
}

async function request(host) {
  const res = await fetch(`${host}${VERSION_PATH}`, {
    redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    // The smoke's own agent name, so the edge treats both checks alike.
    headers: { 'User-Agent': 'axal-spa-smoke/1.0', Accept: 'application/json' },
  });
  return { status: res.status, body: await res.text() };
}

const result = await runProbe({ expectedSha, expectedVersionId, publishedAt, request, now: Date.now,
  sleep: (ms) => new Promise((done) => { setTimeout(done, ms); }) });

mkdirSync(evidenceDir, { recursive: true });
writeFileSync(join(evidenceDir, 'critical-probe.json'), `${JSON.stringify(result, null, 2)}\n`);
const summary = probeSummary(result);
console.log(summary);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
for (const warning of result.warnings) console.log(`::warning title=Critical release probe::${warning}`);
if (result.outcome !== 'verified') {
  const reasons = result.hosts.filter((h) => h.outcome !== 'verified').map((h) => `${h.host} ${h.outcome}: ${h.reason}`).join('; ');
  console.log(`::error title=Critical release probe ${result.outcome}::${reasons}`);
}
process.exitCode = EXIT_CODES[result.outcome];
