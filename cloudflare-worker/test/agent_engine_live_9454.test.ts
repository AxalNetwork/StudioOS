/**
 * D9454 (#9454, part of #7078) — the engine read's `live` block
 * (`runs_now`, `next_blocked`, per agent `reserved_microusd`),
 * `capacity.offered.per_run_microusd`, a recruit request's `plan_title`, and
 * HQ's count of teams that ran at the elastic ceiling.
 *
 * The real admission (`admitInScope` through the scope object), the real
 * routes, over the migrated schema (`_agent_engine_fixture.ts`, which loads it
 * through `_schema_once.mjs`). Every row is made up; no test reads the clock.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/agent_engine_live_9454.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { grantWriteBar } from './_write_bar_session.mjs';
import { removeMigratedDatabases } from './_storage_schema.ts';
import { ADMIN, AGENT, PROJECT, SPONSOR, STRANGER, hex, world, type World } from './_agent_engine_fixture.ts';
import { noteElasticCeiling, putScopeSettings } from '../src/agents/engine.ts';
import { DEFAULT_CAPACITY, NO_CEILINGS } from '../src/agents/capacity.ts';
import engineRoutes, { __setEngineRouteDeps } from '../src/routes/agent_engine.ts';
import recruitRoutes from '../src/routes/agent_recruits.ts';
import policyRoutes from '../src/routes/admin_ai_agents_policy.ts';
import { elasticCeilingTeams, nextBlocked } from '../src/services/agents/engineLive.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';

test.after(() => removeMigratedDatabases());

const P = { kind: 'project' as const, id: PROJECT };
const ENGINE = `/api/teams/project/${PROJECT}/engine`;
const POLICY = '/api/admin/ai-agents/policy';
const RECRUITS = `/api/team-recruits/project/${PROJECT}?status=all`;
const B = 51, C = 52;

function app(w: World) {
  __setEngineRouteDeps({ runtime: async () => w.runtime });
  w.db.exec(`INSERT OR IGNORE INTO super_admins (user_id) VALUES (${ADMIN})`);
  grantWriteBar(w.db, ADMIN);
  const a = new Hono<any>();
  a.onError((e: any, c) => c.json({ detail: e.message }, (AUTH_ERROR_STATUSES[e?.message] || 500) as any));
  a.route('/api/teams', engineRoutes).route('/api/team-recruits', recruitRoutes).route(POLICY, policyRoutes);
  return a;
}
async function call(w: World, who: number, path: string) {
  const jwt = await new SignJWT({ user_id: who, ...(who === ADMIN ? { jti: `write-bar-${ADMIN}` } : {}) }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(w.env.JWT_SECRET));
  const r = await app(w).request(path, { method: 'GET', headers: { Authorization: `Bearer ${jwt}` } }, w.env);
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null as any, text };
}
const live = async (w: World) => (await call(w, SPONSOR, ENGINE)).body.live;
const admit = (w: World, agentId: number, taskId: number) => w.runtime.admit(P, { agentId, taskId, by: SPONSOR, source: 'person' });
const runUid = (w: World, taskId: number) => (w.db.prepare('SELECT uid FROM agent_task_runs WHERE task_id = ? ORDER BY id DESC').get(taskId) as any).uid as string;
function hq(w: World, o: { elastic?: number | null; lanes?: number | null; perRun?: number | null; paused?: boolean }) {
  w.db.prepare(`INSERT INTO ai_agent_policy (id, elastic_runs_ceiling, lanes_ceiling, per_run_ceiling_microusd, paused) VALUES (1, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET elastic_runs_ceiling = excluded.elastic_runs_ceiling, lanes_ceiling = excluded.lanes_ceiling,
      per_run_ceiling_microusd = excluded.per_run_ceiling_microusd, paused = excluded.paused`).run(o.elastic ?? null, o.lanes ?? null, o.perRun ?? null, o.paused ? 1 : 0);
}
function hold(w: World, uid: string, execution: string, micro: { included: number; topup: number }, status: 'pending' | 'settled' = 'pending') {
  const settled = status === 'settled';
  w.db.prepare(`INSERT INTO ai_budget_reservations (uid, user_id, day_key, month_key, included_microusd, topup_microusd, status, settlement_uid,
      actual_included_microusd, actual_topup_microusd, expires_at, execution_id) VALUES (?, ?, '2026-11-29', '2026-11', ?, ?, ?, ?, ?, ?, '2026-11-29 23:00:00', ?)`)
    .run(uid, SPONSOR, micro.included, micro.topup, status, settled ? `set-${uid}` : null, settled ? micro.included : null, settled ? micro.topup : null, execution);
}
function waiting(w: World, agentId: number, taskId: number, n: number) {
  const ins = w.db.prepare("INSERT INTO agent_task_runs (uid, agent_id, task_id, attempt, status) VALUES (?, ?, ?, ?, 'waiting_decision')");
  for (let i = 1; i <= n; i += 1) ins.run(`wait-${taskId}-${i}`, agentId, taskId, 100 + i);
}
/** Every row a start would write: runs, holds, task statuses and events. */
const writes = (w: World) => JSON.stringify([
  w.db.prepare('SELECT uid, status FROM agent_task_runs ORDER BY id').all(),
  w.db.prepare('SELECT uid, status FROM ai_budget_reservations ORDER BY uid').all(),
  w.db.prepare('SELECT id, status, board_column FROM scope_tasks ORDER BY id').all(),
  w.db.prepare('SELECT COUNT(*) AS n FROM scope_task_events').get(),
]);

