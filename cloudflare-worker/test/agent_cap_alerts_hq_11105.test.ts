// #11105: HQ hears when an agent reaches 80% and 100% of its monthly cap, once each a month, beside its team.
//
//   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
//     --test cloudflare-worker/test/agent_cap_alerts_hq_11105.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { ALERTS_PER_SWEEP, sweepAgentAlerts } from '../src/services/agents/alerts.ts';
import { sqlTime } from '../src/services/agents/evaluation.ts';
import { AGENT, SPONSOR, world, type World } from './_agent_engine_fixture.ts';
import { removeMigratedDatabases } from './_storage_schema.ts';

test.after(() => removeMigratedDatabases());
const NOW = new Date('2030-03-20T12:00:00Z');
const CAP = 5_000_000; // the helper's cap, in micro-USD

function spend(w: World, agentId: number, charged: number | null, at = '2030-03-05T10:00:00Z') {
  w.db.prepare(`INSERT INTO ai_usage_logs (user_id, task, model, est_cost_usd, created_at, charged_microusd, agent_id)
    VALUES (?, 'agent', 'm', 0, ?, ?, ?)`).run(SPONSOR, sqlTime(new Date(at)), charged, agentId);
}
function ears(o: { team?: () => void; hq?: () => number } = {}) {
  const team: string[] = [], hq: any[] = [];
  return {
    team, hq,
    deps: {
      tellTeam: async (_e: any, a: any, n: any) => { o.team?.(); team.push(`${n.type}:${a.id}`); },
      tellHq: async (_e: any, n: any) => { const told = o.hq ? o.hq() : 1; if (told) hq.push(n); return told; },
    } as any,
  };
}

test('80% and 100% each tell HQ once a month, with the name, the threshold and the page, and no amount', async () => {
  const w = world();
  try {
    w.agent(AGENT);
    spend(w, AGENT, CAP * 0.8 - 1);
    const e = ears();
    await sweepAgentAlerts(w.env, NOW, e.deps);
    assert.deepEqual([e.team, e.hq], [[], []], 'one micro-dollar under 80% tells nobody');
    spend(w, AGENT, 1);
    await sweepAgentAlerts(w.env, NOW, e.deps);
    await sweepAgentAlerts(w.env, NOW, e.deps);
    assert.deepEqual(e.hq.map((n) => [n.type, n.link]), [['agents_cap_near', '/hq/ai-agents/operations']]);
    spend(w, AGENT, CAP * 0.2);
    await sweepAgentAlerts(w.env, NOW, e.deps);
    await sweepAgentAlerts(w.env, NOW, e.deps);
    assert.deepEqual(e.hq.map((n) => n.type), ['agents_cap_near', 'agents_cap_reached']);
    assert.deepEqual(e.team, [`agent_cap_near:${AGENT}`, `agent_cap_reached:${AGENT}`], 'the team hears what it did before');
    assert.match(e.hq[0].body, /80%/);
    for (const n of e.hq) assert.doesNotMatch(`${n.title} ${n.body}`, /@|\$|5,?000,?000|4,?000,?000/);
    spend(w, AGENT, CAP * 0.9, '2030-04-02T10:00:00Z');
    await sweepAgentAlerts(w.env, new Date('2030-04-03T12:00:00Z'), e.deps);
    assert.equal(e.hq.length, 3, 'a new month is a new window');
  } finally { w.close(); }
});

test('a spend with an unrecorded charge tells nobody, however large the rest', async () => {
  const w = world();
  try {
    w.agent(AGENT);
    spend(w, AGENT, CAP * 3);
    spend(w, AGENT, null);
    const e = ears();
    const out = await sweepAgentAlerts(w.env, NOW, e.deps);
    assert.deepEqual([out.cap_80, out.cap_100, e.team, e.hq], [0, 0, [], []]);
  } finally { w.close(); }
});

