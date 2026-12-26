/**
 * D10640 part 4 (#10640) — an opportunity's renewal decisions. Renewal is its own recorded decision: a delivery, a
 * payment or a signed proposal never renews a customer. Recurring revenue is read from the recorded renewals only.
 */
import type { Env, User } from '../types';
import { calendarDay } from './growKpis';
import { cents, oneOf, Refused } from './growWriters';
import { happened, words } from './growOpportunityDelivery';

type Body = Record<string, unknown>;
type Decision = 'renew' | 'not_renewing' | 'later';
type Row = {
  uid: string; opportunity_id: number; seq: number; decision: Decision; decided_on: string; reason: string | null; note: string | null; term_months: number | null; amount_cents: number | null;
  currency: string | null; starts_on: string | null; ends_on: string | null; next_decision_on: string | null; at: string; by_name?: string | null;
};
const personName = (v: unknown) => (typeof v === 'string' && v.trim() && !v.includes('@') ? v.trim() : null);

/** The same day `months` later, or the last day of a shorter month: a term from 31 Jan for one month ends on 28 Feb. */
export function addMonths(day: string, months: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10);
}
const dayOf = (v: unknown, field: string, sentence: string): string => {
  const d = calendarDay(v);
  if (!d) throw new Refused(400, sentence, field);
  return d;
};

