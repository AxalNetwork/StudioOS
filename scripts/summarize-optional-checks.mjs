#!/usr/bin/env node
/**
 * D10488 (#10488): writes the scheduled smoke's optional checks to the run summary as verified, unavailable or failed
 * (`lib/optionalChecks.mjs`). For each check in OPTIONAL_CHECKS it reads `<ENV>_OUTCOME` (the step's
 * `steps.<id>.outcome`) and `<ENV>_LOG` (the file its output was captured to). It always exits 0: the checks stay
 * non-blocking, and the summary is what makes a failed one visible.
 *
 *   AI_CREDITS_OUTCOME=failure AI_CREDITS_LOG=ai.log STRIPE_OUTCOME=success STRIPE_LOG=stripe.log \
 *     node scripts/summarize-optional-checks.mjs
 */
import { appendFileSync, readFileSync } from 'node:fs';
import { OPTIONAL_CHECKS, optionalCheckState, optionalChecksSummary } from './lib/optionalChecks.mjs';

const read = (file) => { try { return file ? readFileSync(file, 'utf8') : ''; } catch { return ''; } };
const rows = OPTIONAL_CHECKS.map((check) => ({
  label: check.label,
  state: optionalCheckState(check, process.env[`${check.env}_OUTCOME`] || '', read(process.env[`${check.env}_LOG`])),
}));
for (const row of rows) console.log(`[optional] ${row.label}: ${row.state}`);
if (process.env.GITHUB_STEP_SUMMARY) {
  try { appendFileSync(process.env.GITHUB_STEP_SUMMARY, optionalChecksSummary(rows)); } catch { /* the console lines stand */ }
}
process.exit(0);
