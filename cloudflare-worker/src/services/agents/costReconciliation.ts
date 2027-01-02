/**
 * D10664 part 2 (#10664) — one scope's agent cost reconciliation: a read over `taskEvidence.ts` and `cohortCost.ts`,
 * with inference priced at the dated rates of `agent_cost_rates`. It writes nothing.
 *
 * A COHORT is the scope's tasks created in a window of UTC days, read as things stood at a cutoff: a row written at or
 * after the cutoff is not read, and a decision made at or after it has not happened yet. One company or one project a
 * read, because `taskEvidence.ts` refuses mixed scopes.
 *
 * FIGURES KEPT APART, never added or subtracted: the customer's charge, the provider's cost, people's time.
 *
 * THE RATE THAT APPLIES is the latest revision that started at or before the row's own time, and only if that time is
 * before its end. A period no revision covers has no rate: an older revision is never carried forward, and the row is
 * counted, not priced. One such row withholds the cost per accepted result. So does usage the platform did not record:
 * a failed call is read as such unless its row says it was not billed.
 *
 * AN ESTIMATE THIS READ CANNOT SEE: when a provider reports no usage the router counts characters / 4 (`ai/shapes.ts`)
 * and the row still says `tokens_reported = 1`, so those tokens are priced like reported ones. The recorder has to say
 * which they are; `aiRouter.ts` is another change's (#10974).
 *
 * ERASED RUNS: a task whose proposal names a run that is gone had attempts nothing can count now, so its costs are read
 * as missing. A task whose erased runs left no proposal cannot be told apart; its rows are `unallocated`.
 *
 * `est_cost_usd`, the router's own estimate at the time of the call, is served as a total and never as a ratio: it is
 * not a dated, reviewed rate.
 *
 * NOT RECORDED TODAY, said with a reason and never as 0: the use of the other six components, review minutes (#11075)
 * and vendor bills.
 */
import type { Env } from '../../types';
import { cohortCost, providerMicro, type CohortCostInput, type CostReason, type CostUsageRow, type ReservationRow, type UnitCost } from './cohortCost';
import { groupTaskEvidence, type AgentRow, type EvalResultRow, type EventRow, type EvidenceInput, type EvidenceScope, type ProposalRow, type RunRow, type TaskEvidence, type TaskRow, type UsageRow } from './taskEvidence';

/** The most rows of one kind a read takes. Past it the read is refused: a cut read would print a smaller cost. */
export const MAX_ROWS = 3000;
/** The components of canvas IRC-01 whose use no table ties to a task. */
export const UNRECORDED_COMPONENTS = ['worker_compute', 'd1', 'r2', 'coordination', 'messaging', 'authorized_tools'] as const;
export const TOKEN_UNITS = ['tokens_in', 'tokens_cached', 'tokens_cache_write', 'tokens_out'] as const;
type TokenUnit = (typeof TOKEN_UNITS)[number];

export type RateRevision = {
  subject: string; unit: string; revision: number; price_microusd: number; per_units: number; effective_from: string; effective_to: string | null;
};
/** `used_at` is the row's time as `YYYY-MM-DD HH:MM:SS` UTC, or null when it cannot be read. */
export type PricedUsageRow = CostUsageRow & { model: string; used_at: string | null; units_json: string | null; tokens_reported: number | null };
export type RowPrice =
  | { state: 'priced'; microusd: number; rates: RateRevision[] }
  /** No provider work was billed: a cached answer, or a refusal before a provider answered. */
  | { state: 'free' }
  | { state: 'rate_missing'; units: TokenUnit[] }
  | { state: 'usage_not_recorded' };

export type ReconciliationReason = Exclude<CostReason, 'provider_cost_not_recorded'> | 'rate_missing' | 'usage_not_recorded';
export type DatedCost = Extract<UnitCost, { available: true }> | { available: false; reason: ReconciliationReason };

/** The revision in force at `at`, or null: the latest start, and of two with one start the later revision. `revisions` are one subject and unit's. */
export function rateAt(revisions: RateRevision[], at: string): RateRevision | null {
  let last: RateRevision | null = null;
  for (const r of revisions) if (r.effective_from <= at && (!last || r.effective_from > last.effective_from || (r.effective_from === last.effective_from && r.revision > last.revision))) last = r;
  return last && (last.effective_to == null || at < last.effective_to) ? last : null;
}

