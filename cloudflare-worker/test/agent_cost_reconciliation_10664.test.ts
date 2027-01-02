/**
 * #10664 part 2 (D10664-p2) — the cost reconciliation read and the dated rate table, over the real migrated schema and
 * through the mounted router. Every row, model and rate is made up.
 *
 *  · a rate that changes at month end prices each row once, at the rate of its own second, and an old period keeps its
 *    figure when a later revision is recorded;
 *  · a missing rate, or usage that was not recorded, withholds the cost per accepted result and says why;
 *  · charge, provider cost and people's time stay apart; what no table holds reads "not recorded", never 0;
 *  · a failed run as the engine leaves it (no cost row named), an erased run and a failed call withhold the figure;
 *  · the table refuses a stale, concurrent, backdated or overlapping revision, and any update or delete, and lets a gap
 *    be filled and a revision that has not started be superseded;
 *  · Super Admin only, one owner a read, nothing written.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/agent_cost_reconciliation_10664.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';
import { d1Over } from './_d1_sqlite.mjs';
import reconciliation, { mount } from '../src/routes/admin_agent_cost_reconciliation.ts';
import { MAX_ROWS, priceRow, rateAt, type PricedUsageRow, type RateRevision } from '../src/services/agents/costReconciliation.ts';
import { recordUsage } from '../src/services/aiRouter.ts';
import { parseChat } from '../src/services/ai/shapes.ts';
import { eraseAgentData } from '../src/services/agents/memory.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';

test.after(() => removeMigratedDatabases());

const JWT_SECRET = 'synthetic-10664-only-not-a-real-credential'.repeat(2);
const SUPER = 1, FOUNDER = 2, PLAIN_ADMIN = 3;
const PROJECT = 20, OTHER_PROJECT = 21, COMPANY = 30, AGENT = 100, OTHER_AGENT = 101;
const MODEL = 'synthetic/model';
const PATH = '/api/admin/ai-agents/cost-reconciliation';
const NOVEMBER = `scope=project&id=${PROJECT}&from=2026-11-01&to=2026-11-30&cutoff=2026-12-15T00:00:00Z`;

type Db = ReturnType<typeof migratedDatabase>;
type Rate = [unit: string, revision: number, micro: number, from: string, to: string | null, per?: number];
/** One made-up micro-dollar rate per token, times `micro`. */
function addRate(db: Db, [unit, revision, micro, from, to, per = 1]: Rate, verb = 'INSERT') {
  db.prepare(`${verb} INTO agent_cost_rates (component, subject, unit, revision, price_microusd, per_units, effective_from, effective_to, source, reviewed_by_user_id, reviewed_at)
    VALUES ('inference', ?, ?, ?, ?, ?, ?, ?, 'synthetic', ?, '2026-10-01 00:00:00')`).run(MODEL, unit, revision, micro, per, from, to, SUPER);
}
const IN_1: Rate = ['tokens_in', 1, 1, '2026-10-01 00:00:00', '2026-12-01 00:00:00'];
const IN_2: Rate = ['tokens_in', 2, 2, '2026-12-01 00:00:00', null];
const OUT_1: Rate = ['tokens_out', 1, 3, '2026-10-01 00:00:00', null];

