/**
 * D10639 part 2 (#10639): the cash bridge of one entity in one currency, over
 * the statements D5833 stores. Pure: no database, no clock (`today` is given).
 *
 *   opening   the balance sheet's own cash total at the end of the month before
 *   collections   the profit and loss's own income total for exactly that
 *             calendar month, on a CASH basis. On an accrual basis income
 *             holds unpaid invoices, so it is not read here.
 *   outflows   that income total less the same statement's net income: every
 *             cost it records. Its expense total alone leaves out cost of
 *             sales. Income listed apart from the income total is netted off
 *             here. Without a net income, the expense total.
 *   closing   the balance sheet's own cash total at the end of the month
 *   restricted   what the founder marked restricted by that day (never inferred)
 *
 * Nothing is plugged. When opening plus collections less outflows is not the
 * closing balance, the period is `unresolved` and carries the difference: the
 * four figures stay as their sources gave them. That is also what lets the
 * month's burn be used at all. D5833's rule is that a profit and loss is not
 * cash burn and only two balance sheets support it; a reconciled bridge is that
 * proof, so an unreconciled month gives no burn and no runway.
 */
import { exponentOf } from '../../../../frontend/src/lib/money.js';
import type { Basis, Line, LineKind, Period, Provider, Report } from '../financialStatements/contract';
import { calendarMonth } from '../financialStatements/beside';
import { staleAt } from '../decks/freshness';
import { addMonths, daysBetween, lastClosedMonth, monthEnd, monthOf } from './dates';

export const BRIDGE_PERIODS = 3;

/** One statement as `readLatest` returns it: only the fields the bridge reads. */
export type Statement = {
  uid: string; provider: Provider; entity_key: string; report: Report; basis: Basis; currency: string; precision: number;
  requested: Period; returned: Period | null; period_mismatch: boolean; revision: number; imported_at: string;
  lines: Pick<Line, 'kind' | 'state' | 'amount_minor' | 'source_key' | 'label' | 'reason'>[];
};
export type Restriction = {
  uid: string; amount_minor: number; effective_on: string; reason: string; recorded_by: number; recorded_at: string;
  released_on: string | null; release_reason: string | null;
};

export type LineRead = 'recorded' | 'missing' | 'unreadable' | 'unsupported';
export type Source = { statement_uid: string; provider: Provider; report: Report; label: string; source_key: string; basis: Basis; revision: number; period: Period; imported_at: string };
export type BridgeLine = { state: LineRead; amount_minor: number | null; reason: string | null; source: Source | null };
export type PeriodState = 'resolved' | 'unresolved' | 'unavailable';
export type BridgePeriod = {
  month: string; as_of: string; state: PeriodState; reason: string | null;
  opening: BridgeLine; collections: BridgeLine; outflows: BridgeLine; closing: BridgeLine;
  /** closing − (opening + collections − outflows). 0 when it reconciles, null when a line is not recorded. */
  difference_minor: number | null;
  restricted_minor: number; restrictions: string[]; unrestricted_minor: number | null; net_burn_minor: number | null;
};
export type Books = {
  provider: Provider; entity_key: string; currency: string; as_of: string; periods: BridgePeriod[]; restrictions: Restriction[];
};

const month = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const none = (state: LineRead, reason: string, source: Source | null = null): BridgeLine => ({ state, amount_minor: null, reason, source });
const NAME: Record<Provider, string> = { quickbooks: 'QuickBooks', xero: 'Xero' };

const sourceOf = (s: Statement, l: Pick<Line, 'label' | 'source_key'>): Source => ({
  statement_uid: s.uid, provider: s.provider, report: s.report, label: l.label, source_key: l.source_key, basis: s.basis, revision: s.revision, period: s.returned ?? s.requested, imported_at: s.imported_at,
});

