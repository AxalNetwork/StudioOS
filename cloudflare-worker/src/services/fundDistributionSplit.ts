/**
 * D714 (#1779) — the split a `returns_distribution` job writes, as one pure
 * function the job and `POST /api/funds/:id/distributions/preview` both call,
 * so the preview a Super Admin reads before Execute and the rows the job
 * inserts cannot disagree.
 *
 * D10900 (#10900, building D10399): CARRY IS CUMULATIVE ACROSS THE WHOLE FUND.
 *   · the fund's capital is the LPs' summed `invested_amount` (dollars →
 *     cents). It is returned across every distribution before any profit is
 *     counted, so the split reads the fund's running records
 *     (`fundCarryRecords.ts`) and returns only the capital still outstanding;
 *   · the carry supported is the fund's `carried_interest` (0.20 when none is
 *     recorded) on the fund's cumulative profit, rounded once on that total.
 *     An event withholds the difference from the carry already withheld, so
 *     how the proceeds are cut into events cannot change the carry;
 *   · when more capital has been called and the cumulative position supports
 *     less carry than was withheld, the excess is recorded as clawed back, in
 *     proportion to the carry recognised against each LP. It is a record of
 *     what is owed: no row here pays it;
 *   · an event executed before the records existed may have withheld more or
 *     less than the rule. The difference is settled here, by the clawback or
 *     by withholding more, never past an event's own profit;
 *   · no hurdle is applied, and the split says so. The fund terms are not
 *     confirmed (D10399 §4.1);
 *   · what is left is split by commitment, and a line that comes to zero is
 *     dropped.
 *
 * D10226 (#10226, owner answer A): the split is the largest remainder, in
 * whole cents. Every LP's exact share is floored, and the cents left over go
 * one at a time to the largest fractional shares, ties to the lowest LP id.
 * The lines then sum exactly to `distributable_cents`, whatever order the LPs
 * are read in. Before this, each line was rounded on its own, so the lines
 * could total more than the money to distribute (ten equal LPs and 100,005
 * cents gave 100,010). `assertWithinDistributable` is the job's own check
 * before it writes a row.
 *
 * One of D714.md's gaps stays: a line that comes to zero is not written. The
 * preview reports it.
 */

/** The job's default when a fund has no carry recorded. */
export const DEFAULT_CARRY_RATE = 0.2;

/** D10399 §4.1: the hurdle waits for the fund terms, so none is computed and every split says so. */
export const HURDLE_NOT_CONFIRMED = Object.freeze({
  applied: false as const,
  status: 'not_confirmed' as const,
  note: 'No preferred return is applied: the hurdle has not been confirmed against the fund terms.',
});

export type DistributionLp = { id: number; commitment_amount: number | null; invested_amount: number | null };

export type DistributionLine = {
  lp_id: number;
  commitment_amount: number;
  amount_cents: number;
};

/** One LP's running record: the sum of its entries over every recorded event (D10399 §5). */
export type LpCarryRecord = {
  lp_id: number;
  /** Capital contributed as the last recorded event read it. */
  contributed_cents: number;
  capital_returned_cents: number;
  /** Profit share received, net of carry. */
  profit_cents: number;
  /** Carry recognised against this LP, net of what was clawed back. */
  carry_cents: number;
};

/** A fund's records as they stand before the event being split. */
export type FundCarryRecords = {
  /** How many events are recorded; the next one is this plus one. */
  sequence: number;
  /** The rate the last recorded event used; null when there is none. */
  carry_rate: number | null;
  carry_withheld_cents: number;
  carry_clawed_back_cents: number;
  lps: LpCarryRecord[];
};

export const NO_CARRY_RECORDS: FundCarryRecords = Object.freeze({
  sequence: 0, carry_rate: null, carry_withheld_cents: 0, carry_clawed_back_cents: 0, lps: [],
}) as FundCarryRecords;

/** What one event adds to one LP's running record. Capital, profit and carry may each be negative. */
export type LpCarryEntry = {
  lp_id: number;
  contributed_cents: number;
  /** The LP's payment line in this event. */
  line_cents: number;
  capital_returned_cents: number;
  profit_cents: number;
  carry_cents: number;
  /** This LP's part of the event's clawback, owed to it and not in `line_cents`. */
  clawback_cents: number;
};

/** The whole fund after this event. `sequence` is the event's own place. */
export type CumulativePosition = {
  sequence: number;
  contributed_cents: number;
  proceeds_cents: number;
  capital_returned_cents: number;
  profit_cents: number;
  carry_supported_cents: number;
  carry_withheld_cents: number;
  carry_clawed_back_cents: number;
};

