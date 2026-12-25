/**
 * D10640 part 3 (#10640) — invoices of a customer opportunity, and the payments and refunds recorded against them.
 * Collected cash is payments less refunds and comes from nowhere else: not from a signed proposal, a delivery or a stage.
 * This is the founder's own record of their customer. It calls no provider, sends nothing and feeds no revenue figure.
 */
import type { Env, User } from '../types';
import { calendarDay } from './growKpis';
import { cents, Refused } from './growWriters';
import { happened, logOpportunity, opportunityId, words } from './growOpportunityDelivery';

type Body = Record<string, unknown>;
const INVOICES_MAX = 100;
const newUid = () => crypto.randomUUID().replace(/-/g, '');
const isUnique = (e: unknown) => String((e as Error).message).toLowerCase().includes('unique');
const personName = (v: unknown) => (typeof v === 'string' && v.trim() && !v.includes('@') ? v.trim() : null);

function amount(v: unknown, what: string): number {
  if (v == null || v === '') throw new Refused(400, `${what} is needed, in cents`, 'amount_cents');
  const n = cents(v, 'amount_cents');
  if (n < 1) throw new Refused(400, `${what} is more than 0`, 'amount_cents');
  return n;
}

// ── Writes ──────────────────────────────────────────────────────────────────

export async function addInvoice(env: Env, pid: number, user: User, uid: string, b: Body, now = new Date()): Promise<{ uid: string }> {
  const opp = await opportunityId(env, pid, uid);
  const number = words(b.number, 40, 'number', 'The invoice number');
  const what = words(b.what_for, 200, 'what_for', 'What the invoice is for');
  const sum = amount(b.amount_cents, 'The amount');
  const currency = String(b.currency ?? '').trim().toLowerCase();
  if (!/^[a-z]{3}$/.test(currency)) throw new Refused(400, 'Give a three-letter currency code', 'currency');
  const issued = happened(b.issued_on, 'issued_on', now, null, '');
  const due = calendarDay(b.due_on);
  if (!due) throw new Refused(400, 'Give the date it is due, written YYYY-MM-DD', 'due_on');
  if (due < issued) throw new Refused(400, 'It cannot be due before it was issued', 'due_on');
  let deliverable: number | null = null;
  if (b.deliverable_uid != null && b.deliverable_uid !== '') {
    const d = await env.DB.prepare('SELECT id FROM grow_opportunity_deliverables WHERE uid = ? AND opportunity_id = ?').bind(String(b.deliverable_uid), opp).first<{ id: number }>();
    if (!d) throw new Refused(404, 'No such deliverable', 'deliverable_uid');
    deliverable = d.id;
  }
  const id = newUid();
  try {
    const made = await env.DB.prepare(`INSERT INTO grow_opportunity_invoices (uid, project_id, opportunity_id, deliverable_id, number, what_for, amount_cents, currency, issued_on, due_on, recorded_by, created_at)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM grow_opportunity_invoices WHERE opportunity_id = ?) < ?`)
      .bind(id, pid, opp, deliverable, number, what, sum, currency, issued, due, user.id, now.toISOString(), opp, INVOICES_MAX).run();
    if (made.meta.changes !== 1) throw new Refused(409, `An opportunity holds at most ${INVOICES_MAX} invoices`, null, { code: 'too_many' });
  } catch (e) {
    if (isUnique(e)) throw new Refused(409, 'This venture already has an invoice with that number', 'number', { code: 'invoice_exists' });
    throw e;
  }
  await logOpportunity(env, pid, user, uid, 'grow_opportunity_invoice_added', 'Invoice recorded').run();
  return { uid: id };
}

type InvoiceRow = { id: number; number: string; amount_cents: number; issued_on: string; voided_on: string | null };
async function invoiceOf(env: Env, opp: number, uid: string): Promise<InvoiceRow> {
  const row = await env.DB.prepare('SELECT id, number, amount_cents, issued_on, voided_on FROM grow_opportunity_invoices WHERE uid = ? AND opportunity_id = ?').bind(uid, opp).first<InvoiceRow>();
  if (!row) throw new Refused(404, 'No such invoice');
  return row;
}
const VOIDED = () => new Refused(409, 'This invoice was voided', null, { code: 'invoice_voided' });

