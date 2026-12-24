/**
 * D10639 part 2 (#10639): the runway, the monthly commitments and the scenario
 * comparison of one revision (or of the current books). Pure.
 *
 * Every runway here is `runwayOf` (D10478): the default rule over the latest
 * closed month, and the named forward variant over the planned three months.
 * There is no second formula. Scenarios are applied as sets (each collection
 * lands on one date, each hire adds its cost to each month from its start), so
 * no order can change a figure.
 */
import { runwayOf, type RunwayRead } from '../saasMetrics';
import type { Assumptions, Body, Dated, Scenarios } from './assumptions';
import { NO_SCENARIOS } from './assumptions';
import type { Books } from './bridge';
import { addDays, addMonths, aroundText, dateAfterMonths, monthEnd, monthOf } from './dates';

export const COMMITMENT_MONTHS = 4;
export const COMPARE_MONTHS = 3;

export type RunwayState = 'runway' | 'not_applicable' | 'unresolved';
export type RunwayView = { state: RunwayState; read: RunwayRead | null; cash_out_on: string | null; cash_out_around: string | null; reason: string | null };

function wrap(read: RunwayRead): RunwayView {
  if (read.reason === 'not_burning') return { state: 'not_applicable', read, cash_out_on: null, cash_out_around: null, reason: 'Collections met or exceeded outflows, so runway does not apply.' };
  if (read.months === null) return { state: 'unresolved', read, cash_out_on: null, cash_out_around: null, reason: 'A dated balance or burn is missing.' };
  const on = read.cash_as_of ? dateAfterMonths(read.cash_as_of, read.months) : null;
  return { state: 'runway', read, cash_out_on: on, cash_out_around: aroundText(on), reason: null };
}

/** The default rule over the latest closed month, or why there is none. An unresolved month never falls back to an older one. */
export function bookRunway(books: Books): RunwayView {
  const last = books.periods.at(-1)!;
  if (last.state !== 'resolved') return { state: 'unresolved', read: null, cash_out_on: null, cash_out_around: null, reason: last.reason };
  return wrap(runwayOf({ value: last.unrestricted_minor, as_of: last.as_of }, { value: last.net_burn_minor, as_of: last.as_of }));
}

export type PlannedMonth = {
  month: string; recurring_minor: number; one_offs: Dated[]; collections: Dated[]; hires_minor: number; net_minor: number; closing_minor: number;
};
export type Projection = {
  state: 'modelled' | 'unresolved' | 'not_recorded'; reason: string | null; opening_minor: number | null; as_of: string; months: PlannedMonth[];
  /** Items dated on or before the balance: that month is closed, so they are listed and not counted. */
  passed: Dated[];
};

/** Each delayed collection's new date. One delay per collection, so there is nothing to order. */
const arrivalsOf = (a: Assumptions, s: Scenarios): Record<string, string> => Object.fromEntries(s.delays.map((d) => [d.collection_key, addDays(a.collections.find((c) => c.key === d.collection_key)!.due_on, d.days)]));

const byDate = (a: Dated, b: Dated) => a.due_on.localeCompare(b.due_on) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

export function project(books: Books, a: Assumptions, s: Scenarios, count: number): Projection {
  const last = books.periods.at(-1)!;
  const base = { opening_minor: last.state === 'resolved' ? last.unrestricted_minor : null, as_of: books.as_of, months: [], passed: [] };
  if (last.state !== 'resolved' || last.unrestricted_minor === null) return { ...base, state: 'unresolved', reason: last.reason };
  if (a.recurring_burn_minor === null) return { ...base, state: 'not_recorded', reason: 'No recurring burn is recorded for this entity, so no month is planned.' };
  const recurring = a.recurring_burn_minor;
  const open = (x: Dated) => x.due_on > books.as_of;
  const arrives = arrivalsOf(a, s);
  const collections = a.collections.filter(open).map((c) => ({ ...c, due_on: arrives[c.key] ?? c.due_on })).sort(byDate);
  const oneOffs = a.one_offs.filter(open).sort(byDate);
  let closing = last.unrestricted_minor;
  const months = Array.from({ length: count }, (_, i): PlannedMonth => {
    const m = addMonths(monthOf(books.as_of), i + 1);
    const inMonth = (x: Dated) => monthOf(x.due_on) === m;
    const out = oneOffs.filter(inMonth), into = collections.filter(inMonth);
    const hires = s.hires.filter((h) => h.start_month <= m).reduce((t, h) => t + h.monthly_minor, 0);
    const net = into.reduce((t, x) => t + x.amount_minor, 0) - recurring - hires - out.reduce((t, x) => t + x.amount_minor, 0);
    closing += net;
    return { month: m, recurring_minor: recurring, one_offs: out, collections: into, hires_minor: hires, net_minor: net, closing_minor: closing };
  });
  return { ...base, state: 'modelled', reason: null, months, passed: [...a.one_offs, ...a.collections].filter((x) => !open(x)).sort(byDate) };
}

