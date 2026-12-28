/**
 * Build queue #121 — derived SaaS metrics from the snapshot series.
 *
 * Pure functions over `project_metrics` rows. No I/O, no clock.
 *
 * SCHEMA NOTE, AND THE PREVIOUS ONE WAS WRONG IN THE WAY THAT MATTERED. It said
 * `metrics_snapshots` had two definitions — "the production
 * `sql/schema_baseline.sql` shape (project_id, snapshot_date, mrr, active_users,
 * …)" and an unused generic series — and concluded "The LIVE one is the legacy
 * lineage: it is what `ensureMetricsSnapshotsSchema()` in routes/progress.ts
 * creates and self-heals, and what every metrics handler reads."
 *
 * Every clause of that was false about production. The baseline's
 * `metrics_snapshots` is the DEAL shape (`deal_id NOT NULL`, `key_metrics`,
 * `traction_score`, `ai_review`), created at runtime by `routes/pipeline.ts`. It
 * has no `project_id` and no `mrr`. `ensureMetricsSnapshotsSchema` did not create
 * that shape either: against an existing table it took its ALTER branch and added
 * ten metric columns, and its required list never included `project_id`, `mrr`,
 * `active_users`, `notes` or `source`. So "what every metrics handler reads" was
 * a table those handlers could not read — every statement threw `no such column:
 * project_id`, and this note is why nobody looked.
 *
 * Migration 249 gives the per-project series its own table, `project_metrics`,
 * with exactly the shape the handlers already wrote. This module targets that.
 * `metrics_snapshots` keeps its per-deal traction records and its own readers
 * (`pipeline.ts`, `services/tractionSnapshots.ts`); the two no longer share a
 * name. See D87.
 *
 * Every function returns null rather than a plausible number when the
 * inputs cannot support the calculation. That matters more here than
 * almost anywhere else in the product: these figures go into investor
 * updates and board packs, and a fabricated burn multiple is a number
 * someone will repeat in a room.
 */

export interface Snapshot {
  snapshot_date: string;
  mrr?: number | null;
  arr?: number | null;
  cac?: number | null;
  ltv?: number | null;
  monthly_churn_pct?: number | null;
  active_users?: number | null;
  new_users?: number | null;
  /** Board-reporting metrics (migration 173). */
  net_burn?: number | null;
  cash_balance?: number | null;
  headcount?: number | null;
  nrr_pct?: number | null;
  paying_accounts?: number | null;
}

function n(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const x = Number(v);
  return Number.isFinite(x) ? x : null;
}
function round(v: number, digits = 2): number {
  const f = Math.pow(10, digits);
  return Math.round(v * f) / f;
}

/** Chronological, malformed dates dropped. */
export function sortSeries(rows: Snapshot[]): Snapshot[] {
  return (rows || [])
    .filter(r => r && !Number.isNaN(Date.parse(String(r.snapshot_date))))
    .slice()
    .sort((a, b) => Date.parse(a.snapshot_date) - Date.parse(b.snapshot_date));
}

/**
 * Period-over-period growth as a PERCENT.
 *
 * Growth from zero is null, not "infinite" and not 100%: a company
 * going 0 → 10k grew by an undefined multiple, and rendering ∞ or a
 * made-up figure in an investor update is worse than an em-dash.
 * A decline from a positive base is a real negative number.
 */
export function growthPct(current: number | null, previous: number | null): number | null {
  const c = n(current), p = n(previous);
  if (c === null || p === null) return null;
  if (p === 0) return null;
  if (p < 0) return null; // a negative base makes the ratio meaningless
  return round(((c - p) / p) * 100);
}

/**
 * Compound monthly growth rate across the whole series, as a percent.
 * Uses first and last non-null MRR and the number of periods BETWEEN
 * them — not the row count, which would understate growth by one
 * period.
 */
export function cmgrPct(rows: Snapshot[]): number | null {
  const s = sortSeries(rows).filter(r => n(r.mrr) !== null);
  if (s.length < 2) return null;
  const first = n(s[0].mrr)!;
  const last = n(s[s.length - 1].mrr)!;
  const periods = s.length - 1;
  if (first <= 0 || last <= 0 || periods <= 0) return null;
  return round((Math.pow(last / first, 1 / periods) - 1) * 100);
}

