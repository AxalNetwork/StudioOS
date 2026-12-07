/**
 * D9570 (#9570, part of #7078) — Eadwyn's three capacity proposals (`routes/capacity_proposals.ts`,
 * `services/agents/capacityProposals.ts`): the team's capacity proposal (TM20C/D), the planner's recruit request in
 * the rail (TM24) and HQ's elastic-ceiling proposal (SA38).
 *
 * Each: drafted only from recorded values (a figure the facts do not carry drops the draft); metered (no run without
 * the quote; 403 assist_off and 402 for a budget that cannot cover it, before any model call or charge); gated (a
 * team's editor, a manager who may decide the request, a Super Admin); stored as an `ai_rail_proposals` row; and
 * accepted only through the existing write (drafting and the rail's Accept write no setting).
 *
 * The real routes over the migrated schema (`_agent_engine_fixture.ts`, loaded through `_schema_once.mjs`); `env.AI`
 * is a stub. Every row is made up; no test reads the clock.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/eadwyn_capacity_proposals_9570.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { grantWriteBar } from './_write_bar_session.mjs';
import { withGuard } from './_guard_stub.mjs';
import { removeMigratedDatabases } from './_storage_schema.ts';
import { ADMIN, AGENT, MEMBER, PROJECT, SPONSOR, STRANGER, type World, world } from './_agent_engine_fixture.ts';
import { __resetForTest } from '../src/services/aiRouter.ts';
import { AI_LICENCE_KEYS } from '../src/services/aiBudget.ts';
import capacityProposals, { __setCapacityProposalDeps } from '../src/routes/capacity_proposals.ts';
import engineRoutes, { __setEngineRouteDeps } from '../src/routes/agent_engine.ts';
import policyRoutes from '../src/routes/admin_ai_agents_policy.ts';
import railProposals from '../src/routes/ai_rail_proposals.ts';
import { reasonFrom, teamChoices, type TeamFacts } from '../src/services/agents/capacityProposals.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';

test.after(() => removeMigratedDatabases());

const NOW = new Date('2026-11-29T12:00:00Z');
const BASE = '/api/capacity-proposals';
const TEAM = `/team/project/${PROJECT}`;

type F = World & { answer: string; calls: number };

function fixture(answer = ''): F {
  __resetForTest();
  const w = world() as F;
  w.answer = answer; w.calls = 0;
  w.env.AI = withGuard({
    run: async () => { w.calls += 1; return { response: w.answer, usage: { prompt_tokens: 300, completion_tokens: 100 } }; },
  });
  w.db.exec(`INSERT OR IGNORE INTO super_admins (user_id) VALUES (${ADMIN})`);
  grantWriteBar(w.db, ADMIN);
  // MEMBER is on the team (reads it) but is not one of its editors.
  w.db.prepare("INSERT INTO project_members (project_id, user_id, role, status) VALUES (?, ?, 'cofounder', 'accepted')").run(PROJECT, MEMBER);
  for (const id of [ADMIN, SPONSOR, MEMBER, STRANGER]) w.db.prepare('INSERT INTO ai_topup_accounts (user_id, balance_microusd) VALUES (?, 5000000)').run(id);
  for (const key of AI_LICENCE_KEYS) w.db.prepare('INSERT OR IGNORE INTO ai_licence_caps (licence_key, daily_microusd, monthly_microusd, recorded_by) VALUES (?, 0, 0, 1)').run(key);
  __setCapacityProposalDeps({ now: () => NOW });
  __setEngineRouteDeps({ runtime: async () => w.runtime });
  return w;
}

function app() {
  const a = new Hono<any>();
  a.onError((e: any, c) => c.json({ detail: e.message }, (AUTH_ERROR_STATUSES[e?.message] || 500) as any));
  a.route(BASE, capacityProposals).route('/api/teams', engineRoutes).route('/api/admin/ai-agents/policy', policyRoutes).route('/api/ai/rail/proposals', railProposals);
  return a;
}

async function call(w: F, who: number, method: string, path: string, body?: unknown) {
  const jwt = await new SignJWT({ user_id: who, ...(who === ADMIN ? { jti: `write-bar-${ADMIN}` } : {}) }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(w.env.JWT_SECRET));
  const r = await app().request(path, {
    method, headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  }, w.env);
  const text = await r.text();
  let parsed: any = null; try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return { status: r.status, body: parsed, text };
}
const code = (r: { body: any }) => r.body?.error ?? r.body?.code;

/** The quote, then the run with its confirmation. */
async function propose(w: F, who: number, path: string) {
  const q = await call(w, who, 'POST', `${BASE}${path}/quote`, {});
  assert.equal(q.status, 200, q.text);
  const r = await call(w, who, 'POST', `${BASE}${path}/run`, { confirm_quote: q.body.quote.confirm_quote });
  assert.equal(r.status, 200, r.text);
  return r.body;
}

