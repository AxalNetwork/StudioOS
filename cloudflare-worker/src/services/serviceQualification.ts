/**
 * D10654 part 2 (#10654): the arithmetic that says whether a service is worth quoting. Pure; no database.
 *
 *   buyer ceiling per case = hourly value x (baseline hours - retained hours - setup hours / N)
 *                            + external cash avoided per case - one-time cash / N
 *
 * for N comparable cases. Everything is whole cents and hundredths of an hour in BigInt, and the ceiling is rounded
 * DOWN to the cent, so a price at the ceiling never leaves the buyer worse off. Time and cash are returned apart and
 * add up to the ceiling exactly.
 *
 * There is no figure at all unless every input is recorded with its source and date, in one currency, for one case or
 * more. Each input at fault is named. A blank is never read as zero.
 */
export const COST_LINES = ['delivery', 'acquisition_losses', 'infrastructure', 'support', 'follow_up'] as const;
export type CostLine = (typeof COST_LINES)[number];
export const HOUR_INPUTS = ['baseline_hours', 'setup_hours'] as const;
export const CASH_INPUTS = ['external_cash_now', 'external_cash_assisted', 'one_time_cash'] as const;

type Dated = { source: string | null; date: string | null };
export type Money = Dated & { cents: number | null; currency: string | null };
export type Hours = Dated & { hours: number | null };
/** A step the buyer's team still does with the service in place. */
export type RetainedStep = Dated & { step: string; who: string | null; hours: number | null };
export type Scope = Record<(typeof HOUR_INPUTS)[number], Hours> & Record<(typeof CASH_INPUTS)[number], Money> & { retained: RetainedStep[] };
export type Costs = Record<CostLine, Money>;
export type Inputs = {
  case_count: Dated & { cases: number | null; window: string | null };
  hourly_value: Money;
  full: Scope;
  /** A named smaller scope, compared only when the full one has no overlap. */
  narrow: (Scope & { label: string }) | null;
  second_purchase: { criterion: string; hours_per_case: number | null; cases: number | null } | null;
};
export type AllCosts = { full: Costs; narrow: Costs | null };

export type Fault = { scope: 'both' | 'full' | 'narrow'; field: string; problem: 'not_recorded' | 'zero' | 'currency' | 'source_missing' | 'date_missing'; currency?: string };
export type Figures = {
  /** Time. Never money. */
  hours_released_per_case: number; hours_released_total: number; retained_hours_per_case: number; setup_hours_per_case: number;
  /** Money. Never the value of time. */
  cash_avoided_per_case_cents: number; one_time_cash_per_case_cents: number; cash_saved_per_case_cents: number;
  time_value_per_case_cents: number; ceiling_cents: number;
};
export type Verdict = 'overlap' | 'narrow_scope' | 'no_viable_overlap' | 'no_recommendation';
export type Evaluation = {
  verdict: Verdict; faults: Fault[]; figures: Figures | null; full_cost_cents: number | null;
  /** The prices that cover the firm's cost and leave the buyer no worse off. Only an overlap has one. */
  room: { from_cents: number; to_cents: number } | null;
  narrow: { label: string; figures: Figures; full_cost_cents: number; room: { from_cents: number; to_cents: number } | null } | null;
};

const hundredths = (hours: number) => BigInt(Math.round(hours * 100));
/** Whole division rounded down, for a positive divisor. */
const floorDiv = (a: bigint, b: bigint) => (a % b !== 0n && a < 0n ? a / b - 1n : a / b);

function dated(v: Dated, at: Pick<Fault, 'scope' | 'field'>): Fault[] {
  return [...(v.source ? [] : [{ ...at, problem: 'source_missing' as const }]), ...(v.date ? [] : [{ ...at, problem: 'date_missing' as const }])];
}
function moneyFaults(m: Money, currency: string, at: Pick<Fault, 'scope' | 'field'>): Fault[] {
  if (m.cents === null || m.currency === null) return [{ ...at, problem: 'not_recorded' }];
  return [...(m.currency === currency ? [] : [{ ...at, problem: 'currency' as const, currency: m.currency }]), ...dated(m, at)];
}
const hourFaults = (h: Hours, at: Pick<Fault, 'scope' | 'field'>): Fault[] => (h.hours === null ? [{ ...at, problem: 'not_recorded' }] : dated(h, at));