/** The tokens a row was billed for, by unit; null when the row does not say. */
function tokensOf(r: PricedUsageRow): Record<TokenUnit, number> | null {
  let u: Record<string, unknown>;
  try { u = JSON.parse(r.units_json ?? 'null'); } catch { return null; }
  // `tokens_in` marks a row whose recorder splits cached input out. An account run's row does not (`agentAccounts.ts`),
  // and pricing its whole input at one rate would be a guess.
  if (!u || typeof u !== 'object' || typeof u.tokens_in !== 'number') return null;
  if (r.tokens_reported === 0 || r.prompt_tokens + r.completion_tokens <= 0) return null;
  // Billed by something other than tokens too (minutes, characters, tiles): those units have no rate here.
  if (Object.entries(u).some(([k, v]) => typeof v === 'number' && v > 0 && !(TOKEN_UNITS as readonly string[]).includes(k))) return null;
  const n = (v: unknown) => (v === undefined ? 0 : Number(v));
  const cached = n(u.tokens_cached), write = n(u.tokens_cache_write);
  const out = { tokens_in: r.prompt_tokens - cached - write, tokens_cached: cached, tokens_cache_write: write, tokens_out: r.completion_tokens };
  return Object.values(out).every((x) => Number.isSafeInteger(x) && x >= 0) ? out : null;
}

/**
 * Whether a refused row with no tokens may still have been billed: the recorder writes 0 tokens for each of these. The
 * router's row for a failed call does not say whether it was refused or timed out, and only a timeout may be billed.
 * A charge of NULL is a settlement that failed, which can follow such a call too.
 */
function maybeBilled(r: PricedUsageRow): boolean {
  if (r.refusal === 'guard_blocked_output' || r.charged_microusd == null) return true;
  try {
    const u = JSON.parse(r.units_json ?? 'null');
    return r.refusal === 'all_models_failed' ? u?.billed !== 'no' : u?.billed === 'maybe' || u?.guard === 'output';
  } catch { return true; }
}

/** One usage row at the rates in force when it was used, rounded once to a whole micro-dollar. */
export function priceRow(r: PricedUsageRow, revisions: Map<string, RateRevision[]>): RowPrice {
  if (Number(r.cached) === 1) return { state: 'free' };
  if (r.refusal != null && providerMicro({ ...r, est_cost_usd: 0 }) === 0) return maybeBilled(r) ? { state: 'usage_not_recorded' } : { state: 'free' };
  const tokens = tokensOf(r);
  if (!tokens || !r.used_at) return { state: 'usage_not_recorded' };
  const missing: TokenUnit[] = [];
  const rates: RateRevision[] = [];
  // Exact until the one rounding: num/den in whole numbers.
  let num = 0n, den = 1n;
  for (const unit of TOKEN_UNITS) {
    if (tokens[unit] === 0) continue;
    const rate = rateAt(revisions.get(`${r.model}\n${unit}`) ?? [], r.used_at);
    if (!rate) { missing.push(unit); continue; }
    rates.push(rate);
    const per = BigInt(rate.per_units);
    num = num * per + BigInt(tokens[unit]) * BigInt(rate.price_microusd) * den;
    den *= per;
  }
  if (missing.length) return { state: 'rate_missing', units: missing };
  const micro = Number((2n * num + den) / (2n * den));
  return Number.isSafeInteger(micro) ? { state: 'priced', microusd: micro, rates } : { state: 'usage_not_recorded' };
}

export type CohortQuery = { scope: EvidenceScope; from: string; before: string; cutoff: string };
type Rows = {
  agents: AgentRow[]; tasks: (TaskRow & { created_at: string })[]; runs: RunRow[]; usage: (UsageRow & PricedUsageRow)[];
  events: EventRow[]; proposals: (ProposalRow & { late: number })[]; reservations: ReservationRow[]; evals: EvalResultRow[]; rates: RateRevision[];
};
export class CohortTooLarge extends Error {}

