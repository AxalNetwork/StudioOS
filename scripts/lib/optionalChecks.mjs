/**
 * D10488 (#10488): the scheduled smoke's optional checks, each as `verified`, `unavailable` or `failed` in its run
 * summary. They run under `continue-on-error`, so one can fail while the run stays green and nothing says so; the
 * summary step reads each step's outcome and captured output and never changes the run's exit code.
 *
 *   verified     the check ran and found nothing wrong;
 *   unavailable  the check did not read its subject: the step did not run (skipped, cancelled, no outcome), the
 *                surface is not deployed, or the smoke holds no credential for it;
 *   failed       the check ran and found something wrong: the step failed, or it printed a finding.
 *
 * A failure outranks everything: a failed step is never summarised as unavailable or verified.
 */
export const OPTIONAL_STATES = Object.freeze(['verified', 'unavailable', 'failed']);

/**
 * The two optional checks of `.github/workflows/post-deploy-smoke.yml`, by the step id the owner-landed diff gives
 * them. `unavailable` and `failed` match lines of the check's own output.
 */
export const OPTIONAL_CHECKS = Object.freeze([
  Object.freeze({ id: 'ai_credits', label: 'AI credits live check', env: 'AI_CREDITS',
    unavailable: [/ is not deployed yet \(HTTP /], failed: [/^✖ /m] }),
  Object.freeze({ id: 'stripe', label: 'Stripe reconciliation', env: 'STRIPE',
    unavailable: [/Stripe: not read \(/, /Stripe: could not be read /], failed: [/^::warning title=Stripe reconciliation::/m] }),
]);

/** One check's state from its step `outcome` (before continue-on-error) and its captured output. */
export function optionalCheckState(check, outcome, output) {
  if (outcome === 'failure') return 'failed';
  if (outcome !== 'success') return 'unavailable';
  const text = typeof output === 'string' ? output : '';
  if (check.unavailable.some((re) => re.test(text))) return 'unavailable';
  if (check.failed.some((re) => re.test(text))) return 'failed';
  return 'verified';
}

/** The run summary's section: one row per check, every check listed. */
export function optionalChecksSummary(rows) {
  const lines = ['### Optional checks', '', 'Warning steps: none of them fails the run (D10488).', '', '| Check | Result |', '| --- | --- |'];
  for (const row of rows) lines.push(`| ${row.label} | ${row.state} |`);
  return `${lines.join('\n')}\n\n`;
}
