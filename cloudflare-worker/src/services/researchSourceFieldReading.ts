/**
 * D10622 part 1 (#10622) — Research imports: reading one staged cell. Pure: no clock, no database, no log.
 *
 * `readRecordFields` turns one record's captured cells into one reading per column of its source: a normalized value,
 * or a reason it is held or excluded. It adds the checks #7743's `readAmount` does not make, and uses that reader for
 * the shapes of an amount:
 *   · a spreadsheet error, prose or a second currency in either bound of an amount holds the whole field, no amounts;
 *   · a currency or a unit the source leaves out holds the field until the column's rule supplies it. The source's own
 *     words always win over the rule;
 *   · two columns of one record that feed the same money fact in different currencies are both held;
 *   · a blank cell and an absent column are missing, with which of the two, and never 0. A written 0 is 0, whatever
 *     its unit, so it needs neither a unit nor a currency.
 * No reason names a value.
 */
import { ISO_4217_CODES } from './currencies';
import {
  AMOUNT_UNIT, CENT_DIGITS, MONEY_FACTS, normaliseGeography, normaliseStage, readAmount, type MoneyFact,
} from './researchFundObservations';
import { DIRECTORY_MONEY, contactShaped } from './researchSourceRules';

/** Raised when a change here would read an already held cell differently, so a recheck reads held cells again. */
export const PARSER_VERSION = 'fields-10622.1';

export const HOLD_REASONS = Object.freeze([
  'currency_mismatch', 'error_value', 'prose_in_bound', 'unit_unclear', 'currency_unclear', 'unreadable_amount',
  'contact_shaped', 'store_right_not_recorded', 'awaiting_recheck',
] as const);
export type HoldReason = typeof HOLD_REASONS[number];
export const EXCLUDED_REASONS = Object.freeze([
  'contact_withheld', 'store_not_allowed', 'terms_not_allowed', 'excluded_by_reviewer',
] as const);
export type ExcludedReason = typeof EXCLUDED_REASONS[number];

export const RULE_UNITS = Object.freeze(['one', 'thousand', 'million'] as const);
export interface ColumnReadingRule { currency: string | null; unit: typeof RULE_UNITS[number] | null }
export const DEFAULT_RULE: ColumnReadingRule = Object.freeze({ currency: null, unit: null });

export type FieldKind = 'amount' | 'stage' | 'geography' | 'text' | 'contact';
export interface SourceColumn { column_name: string; class: string; role: string | null; destination: string }
export type StoreRight = 'allowed' | 'not_recorded' | 'not_allowed' | 'terms_not_allowed';

export interface FieldReading {
  kind: FieldKind;
  state: 'not_reviewed' | 'held' | 'excluded';
  reason: HoldReason | ExcludedReason | null;
  value: Record<string, unknown> | null;
  unit: 'hundredths' | null;
  currency: string | null;
  missing: 'blank_in_source' | 'column_absent' | null;
  /** The reading used the column rule, or read a number whose unit the source left out. */
  dependent: boolean;
}

/** What a column is read as now: its role and destination. A stored reading made under another use is not reused. */
export const useOf = (c: SourceColumn) => `${c.role ?? ''}>${c.destination}`;

/** The money fact a column feeds, or null. A `money` role with no destination is read as money and feeds nothing. */
export function moneyFactOf(c: SourceColumn): MoneyFact | null {
  const named = c.destination.startsWith('fact:') ? c.destination.slice(5) : '';
  return (MONEY_FACTS as readonly string[]).includes(named) ? named as MoneyFact : DIRECTORY_MONEY[c.destination] ?? null;
}
export function kindOf(c: SourceColumn): FieldKind {
  if (c.class === 'contact') return 'contact';
  if (c.role === 'money' || moneyFactOf(c)) return 'amount';
  if (c.destination === 'fact:investment_stage') return 'stage';
  if (c.destination === 'fact:investment_geography') return 'geography';
  return 'text';
}