const settingsRow = (w: F) => JSON.stringify(w.db.prepare('SELECT * FROM agent_scope_settings ORDER BY rowid').all());
const policyRow = (w: F) => JSON.stringify(w.db.prepare('SELECT elastic_runs_ceiling, lanes_ceiling, per_run_ceiling_microusd FROM ai_agent_policy').all());
const proposalRows = (w: F) => w.db.prepare('SELECT uid, user_id, rail_page, rail_option, record_ref, kind, status, payload_json FROM ai_rail_proposals ORDER BY id').all() as any[];

/** A team held at `queue_full`: five proposals wait (the platform's backlog stop) and one task is ready. */
function queueFull(w: F) {
  w.agent(AGENT);
  for (let i = 1; i <= 5; i += 1) {
    w.task(300 + i, AGENT, { status: 'waiting_decision', board: 'in_review' });
    w.db.prepare("INSERT INTO agent_task_runs (uid, agent_id, task_id, attempt, status) VALUES (?, ?, ?, 1, 'waiting_decision')").run(`wait-${i}`, AGENT, 300 + i);
  }
  w.task(200, AGENT);
  // A finished run and task: neither waits nor is ready.
  w.task(299, AGENT, { status: 'done', board: 'done' });
  w.db.prepare("INSERT INTO agent_task_runs (uid, agent_id, task_id, attempt, status) VALUES ('done-1', ?, 299, 1, 'done')").run(AGENT);
}
const TEAM_OK = '{"setting":"review_backlog_max","value":8,"reason":"5 proposals wait for a decision, so agents stop starting work. 1 task is ready."}';

// ── The checks ──────────────────────────────────────────────────────────────