test('the team failing does not stop HQ, HQ failing does not stop the team, and HQ is tried again', async () => {
  const w = world();
  try {
    w.agent(AGENT);
    spend(w, AGENT, CAP * 0.85);
    const teamDown = ears({ team: () => { throw new Error('inbox'); } });
    await sweepAgentAlerts(w.env, NOW, teamDown.deps);
    assert.equal(teamDown.hq.length, 1);
    w.agent(51, 'cto');
    spend(w, 51, CAP * 0.85);
    for (const hq of [() => { throw new Error('inbox'); }, () => 0]) {
      const e = ears({ hq });
      await sweepAgentAlerts(w.env, NOW, e.deps);
      assert.equal(e.hq.length, 0);
      if (e.team.length) assert.deepEqual(e.team, ['agent_cap_near:51']);
    }
    const back = ears();
    await sweepAgentAlerts(w.env, NOW, back.deps);
    assert.deepEqual([back.team, back.hq.length], [[], 1], 'HQ hears it on the next sweep; the team is not told twice');
  } finally { w.close(); }
});

test('an agent after more than one page of others is still reached, over as many sweeps as it takes', async () => {
  const w = world();
  try {
    const total = ALERTS_PER_SWEEP + 5;
    for (let i = 0; i < total; i++) {
      // A team holds one live agent per role, so each agent gets a project of its own.
      w.db.prepare("INSERT INTO projects (id, uid, name, founder_id) VALUES (?, ?, 'Pilot', 100)").run(5000 + i, `cap-p${i}`);
      w.agent(1000 + i, 'cto');
      w.db.prepare('UPDATE team_agents SET project_id = ? WHERE id = ?').run(5000 + i, 1000 + i);
      spend(w, 1000 + i, CAP * 0.85);
    }
    const e = ears();
    for (let i = 0; i < 4; i++) {
      const before = e.team.length + e.hq.length;
      await sweepAgentAlerts(w.env, NOW, e.deps);
      assert.ok(e.team.length + e.hq.length - before <= ALERTS_PER_SWEEP + 1, 'one sweep stays bounded');
    }
    assert.deepEqual([e.team.length, e.hq.length], [total, total]);
    assert.ok(e.team.includes(`agent_cap_near:${1000 + total - 1}`));
  } finally { w.close(); }
});

test('HQ hears once with KV down on every sweep, and once from sweeps that run at the same moment', async () => {
  const w = world();
  try {
    w.agent(AGENT);
    spend(w, AGENT, CAP);
    const down = async () => { throw new Error('kv'); };
    const env = { ...w.env, RATE_LIMITS: { get: down, put: down, delete: down } } as any;
    const e = ears();
    await Promise.all([1, 2, 3, 4].map(() => sweepAgentAlerts(env, NOW, e.deps)));
    await sweepAgentAlerts(env, NOW, e.deps);
    assert.deepEqual(e.hq.map((n) => n.type).sort(), ['agents_cap_near', 'agents_cap_reached']);
    const rows = w.db.prepare('SELECT agent_id, threshold, month FROM agent_cap_hq_notices ORDER BY threshold').all().map((r: any) => ({ ...r }));
    assert.deepEqual(rows, [{ agent_id: AGENT, threshold: 80, month: '2030-03' }, { agent_id: AGENT, threshold: 100, month: '2030-03' }]);
    assert.throws(() => w.db.exec(`INSERT INTO agent_cap_hq_notices (agent_id, threshold, month) VALUES (${AGENT}, 90, '2030-03')`), /CHECK/);
  } finally { w.close(); }
});

test('a receipt that cannot be written tells HQ nothing and leaves the team alone', async () => {
  const w = world();
  try {
    w.agent(AGENT);
    spend(w, AGENT, CAP * 0.85);
    w.db.exec('DROP TABLE agent_cap_hq_notices');
    const e = ears();
    await sweepAgentAlerts(w.env, NOW, e.deps);
    assert.deepEqual([e.team, e.hq], [[`agent_cap_near:${AGENT}`], []]);
  } finally { w.close(); }
});

test('a failed 100% notice is tried again without repeating the 80% one', async () => {
  const w = world();
  try {
    w.agent(AGENT);
    spend(w, AGENT, CAP * 0.85);
    const first = ears();
    await sweepAgentAlerts(w.env, NOW, first.deps);
    spend(w, AGENT, CAP * 0.2);
    await sweepAgentAlerts(w.env, NOW, ears({ hq: () => 0 }).deps);
    const back = ears();
    await sweepAgentAlerts(w.env, NOW, back.deps);
    assert.deepEqual([first.hq.map((n) => n.type), back.hq.map((n) => n.type)], [['agents_cap_near'], ['agents_cap_reached']]);
  } finally { w.close(); }
});
