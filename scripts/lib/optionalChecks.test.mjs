/** D10488 (#10488): the scheduled smoke's optional checks are summarised as verified, unavailable or failed. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OPTIONAL_CHECKS, optionalCheckState, optionalChecksSummary } from './optionalChecks.mjs';

const ROOT = new URL('../../', import.meta.url).pathname;
const ai = OPTIONAL_CHECKS.find((c) => c.id === 'ai_credits');
const stripe = OPTIONAL_CHECKS.find((c) => c.id === 'stripe');

test('a failed check is failed, an unread one unavailable, a passing one verified', () => {
  // Mutations checked: the failure outcome read after the output (a failed step with a not-deployed line read as
  // unavailable); a skipped step read as verified; the Stripe warning line not read as a finding.
  assert.equal(optionalCheckState(ai, 'failure', '✖ https://axal.vc: /api/billing/plans answered HTTP 500'), 'failed');
  assert.equal(optionalCheckState(ai, 'failure', '⚠ https://axal.vc: /api/billing/plans is not deployed yet (HTTP 404)'), 'failed');
  assert.equal(optionalCheckState(ai, 'success', '⚠ https://axal.vc: /api/billing/plans is not deployed yet (HTTP 404, HTML)'), 'unavailable');
  assert.equal(optionalCheckState(ai, 'success', '✓ https://axal.vc: /api/billing/plans and /plans-and-pricing'), 'verified');
  assert.equal(optionalCheckState(ai, 'skipped', ''), 'unavailable');
  assert.equal(optionalCheckState(ai, '', ''), 'unavailable');
  assert.equal(optionalCheckState(ai, 'cancelled', ''), 'unavailable');
  // Stripe always exits 0: its own line carries the state.
  assert.equal(optionalCheckState(stripe, 'success', "::warning title=Stripe reconciliation::Stripe: not read (the smoke holds no read credential for the reconciliation; giving it one is the owner's decision, D8512)."), 'unavailable');
  assert.equal(optionalCheckState(stripe, 'success', '::warning title=Stripe reconciliation::Stripe: drift over 7 days: 3 unmatched'), 'failed');
  assert.equal(optionalCheckState(stripe, 'success', '✓ Stripe: reconciled over 7 days: 12 matched'), 'verified');
});

test('the summary lists every check with its state', () => {
  // Mutation checked: a failed row dropped or written as passed.
  const text = optionalChecksSummary([{ label: 'AI credits live check', state: 'failed' }, { label: 'Stripe reconciliation', state: 'unavailable' }]);
  assert.match(text, /\| AI credits live check \| failed \|/);
  assert.match(text, /\| Stripe reconciliation \| unavailable \|/);
  assert.doesNotMatch(text, /passed|verified/);
});

test('the summary step names each state and exits 0 in all three', () => {
  // Mutations checked: the CLI exiting non-zero on a failed check (the run would turn red); a check left out.
  const dir = mkdtempSync(join(tmpdir(), 'optional-checks-10488-'));
  try {
    writeFileSync(join(dir, 'ai.log'), '✖ https://axal.vc: /api/billing/plans answered HTTP 500\n');
    writeFileSync(join(dir, 'stripe.log'), '✓ Stripe: reconciled over 7 days: 12 matched\n');
    const cases = [
      [{ AI_CREDITS_OUTCOME: 'failure', AI_CREDITS_LOG: join(dir, 'ai.log'), STRIPE_OUTCOME: 'success', STRIPE_LOG: join(dir, 'stripe.log') }, ['failed', 'verified']],
      [{ AI_CREDITS_OUTCOME: 'skipped', AI_CREDITS_LOG: '', STRIPE_OUTCOME: '', STRIPE_LOG: join(dir, 'missing.log') }, ['unavailable', 'unavailable']],
      [{ AI_CREDITS_OUTCOME: 'success', AI_CREDITS_LOG: join(dir, 'stripe.log'), STRIPE_OUTCOME: 'success', STRIPE_LOG: join(dir, 'stripe.log') }, ['verified', 'verified']],
    ];
    for (const [env, [aiState, stripeState]] of cases) {
      writeFileSync(join(dir, 'summary.md'), '');
      const r = spawnSync(process.execPath, [join(ROOT, 'scripts/summarize-optional-checks.mjs')], {
        env: { ...process.env, ...env, GITHUB_STEP_SUMMARY: join(dir, 'summary.md') }, encoding: 'utf8', timeout: 10000 });
      const summary = readFileSync(join(dir, 'summary.md'), 'utf8');
      assert.deepEqual([r.status, summary.includes(`| AI credits live check | ${aiState} |`), summary.includes(`| Stripe reconciliation | ${stripeState} |`)],
        [0, true, true], JSON.stringify(env));
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
