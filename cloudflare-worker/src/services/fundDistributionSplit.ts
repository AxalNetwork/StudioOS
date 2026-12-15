/**
 * D714 (#1779) — the split a `returns_distribution` job writes, as one pure
 * function the job and `POST /api/funds/:id/distributions/preview` both call,
 * so the preview a Super Admin reads before Execute and the rows the job
 * inserts cannot disagree.
 *
 * THE ARITHMETIC IS THE JOB'S, UNCHANGED (`queueWorker.ts`, before D714):
 *   · basis returned is the LPs' summed `invested_amount` (dollars → cents),
 *     capped at the proceeds; the rest is profit;
 *   · carry is withheld on profit only, at the fund's `carried_interest`, or
 *     0.20 when none is recorded;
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
 * D714.md's other gaps stay: there is no hurdle, the carry withheld is
 * recorded nowhere, and a zero line vanishes. The preview reports them.
 */

/** The job's default when a fund has no carry recorded. */
export const DEFAULT_CARRY_RATE = 0.2;

export type DistributionLp = { id: number; commitment_amount: number | null; invested_amount: number | null };

export type DistributionLine = {
  lp_id: number;
  commitment_amount: number;
  amount_cents: number;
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

export function splitDistribution(
  proceedsCents: number,
  carriedInterest: number | null | undefined,
  lps: readonly DistributionLp[],
): DistributionSplit {
  const grossCents = Math.round(proceedsCents);
  const rows = [...lps];
  const totalCommit = rows.reduce((s, r) => s + Number(r.commitment_amount || 0), 0);
  const carryRate = carriedInterest ?? DEFAULT_CARRY_RATE;
  const carryRateDefaulted = carriedInterest === null || carriedInterest === undefined;

  // Without per-LP basis tracking the job approximates basis as the sum of
  // invested_amount; the rest is profit.
  const totalInvested = rows.reduce((s, r) => s + Number(r.invested_amount || 0), 0) * 100; // -> cents
  const basisReturnCents = Math.min(grossCents, Math.round(totalInvested));
  const profitCents = Math.max(0, grossCents - basisReturnCents);
  const carryCents = Math.round(profitCents * carryRate);
  const distributableCents = grossCents - carryCents;

  // D10226: the weights are the commitments in whole cents, so every share is
  // exact BigInt arithmetic, never a float that rounds differently by order.
  const weights = rows.map((lp) => BigInt(Math.round(Number(lp.commitment_amount || 0) * 100)));
  const totalWeight = weights.reduce((s, w) => s + w, 0n);
  const distributable = rows.length > 0 && totalCommit > 0 && totalWeight > 0n;
  const all = distributable ? largestRemainder(distributableCents, rows, weights, totalWeight) : [];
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
    distributable_cents: distributableCents,
    distribution_type: profitCents > 0 ? 'exit_proceeds' : 'return_of_capital',
    lines,
    dropped_lp_ids: all.filter((l) => l.amount_cents <= 0).map((l) => l.lp_id),
    unallocated_cents: distributable ? distributableCents - allocated : distributableCents,
  };
}

/** Floor division for BigInt (BigInt `/` truncates toward zero). */
function floorDiv(a: bigint, b: bigint): bigint {
  const q = a / b;
  return (a % b !== 0n && (a < 0n) !== (b < 0n)) ? q - 1n : q;
}

/**
 * D10226: each LP's share of `cents`, floored, then the leftover cents one at
 * a time to the largest fractional remainders, ties to the lowest LP id. The
 * result is in the input's order, but no amount depends on that order.
 */
function largestRemainder(
  cents: number, rows: readonly DistributionLp[], weights: readonly bigint[], totalWeight: bigint,
): DistributionLine[] {
  const total = BigInt(cents);
  const parts = rows.map((lp, i) => {
    const exact = total * weights[i];
    const floor = floorDiv(exact, totalWeight);
    return { lp_id: Number(lp.id), commitment_amount: Number(lp.commitment_amount || 0), floor, remainder: exact - floor * totalWeight };
  });
  // With a positive total weight each remainder is in [0, totalWeight), so the
  // leftover is between 0 and one cent per LP, less one.
  let leftover = total - parts.reduce((s, p) => s + p.floor, 0n);
  const order = [...parts].sort((a, b) => (a.remainder === b.remainder ? a.lp_id - b.lp_id : (a.remainder > b.remainder ? -1 : 1)));
  const extra = new Map<number, bigint>();
  for (const p of order) {
    if (leftover <= 0n) break;
    extra.set(p.lp_id, 1n);
    leftover -= 1n;
  }
  return parts.map((p) => ({
    lp_id: p.lp_id,
    commitment_amount: p.commitment_amount,
    amount_cents: Number(p.floor + (extra.get(p.lp_id) ?? 0n)),
  }));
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
