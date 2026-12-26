#!/usr/bin/env node
/**
 * #10266: run named node:test files and fail unless every one exists and really ran tests.
 * Usage: node scripts/ci/run-counted-tests.mjs <test file>...
 * Fails (exit 1) when a named file is missing, when node --test fails, when a file ran no test
 * (Node 22 reports an empty file as "# tests 1" and exits 0 for a missing file under some
 * reporters, so neither the summary nor the exit code is enough), or when any test or suite was skipped
 * or marked todo. Prints the discovered files and the executed tests as two separate lines.
 * `.ts` files run with the Worker's type-stripping loader, as the Worker suite does.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPORTER = fileURLToPath(new URL('./test-count-reporter.mjs', import.meta.url));
const TS_FLAGS = ['--experimental-strip-types', '--no-warnings', '--import', './cloudflare-worker/test/_ts-loader.mjs'];

export function verdict(files, counts, exitCode) {
  const problems = [];
  if (!files.length) problems.push('no test file was named');
  for (const file of files) {
    const row = counts[resolve(file)];
    if (!row || row.tests === 0) problems.push(`${file} ran no test`);
    else {
      if (row.skipped) problems.push(`${file} skipped ${row.skipped} test(s)`);
      if (row.todo) problems.push(`${file} left ${row.todo} test(s) as todo`);
    }
    if (row?.skippedSuites) problems.push(`${file} skipped ${row.skippedSuites} suite(s)`);
    if (row?.todoSuites) problems.push(`${file} left ${row.todoSuites} suite(s) as todo`);
  }
  if (exitCode !== 0) problems.push(`node --test exited ${exitCode}`);
  return problems;
}

function main(files) {
  const missing = files.filter(file => !existsSync(file));
  console.log(`discovered: ${files.length} file(s): ${files.join(', ') || '(none)'}`);
  if (!files.length || missing.length) {
    for (const file of missing) console.error(`::error::expected contract file is missing: ${file}`);
    if (!files.length) console.error('::error::no test file was named');
    return 1;
  }
  const dir = mkdtempSync(join(tmpdir(), 'counted-tests-'));
  const out = join(dir, 'counts.json');
  try {
    const flags = files.some(f => f.endsWith('.ts')) ? TS_FLAGS : [];
    // Under an outer node --test, NODE_TEST_CONTEXT switches the child to the parent's protocol
    // and our reporter never runs; this run always reports for itself.
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const run = spawnSync(process.execPath, [...flags, '--test',
      '--test-reporter=spec', '--test-reporter-destination=stdout',
      `--test-reporter=${REPORTER}`, `--test-reporter-destination=${out}`, ...files], { stdio: 'inherit', env });
    const counts = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8').trim() || '{}') : {};
    const total = files.reduce((n, f) => n + (counts[resolve(f)]?.tests || 0), 0);
    console.log(`executed: ${total} test(s): ${files.map(f => `${f} ${counts[resolve(f)]?.tests || 0}`).join(', ')}`);
    const problems = verdict(files, counts, run.status ?? 1);
    for (const p of problems) console.error(`::error::${p}`);
    return problems.length ? 1 : 0;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
