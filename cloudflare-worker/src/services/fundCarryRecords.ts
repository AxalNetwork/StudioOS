/**
 * D10900 (#10900): a fund's running carry records — how the split reads them, and the one batch that writes them with an event's lines.
 *
 * `fund_carry_events` holds one row per distribution event and
 * `fund_carry_entries` one per investor in it (D10399 §5). An investor's
 * running record is the sum of their entries. Both are append-only.
 *
 * Events executed before the records existed are rebuilt from what they left
 * (`rebuildHistory`, owner answer 2026-12-24: from events, not from opening
 * figures). A read rebuilds them in memory; the fund's next event writes them,
 * in its own batch, ahead of itself.
 */
import type { Env } from '../types';
import { Distributions } from '../models/distributions';
import {
  DEFAULT_CARRY_RATE, DISTRIBUTION_LPS_SQL, EVENT_ALREADY_DISTRIBUTED, HURDLE_NOT_CONFIRMED, INVESTOR_MISSING, apportion, assertWithinDistributable, carryRecordRefusal, contributedCents, splitDistribution,
  type CarryRefusal, type DistributionLp, type FundCarryRecords, type LpCarryEntry,
} from './fundDistributionSplit';

export type NamedLp = DistributionLp & { lp_name: string | null };

export type FundPosition = { lps: NamedLp[]; records: FundCarryRecords; rebuilt: RebuiltEvent[]; refusal: CarryRefusal | null };

const INCOMPLETE: CarryRefusal = {
  code: 'distribution_history_incomplete',
  message: 'An earlier distribution of this fund has no complete record of what it paid and from what proceeds, so its running carry records cannot be rebuilt. Nothing was recorded.',
};
/** D11213: no committed or active LP holds a commitment. An event withheld whole as carry is not this: it has LPs, and its record is written. */
const NOTHING_TO_DISTRIBUTE: CarryRefusal = {
  code: 'nothing_to_distribute',
  message: 'No committed or active LP on this fund holds a commitment, so there is nobody to pay and nothing was recorded. Check the fund’s LPs and their commitments, then preview it again.',
};
const UNRECONCILED: CarryRefusal = {
  code: 'distribution_history_unreconciled',
  message: 'The carry an earlier distribution of this fund withheld does not fit the fund’s carry rate and contributed capital, so its running carry records cannot be rebuilt. Nothing was recorded.',
};

export type HistoryLine = { lp_id: number; amount_cents: number; distribution_type: string; event_id: number | null; status: string };
export type RebuiltEvent = {
  sequence: number; liquidity_event_id: number; proceeds_cents: number; rounding_cents: number; carry_rate: number;
  contributed_cents: number; carry_withheld_cents: number; carry_clawed_back_cents: number; entries: LpCarryEntry[];
};

/**
 * D10900 (D10399 §4.3): the running records of events executed before the
 * records existed. Facts only: each LP's line, and the proceeds on the event's
 * execution receipt. The carry an event withheld is the proceeds its lines did
 * not pay out; it is what was withheld, right or wrong by the cumulative rule.
 * The lines are read, never changed.
 *
 * Capital comes before profit across the fund, on the capital contributed now,
 * because no record says what it was then. The next event moves that boundary
 * whenever more is called, so only the totals reach a later split.
 *
 * Refused: a line with no event, a failed or repeated line, no receipt or two
 * that disagree, and carry that the fund's rate cannot explain.
 */
