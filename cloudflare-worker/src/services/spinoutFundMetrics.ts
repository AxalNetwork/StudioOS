/**
 * Spin-Out Fund metrics — pure aggregation logic for GET /api/spinout-lab/fund-metrics.
 *
 * Kept as a standalone pure module (no Hono / db / auth imports) so the test
 * harness can drive it directly, and so `routes/spinout_lab.ts` — whose smoke
 * test slices exact source strings out of the file — only gains a thin wire
 * handler, never new logic inside the existing pure functions.
 *
 * Money convention: everything here is DOLLARS (matching
 * `limited_partners.commitment_amount` and `projects.total_funding`). The SPA
 * converts to $K / $M for display.
 */
import { fromMinorUnits } from './portfolioMetrics';

export type GraduateTimingRow = {
  user_id: number;
  completed_at: string | null;
  started_at: string | null;
  total_funding: number | null;
  /**
   * Per-graduate evidence columns for the studio-throughput tiles. All
   * OPTIONAL: an older query that does not select them leaves every derived
   * percentage null (a data gap), never 0 (a program failure). See
   * summarizeGraduates for how each is read.
   */
  interview_count?: number | null;
  revenue?: number | null;
  mrr?: number | null;
  paying_customers?: number | null;
  paid_pilot_status?: string | null;
  /** 1 when the fund holds a portfolio position in this graduate's company. */
  backed?: number | null;
};

export type LpCommitmentRow = {
  commitment_amount: number | null;
  lpa_signed: number | null;
};

export type ProgramSummary = {
  /**
   * True whenever the underlying query SUCCEEDED — including a genuine
   * zero-graduate state. Only the wire handler's catch (tables absent /
   * query failed) answers false: a live zero is a fact, not an outage, and
   * must not be papered over by the SPA's operator-maintained fallback.
   */
  available: boolean;
  graduates: number;
  /** 0–100 integer, or null when no graduate has a measurable start date. */
  on_time_pct: number | null;
  /** Total dollars raised by graduates' companies; null when none recorded. */
  alumni_raised: number | null;

  /* ---- studio-throughput tiles (the LP sales page's proof strip) --------
   *
   * EVERY percentage below is null when its denominator or its evidence
   * column is unavailable, and the SPA renders null as its operator-
   * maintained figure with a provenance caption. That asymmetry is
   * deliberate and load-bearing: these numbers sit on a page that asks an LP
   * for capital, so "we cannot measure this" must never render as a number,
   * and a missing column must never render as 0%.
   */

  /** Founders who ever started the Lab (the incorporation-rate denominator). */
  entrants: number | null;
  /** Graduates ÷ entrants, 0–100. Null when the entrant count is unknown. */
  incorporation_pct: number | null;
  /** Graduates with >= VERIFIED_DISCOVERY_MIN logged interviews, 0–100. */
  verified_discovery_pct: number | null;
  /** Graduates with recorded revenue, paying customers or a paid pilot, 0–100. */
  revenue_proof_pct: number | null;
  /** Median days from Lab start to incorporation across measurable graduates. */
  formation_velocity_days: number | null;
  /** Graduates the fund holds a portfolio position in, 0–100. */
  graduation_to_investment_pct: number | null;
};

/**
 * The week-1 discovery bar: five structured interviews. Same threshold the
 * program itself gates on (`interview_5_logged` in the milestone catalog), so
 * "verified discovery" on the LP page means exactly what it means to a founder.
 */
export const VERIFIED_DISCOVERY_MIN = 5;

export type FundRaiseSummary = {
  committed: number;
  soft_circled: number;
  lp_count: number;
  /** Median of positive commitments, in dollars; null when there are none. */
  median_commitment: number | null;
};

const parseTs = (s: string | null | undefined): number | null => {
  if (!s) return null;
  const ms = Date.parse(s.replace(' ', 'T') + (s.includes('Z') ? '' : 'Z'));
  return Number.isFinite(ms) ? ms : null;
};