/** A bare number under this names no unit a reader could trust: "250" may be thousands or millions. */
export const BARE_NUMBER_CLEAR_FROM = 10_000;

const SHEET_ERROR = /#(?:VALUE|REF|N\/A|NA|NAME|NUM|DIV\/0|NULL|SPILL|CALC|FIELD|CONNECT|BLOCKED|UNKNOWN|BUSY|ERROR|GETTING_DATA)\b[!?]?|#{3,}|\bErr:\d{3}\b/i;
const WHOLE_ERROR = new RegExp(`^\\s*(?:${SHEET_ERROR.source})\\s*$`, 'i');
const LOWER_CODE = /(?<![A-Za-z])(?:usd|eur|gbp|chf|cad|aud|sgd|sek|nok|dkk|jpy|inr)(?![A-Za-z])/gi;
const NUMBER = new RegExp(`(\\d+(?:[.,]\\d+)*)\\s*(${AMOUNT_UNIT})?(?![a-z])`, 'gi');
const SUFFIX = { one: '', thousand: 'k', million: 'm' } as const;
const SYMBOL_CODES: Readonly<Record<string, (code: string) => boolean>> = {
  '€': (c) => c === 'EUR', '£': (c) => c === 'GBP', $: (c) => c.endsWith('D'),
};

const isBlank = (v: unknown): boolean => v === null || v === undefined || (typeof v === 'string' && v.trim() === '')
  || (Array.isArray(v) && v.every(isBlank));
const textOf = (v: unknown): string => (Array.isArray(v) ? v.filter((x) => !isBlank(x)).map(textOf).join(', ') : String(v));

type Money = Pick<FieldReading, 'value' | 'currency' | 'dependent'> & { reason: HoldReason | null };

/** One money cell. `currency` is what the cell states or the rule supplies, reported even when the cell is held. */
export function readMoney(fact: MoneyFact, raw: unknown, heading: string, rule: ColumnReadingRule): Money {
  const held = (reason: HoldReason, currency: string | null = null, dependent = false): Money => ({ reason, value: null, currency, dependent });
  if (typeof raw !== 'string' && typeof raw !== 'number') return held('unreadable_amount');
  const written = String(raw).trim();
  if (SHEET_ERROR.test(written)) return held('error_value');
  const text = written.replace(LOWER_CODE, (c) => c.toUpperCase());
  // Only a real currency in the heading counts: "MIN" or "VCT" names none.
  const marks = [...heading.matchAll(/(?<![A-Za-z])[A-Z]{3}(?![A-Za-z])/g)].map((m) => m[0]).filter((c) => ISO_4217_CODES.has(c));
  const head = [...marks, ...(heading.match(/[€£$]/g) ?? [])].join(' ');

  const numbers = [...text.matchAll(NUMBER)].map((m) => ({ zero: /^[0.,]+$/.test(m[1]), unit: m[2] ?? null }));
  const zero = numbers.length > 0 && numbers.every((n) => n.zero);
  // A first bound with no unit takes the second's (#7743), so the last number decides whether a unit is missing.
  const last = numbers[numbers.length - 1];
  const unitMissing = !!last && !zero && last.unit === null;
  const sized = unitMissing && rule.unit ? text.replace(NUMBER, (all: string, digits: string, unit?: string) => (unit ? all : `${digits}${SUFFIX[rule.unit!]}`)) : text;

  const r = readAmount(fact, sized, head);
  if (r.currency_basis === 'conflicting') return held('currency_mismatch');
  if (r.currency !== null && !ISO_4217_CODES.has(r.currency)) return held('prose_in_bound');
  if (r.qualifier === 'as_stated') {
    if (r.review_flags?.includes('two_units')) return held('unit_unclear', r.currency);
    if (r.review_flags) return held('unreadable_amount', r.currency);
    const words = text.replace(NUMBER, ' ').replace(/(?<![A-Za-z])[A-Z]{3}(?![A-Za-z])/g, (c) => (ISO_4217_CODES.has(c) ? ' ' : c));
    return held(numbers.length === 0 || /\p{L}/u.test(words) ? 'prose_in_bound' : 'unreadable_amount', r.currency);
  }
  const dependent = unitMissing || (!zero && r.currency === null);
  const cents = r.max_cents ?? r.point_cents ?? r.min_cents ?? 0;
  if (unitMissing && !rule.unit && cents < BARE_NUMBER_CLEAR_FROM * 10 ** CENT_DIGITS) return held('unit_unclear', r.currency, dependent);
  let currency = r.currency;
  if (currency === null && !zero) {
    if (!rule.currency) return held('currency_unclear', null, dependent);
    const symbol = text.match(/[€£$]/)?.[0];
    if (symbol && !SYMBOL_CODES[symbol](rule.currency)) return held('currency_mismatch', null, dependent);
    if (marks.some((m) => m !== rule.currency)) return held('currency_mismatch', null, dependent);
    currency = rule.currency;
  }
  return { reason: null, currency, dependent,
    value: { qualifier: r.qualifier, min_cents: r.min_cents, max_cents: r.max_cents, point_cents: r.point_cents } };
}

