/**
 * D10411 part 2 (#10411) — what a cohort of agent tasks cost per accepted outcome: a pure read model over the groups
 * `taskEvidence.ts` returns and the cost rows already read. No query, no write, no caller yet. A cohort here is a set
 * of parent tasks; it is not the opt-in list in `cohort.ts`.
 *
 * TWO FIGURES, each a variable-cost estimate:
 *   whole_cohort   every cost of every task in the cohort (failed, refused, pending and cancelled work too)
 *                  / tasks with an accepted outcome
 *   accepted_only  every cost of the accepted tasks, their failed attempts included / the same tasks
 * TWO KINDS OF COST, kept apart in each and never added together:
 *   customer_debit          `ai_usage_logs.charged_microusd`: what the member was charged
 *   variable_provider_cost  `ai_usage_logs.est_cost_usd`: the provider estimate, each row rounded to whole micro-USD
 *                           (`Math.round(usd × 1,000,000)`) before it is summed. No sum is taken in dollars.
 * An accepted outcome is a task with a proposal a person accepted or edited. One task is one outcome at most.
 *
 * NOTHING PARTIAL. A figure is `{ available: false, reason }` when any cost it needs is missing: a run whose usage row
 * is gone, a charge not recorded, a hold not settled, an earlier account attempt no link ties to its run, a task with
 * no evidence. A missing cost never makes the figure smaller, and never reads 0.
 *
 * A ZERO PROVIDER ESTIMATE is recorded only when no provider work was billed: a cached answer, or a refusal with no
 * tokens. Any other zero is "not recorded", because the column defaults to 0 (`providerMicro`).
 *
 * Evaluation spend is HQ's, not a customer task's: a cost row an evaluation result names is refused. A cached answer
 * costs what its row says, normally 0. Cancelled work costs what it spent, in the whole cohort's figure.
 *
 * Outside the D4536 skill analytics path, as `taskEvidence.ts` is.
 */
import { TaskEvidenceScopeError, type EvalResultRow, type ProposalRow, type TaskEvidence, type TaskEvidenceResult } from './taskEvidence';

export type CostUsageRow = {
  id: number; charged_microusd: number | null; est_cost_usd: number | null; cached: number; refusal: string | null;
  prompt_tokens: number; completion_tokens: number; reservation_uid: string | null;
};
/** A hold; `execution_id` is the run's uid. */
export type ReservationRow = { uid: string; status: string; execution_id: string | null };
/** The columns read, by table. The test selects exactly these from the migrated schema. */
export const COST_COLUMNS = {
  ai_usage_logs: ['id', 'charged_microusd', 'est_cost_usd', 'cached', 'refusal', 'prompt_tokens', 'completion_tokens', 'reservation_uid'],
  ai_budget_reservations: ['uid', 'status', 'execution_id'],
} as const;

export type CohortCostInput = {
  /** The cohort: the parent tasks asked about. */
  taskIds: number[];
  evidence: TaskEvidenceResult;
  usage: CostUsageRow[];
  reservations: ReservationRow[];
  /** The proposals the evidence was grouped from: a task's later proposal can be the accepted one. */
  proposals: Pick<ProposalRow, 'uid' | 'status'>[];
  evalResults?: EvalResultRow[];
};

export type CostReason =
  | 'no_accepted_outcome' | 'task_without_evidence' | 'outcome_not_read' | 'usage_links_disagree'
  | 'earlier_account_attempt' | 'cost_row_missing' | 'charge_not_recorded' | 'provider_cost_not_recorded' | 'sum_out_of_range';
export type UnitCost =
  | { available: true; per_accepted_microusd: number; total_microusd: number }
  | { available: false; reason: CostReason };
