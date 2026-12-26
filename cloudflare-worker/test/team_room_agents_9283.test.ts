/**
 * #9283 (D9283 part 1): a team room agent's readiness, per action, answered without starting anything
 * (`services/teamRoomAgents.ts` `agentReadiness`). Synthetic world from `_agent_engine_fixture.ts`: one company
 * (Acme), its project Kestrel, a sponsor; agents are added per case.
 *
 *   node --experimental-strip-types --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/team_room_agents_9283.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN, COMPANY, MEMBER, MODULE, PROJECT, SPONSOR, STRANGER, hex, world } from './_agent_engine_fixture.ts';
import { roleOf } from '../src/services/agents/catalogue.ts';
import { agentReadiness, READINESS_STEPS } from '../src/services/teamRoomAgents.ts';

const P = { kind: 'project' as const, id: PROJECT };
const C = { kind: 'company' as const, id: COMPANY };
const uid = (id: number) => hex(id, 'b');
const counts = (w: ReturnType<typeof world>) => ({
  runs: (w.db.prepare('SELECT COUNT(*) AS n FROM agent_task_runs').get() as any).n,
  tasks: (w.db.prepare('SELECT COUNT(*) AS n FROM scope_tasks').get() as any).n,
  agents: JSON.stringify(w.db.prepare('SELECT id, status, paused_reason FROM team_agents ORDER BY id').all()),
});

test('ready: an active agent of this team, with every read available and a free lane, is ready at every step', async () => {
  const w = world();
  try {
    w.agent(60, 'ceo');
    const r = await agentReadiness(w.env, P, uid(60), { module: MODULE, by: SPONSOR });
    assert.equal(r.ready, true);
    assert.equal(r.stopped, null);
    assert.deepEqual(r.steps, { listed: true, available: true, permitted: true, configured: true, running: false });
    assert.deepEqual(r.agent, { uid: uid(60), name: 'Agent60' });
  } finally { w.close(); }
});

test('listed: an agent of a sibling scope, a removed one or an unknown uid is not on this team, and names nothing', async () => {
  const w = world();
  try {
    w.agent(61, 'ceo', { scope: 'company' });
    w.agent(62, 'ceo', { status: 'removed' });
    // A sibling project's own agent: same scope kind, another project.
    w.db.prepare("INSERT INTO projects (id, uid, name, founder_id, company_id) VALUES (8, 'p8', 'Osprey', 100, ?)").run(COMPANY);
    w.db.prepare(`INSERT INTO team_agents (id, uid, scope_kind, project_id, role_key, first_name, model_id, sponsor_user_id, monthly_cap_microusd, created_by, status)
      VALUES (72, ?, 'project', 8, 'ceo', 'Sib', 'm', ?, 5000000, ?, 'active')`).run(uid(72), SPONSOR, SPONSOR);
    for (const [s, id] of [[P, uid(61)], [P, uid(62)], [P, uid(72)], [P, 'f'.repeat(32)]] as const) {
      const r = await agentReadiness(w.env, s, id);
      assert.equal(r.ready, false);
      assert.equal(r.agent, null, 'an agent off this team is named');
      assert.deepEqual(r.stopped?.step, 'listed');
      assert.equal(r.stopped?.code, 'agent_not_on_team');
      assert.deepEqual(r.steps, { listed: false, available: null, permitted: null, configured: null, running: null });
    }
    // The company's own agent is on the company's team.
    assert.equal((await agentReadiness(w.env, C, uid(61))).steps.listed, true);
  } finally { w.close(); }
});

test('available: engine off, a paused team and a paused agent each stop at available with their own reason', async () => {
  const off = world({ engine: 'off' });
  try {
    off.agent(63, 'ceo');
    const r = await agentReadiness(off.env, P, uid(63));
    assert.equal(r.stopped?.step, 'available');
    assert.equal(r.stopped?.code, 'engine_paused');
    assert.equal(r.steps.listed, true);
  } finally { off.close(); }
  const w = world();
  try {
    w.agent(64, 'ceo');
    w.db.prepare("INSERT INTO agent_scope_settings (scope_kind, project_id, engine_paused) VALUES ('project', ?, 1)").run(PROJECT);
    assert.equal((await agentReadiness(w.env, P, uid(64))).stopped?.code, 'scope_paused');
    w.db.prepare('DELETE FROM agent_scope_settings').run();
    w.agent(65, 'cpo', { status: 'paused' });
    w.db.prepare("UPDATE team_agents SET paused_reason = 'cap' WHERE id = 65").run();
    const capped = await agentReadiness(w.env, P, uid(65));
    assert.equal(capped.stopped?.step, 'available');
    assert.equal(capped.stopped?.code, 'agent_paused:cap');
    assert.equal(capped.steps.permitted, null);
  } finally { w.close(); }
});

test('permitted: once HQ enforces capabilities, an action whose capability the agent lacks stops there; no action named skips it', async () => {
  const w = world();
  try {
    w.agent(66, 'ceo');
    w.db.prepare('INSERT INTO ai_agent_policy (id, capabilities_enforced) VALUES (1, 1)').run();
    const r = await agentReadiness(w.env, P, uid(66), { module: MODULE });
    assert.equal(r.stopped?.step, 'permitted');
    assert.equal(r.stopped?.code, 'capability_missing');
    assert.deepEqual(r.steps, { listed: true, available: true, permitted: false, configured: null, running: null });
    assert.equal((await agentReadiness(w.env, P, uid(66))).steps.permitted, true, 'a request naming no action was refused for a capability');
  } finally { w.close(); }
});

test('configured: an agent granted a read with no reader stops at configured, as a run would (#9283 Q5)', async () => {
  // D10390 (owner, 2026-12-15) took `research.library` out of the Research agent's default grant, so that agent now
  // passes this step. Since #10413 every read a default role grants has a reader, so this team saves its own book for
  // the CTO that adds `research.library`, which has none.
  const w = world();
  try {
    w.agent(67, 'cto');
    assert.equal((await agentReadiness(w.env, P, uid(67))).steps.configured, true, 'a default CTO still asks for an unbuilt read');
    const book = roleOf('cto')!.default_rules;
    w.db.prepare("INSERT INTO team_rulebooks (uid, scope_kind, project_id, role_key, version, rules_json, created_by) VALUES ('book-67', 'project', ?, 'cto', 1, ?, ?)")
      .run(PROJECT, JSON.stringify({ ...book, reads: [...book.reads, 'research.library'] }), SPONSOR);
    const r = await agentReadiness(w.env, P, uid(67));
    assert.equal(r.stopped?.step, 'configured');
    assert.equal(r.stopped?.code, 'read_unavailable');
    assert.match(r.stopped!.message, /research\.library/);
    w.agent(74, 'research_analyst');
    assert.equal((await agentReadiness(w.env, P, uid(74))).steps.configured, true, 'the Research agent still asks for an unbuilt read');
  } finally { w.close(); }
});

test('running: an agent with no free lane is not ready, and says it is already working', async () => {
  const w = world();
  try {
    w.agent(68, 'ceo');
    w.task(500, 68);
    w.db.prepare(`INSERT INTO agent_task_runs (uid, agent_id, task_id, attempt, status, steps_json) VALUES (?, 68, 500, 1, 'running', '[]')`).run(hex(900, 'd'));
    const r = await agentReadiness(w.env, P, uid(68));
    assert.equal(r.ready, false);
    assert.equal(r.stopped?.code, 'agent_busy');
    assert.deepEqual(r.steps, { listed: true, available: true, permitted: true, configured: true, running: true });
  } finally { w.close(); }
});

test('read only: asking, at every step, writes no run, task or pause', async () => {
  const w = world();
  try {
    w.agent(69, 'ceo'); w.agent(70, 'research_analyst'); w.agent(71, 'cmo', { status: 'paused' });
    const before = counts(w);
    for (const id of [69, 70, 71]) await agentReadiness(w.env, P, uid(id), { module: MODULE, by: SPONSOR });
    assert.deepEqual(counts(w), before);
    assert.deepEqual([...READINESS_STEPS], ['listed', 'available', 'permitted', 'configured', 'running']);
  } finally { w.close(); }
});

// #9283 acceptance by role (synthetic accounts): in the engine's canary mode only a platform admin's own start is
// admitted, so readiness answers by who is asking, as admission would; the sponsor, a member and no one at all are told
// the engine is paused, and nothing about the agent past "listed" is read for them.
test('roles: canary admits only an admin asking; the sponsor, a member, a stranger and no one stop at available', async () => {
  const w = world({ engine: 'canary' });
  try {
    w.agent(73, 'ceo');
    const admin = await agentReadiness(w.env, P, uid(73), { module: MODULE, by: ADMIN });
    assert.equal(admin.ready, true, JSON.stringify(admin.stopped));
    for (const by of [SPONSOR, MEMBER, STRANGER, null]) {
      const r = await agentReadiness(w.env, P, uid(73), { module: MODULE, by });
      assert.equal(r.ready, false, `by ${by}`);
      assert.equal(r.stopped?.step, 'available');
      assert.equal(r.stopped?.code, 'engine_paused');
      assert.deepEqual([r.steps.permitted, r.steps.configured, r.steps.running], [null, null, null]);
    }
  } finally { w.close(); }
});