/** Median of a list of numbers. Null for an empty list. */
export function median(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * Program track record from graduate rows (one row per user with the week-4
 * `incorporation_completed` milestone; callers pre-dedupe to the first
 * project per user, mirroring GET /stats).
 *
 * On-time = the incorporation milestone landed within `sprintDays` of the
 * founder's `spinout_lab_started_at`. Graduates whose start date is missing
 * or unparseable are excluded from the percentage (not counted late) — a
 * data gap must not read as a program failure.
 */
export function summarizeGraduates(
  rows: GraduateTimingRow[],
  sprintDays = 28,
  entrants: number | null = null,
): ProgramSummary {
  const seen = new Set<number>();
  let graduates = 0;
  let measurable = 0;
  let onTime = 0;
  let raised = 0;
  const durations: number[] = [];

  // Evidence counters carry their own denominators. A column the query did
  // not select leaves `x.seen` at 0, so the percentage stays null instead of
  // reading as 0% — an unselected column is a data gap, not a failing program.
  const discovery = { seen: 0, hit: 0 };
  const revenue = { seen: 0, hit: 0 };
  const backed = { seen: 0, hit: 0 };

  for (const r of rows) {
    if (seen.has(r.user_id)) continue;
    seen.add(r.user_id);
    graduates += 1;
    const funding = Number(r.total_funding ?? 0);
    if (Number.isFinite(funding) && funding > 0) raised += funding;
    const start = parseTs(r.started_at);
    const done = parseTs(r.completed_at);
    if (start !== null && done !== null && done >= start) {
      measurable += 1;
      const elapsed = done - start;
      durations.push(elapsed / 86_400_000);
      if (elapsed <= sprintDays * 86_400_000) onTime += 1;
    }

    if (r.interview_count != null) {
      discovery.seen += 1;
      if (Number(r.interview_count) >= VERIFIED_DISCOVERY_MIN) discovery.hit += 1;
    }
    // Revenue proof is a disjunction because the product records it four ways
    // (Stripe-synced total, MRR, paying customers, or an explicitly set pilot
    // status). `paid_pilot_status` alone is enough to say "seen": a founder who
    // set it to 'pre_revenue' has answered the question, and answering "no"
    // must count in the denominator or the percentage only ever surveys
    // companies that already have revenue.
    const status = String(r.paid_pilot_status ?? '').trim().toLowerCase();
    const hasRevenueSignal = r.revenue != null || r.mrr != null
      || r.paying_customers != null || status !== '';
    if (hasRevenueSignal) {
      revenue.seen += 1;
      const proven = Number(r.revenue ?? 0) > 0
        || Number(r.mrr ?? 0) > 0
        || Number(r.paying_customers ?? 0) > 0
        || status === 'paid' || status === 'pilot_paid';
      if (proven) revenue.hit += 1;
    }
    if (r.backed != null) {
      backed.seen += 1;
      if (Number(r.backed) > 0) backed.hit += 1;
    }
  }

  const pct = (hit: number, of: number): number | null =>
    of > 0 ? Math.round((hit / of) * 100) : null;

  // Incorporation rate is graduates ÷ ENTRANTS, never graduates ÷ graduates:
  // a graduate is *defined* by the incorporation milestone, so the latter is
  // 100% by construction and would be a meaningless number on an LP page.
  // A cohort cannot produce more graduates than entrants; if the counts say
  // otherwise the entrant query is wrong, and reporting >100% would be worse
  // than reporting nothing.
  const incorporation_pct = entrants != null && entrants > 0 && graduates <= entrants
    ? Math.round((graduates / entrants) * 100)
    : null;

  const medianDays = median(durations);

  return {
    available: true,
    graduates,
    on_time_pct: pct(onTime, measurable),
    alumni_raised: raised > 0 ? raised : null,
    entrants,
    incorporation_pct,
    verified_discovery_pct: pct(discovery.hit, discovery.seen),
    revenue_proof_pct: pct(revenue.hit, revenue.seen),
    formation_velocity_days: medianDays != null ? Math.round(medianDays) : null,
    graduation_to_investment_pct: pct(backed.hit, backed.seen),
  };
}

/**
 * Raise progress from the fund's limited-partner rows.
 *
 * Committed = countersigned subscription (`lpa_signed = 1`); anything an LP
 * has indicated but not countersigned is soft-circled — the same distinction
 * the workspace's own footnote states. Median is over positive commitments
 * regardless of signature (it describes ticket size, not raised capital).
 */
export function summarizeLpRows(rows: LpCommitmentRow[]): FundRaiseSummary {
  let committed = 0;
  let soft = 0;
  const tickets: number[] = [];
  for (const r of rows) {
    const amount = Number(r.commitment_amount ?? 0);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    if (Number(r.lpa_signed ?? 0) === 1) committed += amount;
    else soft += amount;
    tickets.push(amount);
  }
  return {
    committed,
    soft_circled: soft,
    lp_count: rows.length,
    median_commitment: median(tickets),
  };
}

/* ---------------------------------------------------------------------------
 * D6137 (#6137): the fund block. Every reader gets a headline; committed LPs
 * also get the raise and the portfolio; nothing is drawn without a record.
 *
 * The LP pages used to fall back to `frontend/src/lib/spinoutFundModel.js`, a
 * port of a design file, whenever a figure had no record. Its target, committed
 * capital, 31 LPs, eleven positions and MOIC are not fund facts (owner, Q1), so
 * every figure here is either read from a record or answers
 * `available: false` with a short reason, and the page draws "Not recorded".
 * ------------------------------------------------------------------------- */

/** One figure: its value when a record backs it, else why it is not drawn. */
export type Figure = {
  available: boolean;
  value: number | null;
  /** Set only when `available` is false: `no_fund_record`, `no_position_records`, … */
  reason?: string;
};

const recorded = (value: number): Figure => ({ available: true, value });
const notRecorded = (reason: string): Figure => ({ available: false, value: null, reason });

/**
 * The first close's scheduled date, confirmed by the owner on 2026-11-16 (Q3).
 * No store records whether the close happened, so `outcome_recorded` stays
 * false until Fund Admin records one, and a passed date says so rather than
 * being printed as still ahead.
 */
export const FIRST_CLOSE_SCHEDULED = '2026-09-15';
export const FIRST_CLOSE_CONFIRMED_AS_OF = '2026-11-16';

export type CloseStatus = {
  first_close_date: string;
  /** The date the owner confirmed the schedule on. */
  as_of: string;
  date_passed: boolean;
  outcome_recorded: false;
  outcome: null;
};

/** `today` is a UTC calendar date, `YYYY-MM-DD`. */
export function closeStatus(today: string): CloseStatus {
  return {
    first_close_date: FIRST_CLOSE_SCHEDULED,
    as_of: FIRST_CLOSE_CONFIRMED_AS_OF,
    date_passed: FIRST_CLOSE_SCHEDULED < today,
    outcome_recorded: false,
    outcome: null,
  };
}

/** D10457 (#10457): money as stored, integer cents (`invested_amount_minor`) with its currency. */
export type PositionRow = {
  id: number;
  project_id: number;
  invested_amount_minor: number | null;
  currency?: string | null;
  position_date: string | null;
};

/** D10457: a mark's integer cents and currency, and the row it supersedes, if any. */
export type MarkRow = {
  id: number;
  project_id: number;
  as_of_date: string | null;
  fmv_minor: number | null;
  currency?: string | null;
  supersedes_mark_id?: number | null;
};

/** A stored integer-cents amount, or null when none is recorded (never 0 for a missing one). */
function minorOf(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) ? n : null;
}