/**
 * LTV:CAC. The convention investors quote is a bare ratio ("3.1x"),
 * and the healthy floor is generally taken as 3. Null when CAC is zero
 * or missing — an "infinite" LTV:CAC is a data problem, not a triumph.
 */
export function ltvCac(ltv: number | null, cac: number | null): number | null {
  const l = n(ltv), c = n(cac);
  if (l === null || c === null || c <= 0 || l < 0) return null;
  return round(l / c);
}

/**
 * CAC payback in MONTHS: how long the gross profit on a new customer
 * takes to repay its acquisition cost.
 *
 *   payback = CAC / (monthly ARPA × gross margin)
 *
 * Gross margin defaults to 1.0 (i.e. revenue-basis payback) when not
 * supplied, and the caller is expected to say which basis it used —
 * a revenue-basis payback flatters a low-margin business badly.
 */
export function cacPaybackMonths(
  cac: number | null,
  monthlyArpa: number | null,
  grossMargin = 1,
): number | null {
  const c = n(cac), a = n(monthlyArpa), g = n(grossMargin);
  if (c === null || a === null || g === null) return null;
  if (a <= 0 || g <= 0 || c < 0) return null;
  return round(c / (a * g), 1);
}

/**
 * Burn multiple = net burn ÷ net new ARR (Sacks). How many dollars
 * burned per dollar of new recurring revenue; lower is better, under
 * 1.0 is exceptional, over 3 is a warning.
 *
 * Null when net new ARR is zero or negative: burning while shrinking
 * has no meaningful multiple, and dividing by a negative would produce
 * a *better-looking* number the worse the quarter got. The caller
 * should present that case as "not meaningful", never as a figure.
 */
export function burnMultiple(netBurn: number | null, netNewArr: number | null): number | null {
  const b = n(netBurn), a = n(netNewArr);
  if (b === null || a === null) return null;
  if (a <= 0) return null;
  if (b <= 0) return 0; // cash-flow positive while growing
  return round(b / a);
}

/**
 * Rule of 40: growth rate % + profit margin %. Both arguments are
 * percents, and the margin is normally free-cash-flow or EBITDA margin
 * (negative while burning).
 */
export function ruleOf40(growthRatePct: number | null, profitMarginPct: number | null): number | null {
  const g = n(growthRatePct), m = n(profitMarginPct);
  if (g === null || m === null) return null;
  return round(g + m);
}

/**
 * Annualised retention implied by a monthly churn percentage.
 * A 5%/month churn is not 60% annual retention — it compounds to about
 * 54%. Getting this wrong overstates retention every time.
 */
export function annualRetentionPct(monthlyChurnPct: number | null): number | null {
  const c = n(monthlyChurnPct);
  if (c === null || c < 0 || c >= 100) return null;
  return round(Math.pow(1 - c / 100, 12) * 100, 1);
}

/**
 * Months of runway at the current burn.
 *
 * Derived, never stored: the design labels runway "Derived" for a
 * reason, and a stored copy would drift from the cash and burn printed
 * beside it in the same board pack.
 *
 * Null — not Infinity, and not some large sentinel — when burn is zero
 * or negative. A profitable month does not mean infinite runway; it
 * means runway is not the right question, and a board pack claiming
 * ∞ months would be read as a claim rather than as an absence.
 */
export function runwayMonths(cash: number | null, netBurn: number | null): number | null {
  const c = n(cash), b = n(netBurn);
  if (c === null || b === null) return null;
  if (b <= 0) return null;
  if (c < 0) return 0;
  return round(c / b, 1);
}