test('only what the facts carry: a reason with a number the platform did not record is dropped; the choices follow the block', () => {
  const facts = { proposals_waiting: 5, tasks_ready: 7, last_day: '2026-11-28' };
  assert.equal(reasonFrom('5 proposals wait and 7 tasks are ready.', facts), '5 proposals wait and 7 tasks are ready.');
  assert.equal(reasonFrom('Raise it to 8: 5 wait.', facts, [8]), 'Raise it to 8: 5 wait.');
  // Mutation checked: the number check removed → the invented 12 and 1,000 survive.
  for (const bad of ['12 proposals wait.', 'It could save 1,000 runs.', 'Mail ops@example.invalid', 'See https://example.invalid', 'x'.repeat(401)]) {
    assert.equal(reasonFrom(bad, facts), null, bad);
  }
  const base: TeamFacts = {
    team: 'Kestrel', next_blocked: null, capacity_mode: 'fixed',
    in_force: { parallel_runs: 2, lanes_per_agent: 1, review_backlog: 5, daily_runs_per_agent: 20 },
    offered: { elastic_max_runs: null, lanes_per_agent: null }, runs_now: 0, proposals_waiting: 0, tasks_ready: 0, agents_paused_daily: 0, times_at_ceiling: 0,
  };
  assert.deepEqual(teamChoices(base), {}, 'nothing blocked: nothing to propose');
  assert.deepEqual(teamChoices({ ...base, next_blocked: 'queue_full' }), { review_backlog_max: { from: 5, max: 200 } });
  assert.deepEqual(teamChoices({ ...base, next_blocked: 'scope_busy' }), { max_parallel_runs: { from: 2, max: 5 } });
  assert.deepEqual(teamChoices({ ...base, next_blocked: 'scope_busy', capacity_mode: 'elastic', in_force: { ...base.in_force, parallel_runs: 40 }, offered: { elastic_max_runs: 40, lanes_per_agent: null } }), {},
    'a team at HQ\'s ceiling cannot raise itself');
  // Mutation checked: the fixed-mode condition dropped → an elastic team is offered max_parallel_runs, which admission ignores.
  assert.deepEqual(teamChoices({ ...base, next_blocked: 'scope_busy', capacity_mode: 'elastic', in_force: { ...base.in_force, parallel_runs: 3 }, offered: { elastic_max_runs: 40, lanes_per_agent: null } }),
    { elastic_max_runs: { from: 3, max: 40 } });
  assert.deepEqual(teamChoices({ ...base, next_blocked: 'agent_busy' }), {}, 'sub-agents only when HQ offers them');
  assert.deepEqual(teamChoices({ ...base, next_blocked: 'agent_busy', offered: { elastic_max_runs: null, lanes_per_agent: 3 } }), { lanes_per_agent: { from: 1, max: 3 } });
  assert.deepEqual(teamChoices({ ...base, next_blocked: 'scope_paused', agents_paused_daily: 1 }), { daily_runs_per_agent: { from: 20, max: 1000 } });
});

// ── 1. The team's capacity proposal (TM20C/D) ───────────────────────────────

test('team: drafted from the engine read, stored as a rail proposal, writes no setting; accepting is the engine PUT', async () => {
  const w = fixture(TEAM_OK);
  try {
    queueFull(w);
    const before = settingsRow(w);
    const r = await propose(w, SPONSOR, TEAM);
    const p = r.proposal;
    assert.equal(p.rail_page, 'Team · Settings');
    assert.equal(p.rail_option, 'propose:team-capacity');
    assert.equal(p.record_ref, `engine:project:${PROJECT}`);
    assert.equal(p.kind, 'proposal'); assert.equal(p.status, 'proposed');
    assert.equal(p.payload.setting, 'review_backlog_max');
    assert.deepEqual([p.payload.from, p.payload.value], [5, 8]);
    // Mutations checked: proposals_waiting counted over every run status → 6; the readiness rule dropped → tasks_ready 7.
    assert.equal(p.payload.reads.next_blocked, 'queue_full');
    assert.equal(p.payload.reads.proposals_waiting, 5);
    assert.equal(p.payload.reads.tasks_ready, 1);
    assert.deepEqual(p.payload.accept, { method: 'PUT', path: `/api/teams/project/${PROJECT}/engine`, body: { review_backlog_max: 8 } });
    assert.equal(proposalRows(w).length, 1);
    assert.equal(settingsRow(w), before, 'drafting writes no setting');
    // The editor's open proposals for the team.
    assert.deepEqual((await call(w, SPONSOR, 'GET', `${BASE}${TEAM}`)).body.capacity.map((x: any) => x.uid), [p.uid]);
    // The rail's Accept keeps the proposal and writes nothing either.
    const kept = await call(w, SPONSOR, 'POST', `/api/ai/rail/proposals/${p.uid}/decide`, { decision: 'accept' });
    assert.equal(kept.status, 200, kept.text);
    assert.equal(settingsRow(w), before, 'accepting the proposal writes no setting');
    // The setting changes only through the existing write, with the proposal's body.
    const put = await call(w, SPONSOR, 'PUT', p.payload.accept.path, p.payload.accept.body);
    assert.equal(put.status, 200, put.text);
    assert.equal(put.body.capacity.review_backlog_max, 8);
    // Saved, the backlog no longer holds the team: nothing more to propose.
    assert.equal(code(await call(w, SPONSOR, 'POST', `${BASE}${TEAM}/quote`, {})), 'nothing_to_propose');
  } finally { w.close(); }
});

