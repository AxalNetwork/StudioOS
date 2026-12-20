/**
 * Build queue #125 — portfolio performance engine.
 *
 * Pure functions only: dated cash flows in, fund metrics out. No D1, no
 * env, no I/O — the route layer assembles the cash flows and calls in
 * here, and the test file pins the arithmetic against worked examples.
 *
 * Definitions follow ILPA reporting conventions:
 *
 *   Paid-in (PIC)  Σ contributions (capital actually deployed)
 *   Distributed    Σ distributions (realisations returned)
 *   NAV / RV       Σ carrying value of unrealised positions (latest mark)
 *   DPI            distributed / paid-in            "cash back"
 *   RVPI           NAV / paid-in                    "cash still on the table"
 *   TVPI           (distributed + NAV) / paid-in    = DPI + RVPI
 *   MOIC           (distributed + NAV) / paid-in, gross of fees
 *   IRR            money-weighted return on dated flows (XIRR)
 *
 * TVPI and MOIC share a formula here on purpose: the platform holds
 * gross deployed cost, not fee-and-carry-adjusted LP capital. The route
 * labels MOIC "gross" and does NOT claim TVPI is net — see the
 * `basis` field returned by computeFundMetrics.
 *
 * D4644 (#4644) — the supported domain, and what each answer means.
 *
 * A return is one of three things, and they are never collapsed into a
 * bare null:
 *
 *   computed     a real rate or ratio, zero included. Zero is a RECORDED
 *                return (capital back and no more), not a missing one.
 *   total_loss   capital was deployed and nothing came back: no
 *                distribution and no carrying value. Reported as -1
 *                (-100%), the ILPA convention, because the fund did not
 *                fail to have a return, it lost everything. The solver
 *                cannot reach it: its floor is -99.99%, and a terminal
 *                value of exactly zero has no interior root.
 *   unavailable  the inputs do not define a return. `*_reason` says which:
 *                  no_flows          nothing recorded yet
 *                  single_flow       one dated flow; a rate needs two points
 *                  no_contribution   money came back with no capital in
 *                  no_paid_in        a ratio with a zero denominator
 *                  outside_bracket   no root in [-99.99%, +1000%]
 *                  not_a_number      a flow's date or amount is unusable
 *
 * The unit does not change here: IRR stays a FRACTION (0.1 is ten per
 * cent) and `frontend/src/lib/rate.js` formats it, as D4619 settled. The
 * states are additive fields beside it, so a caller that reads only `irr`
 * behaves exactly as it did.
 */

export type CashFlowKind = 'contribution' | 'distribution';

// ---------- money in minor units (D10457) ----------

/**
 * D10457 (#10457): the currency every portfolio row carries until a writer
 * accepts another. Migration 168's header states the stored amounts are dollars.
 */
export const PORTFOLIO_CURRENCY = 'USD';

/**
 * Major units (dollars) to integer minor units (cents), the migration's own
 * rule: times 100, binary float noise washed at the sixth decimal place of a
 * cent, then rounded half away from zero. So 0.30000000000000004 is 30 and
 * 1.005 (stored as 1.00499999…) is 101. A null, a blank or a value that is
 * not a number is null, never 0.
 */
export function toMinorUnits(major: unknown): number | null {
  if (major === null || major === undefined || major === '') return null;
  const n = Number(major);
  if (!Number.isFinite(n)) return null;
  const washed = Number((Math.abs(n) * 100).toFixed(6));
  const minor = Math.floor(washed + 0.5);
  return n < 0 ? -minor : minor;
}

/** Integer minor units back to major units, for a response that keeps its dollar fields. Null stays null. */
export function fromMinorUnits(minor: unknown): number | null {
  if (minor === null || minor === undefined || minor === '') return null;
  const n = Number(minor);
  return Number.isInteger(n) ? n / 100 : null;
}

/**
 * D10457: the one currency a total is in, or why it cannot be totalled. A
 * total across two currencies is refused, never summed; a row with no
 * currency recorded is not guessed at here (the migration set every row).
 */
export function singleCurrency(currencies: Iterable<unknown>): { ok: true; currency: string } | { ok: false; currencies: string[] } {
  const seen = new Set<string>();
  for (const c of currencies) if (c !== null && c !== undefined && c !== '') seen.add(String(c));
  if (seen.size > 1) return { ok: false, currencies: [...seen].sort() };
  return { ok: true, currency: seen.size ? [...seen][0] : PORTFOLIO_CURRENCY };
}

