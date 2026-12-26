/**
 * D10647 part 2 (#10647): what a revision holds. Pure: no database, no clock.
 *
 * A field left out of a request is carried from the revision before; a field sent as null is cleared to "Not recorded".
 * Nothing is defaulted to 0.
 */
import { exponentOf } from '../../../../frontend/src/lib/money.js';
import { isDay } from '../runwayBridge/dates';
import { invalid } from './refusal';

export type Milestone = { key: string; label: string; evidence: string | null; due_on: string | null };
export type RequiredEvidence = { key: string; label: string };
export type Terms = {
  target_minor: number; currency: string; period_start: string | null; period_end: string | null; close_on: string | null;
  price_per_share_micros: number | null; pool_top_up_shares: number | null; milestones: Milestone[]; required_evidence: RequiredEvidence[];
};
export const TERM_FIELDS = ['target_minor', 'currency', 'period_start', 'period_end', 'close_on', 'price_per_share_micros', 'pool_top_up_shares', 'milestones', 'required_evidence'] as const;
/** Keeps every sum and the engine's own whole-share arithmetic inside exact range. */
export const MAX_MINOR = 1_000_000_000_000_00;
const MAX_SHARES = 100_000_000_000;
const MAX_MICROS = 1_000_000_000_000;
export const MAX_ITEMS = 30;

const day = (v: unknown, field: string, what: string): string | null => {
  if (v === null) return null;
  if (!isDay(v)) throw invalid(`${what} is a date like 2027-06-30.`, field);
  return v;
};
export const words = (v: unknown, field: string, what: string, max: number): string => {
  const t = typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '';
  if (!t || t.length > max) throw invalid(`${what} is text of up to ${max} characters.`, field);
  return t;
};
const whole = (v: unknown, field: string, what: string, min: number, max: number): number => {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > max) throw invalid(`${what} is a whole number of at least ${min}.`, field);
  return v;
};
const item = (v: unknown, field: string, keys: string[]): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some((k) => !keys.includes(k))) throw invalid(`An item of ${field} is not readable.`, field);
  return v as Record<string, unknown>;
};
const keyed = <T extends { key: string }>(v: unknown, field: string, one: (x: unknown) => T): T[] => {
  if (v === null) return [];
  if (!Array.isArray(v) || v.length > MAX_ITEMS) throw invalid(`${field} is a list of up to ${MAX_ITEMS}.`, field);
  const out = v.map(one);
  if (out.some((x) => !/^[A-Za-z0-9_-]{1,40}$/.test(x.key)) || new Set(out.map((x) => x.key)).size !== out.length) {
    throw invalid(`Each item of ${field} needs its own key of letters, digits, _ or -.`, field);
  }
  return out;
};

export function readTerms(body: Record<string, unknown>, before: Terms | null): Terms {
  const given = (k: keyof Terms) => body[k] !== undefined;
  const pick = <K extends keyof Terms>(k: K, read: (v: unknown) => Terms[K], none: Terms[K]): Terms[K] => (given(k) ? read(body[k]) : before ? before[k] : none);
  if (!before && (!given('target_minor') || !given('currency'))) throw invalid('Set a target and its currency to start the first revision.', given('target_minor') ? 'currency' : 'target_minor');
  const terms: Terms = {
    target_minor: pick('target_minor', (v) => whole(v, 'target_minor', 'The target, in the currency’s smallest unit,', 1, MAX_MINOR), 0),
    currency: pick('currency', (v) => {
      if (typeof v !== 'string' || !/^[A-Z]{3}$/.test(v) || exponentOf(v) === null) throw invalid('The currency is a three-letter code like USD.', 'currency');
      return v;
    }, ''),
    period_start: pick('period_start', (v) => day(v, 'period_start', 'The start of the raise'), null),
    period_end: pick('period_end', (v) => day(v, 'period_end', 'The end of the raise'), null),
    close_on: pick('close_on', (v) => day(v, 'close_on', 'The close date'), null),
    price_per_share_micros: pick('price_per_share_micros', (v) => (v === null ? null : whole(v, 'price_per_share_micros', 'The price per share, in millionths,', 1, MAX_MICROS)), null),
    pool_top_up_shares: pick('pool_top_up_shares', (v) => (v === null ? null : whole(v, 'pool_top_up_shares', 'The option pool top-up, in shares,', 0, MAX_SHARES)), null),
    milestones: pick('milestones', (v) => keyed(v, 'milestones', (x) => {
      const i = item(x, 'milestones', ['key', 'label', 'evidence', 'due_on']);
      return { key: String(i.key ?? ''), label: words(i.label, 'milestones', 'A milestone', 160), evidence: i.evidence == null ? null : words(i.evidence, 'milestones', 'A milestone’s evidence', 200), due_on: day(i.due_on ?? null, 'milestones', 'A milestone’s date') };
    }), []),
    required_evidence: pick('required_evidence', (v) => keyed(v, 'required_evidence', (x) => {
      const i = item(x, 'required_evidence', ['key', 'label']);
      return { key: String(i.key ?? ''), label: words(i.label, 'required_evidence', 'A piece of required evidence', 200) };
    }), []),
  };
  if (given('currency') && before && terms.currency !== before.currency && !given('target_minor')) {
    throw invalid('A new currency needs its own target. An amount is never converted.', 'target_minor');
  }
  if (given('currency') && before && terms.currency !== before.currency && before.price_per_share_micros !== null && !given('price_per_share_micros')) {
    throw invalid('A new currency needs its own price per share, or none. A price is never converted.', 'price_per_share_micros');
  }
  if (terms.period_start && terms.period_end && terms.period_end < terms.period_start) throw invalid('The raise ends before it starts.', 'period_end');
  return terms;
}

/** The parts of a round two sets of terms differ in, in the words `raise_round_gaps.about` uses. */
export function changedParts(before: Terms, after: Terms): string[] {
  const differs = (...keys: (keyof Terms)[]) => keys.some((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
  // The same number in another currency is another price.
  const priced = before.price_per_share_micros !== null || after.price_per_share_micros !== null;
  return [
    differs('target_minor', 'currency') && 'target', differs('period_start', 'period_end', 'close_on') && 'period',
    (differs('price_per_share_micros') || (priced && differs('currency'))) && 'price', differs('pool_top_up_shares') && 'pool',
    differs('milestones') && 'milestones', differs('required_evidence') && 'evidence',
  ].filter((x): x is string => !!x);
}