test('team: an invented figure, a setting the block does not call for, or a value past its bound proposes nothing', async () => {
  const w = fixture();
  try {
    queueFull(w);
    for (const bad of [
      '{"setting":"review_backlog_max","value":8,"reason":"12 proposals wait for a decision."}',
      '{"setting":"max_parallel_runs","value":3,"reason":"1 task is ready."}',
      '{"setting":"review_backlog_max","value":201,"reason":"5 proposals wait."}',
      '{"setting":"review_backlog_max","value":5,"reason":"5 proposals wait."}',
    ]) {
      w.answer = bad;
      const r = await propose(w, SPONSOR, TEAM);
      assert.equal(r.proposal, null, bad);
    }
    assert.equal(proposalRows(w).length, 0, 'nothing stored');
  } finally { w.close(); }
});

test('team: a new proposal withdraws the open one; nothing to propose runs no model', async () => {
  const w = fixture(TEAM_OK);
  try {
    w.agent(AGENT); w.task(200, AGENT);
    const idle = await call(w, SPONSOR, 'POST', `${BASE}${TEAM}/quote`, {});
    assert.deepEqual([idle.status, code(idle)], [409, 'nothing_to_propose']);
    assert.equal(w.calls, 0);
    for (let i = 1; i <= 5; i += 1) {
      w.task(300 + i, AGENT, { status: 'waiting_decision', board: 'in_review' });
      w.db.prepare("INSERT INTO agent_task_runs (uid, agent_id, task_id, attempt, status) VALUES (?, ?, ?, 1, 'waiting_decision')").run(`wait-${i}`, AGENT, 300 + i);
    }
    const a = await propose(w, SPONSOR, TEAM);
    const b = await propose(w, SPONSOR, TEAM);
    assert.deepEqual(proposalRows(w).map((x) => [x.uid, x.status]), [[a.proposal.uid, 'withdrawn'], [b.proposal.uid, 'proposed']]);
  } finally { w.close(); }
});

test('team: only the team\'s editors; the engine off is agent_engine_off', async () => {
  const w = fixture(TEAM_OK);
  try {
    queueFull(w);
    // Mutations checked: the canManage gate removed → MEMBER drafts; the canRead gate removed → STRANGER is not_manager.
    const member = await call(w, MEMBER, 'POST', `${BASE}${TEAM}/quote`, {});
    assert.deepEqual([member.status, code(member)], [403, 'not_manager']);
    const stranger = await call(w, STRANGER, 'POST', `${BASE}${TEAM}/run`, { confirm_quote: 'x' });
    assert.deepEqual([stranger.status, code(stranger)], [403, 'not_member']);
    assert.equal((await call(w, MEMBER, 'GET', `${BASE}${TEAM}`)).status, 403, 'nor list');
    w.env.AGENT_ENGINE = 'off';
    const off = await call(w, SPONSOR, 'POST', `${BASE}${TEAM}/quote`, {});
    assert.deepEqual([off.status, code(off)], [404, 'agent_engine_off']);
    assert.equal(w.calls, 0);
  } finally { w.close(); }
});

