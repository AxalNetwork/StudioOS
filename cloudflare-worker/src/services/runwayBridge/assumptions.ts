/**
 * D10639 part 2 (#10639): what a revision holds, and its fingerprint. Pure.
 *
 * A revision is one canonical body: the assumptions, the scenarios and the
 * books they were saved over. Keys and items are sorted before anything is
 * stored or hashed, so the same inputs in any order give the same body, the
 * same fingerprint and the same figures.
 */
import type { Books } from './bridge';
import { isDay, isMonth } from './dates';

export type Dated = { key: string; label: string; amount_minor: number; due_on: string };
export type Reserve = { key: string; label: string; amount_minor: number };
/** `recurring_burn_minor` null is "not recorded", never 0. */
export type Assumptions = { recurring_burn_minor: number | null; one_offs: Dated[]; collections: Dated[]; reserves: Reserve[] };
export type Delay = { collection_key: string; days: number };
export type Hire = { key: string; role: string; start_month: string; monthly_minor: number };
export type Scenarios = { delays: Delay[]; hires: Hire[] };
export type Body = { assumptions: Assumptions; scenarios: Scenarios; books: Books };

export const NO_ASSUMPTIONS: Assumptions = { recurring_burn_minor: null, one_offs: [], collections: [], reserves: [] };
export const NO_SCENARIOS: Scenarios = { delays: [], hires: [] };
export const MAX_ITEMS = 50;
/** Keeps every sum of a revision's items inside whole-number range. */
export const MAX_MINOR = 1_000_000_000_000;

export class RunwayRefusal extends Error {
  code: string; status: 400 | 403 | 404 | 409 | 503;
  constructor(status: 400 | 403 | 404 | 409 | 503, code: string, message: string) { super(message); this.status = status; this.code = code; }
}
const bad = (message: string) => new RunwayRefusal(400, 'assumptions_invalid', message);

const obj = (v: unknown, what: string, keys: string[]): Record<string, unknown> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad(`${what} is not readable.`);
  const extra = Object.keys(v).find((k) => !keys.includes(k));
  if (extra) throw bad(`${what} has a field this forecast does not use.`);
  return v as Record<string, unknown>;
};
export const minorIn = (v: unknown, what: string, min = 1): number => {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < min || v > MAX_MINOR) throw bad(`${what} is a whole number of the currency's smallest unit, ${min === 0 ? '0 or more' : 'more than 0'}.`);
  return v;
};
const words = (v: unknown, what: string, max = 120): string => {
  const t = typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '';
  if (!t || t.length > max) throw bad(`${what} needs a name of up to ${max} characters.`);
  return t;
};
const key = (v: unknown, what: string): string => {
  if (typeof v !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(v)) throw bad(`${what} needs a key of letters, digits, _ or -.`);
  return v;
};
function list<T>(v: unknown, what: string, one: (x: unknown) => T, id: (x: T) => string): T[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > MAX_ITEMS) throw bad(`${what} is a list of up to ${MAX_ITEMS}.`);
  const out = v.map(one).sort((a, b) => (id(a) < id(b) ? -1 : id(a) > id(b) ? 1 : 0));
  if (new Set(out.map(id)).size !== out.length) throw bad(`${what} names the same item twice.`);
  return out;
}

export function readAssumptions(v: unknown): Assumptions {
  const o = obj(v, 'The assumptions', ['recurring_burn_minor', 'one_offs', 'collections', 'reserves']);
  const dated = (what: string) => (x: unknown): Dated => {
    const i = obj(x, what, ['key', 'label', 'amount_minor', 'due_on']);
    if (!isDay(i.due_on)) throw bad(`${what} needs a date like 2027-01-31.`);
    return { key: key(i.key, what), label: words(i.label, what), amount_minor: minorIn(i.amount_minor, what), due_on: i.due_on };
  };
  return {
    recurring_burn_minor: o.recurring_burn_minor === undefined || o.recurring_burn_minor === null ? null : minorIn(o.recurring_burn_minor, 'Recurring burn', 0),
    one_offs: list(o.one_offs, 'One-off commitments', dated('A one-off commitment'), (x) => x.key),
    collections: list(o.collections, 'Collections', dated('A collection'), (x) => x.key),
    reserves: list(o.reserves, 'Reserves', (x) => {
      const i = obj(x, 'A reserve', ['key', 'label', 'amount_minor']);
      return { key: key(i.key, 'A reserve'), label: words(i.label, 'A reserve'), amount_minor: minorIn(i.amount_minor, 'A reserve') };
    }, (x) => x.key),
  };
}

export function readScenarios(v: unknown, a: Assumptions): Scenarios {
  const o = obj(v, 'The scenarios', ['delays', 'hires']);
  return {
    // One delay per collection: two would make the answer depend on which came first.
    delays: list(o.delays, 'Delayed collections', (x) => {
      const i = obj(x, 'A delayed collection', ['collection_key', 'days']);
      const k = key(i.collection_key, 'A delayed collection');
      if (!a.collections.some((c) => c.key === k)) throw bad('A delayed collection names a collection this revision does not hold.');
      if (typeof i.days !== 'number' || !Number.isInteger(i.days) || i.days < 1 || i.days > 730) throw bad('A delay is 1 to 730 days.');
      return { collection_key: k, days: i.days };
    }, (x) => x.collection_key),
    hires: list(o.hires, 'New hires', (x) => {
      const i = obj(x, 'A new hire', ['key', 'role', 'start_month', 'monthly_minor']);
      if (!isMonth(i.start_month)) throw bad('A new hire starts in a month like 2027-01.');
      return { key: key(i.key, 'A new hire'), role: words(i.role, 'A new hire'), start_month: i.start_month, monthly_minor: minorIn(i.monthly_minor, 'A new hire') };
    }, (x) => x.key),
  };
}

/** JSON with every object's keys sorted. The lists are already in order (above, and `booksOf`). */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}
export async function fingerprintOf(text: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