function usage(db: Db, id: number, at: string, tIn: number, tOut: number, over: Record<string, unknown> = {}) {
  const r = { agent_id: AGENT, guard_for: null, charged: 100, est: 0.5, cached: 0, refusal: null, units: { tokens_in: tIn, tokens_out: tOut }, reported: 1, ...over } as any;
  db.prepare(`INSERT INTO ai_usage_logs (id, user_id, task, model, prompt_tokens, completion_tokens, est_cost_usd, charged_microusd, cached, refusal, agent_id, guard_for, units_json, tokens_reported, created_at)
    VALUES (?, ?, 'agent_run', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, FOUNDER, MODEL, tIn, tOut, r.est, r.charged, r.cached, r.refusal, r.agent_id, r.guard_for, r.units && JSON.stringify(r.units), r.reported, at);
}
function task(db: Db, id: number, at: string, project = PROJECT) {
  db.prepare("INSERT INTO scope_tasks (id, uid, scope_kind, project_id, title, created_at) VALUES (?, ?, 'project', ?, 'Synthetic secret title', ?)").run(id, `task-${id}`, project, at);
}
function run(db: Db, id: number, taskId: number, attempt: number, status: string, usageId: number | null, at: string, agent = AGENT) {
  db.prepare('INSERT INTO agent_task_runs (id, uid, agent_id, task_id, attempt, status, usage_log_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, `run-${id}`, agent, taskId, attempt, status, usageId, at);
}
function proposal(db: Db, runId: number, taskId: number, status: string, decidedAt: string | null, at: string) {
  db.prepare(`INSERT INTO ai_rail_proposals (uid, user_id, rail_page, rail_option, kind, payload_json, status, agent_id, task_id, run_key, decided_at, created_at)
    VALUES (?, ?, 'team', 'draft', 'draft', '{}', ?, ?, ?, ?, ?, ?)`).run(`prop-${runId}`, FOUNDER, status, AGENT, taskId, `agent:run-${runId}`, decidedAt, at);
}

/**
 * Three November tasks. The failed run here names its cost row, which the engine never writes: the case with none is its
 * own test below. Task 1 ran in the last second of November (1000 in, 100 out) with one guard check (10 in) that
 * names no agent. Task 2 failed in November (200, 10) and was retried in the first second of December (1000, 100).
 * Task 3 ran on 2 December (500, 0) and was discarded.
 */
function world(rates: Rate[] = [IN_1, IN_2, OUT_1]) {
  const db = migratedDatabase();
  const user = db.prepare('INSERT INTO users (id, email, name, role, is_active) VALUES (?, ?, ?, ?, 1)');
  user.run(SUPER, 'synthetic-super@example.invalid', 'Super', 'admin');
  user.run(FOUNDER, 'synthetic-founder@example.invalid', 'Founder', 'founder');
  user.run(PLAIN_ADMIN, 'synthetic-admin@example.invalid', 'Admin', 'admin');
  db.prepare('INSERT INTO super_admins (user_id) VALUES (?)').run(SUPER);
  db.exec(`INSERT INTO projects (id, name) VALUES (${PROJECT}, 'Synthetic A'), (${OTHER_PROJECT}, 'Synthetic B')`);
  const agent = db.prepare(`INSERT INTO team_agents (id, uid, scope_kind, project_id, role_key, model_id, sponsor_user_id, monthly_cap_microusd, status, created_by)
    VALUES (?, ?, 'project', ?, 'finance', ?, ?, 5000000, 'active', ?)`);
  agent.run(AGENT, 'agent-a', PROJECT, MODEL, FOUNDER, FOUNDER);
  agent.run(OTHER_AGENT, 'agent-b', OTHER_PROJECT, MODEL, FOUNDER, FOUNDER);
  for (const r of rates) addRate(db, r);
  task(db, 1, '2026-11-10 09:00:00'); task(db, 2, '2026-11-30 12:00:00'); task(db, 3, '2026-11-30 23:59:59');
  usage(db, 11, '2026-11-30 23:59:59', 1000, 100);
  usage(db, 12, '2026-11-30 23:59:59', 10, 0, { agent_id: null, guard_for: 11 });
  usage(db, 21, '2026-11-30 13:00:00', 200, 10);
  usage(db, 22, '2026-12-01 00:00:00', 1000, 100);
  usage(db, 31, '2026-12-02 08:00:00', 500, 0);
  run(db, 11, 1, 1, 'done', 11, '2026-11-30 23:59:00'); proposal(db, 11, 1, 'accepted', '2026-12-03 10:00:00', '2026-12-01 00:00:00');
  run(db, 21, 2, 1, 'failed', 21, '2026-11-30 12:59:00');
  run(db, 22, 2, 2, 'done', 22, '2026-11-30 23:59:30'); proposal(db, 22, 2, 'edited', '2026-12-04 10:00:00', '2026-12-01 00:00:05');
  run(db, 31, 3, 1, 'done', 31, '2026-12-02 07:59:00'); proposal(db, 31, 3, 'discarded', '2026-12-05 10:00:00', '2026-12-02 08:00:05');
  const env: any = { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development' };
  const app = new Hono<any>().route(PATH, reconciliation);
  app.onError((err, c) => c.json({ detail: err.message }, (AUTH_ERROR_STATUSES[err.message] || 500) as any));
  const get = async (query = NOVEMBER, who: number | null = SUPER) => {
    const token = who && await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
    const res = await app.request(`https://axal.vc${PATH}?${query}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} }, env);
    const text = await res.text();
    return { status: res.status, body: JSON.parse(text), text };
  };
  return { db, env, get };
}
async function ok(w: ReturnType<typeof world>, query?: string) {
  const r = await w.get(query);
  assert.equal(r.status, 200, r.text);
  return r.body;
}
const cost = (total: number, per: number) => ({ available: true, per_accepted_microusd: per, total_microusd: total });
const off = (reason: string) => ({ available: false, reason });

test('a rate that changes at month end prices each row once, at the rate of its own second', async () => {
  const w = world();
  const b = await ok(w);
  assert.deepEqual([b.cohort, b.accepted_results, b.attempts], [
    { created_from: '2026-11-01 00:00:00', created_before: '2026-12-01 00:00:00', tasks: 3 }, 2, { total: 4, first: 3, retries: 1, history_erased: 0 }]);
  // November: 1000 + 3×100 + 10 + 200 + 3×10. December: 2×1000 + 3×100 + 2×500.
  assert.deepEqual(b.provider_cost.inference.whole_cohort, cost(1540 + 3300, 2420));
  assert.deepEqual(b.provider_cost.inference.accepted_only, cost(1540 + 2300, 1920), 'a failed attempt that names its cost row stays; the discarded task does not');
  assert.deepEqual(b.provider_cost.inference.rows, { rows: 5, priced: 5, no_charge: 0, rate_missing: 0, usage_not_recorded: 0, partial: false, priced_microusd: 4840 });
  assert.deepEqual(b.provider_cost.inference.rate_revisions.map((r: any) => [r.unit, r.revision, r.rows]), [['tokens_in', 1, 3], ['tokens_in', 2, 2], ['tokens_out', 1, 3]]);
  assert.deepEqual(b.provider_cost.inference.missing_rates, []);
  assert.deepEqual([b.customer_charge.whole_cohort, b.customer_charge.accepted_only], [cost(500, 250), cost(400, 200)], 'the charge is its own figure');
  // A later revision changes nothing already read.
  addRate(w.db, ['tokens_in', 3, 9, '2095-01-01 00:00:00', null]);
  assert.deepEqual((await ok(w)).provider_cost, b.provider_cost);
});