export const SCENARIO_KEYS = ['base', 'delayed', 'hire', 'both'] as const;
export type ScenarioKey = typeof SCENARIO_KEYS[number];
export type ScenarioRead = {
  key: ScenarioKey; recorded: boolean; closing: { month: string; minor: number; diff_minor: number }[];
  average_burn_minor: number; average_burn_diff_minor: number; runway: RunwayView; forward: RunwayView; forward_diff_months: number | null;
};
export type Comparison = { state: Projection['state']; reason: string | null; scenarios: ScenarioRead[] };

export function compare(books: Books, a: Assumptions, s: Scenarios): Comparison {
  const sets: Record<ScenarioKey, Scenarios> = { base: NO_SCENARIOS, delayed: { ...NO_SCENARIOS, delays: s.delays }, hire: { ...NO_SCENARIOS, hires: s.hires }, both: s };
  const recorded: Record<ScenarioKey, boolean> = { base: true, delayed: s.delays.length > 0, hire: s.hires.length > 0, both: s.delays.length > 0 && s.hires.length > 0 };
  const base = project(books, a, NO_SCENARIOS, COMPARE_MONTHS);
  if (base.state !== 'modelled') return { state: base.state, reason: base.reason, scenarios: [] };
  const runway = bookRunway(books);
  const end = monthEnd(addMonths(monthOf(books.as_of), COMPARE_MONTHS));
  const one = (key: ScenarioKey) => {
    const p = project(books, a, sets[key], COMPARE_MONTHS);
    const burn = Math.round(-p.months.reduce((t, m) => t + m.net_minor, 0) / COMPARE_MONTHS) + 0;
    return { p, burn, forward: wrap(runwayOf({ value: p.opening_minor, as_of: books.as_of }, { value: burn, as_of: end }, 'forward_three_month_average')) };
  };
  const b = one('base');
  return {
    state: 'modelled', reason: null,
    scenarios: SCENARIO_KEYS.map((key) => {
      const x = one(key), bm = b.forward.read?.months ?? null, xm = x.forward.read?.months ?? null;
      return {
        key, recorded: recorded[key],
        closing: x.p.months.map((m, i) => ({ month: m.month, minor: m.closing_minor, diff_minor: m.closing_minor - b.p.months[i].closing_minor })),
        average_burn_minor: x.burn, average_burn_diff_minor: x.burn - b.burn,
        // The default rule reads a closed month, so no plan moves it.
        runway, forward: x.forward, forward_diff_months: bm === null || xm === null ? null : Math.round((xm - bm) * 10) / 10,
      };
    }),
  };
}

/** Everything a page or an export prints about one body. One function, so the two cannot disagree. */
export function viewOf(body: Body) {
  return {
    books: body.books, assumptions: body.assumptions, scenarios: body.scenarios,
    runway: bookRunway(body.books),
    trend: body.books.periods.map((p) => ({ as_of: p.as_of, minor: p.unrestricted_minor })),
    commitments: project(body.books, body.assumptions, NO_SCENARIOS, COMMITMENT_MONTHS),
    /** When each delayed collection arrives, by its key. */
    arrivals: arrivalsOf(body.assumptions, body.scenarios),
    comparison: compare(body.books, body.assumptions, body.scenarios),
  };
}
export type View = ReturnType<typeof viewOf>;
