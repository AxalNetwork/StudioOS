/**
 * D10900 (#10900): a fund's running carry records — how the split reads them, and the one batch that writes them with an event's lines.
 *
 * `fund_carry_events` holds one row per distribution event and
 * `fund_carry_entries` one per investor in it (D10399 §5). An investor's
 * running record is the sum of their entries. Both are append-only.
 */
import type { Env } from '../types';
import { Distributions } from '../models/distributions';
import {
  DISTRIBUTION_LPS_SQL, assertWithinDistributable, carryRecordRefusal, splitDistribution,
  type CarryRefusal, type DistributionLp, type FundCarryRecords,
} from './fundDistributionSplit';

export type NamedLp = DistributionLp & { lp_name: string | null };

export type FundPosition = { lps: NamedLp[]; records: FundCarryRecords; refusal: CarryRefusal | null };

const HISTORY: CarryRefusal = {
  code: 'distribution_history_unrecorded',
  message: 'This fund has distributions from before running carry records were kept. How they count toward capital returned and carry has not been decided, so nothing was recorded.',
};

/**
 * The investors, the records before the next event, and why the split cannot
 * run when it cannot. The reads are one batch, so they are one state of the
 * fund. A failed read throws: it is never read as a fund with no history.
 */
export async function fundPosition(env: Env, fundId: number, carriedInterest: number | null | undefined): Promise<FundPosition> {
  const [lps, events, entries, history] = await env.DB.batch<any>([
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
      `SELECT COUNT(*) AS n FROM fund_distributions d
        WHERE d.fund_id = ? AND NOT EXISTS (
          SELECT 1 FROM fund_carry_events e WHERE e.fund_id = d.fund_id AND e.liquidity_event_id = d.source_liquidity_event_id)`,
    ).bind(fundId),
  ]);
  for (const r of [lps, events, entries, history]) {
    if (!r || !(r as { success?: boolean }).success || !Array.isArray(r.results)) throw new Error('fund carry records unreadable');
  }
  const running = new Map<number, FundCarryRecords['lps'][number]>();
  for (const e of entries.results) {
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
  const last = events.results.at(-1);
  const sum = (key: string) => events.results.reduce((s: number, e: any) => s + Number(e[key]), 0);
  const records: FundCarryRecords = {
    sequence: last ? Number(last.sequence) : 0,
    carry_rate: last ? Number(last.carry_rate) : null,
    carry_withheld_cents: sum('carry_withheld_cents'),
    carry_clawed_back_cents: sum('carry_clawed_back_cents'),
    lps: [...running.values()],
  };
  const refusal = Number(history.results[0].n) > 0 ? HISTORY : carryRecordRefusal(records, carriedInterest, lps.results);
  return { lps: lps.results, records, refusal };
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

/** How many times one job reads again after another event took its place. */
const ATTEMPTS = 5;

/**
 * Write one event: its row, each investor's entry and their payment lines, in
 * one D1 batch. A redelivered event writes nothing. Two events at once each
 * read the position; the second to commit hits UNIQUE (fund_id, sequence),
 * rolls back whole, and is split again on the position the first one left.
 */
export async function recordDistributionEvent(env: Env, e: DistributionEvent): Promise<'recorded' | 'already_recorded' | 'nothing_to_distribute'> {
  for (let attempt = 1; ; attempt++) {
    const written = await alreadyWritten(env, e.fundId, e.liquidityEventId);
    if (written) {
      if (written.proceedsCents !== null && written.proceedsCents !== e.proceedsCents) {
        throw new Error('returns_distribution refused: this event is already recorded with different proceeds');
      }
      return 'already_recorded';
    }
    const { lps, records, refusal } = await fundPosition(env, e.fundId, e.carriedInterest);
    if (refusal) throw new Error(`returns_distribution refused: ${refusal.code}`);
    const split = splitDistribution(e.proceedsCents, e.carriedInterest, lps, records);
    if (!split.distributable) return 'nothing_to_distribute';

    const items = split.lines.map((line) => ({
      fund_id: e.fundId, lp_id: line.lp_id, amount_cents: line.amount_cents, distribution_type: split.distribution_type,
      source_liquidity_event_id: e.liquidityEventId, status: 'pending' as const, notes: e.notes,
    }));
    // D10226: the job's own bound, independent of the split's arithmetic. It
    // throws before any row is written.
    assertWithinDistributable(items, e.proceedsCents, split.carry_withheld_cents);

    try {
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO fund_carry_events
             (fund_id, sequence, liquidity_event_id, proceeds_cents, carry_rate, contributed_cents,
              carry_withheld_cents, carry_clawed_back_cents, hurdle_status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(e.fundId, split.cumulative.sequence, e.liquidityEventId, split.proceeds_cents, split.carry_rate,
          split.cumulative.contributed_cents, split.carry_withheld_cents, split.carry_clawback_cents, split.hurdle.status),
        ...split.entries.map((x) => env.DB.prepare(
          `INSERT INTO fund_carry_entries
             (fund_id, sequence, lp_id, contributed_cents, line_cents, capital_returned_cents, profit_cents, carry_cents, clawback_cents)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).bind(e.fundId, split.cumulative.sequence, x.lp_id, x.contributed_cents, x.line_cents,
          x.capital_returned_cents, x.profit_cents, x.carry_cents, x.clawback_cents)),
        ...Distributions.insertStatements(env, items),
      ]);
      return 'recorded';
    } catch (error) {
      const taken = /UNIQUE constraint failed: fund_carry_events\./.test(String((error as Error)?.message ?? error));
      if (!taken || attempt >= ATTEMPTS) throw error;
    }
  }
}