test('a missing rate withholds the ratio, says why, and carries no old rate forward', async () => {
  const w = world([IN_1, OUT_1]);
  const b = await ok(w);
  const i = b.provider_cost.inference;
  assert.deepEqual([i.whole_cohort, i.accepted_only], [off('rate_missing'), off('rate_missing')]);
  assert.deepEqual(i.rows, { rows: 5, priced: 3, no_charge: 0, rate_missing: 2, usage_not_recorded: 0, partial: true, priced_microusd: 1540 });
  assert.deepEqual(i.missing_rates, [{ model: MODEL, unit: 'tokens_in', rows: 2, first_used_at: '2026-12-01 00:00:00', last_used_at: '2026-12-02 08:00:00' }]);
  assert.equal(b.customer_charge.whole_cohort.available, true, 'the charge needs no rate');
  assert.deepEqual(i.stored_estimate.whole_cohort, { available: true, total_microusd: 2_500_000 }, 'the router\'s estimate is a total with no ratio');
  // Only the discarded task lacks a rate: the accepted tasks' figure stands.
  const part = world([IN_1, ['tokens_in', 2, 2, '2026-12-01 00:00:00', '2026-12-02 00:00:00'], OUT_1]);
  const p = (await ok(part)).provider_cost.inference;
  assert.deepEqual([p.whole_cohort, p.accepted_only], [off('rate_missing'), cost(3840, 1920)]);
  // The gap is filled later: it had no figure to change.
  addRate(part.db, ['tokens_in', 3, 2, '2026-12-02 00:00:00', null]);
  assert.deepEqual((await ok(part)).provider_cost.inference.whole_cohort, cost(4840, 2420));
});

test('as shipped the table holds no rate, so no provider figure is given and none reads 0', async () => {
  const w = world([]);
  assert.equal((w.db.prepare('SELECT COUNT(*) AS n FROM agent_cost_rates').get() as any).n, 0);
  const i = (await ok(w)).provider_cost.inference;
  assert.deepEqual([i.whole_cohort, i.rows.priced_microusd, i.rows.rate_missing], [off('rate_missing'), null, 5]);
});

test('what no table holds is not recorded, with a reason and no number', async () => {
  const b = await ok(world());
  assert.deepEqual(b.review_minutes, { recorded: false, reason: 'review_minutes_not_recorded' });
  assert.deepEqual([b.billed_use, b.difference], [{ recorded: false, reason: 'billed_use_not_recorded' }, { recorded: false, reason: 'billed_use_not_recorded' }]);
  assert.deepEqual(b.provider_cost.all_components, off('component_usage_not_recorded'), 'inference alone is never called the whole cost');
  assert.deepEqual(b.provider_cost.other_components.map((c: any) => [c.component, c.recorded, c.reason]),
    ['worker_compute', 'd1', 'r2', 'coordination', 'messaging', 'authorized_tools'].map((c) => [c, false, 'component_usage_not_recorded']));
});

test('usage that was not recorded withholds the figure under its own reason', async () => {
  const w = world();
  w.db.exec('UPDATE ai_usage_logs SET tokens_reported = 0 WHERE id = 31');
  const i = (await ok(w)).provider_cost.inference;
  assert.deepEqual([i.whole_cohort, i.accepted_only, i.rows.usage_not_recorded], [off('usage_not_recorded'), cost(3840, 1920), 1]);
  // cohortCost's own reasons come through unchanged.
  w.db.exec('UPDATE agent_task_runs SET usage_log_id = 999 WHERE id = 31');
  assert.deepEqual((await ok(w)).provider_cost.inference.whole_cohort, off('cost_row_missing'));
});

test('the cutoff: a later acceptance has not happened yet; no accepted result means no ratio', async () => {
  const w = world();
  const b = await ok(w, NOVEMBER.replace('2026-12-15T00:00:00Z', '2026-12-04T10:00:00Z'));
  assert.deepEqual([b.accepted_results, b.accepted_after_cutoff], [1, 1], 'a decision at the cutoff itself is after it');
  assert.deepEqual(b.provider_cost.inference.whole_cohort, cost(4840, 4840));
  const none = await ok(w, NOVEMBER.replace('2026-12-15T00:00:00Z', '2026-12-03T00:00:00Z'));
  assert.deepEqual([none.accepted_results, none.provider_cost.inference.whole_cohort, none.customer_charge.whole_cohort], [0, off('no_accepted_outcome'), off('no_accepted_outcome')]);
  assert.equal(none.provider_cost.inference.rows.priced_microusd, 4840, 'what was spent is still shown');
  // The window: December holds no task, and its two rows belong to November's tasks, not to nobody.
  const december = await ok(w, NOVEMBER.replace('2026-11-01', '2026-12-01').replace('2026-11-30', '2026-12-14'));
  assert.deepEqual([december.cohort.tasks, december.unallocated.rows], [0, 0]);
  assert.equal((await ok(w, NOVEMBER.replace('2026-11-30', '2026-11-29'))).cohort.tasks, 1, 'the two tasks of the 30th are past the last day');
});