/** One record's cells → one reading per column of its source, in the source's order. */
export function readRecordFields(cells: ReadonlyMap<string, unknown>, columns: readonly SourceColumn[],
  rules: ReadonlyMap<string, ColumnReadingRule>, store: StoreRight): Map<string, FieldReading> {
  const out = new Map<string, FieldReading>();
  /** Per money fact: each column that feeds it, with the currency its cell names. */
  const byFact = new Map<string, Array<{ column: string; currency: string }>>();
  for (const c of columns) {
    const kind = kindOf(c);
    const put = (r: Partial<FieldReading>) => out.set(c.column_name, { kind, state: 'not_reviewed', reason: null, value: null, unit: null, currency: null, missing: null, dependent: false, ...r });
    const hold = (reason: HoldReason, dependent = false) => put({ state: 'held', reason, dependent });
    if (kind === 'contact') { put({ state: 'excluded', reason: 'contact_withheld' }); continue; }
    if (store === 'terms_not_allowed') { put({ state: 'excluded', reason: 'terms_not_allowed' }); continue; }
    if (store === 'not_allowed') { put({ state: 'excluded', reason: 'store_not_allowed' }); continue; }
    if (store === 'not_recorded') { hold('store_right_not_recorded'); continue; }
    const raw = cells.get(c.column_name);
    if (isBlank(raw)) { put({ missing: cells.has(c.column_name) ? 'blank_in_source' : 'column_absent' }); continue; }
    if (contactShaped(raw)) { hold('contact_shaped'); continue; }
    if (kind === 'amount') {
      const fact = moneyFactOf(c);
      const m = readMoney(fact ?? MONEY_FACTS[0], raw, c.column_name, rules.get(c.column_name) ?? DEFAULT_RULE);
      if (fact && m.currency) byFact.set(fact, [...(byFact.get(fact) ?? []), { column: c.column_name, currency: m.currency }]);
      if (m.reason) hold(m.reason, m.dependent);
      else put({ value: m.value, unit: 'hundredths', currency: m.currency, dependent: m.dependent });
      continue;
    }
    const text = textOf(raw);
    if (WHOLE_ERROR.test(text)) { hold('error_value'); continue; }
    if (kind === 'stage') { const s = normaliseStage(text); put({ value: { terms: s.terms, unmatched: s.unmatched.length } }); continue; }
    if (kind === 'geography') { const g = normaliseGeography(text); put({ value: { countries: g.countries, regions: g.regions, unmatched: g.unmatched.length } }); continue; }
    put({});
  }
  for (const group of byFact.values()) {
    if (new Set(group.map((g) => g.currency)).size < 2) continue;
    for (const g of group) {
      const was = out.get(g.column)!;
      if (was.state === 'held') continue;
      out.set(g.column, { ...was, state: 'held', reason: 'currency_mismatch', value: null, unit: null, currency: null });
    }
  }
  return out;
}