function sharedFaults(inputs: Inputs, currency: string): Fault[] {
  const at = { scope: 'both' as const, field: 'case_count' };
  const n = inputs.case_count.cases;
  return [...(n === null ? [{ ...at, problem: 'not_recorded' as const }] : n < 1 ? [{ ...at, problem: 'zero' as const }] : dated(inputs.case_count, at)),
    ...moneyFaults(inputs.hourly_value, currency, { scope: 'both', field: 'hourly_value' })];
}
function scopeFaults(scope: 'full' | 'narrow', s: Scope, costs: Costs | null, currency: string): Fault[] {
  return [
    ...HOUR_INPUTS.flatMap((field) => hourFaults(s[field], { scope, field })),
    // No steps is not "no review": the buyer's own review effort has to be stated, as a step of 0 hours if there is none.
    ...(s.retained.length ? s.retained.flatMap((r) => hourFaults(r, { scope, field: `retained: ${r.step}` })) : [{ scope, field: 'retained', problem: 'not_recorded' as const }]),
    ...CASH_INPUTS.flatMap((field) => moneyFaults(s[field], currency, { scope, field })),
    ...COST_LINES.flatMap((field) => (costs ? moneyFaults(costs[field], currency, { scope, field }) : [{ scope, field, problem: 'not_recorded' as const }])),
  ];
}

/** The figures for one scope whose inputs are all present and in one currency, for `cases` of 1 or more. */
export function figuresFor(scope: Scope, hourlyCents: number, cases: number): Figures {
  const n = BigInt(cases), rate = BigInt(hourlyCents);
  const retained = scope.retained.reduce((sum, r) => sum + hundredths(r.hours!), 0n);
  const setup = hundredths(scope.setup_hours.hours!);
  // Hundredths of an hour over all N cases, so the setup spread is not rounded before it is valued.
  const released = (hundredths(scope.baseline_hours.hours!) - retained) * n - setup;
  const avoided = BigInt(scope.external_cash_now.cents!) - BigInt(scope.external_cash_assisted.cents!);
  const oneTime = BigInt(scope.one_time_cash.cents!);
  const ceiling = floorDiv(rate * released + 100n * (avoided * n - oneTime), 100n * n);
  const cash = floorDiv(avoided * n - oneTime, n);
  return {
    hours_released_per_case: Number(floorDiv(released, n)) / 100,
    hours_released_total: Number(released) / 100,
    retained_hours_per_case: Number(retained) / 100,
    setup_hours_per_case: Math.round(Number(setup) / cases) / 100,
    cash_avoided_per_case_cents: Number(avoided),
    one_time_cash_per_case_cents: Number(avoided - cash),
    cash_saved_per_case_cents: Number(cash),
    time_value_per_case_cents: Number(ceiling - cash),
    ceiling_cents: Number(ceiling),
  };
}

const NONE = { figures: null, full_cost_cents: null, room: null, narrow: null };
const costOf = (c: Costs) => COST_LINES.reduce((sum, line) => sum + c[line].cents!, 0);
/** Owner question 1, option A: any positive gap is an overlap. */
const roomOf = (ceiling: number, cost: number) => (ceiling > cost ? { from_cents: cost, to_cents: ceiling } : null);