/** One statement's own total of a kind, as whole minor units of its currency. Never summed from accounts. */
function total(s: Statement, kind: LineKind, what: string): BridgeLine {
  if (s.period_mismatch) return none('unsupported', `The statement for ${what} came back for a different period than it was asked for.`);
  const line = s.lines.find((l) => l.kind === kind);
  if (!line) return none('missing', `The statement has no total for ${what}.`);
  const source = sourceOf(s, line);
  if (line.state === 'absent') return none('missing', `The statement reports no amount for ${what}.`, source);
  if (line.state === 'unreadable') return none('unreadable', `${what[0].toUpperCase()}${what.slice(1)} could not be read. ${line.reason ?? ''}`.trim(), source);
  if (s.precision !== exponentOf(s.currency)) return none('unsupported', `The statement reports ${what} to a different number of decimals than ${s.currency} uses.`, source);
  const n = Number(line.amount_minor);
  if (!Number.isSafeInteger(n)) return none('unsupported', `${what} is too large to work with exactly.`, source);
  return { state: 'recorded', amount_minor: Object.is(n, -0) ? 0 : n, reason: null, source };
}

const BASIS_ORDER: Record<Basis, number> = { cash: 0, accrual: 1, unknown: 2 };

/** The cash total on one day. Cash is cash on either basis; two statements of the same day that differ are not chosen between. */
function balanceOn(statements: Statement[], day: string): BridgeLine {
  const what = `cash on ${day}`;
  const found = statements.filter((s) => s.report === 'balance_sheet' && 'as_of' in s.requested && s.requested.as_of === day)
    .sort((a, b) => BASIS_ORDER[a.basis] - BASIS_ORDER[b.basis] || a.uid.localeCompare(b.uid));
  if (!found.length) return none('missing', `No balance for ${day}.`);
  const reads = found.map((s) => total(s, 'cash_total', what));
  const recorded = reads.filter((r) => r.state === 'recorded');
  if (new Set(recorded.map((r) => r.amount_minor)).size > 1) return none('unsupported', `Two imported statements give different cash on ${day}.`);
  return recorded[0] ?? reads[0];
}

function flowIn(statements: Statement[], m: string, kind: 'revenue_total' | 'expense_total'): BridgeLine {
  const what = kind === 'revenue_total' ? `collections in ${month(m)}` : `outflows in ${month(m)}`;
  const all = statements.filter((s) => s.report === 'profit_and_loss' && calendarMonth(s.requested) === m);
  const cash = all.find((s) => s.basis === 'cash');
  if (cash) return total(cash, kind, what);
  if (all.length) return none('unsupported', `The ${month(m)} profit and loss is not on a cash basis, so it counts invoices and bills that have not been paid. Import it on a cash basis.`);
  return none('missing', `No profit and loss for ${month(m)}.`);
}

/** Every cost one cash-basis month records: income less net income, two totals of one statement. */
function outflowsIn(statements: Statement[], m: string): BridgeLine {
  const listed = flowIn(statements, m, 'expense_total');
  const cash = statements.find((s) => s.report === 'profit_and_loss' && calendarMonth(s.requested) === m && s.basis === 'cash');
  if (!cash || cash.period_mismatch) return listed;
  const what = `outflows in ${month(m)}`;
  const income = total(cash, 'revenue_total', what), net = total(cash, 'net_income', what);
  if (income.state !== 'recorded' || net.state !== 'recorded') return listed;
  const amount = income.amount_minor! - net.amount_minor!;
  // Below zero, other income exceeds every cost: that is not a payment, so the listed total stands and the check says what is left.
  if (!Number.isSafeInteger(amount) || amount < 0 || amount === listed.amount_minor) return listed;
  return { ...income, amount_minor: amount, source: { ...net.source!, label: `${income.source!.label} less ${net.source!.label}` } };
}

/** What was marked restricted and not yet released at the end of `day`. */
export function restrictedOn(marks: Restriction[], day: string): Restriction[] {
  return marks.filter((m) => m.effective_on <= day && !(m.released_on && m.released_on <= day));
}

