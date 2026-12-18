/**
 * #10406 (D10406) — the "How agents are doing" board counts the whole window,
 * or says it could not.
 *
 *  · at 4,999, 5,000, 5,001 and 6,000 proposals in the window, split over two
 *    roles so the newest rows favour one, every count and rate equals the
 *    seeded truth; past the median read's cap the role it cut says its median
 *    is unavailable (never a sample's, never 0) and `coverage.proposals` is
 *    `complete: false` with observed and total;
 *  · at the same four counts of runs, refusals, expiries and charges are exact
 *    and `coverage.runs` is complete;
 *  · cost per accepted is labelled as two populations, withheld with reason
 *    `incomplete` while a population is cut, withheld on an unknown charge;
 *  · hidden projects stay out of every aggregate; the route sends `coverage`.
 *
 * Every row is made up.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/agent_evaluation_coverage.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { removeMigratedDatabases } from './_storage_schema.ts';
import { AGENT, COMPANY, PROJECT, SPONSOR, world, type World } from './_agent_engine_fixture.ts';
import { MEDIAN_ROWS_MAX, evaluateScope, medianHours, rateRole, sqlTime } from '../src/services/agents/evaluation.ts';
import engineRoutes, { __setEngineRouteDeps } from '../src/routes/agent_engine.ts';

test.after(() => removeMigratedDatabases());

const NOW = new Date('2030-03-20T12:00:00Z');
const SCOPE = { kind: 'project' as const, id: PROJECT, name: 'Kestrel', founder_id: 100, company_id: 1 };
const CTO = 51;
const STATUSES = ['accepted', 'edited', 'discarded', 'accepted', 'proposed', 'withdrawn', 'discarded'];
const DECIDED = ['accepted', 'edited', 'discarded', 'accepted'];
type P = { status: string; created_at: string; decided_at: string | null };

/** `n` proposals by `agent`, oldest first, made from 2030-03-01 one minute apart; returns what was written. */
function proposals(w: World, agent: number, n: number, from: number, extra: { task?: number; decided?: boolean } = {}): P[] {
  const ins = w.db.prepare(`INSERT INTO ai_rail_proposals (uid, user_id, rail_page, rail_option, kind, payload_json, status, decided_at, created_at, agent_id, task_id)
    VALUES (?, ?, 'Founder · Build', 'draft:build/plan', 'draft', '{}', ?, ?, ?, ?, ?)`);
  const out: P[] = [];
  w.db.exec('BEGIN');
  for (let i = 0; i < n; i += 1) {
    const k = from + i;
    const status = extra.decided ? DECIDED[k % DECIDED.length] : STATUSES[k % STATUSES.length];
    const made = Date.parse('2030-03-01T00:00:00Z') + k * 60_000;
    const decided = ['accepted', 'edited', 'discarded'].includes(status) ? sqlTime(new Date(made + ((k % 11) + 1) * 1_800_000)) : null;
    const row = { status, created_at: sqlTime(new Date(made)), decided_at: decided };
    ins.run(`p-${agent}-${k}`, SPONSOR, status, decided, row.created_at, agent, extra.task ?? null);
    out.push(row);
  }
  w.db.exec('COMMIT');
  return out;
}

