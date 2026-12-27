/**
 * #11203 — a run whose step finally fails does not stay `running`, holding its agent's lane and one of its team's places.
 *
 *   1. The loop: a step that throws on every attempt ends the run `failed` / `step_failed`, its task open again and the
 *      agent free; a saved proposal is kept for its decision; a decision whose effects fail leaves the task to a person.
 *   2. The sweep: a run whose Workflow instance is errored, terminated, complete or gone is ended `run_lost`. A young
 *      run, a live instance and one that cannot be read are left alone, and an interrupted repair is finished later.
 *      One whose draft was saved waits for that draft's decision instead, so nothing is drafted or decided twice.
 *
 * The database is the real migrated schema; the queue and the Workflow are fakes. Every row is made up.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/agent_stuck_runs_11203.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { removeMigratedDatabases } from './_storage_schema.ts';
import { AGENT, PROJECT, SPONSOR, fakeAgentRun, harness, loopDeps, world, type World } from './_agent_engine_fixture.ts';
import { deliverDecision, runTaskLoop, STEP_CONFIG } from '../src/agents/loop.ts';
import { LOST_AFTER_MIN, sweepAgents, sweepLostRuns, sweepStrandedRuns } from '../src/agents/sweep.ts';
import { stepsOf } from '../src/agents/engine.ts';

test.after(() => removeMigratedDatabases());

const P = { kind: 'project' as const, id: PROJECT };
const NOW = new Date('2027-01-05T12:00:00Z');
const at = (minutesAgo: number) => new Date(NOW.getTime() - minutesAgo * 60_000).toISOString().slice(0, 19).replace('T', ' ');
const admit = (w: World, taskId: number, agentId = AGENT) => w.runtime.admit(P, { agentId, taskId, by: SPONSOR, source: 'person' });
const runRow = (w: World, uid: string) => w.db.prepare('SELECT * FROM agent_task_runs WHERE uid = ?').get(uid) as any;
const taskRow = (w: World, id: number) => w.db.prepare('SELECT * FROM scope_tasks WHERE id = ?').get(id) as any;
const state = (w: World, uid: string, taskId = 200) => {
  const r = runRow(w, uid);
  return [r.status, r.refusal, r.ended_at != null, taskRow(w, taskId).status];
};
const lastLine = (w: World, uid: string) => stepsOf(runRow(w, uid)).at(-1)!;
const live = async (w: World) => (await w.runtime.status(P)).live.map((r) => r.run_uid);

/** A statement whose SQL matches fails before it runs, `times` times. */
function failing(w: World, re: RegExp, times = Infinity) {
  const prep = w.env.DB.prepare.bind(w.env.DB);
  const s = { left: times };
  w.env.DB.prepare = (sql: string) => {
    const st = prep(sql);
    if (!re.test(sql)) return st;
    const bind = st.bind.bind(st);
    st.bind = (...a: unknown[]) => {
      const b = bind(...a), run = b.run.bind(b);
      b.run = async () => { if (s.left > 0) { s.left -= 1; throw new Error('D1_ERROR: timeout'); } return run(); };
      return b;
    };
    return st;
  };
  return s;
}

async function started(w: World, taskId = 200) {
  w.agent(AGENT); w.task(taskId, AGENT);
  const a = await admit(w, taskId);
  assert.ok(a.ok, JSON.stringify(a));
  return a.run.uid as string;
}

test('a 503 on every attempt ends the run failed, opens its task and frees the agent', async () => {
  const w = world();
  try {
    const uid = await started(w);
    const ar = fakeAgentRun(w, { refuse: { status: 503, code: 'policy_unreadable' } });
    const out = await runTaskLoop(uid, harness().step, loopDeps(w, ar.fn));
    assert.equal(ar.state.calls, 4, 'the first attempt and its three retries');
    assert.deepEqual(out, { go: false, status: 'failed', refusal: 'step_failed' });
    assert.deepEqual(state(w, uid), ['failed', 'step_failed', true, 'open']);
    const line = lastLine(w, uid);
    assert.deepEqual([line.name, line.status], ['run', 'failed']);
    assert.match(line.summary, /policy_unreadable/, 'the cause is named');
    assert.deepEqual(await live(w), [], 'the live view stops listing it');
    w.task(201, AGENT);
    assert.equal((await admit(w, 200)).ok, true, 'the agent takes a run again');
  } finally { w.close(); }
});

