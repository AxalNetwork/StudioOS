/**
 * D10647 part 2 (#10647): ownership before and after one round, and two of them side by side. Pure.
 *
 * Every share and percentage comes from the cap table's own engine (`simulate`, services/captable.ts) over the
 * recorded cap table. This file decides what to ask it and when not to: with any term missing there is no figure, no
 * range and no figure "without" the instrument (#10647, Q3 option A read as strictly as its rule is written). The
 * missing terms are the answer.
 *
 * THE ROUND. A revision's price is per share over today's fully diluted shares, its target is the new money, and its
 * pool top-up is a number of shares added after that money, as RRV-03 draws it. The engine takes a pre-money amount
 * and a pool percentage, so those are worked out from the shares and the top-up is checked against what came back.
 */
import { majorToMinor, toMajorString } from '../../../../frontend/src/lib/money.js';
import { inputsFrom, startFromRecord, type Start } from '../capTableToday';
import { simulate, type Inputs, type SimulateResult } from '../captable';
import { TERM_WORDS, missing, missingTerms, outstanding, type Missing, type RecordRead, type TermRow } from './instruments';
import type { Terms } from './terms';

type RoundIn = NonNullable<Inputs['rounds']>[number];
type Ready = Extract<Start, { available: true }>;
export type HolderShare = { holder: string; type: string; shares: number; pct: number };
export type Group = { pct: number | null; reason: string | null };
export type Holding = { fully_diluted_shares: number; holders: HolderShare[]; founders: Group; pool_pct: number };
export type Figures = Holding & {
  price_per_share_micros: number; pre_money_minor: number; new_money_minor: number; new_shares: number; new_investors_pct: number;
  pool_top_up_shares: number; converted: { holder: string; shares: number; pct: number }[];
};
export type Side = { state: 'definitive' | 'not_definitive'; reason: string | null; missing: Missing[]; figures: Figures | null };
export type Today = { state: 'recorded' | 'not_recorded'; reason: string | null; instruments_outstanding: number; figures: Holding | null };
/** What one side of a comparison asks: a revision's terms, or a saved cap-table scenario. */
export type Ask = { kind: 'revision'; terms: Terms } | { kind: 'scenario'; inputs: Inputs | null; close_on: string | null };

const pct4 = (n: number) => Math.round(n * 10_000) / 10_000;
const NEW_ROUND = 'This round';

/** Founders' own total, only when every holder of common shares says whether they are a founder. */
function foundersOf(record: RecordRead, holders: HolderShare[]): Group {
  const kinds = new Map(((record.by_holder as { rows?: any[] }).rows ?? []).map((h) => [String(h.name ?? '').trim(), h.kind ?? null]));
  const common = holders.filter((h) => h.type === 'founder');
  if (common.some((h) => !kinds.get(h.holder))) return { pct: null, reason: 'Whether each holder is a founder is not recorded on the cap table.' };
  return { pct: pct4(common.filter((h) => kinds.get(h.holder) === 'founder').reduce((n, h) => n + h.pct, 0)), reason: null };
}
const holdingOf = (record: RecordRead, ledger: { holder: string; type: string; shares: number; pct?: number }[]): Holding => {
  const holders = ledger.map((h) => ({ holder: h.holder, type: h.type, shares: h.shares, pct: h.pct ?? 0 }));
  return {
    fully_diluted_shares: holders.reduce((n, h) => n + h.shares, 0), holders, founders: foundersOf(record, holders),
    pool_pct: pct4(holders.filter((h) => h.type === 'option_pool').reduce((n, h) => n + h.pct, 0)),
  };
};
const run = (start: Ready, rounds: RoundIn[], converting: string[] | null = null): SimulateResult | null => {
  const r = simulate(inputsFrom(start, { rounds, converting }));
  return 'errors' in r && r.errors ? null : r as SimulateResult;
};
const none = (reason: string, list: Missing[] = []): Side => ({ state: 'not_definitive', reason, missing: list, figures: null });