export type CostCoverage = {
  /** Tasks this coverage is over. */
  tasks: number;
  /** Tasks whose every cost row is here, with both kinds of cost recorded. */
  every_cost_row_recorded: number;
  /** Tasks with a cost row missing. */
  cost_row_missing: number;
  /** Tasks with a charge that is NULL, or whose hold is not settled. */
  charge_not_recorded: number;
  provider_cost_not_recorded: number;
  /** Tasks whose run tried another account first; no link ties that attempt's rows to the run. */
  earlier_account_attempt: number;
  /** Tasks in the cohort with no evidence group, or a proposal whose status was not read. */
  unattributed: number;
};
export type CostFigure = {
  label: 'variable_cost_estimate';
  numerator: 'every_cost_of_every_task_in_the_cohort' | 'every_cost_of_the_accepted_tasks';
  denominator: 'tasks_with_an_accepted_or_edited_proposal';
  accepted: number;
  customer_debit: UnitCost;
  variable_provider_cost: UnitCost;
  coverage: CostCoverage;
};
export type CohortCost = {
  whole_cohort: CostFigure;
  accepted_only: CostFigure;
  /** Usage and guard rows of the scope that no link ties to any task. Outside every figure, so counted here. */
  unattributed_cost_rows: number;
};

const KEPT = new Set(['accepted', 'edited']);
/** Run states that can be reached with no model call, so a run in one may truly have no usage row. */
const NO_CALL = new Set(['admitted', 'refused', 'cancelled', 'halted', 'scope_moved']);
const OPEN_HOLD = new Set(['pending', 'review']);

/** A row's charge in micro-USD, or null when it is not recorded. */
const chargeMicro = (r: CostUsageRow): number | null =>
  (r.charged_microusd != null && Number.isSafeInteger(r.charged_microusd) && r.charged_microusd >= 0 ? r.charged_microusd : null);

/** A row's provider estimate in whole micro-USD, or null when a stored value does not say what it cost. */
export function providerMicro(r: CostUsageRow): number | null {
  const usd = r.est_cost_usd;
  if (usd == null || !Number.isFinite(usd) || usd < 0) return null;
  if (usd > 0) { const v = Math.round(usd * 1_000_000); return Number.isSafeInteger(v) ? v : null; }
  const tokens = Number(r.prompt_tokens) + Number(r.completion_tokens);
  return Number(r.cached) === 1 || (r.refusal != null && tokens === 0) ? 0 : null;
}

type TaskCost = {
  accepted: boolean; unattributed: boolean; outcomeUnread: boolean; missing: boolean; fallback: boolean;
  /** null: at least one of its rows does not record it. */
  charge: number | null; provider: number | null;
};