export interface CashFlow {
  /** ISO date (YYYY-MM-DD) or anything Date can parse. */
  date: string;
  /** Positive magnitude; direction comes from `kind`, never from sign. */
  amount: number;
  kind: CashFlowKind;
}

/** D4644: which of the three answers a return metric gave. */
export type ReturnState = 'computed' | 'total_loss' | 'unavailable';

/** D4644: why a return is unavailable. Null whenever the state is not `unavailable`. */
export type ReturnReason =
  | 'no_flows'
  | 'single_flow'
  | 'no_contribution'
  | 'no_paid_in'
  | 'outside_bracket'
  | 'not_a_number';

export interface ReturnFigure {
  /** A fraction for rates, a multiple for ratios. Null only when unavailable. */
  value: number | null;
  state: ReturnState;
  reason: ReturnReason | null;
}

export interface FundMetrics {
  paid_in: number;
  distributed: number;
  nav: number;
  total_value: number;
  dpi: number | null;
  rvpi: number | null;
  tvpi: number | null;
  moic: number | null;
  irr: number | null;
  /** Honest labelling for the UI's methodology tooltip. */
  basis: 'gross';
  /**
   * D4644: the same five figures with their state and reason. The flat fields
   * above stay a fraction or a multiple and are what existing callers read;
   * these say whether a null is "nothing recorded", "a total loss" or
   * "undefined on these inputs", and why.
   */
  returns: {
    irr: ReturnFigure;
    dpi: ReturnFigure;
    rvpi: ReturnFigure;
    tvpi: ReturnFigure;
    moic: ReturnFigure;
  };
  /** Inputs that produced the numbers, so the UI can show its work. */
  flow_count: number;
  first_flow_date: string | null;
  as_of: string | null;
}

const MS_PER_DAY = 86_400_000;
const DAYS_PER_YEAR = 365;

function toTime(d: string): number {
  const t = Date.parse(d);
  return Number.isNaN(t) ? NaN : t;
}

/** Sum of flows discounted to the first flow's date at annual rate `r`. */
function npvAt(rate: number, flows: Array<{ t: number; amount: number }>, t0: number): number {
  let acc = 0;
  for (const f of flows) {
    const years = (f.t - t0) / MS_PER_DAY / DAYS_PER_YEAR;
    acc += f.amount / Math.pow(1 + rate, years);
  }
  return acc;
}

/**
 * XIRR over irregularly dated flows. Contributions are negative (money
 * out), distributions and the terminal NAV positive (money in).
 *
 * Bisection rather than Newton-Raphson: slower to converge but it cannot
 * diverge or land on a spurious root, which matters when a fund has a
 * short history and a lumpy flow schedule. Returns null when no sign
 * change exists (all-in or all-out), when the series is degenerate, or
 * when no root is bracketed inside [-99%, +1000%] — a null renders as
 * "—" rather than a fabricated rate.
 */
export function xirr(flows: Array<{ date: string; amount: number }>): number | null {
  return xirrDetail(flows).value;
}

/**
 * D4644: `xirr` with its reason. The rate is identical; this says why there
 * isn't one when there isn't, instead of returning a null that means six
 * different things. `xirr` is the thin wrapper above, so existing callers and
 * the worked examples they pin are untouched.
 *
 * Note this function never reports `total_loss`: it sees only signed flows, and
 * cannot tell "nothing came back" from "the caller left the terminal value
 * out". `computeFundMetrics` owns that judgement, because it knows the NAV.
 */