export function todayOf(record: RecordRead): Today {
  const start = startFromRecord(record), left = outstanding(record).length;
  const result = start.available ? run(start, []) : null;
  if (!result?.founding) return { state: 'not_recorded', reason: start.available ? 'The cap table could not be added up from its record.' : start.sentence, instruments_outstanding: left, figures: null };
  return { state: 'recorded', reason: null, instruments_outstanding: left, figures: holdingOf(record, result.founding) };
}

/** An instrument whose most favoured nation term, recorded or unknown, would take a later SAFE's better cap. */
function mfnApplies(record: RecordRead, start: Ready): Missing[] {
  const list = outstanding(record);
  // Named by their own ids here: two instruments can share a holder's name.
  const safes = start.safes.map((s, i) => ({ ...s, name: list[i].uid, mfn: list[i].values.mfn !== 'no' }));
  const r = simulate({ start: start.start, safes });
  const hit = new Set(('mfn' in r && r.mfn ? r.mfn : []).filter((m) => m.later.some((l) => l.verdict === 'better_cap')).map((m) => m.name));
  return list.filter((i) => hit.has(i.uid)).map((i) => missing(i, 'mfn', TERM_WORDS.mfn, i.values.mfn === null ? 'not_recorded' : 'applies'));
}

/** The engine's round for a revision: the price as a pre-money amount, and the top-up as the percentage that is exactly those shares. */
function roundFor(start: Ready, t: Terms, price: number, topUp: number): RoundIn | null {
  const shares = start.start.holders.reduce((n, h) => n + h.shares, 0) + Number(start.start.pool_shares ?? 0);
  const plain: RoundIn = { name: NEW_ROUND, pre_money: (price * shares) / 1_000_000, investment: Number(toMajorString(t.target_minor, t.currency)), ...(t.close_on ? { conversion_date: t.close_on } : {}) };
  if (!topUp) return plain;
  const after = run(start, [plain])?.rounds[0];
  if (!after) return null;
  const pool = after.ledger.filter((h) => h.type === 'option_pool').reduce((n, h) => n + h.shares, 0);
  return { ...plain, post_round_pool_pct: (100 * (pool + topUp)) / (after.shares_post + topUp), top_up_payer: 'post_money' };
}