test('an error that is not ours is never quoted on the run', async () => {
  const w = world();
  try {
    const uid = await started(w);
    const out = await runTaskLoop(uid, harness().step, loopDeps(w, async () => { throw new Error('D1_ERROR: near "someone@example.test"'); }));
    assert.equal(out.go, false);
    assert.doesNotMatch(runRow(w, uid).steps_json, /D1_ERROR|example\.test/);
    assert.deepEqual(state(w, uid), ['failed', 'step_failed', true, 'open']);
  } finally { w.close(); }
});

test('a run cancelled while its step failed keeps the state it was given', async () => {
  const w = world();
  try {
    const uid = await started(w);
    let calls = 0;
    const out = await runTaskLoop(uid, harness().step, loopDeps(w, async () => {
      calls += 1;
      if (calls < 4) throw new Error('gone'); // cancelled during the last attempt, so only the closing step can see it
      w.db.prepare("UPDATE agent_task_runs SET status = 'cancelled', refusal = 'cancelled_by_person', ended_at = CURRENT_TIMESTAMP WHERE uid = ?").run(uid);
      w.db.prepare("UPDATE scope_tasks SET status = 'blocked', board_column = 'backlog' WHERE id = 200").run();
      throw new Error('gone');
    }));
    assert.deepEqual(out, { go: false, status: 'cancelled', refusal: 'cancelled_by_person' });
    assert.deepEqual(state(w, uid), ['cancelled', 'cancelled_by_person', true, 'blocked']);
  } finally { w.close(); }
});

test('a propose step that finally fails keeps the saved proposal: the run waits, and its decision still counts', async () => {
  const w = world();
  try {
    const uid = await started(w);
    const h = harness(); h.opts.decision = { status: 'accepted' };
    // The four attempts of `propose` fail to move the task; the closing step then succeeds.
    const f = failing(w, /UPDATE scope_tasks/, 4);
    const seen: any[] = [];
    h.opts.beforeStep = (name) => { if (name === 'after') seen.push(state(w, uid)); };
    const out = await runTaskLoop(uid, h.step, loopDeps(w, fakeAgentRun(w).fn));
    assert.equal(f.left, 0);
    assert.deepEqual(seen, [['waiting_decision', null, false, 'waiting_decision']]);
    assert.deepEqual(out, { go: true, decision: 'accepted' });
    assert.deepEqual(state(w, uid), ['done', null, true, 'done']);
  } finally { w.close(); }
});

test('a decision whose effects finally fail ends the run and leaves the task to a person, never open to be done twice', async () => {
  const w = world();
  try {
    const uid = await started(w);
    const h = harness(); h.opts.decision = { status: 'accepted' };
    h.opts.beforeStep = (name) => { if (name === 'after') failing(w, /UPDATE scope_tasks/, 4); };
    const out = await runTaskLoop(uid, h.step, loopDeps(w, fakeAgentRun(w).fn));
    assert.deepEqual(out, { go: false, status: 'failed', refusal: 'step_failed' });
    assert.deepEqual(state(w, uid), ['failed', 'step_failed', true, 'blocked']);
    assert.equal(taskRow(w, 200).blocked_reason, 'step_failed');
  } finally { w.close(); }
});

/** A run left `running` `minutesAgo`, its instance as given (null: none). */
async function stranded(w: World, instance: string | null, minutesAgo = LOST_AFTER_MIN + 1, status = 'running') {
  const uid = await started(w);
  if (instance) { await w.workflows.create({ id: uid, params: {} }); w.workflows.instances.get(uid)!.status = instance; }
  w.db.prepare('UPDATE agent_task_runs SET status = ?, step = ?, updated_at = ? WHERE uid = ?').run(status, status === 'running' ? 'run' : null, at(minutesAgo), uid);
  return uid;
}

test('the wait before a run is looked at covers every attempt of a step', () => {
  // 4 attempts of 10 minutes, and the pauses between them: 30 s, 1 min, 2 min.
  assert.deepEqual([STEP_CONFIG.retries.limit, STEP_CONFIG.retries.delay, STEP_CONFIG.timeout], [3, '30 seconds', '10 minutes']);
  assert.ok(LOST_AFTER_MIN >= 4 * 10 + 3.5);
});

