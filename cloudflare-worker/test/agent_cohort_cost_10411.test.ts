/**
 * #10411 part 2 (D10411-p2) — a cohort's variable cost per accepted outcome, replayed over a synthetic cohort
 * (`fixtures/agent_cohort_cost_10411.json`).
 *
 *  · whole-cohort and accepted-only figures, each labelled, each with its denominator; the customer's debit and the
 *    provider estimate are separate and never added;
 *  · a missing cost row, a NULL charge, an open hold, an unrecorded provider estimate, an earlier account attempt or a
 *    task with no evidence withholds the figure: never smaller, never 0;
 *  · evaluation spend is refused, a cached answer costs what its row says, cancelled work is in the whole cohort;
 *  · integer micro-USD throughout, each provider row rounded before the sum;
 *  · the columns exist on the migrated schema, and the D4536 path does not import this file.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/agent_cohort_cost_10411.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { removeMigratedDatabases } from './_storage_schema.ts';
import { AGENT, PROJECT, SPONSOR, world } from './_agent_engine_fixture.ts';
import { COST_COLUMNS, cohortCost, providerMicro, type CohortCostInput, type CostUsageRow } from '../src/services/agents/cohortCost.ts';
import { ACCOUNTS_TRIED_FIELD, TaskEvidenceScopeError, groupTaskEvidence, type EvidenceInput } from '../src/services/agents/taskEvidence.ts';

test.after(() => removeMigratedDatabases());

const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8');
const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/agent_cohort_cost_10411.json', import.meta.url), 'utf8'));
const X = FIXTURE.expected;

type World = { evidence: EvidenceInput; cost: Omit<CohortCostInput, 'evidence'> };
/** The fixture as the rows a caller would have read. Usage ids: task × 100 + attempt × 10 (+ n for a guard row). */
function cohort(): World {
  const e: EvidenceInput = {
    scope: { kind: 'project', id: PROJECT }, agents: [{ id: AGENT, scope_kind: 'project', company_id: null, project_id: PROJECT }],
    tasks: [], runs: [], usage: [], events: [], proposals: [],
  };
  const usage: CostUsageRow[] = [];
  const put = (id: number, guard: number | null, u: any, refusal: string | null = null) => {
    const tokens = u.tokens ?? 100;
    e.usage.push({ id, agent_id: AGENT, guard_for: guard });
    usage.push({ id, charged_microusd: u.charged, est_cost_usd: u.usd, cached: u.cached ?? 0, refusal, prompt_tokens: tokens, completion_tokens: 0, reservation_uid: `hold-${id}` });
  };
  for (const t of FIXTURE.tasks) {
    e.tasks.push({ id: t.id, uid: `t${t.id}`, scope_kind: 'project', company_id: null, project_id: PROJECT });
    t.runs.forEach((r: any, i: number) => {
      const id = t.id * 100 + (i + 1) * 10;
      e.runs.push({ id, uid: `r${id}`, agent_id: AGENT, task_id: t.id, attempt: i + 1, status: r.status, refusal: null, usage_log_id: r.usage ? id : null, proposal_uid: null });
      if (r.usage) put(id, null, r.usage);
      (r.guards ?? []).forEach((g: any, n: number) => put(id + n + 1, id, g));
      if (t.status && i === t.runs.length - 1) {
        e.proposals.push({ id: t.id, uid: `p${t.id}`, agent_id: AGENT, task_id: t.id, run_key: `agent:r${id}`, usage_log_id: id, status: t.status, decided_at: null, decided_by_user_id: null });
      }
    });
  }
  return { evidence: e, cost: { taskIds: FIXTURE.tasks.map((t: any) => t.id), usage, reservations: usage.map((u) => ({ uid: u.reservation_uid!, status: 'settled', execution_id: null })), proposals: e.proposals } };
}
const read = (w: World) => cohortCost({ ...w.cost, evidence: groupTaskEvidence(w.evidence) });
const row = (w: World, id: number) => w.cost.usage.find((u) => u.id === id)!;
const off = (reason: string) => ({ available: false, reason });