test('a cost row tied to no task is unallocated: counted and priced apart, in no figure', async () => {
  const w = world();
  usage(w.db, 90, '2026-12-05 00:00:00', 7, 0);
  usage(w.db, 91, '2026-10-05 00:00:00', 7, 0);
  const b = await ok(w);
  assert.deepEqual([b.unallocated.rows, b.unallocated.priced_microusd], [1, 14], 'the October row is before the window');
  assert.deepEqual(b.provider_cost.inference.whole_cohort, cost(4840, 2420));
});

test('one owner a read: another project\'s rows never enter, and a mixed record is refused with no figure', async () => {
  const w = world();
  task(w.db, 9, '2026-11-12 00:00:00', OTHER_PROJECT);
  usage(w.db, 95, '2026-11-12 00:00:00', 777, 0, { agent_id: OTHER_AGENT });
  run(w.db, 95, 9, 1, 'done', 95, '2026-11-12 00:00:00', OTHER_AGENT);
  assert.deepEqual((await ok(w)).provider_cost.inference.whole_cohort, cost(4840, 2420));
  const other = await ok(w, NOVEMBER.replace(`id=${PROJECT}`, `id=${OTHER_PROJECT}`));
  assert.deepEqual([other.cohort.tasks, other.provider_cost.inference.rows.priced_microusd], [1, 777]);
  // Another scope's agent ran this scope's task.
  run(w.db, 96, 3, 2, 'done', null, '2026-12-02 09:00:00', OTHER_AGENT);
  const mixed = await w.get();
  assert.deepEqual([mixed.status, mixed.body.error, mixed.body.record_kind, 'provider_cost' in mixed.body], [409, 'mixed_scope', 'run', false]);
  // HQ's evaluation spend is not a customer task's.
  for (const table of ['agent_skill_eval_results', 'agent_skill_version_evals']) {
    const e = world();
    e.db.exec(table === 'agent_skill_eval_results'
      ? `INSERT INTO agent_skill_eval_results (case_id, skill_id, draft_hash, model_id, result, usage_log_id, run_by) VALUES (1, 1, '${'a'.repeat(64)}', 'm', 'pass', 31, 1)`
      : "INSERT INTO agent_skill_version_evals (skill_id, version, case_key, case_name, model_id, result, usage_log_id, run_by) VALUES (1, 1, 'k', 'n', 'm', 'pass', 31, 1)");
    assert.equal((await e.get()).body.error, 'mixed_scope', table);
  }
});

test('a failed run as the engine leaves it names no cost row, so charge and provider cost are withheld', async () => {
  const w = world();
  // `loop.ts` passes the usage row to `markRun` only when the run succeeded, and a failed run writes no proposal.
  w.db.exec('UPDATE agent_task_runs SET usage_log_id = NULL WHERE id = 21');
  const b = await ok(w);
  const i = b.provider_cost.inference;
  for (const c of [i.whole_cohort, i.accepted_only, b.customer_charge.whole_cohort, b.customer_charge.accepted_only, i.stored_estimate.whole_cohort]) assert.deepEqual(c, off('cost_row_missing'));
  assert.deepEqual([b.attempts.total, b.coverage.whole_cohort.cost_row_missing], [4, 1]);
  assert.deepEqual([b.unallocated.rows, b.unallocated.priced_microusd, i.rows.rows], [1, 230, 4], 'its cost row is unallocated');
});

test('an answered engine run records its tokens unsplit, so no rate gives a figure', async () => {
  for (const rates of [[], [IN_1, IN_2, OUT_1]]) {
    const w = world(rates);
    w.db.exec(`UPDATE ai_usage_logs SET units_json = '{"provider":"p","via":"ai_gateway","billing":"byok","slot":1,"alias":"a","usage_reported":true}' WHERE id IN (11, 21, 22, 31)`);
    const i = (await ok(w)).provider_cost.inference;
    // The guard check of run 11 is still priced by tokens; its missing rate is not the reason.
    assert.deepEqual([i.whole_cohort, i.rows.usage_not_recorded, i.rows.rate_missing], [off('usage_not_recorded'), 4, rates.length ? 0 : 1]);
  }
});