for (const instance of [null, 'errored', 'terminated', 'complete']) {
  test(`the sweep ends a running run whose instance is ${instance ?? 'gone'}`, async () => {
    const w = world();
    try {
      const uid = await stranded(w, instance);
      assert.equal((await admit(w, 200)).ok, false, 'it holds the agent');
      // The engine off: the repair changes state only, so it still runs.
      w.env.AGENT_ENGINE = 'off';
      await sweepAgents(w.env, NOW, { enqueue: async () => {}, runtime: async () => w.runtime });
      w.env.AGENT_ENGINE = 'on';
      assert.deepEqual(state(w, uid), ['failed', 'run_lost', true, 'open']);
      assert.equal(lastLine(w, uid).name, 'run');
      assert.equal((await admit(w, 200)).ok, true, 'the agent takes a run again');
      const m = w.db.prepare("SELECT value, labels FROM system_metrics WHERE metric_name = 'agent_lost_runs_ended'").all() as any[];
      assert.deepEqual(m.map((r) => r.value), [1]);
      assert.doesNotMatch(m[0].labels, /uid|task|run_|@|prompt/i);
    } finally { w.close(); }
  });
}

test('a live, paused, young or unreadable run is left alone', async () => {
  for (const [instance, minutesAgo] of [['running', 600], ['waiting', 600], ['queued', 600], ['paused', 600], ['unknown', 600], ['errored', LOST_AFTER_MIN - 1], [null, LOST_AFTER_MIN - 1]] as const) {
    const w = world();
    try {
      const uid = await stranded(w, instance, minutesAgo);
      assert.deepEqual(await sweepLostRuns(w.env, NOW), { ended: 0, unreadable: 0 }, `${instance}`);
      assert.deepEqual(state(w, uid), ['running', null, false, 'in_progress'], `${instance}`);
    } finally { w.close(); }
  }
  for (const breakIt of [(w: World) => { w.env.AGENT_TASK = { get: async () => { throw new Error('internal error'); } }; }, (w: World) => { delete w.env.AGENT_TASK; }]) {
    const w = world();
    try {
      const uid = await stranded(w, null);
      breakIt(w);
      assert.deepEqual(await sweepLostRuns(w.env, NOW), { ended: 0, unreadable: 1 });
      assert.deepEqual(state(w, uid), ['running', null, false, 'in_progress'], 'an unread instance proves nothing');
    } finally { w.close(); }
  }
});

test('an admitted run: an errored instance is ended, a missing one is the resend step\'s', async () => {
  for (const [instance, want] of [['errored', ['failed', 'run_lost', true, 'open']], [null, ['admitted', null, false, 'in_progress']]] as const) {
    const w = world();
    try {
      const uid = await stranded(w, instance, LOST_AFTER_MIN + 1, 'admitted');
      await sweepLostRuns(w.env, NOW);
      assert.deepEqual(state(w, uid), [...want]);
    } finally { w.close(); }
  }
});

test('a repair cut between the run and its task is finished by the next sweep, and a newer run keeps its task', async () => {
  for (const refusal of ['run_lost', 'step_failed']) {
    const w = world();
    try {
      const uid = await stranded(w, null);
      if (refusal === 'run_lost') {
        const f = failing(w, /UPDATE scope_tasks/, 1);
        assert.deepEqual(await sweepLostRuns(w.env, NOW), { ended: 0, unreadable: 1 });
        assert.equal(f.left, 0);
      } else w.db.prepare("UPDATE agent_task_runs SET status = 'failed', refusal = 'step_failed', ended_at = ? WHERE uid = ?").run(at(1), uid);
      assert.deepEqual(state(w, uid), ['failed', refusal, true, 'in_progress']);
      w.db.prepare("INSERT INTO agent_task_runs (uid, agent_id, task_id, attempt, status) VALUES ('newer-attempt-uid', ?, 200, 2, 'running')").run(AGENT);
      assert.equal((await sweepStrandedRuns(w.env, NOW)).repaired, 0, 'the newer run owns the task');
      w.db.prepare("DELETE FROM agent_task_runs WHERE uid = 'newer-attempt-uid'").run();
      assert.equal((await sweepStrandedRuns(w.env, NOW)).repaired, 1);
      assert.deepEqual(state(w, uid), ['failed', refusal, true, 'open']);
    } finally { w.close(); }
  }
});