async function readRows(env: Env, q: CohortQuery): Promise<Rows> {
  const scope = [q.scope.kind, q.scope.kind === 'company' ? q.scope.id : 0, q.scope.kind === 'project' ? q.scope.id : 0];
  const cap = MAX_ROWS + 1;
  const db = env.DB;
  // One batch, so every list is of the same moment.
  // ?1 to ?3 are the scope, then the cutoff where there is one, then the cap.
  const lists = await db.batch([
    db.prepare(`SELECT id, scope_kind, company_id, project_id FROM team_agents
      WHERE scope_kind = ?1 AND IFNULL(company_id, 0) = ?2 AND IFNULL(project_id, 0) = ?3 ORDER BY id LIMIT ?4`).bind(...scope, cap),
    db.prepare(`SELECT id, uid, scope_kind, company_id, project_id, datetime(created_at) AS created_at FROM scope_tasks
      WHERE scope_kind = ?1 AND IFNULL(company_id, 0) = ?2 AND IFNULL(project_id, 0) = ?3 AND datetime(created_at) < datetime(?4) ORDER BY id LIMIT ?5`).bind(...scope, q.cutoff, cap),
    // By the task too, so a run another scope's agent made of this scope's task is seen, and refused.
    db.prepare(`SELECT id, uid, agent_id, task_id, attempt, status, refusal, usage_log_id, proposal_uid FROM agent_task_runs
      WHERE (agent_id IN (SELECT id FROM team_agents WHERE scope_kind = ?1 AND IFNULL(company_id, 0) = ?2 AND IFNULL(project_id, 0) = ?3) OR task_id IN (SELECT id FROM scope_tasks WHERE scope_kind = ?1 AND IFNULL(company_id, 0) = ?2 AND IFNULL(project_id, 0) = ?3))
        AND datetime(created_at) < datetime(?4) ORDER BY id LIMIT ?5`).bind(...scope, q.cutoff, cap),
    db.prepare(`SELECT id, agent_id, guard_for, charged_microusd, est_cost_usd, cached, refusal, prompt_tokens, completion_tokens, reservation_uid,
        model, datetime(created_at) AS used_at, units_json, tokens_reported FROM ai_usage_logs
      WHERE agent_id IN (SELECT id FROM team_agents WHERE scope_kind = ?1 AND IFNULL(company_id, 0) = ?2 AND IFNULL(project_id, 0) = ?3) AND datetime(created_at) < datetime(?4) ORDER BY id LIMIT ?5`).bind(...scope, q.cutoff, cap),
    // The guard checks of those rows, whenever written: an account run's guard rows name no agent, only their parent.
    db.prepare(`SELECT g.id, IFNULL(g.agent_id, p.agent_id) AS agent_id, g.guard_for, g.charged_microusd, g.est_cost_usd, g.cached, g.refusal, g.prompt_tokens,
        g.completion_tokens, g.reservation_uid, g.model, datetime(g.created_at) AS used_at, g.units_json, g.tokens_reported
      FROM ai_usage_logs p JOIN ai_usage_logs g ON g.guard_for = p.id
      WHERE p.agent_id IN (SELECT id FROM team_agents WHERE scope_kind = ?1 AND IFNULL(company_id, 0) = ?2 AND IFNULL(project_id, 0) = ?3) AND datetime(p.created_at) < datetime(?4) ORDER BY g.id LIMIT ?5`).bind(...scope, q.cutoff, cap),
    db.prepare(`SELECT id, agent_id, kind, usage_log_id, proposal_uid, CASE WHEN kind = 'run' THEN detail_json END AS detail_json FROM team_agent_events
      WHERE agent_id IN (SELECT id FROM team_agents WHERE scope_kind = ?1 AND IFNULL(company_id, 0) = ?2 AND IFNULL(project_id, 0) = ?3) AND kind IN ('run', 'refused', 'proposal_decided') AND datetime(created_at) < datetime(?4) ORDER BY id LIMIT ?5`).bind(...scope, q.cutoff, cap),
    db.prepare(`SELECT id, uid, agent_id, task_id, run_key, usage_log_id, status, decided_at, decided_by_user_id,
        CASE WHEN datetime(decided_at) >= datetime(?4) THEN 1 ELSE 0 END AS late FROM ai_rail_proposals
      WHERE agent_id IN (SELECT id FROM team_agents WHERE scope_kind = ?1 AND IFNULL(company_id, 0) = ?2 AND IFNULL(project_id, 0) = ?3) AND datetime(created_at) < datetime(?4) ORDER BY id LIMIT ?5`).bind(...scope, q.cutoff, cap),
    db.prepare(`SELECT uid, status, execution_id FROM ai_budget_reservations
      WHERE execution_id IN (SELECT uid FROM agent_task_runs WHERE agent_id IN (SELECT id FROM team_agents WHERE scope_kind = ?1 AND IFNULL(company_id, 0) = ?2 AND IFNULL(project_id, 0) = ?3) AND datetime(created_at) < datetime(?4))
         OR uid IN (SELECT reservation_uid FROM ai_usage_logs WHERE agent_id IN (SELECT id FROM team_agents WHERE scope_kind = ?1 AND IFNULL(company_id, 0) = ?2 AND IFNULL(project_id, 0) = ?3) AND datetime(created_at) < datetime(?4))
      ORDER BY uid LIMIT ?5`).bind(...scope, q.cutoff, cap),
    db.prepare(`SELECT id, usage_log_id FROM agent_skill_eval_results WHERE usage_log_id IN (SELECT id FROM ai_usage_logs WHERE agent_id IN (SELECT id FROM team_agents WHERE scope_kind = ?1 AND IFNULL(company_id, 0) = ?2 AND IFNULL(project_id, 0) = ?3))
      UNION ALL SELECT id, usage_log_id FROM agent_skill_version_evals WHERE usage_log_id IN (SELECT id FROM ai_usage_logs WHERE agent_id IN (SELECT id FROM team_agents WHERE scope_kind = ?1 AND IFNULL(company_id, 0) = ?2 AND IFNULL(project_id, 0) = ?3))
      LIMIT ?4`).bind(...scope, cap),
    db.prepare(`SELECT subject, unit, revision, price_microusd, per_units, effective_from, effective_to FROM agent_cost_rates
      WHERE component = 'inference' ORDER BY subject, unit, revision LIMIT ?`).bind(cap),
  ]);
  const at = lists.map((l) => (l.results ?? []) as any[]);
  if (at.some((l) => l.length > MAX_ROWS)) throw new CohortTooLarge();
  const [agents, tasks, runs, usage, guards, events, proposals, reservations, evals, rates] = at;
  const own = new Map([...usage, ...guards].map((u) => [u.id, u]));
  return { agents, tasks, runs, usage: [...own.values()].sort((a, b) => a.id - b.id), events, proposals, reservations, evals, rates };
}

