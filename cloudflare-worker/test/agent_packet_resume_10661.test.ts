/**
 * D10661 (#10661) — a paused task run resumes once, under the authority that holds when it resumes.
 * LOCAL SIMULATION on #4594's lifecycle harness (`_agent_lifecycle_fixture.ts`): the real routes, admission, loop,
 * budget holds, decide and handoffs over the migrated schema, with stubbed inference and fake Workflow and queue
 * bindings. It is not a hosted test. The eight scenarios of #10661 are S1 to S8, reconciliation is R1 to R3.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { AGENT, MEMBER, PROJECT, SPONSOR, STRANGER, hex, loopDeps } from './_agent_engine_fixture.ts';
import { EVIDENCE_LABEL, ledger, lifecycleStep, lifecycleWorld, modelCalls, until, type AiMode, type LifeWorld } from './_agent_lifecycle_fixture.ts';
import { removeMigratedDatabases } from './_storage_schema.ts';
import { runTaskLoop } from '../src/agents/loop.ts';
import { moveTask } from '../src/agents/engine.ts';
import { agentRun } from '../src/services/agents/agentRun.ts';
import { decideRailAs } from '../src/services/railProposals.ts';
import { proposeHandoff } from '../src/services/agents/handoffs.ts';
import engineRoutes, { __setEngineRouteDeps } from '../src/routes/agent_engine.ts';
import teamAgents from '../src/routes/team_agents.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';

test.after(() => { __setEngineRouteDeps(null); removeMigratedDatabases(); });
console.warn = () => {}; console.error = () => {}; console.info = () => {};

const P = { kind: 'project' as const, id: PROJECT };
const TASK = 200, T200 = hex(TASK, 'c');
type Row = Record<string, any>;
const one = (w: LifeWorld, sql: string, ...a: any[]) => w.db.prepare(sql).get(...a) as Row;
const all = (w: LifeWorld, sql: string, ...a: any[]) => w.db.prepare(sql).all(...a) as Row[];
const runRow = (w: LifeWorld, uid: string) => one(w, 'SELECT * FROM agent_task_runs WHERE uid = ?', uid);
const taskRow = (w: LifeWorld, id = TASK) => one(w, 'SELECT * FROM scope_tasks WHERE id = ?', id);

/** Everything a person or a bill can see of the task, counted: the same after one pass and after any resume. */
const effects = (w: LifeWorld) => {
  const l = ledger(w);
  const t = taskRow(w);
  return {
    task: t.status, attempts: t.attempts, blocked: t.blocked_reason,
    decisions: all(w, "SELECT detail_json FROM scope_task_events WHERE task_id = ? AND kind = 'status'", TASK).filter((e) => JSON.parse(e.detail_json).decision).length,
    notes: Number(one(w, "SELECT COUNT(*) AS n FROM agent_memory_notes WHERE kind = 'decision'").n),
    activity: Number(one(w, "SELECT COUNT(*) AS n FROM activity_logs WHERE action = 'agent_task_done'").n),
    proposals: l.proposals.length, holds: l.holds.length, pending: l.pendingHolds, charged: l.charged, usage: l.usage.length, models: modelCalls(w),
  };
};
const liveRuns = async (w: LifeWorld) => (await w.runtime.status(P)).live.length;