test('erased run history never turns a figure into a smaller one', async () => {
  const w = world();
  // As `agentRun.ts` writes it, a proposal names its cost row, so the accepted runs' rows stay tied after the erasure.
  w.db.exec("UPDATE ai_rail_proposals SET usage_log_id = CAST(substr(uid, 6) AS INTEGER)");
  assert.deepEqual((await ok(w)).provider_cost.inference.whole_cohort, cost(4840, 2420));
  await eraseAgentData(w.env, { scope: { kind: 'project', id: PROJECT } });
  assert.equal((w.db.prepare('SELECT COUNT(*) AS n FROM agent_task_runs').get() as any).n, 0);
  const b = await ok(w);
  const i = b.provider_cost.inference;
  for (const c of [i.whole_cohort, i.accepted_only, b.customer_charge.whole_cohort, i.stored_estimate.accepted_only]) assert.deepEqual(c, off('cost_row_missing'));
  assert.deepEqual(b.attempts, { total: 0, first: 0, retries: 0, history_erased: 3 });
  assert.deepEqual([b.coverage.whole_cohort.cost_row_missing, b.unallocated.rows], [3, 1]);
  // Only the discarded task's run is gone: the accepted tasks' figure stands.
  const part = world();
  part.db.exec("UPDATE ai_rail_proposals SET usage_log_id = 31 WHERE uid = 'prop-31'; DELETE FROM agent_task_runs WHERE id = 31");
  const p = await ok(part);
  assert.deepEqual([p.provider_cost.inference.whole_cohort, p.provider_cost.inference.accepted_only, p.attempts.history_erased], [off('cost_row_missing'), cost(3840, 1920), 1]);
  // A handoff's proposal is keyed `agent:ho-<run uid>`; that run is here.
  const handoff = world();
  handoff.db.exec("UPDATE ai_rail_proposals SET run_key = 'agent:ho-run-31' WHERE uid = 'prop-31'");
  assert.equal((await ok(handoff)).attempts.history_erased, 0);
});

/** One row through the router's own recorder; returns its id. */
async function recorded(w: ReturnType<typeof world>, tokens: [number, number], refusal: string | null, units: Record<string, unknown>, charged: number | null = 0) {
  const id = await recordUsage(w.env, { userId: FOUNDER, agentId: AGENT } as any, { task: 'agent_run', model: MODEL, latency_ms: 1, prompt_tokens: tokens[0], completion_tokens: tokens[1], est_cost_usd: 0, fallback_used: false, cached: false, safety_score: null } as any, refusal as any, { charged, units } as any);
  w.db.prepare("UPDATE ai_usage_logs SET created_at = '2026-12-05 00:00:00' WHERE id = ?").run(id);
  return id!;
}

test('a failed call the router recorded may have been billed, so it is not counted as free', async () => {
  const w = world();
  const id = await recorded(w, [0, 0], 'all_models_failed', { tokens_in: 0, tokens_out: 0 });
  const stray = (await ok(w)).unallocated;
  assert.deepEqual([stray.rows, stray.no_charge, stray.usage_not_recorded, stray.partial, stray.priced_microusd], [1, 0, 1, true, null]);
  run(w.db, 23, 2, 3, 'failed', id, '2026-12-01 00:00:10');
  const b = await ok(w);
  assert.deepEqual([b.provider_cost.inference.whole_cohort, b.provider_cost.inference.accepted_only], [off('usage_not_recorded'), off('usage_not_recorded')]);
  // An account's row says when it was not billed.
  const told = world();
  await recorded(told, [0, 0], 'all_models_failed', { provider: 'p', billed: 'no' });
  assert.deepEqual([(await ok(told)).unallocated.no_charge, (await ok(told)).unallocated.partial], [1, false]);
});

test('known limit: tokens the router estimated are recorded, and priced, as reported ones', async () => {
  const w = world();
  const { units } = parseChat({ response: 'x'.repeat(20) } as any, { kind: 'chat' } as any, [{ role: 'user', content: 'y'.repeat(400) }] as any);
  assert.deepEqual(units, { tokens_in: 100, tokens_out: 5 }, 'no usage in the answer: characters / 4');
  const id = await recorded(w, [units.tokens_in!, units.tokens_out!], null, units as any);
  assert.equal((w.db.prepare('SELECT tokens_reported AS n FROM ai_usage_logs WHERE id = ?').get(id) as any).n, 1);
  assert.equal((await ok(w)).unallocated.priced_microusd, 2 * 100 + 3 * 5);
});

const R = (o: Partial<RateRevision>): RateRevision => ({ subject: MODEL, unit: 'tokens_in', revision: 1, price_microusd: 1, per_units: 1, effective_from: '2026-10-01 00:00:00', effective_to: null, ...o });
const U = (o: Partial<PricedUsageRow>): PricedUsageRow => ({
  id: 1, charged_microusd: 0, est_cost_usd: 0.5, cached: 0, refusal: null, prompt_tokens: 100, completion_tokens: 0, reservation_uid: null,
  model: MODEL, used_at: '2026-11-01 00:00:00', units_json: '{"tokens_in":100,"tokens_out":0}', tokens_reported: 1, ...o,
});