export type DistributionSplit = {
  proceeds_cents: number;
  /** False when the fund has no LP with a commitment, so the job writes nothing. */
  distributable: boolean;
  basis_returned_cents: number;
  profit_cents: number;
  carry_rate: number;
  /** True when the rate is the job's default because `carried_interest` is null. */
  carry_rate_defaulted: boolean;
  carry_withheld_cents: number;
  /** Carry withheld by earlier events that the whole fund no longer supports. Recorded as owed, never paid here. */
  carry_clawback_cents: number;
  hurdle: typeof HURDLE_NOT_CONFIRMED;
  cumulative: CumulativePosition;
  entries: LpCarryEntry[];
  distributable_cents: number;
  distribution_type: 'exit_proceeds' | 'return_of_capital';
  lines: DistributionLine[];
  /** LPs whose rounded share was zero: the job writes no row for them. */
  dropped_lp_ids: number[];
  /**
   * Distributable cents no line received. D10226: 0 whenever the split is
   * distributable and every commitment is zero or more; negative only for
   * input the job refuses (a negative commitment or carry rate).
   */
  unallocated_cents: number;
};

/** An LP's contributed capital in whole cents. */
export const contributedCents = (lp: DistributionLp): number => Math.round(Number(lp.invested_amount || 0) * 100);

/** The rate on a profit, half a cent up, in whole numbers: as floats, 17.5% of 1.80 is a hair under 31.5 cents and loses one. */
const RATE_SCALE = 1_000_000_000_000;
const carryOn = (profitCents: number, rate: number): number => {
  const scaled = Math.round(rate * RATE_SCALE);
  if (!Number.isSafeInteger(profitCents) || !Number.isSafeInteger(scaled) || profitCents < 0 || scaled < 0) return Math.round(profitCents * rate);
  return Number((BigInt(profitCents) * BigInt(scaled) * 2n + BigInt(RATE_SCALE)) / BigInt(RATE_SCALE * 2));
};

const total = (rows: readonly number[]): number => rows.reduce((s, n) => s + n, 0);

export function splitDistribution(
  proceedsCents: number,
  carriedInterest: number | null | undefined,
  lps: readonly DistributionLp[],
  prior: FundCarryRecords = NO_CARRY_RECORDS,
): DistributionSplit {
  const grossCents = Math.round(proceedsCents);
  const rows = [...lps];
  const totalCommit = rows.reduce((s, r) => s + Number(r.commitment_amount || 0), 0);
  const carryRate = carriedInterest ?? DEFAULT_CARRY_RATE;
  const carryRateDefaulted = carriedInterest === null || carriedInterest === undefined;

  // The whole fund before this event, from the records.
  const returnedBefore = total(prior.lps.map((l) => l.capital_returned_cents));
  const netCarryBefore = total(prior.lps.map((l) => l.carry_cents));
  const proceedsBefore = returnedBefore + netCarryBefore + total(prior.lps.map((l) => l.profit_cents));

  // The whole fund after it. Each figure depends on the totals alone.
  const contributed = total(rows.map(contributedCents));
  const proceedsToDate = proceedsBefore + grossCents;
  const returnedToDate = Math.min(proceedsToDate, contributed);
  const profitToDate = proceedsToDate - returnedToDate;
  const carrySupported = carryOn(profitToDate, carryRate);

  // This event: capital still outstanding first, then profit, then the carry
  // the whole position supports beyond what was already withheld.
  const capitalMoved = returnedToDate - returnedBefore;
  const basisReturnCents = Math.min(grossCents, capitalMoved);
  const profitCents = grossCents - basisReturnCents;
  // The profit bound only bites after a rebuilt event that withheld too little:
  // the shortfall never comes out of returned capital, and waits for later profit.
  const carryCents = Math.min(profitCents, Math.max(0, carrySupported - netCarryBefore));
  const clawbackCents = Math.max(0, netCarryBefore - carrySupported);
  const distributableCents = grossCents - carryCents;

  // D10226: the weights are the commitments in whole cents, so every share is
  // exact BigInt arithmetic, never a float that rounds differently by order.
  const ids = rows.map((lp) => Number(lp.id));
  const weights = rows.map((lp) => BigInt(Math.round(Number(lp.commitment_amount || 0) * 100)));
  const totalWeight = weights.reduce((s, w) => s + w, 0n);
  const distributable = rows.length > 0 && totalCommit > 0 && totalWeight > 0n;
  const shares = distributable ? apportion(distributableCents, ids, weights) : new Map<number, number>();
  const all = distributable
    ? rows.map((lp) => ({ lp_id: Number(lp.id), commitment_amount: Number(lp.commitment_amount || 0), amount_cents: shares.get(Number(lp.id)) ?? 0 }))
    : [];
  const lines = all.filter((l) => l.amount_cents > 0);
  const allocated = lines.reduce((s, l) => s + l.amount_cents, 0);

  return {
    proceeds_cents: grossCents,
    distributable,
    basis_returned_cents: basisReturnCents,
    profit_cents: profitCents,
    carry_rate: carryRate,
    carry_rate_defaulted: carryRateDefaulted,
    carry_withheld_cents: carryCents,
    carry_clawback_cents: clawbackCents,
    hurdle: HURDLE_NOT_CONFIRMED,
    cumulative: {
      sequence: prior.sequence + 1,
      contributed_cents: contributed,
      proceeds_cents: proceedsToDate,
      capital_returned_cents: returnedToDate,
      profit_cents: profitToDate,
      carry_supported_cents: carrySupported,
      carry_withheld_cents: prior.carry_withheld_cents + carryCents,
      carry_clawed_back_cents: prior.carry_clawed_back_cents + clawbackCents,
    },
    entries: distributable
      ? carryEntries({ rows, prior, lines, weights, basis: basisReturnCents, carry: carryCents, clawback: clawbackCents, capitalMoved })
      : [],
    distributable_cents: distributableCents,
    distribution_type: profitCents > 0 ? 'exit_proceeds' : 'return_of_capital',
    lines,
    dropped_lp_ids: all.filter((l) => l.amount_cents <= 0).map((l) => l.lp_id),
    unallocated_cents: distributable ? distributableCents - allocated : distributableCents,
  };
}

