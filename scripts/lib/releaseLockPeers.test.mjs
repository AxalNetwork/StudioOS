// D9053 (#9053): a deploy waits on another run's rollback that is underway, a rollback in `act` yields to another run's running deploy, and neither can wait on the other.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEPLOY_JOB,
  ROLLBACK_JOB,
  deployRunning,
  peers,
  rollbackModeAfterPeers,
  rollbackUnderway,
  waitForRollbacks,
} from './releaseLockPeers.mjs';

const OWN = 9001;
const job = (name, status, id = 1) => ({ id, name, status, html_url: `https://example.test/job/${id}` });
const run = (id, ...jobs) => ({ id, jobs });

test('a rollback is underway unless it finished or waits for a reviewer', () => {
  for (const s of ['queued', 'pending', 'requested', 'in_progress']) assert.equal(rollbackUnderway(job(ROLLBACK_JOB, s)), true, s);
  for (const s of ['completed', 'waiting']) assert.equal(rollbackUnderway(job(ROLLBACK_JOB, s)), false, s);
  assert.equal(rollbackUnderway(job(DEPLOY_JOB, 'in_progress')), false, 'a deploy is not a rollback');
});

test('only a deploy a runner is running counts against a rollback', () => {
  assert.equal(deployRunning(job(DEPLOY_JOB, 'in_progress')), true);
  for (const s of ['queued', 'pending', 'waiting', 'completed']) assert.equal(deployRunning(job(DEPLOY_JOB, s)), false, s);
  assert.equal(deployRunning(job(ROLLBACK_JOB, 'in_progress')), false);
});

test('this run\'s own jobs never count', () => {
  const runs = [run(OWN, job(ROLLBACK_JOB, 'in_progress', 1)), run(42, job(ROLLBACK_JOB, 'in_progress', 2))];
  assert.deepEqual(peers(runs, rollbackUnderway, String(OWN)).map((p) => p.run), [42]);
  assert.deepEqual(peers([run(OWN, job(DEPLOY_JOB, 'in_progress'))], deployRunning, OWN), []);
});

test('in act, a running deploy elsewhere or an unreadable answer makes the rollback report only', () => {
  assert.deepEqual(rollbackModeAfterPeers('act', []), { mode: 'act', yielded: false, why: null });
  const busy = rollbackModeAfterPeers('act', [{ run: 42 }]);
  assert.equal(busy.mode, 'report');
  assert.equal(busy.yielded, true);
  assert.match(busy.why, /run 42/);
  assert.deepEqual({ ...rollbackModeAfterPeers('act', null), why: null }, { mode: 'report', yielded: true, why: null });
  // report never acts, so it never needs to yield; anything else stays off.
  assert.deepEqual(rollbackModeAfterPeers('report', [{ run: 42 }]), { mode: 'report', yielded: false, why: null });
  assert.equal(rollbackModeAfterPeers('ACT', []).mode, 'off');
});

test('the deploy waits until the other rollback finishes, sleeping between reads', async () => {
  const answers = [[run(42, job(ROLLBACK_JOB, 'in_progress'))], [run(42, job(ROLLBACK_JOB, 'in_progress'))], [run(42, job(ROLLBACK_JOB, 'completed'))]];
  const slept = [];
  const r = await waitForRollbacks({ ownRunId: OWN, read: async () => answers.shift(), sleep: async (ms) => { slept.push(ms); }, pollMs: 7 });
  assert.deepEqual(r, { ok: true, polls: 3 });
  assert.deepEqual(slept, [7, 7]);
});

test('the deploy fails before writing when the wait runs out, naming the rollback', async () => {
  const r = await waitForRollbacks({ ownRunId: OWN, read: async () => [run(42, job(ROLLBACK_JOB, 'queued', 5))], sleep: async () => {}, maxPolls: 3 });
  assert.equal(r.ok, false);
  assert.equal(r.polls, 3);
  assert.deepEqual(r.blocking.map((p) => [p.run, p.job]), [[42, 5]]);
});

test('unreadable runs are retried, then fail closed', async () => {
  let reads = 0;
  const flaky = await waitForRollbacks({ ownRunId: OWN, read: async () => { if (++reads < 3) throw new Error('503'); return []; }, sleep: async () => {} });
  assert.equal(flaky.ok, true);
  const down = await waitForRollbacks({ ownRunId: OWN, read: async () => { throw new Error('503'); }, sleep: async () => {}, maxErrors: 4 });
  assert.equal(down.ok, false);
  assert.equal(down.polls, 4);
  assert.match(down.why, /could not be read 4 times/);
});

test('a deploy and a rollback that start together cannot both act, and cannot wait on each other', async () => {
  // Both jobs are in_progress before either reads the other.
  const runs = [run(10, job(ROLLBACK_JOB, 'in_progress')), run(11, job(DEPLOY_JOB, 'in_progress'))];
  const rollback = rollbackModeAfterPeers('act', peers(runs, deployRunning, 10));
  assert.equal(rollback.mode, 'report', 'the rollback acted under a running deploy');
  // The rollback never waits; once it completes the deploy proceeds.
  const after = [run(10, job(ROLLBACK_JOB, 'completed')), run(11, job(DEPLOY_JOB, 'in_progress'))];
  const answers = [runs, after];
  const d = await waitForRollbacks({ ownRunId: 11, read: async () => answers.shift(), sleep: async () => {} });
  assert.deepEqual(d, { ok: true, polls: 2 });
});