export function evaluate(inputs: Inputs, costs: AllCosts, currency: string): Evaluation {
  const shared = sharedFaults(inputs, currency);
  const full = scopeFaults('full', inputs.full, costs.full, currency);
  if (shared.length || full.length) {
    return { verdict: 'no_recommendation', faults: [...shared, ...full, ...(inputs.narrow ? scopeFaults('narrow', inputs.narrow, costs.narrow, currency) : [])], ...NONE };
  }
  const n = inputs.case_count.cases!, rate = inputs.hourly_value.cents!;
  const figures = figuresFor(inputs.full, rate, n);
  const cost = costOf(costs.full);
  const room = roomOf(figures.ceiling_cents, cost);
  const base = { figures, full_cost_cents: cost, room };
  if (room) return { ...base, verdict: 'overlap', faults: [], narrow: null };
  if (!inputs.narrow) return { ...base, verdict: 'no_viable_overlap', faults: [], narrow: null };
  // The full scope does not work. An unfinished smaller scope might, so neither answer can be given yet.
  const faults = scopeFaults('narrow', inputs.narrow, costs.narrow, currency);
  if (faults.length) return { verdict: 'no_recommendation', faults, ...NONE };
  const smaller = figuresFor(inputs.narrow, rate, n);
  const smallerCost = costOf(costs.narrow!);
  const narrow = { label: inputs.narrow.label, figures: smaller, full_cost_cents: smallerCost, room: roomOf(smaller.ceiling_cents, smallerCost) };
  return { ...base, verdict: narrow.room ? 'narrow_scope' : 'no_viable_overlap', faults: [], narrow };
}

/** The same version at other case counts, for the table beside the stepper. */
export function atCaseCounts(inputs: Inputs, costs: AllCosts, currency: string, counts: number[]) {
  return counts.map((cases) => {
    const e = evaluate({ ...inputs, case_count: { ...inputs.case_count, cases } }, costs, currency);
    // The figures of the scope that gave the verdict, as in the list.
    const shown = e.verdict === 'narrow_scope' ? e.narrow! : e;
    return { cases, verdict: e.verdict, scope_label: e.verdict === 'narrow_scope' ? e.narrow!.label : null,
      hours_released_per_case: shown.figures?.hours_released_per_case ?? null, ceiling_cents: shown.figures?.ceiling_cents ?? null, room: shown.room };
  });
}

/**
 * What the buyer would see: the scope on offer, which is the smaller one when only that has an overlap. No parameter
 * carries a cost, a verdict or a margin, and every field is named here.
 */
export function buyerPreview(shared: Pick<Inputs, 'case_count' | 'hourly_value' | 'second_purchase'>, s: Scope, figures: Figures) {
  const src = (v: Dated) => ({ source: v.source, date: v.date });
  return {
    time: { baseline_hours: s.baseline_hours.hours, retained_hours: figures.retained_hours_per_case, setup_hours: s.setup_hours.hours,
      released_per_case: figures.hours_released_per_case, released_total: figures.hours_released_total, cases: shared.case_count.cases },
    cash: { avoided_per_case_cents: figures.cash_avoided_per_case_cents, one_time_cents: s.one_time_cash.cents,
      one_time_per_case_cents: figures.one_time_cash_per_case_cents, saved_per_case_cents: figures.cash_saved_per_case_cents },
    assumptions: {
      hourly_value: { cents: shared.hourly_value.cents, ...src(shared.hourly_value) }, baseline_hours: { hours: s.baseline_hours.hours, ...src(s.baseline_hours) },
      case_count: { cases: shared.case_count.cases, window: shared.case_count.window, ...src(shared.case_count) },
      external_cash_now: { cents: s.external_cash_now.cents, ...src(s.external_cash_now) },
      external_cash_assisted: { cents: s.external_cash_assisted.cents, ...src(s.external_cash_assisted) },
      one_time_cash: { cents: s.one_time_cash.cents, ...src(s.one_time_cash) },
      retained: s.retained.map((r) => ({ step: r.step, who: r.who, hours: r.hours, ...src(r) })),
    },
    second_purchase: shared.second_purchase && { criterion: shared.second_purchase.criterion },
  };
}