function periodOf(statements: Statement[], marks: Restriction[], m: string): BridgePeriod {
  const asOf = monthEnd(m);
  const opening = balanceOn(statements, monthEnd(addMonths(m, -1)));
  const closing = balanceOn(statements, asOf);
  const collections = flowIn(statements, m, 'revenue_total');
  const outflows = outflowsIn(statements, m);
  const lines = [opening, collections, outflows, closing];
  const held = restrictedOn(marks, asOf);
  const restricted = held.reduce((a, r) => a + r.amount_minor, 0);
  const complete = lines.every((l) => l.state === 'recorded');
  const difference = complete ? closing.amount_minor! - (opening.amount_minor! + collections.amount_minor! - outflows.amount_minor!) : null;
  const bad = lines.find((l) => l.state === 'unreadable');
  const gap = lines.filter((l) => l.state === 'missing' || l.state === 'unsupported');
  const state: PeriodState = bad ? 'unavailable' : gap.length || difference !== 0 ? 'unresolved' : 'resolved';
  const reason = bad ? bad.reason
    : gap.length ? [...new Set(gap.map((l) => l.reason))].join(' ')
      : difference !== 0 ? 'Opening plus collections less outflows does not equal the closing balance. The difference is shown and nothing is filled in.' : null;
  return {
    month: m, as_of: asOf, state, reason, opening, collections, outflows, closing, difference_minor: difference,
    restricted_minor: restricted, restrictions: held.map((r) => r.uid).sort(),
    // A closing balance that was read is still a balance when the month's flows are not: it is shown, and no burn is.
    unrestricted_minor: closing.state === 'recorded' ? closing.amount_minor! - restricted : null,
    net_burn_minor: state === 'resolved' ? outflows.amount_minor! - collections.amount_minor! : null,
  };
}

export const entityId = (e: { provider: string; entity_key: string; currency: string }) => `${e.provider}:${e.entity_key}:${e.currency}`;
export const providerName = (p: string) => NAME[p as Provider] ?? p;

/** Each entity and currency with statements, with its last three closed periods. A currency never meets another. */
export function booksOf(statements: Statement[], marks: (Restriction & { provider: string; entity_key: string; currency: string })[], today: string): Books[] {
  const groups = new Map<string, Statement[]>();
  for (const s of statements) groups.set(entityId(s), [...(groups.get(entityId(s)) ?? []), s]);
  const closed = lastClosedMonth(today);
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([id, list]) => {
    const months = list.map((s) => ('as_of' in s.requested
      ? (s.requested.as_of === monthEnd(monthOf(s.requested.as_of)) ? monthOf(s.requested.as_of) : null)
      : calendarMonth(s.requested))).filter((m): m is string => !!m && m <= closed).sort();
    const last = months.at(-1) ?? closed;
    const own = marks.filter((m) => entityId(m) === id)
      .map(({ uid, amount_minor, effective_on, reason, recorded_by, recorded_at, released_on, release_reason }) => ({ uid, amount_minor, effective_on, reason, recorded_by, recorded_at, released_on, release_reason }))
      .sort((a, b) => a.effective_on.localeCompare(b.effective_on) || a.uid.localeCompare(b.uid));
    const { provider, entity_key, currency } = list[0];
    return {
      provider, entity_key, currency, as_of: monthEnd(last),
      periods: Array.from({ length: BRIDGE_PERIODS }, (_, i) => periodOf(list, own, addMonths(last, i - BRIDGE_PERIODS + 1))),
      restrictions: own,
    };
  });
}

/**
 * Q5 A: when a balance is too old for a board pack. The balance is a month end,
 * so it is stale once a later month has closed AND it is past the provider's
 * cadence (`staleAt`, 30 days for the ledgers). Both, because a 31-day month
 * would otherwise go stale on its last day, before the next one can be imported.
 */
export function staleBalance(books: Pick<Books, 'provider' | 'as_of'>, today: string): { stale: boolean; age_days: number; as_of: string } {
  return { stale: monthOf(books.as_of) < lastClosedMonth(today) && staleAt(books.provider, books.as_of, today), age_days: Math.max(0, daysBetween(books.as_of, today)), as_of: books.as_of };
}