export function sideOf(record: RecordRead, rows: TermRow[], ask: Ask): Side {
  const gaps: Missing[] = [];
  let scenarioRound: RoundIn | null = null;
  let converting: string[] | null = null;
  const closeOn = ask.kind === 'revision' ? ask.terms.close_on : ask.close_on;
  if (ask.kind === 'revision') {
    if (ask.terms.price_per_share_micros === null) gaps.push(missing(null, 'price_per_share', 'The price per share', 'not_recorded'));
    if (ask.terms.pool_top_up_shares === null) gaps.push(missing(null, 'pool_top_up', 'The option pool top-up', 'not_recorded'));
    if (ask.terms.currency !== record.currency.code) gaps.push(missing(null, 'currency', 'The round’s target', 'other_currency'));
  } else {
    const rounds = ask.inputs?.rounds;
    if (!ask.inputs) return none('The scenario’s saved terms could not be read.');
    if (!Array.isArray(rounds) || rounds.length !== 1) return none(rounds?.length ? 'The scenario models more than one round, so it is not compared with a single one.' : 'The scenario models no round.');
    scenarioRound = { ...rounds[0], ...(closeOn && !rounds[0].conversion_date ? { conversion_date: closeOn } : {}) };
    // The simulator is typed in dollars.
    if (record.currency.code !== 'USD') gaps.push(missing(null, 'currency', 'The scenario’s money', 'other_currency'));
    if ((ask.inputs.safes ?? []).some((s) => s?.converts === false)) {
      converting = (ask.inputs.safes ?? []).filter((s) => s.converts !== false).map((s) => s.name);
    }
  }
  gaps.push(...missingTerms(record, rows));
  if (!closeOn && !scenarioRound?.conversion_date && outstanding(record).some((i) => i.kind === 'note' && Number(i.values.interest) > 0)) {
    gaps.push(missing(null, 'close_on', 'The close date, which a note’s interest runs to,', 'not_recorded'));
  }
  if (gaps.length) return none('Terms are missing, so there is no dilution figure and no range.', gaps);

  const start = startFromRecord(record);
  if (!start.available) return none(start.sentence);
  // Every term is there, so the cap table models every instrument; if it still leaves one out, there is no figure.
  if (start.not_modelled.length || start.safes.length !== outstanding(record).length) {
    return none('An instrument could not be modelled, so there is no dilution figure.', start.not_modelled.map((n) => ({ instrument_uid: n.uid, name: n.name, term: n.reason, state: 'not_recorded', sentence: n.sentence })));
  }
  const mfn = mfnApplies(record, start);
  if (mfn.length) return none('Terms are missing, so there is no dilution figure and no range.', mfn);

  const round = ask.kind === 'revision' ? roundFor(start, ask.terms, ask.terms.price_per_share_micros!, ask.terms.pool_top_up_shares!) : scenarioRound;
  const result = round ? run(start, [round], converting) : null;
  const r = result?.rounds[0];
  if (!result || !r) return none(ask.kind === 'revision' ? 'The cap table could not model these terms. Check the price and the pool top-up.' : 'The scenario’s terms could not be modelled on today’s cap table.');
  if (result.over_100 || r.post_money_check.over_100) return none('The post-money caps together promise the whole company or more, so these terms cannot all be honoured.');
  if (result.warnings.length) return none('The cap table left something out of this calculation, so there is no figure.');
  if (ask.kind === 'revision' && (r.top_up?.shares ?? 0) !== ask.terms.pool_top_up_shares) return none('The option pool top-up could not be modelled exactly.');

  const holding = holdingOf(record, r.ledger);
  const label = r.round_meta.investor_label;
  const sharesOf = (l: { holder: string; type: string; shares: number }[]) => l.filter((h) => h.holder === label && h.type === 'preferred').reduce((n, h) => n + h.shares, 0);
  const newShares = sharesOf(r.ledger) - sharesOf(result.founding ?? []);
  const cur = start.currency;
  return {
    state: 'definitive', reason: null, missing: [],
    figures: {
      ...holding, price_per_share_micros: Math.round(r.price_per_share * 1_000_000), pre_money_minor: majorToMinor(r.pre_money, cur)!, new_money_minor: majorToMinor(r.investment, cur)!,
      new_shares: newShares, new_investors_pct: pct4((100 * newShares) / r.shares_post), pool_top_up_shares: r.top_up?.shares ?? 0,
      converted: r.conversions.map((c) => ({ holder: c.name, shares: c.shares, pct: c.pct_after_round })),
    },
  };
}

const NUMBERS = ['pre_money_minor', 'price_per_share_micros', 'new_money_minor', 'new_shares', 'pool_top_up_shares', 'fully_diluted_shares', 'new_investors_pct', 'pool_pct'] as const;

/** B less A, line by line. Null, every line of it, unless both sides are definitive. */
export function differenceOf(a: Side, b: Side) {
  const x = a.figures, y = b.figures;
  if (!x || !y) return null;
  const sub = (m: number | null, n: number | null) => (m === null || n === null ? null : pct4(n - m));
  const rows = [...new Set([...x.holders, ...y.holders].map((h) => `${h.type} ${h.holder}`))].map((k) => {
    const [p, q] = [x, y].map((f) => f.holders.find((h) => `${h.type} ${h.holder}` === k));
    const one = (p ?? q)!;
    return { holder: one.holder, type: one.type, shares: (q?.shares ?? 0) - (p?.shares ?? 0), pct: pct4((q?.pct ?? 0) - (p?.pct ?? 0)) };
  });
  return { ...Object.fromEntries(NUMBERS.map((k) => [k, sub(x[k], y[k])])) as Record<typeof NUMBERS[number], number>, founders_pct: sub(x.founders.pct, y.founders.pct), holders: rows };
}