export type PortfolioSummary = {
  /** True when at least one position record exists for the fund. */
  available: boolean;
  /** Companies the fund holds a position in. */
  positions: Figure;
  /** Dollars invested across every position row, initial and follow-on. */
  invested: Figure;
  /** Dollars at each company's latest mark; only when every held company has one. */
  held: Figure;
  /** Position rows after a company's first: their count and dollars. */
  follow_ons: { available: boolean; count: number | null; amount: number | null; reason?: string };
  /** No store records the fund's reserve, so this is never drawn. */
  reserve: Figure;
  /** held ÷ invested, when both are recorded. */
  gross_moic: Figure;
  /** The newest date among the records this block read. */
  as_of: { available: boolean; value: string | null; reason?: string };
};

/** Every portfolio figure unavailable for one reason (no rows, or the read failed). */
export function unavailablePortfolio(reason: string): PortfolioSummary {
  return {
    available: false,
    positions: notRecorded(reason),
    invested: notRecorded(reason),
    held: notRecorded(reason),
    follow_ons: { available: false, count: null, amount: null, reason },
    reserve: notRecorded('no_reserve_record'),
    gross_moic: notRecorded(reason),
    as_of: { available: false, value: null, reason },
  };
}

/**
 * The fund's portfolio from its `portfolio_positions` and `portfolio_marks`
 * rows. A company's first position (earliest `position_date`, then lowest id)
 * is its initial check; every later row is a follow-on. `held` uses each
 * company's latest mark and is drawn only when every held company has one: a
 * total over some of the companies would read as the whole portfolio.
 */