// ── Gates ───────────────────────────────────────────────────────────────────

test('the engine read keeps its gates: agent_engine_off and not_member, before any live read', async () => {
  // Mutations checked: the canRead gate removed → a stranger reads the live block; the engine flag check removed → 200 while off.
  const w = world({ engine: 'off' });
  try {
    w.agent(AGENT);
    const off = await call(w, SPONSOR, ENGINE);
    assert.deepEqual([off.status, off.body.error], [404, 'agent_engine_off']);
    w.env.AGENT_ENGINE = 'on';
    const stranger = await call(w, STRANGER, ENGINE);
    assert.deepEqual([stranger.status, stranger.body.error ?? stranger.body.code], [403, 'not_member']);
    assert.equal(stranger.body.live, undefined);
  } finally { w.close(); }
});

// ── live: runs_now and reserved ────────────────────────────────────────────

test('live on an empty team is zero runs, nothing blocked, no agents; per_run_microusd is null until HQ sets one', async () => {
  const w = world();
  try {
    const r = await call(w, SPONSOR, ENGINE);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.body.live, { runs_now: 0, next_blocked: null, agents: [] });
    assert.deepEqual(r.body.capacity.offered, { elastic_max_runs: null, lanes_per_agent: null, per_run_microusd: null });
  } finally { w.close(); }
});

test('per_run_microusd is HQ\'s per-run ceiling, and no other admin-only policy field reaches the team', async () => {
  // Mutation checked: `per_run_microusd: ceilings.per_run_microusd` → null; the value is not read.
  const w = world();
  try {
    hq(w, { perRun: 750_000 });
    w.db.prepare('UPDATE ai_agent_policy SET platform_budget_microusd = 987654321, max_team_cap_microusd = 123456789 WHERE id = 1').run();
    const r = await call(w, SPONSOR, ENGINE);
    assert.equal(r.body.capacity.offered.per_run_microusd, 750_000);
    assert.doesNotMatch(r.text, /987654321|123456789|platform_budget|max_team_cap/);
  } finally { w.close(); }
});