/**
 * D10900: what the event adds to each LP's running record. The new money
 * follows the payment lines; a clawback follows the carry recognised so far
 * (D10399 §3), and profit that later contributions turn back into returned
 * capital follows the profit received so far. No share can exceed the figure
 * it is taken from, so no running record goes below zero.
 */
function carryEntries(e: {
  rows: readonly DistributionLp[]; prior: FundCarryRecords; lines: readonly DistributionLine[]; weights: readonly bigint[];
  basis: number; carry: number; clawback: number; capitalMoved: number;
}): LpCarryEntry[] {
  const line = new Map(e.lines.map((l) => [l.lp_id, l.amount_cents]));
  const before = new Map(e.prior.lps.map((l) => [l.lp_id, l]));
  const ids = e.rows.map((lp) => Number(lp.id));
  const by = (cents: number, of: (id: number) => number) => apportion(cents, ids, ids.map((id) => BigInt(of(id))));
  const capital = by(e.basis, (id) => line.get(id) ?? 0);
  const carry = apportion(e.carry, ids, e.weights);
  const clawback = by(e.clawback, (id) => before.get(id)?.carry_cents ?? 0);
  // A clawback restores capital first. What is left is profit the LP was owed,
  // which only a rebuilt event that withheld too much can leave.
  const toCapital = Math.min(e.clawback, e.capitalMoved - e.basis);
  const clawedProfit = by(e.clawback - toCapital, (id) => clawback.get(id) ?? 0);
  const reclassified = by(e.capitalMoved - e.basis - toCapital, (id) => before.get(id)?.profit_cents ?? 0);
  return e.rows.map((lp) => {
    const id = Number(lp.id);
    const at = (m: Map<number, number>) => m.get(id) ?? 0;
    return {
      lp_id: id,
      contributed_cents: contributedCents(lp),
      line_cents: at(line),
      capital_returned_cents: at(capital) + at(reclassified) + at(clawback) - at(clawedProfit),
      profit_cents: at(line) - at(capital) - at(reclassified) + at(clawedProfit),
      carry_cents: at(carry) - at(clawback),
      clawback_cents: at(clawback),
    };
  });
}

export type CarryRefusal = { code: string; message: string };

export const EVENT_ALREADY_DISTRIBUTED: CarryRefusal = { code: 'event_already_distributed', message: 'This liquidity event was already distributed, or is being distributed, with different proceeds, so nothing was recorded.' };
export const INVESTOR_MISSING: CarryRefusal = { code: 'recorded_investor_missing', message: 'An investor in the fund’s earlier distributions is no longer committed or active. How their record is settled has not been decided, so nothing was recorded.' };

/**
 * D10900: what the running records cannot answer is refused, never assumed.
 * Each of these needs a decision about money already distributed.
 */