/**
 * D10478 (#10478) — the one runway read. Raise, Grow and the investor report
 * all call `runwayOf`, so the same dated cash and burn give the same months,
 * the same two input dates and the same rule name everywhere.
 *
 *   latest_cash_over_latest_burn   the default: the latest recorded cash over
 *                                  the latest recorded monthly net burn, each
 *                                  with its own date.
 *   bank_three_month_average       a named variant: the bank's cash over the
 *                                  average net burn of the three full months
 *                                  before the read; its burn is dated the last
 *                                  day of the last of those months.
 *   forward_three_month_average    a named variant (#10639): the same cash over
 *                                  the average net burn an assumption revision
 *                                  plans for the three months after it; its
 *                                  burn is dated the last day of the third.
 *                                  Modelled, and never shown as the default.
 *
 * The months are `runwayMonths` (one decimal; negative cash is 0; burn of zero
 * or less is null, "does not apply"). The figure is only as current as its
 * older input, so `as_of` is the earlier of the two dates, and
 * `differs_from_latest_snapshot` is true when cash and burn were not recorded
 * on the same day; `dates` then names both.
 */
export const RUNWAY_RULES = ['latest_cash_over_latest_burn', 'bank_three_month_average', 'forward_three_month_average'] as const;
export type RunwayRule = typeof RUNWAY_RULES[number];
export const RUNWAY_DEFAULT_RULE: RunwayRule = 'latest_cash_over_latest_burn';

export interface DatedFigure { value: number | null; as_of: string | null }

export interface RunwayRead {
  months: number | null;
  cash_as_of: string | null;
  burn_as_of: string | null;
  /** The earlier of the two input dates: the figure is no newer than its older input. */
  as_of: string | null;
  rule: RunwayRule;
  /** True when cash and burn come from different days, not one snapshot. */
  differs_from_latest_snapshot: boolean;
  /** Why there are no months: an input is missing, or nothing burns. */
  reason: 'needs_cash' | 'needs_burn' | 'not_burning' | null;
  /** The line a reader sees: which dates the figure was worked out from. */
  dates: string;
}

export function runwayOf(cash: DatedFigure, burn: DatedFigure, rule: RunwayRule = RUNWAY_DEFAULT_RULE): RunwayRead {
  const c = n(cash.value), b = n(burn.value);
  const cashAsOf = cash.as_of ?? null, burnAsOf = burn.as_of ?? null;
  const known = [cashAsOf, burnAsOf].filter((d): d is string => !!d).sort();
  const differs = !!cashAsOf && !!burnAsOf && cashAsOf !== burnAsOf;
  const months = runwayMonths(c, b);
  const reason = c === null ? 'needs_cash' : b === null ? 'needs_burn' : months === null ? 'not_burning' : null;
  const variant = rule === 'bank_three_month_average' ? ' (the average of the last 3 full months)'
    : rule === 'forward_three_month_average' ? ' (the planned average of the next 3 months)' : '';
  const dates = differs
    ? `Runway uses cash as of ${cashAsOf} and burn${variant} as of ${burnAsOf}.`
    : `Runway uses cash and burn${variant} as of ${known[0] ?? 'a date not recorded'}.`;
  return { months, cash_as_of: cashAsOf, burn_as_of: burnAsOf, as_of: known[0] ?? null, rule, differs_from_latest_snapshot: differs, reason, dates };
}

