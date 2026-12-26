#!/usr/bin/env node
/**
 * The frontend shell growing past its budget (#4573): the critical path every
 * first visit fetches (entry, modulepreloads, stylesheets, the entry's static
 * imports) over 371 KiB brotli or 95 files, or the entry chunk over 685 KiB
 * raw. The budgets are the 2026-11-06 baseline plus a little room; a PR that
 * moves code into the shell on purpose raises them and says why. Reads `docs/`
 * only; never builds.
 *
 * #4573 (Performance P1) — the frontend shell's size budget.
 *
 * Fails when what every first visit must fetch before the app runs (the entry
 * module, its modulepreloads, the stylesheets index.html links, and whatever
 * the entry imports statically) grows past its budget. Measured from the
 * built `docs/` by `scripts/perf/bundle-baseline.mjs`; brotli at quality 11 is
 * this script's own estimate of what an edge serves, comparable build to
 * build.
 *
 * THE BUDGETS ARE THE BASELINE PLUS A LITTLE ROOM, NOT A TARGET. Measured at
 * the baseline commit (documentation/audits/PERFORMANCE_BASELINE_2026-11-06.md):
 * 486.5 KiB brotli over 86 files, the entry chunk 851.2 KiB raw. A PR that
 * moves code into the shell on purpose raises the number here and says why in
 * its body; a PR that makes the shell lighter lowers it, so the gain is kept.
 *
 * IT NEVER BUILDS. Like check-docs-assets-closure.mjs it reads `docs/`, which
 * is build output and not committed (D529): run `npm run build` first.
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DOCS, analyse, stem } from './perf/bundle-baseline.mjs';

export const BUDGET = Object.freeze({
  /**
   * The shell's critical path, brotli bytes. 500 KiB until 2026-11-08, when main reached
   * 500.0 KiB with the one sidebar for every held licence (D4473, #5006), which App.jsx builds
   * for every member and so belongs in the shell; #4565's draft legal routes add 0.2 KiB. Raised
   * to 504 KiB by the owner's call: the same few KiB of room the baseline had.
   */
  // D9206: current-main baseline 459484 B; integrated 375237 B + 9787 B room.
  // #9989: TotpEnrollment and its QR-code library load only when someone sets up an authenticator
  // (main 370.5 KiB, without them 360.5 KiB); lowered to 371 KiB, D9206's room kept.
  criticalBrotli: 371 * 1024,
  /** The files on it. */
  criticalFiles: 95,
  /** The entry chunk alone, raw bytes (what the browser parses before anything renders). */
  // D9206: current-main baseline 750970 B; integrated 723474 B + 9710 B room.
  // #7745/#7753/#9070 (#9014): two Super Admin route areas, which App.jsx's eager glob puts in
  // the entry (main 714.6 KiB, with them 716.4 KiB after sharing one import site for the five
  // console pages); raised 2 KiB so the room main had stays.
  // #8682 (D8682): the narrow header is its own lazy chunk; what stays in the entry on purpose is the
  // drawer's Workspace menu dialog (useDrawerDialog: focus in, Tab kept inside, Escape returns focus) and
  // the account menu's arrow keys, which App.jsx runs for every member at every width (main 716.4 KiB,
  // with them 719.8 KiB); raised 4 KiB, the 3.4 KiB rounded up, so the room main had stays.
  // #9989: that room had worn to 49 B, so every PR adding shell code failed this check in the merge queue
  // only. VerifyEmailPage now loads TotpEnrollment (and qrcode) lazily: main 739279 B, without them
  // 705781 B; lowered to 699 KiB, which gives back D9206's ~9.5 KiB of room.
  // #8793 (D8793): the session-expiry path stays in the entry on purpose: the 401 capture in api.js must be
  // sent before the tab navigates to sign-in, and the tab heartbeat runs for every signed-in member
  // (lib/sessionEnd.js, lib/inactivity.js). On #9989's main they add 1,899 B (705,781 B to 707,680 B).
  // D8676 (#8676): the register page's role choice (RegisterRole and its copy) rides in the entry
  // because auth pages must not load lazily (auth_pages_eager.test.mjs). On #9989's main it adds 8,364 B
  // (705,781 B to 714,145 B). Together: #9989's 699 KiB plus 2 KiB plus 9 KiB, keeping its room for the next PR.
  // D11052 (#11052): a page's preload list no longer repeats scripts the entry already loaded (main 724,970 B, without
  // them 691,813 B). Lowered to 685 KiB, which gives back the ~9.5 KiB of room that had worn to 2 KiB.
  entryRaw: 685 * 1024,
});

const kib = (n) => `${(n / 1024).toFixed(1)} KiB`;

/** The ways a measured shell breaks the budget, as sentences; [] when it holds. */
export function overBudget(critical, budget = BUDGET) {
  const out = [];
  if (critical.size.brotli > budget.criticalBrotli) out.push(`the critical path is ${kib(critical.size.brotli)} brotli, over its ${kib(budget.criticalBrotli)} budget`);
  if (critical.files > budget.criticalFiles) out.push(`the critical path is ${critical.files} files, over its budget of ${budget.criticalFiles}`);
  const entry = critical.largest.find((f) => f.file === critical.entry);
  if (entry && entry.raw > budget.entryRaw) out.push(`the entry chunk is ${kib(entry.raw)} raw, over its ${kib(budget.entryRaw)} budget`);
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (!existsSync(join(DOCS, 'index.html'))) {
    console.error('✖ check-bundle-budget: docs/index.html is missing.\n  docs/ is build output and is not committed (D529) — run `npm run build` from the repo root.');
    process.exit(1);
  }
  const { critical } = analyse(DOCS, { full: false });
  const problems = overBudget(critical);
  if (problems.length) {
    console.error(`✖ check-bundle-budget:\n  - ${problems.join('\n  - ')}\n  heaviest on the path: ${critical.largest.slice(0, 5).map((f) => `${stem(f.file)} ${kib(f.brotli)}`).join(', ')}`);
    process.exit(1);
  }
  console.log(`✓ check-bundle-budget: the shell is ${critical.files} files, ${kib(critical.size.brotli)} brotli (budget ${kib(BUDGET.criticalBrotli)}).`);
}