test('runs_now counts the team\'s admitted and running runs; reserved_microusd sums each agent\'s pending holds of live runs', async () => {
  // Mutations checked: LIVE_STATUSES widened to waiting_decision → runs_now counts a waiting run; the hold status filter removed →
  // a settled hold is counted again; the per-agent key swapped → one agent's hold shows on another.
  const w = world();
  try {
    w.agent(AGENT); w.agent(B, 'cfo');
    w.task(200, AGENT); w.task(300, B); w.task(301, B);
    assert.equal((await admit(w, AGENT, 200)).ok, true);
    assert.equal((await admit(w, B, 300)).ok, true);
    w.db.prepare("UPDATE agent_task_runs SET status = 'running' WHERE task_id = 300").run();
    waiting(w, B, 301, 1);
    hold(w, 'h1', runUid(w, 200), { included: 300, topup: 50 });
    hold(w, 'h2', runUid(w, 200), { included: 1_000, topup: 0 }, 'settled');
    hold(w, 'h3', 'wait-301-1', { included: 9_000, topup: 0 });
    const l = await live(w);
    assert.equal(l.runs_now, 2);
    assert.deepEqual(l.agents, [
      { uid: hex(AGENT, 'b'), runs_now: 1, reserved_microusd: 350 },
      { uid: hex(B, 'b'), runs_now: 1, reserved_microusd: 0 },
    ], 'a live run with no hold yet holds 0; a waiting run\'s hold is not a live run\'s');
    // Unreadable holds are null, never 0; the rest of the block still reads.
    w.db.exec('DROP TABLE ai_budget_reservations');
    const u = await live(w);
    assert.deepEqual([u.runs_now, u.agents.map((a: any) => a.reserved_microusd)], [2, [null, null]]);
  } finally { w.close(); }
});

test('a removed agent is not listed, and live is null when the team\'s runs cannot be read', async () => {
  const w = world();
  try {
    w.agent(AGENT); w.agent(B, 'cfo', { status: 'removed' });
    assert.deepEqual((await live(w)).agents.map((a: any) => a.uid), [hex(AGENT, 'b')]);
    w.db.exec('ALTER TABLE agent_task_runs RENAME TO agent_task_runs_gone');
    const r = await call(w, SPONSOR, ENGINE);
    assert.deepEqual([r.status, r.body.live], [200, null], 'the engine read still answers; live is unreadable, not zero');
  } finally { w.close(); }
});

// ── live: next_blocked ─────────────────────────────────────────────────────

test('next_blocked is null when the next ready task would be admitted, and when none is ready', async () => {
  // Mutation checked: `if (r.ok) return null` removed → a team free to start reads a later agent's refusal.
  const w = world();
  try {
    w.agent(AGENT);
    assert.equal((await live(w)).next_blocked, null, 'no task');
    w.task(200, AGENT, { status: 'done', board: 'done' });
    assert.equal((await live(w)).next_blocked, null, 'nothing ready');
    w.task(201, AGENT);
    assert.equal((await live(w)).next_blocked, null, 'ready and free');
    // An agent that is busy does not hold the team while another agent can start.
    w.agent(B, 'cfo'); w.task(300, B);
    assert.equal((await admit(w, AGENT, 201)).ok, true);
    w.task(202, AGENT);
    assert.equal((await live(w)).next_blocked, null, 'B can start');
  } finally { w.close(); }
});

