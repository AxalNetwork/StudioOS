/**
 * #10455 — the golden fund-metrics fixture: one invented single-currency fund
 * whose every headline figure is pinned as an integer, at baseline and under
 * three ending-NAV shocks. `fund_metrics_golden.test.ts` runs it through both
 * of today's readers (`computeFundMetrics` in dollars, `calculatePerformance`
 * in integer cents). The later move of portfolio money to integer minor units
 * must leave every number here unchanged.
 *
 * Every fund, company and amount is invented. Amounts are whole cents written
 * as dollar strings, so each converts to minor units exactly (`toCents`).
 *
 * Conventions the expected values follow:
 *   - Multiples (DPI, RVPI, TVPI, MOIC) are basis points of a multiple:
 *     1.0000x = 10000.
 *   - Gross XIRR is in basis points of an annual rate: 8.81% = 881.
 *   - Day count ACT/365: a flow's year fraction is (calendar days since the
 *     first flow) / 365, as `DAYS_PER_YEAR` in `services/portfolioMetrics.ts`.
 *   - Rounding: half away from zero, to the nearest basis point (and, for a
 *     shocked NAV, to the nearest cent).
 *   - Paid-in is capital contributed (the calls below), not commitment.
 *   - A position with no mark carries at cost; a full exit carries at zero
 *     (it is marked 0.00 and its proceeds are a distribution).
 *   - Gross: no fees, carry or cash. Main computes no net figure, so none is
 *     pinned here.
 *
 * The expected integers were derived independently of the readers, with exact
 * decimal arithmetic and a bisection on the NPV; the arithmetic is in the
 * comments beside each value. They were not copied from the readers' output.
 */

export type GoldenPosition = {
  company: string;
  /** Cost of the position, dollars with whole cents. */
  cost: string;
  /** Latest mark, dollars with whole cents; null when no mark is recorded. */
  mark: string | null;
  note: string;
};

export const GOLDEN_FUND = 'Invented Golden Fund I (fixture #10455)';
export const AS_OF = '2024-12-31';

/** Capital called and paid in. Paid-in = 1,500,000.00. */
export const CONTRIBUTIONS = [
  { date: '2020-01-01', amount: '1000000.00' }, // day 0
  { date: '2021-01-01', amount: '500000.00' },  // day 366 (2020 is a leap year)
] as const;

/** Paid distributions. Distributed = 450,000.00. */
export const DISTRIBUTIONS = [
  { date: '2022-07-01', amount: '300000.00' }, // day 912: proceeds of the Foxglove exit, returned
  { date: '2023-01-01', amount: '150000.00' }, // day 1096
] as const;

/** Six invented companies. Carrying values sum to NAV 1,678,333.83. */
export const POSITIONS: readonly GoldenPosition[] = [
  { company: 'Alderbank Robotics', cost: '400000.00', mark: '900000.00', note: 'marked up' },          // carries 900,000.00
  { company: 'Briarwell Health', cost: '300000.00', mark: '120000.00', note: 'written down' },        // carries 120,000.00
  { company: 'Cindermoor Labs', cost: '250000.00', mark: null, note: 'unmarked: carries at cost' },    // carries 250,000.00
  { company: 'Dunlowe Freight', cost: '200000.00', mark: '333333.33', note: 'marked up, odd cents' }, // carries 333,333.33
  { company: 'Eskerfield Energy', cost: '150000.00', mark: '75000.50', note: 'written down, half-dollar cents' }, // carries 75,000.50
  { company: 'Foxglove Payments', cost: '200000.00', mark: '0.00', note: 'fully exited: carries at zero' },      // carries 0.00
];

/** Exact dollars-with-cents string to integer cents, with no float step. */
export function toCents(amount: string): number {
  const m = /^(-?)(\d+)\.(\d{2})$/.exec(amount);
  if (!m) throw new Error(`fixture amount must have whole cents: ${amount}`);
  const cents = Number(m[2]) * 100 + Number(m[3]);
  return m[1] ? -cents : cents;
}

