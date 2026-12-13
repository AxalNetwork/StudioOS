#!/usr/bin/env node
/**
 * #8436: print, for one pull request, whether ci.yml's optional jobs (visual, og-tags, dev-backend)
 * would run, in shadow. It changes no check and skips nothing.
 *
 *   node scripts/ci/optional-jobs.mjs <files.json>
 *
 * `files.json` is the concatenated GET /pulls/{n}/files pages; CHANGED_FILES is the PR's `changed_files`.
 * An unreadable file list runs all three. Always exits 0.
 */
import { readFileSync } from 'node:fs';
import { decide } from '../lib/optionalJobs8436.mjs';

let rows = null;
try { rows = JSON.parse(readFileSync(process.argv[2], 'utf8')); } catch { rows = null; }
const expected = process.env.CHANGED_FILES === undefined ? NaN : Number(process.env.CHANGED_FILES);
console.log(JSON.stringify({ kind: 'optional-jobs-shadow', version: 1, ...decide(rows, expected) }));