test('next_blocked names the admission code that would refuse the next ready task', async () => {
  // Mutations checked (each in `admissionCheck`, the predicate admission shares): the agent_busy check removed → null;
  // the scope_busy compare `>=` → `>` → null at the limit; queue_full removed → null; scope_paused removed → the next code.
  const w = world();
  try {
    w.agent(AGENT); w.task(200, AGENT); w.task(201, AGENT);
    assert.equal((await admit(w, AGENT, 200)).ok, true);
    assert.equal((await live(w)).next_blocked, 'agent_busy');

    w.agent(B, 'cfo'); w.task(300, B);
    await putScopeSettings(w.env, P, { max_parallel_runs: 1 }, SPONSOR);
    assert.equal((await live(w)).next_blocked, 'agent_busy', 'the first agent in the sweep\'s order answers');
    w.db.prepare("UPDATE agent_task_runs SET status = 'cancelled' WHERE task_id = 200").run();
    w.db.prepare("UPDATE scope_tasks SET status = 'done', board_column = 'done' WHERE id IN (200, 201)").run();
    w.agent(C, 'cto'); w.task(400, C);
    assert.equal((await admit(w, C, 400)).ok, true);
    assert.equal((await live(w)).next_blocked, 'scope_busy');

    await putScopeSettings(w.env, P, { max_parallel_runs: 5 }, SPONSOR);
    w.db.prepare("UPDATE agent_task_runs SET status = 'cancelled' WHERE task_id = 400").run();
    waiting(w, C, 400, 5);
    assert.equal((await live(w)).next_blocked, 'queue_full');

    await putScopeSettings(w.env, P, { paused: true }, SPONSOR);
    assert.equal((await live(w)).next_blocked, 'scope_paused');
    w.env.AGENT_ENGINE = 'paused';
    assert.equal((await live(w)).next_blocked, 'engine_paused');
    hq(w, { paused: true });
    assert.equal((await live(w)).next_blocked, 'platform_paused', 'HQ\'s kill switch first, as admission reads it');
  } finally { w.close(); }
});

test('next_blocked is lane_budget when a sub-agent lane is free but the monthly cap does not cover it', async () => {
  const w = world();
  try {
    hq(w, { lanes: 2, perRun: 4_000_000 });
    await putScopeSettings(w.env, P, { lanes_per_agent: 2 }, SPONSOR);
    w.agent(AGENT); w.task(200, AGENT); w.task(201, AGENT);
    assert.equal((await admit(w, AGENT, 200)).ok, true);
    // Cap 5.0, one live run counted at 4.0: 1.0 left is under one more run's 4.0.
    assert.equal((await live(w)).next_blocked, 'lane_budget');
    w.db.prepare('UPDATE team_agents SET monthly_cap_microusd = 20000000 WHERE id = ?').run(AGENT);
    assert.equal((await live(w)).next_blocked, null);
  } finally { w.close(); }
});

test('the read creates no run, no hold and moves no task, where a start would', async () => {
  // Mutation checked: `nextBlocked` calling `admitInScope` instead of `admissionCheck` → a run and a task move appear.
  const w = world();
  try {
    w.agent(AGENT); w.agent(B, 'cfo'); w.task(200, AGENT); w.task(300, B); w.task(301, B);
    assert.equal((await admit(w, B, 300)).ok, true);
    hold(w, 'h1', runUid(w, 300), { included: 100, topup: 0 });
    const before = writes(w);
    for (let i = 0; i < 3; i += 1) assert.equal((await call(w, SPONSOR, ENGINE)).status, 200);
    assert.equal(await nextBlocked(w.env, P, SPONSOR), null);
    assert.equal(writes(w), before);
    assert.equal(w.queue.length, 1, 'only the one start enqueued anything');
  } finally { w.close(); }
});

// ── plan_title ──────────────────────────────────────────────────────────────

function recruit(w: World, uid: string, role: string, proposal: string) {
  w.db.prepare(`INSERT INTO agent_recruit_requests (uid, scope_kind, project_id, role_key, plan_proposal_uid, requested_by_user_id)
    VALUES (?, 'project', ?, ?, ?, ?)`).run(uid, PROJECT, role, proposal, SPONSOR);
}
function plan(w: World, proposal: string, goal: string, title: string, project = PROJECT) {
  w.db.prepare("INSERT INTO scope_goals (uid, scope_kind, project_id, title, created_by) VALUES (?, 'project', ?, ?, ?)").run(goal, project, title, SPONSOR);
  w.db.prepare(`INSERT INTO ai_rail_proposals (uid, user_id, rail_page, rail_option, record_ref, kind, payload_json)
    VALUES (?, ?, 'Team', 'propose:goal-plan', ?, 'proposal', '{}')`).run(proposal, SPONSOR, `goal:${goal}`);
}