/** Half away from zero, to an integer. */
export function roundHalfAway(x: number): number {
  return Math.sign(x) * Math.round(Math.abs(x));
}

export type GoldenCase = {
  label: string;
  /** Ending NAV in cents: the baseline, or the baseline times (1 - shock), rounded to the cent. */
  navCents: number;
  dpiBps: number;
  rvpiBps: number;
  tvpiBps: number;
  moicBps: number;
  xirrBps: number;
};

/*
 * Baseline arithmetic.
 *   NAV         = 900,000.00 + 120,000.00 + 250,000.00 + 333,333.33 + 75,000.50 + 0.00
 *               = 1,678,333.83                                   (167,833,383 cents)
 *   Paid-in     = 1,000,000.00 + 500,000.00 = 1,500,000.00
 *   Distributed =   300,000.00 + 150,000.00 =   450,000.00
 *   DPI  = 450,000.00 / 1,500,000.00               = 0.3            -> 3000 bps
 *   RVPI = 1,678,333.83 / 1,500,000.00             = 1.11888922     -> 11188.8922 -> 11189 bps
 *   TVPI = (450,000.00 + 1,678,333.83) / 1,500,000 = 1.41888922     -> 14188.8922 -> 14189 bps
 *   MOIC = TVPI on the gross basis                                  -> 14189 bps
 *   XIRR solves, with t in days since 2020-01-01:
 *     -1,000,000 - 500,000 v^(366/365) + 300,000 v^(912/365) + 150,000 v^(1096/365)
 *       + 1,678,333.83 v^(1826/365) = 0,   v = 1/(1+r)
 *     r = 0.0881077229...                                           -> 881.077 -> 881 bps
 *     (ACT/360 would give 868 bps and ACT/365.25 882 bps.)
 *
 * Shocks move only the ending NAV; contributions and distributions stay put, so
 * DPI is 3000 bps in every case.
 *   down 1%:  167,833,383 x 0.99 = 166,155,049.17 -> 166,155,049 cents
 *     RVPI = 1,661,550.49 / 1,500,000 = 1.107700327 -> 11077 bps; TVPI 14077 bps
 *     r = 0.0861050007 -> 861 bps
 *   down 5%:  167,833,383 x 0.95 = 159,441,713.85 -> 159,441,714 cents
 *     RVPI = 1,594,417.14 / 1,500,000 = 1.06294476 -> 10629 bps; TVPI 13629 bps
 *     r = 0.0779401177 -> 779 bps
 *   down 10%: 167,833,383 x 0.90 = 151,050,044.70 -> 151,050,045 cents
 *     RVPI = 1,510,500.45 / 1,500,000 = 1.0070003 -> 10070 bps; TVPI 13070 bps
 *     r = 0.0673662796 -> 674 bps
 */
export const BASELINE_NAV_CENTS = 167_833_383;

export const GOLDEN_CASES: readonly GoldenCase[] = [
  { label: 'baseline', navCents: 167_833_383, dpiBps: 3000, rvpiBps: 11189, tvpiBps: 14189, moicBps: 14189, xirrBps: 881 },
  { label: 'ending NAV down 1%', navCents: 166_155_049, dpiBps: 3000, rvpiBps: 11077, tvpiBps: 14077, moicBps: 14077, xirrBps: 861 },
  { label: 'ending NAV down 5%', navCents: 159_441_714, dpiBps: 3000, rvpiBps: 10629, tvpiBps: 13629, moicBps: 13629, xirrBps: 779 },
  { label: 'ending NAV down 10%', navCents: 151_050_045, dpiBps: 3000, rvpiBps: 10070, tvpiBps: 13070, moicBps: 13070, xirrBps: 674 },
];

/** The shock factors, so the test can recompute each shocked NAV from the baseline. */
export const SHOCKS: Readonly<Record<string, number>> = {
  baseline: 0,
  'ending NAV down 1%': 0.01,
  'ending NAV down 5%': 0.05,
  'ending NAV down 10%': 0.10,
};