export function rebuildHistory(
  lines: readonly HistoryLine[], receipts: ReadonlyArray<{ event_id: number; proceeds_cents: number }>,
  carriedInterest: number | null | undefined, lps: readonly DistributionLp[],
): { events: RebuiltEvent[]; refusal: CarryRefusal | null } {
  const refused = (refusal: CarryRefusal) => ({ events: [], refusal });
  const rate = carriedInterest ?? DEFAULT_CARRY_RATE;
  const contributed = new Map(lps.map((lp) => [Number(lp.id), contributedCents(lp)]));
  const capital = [...contributed.values()].reduce((s, n) => s + n, 0);
  // Without their capital the figures below would not add up, for the wrong reason.
  if (lines.some((l) => !contributed.has(Number(l.lp_id)))) return refused(INVESTOR_MISSING);
  const byEvent = new Map<number, HistoryLine[]>();
  for (const line of lines) {
    const cents = Number(line.amount_cents);
    if (line.event_id == null || !['pending', 'paid'].includes(line.status) || !Number.isSafeInteger(cents) || cents <= 0) return refused(INCOMPLETE);
    const event = byEvent.get(Number(line.event_id)) ?? [];
    if (event.some((l) => Number(l.lp_id) === Number(line.lp_id) || l.distribution_type !== line.distribution_type)) return refused(INCOMPLETE);
    byEvent.set(Number(line.event_id), [...event, line]);
  }
  const events: RebuiltEvent[] = [];
  let paidBefore = 0;
  for (const [eventId, rows] of byEvent) {
    const stated = new Set(receipts.filter((r) => Number(r.event_id) === eventId).map((r) => Number(r.proceeds_cents)));
    const proceeds = [...stated][0];
    if (stated.size !== 1 || !Number.isSafeInteger(proceeds) || proceeds <= 0) return refused(INCOMPLETE);
    const paid = rows.reduce((s, l) => s + Number(l.amount_cents), 0);
    const kept = proceeds - paid;
    // Before D10226 each line was rounded on its own, so the lines may miss the
    // money to distribute by up to a cent an LP, either way.
    const slack = Math.max(lps.length, rows.length);
    const profitable = rows[0].distribution_type === 'exit_proceeds';
    if (!profitable && rows[0].distribution_type !== 'return_of_capital') return refused(INCOMPLETE);
    // The capital the event was split on was between nothing and today's.
    const least = Math.round(Math.max(0, proceeds - capital) * rate);
    const most = profitable ? Math.round(proceeds * rate) : 0;
    if (kept < least - slack || kept > most + slack) return refused(UNRECONCILED);
    const carry = profitable ? Math.max(0, kept) : 0;

    const ids = rows.map((l) => Number(l.lp_id));
    const weights = rows.map((l) => BigInt(l.amount_cents));
    const returned = Math.min(paidBefore + paid, capital) - Math.min(paidBefore, capital);
    const capitalOf = apportion(returned, ids, weights);
    const carryOf = apportion(carry, ids, weights);
    paidBefore += paid;
    events.push({
      sequence: events.length + 1, liquidity_event_id: eventId, proceeds_cents: proceeds, rounding_cents: kept - carry, carry_rate: rate,
      contributed_cents: capital, carry_withheld_cents: carry, carry_clawed_back_cents: 0,
      entries: rows.map((l, i) => {
        const cap = capitalOf.get(ids[i]) ?? 0;
        return {
          lp_id: ids[i], contributed_cents: contributed.get(ids[i]) ?? 0, line_cents: Number(l.amount_cents),
          capital_returned_cents: cap, profit_cents: Number(l.amount_cents) - cap, carry_cents: carryOf.get(ids[i]) ?? 0, clawback_cents: 0,
        };
      }),
    });
  }
  return { events, refusal: null };
}

/**
 * The investors, the records before the next event, and why the split cannot
 * run when it cannot. The reads are one batch, so they are one state of the
 * fund. A failed read throws: it is never read as a fund with no history.
 */