type R = { status: string; refusal: string | null; usage_log_id: number | null; log_id: number | null; charged: number | null };
/** `n` runs by `agent` on `task`, charges 1..9 micro-USD, every fifth refused; returns what was written. */
function runs(w: World, agent: number, task: number, n: number, extra: { context?: number; unknownAt?: number } = {}): R[] {
  const log = w.db.prepare(`INSERT INTO ai_usage_logs (user_id, task, model, est_cost_usd, created_at, charged_microusd, agent_id) VALUES (?, 'agent', 'm', 0, ?, ?, ?)`);
  const ins = w.db.prepare(`INSERT INTO agent_task_runs (uid, agent_id, task_id, attempt, status, usage_log_id, refusal, created_at, context_project_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const out: R[] = [];
  w.db.exec('BEGIN');
  for (let i = 0; i < n; i += 1) {
    const at = sqlTime(new Date(Date.parse('2030-03-02T00:00:00Z') + i * 60_000));
    const refusal = i % 5 === 0 ? (i % 10 === 0 ? 'decision_expired' : 'daily_limit') : null;
    const charged = i === extra.unknownAt ? null : (i % 9) + 1;
    const id = Number(log.run(SPONSOR, at, charged, agent).lastInsertRowid);
    ins.run(`r-${agent}-${task}-${i}`, agent, task, i + 1, refusal ? 'refused' : 'done', id, refusal, at, extra.context ?? null);
    out.push({ status: refusal ? 'refused' : 'done', refusal, usage_log_id: id, log_id: id, charged });
  }
  w.db.exec('COMMIT');
  return out;
}

const COUNTED = ['decided', 'rated', 'note', 'acceptance', 'edit', 'discard', 'open_past_3d', 'expired', 'refused'] as const;
const pick = (r: any) => Object.fromEntries(COUNTED.map((k) => [k, r[k]]));

for (const n of [4999, 5000, 5001, 6000]) {
  test(`${n} proposals over two roles: exact counts, and a median only where every decision was read`, async () => {
    // Mutation checked: the old `ORDER BY p.id DESC LIMIT 5000` read in place of the aggregates, with no flag →
    // the 5,001 and 6,000 cases count fewer decisions than were seeded and still say complete.
    const w = world();
    try {
      w.agent(AGENT); w.agent(CTO, 'cto');
      // The older rows are the CTO's, so the newest-first median read reaches the CEO's first.
      // Every one decided, so the 5,000 cap on the median read is crossed exactly where the counts cross it.
      const cto = proposals(w, CTO, 2000, 0, { decided: true });
      const ceo = proposals(w, AGENT, n - 2000, 2000, { decided: true });
      const board = await evaluateScope(w.env, SCOPE, 30, NOW);
      const timed = (p: P[]) => p.filter((x) => x.decided_at).length;
      const cut = timed(cto) + timed(ceo) > MEDIAN_ROWS_MAX;
      for (const [role, rows] of [['ceo', ceo], ['cto', cto]] as const) {
        const got = board.roles.find((r) => r.role_key === role)!;
        const truth = rateRole(role, rows, [], NOW);
        assert.deepEqual(pick(got), pick(truth), `${role}: counts and rates equal the seeded truth at ${n}`);
      }
      const ceoRow = board.roles.find((r) => r.role_key === 'ceo')!;
      const ctoRow = board.roles.find((r) => r.role_key === 'cto')!;
      assert.equal(ceoRow.median_decision_h, medianHours(ceo), 'the newest role was read in full: its median is exact');
      assert.equal(board.coverage.proposals.total, n);
      assert.deepEqual(board.coverage.runs, { complete: true, observed: 0, total: 0 });
      if (!cut) {
        assert.equal(ctoRow.median_decision_h, medianHours(cto));
        assert.deepEqual(board.coverage.proposals, { complete: true, observed: n, total: n });
      } else {
        const missed = timed(cto) + timed(ceo) - MEDIAN_ROWS_MAX;
        assert.deepEqual(ctoRow.median_decision_h, { available: false, reason: 'row_cap_reached' }, 'never a median of a sample');
        assert.deepEqual(board.coverage.proposals, { complete: false, observed: n - missed, total: n });
        for (const r of board.roles) assert.deepEqual(r.cost_per_accepted, { available: false, reason: 'incomplete' }, 'no cost from a cut population');
      }
      const wire = JSON.stringify(board);
      assert.doesNotMatch(wire, /"median_decision_h":0[,}]/, 'an unavailable median is not 0');
      if (cut) assert.doesNotMatch(wire, /"value_microusd"/, 'no cost is sent from a cut population');
    } finally { w.close(); }
  });
}

for (const n of [4999, 5000, 5001, 6000]) {
  test(`${n} runs over two roles: refusals, expiries and charges are exact; cost is two populations`, async () => {
    // Mutation checked: summing only the newest 5,000 runs → the 5,001 and 6,000 cases' charges fall short.
    const w = world();
    try {
      w.agent(AGENT); w.agent(CTO, 'cto');
      w.task(300, AGENT); w.task(301, CTO);
      const ctoRuns = runs(w, CTO, 301, 1500);
      const ceoRuns = runs(w, AGENT, 300, n - 1500);
      const ceoP = proposals(w, AGENT, 70, 0);
      const ctoP = proposals(w, CTO, 70, 100);
      const board = await evaluateScope(w.env, SCOPE, 30, NOW);
      for (const [role, rows, p] of [['ceo', ceoRuns, ceoP], ['cto', ctoRuns, ctoP]] as const) {
        const got = board.roles.find((r) => r.role_key === role)!;
        const truth = rateRole(role, p, rows, NOW);
        assert.deepEqual(pick(got), pick(truth), `${role}: exact at ${n} runs`);
        assert.deepEqual(got.cost_per_accepted, truth.cost_per_accepted, `${role}: the window's charges over its accepted and edited`);
        assert.equal(got.cost_per_accepted.available, true);
      }
      assert.deepEqual(board.coverage.runs, { complete: true, observed: n, total: n });
      assert.equal(board.coverage.cost_per_accepted, 'window_run_charges_over_window_accepted_and_edited', 'labelled as two populations');
      assert.deepEqual(board.coverage.basis, { proposals: 'ai_rail_proposals.created_at', runs: 'agent_task_runs.created_at' });
      assert.equal(board.coverage.as_of, sqlTime(NOW));
    } finally { w.close(); }
  });
}