/** An invoice recorded by mistake is voided, never deleted, and only while no payment stands against it. */
export async function voidInvoice(env: Env, pid: number, user: User, uid: string, invoiceUid: string, b: Body, now = new Date()): Promise<{ uid: string }> {
  const opp = await opportunityId(env, pid, uid); const inv = await invoiceOf(env, opp, invoiceUid);
  if (inv.voided_on) throw VOIDED();
  const reason = words(b.reason, 500, 'reason', 'Why it is voided');
  const done = await env.DB.prepare(`UPDATE grow_opportunity_invoices SET voided_on = ?, void_reason = ? WHERE id = ? AND voided_on IS NULL
    AND NOT EXISTS (SELECT 1 FROM grow_opportunity_cash_events WHERE invoice_id = ?)`).bind(now.toISOString().slice(0, 10), reason, inv.id, inv.id).run();
  if (done.meta.changes !== 1) throw new Refused(409, 'A payment is recorded on this invoice, so it cannot be voided. Record a refund instead.', null, { code: 'invoice_paid' });
  await logOpportunity(env, pid, user, uid, 'grow_opportunity_invoice_voided', 'Invoice voided').run();
  return { uid: invoiceUid };
}

type CashRow = { id: number; uid: string; invoice_id: number; kind: 'payment' | 'refund'; payment_id: number | null; amount_cents: number; on_date: string };

/** The event already recorded under this key: the same one again is not a second one, and a different one is refused. */
async function already(env: Env, opp: number, key: string, e: Omit<CashRow, 'id' | 'uid'>): Promise<{ uid: string; repeated: true } | null> {
  const row = await env.DB.prepare('SELECT id, uid, invoice_id, kind, payment_id, amount_cents, on_date FROM grow_opportunity_cash_events WHERE opportunity_id = ? AND event_key = ?').bind(opp, key).first<CashRow>();
  if (!row) return null;
  if (row.invoice_id === e.invoice_id && row.kind === e.kind && row.payment_id === e.payment_id && row.amount_cents === e.amount_cents && row.on_date === e.on_date) return { uid: row.uid, repeated: true };
  throw new Refused(409, 'Another payment or refund already has this reference', 'event_key', { code: 'event_key_used' });
}
function keyOf(v: unknown): string {
  const k = words(v, 120, 'event_key', 'A reference for this event');
  if (k.length < 4) throw new Refused(400, 'A reference has at least 4 characters', 'event_key');
  return k;
}

/** Inserts under a limit checked in the same statement, so two events at once cannot pass it together. */
async function record(env: Env, pid: number, user: User, uid: string, opp: number, key: string, e: Omit<CashRow, 'id' | 'uid'>, reason: string | null, now: Date): Promise<{ uid: string; repeated: boolean } | null> {
  const id = newUid();
  try {
    const made = await env.DB.prepare(`INSERT INTO grow_opportunity_cash_events (uid, opportunity_id, invoice_id, kind, payment_id, amount_cents, on_date, event_key, reason, recorded_by, at)
      SELECT ?1, ?2, i.id, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11 FROM grow_opportunity_invoices i WHERE i.id = ?3 AND i.voided_on IS NULL AND CASE ?4
        WHEN 'payment' THEN ?6 + (SELECT COALESCE(SUM(amount_cents), 0) FROM grow_opportunity_cash_events WHERE invoice_id = i.id AND kind = 'payment') <= i.amount_cents
        ELSE ?6 + (SELECT COALESCE(SUM(amount_cents), 0) FROM grow_opportunity_cash_events WHERE payment_id = ?5) <= (SELECT amount_cents FROM grow_opportunity_cash_events WHERE id = ?5) END`)
      .bind(id, opp, e.invoice_id, e.kind, e.payment_id, e.amount_cents, e.on_date, key, reason, user.id, now.toISOString()).run();
    if (made.meta.changes !== 1) return null;
  } catch (err) {
    if (!isUnique(err)) throw err;
    return already(env, opp, key, e);
  }
  await logOpportunity(env, pid, user, uid, `grow_opportunity_${e.kind}_recorded`, e.kind === 'payment' ? 'Payment recorded' : 'Refund recorded').run();
  return { uid: id, repeated: false };
}

