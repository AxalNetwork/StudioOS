/**
 * D10414 (#10414) — hosted Stage A's expected writes and spend reading, held to the real lifecycle.
 *
 * `EXPECTED_WRITES` (scripts/lib/stageARun.mjs) says which tables one Workflow run, one manual run and three
 * skill runs change. This runs those five on the local harness (`_agent_lifecycle_fixture.ts`: real
 * orchestration and accounting, stubbed inference, fake Workflow and queue) with the hosted run's own seeds
 * and reads the database with the hosted run's own SQL. A lifecycle that starts writing another table fails here,
 * not on a hosted run. It is LOCAL: a deployed Worker may write what this harness does not.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/stage_a_writes_10414.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { removeMigratedDatabases } from './_storage_schema.ts';
import { hex, loopDeps } from './_agent_engine_fixture.ts';
import { batchOf, lifecycleStep, lifecycleWorld, until, type LifeWorld } from './_agent_lifecycle_fixture.ts';
import { agentRun } from '../src/services/agents/agentRun.ts';
import { runTaskLoop } from '../src/agents/loop.ts';
import { agentDlqConsumer, agentQueueConsumer, dispatchQueue } from '../src/agents/agentQueue.ts';
import { scopeOfRow } from '../src/agents/engine.ts';
import engineRoutes, { __setEngineRouteDeps } from '../src/routes/agent_engine.ts';
import teamAgents from '../src/routes/team_agents.ts';
import { INFERENCE_STUB_VALUE, INFERENCE_STUB_VAR, STUB_USAGE } from '../src/services/ai/inferenceStub.ts';
import { SPEND_READS, TABLES_SQL, compareWrites, extraSeed, fixtureIds, skillSeed, snapshotOf, snapshotSql, spendVerdict } from '../../scripts/lib/stageARun.mjs';
import { SYNTHETIC_MODULE, SYNTHETIC_OPTION, seedStatements } from '../../scripts/lib/agentSyntheticFixtures.mjs';

test.after(() => { __setEngineRouteDeps(null); removeMigratedDatabases(); });

const RUN = 'abc123';
const ctx = { waitUntil() {}, passThroughOnException() {} } as any;

async function call(w: LifeWorld, who: number, path: string, body?: unknown) {
  __setEngineRouteDeps({ runtime: async () => w.runtime });
  const app = new Hono();
  app.route('/api/teams', engineRoutes);
  app.route('/api/teams', teamAgents);
  const jwt = await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(w.env.JWT_SECRET));
  const r = await app.request(`/api/teams${path}`, {
    method: 'POST', headers: { Authorization: `Bearer ${jwt}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  }, w.env);
  return { status: r.status, body: await r.json() as any };
}

test('the lifecycle Stage A runs writes exactly the expected tables, and its spend reads as 0 real beside the stub\'s synthetic charge', async () => {
  const w = lifecycleWorld();
  const saved = [console.warn, console.error, console.info]; console.warn = () => {}; console.error = () => {}; console.info = () => {};
  try {
    Object.assign(w.env, { ENVIRONMENT: 'preview', [INFERENCE_STUB_VAR]: INFERENCE_STUB_VALUE });
    for (const s of [...seedStatements({ run: RUN, tenants: 1, agentsPerTenant: 1, tasksPerAgent: 2 }), ...extraSeed(RUN), ...skillSeed(RUN)]) w.db.prepare(s.sql).run(...(s.args as any[]));
    // The routes take 32-hex uids only (`agentByUid`, `taskByUid`), and the seeds' are `syn-<run>-…`: given here so the paths run.
    const ids = fixtureIds(RUN);
    const [agent, task, skill] = [hex(1, 'b'), hex(2, 'c'), hex(3, 'd')];
    for (const [table, uid, was] of [['team_agents', agent, ids.agentUid], ['scope_tasks', task, ids.taskUid], ['agent_skills', skill, ids.skillUid]]) w.db.prepare(`UPDATE ${table} SET uid = ? WHERE uid = ?`).run(uid, was);
    const who = Number((w.db.prepare('SELECT id FROM users WHERE email = ?').get(ids.sponsorEmail) as any).id);
    const snap = () => { const tables = w.db.prepare(TABLES_SQL).all() as any[]; return snapshotOf(tables, snapshotSql(tables).map((sql) => w.db.prepare(sql).all())); };
    const before = snap();
    assert.ok(Object.keys(before).length > 1000, 'the whole migrated schema is covered');

    const started = await call(w, who, `/tasks/${task}/start`);
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const uid = started.body.run.uid as string;
    await dispatchQueue(batchOf('studioos-agent-queue', w.queue.splice(0)).batch, w.env, ctx, {
      queue: async () => { throw new Error('not the agent queue'); }, dlq: async () => {},
      agent: (b, env, c) => agentQueueConsumer(b, env, c, async (_env: any, run: any) => { await w.runtime.startRun(scopeOfRow(run.agent), run.uid); }), agentDlq: agentDlqConsumer,
    });
    const loop = runTaskLoop(uid, lifecycleStep(w, uid).step, loopDeps(w, agentRun));
    const row = () => w.db.prepare('SELECT status, proposal_uid FROM agent_task_runs WHERE uid = ?').get(uid) as any;
    await until(() => row()?.status === 'waiting_decision', 'the proposal');
    assert.equal((await call(w, who, `/queue/${row().proposal_uid}/decide`, { decision: 'accept' })).status, 200);
    await loop;
    assert.equal(row().status, 'done');
    for (const runtime of [null, 'legacy', 'cloudflare_sdk', 'legacy']) {
      if (runtime === 'cloudflare_sdk') w.env.AGENT_SKILL_RUNTIME = runtime; else delete w.env.AGENT_SKILL_RUNTIME;
      const ran = await call(w, who, `/agents/${agent}/run`, { module: SYNTHETIC_MODULE, option: SYNTHETIC_OPTION, prompt: 'Draft a short synthetic brief.', ...(runtime ? { skill } : {}) });
      assert.equal(ran.status, 200, JSON.stringify(ran.body));
      assert.equal((await call(w, who, `/queue/${ran.body.proposal.uid}/decide`, { decision: 'accept' })).status, 200);
    }

    const writes = compareWrites(before, snap());
    assert.equal(writes.reason, null);
    assert.equal(writes.ok, true);
    const reads = () => ({ usage: w.db.prepare(SPEND_READS.usage).all(), holds: w.db.prepare(SPEND_READS.holds).all() });
    const spend = spendVerdict(reads());
    assert.equal(spend.reason, null);
    assert.deepEqual([spend.ok, spend.model_spend_microusd, spend.stub_rows], [true, 0, 5]);
    assert.ok(Number(spend.synthetic_charge_microusd) > 0, 'the router did charge the stub\'s fixed usage');

    // The same database with one real answer in it: the reading is that call's cost, and the run fails.
    w.db.prepare("INSERT INTO ai_usage_logs (task, model, prompt_tokens, completion_tokens, est_cost_usd, charged_microusd) VALUES ('rail_write', 'm', ?, ?, 0.000035, 35)").run(STUB_USAGE.prompt_tokens, STUB_USAGE.completion_tokens);
    const real = spendVerdict(reads());
    assert.deepEqual([real.ok, real.model_spend_microusd], [false, 35]);
    assert.match(String(compareWrites(before, snap()).reason), /ai_usage_logs: 17 inserted/);
  } finally { [console.warn, console.error, console.info] = saved; w.close(); }
});
