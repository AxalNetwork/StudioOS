#!/usr/bin/env node
/**
 * #10665 (D10665): the mixed founder and AI workload, rehearsed locally. It runs the workload four ways (the searches
 * alone, everything at once, everything with the import paced, and everything with the approvals list started from
 * the team's agents) and writes aggregates.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     scripts/mixed-workload.mjs --out mixed.json
 *   … scripts/mixed-workload.mjs --case all_at_once --set approvals=20,historyRows=50000
 *   … scripts/mixed-workload.mjs --history oldest
 *
 * `--history` says where the other team's 200,000 rows sit: `newest` (the default) is the approvals list's worst case,
 * because it reads newest first; `oldest` puts them behind the searching teams' own rows. Report both.
 *
 * LOCAL AND SIMULATED. Harness: `cloudflare-worker/test/_mixed_workload_10665.ts`; runbook:
 * `documentation/operations/D1_BENCHMARK.md` §5. It reaches no hosted database, queue, bucket or model, and it dispatches
 * nothing. Times are a local file's: they compare the four cases with each other and are never a D1 figure.
 *
 * It exits 1 when a case is incomplete and names each check that failed. A case that failed stays in the report.
 */
import { writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { CEILING, EVIDENCE_LABEL, ISSUE_WORKLOAD, mixedWorkload } from '../cloudflare-worker/test/_mixed_workload_10665.ts';
import { removeMigratedDatabases } from '../cloudflare-worker/test/_storage_schema.ts';

const CASES = { searches_alone: { only: ['search'] }, all_at_once: {}, import_paced: { chunkPauseMs: 250 }, agent_first: { agentFirst: true } };
const args = process.argv.slice(2);
const value = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : null; };
const die = (m) => { console.error(`✗ mixed-workload: ${m}`); process.exit(2); };
const unknown = args.filter((a) => a.startsWith('--') && !['--out', '--case', '--set', '--clock', '--history'].includes(a));
if (unknown.length) die(`unknown option ${unknown.join(', ')}`);
const names = value('--case') ? [value('--case')] : Object.keys(CASES);
if (names.some((n) => !Object.hasOwn(CASES, n))) die(`--case is one of ${Object.keys(CASES).join(', ')}`);
const clock = value('--clock') ?? 'measured';
if (!['measured', 'counted'].includes(clock)) die('--clock is measured or counted');
const history = value('--history') ?? 'newest';
if (!['newest', 'oldest'].includes(history)) die('--history is newest or oldest');
const set = {};
for (const part of (value('--set') ?? '').split(',').filter(Boolean)) {
  const [k, v] = part.split('=');
  if (!Object.hasOwn(ISSUE_WORKLOAD, k)) die(`--set takes ${Object.keys(ISSUE_WORKLOAD).join(', ')}`);
  if (!/^\d+$/.test(v ?? '') || Number(v) > CEILING[k]) die(`${k} is a whole number up to ${CEILING[k]}`);
  set[k] = Number(v);
}

const commit = (() => { try { return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(); } catch { return null; } })();
const report = { class: 'simulated', label: EVIDENCE_LABEL, issue: 10665, commit, node: process.version, clock, history, cases: {} };
let bad = 0;
try {
  for (const name of names) {
    let r;
    try {
      const { facts, ...rest } = await mixedWorkload({ ...set, ...CASES[name], clock, historyFirst: history === 'oldest' });
      r = { ...rest, unfinished: facts.unfinished };
    } catch (e) { r = { outcome: 'failed', error: String(e?.message ?? e).slice(0, 200) }; }
    report.cases[name] = r;
    const failed = (r.checks ?? []).filter((c) => !c.ok);
    if (r.outcome !== 'complete') bad++;
    const s = r.classes?.search;
    console.log(`${r.outcome === 'complete' ? '·' : '✗'} ${name}: ${r.outcome}${r.error ? ` (${r.error})` : ''}${s ? `; search p95 ${s.latency.p95}, most of the database went to ${r.database.most_used_by}` : ''}`);
    for (const c of failed) console.log(`    ${c.name}: ${c.saw}`);
  }
} finally { removeMigratedDatabases(); }
const out = value('--out'), text = `${JSON.stringify(report, null, 2)}\n`;
if (out) writeFileSync(out, text); else process.stdout.write(text);
if (bad) { console.error(`✗ mixed-workload: ${bad} of ${names.length} cases did not complete`); process.exit(1); }
console.log(`✓ mixed-workload: ${names.length} cases complete, locally${out ? `; wrote ${out}` : ''}`);