test('an unknown charge still withholds the cost; hidden projects stay out of every count', async () => {
  // Mutation checked: dropping the hidden-project predicate from the run aggregate → the CEO's charges and
  // refusals include the hidden project's runs.
  const w = world();
  try {
    const company = { kind: 'company' as const, id: COMPANY, name: 'Acme', founder_id: 100, company_id: COMPANY };
    w.agent(AGENT, 'ceo', { scope: 'company' }); w.agent(CTO, 'cto', { scope: 'company' });
    w.task(300, AGENT, { scope: 'company' }); w.task(301, CTO, { scope: 'company' }); w.task(302, AGENT, { scope: 'company', contextProject: PROJECT });
    const seen = runs(w, AGENT, 300, 40);
    runs(w, AGENT, 302, 30, { context: PROJECT });
    runs(w, CTO, 301, 20, { unknownAt: 3 });
    const ceoP = proposals(w, AGENT, 30, 0);
    proposals(w, AGENT, 25, 500, { task: 302 });
    proposals(w, CTO, 30, 100);
    const board = await evaluateScope(w.env, company, 30, NOW, [PROJECT]);
    const ceo = board.roles.find((r) => r.role_key === 'ceo')!;
    const truth = rateRole('ceo', ceoP, seen, NOW);
    assert.deepEqual([pick(ceo), ceo.cost_per_accepted], [pick(truth), truth.cost_per_accepted], 'the hidden project is not counted');
    assert.equal(board.coverage.proposals.total, 60, 'the hidden project’s 25 proposals are not in the total');
    assert.equal(board.coverage.runs.total, 60, 'nor its 30 runs');
    assert.deepEqual(board.roles.find((r) => r.role_key === 'cto')!.cost_per_accepted, { available: false }, 'one unknown charge withholds it');
    const open = await evaluateScope(w.env, company, 30, NOW);
    assert.deepEqual([open.coverage.proposals.total, open.coverage.runs.total], [85, 90], 'a reader who can open it counts it');
  } finally { w.close(); }
});

test('the route sends coverage beside days and roles', async () => {
  const w = world();
  try {
    w.agent(AGENT);
    __setEngineRouteDeps({ runtime: async () => w.runtime });
    const app = new Hono();
    app.route('/api/teams', engineRoutes);
    const jwt = await new SignJWT({ user_id: SPONSOR }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
      .sign(new TextEncoder().encode(w.env.JWT_SECRET));
    const r = await app.request(`/api/teams/project/${PROJECT}/evaluation?days=90`, { headers: { Authorization: `Bearer ${jwt}` } }, w.env);
    const body = await r.json() as any;
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(body.coverage).sort(), ['as_of', 'basis', 'cost_per_accepted', 'median_rows_max', 'proposals', 'runs', 'since']);
    assert.deepEqual(body.coverage.proposals, { complete: true, observed: 0, total: 0 });
  } finally { w.close(); }
});