test('the cohort: both figures, labelled, each with its denominator; debit and provider cost apart', () => {
  const r = read(cohort());
  assert.deepEqual(r.whole_cohort, {
    label: 'variable_cost_estimate', numerator: 'every_cost_of_every_task_in_the_cohort', denominator: 'tasks_with_an_accepted_or_edited_proposal', accepted: X.accepted,
    customer_debit: { available: true, per_accepted_microusd: X.whole_cohort.customer_per_accepted, total_microusd: X.whole_cohort.customer_total },
    variable_provider_cost: { available: true, per_accepted_microusd: X.whole_cohort.provider_per_accepted, total_microusd: X.whole_cohort.provider_total },
    coverage: { tasks: 8, every_cost_row_recorded: 8, cost_row_missing: 0, charge_not_recorded: 0, provider_cost_not_recorded: 0, earlier_account_attempt: 0, unattributed: 0 },
  }, 'discarded, failed, cancelled and waiting work is in the numerator');
  assert.deepEqual(r.accepted_only, {
    label: 'variable_cost_estimate', numerator: 'every_cost_of_the_accepted_tasks', denominator: 'tasks_with_an_accepted_or_edited_proposal', accepted: X.accepted,
    customer_debit: { available: true, per_accepted_microusd: X.accepted_only.customer_per_accepted, total_microusd: X.accepted_only.customer_total },
    variable_provider_cost: { available: true, per_accepted_microusd: X.accepted_only.provider_per_accepted, total_microusd: X.accepted_only.provider_total },
    coverage: { tasks: 2, every_cost_row_recorded: 2, cost_row_missing: 0, charge_not_recorded: 0, provider_cost_not_recorded: 0, earlier_account_attempt: 0, unattributed: 0 },
  }, 'an accepted task carries its failed attempt too');
  assert.equal(r.unattributed_cost_rows, 0);
});

test('a missing cost row withholds the figure; it never makes it smaller', () => {
  // The failed runs' cost rows are gone from both reads.
  const w = cohort();
  const gone = new Set([410, 810]);
  w.evidence.usage = w.evidence.usage.filter((u) => !gone.has(u.id)); w.cost.usage = w.cost.usage.filter((u) => !gone.has(u.id));
  const r = read(w);
  assert.deepEqual([r.whole_cohort.customer_debit, r.whole_cohort.variable_provider_cost], [off('cost_row_missing'), off('cost_row_missing')]);
  assert.deepEqual([r.whole_cohort.coverage.tasks, r.whole_cohort.coverage.every_cost_row_recorded, r.whole_cohort.coverage.cost_row_missing], [8, 6, 2]);
  assert.equal(r.accepted_only.customer_debit.available, true, 'the accepted tasks are still covered in full');
  // Gone from the cost read alone (a guard row).
  const g = cohort(); g.cost.usage = g.cost.usage.filter((u) => u.id !== 111);
  assert.deepEqual([read(g).whole_cohort.customer_debit, read(g).accepted_only.customer_debit], [off('cost_row_missing'), off('cost_row_missing')]);
  // The run itself names no row: a failed run called a model; a refused one need not have, unless a hold says so.
  const f = cohort(); f.evidence.runs.find((x) => x.id === 410)!.usage_log_id = null;
  f.evidence.usage = f.evidence.usage.filter((u) => u.id !== 410); f.cost.usage = f.cost.usage.filter((u) => u.id !== 410);
  assert.deepEqual(read(f).whole_cohort.customer_debit, off('cost_row_missing'));
  const h = cohort(); h.cost.reservations.push({ uid: 'x', status: 'settled', execution_id: 'r510' });
  assert.deepEqual(read(h).whole_cohort.customer_debit, off('cost_row_missing'), 'a settled hold for a refused run with no usage row');
  const back = cohort(); back.cost.reservations.push({ uid: 'x', status: 'refunded', execution_id: 'r510' });
  assert.equal(read(back).whole_cohort.customer_debit.available, true, 'a refunded hold cost nothing');
  // A proposal with no usage row at all (the manual path).
  const p = cohort(); p.evidence.runs = p.evidence.runs.filter((x) => x.task_id !== 1); p.evidence.proposals.find((x) => x.id === 1)!.usage_log_id = null; p.evidence.proposals.find((x) => x.id === 1)!.run_key = null;
  p.evidence.usage = p.evidence.usage.filter((u) => u.id > 199); p.cost.usage = p.cost.usage.filter((u) => u.id > 199);
  assert.deepEqual(read(p).accepted_only.customer_debit, off('cost_row_missing'));
});

test('a NULL charge or an open hold is not 0; the provider figure is still served', () => {
  const w = cohort(); row(w, 410).charged_microusd = null;
  const r = read(w);
  assert.deepEqual(r.whole_cohort.customer_debit, off('charge_not_recorded'));
  assert.deepEqual(r.whole_cohort.variable_provider_cost, { available: true, per_accepted_microusd: X.whole_cohort.provider_per_accepted, total_microusd: X.whole_cohort.provider_total });
  assert.deepEqual([r.whole_cohort.coverage.charge_not_recorded, r.whole_cohort.coverage.every_cost_row_recorded], [1, 7]);
  for (const status of ['pending', 'review']) {
    const o = cohort(); o.cost.reservations.find((x) => x.uid === 'hold-410')!.status = status;
    assert.deepEqual(read(o).whole_cohort.customer_debit, off('charge_not_recorded'), `a ${status} hold is not settled`);
    const e = cohort(); e.cost.reservations.push({ uid: 'x', status, execution_id: 'r410' });
    assert.deepEqual(read(e).whole_cohort.customer_debit, off('charge_not_recorded'), `a ${status} hold named by the run`);
  }
});