export function xirrDetail(flows: Array<{ date: string; amount: number }>): ReturnFigure {
  const supplied = flows.length;
  const parsed = flows
    .map(f => ({ t: toTime(f.date), amount: Number(f.amount) }))
    .filter(f => Number.isFinite(f.t) && Number.isFinite(f.amount) && f.amount !== 0)
    .sort((a, b) => a.t - b.t);
  if (parsed.length < 2) {
    // Told apart so a caller can say "nothing is recorded" rather than
    // "these dates are unusable", which are different problems to fix.
    if (supplied === 0) return unavailable('no_flows');
    if (supplied > parsed.length && parsed.length === 0) return unavailable('not_a_number');
    return unavailable(parsed.length === 0 ? 'no_flows' : 'single_flow');
  }
  const hasNeg = parsed.some(f => f.amount < 0);
  const hasPos = parsed.some(f => f.amount > 0);
  // No capital out: a return on nothing. No money in: the caller's business
  // (computeFundMetrics reads it as a total loss when the NAV is zero too).
  if (!hasNeg) return unavailable('no_contribution');
  if (!hasPos) return unavailable('outside_bracket');

  const t0 = parsed[0].t;
  const LO = -0.9999; // -99.99%: total loss floor
  const HI = 10;      // +1000%: anything above this is noise, not a return
  let lo = LO, hi = HI;
  let fLo = npvAt(lo, parsed, t0);
  // The upper bracket's NPV is needed only to confirm a root is bracketed
  // before the loop starts. Inside the loop the sign test is always taken
  // against fLo, so the upper value is never re-read — hence a const, and
  // no dead store when `hi` moves.
  const fHiInitial = npvAt(hi, parsed, t0);
  if (!Number.isFinite(fLo) || !Number.isFinite(fHiInitial)) return unavailable('not_a_number');
  if (fLo * fHiInitial > 0) return unavailable('outside_bracket'); // no root bracketed in range

  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    const fMid = npvAt(mid, parsed, t0);
    if (!Number.isFinite(fMid)) return unavailable('not_a_number');
    if (Math.abs(fMid) < 1e-9 || (hi - lo) < 1e-9) return computed(round4(mid));
    if (fLo * fMid < 0) hi = mid;
    else { lo = mid; fLo = fMid; }
  }
  return computed(round4((lo + hi) / 2));
}

function round4(n: number): number { return Math.round(n * 10000) / 10000; }

// D4644: the three answers, built in one place so no caller invents a fourth.
function computed(value: number): ReturnFigure { return { value, state: 'computed', reason: null }; }
function unavailable(reason: ReturnReason): ReturnFigure { return { value: null, state: 'unavailable', reason }; }
/** Capital deployed, nothing back: -100%, the ILPA convention (D4644). */
function totalLoss(): ReturnFigure { return { value: -1, state: 'total_loss', reason: null }; }

/**
 * A ratio and why it has no value. A zero numerator over a positive
 * denominator is a RECORDED zero (nothing distributed yet is a real DPI of
 * zero); only a non-positive denominator makes it undefined.
 */
function ratioFigure(numerator: number, denominator: number): ReturnFigure {
  if (!(denominator > 0)) return unavailable('no_paid_in');
  if (!Number.isFinite(numerator)) return unavailable('not_a_number');
  return computed(Math.round((numerator / denominator) * 10000) / 10000);
}
function ratio(numerator: number, denominator: number): number | null {
  return ratioFigure(numerator, denominator).value;
}

/**
 * Fund-level metrics from dated cash flows plus the current carrying
 * value of unrealised positions.
 *
 * `asOf` dates the terminal NAV for the IRR calculation; it defaults to
 * the last flow date. The caller passes today's date in production —
 * this function never reads the clock, so the same inputs always
 * produce the same output (and the tests stay deterministic).
 */
export function computeFundMetrics(
  flows: CashFlow[],
  nav: number,
  asOf?: string,
): FundMetrics {
  const minorFlows: MinorCashFlow[] = [];
  for (const f of flows) {
    const minor = toMinorUnits(f.amount);
    if (minor != null) minorFlows.push({ date: f.date, amount_minor: minor, kind: f.kind });
  }
  return computeFundMetricsMinor(minorFlows, toMinorUnits(nav) ?? 0, asOf);
}

/** A dated flow in integer minor units (D10457). Positive magnitude; direction comes from `kind`. */
export interface MinorCashFlow {
  date: string;
  amount_minor: number;
  kind: CashFlowKind;
}

/**
 * D10457 (#10457): `computeFundMetrics` over integer minor units. Paid-in,
 * distributed, NAV and total value are summed as integers, and the ratios are
 * taken from those integers; only the reported amounts are turned back into
 * dollars, so the response keeps its fields and units. The IRR solver still
 * sees dollars, as it always has.
 */