/** The cost of a cohort per accepted outcome; see the header for every rule. */
export function cohortCost(input: CohortCostInput): CohortCost {
  const { evidence } = input;
  const usage = new Map(input.usage.map((u) => [u.id, u]));
  for (const e of input.evalResults ?? []) if (e.usage_log_id != null && usage.has(e.usage_log_id)) throw new TaskEvidenceScopeError('usage', e.usage_log_id);
  const groups = new Map(evidence.parents.map((g) => [g.task.id, g]));
  const status = new Map(input.proposals.map((p) => [p.uid, p.status]));
  const holds = new Map(input.reservations.map((h) => [h.uid, h]));
  const holdsOf = new Map<string, ReservationRow[]>();
  for (const h of input.reservations) if (h.execution_id) holdsOf.set(h.execution_id, [...(holdsOf.get(h.execution_id) ?? []), h]);

  const costOf = (g: TaskEvidence): TaskCost => {
    const uids = [g.proposal?.uid, ...g.other_proposals].filter((x): x is string => !!x);
    const rows = [...new Set([...g.usage, ...g.guards])].map((id) => usage.get(id));
    const linked = new Set(g.usage);
    // A run that names a usage row the read does not hold, or that must have called a model and names none.
    const runMissing = g.attempts.some((a) => (a.usage_log_id != null
      ? !linked.has(a.usage_log_id)
      : !NO_CALL.has(a.status) || (holdsOf.get(a.uid) ?? []).some((h) => h.status !== 'refunded')));
    // A proposal is written from a model's answer, so a task that has one has at least one usage row.
    const missing = runMissing || rows.some((r) => !r) || (uids.length > 0 && g.usage.length === 0);
    const open = g.attempts.some((a) => (holdsOf.get(a.uid) ?? []).some((h) => OPEN_HOLD.has(h.status)))
      || rows.some((r) => r?.reservation_uid != null && OPEN_HOLD.has(holds.get(r.reservation_uid)?.status ?? ''));
    const sum = (of: (r: CostUsageRow) => number | null) => rows.reduce<number | null>((n, r) => {
      const v = r ? of(r) : 0; // a row that is gone is `missing`, reported as that
      return n == null || v == null ? null : n + v;
    }, 0);
    return {
      accepted: uids.some((u) => KEPT.has(status.get(u) ?? '')), unattributed: false, outcomeUnread: uids.some((u) => !status.has(u)),
      missing, fallback: g.account_fallbacks > 0, charge: open ? null : sum(chargeMicro), provider: sum(providerMicro),
    };
  };
  const cohort = [...new Set(input.taskIds)].map((id): TaskCost => {
    const g = groups.get(id);
    return g ? costOf(g) : { accepted: false, unattributed: true, outcomeUnread: false, missing: false, fallback: false, charge: null, provider: null };
  });
  // A cost row whose links name two tasks belongs to one of them, and nothing says which.
  const disagree = evidence.unattributed.some((u) => u.kind === 'usage' && u.why === 'links_disagree');
  // A task whose outcome is unknown could be an accepted one, so it holds back both figures.
  const unknown: CostReason | null = cohort.some((t) => t.unattributed) ? 'task_without_evidence'
    : cohort.some((t) => t.outcomeUnread) ? 'outcome_not_read' : null;
  const accepted = cohort.filter((t) => t.accepted);

  const figure = (tasks: TaskCost[], numerator: CostFigure['numerator']): CostFigure => {
    const known = tasks.filter((t) => !t.unattributed);
    const unit = (of: (t: TaskCost) => number | null, unrecorded: CostReason): UnitCost => {
      const reason: CostReason | null = unknown
        ?? (accepted.length === 0 ? 'no_accepted_outcome'
          : disagree ? 'usage_links_disagree'
            : tasks.some((t) => t.fallback) ? 'earlier_account_attempt'
              : tasks.some((t) => t.missing) ? 'cost_row_missing'
                : tasks.some((t) => of(t) == null) ? unrecorded : null);
      if (reason) return { available: false, reason };
      const total = tasks.reduce((n, t) => n + of(t)!, 0);
      if (!Number.isSafeInteger(total)) return { available: false, reason: 'sum_out_of_range' };
      return { available: true, per_accepted_microusd: Math.round(total / accepted.length), total_microusd: total };
    };
    const count = (f: (t: TaskCost) => boolean) => known.filter(f).length;
    return {
      label: 'variable_cost_estimate', numerator, denominator: 'tasks_with_an_accepted_or_edited_proposal', accepted: accepted.length,
      customer_debit: unit((t) => t.charge, 'charge_not_recorded'),
      variable_provider_cost: unit((t) => t.provider, 'provider_cost_not_recorded'),
      coverage: {
        tasks: tasks.length,
        every_cost_row_recorded: count((t) => !t.missing && !t.fallback && t.charge != null && t.provider != null),
        cost_row_missing: count((t) => t.missing),
        charge_not_recorded: count((t) => t.charge == null),
        provider_cost_not_recorded: count((t) => t.provider == null),
        earlier_account_attempt: count((t) => t.fallback),
        unattributed: tasks.filter((t) => t.unattributed || t.outcomeUnread).length,
      },
    };
  };
  return {
    whole_cohort: figure(cohort, 'every_cost_of_every_task_in_the_cohort'),
    accepted_only: figure(accepted, 'every_cost_of_the_accepted_tasks'),
    unattributed_cost_rows: evidence.unattributed.filter((u) => u.kind === 'usage' || u.kind === 'guard').length,
  };
}