const KEPT = new Set(['accepted', 'edited']);
/** The uid of the run a proposal was written by (`agent:<uid>`, or `agent:ho-<uid>` for a handoff), or null. */
const runOf = (runKey: string | null) => /^agent:(?:ho-)?(.+)$/.exec(runKey ?? '')?.[1] ?? null;
const notRecorded = (reason: string) => ({ recorded: false as const, reason });

/** The rows' prices added up: `microusd` is of the priced rows only, and `partial` says when there are others. */
function tally(rows: PricedUsageRow[], prices: Map<number, RowPrice>) {
  const count = { rows: rows.length, priced: 0, no_charge: 0, rate_missing: 0, usage_not_recorded: 0 };
  let sum = 0;
  for (const r of rows) {
    const p = prices.get(r.id)!;
    if (p.state === 'priced') { count.priced += 1; sum += p.microusd; }
    else if (p.state === 'free') count.no_charge += 1;
    else count[p.state] += 1;
  }
  const partial = count.rate_missing + count.usage_not_recorded > 0;
  // Nothing priced and something unpriced: there is no figure, and 0 would be read as one.
  return { ...count, partial, priced_microusd: (partial && count.priced === 0) || !Number.isSafeInteger(sum) ? null : sum };
}

/** The scope's reconciliation, or null when the scope does not exist. Throws `TaskEvidenceScopeError` and `CohortTooLarge`. */
export async function costReconciliation(env: Env, q: CohortQuery) {
  const exists = q.scope.kind === 'company'
    ? await env.DB.prepare('SELECT 1 AS n FROM company_profiles WHERE id = ?').bind(q.scope.id).first()
    : await env.DB.prepare('SELECT 1 AS n FROM projects WHERE id = ?').bind(q.scope.id).first();
  if (!exists) return null;
  const rows = await readRows(env, q);
  // As things stood at the cutoff: a later decision has not been made.
  const proposals: ProposalRow[] = rows.proposals.map(({ late, ...p }) => (late ? { ...p, status: 'proposed', decided_at: null, decided_by_user_id: null } : p));
  const input: EvidenceInput = { scope: q.scope, agents: rows.agents, tasks: rows.tasks, runs: rows.runs, usage: rows.usage, events: rows.events, proposals, evalResults: rows.evals };
  // Every task of the scope is grouped, so a row of a task outside the cohort is that task's and not unallocated.
  const evidence = groupTaskEvidence(input);
  const taskIds = rows.tasks.filter((t) => t.created_at >= q.from && t.created_at < q.before).map((t) => t.id);
  const inCohort = new Set(taskIds);
  const groups = evidence.parents.filter((g) => inCohort.has(g.task.id));

  const revisions = new Map<string, RateRevision[]>();
  for (const r of rows.rates) { const k = `${r.subject}\n${r.unit}`; revisions.set(k, [...(revisions.get(k) ?? []), r]); }
  const prices = new Map(rows.usage.map((u) => [u.id, priceRow(u, revisions)]));

  // Erasing an agent's history deletes its runs and keeps its proposals and cost rows. A failed attempt then has no link
  // left, so each run a proposal names and the read does not hold stands as an attempt whose cost is missing.
  const runUids = new Set(rows.runs.map((r) => r.uid));
  const runKeyOf = new Map(proposals.map((p) => [p.uid, p.run_key]));
  const goneRuns = (g: TaskEvidence) => [...new Set([g.proposal?.uid, ...g.other_proposals].map((u) => runOf(runKeyOf.get(u ?? '') ?? null)))]
    .filter((uid): uid is string => uid != null && !runUids.has(uid));
  const costed = { ...evidence, parents: evidence.parents.map((g) => ({
    ...g, attempts: [...g.attempts, ...goneRuns(g).map((uid) => ({ uid, attempt: 0, status: 'erased', refusal: null, usage_log_id: null }))],
  })) };

  const base: Omit<CohortCostInput, 'usage'> = { taskIds, evidence: costed, reservations: rows.reservations, proposals, evalResults: rows.evals };
  const stored = cohortCost({ ...base, usage: rows.usage });
  // The same cohort with each row's provider cost taken from its dated rate, so every rule of `cohortCost` still holds.
  // `cached` is how that function reads a 0 as recorded.
  const dated = cohortCost({ ...base, usage: rows.usage.map((u): CostUsageRow => {
    const p = prices.get(u.id)!;
    const micro = p.state === 'priced' ? p.microusd : p.state === 'free' ? 0 : null;
    return { ...u, est_cost_usd: micro == null ? null : micro / 1_000_000, cached: micro === 0 ? 1 : 0 };
  }) });

  const byId = new Map(rows.usage.map((u) => [u.id, u]));
  const rowsOf = (gs: typeof groups) => gs.flatMap((g) => [...g.usage, ...g.guards]).map((id) => byId.get(id)!);
  const status = new Map(proposals.map((p) => [p.uid, p.status]));
  const accepted = groups.filter((g) => [g.proposal?.uid, ...g.other_proposals].some((u) => u != null && KEPT.has(status.get(u) ?? '')));
  const datedCost = (cost: UnitCost, gs: typeof groups): DatedCost => {
    if (cost.available) return cost;
    if (cost.reason !== 'provider_cost_not_recorded') return { available: false, reason: cost.reason };
    // Usage first: recording a rate would not give the figure.
    return { available: false, reason: rowsOf(gs).some((r) => prices.get(r.id)!.state === 'usage_not_recorded') ? 'usage_not_recorded' : 'rate_missing' };
  };
  // A total, with its ratio left out.
  const totalOnly = (cost: UnitCost) => (cost.available ? { available: true as const, total_microusd: cost.total_microusd } : cost);

  const cohortRows = rowsOf(groups);
  const used = new Map<RateRevision, number>();
  const missing = new Map<string, { model: string; unit: TokenUnit; rows: number; first_used_at: string; last_used_at: string }>();
  for (const r of cohortRows) {
    const p = prices.get(r.id)!;
    if (p.state === 'priced') for (const rate of p.rates) used.set(rate, (used.get(rate) ?? 0) + 1);
    if (p.state === 'rate_missing') for (const unit of p.units) {
      const m = missing.get(`${r.model}\n${unit}`) ?? { model: r.model, unit, rows: 0, first_used_at: r.used_at!, last_used_at: r.used_at! };
      m.rows += 1;
      if (r.used_at! < m.first_used_at) m.first_used_at = r.used_at!;
      if (r.used_at! > m.last_used_at) m.last_used_at = r.used_at!;
      missing.set(`${r.model}\n${unit}`, m);
    }
  }
  const stray = evidence.unattributed.filter((u) => u.kind === 'usage' || u.kind === 'guard')
    .map((u) => byId.get(u.id)!).filter((r) => r.used_at == null || r.used_at >= q.from);
  const attempts = groups.reduce((n, g) => n + g.attempts.length, 0);
  const retries = groups.reduce((n, g) => n + g.retries, 0);
  const late = new Set(rows.proposals.filter((p) => p.late && KEPT.has(p.status)).map((p) => p.uid));

  return {
    scope: q.scope,
    cohort: { created_from: q.from, created_before: q.before, tasks: taskIds.length },
    cutoff: q.cutoff,
    accepted_results: accepted.length,
    /** Tasks accepted at or after the cutoff and not before it: they join a later read. */
    accepted_after_cutoff: groups.filter((g) => !accepted.includes(g) && [g.proposal?.uid, ...g.other_proposals].some((u) => u != null && late.has(u))).length,
    /** `history_erased`: tasks with a run that is gone, whose attempts are not in these counts. */
    attempts: { total: attempts, first: attempts - retries, retries, history_erased: groups.filter((g) => goneRuns(g).length > 0).length },
    customer_charge: { whole_cohort: stored.whole_cohort.customer_debit, accepted_only: stored.accepted_only.customer_debit },
    provider_cost: {
      // Every component of the cost. Six of the seven have no recorded use, so there is no such figure yet.
      all_components: { available: false as const, reason: 'component_usage_not_recorded' as const },
      inference: {
        whole_cohort: datedCost(dated.whole_cohort.variable_provider_cost, groups),
        accepted_only: datedCost(dated.accepted_only.variable_provider_cost, accepted),
        rows: tally(cohortRows, prices),
        rate_revisions: [...used].map(([r, n]) => ({
          model: r.subject, unit: r.unit, revision: r.revision, price_microusd: r.price_microusd, per_units: r.per_units,
          effective_from: r.effective_from, effective_to: r.effective_to, rows: n,
        })).sort((a, b) => (a.model + a.unit < b.model + b.unit ? -1 : a.model + a.unit > b.model + b.unit ? 1 : a.revision - b.revision)),
        missing_rates: [...missing.values()],
        /** The router's estimate at the time of each call: a total, never a ratio. */
        stored_estimate: { whole_cohort: totalOnly(stored.whole_cohort.variable_provider_cost), accepted_only: totalOnly(stored.accepted_only.variable_provider_cost) },
      },
      other_components: UNRECORDED_COMPONENTS.map((component) => ({ component, ...notRecorded('component_usage_not_recorded') })),
    },
    coverage: { whole_cohort: dated.whole_cohort.coverage, accepted_only: dated.accepted_only.coverage },
    review_minutes: notRecorded('review_minutes_not_recorded'),
    /** Cost rows of the scope since the window opened that no link ties to a task. In no figure above. */
    unallocated: tally(stray, prices),
    billed_use: notRecorded('billed_use_not_recorded'),
    difference: notRecorded('billed_use_not_recorded'),
  };
}
