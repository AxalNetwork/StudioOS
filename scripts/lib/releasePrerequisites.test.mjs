/**
 * #10139: release prerequisites over synthetic main histories: missing, satisfied, superseded and
 * unrelated records, unreadable input, and a queue that recovers without retrying a held candidate.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_RANGE_COMMITS, SKIP_STATUSES, prerequisiteVerdict, readPrerequisites } from './releasePrerequisites.mjs';
import { COMPANION, history, sha } from './releasePrerequisitesFixtures.mjs';

const verdict = async (steps, deployed, candidate, open = []) => {
  const h = history(steps);
  return prerequisiteVerdict(sha(candidate), h.range(deployed, candidate), h.reads(open));
};
const states = v => v.records.map(r => [r.pr, r.state]);

test('unrelated: commits with no record, or another key, are clear and read no pull request', async () => {
  const steps = [{ id: 'a1', pr: 9001 }, { id: 'b2', pr: 9002, message: 'x\n\nRelease-Note: #9003\nAgent-Task: #9003' }];
  const h = history(steps);
  let reads = 0;
  const v = await prerequisiteVerdict(sha('b2'), h.range(null, 'b2'),
    { getPull: async () => { reads += 1; return null; }, contains: async () => true });
  assert.deepEqual(v, { status: 'clear', records: [] });
  assert.equal(reads, 0);
});

test('missing: the companion has not merged, so the dependent candidate is held', async () => {
  const v = await verdict(COMPANION.slice(0, 2), 'a1', 'b2', [9003]);
  assert.equal(v.status, 'held');
  assert.deepEqual(states(v), [[9003, 'missing']]);
});

test('a companion closed unmerged is missing too, not satisfied', async () => {
  const steps = [...COMPANION.slice(0, 2)];
  const h = history(steps);
  const v = await prerequisiteVerdict(sha('b2'), h.range('a1', 'b2'), {
    getPull: async n => ({ number: n, merged_at: null, merge_commit_sha: null, state: 'closed' }), contains: async () => true });
  assert.equal(v.status, 'held');
});

test('newer: the companion merged after the candidate, so it is deferred to the candidate that carries both', async () => {
  const v = await verdict(COMPANION, 'a1', 'b2');
  assert.equal(v.status, 'deferred');
  assert.deepEqual(v.records, [{ dependent: sha('b2'), pr: 9003, merged: sha('c3'), state: 'newer' }]);
});

test('satisfied: the candidate carries the dependent and its companion, in either order', async () => {
  assert.deepEqual(states(await verdict(COMPANION, 'a1', 'c3')), [[9003, 'satisfied']]);
  const reversed = [{ id: 'a1', pr: 9001 }, { id: 'c3', pr: 9003 }, { id: 'b2', pr: 9002, requires: [9003] }];
  const v = await verdict(reversed, 'c3', 'b2');
  assert.equal(v.status, 'clear');
  assert.deepEqual(states(v), [[9003, 'satisfied']]);
});

test('superseded: a record on a commit production already ships is out of range and no longer counts', async () => {
  // b2 shipped (its companion with it, or by an owner's decision); a later candidate does not re-read it.
  const steps = [...COMPANION.slice(0, 2), { id: 'd4', pr: 9004 }];
  assert.deepEqual(await verdict(steps, 'b2', 'd4', [9003]), { status: 'clear', records: [] });
});

test('every record must hold: one missing among satisfied holds, one newer among satisfied defers', async () => {
  const steps = [{ id: 'a1', pr: 9001 }, { id: 'b2', pr: 9002, requires: [9001, 9009] }, { id: 'c3', pr: 9003, requires: [9001] }];
  const held = await verdict(steps, null, 'c3', [9009]);
  assert.equal(held.status, 'held');
  assert.deepEqual(states(held), [[9001, 'satisfied'], [9009, 'missing'], [9001, 'satisfied']]);
  const later = [...steps, { id: 'e5', pr: 9009 }];
  assert.equal((await verdict(later, null, 'c3')).status, 'deferred');
  assert.equal((await verdict(later, null, 'e5')).status, 'clear');
});

test('a record line may stand in an earlier trailer block of a squash message', () => {
  const message = 'Squash (#9002)\n\n* first\n\nRelease-Requires: #9003\nAgent-Task: #9002\n\n* second\n\nAgent-Task: #9002';
  assert.deepEqual(readPrerequisites([{ sha: sha('b2'), commit: { message } }]).records, [{ dependent: sha('b2'), pr: 9003 }]);
});

test('unreadable: a malformed record, a cut-short range or a failed read refuses, never clears', async () => {
  for (const value of ['9003', '#0', 'https://example.invalid/pull/9003', '#9003 #9004', '']) {
    const steps = [{ id: 'b2', pr: 9002, message: `x\n\nRelease-Requires: ${value}` }];
    const v = await verdict(steps, null, 'b2');
    assert.equal(v.status, 'unreadable', value);
  }
  const h = history(COMPANION);
  const full = h.range('a1', 'c3');
  assert.equal((await prerequisiteVerdict(sha('c3'), { ...full, total_commits: 3 }, h.reads())).status, 'unreadable');
  const many = Array.from({ length: MAX_RANGE_COMMITS + 1 }, (_, i) => ({ sha: sha(`a${i}`), commit: { message: 'x' } }));
  assert.equal((await prerequisiteVerdict(sha('c3'), { total_commits: many.length, commits: many }, h.reads())).status, 'unreadable');
  assert.equal((await prerequisiteVerdict(sha('c3'), null, h.reads())).status, 'unreadable');
  assert.equal((await prerequisiteVerdict('c3', full, h.reads())).status, 'unreadable');
  const failing = { getPull: async () => { throw new Error('GitHub verification request failed (502).'); }, contains: async () => true };
  assert.deepEqual(await prerequisiteVerdict(sha('c3'), full, failing),
    { status: 'unreadable', reason: 'GitHub verification request failed (502).' });
  const wrong = { getPull: async () => ({ number: 1, merged_at: 'x', merge_commit_sha: sha('c3') }), contains: async () => true };
  assert.equal((await prerequisiteVerdict(sha('c3'), full, wrong)).status, 'unreadable');
  const badMerge = { getPull: async n => ({ number: n, merged_at: 'x', merge_commit_sha: 'c3' }), contains: async () => true };
  assert.equal((await prerequisiteVerdict(sha('c3'), full, badMerge)).status, 'unreadable');
});

// The serialized release queue: one admission per main push, oldest first, deployed advancing on each ship.
async function drain(steps, pushes, { open = () => [] } = {}) {
  const h = history(steps);
  let deployed = null;
  const log = [];
  for (const [i, candidate] of pushes.entries()) {
    const v = await prerequisiteVerdict(sha(candidate), h.range(deployed, candidate), h.reads(open(i)));
    log.push([candidate, v.status]);
    if (v.status === 'clear') deployed = candidate;
  }
  return { log, deployed };
}

test('queue recovery: the #10089/#10102 order ships both together, each candidate read once', async () => {
  // b2 is queued while c3 is already on main: b2 is deferred and c3 ships both.
  const late = await drain(COMPANION, ['a1', 'b2', 'c3']);
  assert.deepEqual(late, { log: [['a1', 'clear'], ['b2', 'deferred'], ['c3', 'clear']], deployed: 'c3' });
});

test('queue recovery: while the companion is open every later candidate is held, then its own push ships', async () => {
  const steps = [...COMPANION.slice(0, 2), { id: 'd4', pr: 9004 }, { id: 'e5', pr: 9003 }];
  // Before e5 lands, history() still knows 9003 merges at e5, so the runs at b2 and d4 must see it open.
  const h = history(steps);
  let deployed = null;
  const log = [];
  for (const candidate of ['a1', 'b2', 'd4', 'e5']) {
    const reads = h.reads();
    const before = candidate !== 'e5';
    const v = await prerequisiteVerdict(sha(candidate), h.range(deployed, candidate), before
      ? { ...reads, getPull: async n => (n === 9003 ? { number: n, merged_at: null, merge_commit_sha: null } : reads.getPull(n)) }
      : reads);
    log.push([candidate, v.status]);
    if (v.status === 'clear') deployed = candidate;
  }
  assert.deepEqual(log, [['a1', 'clear'], ['b2', 'held'], ['d4', 'held'], ['e5', 'clear']]);
  assert.equal(deployed, 'e5');
});

test('held and deferred are terminal skips: the admission does not poll on them', () => {
  assert.deepEqual(SKIP_STATUSES, ['held', 'deferred']);
  // scripts/verify-production-candidate.mjs polls only on these two; neither is a prerequisite status.
  for (const s of SKIP_STATUSES) assert.ok(!['waiting', 'unreadable'].includes(s));
});
