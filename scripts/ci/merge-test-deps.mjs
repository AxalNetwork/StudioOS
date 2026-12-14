#!/usr/bin/env node
/** D5608 — deterministic commit-level dependency and timing artifacts. */
import { globSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { suiteGlobs } from '../lib/testSuites.mjs';

const LISTS = ['reads', 'directories', 'modules', 'sqlite', 'children'];
// D10227: the suites `test:drift` runs with `--test`, from the module the selector reads too (D5608-p3 had to add
// merge-control here by hand once; the selector then missed it).
export const EXPECTED = Object.freeze(suiteGlobs());

function unique(items) {
  return [...new Set(items)].sort();
}

export function mergeTraces(records, expected, { sha, node, invalid = 0 }) {
  const byTest = new Map();
  for (const record of records) {
    if (!byTest.has(record.test)) byTest.set(record.test, []);
    byTest.get(record.test).push(record);
  }

  const deps = [];
  const timings = [];
  const rooted = new Set();
  for (const test of [...byTest.keys()].sort()) {
    const group = byTest.get(test);
    const roots = group.filter((row) => row.isTest);
    if (roots.length) rooted.add(test);
    deps.push([test, {
      ...Object.fromEntries(LISTS.map((key) => [key, unique(group.flatMap((row) => row[key]))])),
      probes: {
        hits: unique(group.flatMap((row) => row.probes.hits)),
        misses: unique(group.flatMap((row) => row.probes.misses)),
      },
      opaque: !roots.length || group.some((row) => row.opaque),
    }]);
    if (roots.length) {
      timings.push([test, {
        wallMs: Math.max(...roots.map((row) => row.wallMs)),
        exitCode: Math.max(...roots.map((row) => row.exitCode)),
      }]);
    }
  }
  const untraced = unique(expected.filter((path) => !rooted.has(path)));
  // D10230: a trace is complete only when every expected test has a root record and no process record was invalid.
  // Both files say so, so neither the selector nor a timing plan can use a partial trace as if it were whole.
  const expectedCount = unique(expected).length;
  const complete = expectedCount > 0 && untraced.length === 0 && invalid === 0;
  const coverage = { complete, expectedCount, untracedCount: untraced.length, invalid };
  return {
    dependencies: { sha, node, ...coverage, tests: Object.fromEntries(deps) },
    timings: { sha, node, ...coverage, tests: Object.fromEntries(timings), untraced },
  };
}

function valid(row) {
  return row && typeof row.test === 'string' && typeof row.isTest === 'boolean' &&
    typeof row.opaque === 'boolean' && Number.isFinite(row.wallMs) && row.wallMs >= 0 && Number.isInteger(row.exitCode) &&
    [...LISTS.map((key) => row[key]), row.probes?.hits, row.probes?.misses]
      .every((list) => Array.isArray(list) && list.every((item) => typeof item === 'string'));
}

function* tracePaths(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) yield* tracePaths(path);
    if (entry.isFile() && entry.name.endsWith('.trace.json')) yield path;
  }
}

function main(args) {
  const [input, output, sha, ...rest] = args;
  if (!input || !output || !/^[a-f0-9]{40}$/.test(sha ?? '') || rest.length) {
    throw new Error('Usage: node scripts/ci/merge-test-deps.mjs <trace-directory> <output-directory> <sha>');
  }
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const records = [];
  let invalid = 0;
  for (const path of tracePaths(input)) {
    try {
      const row = JSON.parse(readFileSync(path, 'utf8'));
      if (!valid(row)) throw new Error('Invalid trace.');
      records.push(row);
    } catch { invalid += 1; }
  }
  const expected = globSync(EXPECTED, { cwd: root });
  const { dependencies, timings } = mergeTraces(records, expected, { sha, node: process.version, invalid });
  mkdirSync(output, { recursive: true });
  for (const [name, data] of [['test-deps.json', dependencies], ['test-timings.json', timings]]) {
    writeFileSync(join(output, name), `${JSON.stringify(data, null, 2)}\n`);
  }
  const opaque = Object.values(dependencies.tests).filter((row) => row.opaque).length;
  console.log(`Trace: ${Object.keys(timings.tests).length} tests recorded, ${opaque} opaque, ${timings.untraced.length} untraced, ${invalid} invalid process records; complete: ${dependencies.complete}.`);
  if (timings.untraced.length) console.log(`Untraced tests:\n${timings.untraced.join('\n')}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)); }
  catch (error) {
    console.error(`merge-test-deps: ${error.message}`);
    process.exitCode = 1;
  }
}