test('plan_title is the title of the goal the plan was for; null when the proposal is gone, another team\'s, or unreadable', async () => {
  // Mutations checked: the scope filter removed → another team's goal title leaks; the catch removed → the list fails (500).
  const w = world();
  try {
    w.db.prepare("INSERT INTO projects (id, uid, name, founder_id, company_id) VALUES (8, 'p8', 'Other', 999, NULL)").run();
    plan(w, 'prop-1', 'goal-1', 'Ship the runway model');
    plan(w, 'prop-x', 'goal-x', 'Another team\'s secret', 8);
    recruit(w, 'rq-1', 'cfo', 'prop-1');
    recruit(w, 'rq-2', 'cto', 'prop-gone');
    recruit(w, 'rq-3', 'general_counsel', 'prop-x');
    const r = await call(w, SPONSOR, RECRUITS);
    assert.equal(r.status, 200, r.text);
    const byUid = Object.fromEntries(r.body.requests.map((x: any) => [x.uid, x]));
    assert.deepEqual([byUid['rq-1'].plan_title, byUid['rq-2'].plan_title, byUid['rq-3'].plan_title], ['Ship the runway model', null, null]);
    assert.equal(byUid['rq-1'].plan, 'prop-1', 'the plan uid is kept');
    assert.doesNotMatch(r.text, /secret/);
    w.db.exec('ALTER TABLE scope_goals RENAME TO scope_goals_gone');
    const u = await call(w, SPONSOR, RECRUITS);
    assert.equal(u.status, 200, u.text);
    assert.deepEqual(u.body.requests.map((x: any) => x.plan_title), [null, null, null]);
  } finally { w.close(); }
});

// ── HQ: the elastic ceiling ─────────────────────────────────────────────────

const ceilingRows = (w: World) => w.db.prepare('SELECT scope_kind, scope_id, times_at_ceiling, ceiling FROM agent_elastic_ceiling_days ORDER BY day_key').all() as any[];

test('a run that takes the last place HQ\'s elastic ceiling allows is counted; a refusal and a run under it are not', async () => {
  // Mutations checked: the `liveInScope + 1 < ceiling` guard removed → the first run counts; the noteElasticCeiling call
  // removed → nothing counts. The `parallel !== ceiling` guard is equivalent: under a lower own number the live runs never reach HQ's.
  const w = world();
  try {
    hq(w, { elastic: 2 });
    await putScopeSettings(w.env, P, { capacity_mode: 'elastic' }, SPONSOR);
    w.agent(AGENT); w.agent(B, 'cfo'); w.agent(C, 'cto');
    w.task(200, AGENT); w.task(300, B); w.task(400, C);
    assert.equal((await admit(w, AGENT, 200)).ok, true);
    assert.deepEqual(ceilingRows(w), [], 'one of two: not at the ceiling');
    assert.equal((await admit(w, B, 300)).ok, true);
    assert.deepEqual(ceilingRows(w).map((r) => ({ ...r })), [{ scope_kind: 'project', scope_id: PROJECT, times_at_ceiling: 1, ceiling: 2 }]);
    const refused = await admit(w, C, 400);
    assert.equal(refused.ok ? 'ok' : refused.code, 'scope_busy');
    assert.equal(ceilingRows(w)[0].times_at_ceiling, 1, 'a refusal writes nothing');
    assert.equal((await live(w)).next_blocked, 'scope_busy');

    // The team's own lower number holds it, not HQ's ceiling: not counted.
    w.db.prepare("UPDATE agent_task_runs SET status = 'cancelled'").run();
    await putScopeSettings(w.env, P, { elastic_max_runs: 1 }, SPONSOR);
    assert.equal((await admit(w, C, 400)).ok, true);
    assert.equal(ceilingRows(w)[0].times_at_ceiling, 1);
  } finally { w.close(); }
});

