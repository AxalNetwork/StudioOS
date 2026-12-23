/**
 * D5506 (#5506): merges per runner-hour, and the merge-queue runner minutes no merge kept (repeated work).
 *
 *   node --import ./frontend/test/_deck-loader.mjs --test frontend/test/ci_scorecard_5506.test.mjs
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import * as m from '../../scripts/lib/ciScorecard.mjs';

const at = n => `2026-11-11T${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}:00Z`;
// D10252: the scorecard times a job only when GitHub names its runner, so these jobs carry one.
const job = (start, end, conclusion = 'success') => ({ name: 'suite', runner_id: 7, created_at: at(start), started_at: at(start), completed_at: at(end), conclusion, steps: [] });
const SHA = c => c.repeat(40);
const queue = (id, pr, sha, jobs, extra = {}) => ({
  id, event: 'merge_group', path: '.github/workflows/ci.yml', head_sha: SHA(sha), head_branch: `gh-readonly-queue/main/pr-${pr}-${SHA('0')}`,
  name: 'CI', status: 'completed', conclusion: 'success', created_at: at(jobs[0]?.started_at ? Number(jobs[0].started_at.slice(14, 16)) + 60 * Number(jobs[0].started_at.slice(11, 13)) : 0), jobs, ...extra,
});

// PR 1: a first candidate (a) at 0-30 min was superseded; it merged at its second candidate (b).
// PR 2: removed at 40 without merging; one job of its candidate started after removal.
// PR 3: still queued. PR 9: no timeline in the window.
const prs = [
  { number: 1, mergedAt: at(90), mergeCommit: SHA('b'), entries: [{ start: at(0), end: at(30) }, { start: at(31), end: at(90) }] },
  { number: 2, mergedAt: null, mergeCommit: null, entries: [{ start: at(0), end: at(40) }] },
  { number: 3, mergedAt: null, mergeCommit: null, entries: [{ start: at(50), end: null }] },
];
const runs = [
  queue(10, 1, 'a', [job(0, 20)]),
  queue(11, 1, 'b', [job(31, 61), job(31, 41, 'skipped')]),
  queue(12, 2, 'c', [job(0, 30), job(40, 50)]),
  queue(13, 3, 'd', [job(50, 70)]),
  queue(14, 9, 'e', [job(0, 5)]),
  queue(11, 1, 'b', [job(20, 30)], { priorAttempt: true, run_attempt: 1 }),
  // Not queue work: a pull_request run with the same head is not counted.
  { ...queue(15, 1, 'b', [job(0, 100)]), event: 'pull_request' },
];

test('repeated work: each queue job minute goes to exactly one bucket', () => {
  const r = m.repeatedQueueWork({ runs, prs });
  // Mutation checked: `pr.mergeCommit === run.head_sha` changed to `pr.mergedAt` (a's 20 min counted as kept).
  assert.equal(r.kept, 30, 'only the merged candidate b');
  // Mutation checked: the pending branch removed (PR 3's 20 min counted as not merged).
  assert.equal(r.pending, 20);
  assert.equal(r.notMerged, 20 + 30 + 10, 'superseded a, and PR 2 removed without merging');
  // Mutation checked: `>=` on the removal time changed to `>` (the job that started at removal not counted).
  assert.equal(r.afterRemoval, 10, 'PR 2 job that started at its removal');
  // Mutation checked: the priorAttempt branch removed (the re-run attempt counted as kept).
  assert.equal(r.rerun, 10);
  assert.equal(r.unattributed, 5, 'PR 9 has no timeline');
  assert.equal(r.jobs, 7, 'skipped jobs and non-queue runs are not counted');
  assert.equal(r.repeated, 70);
  assert.equal(r.value, 70 / (30 + 70 + 20));
  assert.equal(r.perMergedPr, 70);
  assert.equal(r.merged, 1);
});

test('repeated work: merged with no merge commit read is unattributed, not kept or wasted', () => {
  const r = m.repeatedQueueWork({ runs: [queue(20, 4, 'f', [job(0, 10)])], prs: [{ number: 4, mergedAt: at(10), mergeCommit: null, entries: [{ start: at(0), end: at(10) }] }] });
  // Mutation checked: the `pr.mergedAt && !pr.mergeCommit` clause removed (counted as not merged).
  assert.deepEqual([r.unattributed, r.repeated, r.value, r.perMergedPr], [10, 0, null, 0]);
  assert.deepEqual(m.repeatedQueueWork({ runs: [], prs: [] }).value, null);
});

test('merges per runner-hour is the inverse of runner minutes per merged PR, null when either is empty', () => {
  const cost = m.runnerMinPerMergedPr(runs, prs);
  const r = m.mergesPerRunnerHour(runs, prs);
  // Mutation checked: `60 / cost.value` changed to `cost.value / 60`.
  assert.equal(r.value, 60 / cost.value);
  assert.equal(r.n, 1);
  assert.equal(m.mergesPerRunnerHour(runs, []).value, null);
  assert.equal(m.mergesPerRunnerHour([], prs).value, null);
});

test('the report prints both rows, and counts re-run attempts it would otherwise drop', () => {
  // Like the runner-minute row, merges per runner-hour reads the all-workflow listing (runs); repeated work reads both.
  const out = m.report({ runs, queueRuns: runs, prs, start: Date.parse(at(0)), now: Date.parse(at(120)), requests: 0 });
  assert.match(out, /\| Merges per runner-hour \| [\d.]+ \(n=1\) \|/);
  // Mutation checked: the priors list removed from the report's input (re-runs 0.0).
  assert.match(out, /\| Queue runner minutes no merge kept \(%\) \| 58\.3 \(n=7\); 70\.0 of 120\.0 min, after removal 10\.0, re-runs 10\.0, per merged PR 70\.0, still queued 20\.0, unattributed 5\.0 \|/);
});