/** The bank variant's burn date: the last day of the month before `day`'s month (the last full month averaged). */
export function bankBurnAsOf(day: string): string {
  const y = Number(day.slice(0, 4)), m = Number(day.slice(5, 7)) - 1;
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

export interface MetricsSummary {
  as_of: string | null;
  mrr: number | null;
  arr: number | null;
  /** MRR growth vs the previous snapshot. */
  mrr_growth_pct: number | null;
  /** Compound monthly growth across the whole series. */
  cmgr_pct: number | null;
  active_users: number | null;
  user_growth_pct: number | null;
  ltv_cac: number | null;
  cac_payback_months: number | null;
  monthly_churn_pct: number | null;
  annual_retention_pct: number | null;
  /** Board-reporting metrics, straight off the latest snapshot. */
  net_burn: number | null;
  cash_balance: number | null;
  headcount: number | null;
  nrr_pct: number | null;
  paying_accounts: number | null;
  /** cash ÷ net burn. Derived, never stored. */
  runway_months: number | null;
  /** Count of snapshots the summary was derived from. */
  snapshot_count: number;
  /** Metrics that could not be computed, and why — shown, not hidden. */
  unavailable: Array<{ metric: string; reason: string }>;
}

/**
 * Roll the series into the KPI board summary.
 *
 * `unavailable` is part of the contract: a founder looking at a blank
 * metric should be told it needs CAC on the latest snapshot, not left
 * to guess whether the number is zero, broken, or missing.
 */
export function summarise(rows: Snapshot[]): MetricsSummary {
  const s = sortSeries(rows);
  const unavailable: Array<{ metric: string; reason: string }> = [];
  const latest = s.length > 0 ? s[s.length - 1] : null;
  const prev = s.length > 1 ? s[s.length - 2] : null;

  const mrr = latest ? n(latest.mrr) : null;
  // ARR is stored when given, else derived from MRR — the 12x identity
  // is definitional, not an estimate.
  const arr = latest ? (n(latest.arr) ?? (mrr !== null ? round(mrr * 12) : null)) : null;

  const mrrGrowth = growthPct(mrr, prev ? n(prev.mrr) : null);
  if (mrrGrowth === null) {
    unavailable.push({
      metric: 'mrr_growth_pct',
      reason: s.length < 2 ? 'Needs at least two snapshots.' : 'The previous period had no positive MRR to grow from.',
    });
  }

  const cmgr = cmgrPct(s);
  if (cmgr === null && s.length >= 2) {
    unavailable.push({ metric: 'cmgr_pct', reason: 'Needs positive MRR at both the start and end of the series.' });
  }

  const users = latest ? n(latest.active_users) : null;
  const userGrowth = growthPct(users, prev ? n(prev.active_users) : null);

  const lc = latest ? ltvCac(n(latest.ltv), n(latest.cac)) : null;
  if (lc === null) {
    unavailable.push({ metric: 'ltv_cac', reason: 'Needs both LTV and a CAC greater than zero on the latest snapshot.' });
  }

  // ARPA from MRR ÷ active users — the only basis available from this
  // table. Documented so nobody mistakes it for a blended ACV.
  const arpa = mrr !== null && users !== null && users > 0 ? mrr / users : null;
  const payback = latest ? cacPaybackMonths(n(latest.cac), arpa) : null;
  if (payback === null) {
    unavailable.push({
      metric: 'cac_payback_months',
      reason: 'Needs CAC plus MRR and active users on the latest snapshot (ARPA is derived from those).',
    });
  }

  const churn = latest ? n(latest.monthly_churn_pct) : null;
  const retention = annualRetentionPct(churn);
  if (retention === null) {
    unavailable.push({ metric: 'annual_retention_pct', reason: 'Needs a monthly churn rate between 0 and 100 on the latest snapshot.' });
  }

  const netBurn = latest ? n(latest.net_burn) : null;
  const cashBalance = latest ? n(latest.cash_balance) : null;
  const runway = runwayMonths(cashBalance, netBurn);
  if (runway === null) {
    unavailable.push({
      metric: 'runway_months',
      reason: netBurn !== null && netBurn <= 0
        ? 'The latest snapshot is not burning cash, so runway does not apply.'
        : 'Needs both cash on hand and a positive net burn on the latest snapshot.',
    });
  }

  return {
    as_of: latest ? latest.snapshot_date : null,
    mrr, arr,
    mrr_growth_pct: mrrGrowth,
    cmgr_pct: cmgr,
    active_users: users,
    user_growth_pct: userGrowth,
    ltv_cac: lc,
    cac_payback_months: payback,
    monthly_churn_pct: churn,
    annual_retention_pct: retention,
    net_burn: netBurn,
    cash_balance: cashBalance,
    headcount: latest ? n(latest.headcount) : null,
    nrr_pct: latest ? n(latest.nrr_pct) : null,
    paying_accounts: latest ? n(latest.paying_accounts) : null,
    runway_months: runway,
    snapshot_count: s.length,
    unavailable,
  };
}

/**
 * A compact series for sparklines: one point per snapshot, nulls kept
 * as nulls so a chart shows a GAP rather than interpolating a straight
 * line through a month nobody reported.
 */
export function sparkline(rows: Snapshot[], field: keyof Snapshot = 'mrr'): Array<{ date: string; value: number | null }> {
  return sortSeries(rows).map(r => ({ date: r.snapshot_date, value: n(r[field] as unknown) }));
}
