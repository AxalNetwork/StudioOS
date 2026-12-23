#!/usr/bin/env node
/**
 * #8436: print, for one pull request, whether ci.yml's optional jobs (visual, og-tags, dev-backend)
 * run. ci.yml's `optional` job reads it from the base revision (D8436-p2).
 *
 *   node scripts/ci/optional-jobs.mjs <files.json> [--outputs]
 *
 * `files.json` is the concatenated GET /pulls/{n}/files pages; CHANGED_FILES is the PR's `changed_files`.
 * An unreadable file list runs all three. `--outputs` also writes `<job>=run` or `<job>=skip` to GITHUB_OUTPUT.
 * Always exits 0; a job with no output runs.
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { decide } from '../lib/optionalJobs8436.mjs';

let rows = null;
try { rows = JSON.parse(readFileSync(process.argv[2], 'utf8')); } catch { rows = null; }
const expected = process.env.CHANGED_FILES === undefined ? NaN : Number(process.env.CHANGED_FILES);
const decision = decide(rows, expected);
console.log(JSON.stringify({ kind: 'optional-jobs', version: 1, ...decision }));
if (process.argv.includes('--outputs') && process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(decision.jobs).map(([job, run]) => `${job}=${run ? 'run' : 'skip'}\n`).join(''));
}
