/** D10250 (#10250): a draft gets a diagnostic before another runner; verdict lag measures the actual prerequisite boundary. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { verdictLag, report } from '../../scripts/lib/ciScorecard.mjs';

const at = minutes => new Date(Date.UTC(2026, 11, 13) + minutes * 60_000).toISOString();
function run(lag, tier = 'draft', event = 'pull_request') {
  return { path: '.github/workflows/ci.yml', event, jobs: [
    { name: 'merge-queue run lookup', conclusion: 'skipped', completed_at: at(0) },
    { name: 'ci / fast', completed_at: at(10) },
    { name: 'suite (rest)', completed_at: at(20) },
    { name: 'landing gate', runner_id: 7, created_at: at(21), started_at: at(20 + lag) },
    { name: `test:drift (${tier === 'draft' ? 'draft fast tier' : 'full suite'})` },
    { name: 'unrelated advisory', completed_at: at(2000) },
  ] };
}

test('lag starts at the last prerequisite, not job creation, and separates event/tier with p95', () => {
  const real = run(1);
  real.jobs[2].completed_at = '2026-12-13T01:31:31Z';
  real.jobs[3].started_at = '2026-12-13T03:02:05Z';
  assert.equal(verdictLag([real])['pull_request / draft'].p50.value, 90 + 34 / 60);
  const values = verdictLag([run(1), run(5), run(100), run(2, 'full'), run(3, 'full', 'push'),
    { ...run(999), priorAttempt: true }, { ...run(999), path: '.github/workflows/other.yml' }]);
  assert.deepEqual(values['pull_request / draft'], { p50: { value: 5, n: 3 }, p95: { value: 100, n: 3 } });
  assert.equal(values['pull_request / full'].p95.value, 2);
  assert.equal(values['push / full'].p50.value, 3);
  const incomplete = run(4); incomplete.jobs[1].completed_at = null;
  assert.deepEqual(verdictLag([incomplete]), {}, 'an unsampled prerequisite is not measured as zero');
  const skipped=run(4);for(const j of skipped.jobs.slice(0,3)){j.completed_at=null;j.conclusion='skipped';}
  assert.deepEqual(verdictLag([skipped]), {}, 'all-skipped prerequisites with no timestamps do not throw');
  const backwards = run(-1);
  assert.deepEqual(verdictLag([backwards]), {}, 'inconsistent timestamps are not a negative wait');
  // The suite part was cancelled at minute 22 (later than fast, at 10); the gate got a runner at minute 26.
  const cancelledPart = run(6); cancelledPart.jobs[2] = { ...cancelledPart.jobs[2], conclusion: 'cancelled', completed_at: at(22) };
  assert.equal(verdictLag([cancelledPart])['pull_request / draft'].p50.value, 4, 'a cancelled prerequisite ends at its recorded completion');
  for (const runner_id of [0, null, undefined]) {
    const noRunner = run(3); noRunner.jobs[3] = { ...noRunner.jobs[3], runner_id, conclusion: 'cancelled' };
    assert.deepEqual(verdictLag([noRunner]), {}, `a landing gate with runner id ${runner_id} never started, whatever started_at says`);
  }
  const noGate = run(3); noGate.jobs.splice(4, 1);
  assert.deepEqual(Object.keys(verdictLag([noGate])), ['pull_request / unknown'], 'an absent gate job leaves the tier unknown, never guessed');
  assert.match(report({ runs: [real], prs: [], start: Date.parse(at(0)), now: Date.parse(at(200)), requests: 0 }), /Landing verdict lag.*pull_request \/ draft: 90\.6/);
});

const workflow = parse(readFileSync('.github/workflows/ci.yml', 'utf8'));
test('diagnostic always runs last on draft PRs, without changing permissions or required gates', () => {
  const suite = workflow.jobs.suite;
  const step = suite.steps.at(-1);
  assert.equal(step.name, 'Report draft suite result (D10250)');
  assert.match(step.if, /always\(\)/);
  assert.match(step.if, /github\.event_name == 'pull_request'/);
  assert.match(step.if, /github\.event\.pull_request\.draft/);
  assert.match(step.run, /GITHUB_STEP_SUMMARY/);
  assert.match(step.run, /::notice/);
  assert.equal(step.env.SUITE_RESULT, '${{ job.status }}');
  assert.deepEqual(suite.permissions, { contents: 'read', actions: 'write', checks: 'read' });
  assert.deepEqual(workflow.jobs.landing.needs, ['verified', 'fast', 'suite']);
  assert.equal(workflow.jobs.landing.if, 'always()');
  assert.match(workflow.jobs.gate.name, /test:drift/);
});

test('success, failure and cancellation are reported without failing or hiding the result', () => {
  const dir = mkdtempSync(join(tmpdir(), 'draft-feedback-10250-'));
  try {
    for (const result of ['success', 'failure', 'cancelled']) {
      const summary = join(dir, result);
      const out = spawnSync('bash', ['-e', '-c', workflow.jobs.suite.steps.at(-1).run], {
        encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: summary, SUITE_PART: 'rest', SUITE_RESULT: result },
      });
      assert.equal(out.status, 0, out.stderr);
      assert.match(out.stdout, new RegExp(`::notice.*rest: ${result}`));
      assert.match(readFileSync(summary, 'utf8'), new RegExp(`\\*\\*${result}\\*\\*`));
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