test('a zero provider estimate counts only when nothing was billed; otherwise it is not recorded', () => {
  const base: CostUsageRow = { id: 1, charged_microusd: 0, est_cost_usd: 0, cached: 0, refusal: null, prompt_tokens: 0, completion_tokens: 0, reservation_uid: null };
  assert.equal(providerMicro({ ...base, cached: 1 }), 0, 'a cached answer');
  assert.equal(providerMicro({ ...base, refusal: 'daily_limit' }), 0, 'refused before a provider answered');
  assert.equal(providerMicro({ ...base, prompt_tokens: 10 }), null, 'tokens and a zero estimate: the model had no price');
  assert.equal(providerMicro({ ...base, refusal: 'safety_block', completion_tokens: 10 }), null, 'a refusal after tokens were spent');
  assert.equal(providerMicro(base), null, 'no tokens, not cached, not refused: the column default');
  assert.deepEqual([null, -1, Number.NaN].map((v) => providerMicro({ ...base, cached: 1, est_cost_usd: v })), [null, null, null]);
  const w = cohort(); row(w, 410).est_cost_usd = 0;
  const r = read(w);
  assert.deepEqual(r.whole_cohort.variable_provider_cost, off('provider_cost_not_recorded'));
  assert.equal(r.whole_cohort.customer_debit.available, true, 'the customer figure is still served');
  assert.equal(r.whole_cohort.coverage.provider_cost_not_recorded, 1);
});

test('an earlier account attempt withholds the figure, whichever task it is on', () => {
  const w = cohort();
  w.evidence.events.push({ id: 1, agent_id: AGENT, kind: 'run', usage_log_id: 410, proposal_uid: null, detail_json: JSON.stringify({ [ACCOUNTS_TRIED_FIELD]: 2 }) });
  const r = read(w);
  assert.deepEqual([r.whole_cohort.customer_debit, r.whole_cohort.variable_provider_cost], [off('earlier_account_attempt'), off('earlier_account_attempt')]);
  assert.equal(r.whole_cohort.coverage.earlier_account_attempt, 1);
  assert.equal(r.accepted_only.customer_debit.available, true);
});

test('unattributed: a task with no evidence, an unread outcome and links that disagree hold back both figures; a stray row is counted', () => {
  const t = cohort(); t.cost.taskIds.push(99);
  const r = read(t);
  assert.deepEqual([r.whole_cohort.customer_debit, r.accepted_only.customer_debit], [off('task_without_evidence'), off('task_without_evidence')]);
  assert.deepEqual([r.whole_cohort.coverage.tasks, r.whole_cohort.coverage.unattributed, r.whole_cohort.coverage.charge_not_recorded], [9, 1, 0]);
  const o = cohort(); o.cost.proposals = o.cost.proposals.filter((p) => p.uid !== 'p3');
  assert.deepEqual([read(o).whole_cohort.customer_debit, read(o).accepted_only.customer_debit], [off('outcome_not_read'), off('outcome_not_read')]);
  const d = cohort(); d.evidence.proposals.push({ id: 90, uid: 'p90', agent_id: AGENT, task_id: 5, run_key: null, usage_log_id: 410, status: 'proposed', decided_at: null, decided_by_user_id: null });
  assert.deepEqual(read(d).whole_cohort.customer_debit, off('usage_links_disagree'));
  const s = cohort(); s.evidence.usage.push({ id: 5000, agent_id: AGENT, guard_for: null });
  const stray = read(s);
  assert.equal(stray.unattributed_cost_rows, 1);
  assert.equal(stray.whole_cohort.customer_debit.available, true, 'a room conversation has no task; it is counted beside the figure');
});

test('outcomes: no accepted task returns no number; a later accepted proposal counts, once', () => {
  const none = cohort(); for (const p of none.evidence.proposals) p.status = 'discarded';
  const r = read(none);
  for (const f of [r.whole_cohort, r.accepted_only]) assert.deepEqual([f.customer_debit, f.variable_provider_cost], [off('no_accepted_outcome'), off('no_accepted_outcome')]);
  assert.deepEqual(read({ ...cohort(), cost: { ...cohort().cost, taskIds: [] } }).whole_cohort.customer_debit, off('no_accepted_outcome'));
  const later = cohort();
  later.evidence.proposals.push({ id: 91, uid: 'p91', agent_id: AGENT, task_id: 3, run_key: null, usage_log_id: 310, status: 'accepted', decided_at: null, decided_by_user_id: null });
  later.evidence.proposals.push({ id: 92, uid: 'p92', agent_id: AGENT, task_id: 1, run_key: null, usage_log_id: 110, status: 'accepted', decided_at: null, decided_by_user_id: null });
  assert.equal(read(later).whole_cohort.accepted, 3, 'task 3 was discarded, then accepted; task 1 was accepted twice');
});

