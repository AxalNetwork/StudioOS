// D9053 (#9053): a deploy waits on another run's rollback that is underway, a rollback in `act` yields to another run's running deploy, and neither can wait on the other.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEPLOY_JOB,
  ROLLBACK_JOB,
  deployRunning,
  peers,
  rollbackModeAfterPeers,
  listUnfinishedRuns,
  readPeerRuns,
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

// D10496 (#10496): peer discovery reads every unfinished run, by status and to the last page.

/** A fake GitHub over `all` (newest first): the status-filtered listing pages, the unfiltered one is today's read. */
function fakeGitHub(all, { jobsOf = () => [], tamper = () => null } = {}) {
  const calls = [];
  const get = async (path) => {
    calls.push(path);
    const u = new URL(path, 'https://api.test');
    const jobs = u.pathname.match(/^\/actions\/runs\/(\d+)\/jobs$/);
    if (jobs) return { jobs: jobsOf(Number(jobs[1])) };
    const status = u.searchParams.get('status');
    const perPage = Number(u.searchParams.get('per_page'));
    const page = Number(u.searchParams.get('page') ?? 1);
    const matching = status ? all.filter((r) => r.status === status) : all;
    const answer = { total_count: matching.length, workflow_runs: matching.slice((page - 1) * perPage, page * perPage) };
    return tamper({ status, page, answer }) ?? answer;
  };
  return { get, calls };
}

// What main did before D10496: one page of the 50 newest runs, unfinished ones kept.
async function singlePageRead(get) {
  const listed = await get('/actions/workflows/cloudflare-worker-deploy.yml/runs?per_page=50');
  return listed.workflow_runs.filter((r) => r.status !== 'completed').map((r) => ({ id: r.id, jobs: [] }));
}

const completedRuns = (n, from) => Array.from({ length: n }, (_, i) => ({ id: from - i, status: 'completed' }));

test('an unfinished rollback beyond the 50 newest runs is found', async () => {
  // 60 newer runs have finished; the rollback of run 500 is still in progress.
  const all = [...completedRuns(60, 1000), { id: 500, status: 'in_progress' }];
  const { get } = fakeGitHub(all, { jobsOf: (id) => (id === 500 ? [job(ROLLBACK_JOB, 'in_progress', 77)] : []) });
  assert.deepEqual(await singlePageRead(get), [], 'the old read sees no peer (the bug this guards)');
  const runs = await readPeerRuns(get);
  assert.deepEqual(peers(runs, rollbackUnderway, OWN).map((p) => [p.run, p.job]), [[500, 77]]);
  const d = await waitForRollbacks({ ownRunId: OWN, read: () => readPeerRuns(get), sleep: async () => {}, maxPolls: 2 });
  assert.equal(d.ok, false, 'the deploy went ahead under an older rollback');
});

test('runs over several pages and several statuses are each returned once', async () => {
  const queued = Array.from({ length: 230 }, (_, i) => ({ id: 5000 - i, status: 'queued' }));
  const others = [{ id: 9, status: 'in_progress' }, { id: 8, status: 'waiting' }, { id: 7, status: 'pending' }, { id: 6, status: 'requested' }];
  const { get, calls } = fakeGitHub([...completedRuns(40, 9000), ...queued, ...others]);
  const runs = await listUnfinishedRuns(get, { perPage: 100 });
  assert.equal(runs.length, 234);
  assert.equal(new Set(runs.map((r) => r.id)).size, 234);
  assert.ok(runs.every((r) => r.status !== 'completed'));
  assert.equal(calls.filter((c) => c.includes('status=queued')).length, 3, 'queued is read to its third page');
  for (const s of ['in_progress', 'waiting', 'pending', 'requested']) assert.ok(calls.some((c) => c.includes(`status=${s}&`)), s);
  // A run listed under two statuses (it moved between reads) counts once.
  const moved = fakeGitHub([{ id: 3, status: 'queued' }], { tamper: ({ status }) => (status === 'in_progress' ? { total_count: 1, workflow_runs: [{ id: 3, status: 'in_progress' }] } : null) });
  assert.deepEqual((await listUnfinishedRuns(moved.get)).map((r) => r.id), [3]);
});

test('a short, malformed, moving or runaway listing is unreadable, never no peer', async () => {
  const queued = Array.from({ length: 150 }, (_, i) => ({ id: 800 - i, status: 'queued' }));
  const cases = {
    'short of total_count': ({ status, answer }) => (status === 'queued' ? { ...answer, total_count: answer.total_count + 1 } : null),
    'workflow_runs not an array': ({ status }) => (status === 'waiting' ? { total_count: 0, workflow_runs: null } : null),
    'total_count missing': ({ status }) => (status === 'pending' ? { workflow_runs: [] } : null),
    'total_count negative': ({ status, answer }) => (status === 'queued' ? { ...answer, total_count: -1 } : null),
    'a run without an id': ({ status, page, answer }) => (status === 'queued' && page === 2 ? { ...answer, workflow_runs: [{ status: 'queued' }, ...answer.workflow_runs] } : null),
    'count changed between pages': ({ status, page, answer }) => (status === 'queued' && page === 2 ? { ...answer, total_count: 149 } : null),
  };
  for (const [name, tamper] of Object.entries(cases)) {
    const { get } = fakeGitHub(queued, { tamper });
    await assert.rejects(listUnfinishedRuns(get), /unreadable/i, name);
  }
  const { get } = fakeGitHub(queued);
  await assert.rejects(listUnfinishedRuns(get, { maxPages: 1 }), /more than 1 pages/, 'the page cap');
  assert.equal((await listUnfinishedRuns(get, { maxPages: 2 })).length, 150, 'within the cap it reads them all');
  // A run whose jobs cannot be read is unreadable too.
  await assert.rejects(readPeerRuns(fakeGitHub([{ id: 4, status: 'queued' }], { jobsOf: () => null }).get), /Jobs unreadable/);
  // Empty is a complete answer when GitHub says there are none.
  assert.deepEqual(await listUnfinishedRuns(fakeGitHub(completedRuns(5, 10)).get), []);
});

test('an unreadable listing keeps the deploy waiting closed and the rollback in report', async () => {
  const short = fakeGitHub([{ id: 500, status: 'in_progress' }], { tamper: ({ status, answer }) => (status === 'in_progress' ? { ...answer, workflow_runs: [] } : null) });
  const d = await waitForRollbacks({ ownRunId: OWN, read: () => readPeerRuns(short.get), sleep: async () => {}, maxErrors: 3 });
  assert.equal(d.ok, false);
  assert.match(d.why, /could not be read 3 times/);
  // As release-lock-peers.mjs does for yield-to-deploy: a throw is null, and null in act is report.
  let running;
  try { running = peers(await readPeerRuns(short.get), deployRunning, OWN); } catch { running = null; }
  assert.equal(running, null);
  assert.equal(rollbackModeAfterPeers('act', running).mode, 'report');
});