/** A dead run whose draft was saved: `propose` never marked it. Answers its uid and its draft's. */
async function withDraft(w: World, status = 'proposed') {
  const uid = await started(w);
  const h = harness();
  h.opts.beforeStep = (name) => { if (name === 'propose') throw new Error('the instance died'); };
  await runTaskLoop(uid, { ...h.step, do: async (name: string, c: unknown, fn: () => Promise<any>) => {
    if (name === 'step-failed') throw new Error('the instance died');
    return h.step.do(name, c, fn);
  } } as any, loopDeps(w, fakeAgentRun(w).fn)).catch(() => {});
  const draft = runRow(w, uid).proposal_uid as string;
  assert.ok(draft, 'the draft was saved');
  assert.deepEqual(state(w, uid), ['running', null, false, 'in_progress']);
  await w.workflows.create({ id: uid, params: {} });
  w.workflows.instances.get(uid)!.status = 'errored';
  w.db.prepare('UPDATE ai_rail_proposals SET status = ? WHERE uid = ?').run(status, draft);
  w.db.prepare('UPDATE agent_task_runs SET updated_at = ? WHERE uid = ?').run(at(LOST_AFTER_MIN + 1), uid);
  return { uid, draft };
}

test('a lost run whose draft was saved waits for its decision, which is applied without the instance', async () => {
  const w = world();
  try {
    const { uid, draft } = await withDraft(w);
    // A cut before the run is parked leaves it for the next sweep.
    const f = failing(w, /UPDATE agent_task_runs/, 1);
    assert.deepEqual(await sweepLostRuns(w.env, NOW), { ended: 0, unreadable: 1 });
    assert.deepEqual([f.left, runRow(w, uid).status], [0, 'running']);
    assert.deepEqual(await sweepLostRuns(w.env, NOW), { ended: 1, unreadable: 0 });
    assert.deepEqual(state(w, uid), ['waiting_decision', 'run_lost', false, 'waiting_decision']);
    assert.equal(w.db.prepare('SELECT COUNT(*) AS n FROM agent_task_runs WHERE task_id = 200').get()!.n, 1, 'nothing is drafted again');
    await deliverDecision(w.env, draft, 'accepted', loopDeps(w, fakeAgentRun(w).fn));
    assert.deepEqual(w.workflows.instances.get(uid)!.events, [], 'a dead instance is not asked');
    assert.deepEqual(state(w, uid), ['done', null, true, 'done']);
  } finally { w.close(); }
});

test('a decision made while the lost run still read running is applied by the sweep, whichever read finds it', async () => {
  for (const [status, task] of [['accepted', 'done'], ['discarded', 'open']]) {
    const w = world();
    try {
      const { uid } = await withDraft(w, status);
      assert.deepEqual(await sweepLostRuns(w.env, NOW), { ended: 1, unreadable: 0 });
      assert.deepEqual(state(w, uid), ['done', null, true, task], status);
    } finally { w.close(); }
  }
  const w = world();
  try {
    const { uid, draft } = await withDraft(w);
    const prep = w.env.DB.prepare.bind(w.env.DB);
    let decided = false;
    w.env.DB.prepare = (sql: string) => {
      // The person decides after the draft is read and before the run is parked.
      if (!decided && /UPDATE agent_task_runs/.test(sql)) { decided = true; w.db.prepare("UPDATE ai_rail_proposals SET status = 'accepted' WHERE uid = ?").run(draft); }
      return prep(sql);
    };
    await sweepLostRuns(w.env, NOW);
    assert.equal(decided, true);
    assert.deepEqual(state(w, uid), ['done', null, true, 'done']);
  } finally { w.close(); }
});

test('a lost run whose draft was withdrawn is ended, and its task opened', async () => {
  const w = world();
  try {
    const { uid } = await withDraft(w, 'withdrawn');
    assert.deepEqual(await sweepLostRuns(w.env, NOW), { ended: 1, unreadable: 0 });
    assert.deepEqual(state(w, uid), ['failed', 'run_lost', true, 'open']);
  } finally { w.close(); }
});

/** `run` saves its draft, but the write that records it on the run fails on all four attempts. `during` gets the attempt. */
function unrecorded(w: World, uid: string, during = (_attempt: number) => {}) {
  const prep = w.env.DB.prepare.bind(w.env.DB);
  const s = { left: 4 };
  w.env.DB.prepare = (sql: string) => {
    const st = prep(sql);
    if (!/UPDATE agent_task_runs/.test(sql)) return st;
    const bind = st.bind.bind(st);
    st.bind = (...a: unknown[]) => {
      if (a.includes(`prop-${uid}`) && s.left > 0) {
        during(5 - s.left);
        s.left -= 1;
        throw new Error('D1_ERROR: timeout');
      }
      return bind(...a);
    };
    return st;
  };
  return s;
}