/** Checks one decision against the ones before it. `services/growOpportunities.ts` writes it, with the stage it changes. */
export async function renewalDecision(env: Env, opp: number, user: User, b: Body, now: Date) {
  const decision = oneOf(b.decision, ['renew', 'not_renewing', 'later'] as const, 'decision', true)!;
  const before = (await env.DB.prepare('SELECT seq, decided_on, ends_on FROM grow_opportunity_renewals WHERE opportunity_id = ? ORDER BY seq').bind(opp).all<Pick<Row, 'seq' | 'decided_on' | 'ends_on'>>()).results ?? [];
  const last = before.at(-1);
  if (b.after_seq !== (last?.seq ?? 0)) throw renewalChanged();
  const on = happened(b.decided_on, 'decided_on', now, last?.decided_on ?? null, 'the last decision');
  const note = b.note == null || b.note === '' ? null : words(b.note, 1000, 'note', 'A note');
  const reason = decision === 'not_renewing' ? words(b.reason, 500, 'reason', 'Why the customer is lost') : null;
  let term: number | null = null; let sum: number | null = null; let currency: string | null = null; let starts: string | null = null; let ends: string | null = null; let next: string | null = null;
  if (decision === 'renew') {
    const signed = await env.DB.prepare("SELECT 1 AS ok FROM grow_opportunity_proposals WHERE opportunity_id = ? AND state = 'signed'").bind(opp).first();
    if (!signed) throw new Refused(409, 'Nothing was signed, so there is nothing to renew yet', 'decision', { code: 'nothing_signed' });
    if (!Number.isInteger(b.term_months) || Number(b.term_months) < 1 || Number(b.term_months) > 120) throw new Refused(400, 'Give the term in whole months, from 1 to 120', 'term_months');
    term = Number(b.term_months);
    if (cents(b.amount_cents, 'amount_cents') < 1) throw new Refused(400, 'Give the amount for the whole term, in cents and more than 0', 'amount_cents');
    sum = Number(b.amount_cents);
    currency = String(b.currency ?? '').trim().toLowerCase();
    if (!/^[a-z]{3}$/.test(currency)) throw new Refused(400, 'Give a three-letter currency code', 'currency');
    starts = dayOf(b.starts_on, 'starts_on', 'Give the date the term starts, written YYYY-MM-DD');
    const covered = before.map((r) => r.ends_on).filter((d): d is string => !!d).sort().at(-1);
    if (covered && starts < covered) throw new Refused(400, `The last term runs until ${covered}, so this one cannot start before then`, 'starts_on');
    ends = addMonths(starts, term);
  }
  if (decision === 'later') {
    next = dayOf(b.next_decision_on, 'next_decision_on', 'Say when you will decide, written YYYY-MM-DD');
    if (next <= on) throw new Refused(400, 'The new decision date comes after today’s decision', 'next_decision_on');
  }
  const uid = crypto.randomUUID().replace(/-/g, ''); const seq = (last?.seq ?? 0) + 1;
  const statement = env.DB.prepare(`INSERT INTO grow_opportunity_renewals (uid, opportunity_id, seq, decision, decided_on, reason, note, term_months, amount_cents, currency, starts_on, ends_on, next_decision_on, recorded_by, at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(uid, opp, seq, decision, on, reason, note, term, sum, currency, starts, ends, next, user.id, now.toISOString());
  return { uid, seq, decision, on, reason, statement };
}
export const renewalChanged = () => new Refused(409, 'Someone recorded a decision after you opened this. Nothing was saved. Reload to see it.', 'after_seq', { code: 'renewal_changed' });

export type Recurring = { currency: string; amount_cents: number; term_months: number; monthly_cents: number; starts_on: string; ends_on: string };
export type RenewalState = {
  state: 'not_due' | 'not_recorded' | 'later' | 'due' | 'renewed' | 'not_renewing'; on: string | null; due_on: string | null; reason: string | null; seq: number;
  /** The term that covers today, or null: then recurring revenue is a real zero. Null with a reason when the reader may not see amounts. */
  recurring: Recurring | null; recurring_reason: string | null;
};
const HIDDEN = 'Amounts are shown only to people who can change this venture.';

function stateOf(rows: Row[], signed: boolean, canWrite: boolean, today: string): RenewalState {
  const last = rows.at(-1);
  const now = rows.find((r) => r.decision === 'renew' && r.starts_on! <= today && today < r.ends_on!);
  const recurring = !canWrite || !now ? null
    : { currency: now.currency!, amount_cents: now.amount_cents!, term_months: now.term_months!, monthly_cents: Math.round(now.amount_cents! / now.term_months!), starts_on: now.starts_on!, ends_on: now.ends_on! };
  const money = { recurring, recurring_reason: canWrite ? (now ? null : 'No renewal covers today') : HIDDEN };
  if (!last) return { state: signed ? 'not_recorded' : 'not_due', on: null, due_on: null, reason: null, seq: 0, ...money };
  // A renewed customer is decided again when the term ends; "later" names its own day.
  const due = last.decision === 'renew' ? last.ends_on : last.next_decision_on;
  const state = due && due <= today ? 'due' : last.decision === 'renew' ? 'renewed' : last.decision;
  return { state, on: last.decided_on, due_on: due, reason: last.reason, seq: last.seq, ...money };
}

/** The renewal state of each opportunity on a page, in two reads. */
export async function renewalStates(env: Env, ids: number[], canWrite: boolean, now = new Date()): Promise<Map<number, RenewalState>> {
  const list = JSON.stringify(ids); const today = now.toISOString().slice(0, 10);
  const [rows, signed] = ids.length ? await Promise.all([
    env.DB.prepare('SELECT * FROM grow_opportunity_renewals WHERE opportunity_id IN (SELECT value FROM json_each(?)) ORDER BY opportunity_id, seq').bind(list).all<Row>(),
    env.DB.prepare("SELECT opportunity_id AS id FROM grow_opportunity_proposals WHERE state = 'signed' AND opportunity_id IN (SELECT value FROM json_each(?))").bind(list).all<{ id: number }>(),
  ]) : [{ results: [] as Row[] }, { results: [] as { id: number }[] }];
  const has = new Set((signed.results ?? []).map((s) => s.id));
  return new Map(ids.map((id) => [id, stateOf((rows.results ?? []).filter((r) => r.opportunity_id === id), has.has(id), canWrite, today)]));
}

/** Every decision of one opportunity, oldest first, with who recorded it. */
export async function renewalHistory(env: Env, id: number, canWrite: boolean) {
  const rows = (await env.DB.prepare('SELECT r.*, u.name AS by_name FROM grow_opportunity_renewals r LEFT JOIN users u ON u.id = r.recorded_by WHERE r.opportunity_id = ? ORDER BY r.seq').bind(id).all<Row>()).results ?? [];
  return rows.map((r) => ({
    uid: r.uid, seq: r.seq, decision: r.decision, decided_on: r.decided_on, reason: r.reason, note: r.note, term_months: r.term_months, starts_on: r.starts_on, ends_on: r.ends_on, next_decision_on: r.next_decision_on,
    amount_cents: canWrite ? r.amount_cents : null, currency: canWrite ? r.currency : null, at: r.at, by: personName(r.by_name),
  }));
}