export function computeFundMetricsMinor(
  flows: MinorCashFlow[],
  navMinor: number,
  asOf?: string,
): FundMetrics {
  const clean = flows
    .filter(f => Number.isInteger(Number(f.amount_minor)) && Number(f.amount_minor) > 0 && Number.isFinite(toTime(f.date)))
    .map(f => ({ date: f.date, kind: f.kind, minor: Number(f.amount_minor), amount: fromMinorUnits(f.amount_minor)! }))
    .sort((a, b) => toTime(a.date) - toTime(b.date));

  const paidInMinor = clean.filter(f => f.kind === 'contribution').reduce((a, f) => a + f.minor, 0);
  const distributedMinor = clean.filter(f => f.kind === 'distribution').reduce((a, f) => a + f.minor, 0);
  const navValueMinor = Number.isInteger(Number(navMinor)) && Number(navMinor) > 0 ? Number(navMinor) : 0;
  const totalValueMinor = distributedMinor + navValueMinor;
  const paidIn = fromMinorUnits(paidInMinor)!;
  const distributed = fromMinorUnits(distributedMinor)!;
  const navValue = fromMinorUnits(navValueMinor)!;

  const firstFlowDate = clean.length > 0 ? clean[0].date : null;
  const lastFlowDate = clean.length > 0 ? clean[clean.length - 1].date : null;
  const terminalDate = asOf || lastFlowDate;

  // IRR series: contributions out, distributions in, NAV as a terminal
  // inflow on the as-of date. A zero NAV adds no flow (the solver drops a
  // zero amount anyway); the total-loss case below is what reports it.
  let irrFigure: ReturnFigure = unavailable('no_flows');
  if (clean.length > 0 && terminalDate) {
    const series = clean.map(f => ({
      date: f.date,
      amount: f.kind === 'contribution' ? -f.amount : f.amount,
    }));
    if (navValue > 0) series.push({ date: terminalDate, amount: navValue });
    // D4644: at the fund level the reason names the missing INPUT, which is
    // what the reader can act on; `xirrDetail`'s own reasons describe the
    // series it was handed. So the two cases the fund knows about are decided
    // here, and only then is the solver asked.
    //   · No capital in: the same diagnosis the ratios give, `no_paid_in`.
    //     (The solver would say `single_flow` or `no_contribution`, which send
    //     the reader looking for a date rather than for the missing capital.)
    //   · Capital deployed and nothing to show for it: a total loss, -100%.
    //     The solver cannot reach it — with no inflow the NPV never crosses
    //     zero inside [-99.99%, +1000%] — so it is decided here, with the NAV.
    if (paidInMinor <= 0) irrFigure = unavailable('no_paid_in');
    else if (distributedMinor === 0 && navValueMinor === 0) irrFigure = totalLoss();
    else irrFigure = xirrDetail(series);
  }

  const dpi = ratioFigure(distributedMinor, paidInMinor);
  const rvpi = ratioFigure(navValueMinor, paidInMinor);
  const tvpi = ratioFigure(totalValueMinor, paidInMinor);

  return {
    paid_in: paidIn,
    distributed,
    nav: navValue,
    total_value: fromMinorUnits(totalValueMinor)!,
    dpi: dpi.value,
    rvpi: rvpi.value,
    tvpi: tvpi.value,
    moic: tvpi.value,
    irr: irrFigure.value,
    basis: 'gross',
    // MOIC shares TVPI's figure, as the header says: the platform holds gross
    // deployed cost, so the two are the same number under this basis.
    returns: { irr: irrFigure, dpi, rvpi, tvpi, moic: tvpi },
    flow_count: clean.length,
    first_flow_date: firstFlowDate,
    as_of: terminalDate,
  };
}

// ---------- position-level helpers ----------

export interface PositionRollup {
  invested: number;
  fmv: number;
  multiple: number | null;
  /** True when the latest mark is below cost — the UI flags these. */
  marked_down: boolean;
  /** True when carrying value is cost because no mark exists yet. */
  unmarked: boolean;
  /**
   * D4644: set when a mark IS recorded but cannot be a carrying value, so the
   * position is not reported as simply unmarked. The position still carries at
   * cost, as an unmarked one does, and the reason says the figure needs fixing
   * rather than recording.
   */
  unsupported: 'negative_fmv' | null;
}

/**
 * Roll a single position up. When no mark exists the position carries at
 * cost — the honest default (never an invented step-up), flagged via
 * `unmarked` so the UI can say so rather than implying a valuation.
 */
export function rollUpPosition(invested: number, latestFmv: number | null | undefined): PositionRollup {
  const { invested_minor: _i, fmv_minor: _f, ...roll } = rollUpPositionMinor(toMinorUnits(invested) ?? 0, latestFmv == null ? null : toMinorUnits(latestFmv));
  return roll;
}