async function call(w: LifeWorld, who: number, method: string, path: string, body?: unknown) {
  __setEngineRouteDeps({ runtime: async () => w.runtime });
  const a = new Hono();
  a.onError((e: any, c) => c.json({ detail: e.message }, AUTH_ERROR_STATUSES[e?.message] ?? 500));
  a.route('/api/teams', engineRoutes);
  a.route('/api/teams', teamAgents);
  const jwt = await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(w.env.JWT_SECRET));
  const r = await a.request(`/api/teams${path}`, {
    method, headers: { Authorization: `Bearer ${jwt}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  }, w.env);
  const text = await r.text();
  return { status: r.status, body: (text ? JSON.parse(text) : null) as any };
}
const decide = (w: LifeWorld, who: number, uid: string, decision = 'accept') =>
  call(w, who, 'POST', `/queue/${runRow(w, uid).proposal_uid}/decide`, { decision });

/** Start the task through its route. `play` runs the Workflow from the top; saved steps are replayed, as after an eviction. */
async function begin(w: LifeWorld) {
  const started = await call(w, SPONSOR, 'POST', `/tasks/${T200}/start`);
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const uid = started.body.run.uid as string;
  await w.runtime.startRun(P, uid);
  const s = lifecycleStep(w, uid);
  return { uid, s, play: () => runTaskLoop(uid, s.step, loopDeps(w, agentRun)) };
}
const parked = (w: LifeWorld, uid: string) => until(() => runRow(w, uid).status === 'waiting_decision' && taskRow(w).status === 'waiting_decision', 'the proposal to wait');

async function withWorld(fn: (w: LifeWorld) => Promise<void>, modes: AiMode[] = ['ok']) {
  const w = lifecycleWorld({ modes });
  try { w.agent(AGENT); w.task(TASK, AGENT); await fn(w); } finally { w.close(); }
}
/** Fail the first statement that matches, once, as D1 would. */
function failOnce(w: LifeWorld, match: RegExp) {
  const real = w.env.DB.prepare.bind(w.env.DB);
  const hit = { n: 0 };
  w.env.DB.prepare = (sql: string) => {
    if (!hit.n && match.test(sql)) { hit.n += 1; throw new Error('D1_ERROR: synthetic'); }
    return real(sql);
  };
  return hit;
}

/** The effects of one run nobody interrupted, accepted by its sponsor: what every resumed run must match exactly. */
let uninterrupted: ReturnType<typeof effects> | null = null;
async function reference() {
  if (!uninterrupted) {
    await withWorld(async (w) => {
      const r = await begin(w);
      const loop = r.play();
      await parked(w, r.uid);
      assert.equal((await decide(w, SPONSOR, r.uid)).status, 200);
      assert.deepEqual(await loop, { go: true, decision: 'accepted' });
      uninterrupted = effects(w);
    });
    const { charged, usage, ...rest } = uninterrupted!;
    assert.ok(charged > 0 && usage > 0);
    assert.deepEqual(rest, { task: 'done', attempts: 0, blocked: null, decisions: 1, notes: 1, activity: 1, proposals: 1, holds: 1, pending: 0, models: 1 });
  }
  return uninterrupted!;
}

for (const step of ['load', 'context', 'run', 'propose', 'after']) {
  test(`S1. eviction after the ${step} step ran and before it was saved: the resumed run leaves one set of effects [${EVIDENCE_LABEL}]`, () => withWorld(async (w) => {
    const r = await begin(w);
    r.s.opts.crashBeforeSave = step;
    if (step === 'after') {
      const first = r.play();
      await parked(w, r.uid);
      assert.equal((await decide(w, SPONSOR, r.uid)).status, 200);
      await assert.rejects(first, r.s.isCrash);
    } else {
      await assert.rejects(r.play(), r.s.isCrash);
    }
    const resumed = r.play();
    if (step !== 'after') { await parked(w, r.uid); assert.equal((await decide(w, SPONSOR, r.uid)).status, 200); }
    assert.deepEqual(await resumed, { go: true, decision: 'accepted' });
    assert.equal(r.s.executed.filter((n) => n === step).length, 2, 'the step did run twice');
    assert.deepEqual(effects(w), await reference());
    assert.equal(await liveRuns(w), 0);
    const steps = JSON.parse(runRow(w, r.uid).steps_json) as Row[];
    assert.equal(steps.filter((e) => e.name === 'after').length, 1, 'an ended run gains no second closing line');
  }));
}

test(`S1b. eviction after a third discard: the discard is counted once, and the task waits for a person [${EVIDENCE_LABEL}]`, () => withWorld(async (w) => {
  w.db.prepare('UPDATE scope_tasks SET attempts = 2 WHERE id = ?').run(TASK);
  const r = await begin(w);
  r.s.opts.crashBeforeSave = 'after';
  const first = r.play();
  await parked(w, r.uid);
  assert.equal((await decide(w, SPONSOR, r.uid, 'discard')).status, 200);
  await assert.rejects(first, r.s.isCrash);
  await r.play();
  const e = effects(w);
  assert.deepEqual([e.task, e.blocked, e.attempts, e.decisions], ['blocked', 'needs_person', 3, 1]);
}));

for (const [what, match] of [['the memory note', /INSERT OR IGNORE INTO agent_memory_notes/], ['the task event', /INSERT INTO scope_task_events/]] as const) {
  test(`S2. a later step fails at ${what} and is retried: the task is done once and nothing is billed again [${EVIDENCE_LABEL}]`, () => withWorld(async (w) => {
    const r = await begin(w);
    const loop = r.play();
    await parked(w, r.uid);
    const before = effects(w);
    const hit = failOnce(w, match);
    assert.equal((await decide(w, SPONSOR, r.uid)).status, 200);
    assert.deepEqual(await loop, { go: true, decision: 'accepted' });
    assert.equal(hit.n, 1, 'the fault was injected');
    const e = effects(w);
    assert.deepEqual([e.task, e.notes, e.proposals, e.holds, e.pending], ['done', 1, 1, 1, 0]);
    assert.deepEqual([e.charged, e.usage, e.models], [before.charged, before.usage, before.models]);
    // The retry finds the task moved, so it leaves these out: at most one of each, never two.
    assert.ok(e.decisions <= 1 && e.activity <= 1, JSON.stringify(e));
  }));
}

test(`S3. the sponsor loses the team between two steps: the resumed run stops before the model, holds nothing and pauses the agent [${EVIDENCE_LABEL}]`, () => withWorld(async (w) => {
  const r = await begin(w);
  r.s.opts.crashBeforeSave = 'context';
  await assert.rejects(r.play(), r.s.isCrash);
  w.db.prepare('UPDATE projects SET founder_id = 101 WHERE id = ?').run(PROJECT);
  const out = await r.play();
  assert.equal(out.go, false);
  assert.equal(runRow(w, r.uid).refusal, 'sponsor_lost_access');
  const e = effects(w);
  assert.deepEqual([e.task, e.models, e.holds, e.charged, e.proposals], ['open', 0, 0, 0, 0]);
  assert.equal((JSON.parse(runRow(w, r.uid).steps_json) as Row[]).filter((x) => x.name === 'run' && x.summary.startsWith('Read ')).length, 0,
    'nothing was read for a sponsor who lost the team');
  assert.equal(one(w, 'SELECT paused_reason AS p FROM team_agents WHERE id = ?', AGENT).p, 'sponsor_left');
  assert.equal(await liveRuns(w), 0);
}));

test(`S3b. the reviewer loses the team while the run waits: their press is refused and changes nothing; the person who now manages it decides once [${EVIDENCE_LABEL}]`, () => withWorld(async (w) => {
  const r = await begin(w);
  const loop = r.play();
  await parked(w, r.uid);
  const before = effects(w);
  assert.equal((await decide(w, MEMBER, r.uid)).status, 403, 'not on the team');
  w.db.prepare("INSERT INTO project_members (project_id, user_id, role, status) VALUES (?, ?, 'advisor', 'accepted')").run(PROJECT, STRANGER);
  const reader = await decide(w, STRANGER, r.uid);
  assert.deepEqual([reader.status, reader.body.error ?? reader.body.code], [403, 'not_manager'], 'on the team, but not a manager');
  w.db.prepare('UPDATE projects SET founder_id = 101 WHERE id = ?').run(PROJECT);
  assert.equal((await decide(w, SPONSOR, r.uid)).status, 403, 'the old manager, though still the sponsor of record');
  assert.deepEqual(effects(w), before);
  assert.equal(runRow(w, r.uid).status, 'waiting_decision');
  assert.equal((await decide(w, MEMBER, r.uid)).status, 200);
  assert.deepEqual(await loop, { go: true, decision: 'accepted' });
  assert.deepEqual(effects(w), await reference());
  assert.equal(ledger(w).charged, before.charged);
}));

test(`S4. the wait expires: nothing is applied, a reviewer who lost the team cannot revive it, and a current one is applied once [${EVIDENCE_LABEL}]`, () => withWorld(async (w) => {
  const r = await begin(w);
  r.s.opts.expired = true;
  assert.deepEqual(await r.play(), { go: false, status: 'waiting_decision', refusal: 'decision_expired' });
  const expired = effects(w);
  assert.deepEqual([expired.task, expired.blocked, expired.notes, expired.decisions], ['blocked', 'decision_expired', 0, 0]);
  w.db.prepare('UPDATE projects SET founder_id = 101 WHERE id = ?').run(PROJECT);
  assert.equal((await decide(w, SPONSOR, r.uid)).status, 403);
  assert.deepEqual(effects(w), expired);
  assert.equal((await decide(w, MEMBER, r.uid)).status, 200);
  assert.equal((await decide(w, MEMBER, r.uid)).status, 409);
  assert.deepEqual(effects(w), await reference());
}));

test(`S5. two people decide at once: one press counts, the other is told, and the run follows the one recorded [${EVIDENCE_LABEL}]`, () => withWorld(async (w) => {
  const r = await begin(w);
  const loop = r.play();
  await parked(w, r.uid);
  const both = await Promise.all([decide(w, SPONSOR, r.uid, 'accept'), decide(w, SPONSOR, r.uid, 'discard')]);
  assert.deepEqual(both.map((x) => x.status).sort(), [200, 409]);
  const kept = one(w, 'SELECT status FROM ai_rail_proposals').status;
  const out = await loop;
  assert.equal((out as Row).decision, kept);
  // The write itself is once only, whoever got past the check before it.
  const uid = runRow(w, r.uid).proposal_uid as string;
  assert.equal(await decideRailAs(w.env, { ownerId: SPONSOR, deciderId: SPONSOR }, uid, kept === 'accepted' ? 'discard' : 'accept'), null);
  assert.equal(one(w, 'SELECT status FROM ai_rail_proposals').status, kept);
  const e = effects(w);
  assert.equal(e.decisions, 1);
  assert.equal(e.task, kept === 'accepted' ? 'done' : 'open');
}));

test(`S6. the decision reaches the run but its receipt is lost: applied here and by the run, it counts once [${EVIDENCE_LABEL}]`, async () => {
  for (const [decision, attempts, want] of [['accept', 0, ['done', 0, 1]], ['discard', 2, ['blocked', 3, 1]]] as const) {
    await withWorld(async (w) => {
      w.db.prepare('UPDATE scope_tasks SET attempts = ? WHERE id = ?').run(attempts, TASK);
      const r = await begin(w);
      const loop = r.play();
      await parked(w, r.uid);
      const real = w.env.AGENT_TASK.get;
      let sent = 0;
      w.env.AGENT_TASK.get = async (id: string) => {
        const inst = await real(id);
        return { ...inst, async sendEvent(e: unknown) { sent += 1; await inst.sendEvent(e); throw new Error('the receipt was lost'); } };
      };
      assert.equal((await decide(w, SPONSOR, r.uid, decision)).status, 200);
      await loop;
      assert.equal(sent, 1);
      const e = effects(w);
      assert.deepEqual([e.task, e.attempts, e.decisions], [...want], decision);
      assert.equal(runRow(w, r.uid).status, 'done');
    });
  }
});

test(`S7. a delegation that returns to an agent already in its chain is refused once, however often the step runs [${EVIDENCE_LABEL}]`, () => withWorld(async (w) => {
  w.agent(51, 'cfo');
  const row = (id: number) => one(w, 'SELECT * FROM team_agents WHERE id = ?', id) as any;
  const ask = (to_role: string) => ({ to_role, title: 'Check the figures', why: null, note: null });
  const first = await proposeHandoff(w.env, { from: row(AGENT), task: taskRow(w) as any, runUid: 'run-10661-a', ask: ask('cfo') });
  assert.equal(first.status, 'proposed');
  const again = await proposeHandoff(w.env, { from: row(AGENT), task: taskRow(w) as any, runUid: 'run-10661-a', ask: ask('cfo') });
  assert.deepEqual([again.status, again.handoff!.proposal_uid], ['proposed', first.handoff!.proposal_uid], 'a retried step answers with its first handoff');
  assert.equal((await call(w, SPONSOR, 'POST', `/queue/${first.handoff!.proposal_uid}/decide`, { decision: 'accept' })).status, 200);
  const child = one(w, "SELECT * FROM scope_tasks WHERE source_kind = 'handoff'");
  assert.equal(child.assignee_agent_id, 51);
  for (let i = 0; i < 3; i += 1) {
    const back = await proposeHandoff(w.env, { from: row(51), task: child as any, runUid: 'run-10661-b', ask: ask('ceo') });
    assert.deepEqual([back.status, (back as Row).code], ['refused', 'handoff_loop']);
  }
  assert.equal(all(w, "SELECT 1 FROM agent_handoffs WHERE status = 'refused'").length, 1);
  assert.equal(all(w, "SELECT 1 FROM scope_tasks WHERE source_kind = 'handoff'").length, 1, 'the refused step gives nobody work');
  assert.equal(modelCalls(w), 0);
}));

test(`S8. repeated calls: a finished run played again, and a decision pressed again, repeat nothing [${EVIDENCE_LABEL}]`, () => withWorld(async (w) => {
  const r = await begin(w);
  const loop = r.play();
  await parked(w, r.uid);
  assert.equal((await decide(w, SPONSOR, r.uid)).status, 200);
  await loop;
  const before = [effects(w), runRow(w, r.uid)];
  // A Workflow that lost every saved step and starts over.
  const fresh = lifecycleStep(w, r.uid);
  assert.equal((await runTaskLoop(r.uid, fresh.step, loopDeps(w, agentRun))).go, false);
  assert.equal((await decide(w, SPONSOR, r.uid)).status, 409);
  assert.deepEqual([effects(w), runRow(w, r.uid)], before);
}));

test(`R1. cancelled while it waits, then started again: each run settles its own hold once, and the total is what was used [${EVIDENCE_LABEL}]`, () => withWorld(async (w) => {
  const a = await begin(w);
  const first = a.play();
  await parked(w, a.uid);
  const paid = ledger(w).charged;
  assert.ok(paid > 0);
  assert.equal((await call(w, SPONSOR, 'POST', `/runs/${a.uid}/cancel`)).status, 200);
  await first;
  assert.deepEqual([runRow(w, a.uid).status, runRow(w, a.uid).refusal, taskRow(w).status], ['cancelled', 'cancelled_by_person', 'open']);
  assert.equal(ledger(w).charged, paid, 'what the model already cost is kept, not handed back');
  assert.equal(ledger(w).pendingHolds, 0);
  const b = await begin(w);
  const second = b.play();
  await until(() => runRow(w, b.uid).status === 'waiting_decision', 'the second proposal');
  // The cancelled run's own proposal is decided late, its instance long gone, while the second run waits: it moves neither run.
  w.workflows.instances.delete(a.uid);
  assert.equal((await decide(w, SPONSOR, a.uid, 'discard')).status, 200);
  assert.deepEqual([runRow(w, a.uid).status, runRow(w, b.uid).status, taskRow(w).status], ['cancelled', 'waiting_decision', 'waiting_decision']);
  assert.equal((await decide(w, SPONSOR, b.uid)).status, 200);
  assert.deepEqual(await second, { go: true, decision: 'accepted' });
  const l = ledger(w);
  const settled = l.holds.filter((h) => h.status === 'settled');
  assert.deepEqual([settled.length, l.pendingHolds, l.duplicateSettlements, l.duplicateProposals], [2, 0, 0, 0]);
  assert.equal(settled.reduce((n, h) => n + h.actual, 0), l.charged);
  assert.equal(l.usage.reduce((n, u) => n + u.charged_microusd, 0), l.charged);
  assert.equal(effects(w).notes, 1);
}));

test(`R1b. cancelled while it is stopped between two steps: resuming calls no model and holds nothing [${EVIDENCE_LABEL}]`, () => withWorld(async (w) => {
  const r = await begin(w);
  r.s.opts.crashBeforeSave = 'context';
  await assert.rejects(r.play(), r.s.isCrash);
  assert.equal((await call(w, SPONSOR, 'POST', `/runs/${r.uid}/cancel`)).status, 200);
  assert.equal((await r.play()).go, false);
  const e = effects(w);
  assert.deepEqual([runRow(w, r.uid).status, e.task, e.models, e.holds, e.proposals], ['cancelled', 'open', 0, 0, 0]);
}));

for (const step of ['run', 'propose']) {
  test(`R1c. cancelled just before the ${step} step: that step does nothing [${EVIDENCE_LABEL}]`, () => withWorld(async (w) => {
    const r = await begin(w);
    r.s.opts.beforeStep = async (name) => { if (name === step) assert.equal((await call(w, SPONSOR, 'POST', `/runs/${r.uid}/cancel`)).status, 200); };
    assert.equal((await r.play()).go, false);
    const e = effects(w);
    assert.deepEqual([runRow(w, r.uid).status, e.task, e.models, e.pending], ['cancelled', 'open', step === 'run' ? 0 : 1, 0]);
    assert.equal(await liveRuns(w), 0);
  }));
}

test(`R2. a model call with no answer may have been billed: its cost is kept, and resuming that run never calls again [${EVIDENCE_LABEL}]`, () => withWorld(async (w) => {
  const r = await begin(w);
  r.s.opts.crashBeforeSave = 'run';
  await assert.rejects(r.play(), r.s.isCrash);
  const before = effects(w);
  assert.ok(before.charged > 0);
  w.ai.modes.splice(0, w.ai.modes.length, 'ok');
  assert.equal((await r.play()).go, false);
  assert.deepEqual(effects(w), before, 'no second call, hold or charge, and no proposal made up for it');
  assert.equal(before.proposals, 0);
}, ['timeout']));

test(`R4. a provider cost above the hold stays in review with that cost recorded; resuming the run and deciding it release or bill nothing [${EVIDENCE_LABEL}]`, () => withWorld(async (w) => {
  const real = globalThis.fetch;
  globalThis.fetch = (async (u: any, init?: any) => String(u).startsWith('https://gateway.ai.cloudflare.com/')
    ? Response.json({ content: [{ type: 'text', text: 'A synthetic answer.' }], usage: { input_tokens: 40, output_tokens: 90_000_000 } }) : real(u, init)) as typeof fetch;
  try {
    const r = await begin(w);
    r.s.opts.crashBeforeSave = 'run';
    await assert.rejects(r.play(), r.s.isCrash);
    const held = () => one(w, 'SELECT status, included_microusd + topup_microusd AS held, recorded_cost_microusd AS cost, actual_included_microusd AS actual FROM ai_budget_reservations');
    const before = held();
    assert.equal(before.status, 'review');
    assert.ok(before.cost > before.held, JSON.stringify(before));
    assert.equal(before.actual, null, 'not settled at a guess');
    const loop = r.play();
    await parked(w, r.uid);
    assert.equal((await decide(w, SPONSOR, r.uid)).status, 200);
    await loop;
    assert.deepEqual(held(), before);
    assert.equal(ledger(w).holds.length, 1);
  } finally { globalThis.fetch = real; }
}));

for (const lost of ['the write', 'only its answer'] as const) {
  test(`S7b. an accepted handoff whose task write fails (${lost} lost): the step never stands as accepted with nobody at work [${EVIDENCE_LABEL}]`, () => withWorld(async (w) => {
    w.agent(51, 'cfo');
    const h = await proposeHandoff(w.env, {
      from: one(w, 'SELECT * FROM team_agents WHERE id = ?', AGENT) as any, task: taskRow(w) as any, runUid: 'run-10661-a',
      ask: { to_role: 'cfo', title: 'Check the figures', why: null, note: null },
    });
    // The insert itself, or the read-back that follows it.
    const hit = failOnce(w, lost === 'the write' ? /INSERT INTO scope_tasks/ : /SELECT \* FROM scope_tasks WHERE uid = \?/);
    assert.equal((await call(w, SPONSOR, 'POST', `/queue/${h.handoff!.proposal_uid}/decide`, { decision: 'accept' })).status, 200);
    assert.equal(hit.n, 1, 'the fault was injected');
    const step = one(w, 'SELECT status, refusal, created_task_id FROM agent_handoffs');
    const child = all(w, "SELECT id FROM scope_tasks WHERE source_kind = 'handoff'");
    if (lost === 'the write') {
      assert.deepEqual({ ...step }, { status: 'refused', refusal: 'task_not_created', created_task_id: null });
      assert.equal(child.length, 0);
    } else {
      assert.deepEqual({ ...step }, { status: 'accepted', refusal: null, created_task_id: child[0].id });
      assert.equal(child.length, 1);
    }
  }));
}

test(`R3. a cancelled run stays cancelled: a step that was already under way cannot reopen or finish it [${EVIDENCE_LABEL}]`, () => withWorld(async (w) => {
  const r = await begin(w);
  r.s.opts.beforeStep = async (name) => {
    if (name === 'after') assert.equal((await call(w, SPONSOR, 'POST', `/runs/${r.uid}/cancel`)).status, 200);
  };
  const loop = r.play();
  await parked(w, r.uid);
  assert.equal((await decide(w, SPONSOR, r.uid)).status, 200);
  await loop;
  const run = runRow(w, r.uid);
  assert.deepEqual([run.status, run.refusal], ['cancelled', 'cancelled_by_person']);
  assert.equal((JSON.parse(run.steps_json) as Row[]).some((e) => e.name === 'after'), false);
  assert.equal(await liveRuns(w), 0);
  const e = effects(w);
  assert.deepEqual([e.task, e.decisions, e.activity, e.pending], ['open', 0, 0, 0]);
}));

test('moveTask counts a discard on an expired wait, and never on a task already left to a person', () => withWorld(async (w) => {
  const set = (reason: string) => w.db.prepare("UPDATE scope_tasks SET status = 'blocked', blocked_reason = ?, attempts = 2 WHERE id = ?").run(reason, TASK);
  const discard = () => moveTask(w.env, TASK, 'blocked', ['waiting_decision', 'blocked'], { attemptsPlus: true, attemptsWere: 2, blockedReason: 'needs_person' });
  set('decision_expired');
  assert.equal(await discard(), true);
  set('needs_person');
  assert.equal(await discard(), false);
  assert.equal(await moveTask(w.env, TASK, 'done', ['waiting_decision', 'blocked']), true, 'a kept proposal still closes it');
}));