test('a run step that saved its draft and then finally failed waits for that draft, and drafts nothing again', async () => {
  const w = world();
  try {
    const uid = await started(w);
    const h = harness(); h.opts.decision = { status: 'accepted' };
    const f = unrecorded(w, uid), ar = fakeAgentRun(w);
    const seen: any[] = [];
    h.opts.beforeStep = (name) => { if (name === 'after') seen.push([...state(w, uid), runRow(w, uid).proposal_uid]); };
    const out = await runTaskLoop(uid, h.step, loopDeps(w, ar.fn));
    assert.deepEqual([f.left, ar.state.charges], [0, 1]);
    assert.deepEqual(seen, [['waiting_decision', null, false, 'waiting_decision', `prop-${uid}`]]);
    assert.deepEqual(out, { go: true, decision: 'accepted' });
    assert.deepEqual(state(w, uid), ['done', null, true, 'done']);
  } finally { w.close(); }
});

test('a draft decided or withdrawn while its step was still retrying is settled by the closing step', async () => {
  for (const [status, end] of [['accepted', ['done', null, true, 'done']], ['withdrawn', ['failed', 'step_failed', true, 'open']]] as const) {
    const w = world();
    try {
      const uid = await started(w);
      const h = harness(); h.opts.decision = 'timeout'; // no event comes: the run was not waiting when the person decided
      const f = unrecorded(w, uid, () => { w.db.prepare('UPDATE ai_rail_proposals SET status = ? WHERE run_key = ?').run(status, `agent:${uid}`); });
      await runTaskLoop(uid, h.step, loopDeps(w, fakeAgentRun(w).fn));
      assert.equal(f.left, 0);
      assert.deepEqual(state(w, uid), end, status);
    } finally { w.close(); }
  }
});

test('a run cancelled after its draft was saved stays cancelled', async () => {
  const w = world();
  try {
    const uid = await started(w);
    unrecorded(w, uid, (attempt) => { // on the last attempt, so only the closing step can see it
      if (attempt === 4) w.db.prepare("UPDATE agent_task_runs SET status = 'cancelled', refusal = 'cancelled_by_person', ended_at = CURRENT_TIMESTAMP WHERE uid = ?").run(uid);
    });
    const out = await runTaskLoop(uid, harness().step, loopDeps(w, fakeAgentRun(w).fn));
    assert.deepEqual(out, { go: false, status: 'cancelled', refusal: 'cancelled_by_person' });
  } finally { w.close(); }
});

test('a lost run whose draft was saved but never recorded on the run waits for its decision too', async () => {
  const w = world();
  try {
    const { uid, draft } = await withDraft(w);
    w.db.prepare('UPDATE agent_task_runs SET proposal_uid = NULL WHERE uid = ?').run(uid);
    // The draft is its first sponsor's; another person sponsors the agent now.
    const other = w.db.prepare('SELECT id FROM users WHERE id <> ? LIMIT 1').get(SPONSOR) as { id: number };
    w.db.prepare('UPDATE team_agents SET sponsor_user_id = ? WHERE id = ?').run(other.id, AGENT);
    assert.deepEqual(await sweepLostRuns(w.env, NOW), { ended: 1, unreadable: 0 });
    assert.deepEqual([...state(w, uid), runRow(w, uid).proposal_uid], ['waiting_decision', 'run_lost', false, 'waiting_decision', draft]);
    await deliverDecision(w.env, draft, 'accepted', loopDeps(w, fakeAgentRun(w).fn));
    assert.deepEqual(state(w, uid), ['done', null, true, 'done']);
  } finally { w.close(); }
});

test('a decided task the closing step could not block is blocked by the next sweep, never opened', async () => {
  const w = world();
  try {
    const uid = await started(w);
    const h = harness(); h.opts.decision = { status: 'accepted' };
    // `after` and the closing step fail to move the task on every attempt; the run's own end is written.
    h.opts.beforeStep = (name) => { if (name === 'after') failing(w, /UPDATE scope_tasks/, 8); };
    await assert.rejects(runTaskLoop(uid, h.step, loopDeps(w, fakeAgentRun(w).fn)));
    assert.deepEqual(state(w, uid), ['failed', 'step_failed', true, 'waiting_decision']);
    assert.equal((await sweepStrandedRuns(w.env, NOW)).repaired, 1);
    assert.deepEqual([state(w, uid), taskRow(w, 200).blocked_reason], [['failed', 'step_failed', true, 'blocked'], 'step_failed']);
    assert.equal((await sweepStrandedRuns(w.env, NOW)).repaired, 0, 'once');
  } finally { w.close(); }
});