export async function addPayment(env: Env, pid: number, user: User, uid: string, invoiceUid: string, b: Body, now = new Date()): Promise<{ uid: string; repeated: boolean }> {
  const opp = await opportunityId(env, pid, uid); const inv = await invoiceOf(env, opp, invoiceUid);
  const key = keyOf(b.event_key); const sum = amount(b.amount_cents, 'The payment');
  const on = happened(b.on, 'on', now, null, '');
  const e = { invoice_id: inv.id, kind: 'payment' as const, payment_id: null, amount_cents: sum, on_date: on };
  const before = await already(env, opp, key, e);
  if (before) return before;
  if (inv.voided_on) throw VOIDED();
  const made = await record(env, pid, user, uid, opp, key, e, null, now);
  if (!made) throw new Refused(409, 'That is more than this invoice still asks for. A refund does not reopen it: record a new invoice for a new payment.', 'amount_cents', { code: 'over_invoice' });
  return made;
}

/** A refund is its own event against one payment. The payment stays recorded, and collected cash falls on the refund's day. */
export async function addRefund(env: Env, pid: number, user: User, uid: string, paymentUid: string, b: Body, now = new Date()): Promise<{ uid: string; repeated: boolean }> {
  const opp = await opportunityId(env, pid, uid);
  const paid = await env.DB.prepare("SELECT id, uid, invoice_id, kind, payment_id, amount_cents, on_date FROM grow_opportunity_cash_events WHERE uid = ? AND opportunity_id = ? AND kind = 'payment'").bind(paymentUid, opp).first<CashRow>();
  if (!paid) throw new Refused(404, 'No such payment');
  const key = keyOf(b.event_key); const sum = amount(b.amount_cents, 'The refund');
  const on = happened(b.on, 'on', now, paid.on_date, 'the payment');
  const reason = words(b.reason, 500, 'reason', 'Why it was refunded');
  const e = { invoice_id: paid.invoice_id, kind: 'refund' as const, payment_id: paid.id, amount_cents: sum, on_date: on };
  const before = await already(env, opp, key, e);
  if (before) return before;
  const made = await record(env, pid, user, uid, opp, key, e, reason, now);
  if (!made) throw new Refused(409, 'That is more than is left of this payment', 'amount_cents', { code: 'over_payment' });
  return made;
}

// ── Reads ───────────────────────────────────────────────────────────────────

type Joined = {
  id: number; uid: string; opportunity_id: number; number: string; what_for: string; amount_cents: number; currency: string; issued_on: string; due_on: string; voided_on: string | null; void_reason: string | null;
  deliverable_uid: string | null; disputed_on: string | null; paid_cents: number; refunded_cents: number; last_on: string | null;
};
export type InvoiceState = 'voided' | 'paid' | 'on_hold' | 'late' | 'part_paid' | 'issued';

/** Unpaid work in dispute is on hold, not late. A refund never makes a paid invoice unpaid again. */
function stateOf(r: Joined, today: string): InvoiceState {
  if (r.voided_on) return 'voided';
  if (r.paid_cents >= r.amount_cents) return 'paid';
  if (r.disputed_on) return 'on_hold';
  if (r.due_on < today) return 'late';
  return r.paid_cents > 0 ? 'part_paid' : 'issued';
}

async function invoicesOf(env: Env, ids: number[]): Promise<Joined[]> {
  const res = await env.DB.prepare(`SELECT i.*, d.uid AS deliverable_uid, CASE WHEN d.state = 'disputed' THEN d.state_on END AS disputed_on,
      COALESCE(SUM(CASE WHEN e.kind = 'payment' THEN e.amount_cents END), 0) AS paid_cents, COALESCE(SUM(CASE WHEN e.kind = 'refund' THEN e.amount_cents END), 0) AS refunded_cents, MAX(e.on_date) AS last_on
    FROM grow_opportunity_invoices i LEFT JOIN grow_opportunity_deliverables d ON d.id = i.deliverable_id LEFT JOIN grow_opportunity_cash_events e ON e.invoice_id = i.id
    WHERE i.opportunity_id IN (SELECT value FROM json_each(?)) GROUP BY i.id ORDER BY i.opportunity_id, i.issued_on, i.id`).bind(JSON.stringify(ids)).all<Joined>();
  return res.results ?? [];
}