export async function fundPosition(env: Env, fundId: number, carriedInterest: number | null | undefined): Promise<FundPosition> {
  const [lps, stored, entries, history, receipts] = await env.DB.batch<any>([
    env.DB.prepare(DISTRIBUTION_LPS_SQL).bind(fundId),
    env.DB.prepare(
      `SELECT sequence, carry_rate, carry_withheld_cents, carry_clawed_back_cents
         FROM fund_carry_events WHERE fund_id = ? ORDER BY sequence`,
    ).bind(fundId),
    env.DB.prepare(
      `SELECT lp_id, contributed_cents, capital_returned_cents, profit_cents, carry_cents
         FROM fund_carry_entries WHERE fund_id = ? ORDER BY sequence`,
    ).bind(fundId),
    env.DB.prepare(
      `SELECT d.lp_id, d.amount_cents, d.distribution_type, d.source_liquidity_event_id AS event_id, d.status
         FROM fund_distributions d
        WHERE d.fund_id = ? AND NOT EXISTS (
          SELECT 1 FROM fund_carry_events e WHERE e.fund_id = d.fund_id AND e.liquidity_event_id = d.source_liquidity_event_id)
        ORDER BY d.id`,
    ).bind(fundId),
    env.DB.prepare(
      `SELECT DISTINCT liquidity_event_id AS event_id, proceeds_cents FROM fund_distribution_executions
        WHERE fund_id = ? AND liquidity_event_id IS NOT NULL`,
    ).bind(fundId),
  ]);
  for (const r of [lps, stored, entries, history, receipts]) {
    if (!r || !(r as { success?: boolean }).success || !Array.isArray(r.results)) throw new Error('fund carry records unreadable');
  }
  // Rebuilt events come first, so they can only be placed before any record is.
  const past = stored.results.length && history.results.length
    ? { events: [], refusal: INCOMPLETE }
    : rebuildHistory(history.results, receipts.results, carriedInterest, lps.results);
  const events: any[] = stored.results.length ? stored.results : past.events;
  const running = new Map<number, FundCarryRecords['lps'][number]>();
  for (const e of stored.results.length ? entries.results : past.events.flatMap((x) => x.entries)) {
    const id = Number(e.lp_id);
    const was = running.get(id);
    running.set(id, {
      lp_id: id,
      contributed_cents: Number(e.contributed_cents),
      capital_returned_cents: (was?.capital_returned_cents ?? 0) + Number(e.capital_returned_cents),
      profit_cents: (was?.profit_cents ?? 0) + Number(e.profit_cents),
      carry_cents: (was?.carry_cents ?? 0) + Number(e.carry_cents),
    });
  }
  const last = events.at(-1);
  const sum = (key: string) => events.reduce((s: number, e: any) => s + Number(e[key]), 0);
  const records: FundCarryRecords = {
    sequence: last ? Number(last.sequence) : 0,
    carry_rate: last ? Number(last.carry_rate) : null,
    carry_withheld_cents: sum('carry_withheld_cents'),
    carry_clawed_back_cents: sum('carry_clawed_back_cents'),
    lps: [...running.values()],
  };
  const refusal = carryRecordRefusal(records, carriedInterest, lps.results) ?? past.refusal;
  return { lps: lps.results, records, rebuilt: past.events, refusal };
}

/** The place this event already holds: a recorded event's proceeds, or lines written before the records existed. */
async function alreadyWritten(env: Env, fundId: number, liquidityEventId: number): Promise<{ proceedsCents: number | null } | null> {
  const recorded = await env.DB.prepare(
    `SELECT proceeds_cents FROM fund_carry_events WHERE fund_id = ? AND liquidity_event_id = ?`,
  ).bind(fundId, liquidityEventId).first<{ proceeds_cents: number }>();
  if (recorded) return { proceedsCents: Number(recorded.proceeds_cents) };
  const line = await env.DB.prepare(
    `SELECT 1 AS n FROM fund_distributions WHERE fund_id = ? AND source_liquidity_event_id = ? LIMIT 1`,
  ).bind(fundId, liquidityEventId).first();
  return line ? { proceedsCents: null } : null;
}

export type DistributionEvent = {
  fundId: number;
  carriedInterest: number | null | undefined;
  liquidityEventId: number;
  proceedsCents: number;
  notes: string | null;
};

/** Why a new Execute cannot run: its event is already distributed, the fund cannot be split now, or it has no LP to pay (D11213). */
export async function refuseNewEvent(env: Env, e: { fundId: number; carriedInterest: number | null | undefined; liquidityEventId: number | null; proceedsCents: number }): Promise<CarryRefusal | null> {
  let repeat = false;
  if (e.liquidityEventId !== null) {
    const written = await alreadyWritten(env, e.fundId, e.liquidityEventId);
    const receipts = written && written.proceedsCents === null ? (await env.DB.prepare(
      `SELECT DISTINCT proceeds_cents FROM fund_distribution_executions WHERE fund_id = ? AND liquidity_event_id = ?`,
    ).bind(e.fundId, e.liquidityEventId).all<{ proceeds_cents: number }>()).results : [];
    const stated = written ? [written.proceedsCents, ...receipts.map((r) => Number(r.proceeds_cents))].filter((n) => n !== null) : [];
    if (stated.some((n) => n !== e.proceedsCents)) return EVENT_ALREADY_DISTRIBUTED;
    repeat = written !== null;
  }
  const { lps, records, refusal } = await fundPosition(env, e.fundId, e.carriedInterest);
  if (refusal) return refusal;
  // The job folds a repeat of an event already written, so whom it would pay now does not matter.
  return !repeat && !splitDistribution(e.proceedsCents, e.carriedInterest, lps, records).distributable ? NOTHING_TO_DISTRIBUTE : null;
}