test('evaluation spend is refused; a cohort asked twice about a task counts it once', () => {
  const w = cohort();
  assert.throws(() => cohortCost({ ...w.cost, evidence: groupTaskEvidence(w.evidence), evalResults: [{ id: 1, usage_log_id: 410 }] }), TaskEvidenceScopeError);
  w.cost.taskIds.push(1, 2);
  assert.equal((read(w).whole_cohort.customer_debit as any).total_microusd, X.whole_cohort.customer_total);
});

test('integer micro-USD: each provider row is rounded before the sum', () => {
  // Twelve rows of 0.4 micro-USD: each rounds to 0; summed in dollars first they would be 5.
  const w = cohort();
  for (const u of w.cost.usage) u.est_cost_usd = 0.0000004;
  assert.deepEqual(read(w).whole_cohort.variable_provider_cost, { available: true, per_accepted_microusd: 0, total_microusd: 0 });
  const big = cohort(); row(big, 410).charged_microusd = Number.MAX_SAFE_INTEGER;
  assert.deepEqual(read(big).whole_cohort.customer_debit, off('sum_out_of_range'));
});

test('the columns exist on main, and a hold names its run; the skill analytics path does not import this file', () => {
  const w = world();
  try {
    w.agent(AGENT); w.task(300, AGENT);
    const at = '2030-03-10 10:00:00';
    w.db.prepare(`INSERT INTO ai_budget_reservations (uid, user_id, day_key, month_key, included_microusd, topup_microusd, status, expires_at, execution_id)
      VALUES ('h1', ?, '2030-03-10', '2030-03', 900, 0, 'pending', ?, 'run-one')`).run(SPONSOR, at);
    const id = Number(w.db.prepare(`INSERT INTO ai_usage_logs (user_id, task, model, est_cost_usd, created_at, charged_microusd, agent_id, prompt_tokens, reservation_uid)
      VALUES (?, 'agent', 'm', 0.00025, ?, 500, ?, 10, 'h1')`).run(SPONSOR, at, AGENT).lastInsertRowid);
    const cols = (t: keyof typeof COST_COLUMNS) => w.db.prepare(`SELECT ${COST_COLUMNS[t].join(', ')} FROM ${t}`).all() as any[];
    const evidence = groupTaskEvidence({
      scope: { kind: 'project', id: PROJECT }, agents: [{ id: AGENT, scope_kind: 'project', company_id: null, project_id: PROJECT }],
      tasks: [{ id: 300, uid: 't', scope_kind: 'project', company_id: null, project_id: PROJECT }],
      runs: [{ id: 1, uid: 'run-one', agent_id: AGENT, task_id: 300, attempt: 1, status: 'done', refusal: null, usage_log_id: id, proposal_uid: 'p' }],
      usage: [{ id, agent_id: AGENT, guard_for: null }], events: [],
      proposals: [{ id: 1, uid: 'p', agent_id: AGENT, task_id: 300, run_key: null, usage_log_id: id, status: 'accepted', decided_at: at, decided_by_user_id: SPONSOR }],
    });
    const input = { taskIds: [300], evidence, usage: cols('ai_usage_logs'), proposals: [{ uid: 'p', status: 'accepted' }] };
    assert.deepEqual(cohortCost({ ...input, reservations: cols('ai_budget_reservations') }).whole_cohort.customer_debit, off('charge_not_recorded'));
    const settled = cols('ai_budget_reservations').map((h) => ({ ...h, status: 'settled' }));
    const f = cohortCost({ ...input, reservations: settled }).whole_cohort;
    assert.deepEqual([f.customer_debit, f.variable_provider_cost], [
      { available: true, per_accepted_microusd: 500, total_microusd: 500 }, { available: true, per_accepted_microusd: 250, total_microusd: 250 }]);
  } finally { w.close(); }
  for (const f of ['services/agents/skillCoverage.ts', 'services/agents/skillExecutions.ts', 'routes/admin_hq_skills.ts', 'routes/team_skill_analytics.ts']) {
    assert.doesNotMatch(src(f), /cohortCost/, `${f} is on the D4536 path`);
  }
  assert.doesNotMatch(src('services/agents/cohortCost.ts').replace(/\/\*[\s\S]*?\*\//g, ''), /DB\b|prepare\(|created_at/, 'pure: nothing is read or placed by time');
});