test('the count is per team per UTC day and never fails an admission; a fixed team is never counted', async () => {
  const w = world();
  try {
    const at = (iso: string) => new Date(iso);
    const plan = { settings: { engine_paused: false, ...DEFAULT_CAPACITY, capacity_mode: 'elastic' as const }, ceilings: { ...NO_CEILINGS, elastic_runs: 3 }, parallel: 3, liveInScope: 2 };
    await noteElasticCeiling(w.env, P, plan, at('2026-11-20T10:00:00Z'));
    await noteElasticCeiling(w.env, P, plan, at('2026-11-20T23:59:00Z'));
    await noteElasticCeiling(w.env, P, plan, at('2026-11-21T00:01:00Z'));
    await noteElasticCeiling(w.env, P, { ...plan, settings: { ...plan.settings, capacity_mode: 'fixed' } }, at('2026-11-21T00:02:00Z'));
    assert.deepEqual(w.db.prepare('SELECT day_key, times_at_ceiling FROM agent_elastic_ceiling_days ORDER BY day_key').all().map((r: any) => [r.day_key, r.times_at_ceiling]),
      [['2026-11-20', 2], ['2026-11-21', 1]]);
    w.db.exec('DROP TABLE agent_elastic_ceiling_days');
    await noteElasticCeiling(w.env, P, plan, at('2026-11-22T00:00:00Z')); // a missing table is logged, never thrown
  } finally { w.close(); }
});

test('HQ reads which teams ran at the ceiling and how often, Super Admin only, over the last 30 UTC days', async () => {
  // Mutations checked: the window bound removed → a 40-day-old row counts; SUM → MAX → times reads 3, not 5.
  const w = world();
  try {
    w.db.prepare("INSERT INTO projects (id, uid, name, founder_id, company_id) VALUES (8, 'p8', 'Wren', 999, NULL)").run();
    const row = w.db.prepare('INSERT INTO agent_elastic_ceiling_days (scope_kind, scope_id, day_key, times_at_ceiling, ceiling) VALUES (?, ?, ?, ?, ?)');
    row.run('project', PROJECT, '2026-11-28', 3, 40); row.run('project', PROJECT, '2026-11-29', 2, 40);
    row.run('project', 8, '2026-11-15', 1, 30); row.run('project', 8, '2026-10-20', 9, 30);
    row.run('company', 1, '2026-11-29', 0, 40);
    const now = new Date('2026-11-29T12:00:00Z');
    assert.deepEqual(await elasticCeilingTeams(w.env, now), {
      days: 30,
      teams: [
        { scope_kind: 'project', scope_id: PROJECT, scope_name: 'Kestrel', times: 5, days: 2, last_day: '2026-11-29', ceiling: 40 },
        { scope_kind: 'project', scope_id: 8, scope_name: 'Wren', times: 1, days: 1, last_day: '2026-11-15', ceiling: 30 },
      ],
    });
    const admin = await call(w, ADMIN, POLICY);
    assert.equal(admin.status, 200, admin.text);
    assert.equal(admin.body.elastic_ceiling.days, 30);
    assert.ok(Array.isArray(admin.body.elastic_ceiling.teams));
    const team = await call(w, SPONSOR, POLICY);
    assert.equal(team.status, 403, 'a team member never reads it');
    assert.doesNotMatch((await call(w, SPONSOR, ENGINE)).text, /elastic_ceiling"|Wren/);
    w.db.exec('DROP TABLE agent_elastic_ceiling_days');
    assert.equal(await elasticCeilingTeams(w.env, now), null, 'unreadable is null, never an empty list');
    assert.equal((await call(w, ADMIN, POLICY)).body.elastic_ceiling, null);
  } finally { w.close(); }
});