export function summarizePortfolio(positions: PositionRow[], marks: MarkRow[]): PortfolioSummary {
  if (!positions.length) return unavailablePortfolio('no_position_records');

  // D10457 (#10457): a mark another row supersedes is never the latest, and a
  // total over two currencies is refused, never summed.
  const superseded = new Set(marks.map((m) => m.supersedes_mark_id).filter((id) => id != null).map(Number));
  const live = marks.filter((m) => !superseded.has(Number(m.id)));
  const currencies = new Set([...positions, ...live].map((r) => r.currency).filter((c) => c != null && c !== '').map(String));
  if (currencies.size > 1) return unavailablePortfolio('mixed_currency');

  // Summed in integer cents; reported in dollars, as the block always was.
  const byProject = new Map<number, PositionRow[]>();
  let investedMinor = 0;
  for (const p of positions) {
    const amount = minorOf(p.invested_amount_minor);
    if (amount != null && amount > 0) investedMinor += amount;
    const list = byProject.get(Number(p.project_id)) ?? [];
    list.push(p);
    byProject.set(Number(p.project_id), list);
  }

  let followOnCount = 0;
  let followOnMinor = 0;
  for (const list of byProject.values()) {
    list.sort((a, b) => String(a.position_date ?? '9999').localeCompare(String(b.position_date ?? '9999')) || a.id - b.id);
    for (const p of list.slice(1)) {
      followOnCount += 1;
      const amount = minorOf(p.invested_amount_minor);
      if (amount != null && amount > 0) followOnMinor += amount;
    }
  }

  const latest = new Map<number, MarkRow>();
  for (const m of live) {
    const pid = Number(m.project_id);
    if (!byProject.has(pid) || !m.as_of_date || minorOf(m.fmv_minor) == null) continue;
    const cur = latest.get(pid);
    if (!cur || String(m.as_of_date) > String(cur.as_of_date) || (m.as_of_date === cur.as_of_date && m.id > cur.id)) {
      latest.set(pid, m);
    }
  }
  const allMarked = [...byProject.keys()].every((pid) => latest.has(pid));
  const heldMinor = [...latest.values()].reduce((sum, m) => sum + (minorOf(m.fmv_minor) ?? 0), 0);
  const held = allMarked ? recorded(fromMinorUnits(heldMinor)!) : notRecorded(latest.size ? 'unmarked_positions' : 'no_mark_records');

  const dates = [
    ...positions.map((p) => p.position_date),
    ...(allMarked ? [...latest.values()].map((m) => m.as_of_date) : []),
  ].filter((d): d is string => typeof d === 'string' && d.length >= 10).map((d) => d.slice(0, 10)).sort();
  const asOf = dates.length ? dates[dates.length - 1] : null;

  return {
    available: true,
    positions: recorded(byProject.size),
    invested: recorded(fromMinorUnits(investedMinor)!),
    held,
    follow_ons: { available: true, count: followOnCount, amount: fromMinorUnits(followOnMinor) },
    reserve: notRecorded('no_reserve_record'),
    gross_moic: held.available && investedMinor > 0
      ? recorded(heldMinor / investedMinor)
      : notRecorded(held.reason ?? 'no_invested_amount'),
    as_of: asOf ? { available: true, value: asOf } : { available: false, value: null, reason: 'no_dated_records' },
  };
}

/** The raise, for committed LPs: `available: false` when the fund has no LP rows. */
export type RaiseBlock = (FundRaiseSummary & { available: true }) | { available: false; reason: string };

export function raiseBlock(rows: LpCommitmentRow[]): RaiseBlock {
  if (!rows.length) return { available: false, reason: 'no_lp_records' };
  return { available: true, ...summarizeLpRows(rows) };
}

/** What every reader of the fund block gets: the target and the close status. */
export type FundHeadline = {
  available: boolean;
  target: Figure;
  close: CloseStatus;
};

/** A committed LP's fund block: the headline plus the raise and the portfolio. */
export type FundLpBlock = FundHeadline & {
  raise: RaiseBlock;
  portfolio: PortfolioSummary;
};

/** The keys a visitor's fund block carries, and no others (owner, Q2). */
export const HEADLINE_KEYS = ['available', 'target', 'close'] as const;

/**
 * The headline. `targetDollars` is the fund record's size (`fund_size_cents`,
 * in dollars); a fund with no size recorded, or no fund row, has no target.
 */
export function fundHeadline(fundFound: boolean, targetDollars: number | null, today: string): FundHeadline {
  const target = !fundFound
    ? notRecorded('no_fund_record')
    : targetDollars != null && Number.isFinite(targetDollars) && targetDollars > 0
      ? recorded(targetDollars)
      : notRecorded('no_target_record');
  return { available: fundFound, target, close: closeStatus(today) };
}