test('one row: what is free, what is priced, and what the platform cannot say', () => {
  const at = (row: Partial<PricedUsageRow>, rates: RateRevision[] = [R({})]) => {
    const m = new Map<string, RateRevision[]>();
    for (const r of rates) m.set(`${r.subject}\n${r.unit}`, [...(m.get(`${r.subject}\n${r.unit}`) ?? []), r]);
    const p = priceRow(U(row), m);
    return p.state === 'priced' ? p.microusd : p.state === 'rate_missing' ? p.units.join() : p.state;
  };
  assert.equal(at({}), 100);
  assert.equal(at({ cached: 1 }, []), 'free', 'a cached answer needs no rate');
  assert.equal(at({ refusal: 'daily_limit', prompt_tokens: 0, units_json: null }, []), 'free', 'refused before a provider answered');
  for (const o of [
    { refusal: 'all_models_failed', prompt_tokens: 0, units_json: '{"billed":"maybe"}' }, { refusal: 'all_models_failed', prompt_tokens: 0, units_json: null },
    { refusal: 'misconfigured', prompt_tokens: 0, charged_microusd: null, units_json: '{"tokens_in":0}' }, { refusal: 'guard_blocked_output', prompt_tokens: 0, units_json: null },
    { refusal: 'guard_unavailable', prompt_tokens: 0, units_json: '{"guard":"output"}' }, { refusal: 'x', prompt_tokens: 0, units_json: '{' },
    { units_json: '{"provider":"p","billing":"byok","usage_reported":true}' }, { units_json: null }, { units_json: '{' }, { tokens_reported: 0 }, { prompt_tokens: 0 },
    { units_json: '{"tokens_in":100,"audio_minutes":2}' }, { units_json: '{"tokens_in":100,"tokens_cached":101}' }, { used_at: null },
  ]) assert.equal(at(o), 'usage_not_recorded', JSON.stringify(o));
  // Cached input is priced at its own rate, and never at the input rate when it has none.
  const split = { units_json: '{"tokens_in":100,"tokens_cached":40}' };
  assert.equal(at(split), 'tokens_cached');
  assert.equal(at(split, [R({ price_microusd: 10 }), R({ unit: 'tokens_cached', price_microusd: 1 })]), 640);
  // One exact sum, rounded once, half up: 100/8 is 12.5; two halves of 0.25 are 0.5.
  assert.equal(at({}, [R({ per_units: 8 })]), 13);
  assert.equal(at({ prompt_tokens: 1, completion_tokens: 1 }, [R({ per_units: 4 }), R({ unit: 'tokens_out', per_units: 4 })]), 1);
  assert.equal(at({}, [R({ price_microusd: 0 })]), 0, 'a reviewed price of nothing is recorded');
});

test('a reviewed price of nothing is a figure of 0, not a missing one', async () => {
  const free: Rate[] = [['tokens_in', 1, 0, '2026-10-01 00:00:00', null], ['tokens_out', 1, 0, '2026-10-01 00:00:00', null]];
  assert.deepEqual((await ok(world(free))).provider_cost.inference.whole_cohort, cost(0, 0));
});

test('the revision in force: its start is in, its end is out, and a gap falls back to nothing', () => {
  const a = R({ effective_to: '2026-11-01 00:00:00' }), b = R({ revision: 2, effective_from: '2026-12-01 00:00:00' }), c = R({ revision: 3, effective_from: '2027-01-01 00:00:00', effective_to: '2027-02-01 00:00:00' });
  const at = (t: string) => rateAt([c, a, b], t)?.revision ?? null;
  assert.deepEqual(['2026-09-30 23:59:59', '2026-10-01 00:00:00', '2026-10-31 23:59:59', '2026-11-01 00:00:00', '2026-12-01 00:00:00', '2026-12-31 23:59:59', '2027-01-01 00:00:00', '2027-02-01 00:00:00'].map(at),
    [null, 1, 1, null, 2, 2, 3, null]);
  const again = R({ revision: 4, effective_from: '2027-01-01 00:00:00' });
  assert.deepEqual([[c, again], [again, c]].map((l) => rateAt(l, '2027-02-01 00:00:00')?.revision), [4, 4], 'of two with one start, the later revision');
});

test('the rate table: a stale, concurrent, backdated or overlapping revision is refused, and nothing is rewritten', () => {
  const db = world([IN_1]).db;
  const refused = (r: Rate, why: RegExp, verb?: string) => assert.throws(() => addRate(db, r, verb), why, JSON.stringify(r));
  refused(['tokens_in', 3, 2, '2026-12-01 00:00:00', null], /not the next revision/);
  refused(['tokens_in', 2, 2, '2026-10-01 00:00:00', null], /a revision already started then/);
  refused(['tokens_in', 2, 2, '2026-11-30 23:59:59', null], /overlaps a revision with a stated end/);
  // Two writers both read revision 1 and write revision 2: the second is refused, even as a replace.
  addRate(db, IN_2);
  refused(['tokens_in', 2, 7, '2026-12-05 00:00:00', null], /not the next revision/);
  refused(['tokens_in', 2, 7, '2026-12-05 00:00:00', null], /not the next revision/, 'INSERT OR REPLACE');
  refused(['tokens_in', 1, 7, '2026-10-01 00:00:00', null], /not the next revision/, 'INSERT OR IGNORE');
  // Revision 2 is open and has priced every second since 1 December.
  refused(['tokens_in', 3, 7, '2026-12-05 00:00:00', null], /the open revision has priced that time/);
  addRate(db, ['tokens_in', 3, 7, '2095-01-01 00:00:00', null]);
  // Another unit has its own numbering.
  addRate(db, OUT_1);
  assert.throws(() => db.exec(`INSERT OR REPLACE INTO agent_cost_rates (id, component, unit, revision, price_microusd, per_units, effective_from, source, reviewed_by_user_id, reviewed_at)
    VALUES (1, 'd1', 'rows_read', 1, 1, 1, '2026-10-01 00:00:00', 's', 1, '2026-10-01 00:00:00')`), /already used/, 'a replace by id would take revision 1 away');
  assert.throws(() => db.exec('UPDATE agent_cost_rates SET price_microusd = 0'), /never changed/);
  assert.throws(() => db.exec('DELETE FROM agent_cost_rates'), /never deleted/);
  const rows = db.prepare("SELECT revision, price_microusd FROM agent_cost_rates WHERE unit = 'tokens_in' ORDER BY revision").all().map((r: any) => [r.revision, r.price_microusd]);
  assert.deepEqual(rows, [[1, 1], [2, 2], [3, 7]]);
});