/** One event's row and its entries. */
function recordStatements(env: Env, fundId: number, source: 'executed' | 'rebuilt', x: RebuiltEvent) {
  return [
    env.DB.prepare(
      `INSERT INTO fund_carry_events
         (fund_id, sequence, liquidity_event_id, source, proceeds_cents, rounding_cents, carry_rate, contributed_cents,
          carry_withheld_cents, carry_clawed_back_cents, hurdle_status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(fundId, x.sequence, x.liquidity_event_id, source, x.proceeds_cents, x.rounding_cents, x.carry_rate,
      x.contributed_cents, x.carry_withheld_cents, x.carry_clawed_back_cents, HURDLE_NOT_CONFIRMED.status),
    ...x.entries.map((l) => env.DB.prepare(
      `INSERT INTO fund_carry_entries
         (fund_id, sequence, lp_id, contributed_cents, line_cents, capital_returned_cents, profit_cents, carry_cents, clawback_cents)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(fundId, x.sequence, l.lp_id, l.contributed_cents, l.line_cents, l.capital_returned_cents, l.profit_cents, l.carry_cents, l.clawback_cents)),
  ];
}

/** How many times one job reads again after another event took its place. */
const ATTEMPTS = 5;

/**
 * Write one event: its row, each investor's entry and their payment lines, in
 * one D1 batch. A redelivered event writes nothing. Two events at once each
 * read the position; the second to commit hits UNIQUE (fund_id, sequence),
 * rolls back whole, and is split again on the position the first one left.
 */
export async function recordDistributionEvent(env: Env, e: DistributionEvent): Promise<'recorded' | 'already_recorded'> {
  for (let attempt = 1; ; attempt++) {
    const written = await alreadyWritten(env, e.fundId, e.liquidityEventId);
    if (written) {
      if (written.proceedsCents !== null && written.proceedsCents !== e.proceedsCents) {
        throw new Error('returns_distribution refused: this event is already recorded with different proceeds');
      }
      return 'already_recorded';
    }
    const { lps, records, rebuilt, refusal } = await fundPosition(env, e.fundId, e.carriedInterest);
    if (refusal) throw new Error(`returns_distribution refused: ${refusal.code}: ${refusal.message}`);
    const split = splitDistribution(e.proceedsCents, e.carriedInterest, lps, records);
    // D11213: a job that pays nobody fails, so it is seen. It used to complete.
    if (!split.distributable) throw new Error(`returns_distribution refused: ${NOTHING_TO_DISTRIBUTE.code}: ${NOTHING_TO_DISTRIBUTE.message}`);

    const items = split.lines.map((line) => ({
      fund_id: e.fundId, lp_id: line.lp_id, amount_cents: line.amount_cents, distribution_type: split.distribution_type,
      source_liquidity_event_id: e.liquidityEventId, status: 'pending' as const, notes: e.notes,
    }));
    // D10226: the job's own bound, independent of the split's arithmetic. It
    // throws before any row is written.
    assertWithinDistributable(items, e.proceedsCents, split.carry_withheld_cents);

    try {
      await env.DB.batch([
        ...rebuilt.flatMap((x) => recordStatements(env, e.fundId, 'rebuilt', x)),
        ...recordStatements(env, e.fundId, 'executed', {
          sequence: split.cumulative.sequence, liquidity_event_id: e.liquidityEventId, proceeds_cents: split.proceeds_cents, rounding_cents: 0,
          carry_rate: split.carry_rate, contributed_cents: split.cumulative.contributed_cents,
          carry_withheld_cents: split.carry_withheld_cents, carry_clawed_back_cents: split.carry_clawback_cents, entries: split.entries,
        }),
        ...Distributions.insertStatements(env, items),
      ]);
      return 'recorded';
    } catch (error) {
      const taken = /UNIQUE constraint failed: fund_carry_events\./.test(String((error as Error)?.message ?? error));
      if (!taken || attempt >= ATTEMPTS) throw error;
    }
  }
}