/** A position rollup with its amounts in integer minor units as well (D10457). */
export interface PositionRollupMinor extends PositionRollup {
  invested_minor: number;
  fmv_minor: number;
}

/**
 * D10457 (#10457): `rollUpPosition` over integer minor units. The multiple is
 * taken from the two integers; `invested` and `fmv` are reported in dollars as
 * before, and `invested_minor`/`fmv_minor` let a caller keep totalling in
 * integers.
 */
export function rollUpPositionMinor(investedMinor: number, latestFmvMinor: number | null | undefined): PositionRollupMinor {
  const cost = Number.isInteger(Number(investedMinor)) && Number(investedMinor) > 0 ? Number(investedMinor) : 0;
  const supplied = latestFmvMinor != null && Number.isInteger(Number(latestFmvMinor));
  // D4644: a recorded but negative value is not a carrying value. It is kept
  // apart from "no mark" so the page says which of the two it is.
  const unsupported = supplied && Number(latestFmvMinor) < 0 ? 'negative_fmv' as const : null;
  const marked = supplied && !unsupported;
  const fmv = marked ? Number(latestFmvMinor) : cost;
  return {
    invested_minor: cost,
    fmv_minor: fmv,
    invested: fromMinorUnits(cost)!,
    fmv: fromMinorUnits(fmv)!,
    multiple: ratio(fmv, cost),
    marked_down: marked && fmv < cost,
    unmarked: !marked,
    unsupported,
  };
}

// ---------- KPI reporting cadence ----------

export type KpiCadence = 'monthly' | 'quarterly';

/**
 * The period a report is due for, as of `today`. Monthly periods are
 * `YYYY-MM`; quarterly are `YYYY-Qn`. Pure: the caller supplies today.
 */
export function currentPeriod(cadence: KpiCadence, today: string): string | null {
  const t = toTime(today);
  if (!Number.isFinite(t)) return null;
  const d = new Date(t);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + 1;
  if (cadence === 'monthly') return `${y}-${String(m).padStart(2, '0')}`;
  return `${y}-Q${Math.floor((m - 1) / 3) + 1}`;
}

/**
 * #4647 (D4647) — the last period that has ENDED, as of `today`.
 *
 * `currentPeriod` names the period `today` falls inside, which for a reporting
 * measure is the wrong default and wrong in one direction: on 2 October, Q4 is
 * one day old, nobody can have reported on it yet, and a completion read
 * against it says every company in the book is delinquent. A reporting period
 * can only be measured once it is over, so this is what a default resolves to;
 * `currentPeriod` stays for the question "which period are we in".
 *
 * The year transition is the case to get right, and it is why this is a
 * function and not a subtraction: January's completed month is the previous
 * December, and Q1's completed quarter is the previous year's Q4.
 */
export function completedPeriod(cadence: KpiCadence, today: string): string | null {
  const t = toTime(today);
  if (!Number.isFinite(t)) return null;
  const d = new Date(t);
  const y = d.getUTCFullYear();
  if (cadence === 'monthly') {
    const m = d.getUTCMonth(); // 0-based: already the previous month's index
    return m === 0 ? `${y - 1}-12` : `${y}-${String(m).padStart(2, '0')}`;
  }
  const q = Math.floor(d.getUTCMonth() / 3) + 1;
  return q === 1 ? `${y - 1}-Q4` : `${y}-Q${q - 1}`;
}

/**
 * The first and last dates a period covers, so a response can state the window
 * it measured instead of leaving a reader to infer it from a label.
 */
export function periodBounds(cadence: KpiCadence, period: string): { from: string; until: string } | null {
  const q = /^(\d{4})-Q([1-4])$/.exec(period);
  if (cadence === 'quarterly') {
    if (!q) return null;
    const year = Number(q[1]);
    const first = (Number(q[2]) - 1) * 3 + 1;
    const last = first + 2;
    return { from: `${year}-${String(first).padStart(2, '0')}-01`, until: endOfMonth(year, last) };
  }
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(period);
  if (!m) return null;
  return { from: `${m[1]}-${m[2]}-01`, until: endOfMonth(Number(m[1]), Number(m[2])) };
}

/** The last day of a month, from the calendar rather than a table of lengths (February, leap years). */
function endOfMonth(year: number, month: number): string {
  const next = month === 12 ? Date.UTC(year + 1, 0, 1) : Date.UTC(year, month, 1);
  return new Date(next - 86_400_000).toISOString().slice(0, 10);
}