test('the rate table: time no revision covers is filled later, between two revisions and before the first', async () => {
  const gap = world([['tokens_in', 1, 1, '2026-10-01 00:00:00', '2026-11-01 00:00:00'], ['tokens_in', 2, 2, '2026-12-01 00:00:00', null], OUT_1]);
  const refused = (r: Rate, why: RegExp) => assert.throws(() => addRate(gap.db, r), why, JSON.stringify(r));
  assert.deepEqual((await ok(gap)).provider_cost.inference.whole_cohort, off('rate_missing'));
  refused(['tokens_in', 3, 1, '2026-10-31 23:59:59', '2026-12-01 00:00:00'], /overlaps a revision with a stated end/);
  refused(['tokens_in', 3, 1, '2026-11-01 00:00:00', '2026-12-01 00:00:01'], /state an end no later than the next/);
  refused(['tokens_in', 3, 1, '2026-11-01 00:00:00', null], /state an end no later than the next/);
  addRate(gap.db, ['tokens_in', 3, 1, '2026-11-01 00:00:00', '2026-12-01 00:00:00']);
  assert.deepEqual((await ok(gap)).provider_cost.inference.whole_cohort, cost(4840, 2420), 'December keeps revision 2');
  refused(['tokens_in', 4, 9, '2026-11-15 00:00:00', '2026-12-01 00:00:00'], /overlaps a revision with a stated end/);
  // The first revision recorded starts in December: November is before it.
  const first = world([['tokens_in', 1, 2, '2026-12-01 00:00:00', null], OUT_1]);
  addRate(first.db, ['tokens_in', 2, 1, '2026-10-01 00:00:00', '2026-12-01 00:00:00']);
  assert.deepEqual((await ok(first)).provider_cost.inference.whole_cohort, cost(4840, 2420));
});

test('the rate table: a revision that has not started is superseded, so a mistyped start locks nothing', async () => {
  const w = world([['tokens_in', 1, 7, '2062-10-01 00:00:00', null], OUT_1]);
  assert.deepEqual((await ok(w)).provider_cost.inference.whole_cohort, off('rate_missing'));
  addRate(w.db, ['tokens_in', 2, 1, '2026-10-01 00:00:00', '2026-12-01 00:00:00']);
  addRate(w.db, ['tokens_in', 3, 2, '2026-12-01 00:00:00', null]);
  assert.deepEqual((await ok(w)).provider_cost.inference.whole_cohort, cost(4840, 2420));
  // Later changes still go in, and the mistyped one is replaced at its own start.
  addRate(w.db, ['tokens_in', 4, 3, '2050-01-01 00:00:00', null]);
  addRate(w.db, ['tokens_in', 5, 3, '2062-10-01 00:00:00', null]);
  const all = w.db.prepare("SELECT * FROM agent_cost_rates WHERE unit = 'tokens_in' ORDER BY revision").all() as unknown as RateRevision[];
  assert.deepEqual(['2026-11-30 23:59:59', '2026-12-01 00:00:00', '2055-01-01 00:00:00', '2070-01-01 00:00:00'].map((t) => rateAt(all, t)?.revision), [2, 3, 4, 5]);
  // What has elapsed under an open revision keeps its price, whatever starts later.
  assert.throws(() => addRate(w.db, ['tokens_in', 6, 9, '2026-12-02 00:00:00', '2026-12-03 00:00:00']), /the open revision has priced that time/);
  // Replaced at one start by a revision with an end: the later of the two is the one in force there.
  addRate(w.db, ['tokens_in', 6, 3, '2062-10-01 00:00:00', '2063-01-01 00:00:00']);
  assert.throws(() => addRate(w.db, ['tokens_in', 7, 3, '2062-12-01 00:00:00', null]), /overlaps a revision with a stated end/);
});