export function carryRecordRefusal(
  prior: FundCarryRecords, carriedInterest: number | null | undefined, lps: readonly DistributionLp[],
): CarryRefusal | null {
  // Checked here, not by the split: its profit bound would turn a rate above
  // 100% into all of the profit, and a negative one into a clawback.
  const rate = carriedInterest ?? DEFAULT_CARRY_RATE;
  if (!(rate >= 0 && rate <= 1)) {
    return { code: 'carry_rate_invalid', message: 'The fund’s carry rate is not between 0% and 100%, so the carry withheld cannot be worked out. Nothing was recorded.' };
  }
  if (lps.some((lp) => !Number.isSafeInteger(contributedCents(lp)) || contributedCents(lp) < 0)) {
    return { code: 'contributed_capital_invalid', message: 'An investor’s contributed capital is not a valid amount, so the split cannot be worked out. Nothing was recorded.' };
  }
  if (prior.sequence === 0) return null;
  if (prior.carry_rate !== rate) {
    return { code: 'carry_rate_changed', message: 'The fund’s carry rate changed after its earlier distributions. How the new rate applies to them has not been decided, so nothing was recorded.' };
  }
  const now = new Map(lps.map((lp) => [Number(lp.id), contributedCents(lp)]));
  for (const lp of prior.lps) {
    const contributed = now.get(lp.lp_id);
    if (contributed === undefined) {
      if (lp.contributed_cents || lp.capital_returned_cents || lp.profit_cents || lp.carry_cents) {
        return INVESTOR_MISSING;
      }
    } else if (contributed < lp.contributed_cents) {
      return { code: 'contributed_capital_decreased', message: 'An investor’s contributed capital is lower than at the last distribution. How that changes the capital already returned has not been decided, so nothing was recorded.' };
    }
  }
  return null;
}

/** Floor division for BigInt (BigInt `/` truncates toward zero). */
function floorDiv(a: bigint, b: bigint): bigint {
  const q = a / b;
  return (a % b !== 0n && (a < 0n) !== (b < 0n)) ? q - 1n : q;
}

/**
 * D10226: each id's share of `cents` by weight, floored, then the leftover
 * cents one at a time to the largest fractional remainders, ties to the lowest
 * id. No amount depends on the order of the ids, and the shares total `cents`
 * exactly. Without a positive total weight there is nothing to share by.
 */
export function apportion(cents: number, ids: readonly number[], weights: readonly bigint[]): Map<number, number> {
  const totalWeight = weights.reduce((s, w) => s + w, 0n);
  if (totalWeight <= 0n || !Number.isSafeInteger(cents)) return new Map();
  const whole = BigInt(cents);
  const parts = ids.map((id, i) => {
    const exact = whole * weights[i];
    const floor = floorDiv(exact, totalWeight);
    return { id, floor, remainder: exact - floor * totalWeight };
  });
  // With a positive total weight each remainder is in [0, totalWeight), so the
  // leftover is between 0 and one cent per id, less one.
  let leftover = whole - parts.reduce((s, p) => s + p.floor, 0n);
  const order = [...parts].sort((a, b) => (a.remainder === b.remainder ? a.id - b.id : (a.remainder > b.remainder ? -1 : 1)));
  const out = new Map(parts.map((p) => [p.id, Number(p.floor)]));
  for (const p of order) {
    if (leftover <= 0n) break;
    out.set(p.id, Number(p.floor + 1n));
    leftover -= 1n;
  }
  return out;
}

/**
 * D10226: the `returns_distribution` job's own check, before it writes a row.
 * It sums the rows it is about to insert and throws, so nothing is written,
 * when any amount is not a whole positive number of cents, when the carry is
 * not between zero and the proceeds, or when the rows total more than the
 * proceeds less the carry withheld.
 */
export function assertWithinDistributable(
  items: ReadonlyArray<{ amount_cents?: number | null }>, proceedsCents: number, carryWithheldCents: number,
): void {
  if (!Number.isSafeInteger(proceedsCents) || proceedsCents <= 0) {
    throw new Error('returns_distribution refused: proceeds are not a whole positive number of cents');
  }
  if (!Number.isSafeInteger(carryWithheldCents) || carryWithheldCents < 0 || carryWithheldCents > proceedsCents) {
    throw new Error('returns_distribution refused: the carry withheld is not between zero and the proceeds');
  }
  let sum = 0;
  for (const item of items) {
    const cents = Number(item.amount_cents);
    if (!Number.isSafeInteger(cents) || cents <= 0) {
      throw new Error('returns_distribution refused: a line is not a whole positive number of cents');
    }
    sum += cents;
  }
  const bound = proceedsCents - carryWithheldCents;
  if (!Number.isSafeInteger(sum) || sum > bound) {
    throw new Error(`returns_distribution refused: the lines total ${sum} cents, more than the ${bound} cents to distribute`);
  }
}

/** The LPs a distribution splits across, as the job selects them. */
export const DISTRIBUTION_LPS_SQL =
  `SELECT id, name AS lp_name, commitment_amount, invested_amount FROM limited_partners
           WHERE fund_id = ? AND status IN ('committed','active')`;