test('metered: no run without the quote; assist off is 403 and a budget that cannot cover it is 402, both before any charge', async () => {
  const w = fixture(TEAM_OK);
  try {
    queueFull(w);
    for (const confirm of [undefined, 'stale']) {
      const r = await call(w, SPONSOR, 'POST', `${BASE}${TEAM}/run`, confirm ? { confirm_quote: confirm } : {});
      assert.deepEqual([r.status, code(r)], [402, 'quote_required']);
    }
    assert.equal(w.calls, 0, 'the model was never called');
    // The switch for Team · Settings (D765).
    const q = await call(w, SPONSOR, 'POST', `${BASE}${TEAM}/quote`, {});
    w.db.prepare("INSERT INTO ai_rail_preferences (uid, user_id, section, task, mode) VALUES ('off-team', ?, 'team · settings', '', 'manual')").run(SPONSOR);
    for (const path of ['quote', 'run']) {
      const off = await call(w, SPONSOR, 'POST', `${BASE}${TEAM}/${path}`, { confirm_quote: q.body.quote.confirm_quote });
      assert.deepEqual([off.status, code(off)], [403, 'assist_off'], path);
    }
    w.db.prepare('DELETE FROM ai_rail_preferences').run();
    // No allowance and no top-up: the run is refused in the budget's words.
    w.db.prepare('UPDATE ai_topup_accounts SET balance_microusd = 0 WHERE user_id = ?').run(SPONSOR);
    const q2 = await call(w, SPONSOR, 'POST', `${BASE}${TEAM}/quote`, {});
    const broke = await call(w, SPONSOR, 'POST', `${BASE}${TEAM}/run`, { confirm_quote: q2.body.quote.confirm_quote });
    assert.equal(broke.status, 402, broke.text);
    assert.match(code(broke), /^budget_|^spend_limit$/);
    assert.equal(w.calls, 0, 'refused before the model');
    assert.equal(proposalRows(w).length, 0);
  } finally { w.close(); }
});

// ── 2. The planner's recruit request in the rail (TM24) ─────────────────────

function request(w: F) {
  w.db.prepare("INSERT INTO scope_goals (uid, scope_kind, project_id, title, created_by) VALUES ('goal-1', 'project', ?, 'Ship the runway model', ?)").run(PROJECT, SPONSOR);
  w.db.prepare(`INSERT INTO ai_rail_proposals (uid, user_id, rail_page, rail_option, record_ref, kind, payload_json, status)
    VALUES ('plan-1', ?, 'Founder · Studio', 'propose:goal-plan', 'goal:goal-1', 'proposal', '{}', 'accepted')`).run(SPONSOR);
  w.db.prepare(`INSERT INTO agent_recruit_requests (id, uid, scope_kind, project_id, role_key, plan_proposal_uid, requested_by_user_id)
    VALUES (1, 'rq-1', 'project', ?, 'cfo', 'plan-1', ?)`).run(PROJECT, SPONSOR);
  for (const id of [401, 402, 403]) {
    w.db.prepare(`INSERT INTO scope_tasks (id, uid, scope_kind, project_id, title, module, assignee_kind, status, created_by_user_id)
      VALUES (?, ?, 'project', ?, ?, 'finance', 'none', 'open', ?)`).run(id, `t-${id}`, PROJECT, `Task ${id}`, SPONSOR);
    w.db.prepare('INSERT INTO agent_recruit_tasks (request_id, task_id) VALUES (1, ?)').run(id);
  }
}
const RECRUIT_OK = '{"reason":"Eadwyn planned Ship the runway model, which Sam Sponsor accepted. 3 of its tasks need this role."}';
const recruitRows = (w: F) => JSON.stringify([
  w.db.prepare('SELECT uid, status, agent_id, decided_by_user_id FROM agent_recruit_requests').all(),
  w.db.prepare('SELECT COUNT(*) AS n FROM team_agents').get(),
  w.db.prepare('SELECT id, assignee_kind, assignee_agent_id FROM scope_tasks ORDER BY id').all(),
]);