test('the rate table: a malformed rate is refused', () => {
  const db = world([]).db;
  const base = { component: 'inference', subject: MODEL, unit: 'tokens_in', revision: 1, price_microusd: 1, per_units: 1, effective_from: '2026-10-01 00:00:00', effective_to: null, source: 's', reviewed_by_user_id: 1, reviewed_at: '2026-10-01 00:00:00' };
  const put = (o: Record<string, unknown>) => { const v = { ...base, ...o }; const k = Object.keys(v); db.prepare(`INSERT INTO agent_cost_rates (${k.join()}) VALUES (${k.map(() => '?').join()})`).run(...(Object.values(v) as any[])); };
  for (const o of [
    { component: 'rent' }, { subject: '' }, { unit: 'minutes' }, { price_microusd: 0.5 }, { price_microusd: -1 }, { price_microusd: null }, { per_units: 0 }, { per_units: 1.5 },
    { effective_from: '2026-10-01' }, { effective_from: '2026-10-01T00:00:00Z' }, { effective_from: 'soon' }, { effective_to: '2026-10-01 00:00:00' }, { effective_to: '2026-10-02' },
    { source: ' ' }, { reviewed_by_user_id: null }, { reviewed_at: 'x' },
  ]) assert.throws(() => put(o), /constraint failed/, JSON.stringify(o));
  put({});
  put({ component: 'r2', subject: '', unit: 'class_a_operations' });
});

test('Super Admin only: no session, a founder and a plain admin read nothing', async () => {
  const w = world();
  for (const [who, status] of [[null, 401], [FOUNDER, 403], [PLAIN_ADMIN, 403]] as const) {
    const r = await w.get(NOVEMBER, who);
    assert.equal(r.status, status, `${who}`);
    assert.deepEqual(Object.keys(r.body), ['detail']);
  }
  assert.equal((mount as any).path, PATH);
});

test('bad requests are refused by code; the read shows no run, task or person and writes nothing', async () => {
  const w = world();
  const code = async (q: string) => { const r = await w.get(q); return [r.status, r.body.error]; };
  for (const q of ['', 'id=20', 'scope=hq&id=20', 'scope=project&id=0', 'scope=project&id=20%20OR%201', 'scope=project']) assert.deepEqual(await code(`${q}&from=2026-11-01&to=2026-11-30`), [400, 'invalid_scope'], q);
  for (const q of ['from=2026-11-01', 'from=2026-11-30&to=2026-11-01', 'from=2026-02-30&to=2026-03-05', 'from=x&to=y']) assert.deepEqual(await code(`scope=project&id=20&${q}`), [400, 'invalid_window'], q);
  for (const q of ['2095-01-01T00:00:00Z', '2026-11-01T00:00:00Z', '2026-12-01', '']) assert.deepEqual(await code(`scope=project&id=20&from=2026-11-01&to=2026-11-30&cutoff=${q}`), [400, 'invalid_cutoff'], q);
  assert.deepEqual(await code(NOVEMBER.replace('id=20', 'id=404')), [404, 'scope_not_found']);
  assert.deepEqual(await code(NOVEMBER.replace('project&id=20', `company&id=${COMPANY}`)), [404, 'scope_not_found']);
  const before = (w.db.prepare('SELECT total_changes() AS n').get() as any).n;
  const r = await w.get(NOVEMBER.replace(/&cutoff.*/, ''));
  assert.equal(r.status, 200, 'the cutoff is now when left out');
  assert.equal((w.db.prepare('SELECT total_changes() AS n').get() as any).n, before);
  assert.doesNotMatch(r.text, /run-\d|task-\d|prop-\d|agent-a|secret title|@example|user_id/);
});

test('a company\'s own scope is read by its company', async () => {
  const w = world();
  w.db.exec(`INSERT INTO company_profiles (id, uid, company_name) VALUES (${COMPANY}, 'company-30', 'Synthetic Co')`);
  w.db.prepare("INSERT INTO scope_tasks (id, uid, scope_kind, company_id, title, created_at) VALUES (40, 'task-40', 'company', ?, 't', '2026-11-05 00:00:00')").run(COMPANY);
  const b = await ok(w, NOVEMBER.replace(`project&id=${PROJECT}`, `company&id=${COMPANY}`));
  assert.deepEqual([b.cohort.tasks, b.provider_cost.inference.rows.rows], [1, 0]);
});

test('too many records, or a failed read, gives a refusal and no figure', async () => {
  const w = world();
  w.db.exec(`INSERT INTO scope_tasks (uid, scope_kind, project_id, title, created_at)
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${MAX_ROWS - 3}) SELECT 'many-' || i, 'project', ${PROJECT}, 't', '2026-11-02 00:00:00' FROM n`);
  assert.equal((await ok(w)).cohort.tasks, MAX_ROWS);
  task(w.db, 999_999, '2026-11-02 00:00:00');
  const big = await w.get();
  assert.deepEqual([big.status, big.body.error, 'provider_cost' in big.body], [422, 'cohort_too_large', false]);
  const broken = world();
  broken.db.exec('DROP TABLE agent_cost_rates');
  const r = await broken.get();
  assert.deepEqual([r.status, r.body.error], [503, 'reconciliation_unavailable']);
  assert.doesNotMatch(r.text, /no such table|agent_cost_rates/);
});
