/**
 * D10059 (#10059): report a pull request's CI lanes, in shadow. It changes no check.
 *
 *   node scripts/ci/pr-lane.mjs <files.json> [failed.json]
 *
 * `files.json` is the concatenated GET /pulls/{n}/files pages (an array of { filename, previous_filename? }).
 * AUTHOR is the PR author's login and CHANGED_FILES the PR's `changed_files`; a list shorter than that is
 * incomplete and classifies as `full`. `failed.json`, an array of failed job names, adds the shadow score.
 * Writes pr-lane.json, and a table to GITHUB_STEP_SUMMARY when it is set. Always exits 0.
 */
import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { classify, score, wouldRun } from '../lib/prLane.mjs';

// One read, no separate existence check: a file that is absent reads as null.
const readIfPresent = path => {
  try { return readFileSync(path); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
};
const full = reason => ({ lanes: ['full'], full: true, dependency: false, reason });
let record;
try {
  const rows = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  const files = rows.flatMap(row => [row.filename, row.previous_filename].filter(name => name !== undefined));
  const expected = Number(process.env.CHANGED_FILES);
  const classification = classify({ files, author: process.env.AUTHOR, complete: Number.isSafeInteger(expected) && rows.length === expected });
  // The planner also writes suite-plan.json for the CI artifact; this report leaves no file but its own,
  // and puts back a plan that was already there (the CI suite job writes one before its tests run).
  const before = readIfPresent('suite-plan.json');
  let parts;
  try { parts = JSON.parse(execFileSync(process.execPath, ['scripts/test-drift-parts.mjs', '--plan', '--equal-weights'], { encoding: 'utf8' })); }
  finally { if (before === null) rmSync('suite-plan.json', { force: true }); else writeFileSync('suite-plan.json', before); }
  record = { kind: 'pr-lane-shadow', version: 1, ...classification, files: rows.length, would_run: wouldRun(classification, parts),
    skipped_parts: parts.filter(part => !wouldRun(classification, parts).parts.includes(part)) };
  if (process.argv[3]) record.score = score(classification, parts, JSON.parse(readFileSync(process.argv[3], 'utf8')));
} catch (error) {
  record = { kind: 'pr-lane-shadow', version: 1, ...full(`shadow-setup-failed:${error?.name ?? 'Error'}`), would_run: null, skipped_parts: [] };
}
writeFileSync('pr-lane.json', JSON.stringify(record) + '\n');
console.log(JSON.stringify(record));
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, [
    '### CI lane (shadow, D10059)', '',
    `Lanes: **${record.lanes.join(', ')}**${record.dependency ? ' (dependency bump)' : ''} — ${record.reason}`, '',
    record.would_run
      ? `Would run: ${record.would_run.parts.join(', ')}${record.would_run.visual ? ', visual and axe' : ''}${record.would_run.promptEval ? ', prompt eval' : ''}`
      : 'Would run: everything',
    `Would skip: ${record.skipped_parts.length ? record.skipped_parts.join(', ') : 'nothing'}${record.would_run && !record.would_run.visual ? ', visual and axe' : ''}`, '',
    'Nothing was skipped: this report is shadow only.', ''].join('\n'));
}