test('recruit: the request reaches the rail as a proposal from what it records; it adds no agent; accepting is the approve route', async () => {
  const w = fixture(RECRUIT_OK);
  try {
    request(w);
    const before = recruitRows(w);
    const r = await propose(w, SPONSOR, '/recruits/rq-1');
    const p = r.proposal;
    assert.equal(p.rail_page, 'Team · People and agents');
    assert.equal(p.rail_option, 'propose:recruit');
    assert.equal(p.record_ref, 'recruit:rq-1');
    // Mutation checked: plan_title not read → null.
    assert.equal(p.payload.reads.plan_title, 'Ship the runway model');
    assert.equal(p.payload.reads.planned_by, 'Eadwyn');
    assert.equal(p.payload.reads.plan_accepted_by, 'Sam Sponsor');
    assert.equal(p.payload.reads.tasks_waiting, 3);
    assert.match(p.payload.title, /^Add a .+ to this team$/);
    assert.deepEqual(p.payload.accept, { method: 'POST', path: '/api/team-recruits/rq-1/approve', fills: { role_key: 'cfo' } });
    assert.deepEqual(p.payload.decline, { method: 'POST', path: '/api/team-recruits/rq-1/decline' });
    assert.equal(recruitRows(w), before, 'drafting adds no agent, assigns no task, decides nothing');
    assert.equal((await call(w, SPONSOR, 'POST', `/api/ai/rail/proposals/${p.uid}/decide`, { decision: 'accept' })).status, 200);
    assert.equal(recruitRows(w), before, 'the rail\'s Accept decides nothing either');
    const list = await call(w, SPONSOR, 'GET', `${BASE}${TEAM}`);
    assert.deepEqual(list.body.recruits.map((x: any) => x.uid), [], 'an accepted proposal is no longer open');
    const again = await propose(w, SPONSOR, '/recruits/rq-1');
    assert.deepEqual((await call(w, SPONSOR, 'GET', `${BASE}${TEAM}`)).body.recruits.map((x: any) => x.uid), [again.proposal.uid]);
    w.answer = '{"reason":"5 of its tasks need this role."}';
    assert.equal((await propose(w, SPONSOR, '/recruits/rq-1')).proposal, null, 'an invented count is dropped');
  } finally { w.close(); }
});

test('recruit: only a manager who may decide it; a decided request or one with nothing waiting proposes nothing', async () => {
  const w = fixture(RECRUIT_OK);
  try {
    request(w);
    // Mutations checked: the roster gate removed → MEMBER drafts; the open-task filter dropped → done tasks still wait;
    // the open-request check removed → a declined request is proposed on.
    const member = await call(w, MEMBER, 'POST', `${BASE}/recruits/rq-1/quote`, {});
    assert.deepEqual([member.status, code(member)], [403, 'not_manager']);
    assert.deepEqual(code(await call(w, STRANGER, 'POST', `${BASE}/recruits/rq-1/quote`, {})), 'not_found');
    assert.deepEqual(code(await call(w, SPONSOR, 'POST', `${BASE}/recruits/rq-x/quote`, {})), 'not_found');
    w.db.prepare("UPDATE scope_tasks SET status = 'done' WHERE id IN (401, 402, 403)").run();
    assert.equal(code(await call(w, SPONSOR, 'POST', `${BASE}/recruits/rq-1/quote`, {})), 'nothing_to_propose');
    w.db.prepare("UPDATE agent_recruit_requests SET status = 'declined', decided_at = '2026-11-29 10:00:00' WHERE uid = 'rq-1'").run();
    assert.equal(code(await call(w, SPONSOR, 'POST', `${BASE}/recruits/rq-1/quote`, {})), 'recruit_decided');
    w.env.TEAM_AGENTS_ENABLED = 'false';
    assert.equal(code(await call(w, SPONSOR, 'POST', `${BASE}/recruits/rq-1/quote`, {})), 'team_agents_off');
    assert.equal(w.calls, 0);
  } finally { w.close(); }
});

// ── 3. HQ's elastic-ceiling proposal (SA38) ─────────────────────────────────

function heldAtCeiling(w: F) {
  w.db.prepare('INSERT INTO ai_agent_policy (id, elastic_runs_ceiling, lanes_ceiling) VALUES (1, 4, NULL) ON CONFLICT(id) DO UPDATE SET elastic_runs_ceiling = 4').run();
  const row = w.db.prepare('INSERT INTO agent_elastic_ceiling_days (scope_kind, scope_id, day_key, times_at_ceiling, ceiling) VALUES (?, ?, ?, ?, 4)');
  row.run('project', PROJECT, '2026-11-28', 3); row.run('project', PROJECT, '2026-11-29', 2);
  row.run('project', PROJECT, '2026-09-01', 40);
}
const HQ_OK = '{"value":6,"reason":"Kestrel ran at the ceiling of 4 runs 5 times on 2 days in the last 30 days."}';

