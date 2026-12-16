#!/usr/bin/env node
// D10231 (#10231): offline, read-only comparison of shard assignment strategies over recorded `test-timings.json`
// artifacts: per suite in SHARDS and per strategy, the files moved when one file is added, the slowest part's
// recorded load and the spread between parts. It reads the checkout's own test inventory, names the commit and the
// inventory digest it used, and refuses a timings artifact from another commit unless `--allow-other-commit` is
// given (then each row says so). Nothing here is called by ci.yml or the capacity planner; it changes no plan.
//
//   node scripts/ci/compare-shard-strategies.mjs --timings <test-timings.json> [--timings <file> …]
//        [--probes 20] [--allow-other-commit] [--out report.json]
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { compareStrategies, insertionProbes } from '../lib/shardPlan.mjs';
import { SHARDS, suiteFiles, timingsOf } from '../test-drift-parts.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

export function compareReport({ artifacts, scripts, head, files: filesOf, probes = 20, allowOtherCommit = false }) {
  const suites = Object.entries(SHARDS).map(([script, parts]) => {
    const files = filesOf(scripts[script]);
    return { script, parts, files, inventory: createHash('sha256').update(files.join('\n')).digest('hex') };
  });
  const rows = [];
  for (const { path, data } of artifacts) {
    const sameCommit = data?.sha === head;
    if (!sameCommit && !allowOtherCommit) throw new Error(`${path}: timings are for ${data?.sha || 'an unknown commit'}, the checkout is ${head}`);
    const timings = timingsOf(data);
    for (const s of suites) {
      rows.push({ timings: path, timingsSha: data?.sha || null, checkout: head, sameCommit, script: s.script, inventory: s.inventory,
        ...compareStrategies({ files: s.files, timings, parts: s.parts, probes: insertionProbes(s.files, probes) }) });
    }
  }
  return { kind: 'shard-strategy-comparison', version: 1, rows };
}

function main(argv) {
  const timingsPaths = argv.flatMap((a, i) => (argv[i - 1] === '--timings' ? [a] : []));
  if (!timingsPaths.length) throw new Error('give at least one --timings <test-timings.json>');
  const value = (k, d) => { const i = argv.indexOf(k); return i < 0 ? d : argv[i + 1]; };
  const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout.trim();
  const { scripts } = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
  const report = compareReport({
    artifacts: timingsPaths.map((path) => ({ path, data: JSON.parse(readFileSync(path, 'utf8')) })),
    scripts, head, files: (cmd) => suiteFiles(cmd, root), probes: Number(value('--probes', 20)), allowOtherCommit: argv.includes('--allow-other-commit'),
  });
  const out = value('--out', null);
  if (out) writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
  for (const r of report.rows) {
    console.log(`${r.script} × ${r.parts} at ${r.checkout.slice(0, 10)} (timings ${String(r.timingsSha).slice(0, 10)}${r.sameCommit ? '' : ', other commit'}): ${r.files} files, ${r.untimed} untimed`);
    for (const [name, s] of Object.entries(r.strategies)) {
      console.log(`  ${name.padEnd(16)} moved max ${String(s.movedMax).padStart(5)} mean ${s.movedMean.toFixed(1).padStart(7)} | slowest ${(s.slowestMs / 1000).toFixed(0)}s spread ${(s.spreadMs / 1000).toFixed(0)}s slowest/mean ${s.slowestOverMean?.toFixed(3)} | files ${s.counts.join('/')}`);
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)); } catch (error) { console.error(`compare-shard-strategies: ${error.message}`); process.exit(1); }
}