/** True when the period has ended on or before `today`, so a completion figure over it is final. */
export function periodComplete(cadence: KpiCadence, period: string, today: string): boolean | null {
  const bounds = periodBounds(cadence, period);
  if (!bounds) return null;
  const t = toTime(today);
  if (!Number.isFinite(t)) return null;
  return bounds.until <= String(today).slice(0, 10);
}

/**
 * D1057 (#2927, #2427 finding 3): whether an update's stored `period` counts
 * for the period a report is due for.
 *
 * Two writers store a period, in two shapes: the founder's KPI form stores
 * whatever was typed (`YYYY-Qn` when it follows the rule), and Grow's Share
 * an update stores the month its period starts in (`YYYY-MM`). Comparing the
 * two as strings read every Grow update as "Not reported" for a quarter.
 *   · Quarterly: `YYYY-Qn` is that quarter; a month inside it counts for it.
 *   · Monthly: months are compared; a quarter does not count for a month,
 *     because it does not say which month it reports.
 * Anything else (blank, free text) counts for nothing. Pure.
 */
export function periodCounts(cadence: KpiCadence, due: string | null, stored: string | null | undefined): boolean {
  if (!due) return false;
  const s = String(stored ?? '').trim();
  if (cadence === 'monthly') return /^\d{4}-(0[1-9]|1[0-2])$/.test(s) && s === due;
  if (s === due) return /^\d{4}-Q[1-4]$/.test(s);
  const month = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(s);
  if (!month) return false;
  return `${month[1]}-Q${Math.floor((Number(month[2]) - 1) / 3) + 1}` === due;
}

/**
 * Days since a company last reported, or null if it never has. Drives
 * the design's stale-update alert rule.
 */
export function daysSince(lastDate: string | null | undefined, today: string): number | null {
  if (!lastDate) return null;
  const a = toTime(lastDate);
  const b = toTime(today);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((b - a) / MS_PER_DAY));
}

/**
 * #6204 (D6204) — when a period's report is due, and by how much a company is late.
 *
 * Owner answer of 2026-11-16: per book, default 30. A company's report for a period is due
 * `due_days` after the period ends, where `due_days` is the reporting duty's own recorded term
 * (`reporting_duties.due_days`, `after_end`, for the caller's book), else this firm-wide default.
 * Nothing here is stored: the due day is worked out on read, as `reporting_periods` already does.
 */
export const REPORT_DUE_DEFAULT_DAYS = 30;

/** `YYYY-MM-DD` plus `days` calendar days (UTC), or null for a date that does not parse. */
export function addDays(date: string, days: number): string | null {
  const t = toTime(date);
  if (!Number.isFinite(t) || !Number.isInteger(days)) return null;
  return new Date(t + days * MS_PER_DAY).toISOString().slice(0, 10);
}

export type ReportDue = {
  due_date: string | null;
  due_days: number | null;
  due_basis: 'reporting_duty' | 'firm_default' | null;
  due_reason: string | null;
  days_overdue: number | null;
  overdue: boolean;
};

/**
 * One company's due date and lateness for a period ending `until`. `dutyDays` is the duty's own
 * term (null: none recorded for this book, so the firm default applies; undefined: the duties could
 * not be read, so no due date is claimed). A company that has reported is never overdue; one whose
 * due day has not passed is Due, not overdue. Days overdue count from the day after the due day.
 */
export function reportDue(until: string | null, dutyDays: number | null | undefined, reported: boolean, today: string): ReportDue {
  const none = (reason: string): ReportDue => ({ due_date: null, due_days: null, due_basis: null, due_reason: reason, days_overdue: null, overdue: false });
  if (!until) return none('The period has no end date, so no due date can be worked out.');
  if (dutyDays === undefined) return none('The reporting duties could not be read, so no due date is claimed.');
  const days = dutyDays == null ? REPORT_DUE_DEFAULT_DAYS : dutyDays;
  const due = addDays(until, days);
  if (!due) return none('The period has no end date, so no due date can be worked out.');
  const t = toTime(today), d = toTime(due);
  const late = !reported && Number.isFinite(t) && t > d ? Math.floor((t - d) / MS_PER_DAY) : null;
  return {
    due_date: due, due_days: days, due_basis: dutyDays == null ? 'firm_default' : 'reporting_duty', due_reason: null,
    days_overdue: late, overdue: late != null && late > 0,
  };
}