export type CurrencyTotals = { currency: string; invoiced_cents: number; paid_cents: number; refunded_cents: number; collected_cents: number; late_cents: number; on_hold_cents: number };
export type CollectionState = {
  state: 'denied' | 'not_invoiced' | 'late' | 'on_hold' | 'open' | 'paid'; reason: string | null; on: string | null;
  invoices: number | null; late: number | null; on_hold: number | null; totals: CurrencyTotals[] | null;
};
const DENIED: CollectionState = { state: 'denied', reason: 'Collection is shown only to people who can change this venture.', on: null, invoices: null, late: null, on_hold: null, totals: null };

/** Amounts are added within a currency, never across two. */
function collect(rows: Joined[], today: string): CollectionState {
  const live = rows.filter((r) => !r.voided_on); const states = live.map((r) => stateOf(r, today));
  const totals = new Map<string, CurrencyTotals>();
  live.forEach((r, i) => {
    const t = totals.get(r.currency) ?? { currency: r.currency, invoiced_cents: 0, paid_cents: 0, refunded_cents: 0, collected_cents: 0, late_cents: 0, on_hold_cents: 0 };
    const owed = r.amount_cents - r.paid_cents;
    t.invoiced_cents += r.amount_cents; t.paid_cents += r.paid_cents; t.refunded_cents += r.refunded_cents; t.collected_cents += r.paid_cents - r.refunded_cents;
    if (states[i] === 'late') t.late_cents += owed;
    if (states[i] === 'on_hold') t.on_hold_cents += owed;
    totals.set(r.currency, t);
  });
  const count = (s: InvoiceState) => states.filter((x) => x === s).length;
  const state = !live.length ? 'not_invoiced' : count('late') ? 'late' : count('on_hold') ? 'on_hold' : count('paid') === live.length ? 'paid' : 'open';
  const on = live.map((r) => r.last_on ?? r.issued_on).sort().at(-1) ?? null;
  return { state, reason: null, on, invoices: live.length, late: count('late'), on_hold: count('on_hold'), totals: [...totals.values()].sort((a, b) => (a.currency < b.currency ? -1 : 1)) };
}

/** The collection state of each opportunity on a page, in one read. A reader who cannot change the venture is told so, never shown a blank or a 0. */
export async function collectionStates(env: Env, ids: number[], canWrite: boolean, now = new Date()): Promise<Map<number, CollectionState>> {
  if (!canWrite) return new Map(ids.map((id) => [id, DENIED]));
  const rows = ids.length ? await invoicesOf(env, ids) : []; const today = now.toISOString().slice(0, 10);
  return new Map(ids.map((id) => [id, collect(rows.filter((r) => r.opportunity_id === id), today)]));
}

/** Every invoice and cash event of one opportunity, oldest first, or null for a reader who cannot see them. */
export async function collectionDetail(env: Env, id: number, canWrite: boolean, now = new Date()) {
  if (!canWrite) return { invoices: null, cash_events: null };
  const today = now.toISOString().slice(0, 10);
  const [rows, events] = await Promise.all([invoicesOf(env, [id]),
    env.DB.prepare(`SELECT e.uid, e.kind, e.amount_cents, e.on_date, e.event_key, e.reason, e.at, i.uid AS invoice_uid, p.uid AS payment_uid, u.name AS by_name FROM grow_opportunity_cash_events e
      JOIN grow_opportunity_invoices i ON i.id = e.invoice_id LEFT JOIN grow_opportunity_cash_events p ON p.id = e.payment_id LEFT JOIN users u ON u.id = e.recorded_by
      WHERE e.opportunity_id = ? ORDER BY e.on_date, e.id`).bind(id)
      .all<{ uid: string; kind: 'payment' | 'refund'; amount_cents: number; on_date: string; event_key: string; reason: string | null; at: string; invoice_uid: string; payment_uid: string | null; by_name: string | null }>()]);
  return {
    invoices: rows.map((r) => ({
      uid: r.uid, number: r.number, what_for: r.what_for, deliverable_uid: r.deliverable_uid, amount_cents: r.amount_cents, currency: r.currency, issued_on: r.issued_on, due_on: r.due_on,
      state: stateOf(r, today), held_since: stateOf(r, today) === 'on_hold' ? r.disputed_on : null, paid_cents: r.paid_cents, refunded_cents: r.refunded_cents, voided_on: r.voided_on, void_reason: r.void_reason,
    })),
    cash_events: (events.results ?? []).map(({ by_name, on_date, ...e }) => ({ ...e, on: on_date, by: personName(by_name) })),
  };
}