test('ceiling: drafted from the teams held at the ceiling; Super Admin only; accepting is the capacity PUT with the reason', async () => {
  const w = fixture(HQ_OK);
  try {
    heldAtCeiling(w);
    const before = policyRow(w);
    // Mutation checked: requireSuperAdmin → requireAuth; the founder drafts.
    for (const who of [SPONSOR, MEMBER]) assert.equal((await call(w, who, 'POST', `${BASE}/hq/quote`, {})).status, 403);
    assert.equal((await call(w, SPONSOR, 'GET', `${BASE}/hq`)).status, 403);
    const r = await propose(w, ADMIN, '/hq');
    const p = r.proposal;
    assert.equal(p.rail_page, 'HQ · AI agents · Policies');
    assert.equal(p.rail_option, 'propose:capacity-ceiling');
    assert.equal(p.record_ref, 'policy:capacity');
    assert.deepEqual([p.payload.from, p.payload.value], [4, 6]);
    // Mutation checked: a clock other than the route's → no team in the window, nothing_to_propose.
    assert.deepEqual(p.payload.reads.teams, [{ team: 'Kestrel', times: 5, days: 2, last_day: '2026-11-29' }]);
    assert.deepEqual(p.payload.accept, { method: 'PUT', path: '/api/admin/ai-agents/policy/capacity', body: { elastic_runs_ceiling: 6, reason: p.payload.reason } });
    assert.equal(policyRow(w), before, 'drafting writes no policy');
    assert.equal((await call(w, ADMIN, 'POST', `/api/ai/rail/proposals/${p.uid}/decide`, { decision: 'accept' })).status, 200);
    assert.equal(policyRow(w), before, 'the rail\'s Accept writes no policy');
    const put = await call(w, ADMIN, 'PUT', p.payload.accept.path, p.payload.accept.body);
    assert.equal(put.status, 200, put.text);
    assert.equal(put.body.policy.elastic_runs_ceiling, 6);
    const audit = w.db.prepare("SELECT reason FROM ai_admin_audit WHERE action = 'policy.capacity'").get() as any;
    assert.equal(audit?.reason, p.payload.reason, 'the proposal\'s reason is the audit row\'s');
  } finally { w.close(); }
});

test('ceiling: no team at the ceiling, none offered, an invented figure or a lower value proposes nothing', async () => {
  const w = fixture('{"value":6,"reason":"Kestrel ran at it 50 times."}');
  try {
    w.db.prepare('INSERT INTO ai_agent_policy (id, elastic_runs_ceiling) VALUES (1, 4)').run();
    assert.equal(code(await call(w, ADMIN, 'POST', `${BASE}/hq/quote`, {})), 'nothing_to_propose', 'no team ran at it');
    heldAtCeiling(w);
    assert.equal((await propose(w, ADMIN, '/hq')).proposal, null, 'an invented count');
    w.answer = '{"value":3,"reason":"Kestrel ran at the ceiling 5 times."}';
    assert.equal((await propose(w, ADMIN, '/hq')).proposal, null, 'a ceiling lower than now');
    w.db.prepare('UPDATE ai_agent_policy SET elastic_runs_ceiling = NULL WHERE id = 1').run();
    assert.equal(code(await call(w, ADMIN, 'POST', `${BASE}/hq/quote`, {})), 'nothing_to_propose', 'elastic not offered');
    w.db.prepare('UPDATE ai_agent_policy SET elastic_runs_ceiling = 4 WHERE id = 1').run();
    w.db.prepare("INSERT INTO ai_rail_preferences (uid, user_id, section, task, mode) VALUES ('off-hq', ?, 'hq · ai agents · policies', '', 'manual')").run(ADMIN);
    assert.deepEqual(code(await call(w, ADMIN, 'POST', `${BASE}/hq/quote`, {})), 'assist_off');
    assert.equal(proposalRows(w).length, 0);
  } finally { w.close(); }
});
