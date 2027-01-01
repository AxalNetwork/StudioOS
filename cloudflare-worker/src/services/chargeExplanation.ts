/**
 * D10656 part 3 (#10656): where one cart order's charge came from, and what was given back. Read only: it explains the
 * member's own `orders`, `order_reversals`, `user_products`, `ai_topup_purchases` and `ai_credit_ledger` rows, and
 * stores nothing.
 *
 * ONLY THE PAYMENT THE ORDER NAMES COUNTS. An order can be paid twice, and a second payment has no row of its own
 * (D10440). A reversal of another payment is reported apart and never lowers this order's net. A licence marked
 * removed is "removed on record", not a fact, because the other payment may still stand.
 *
 * WHAT A REFUND'S DATES SAY. The platform stores when it recorded a refund, not when it was asked for or when the
 * bank settled it. Those two are null and Not recorded.
 *
 * No payment, charge, dispute or card id is returned.
 */
import type { Env } from '../types';
import { iso, NOT_RECORDED } from './accessExplanation';

const NOT_VERIFIED = 'Not verified';
const SECOND_PAYMENT = 'Not verified: a second payment of this order would not be recorded here';

interface Refund { charge: string; pi: string; state: 'partial' | 'full'; cents: number; first: string; last: string }
interface Dispute { id: string; pi: string; state: 'open' | 'won' | 'lost'; cents: number | null; first: string; last: string }

export type ChargeEventKind = 'ordered' | 'paid' | 'licence_added' | 'tokens_added' | 'refund_recorded' | 'tokens_taken_back'
  | 'dispute_opened' | 'dispute_won' | 'dispute_lost' | 'tokens_returned' | 'licence_removed_on_record';
export interface ChargeEvent { at: string | null; kind: ChargeEventKind; amount_cents?: number | null; microusd?: number; shortfall_microusd?: number; label?: string | null }
/** Two events recorded in one second keep the order they can only have happened in. */
const RANK: readonly ChargeEventKind[] = ['ordered', 'paid', 'licence_added', 'tokens_added', 'dispute_opened', 'refund_recorded',
  'tokens_taken_back', 'dispute_won', 'tokens_returned', 'dispute_lost', 'licence_removed_on_record'];

const whole = (value: unknown): number => {
  const n = Number(value);
  if (value == null || !Number.isSafeInteger(n) || n < 0) throw new Error('order charge unreadable');
  return n;
};
const sum = (rows: { cents: number | null }[]) => rows.reduce((n, r) => n + (r.cents ?? 0), 0);

/**
 * Each refunded charge once. `order_reversals` holds its running total. A token pack's refunds are also in the AI
 * ledger, keyed `rf:<charge>:<running total>`, and those from before D10440 are only there.
 */
function refundsOf(reversals: any[], ledger: any[], totalCents: number): Refund[] {
  const found = new Map<string, Refund>();
  for (const r of reversals) if (r.kind === 'refund') {
    found.set(r.source_ref, { charge: r.source_ref, pi: r.payment_intent_id, state: r.state, cents: whole(r.amount_cents), first: r.created_at, last: r.updated_at });
  }
  for (const l of ledger) {
    const m = l.kind === 'refund' ? /^rf:([^:]+):(\d+)$/.exec(l.source_ref) : null;
    if (!m) continue;
    const cents = whole(m[2]);
    const seen = found.get(m[1]);
    if (!seen) found.set(m[1], { charge: m[1], pi: l.payment_intent_id, state: cents >= totalCents ? 'full' : 'partial', cents, first: l.created_at, last: l.created_at });
    else {
      if (cents > seen.cents) { seen.cents = cents; if (cents >= totalCents) seen.state = 'full'; }
      if (l.created_at < seen.first) seen.first = l.created_at;
      if (l.created_at > seen.last) seen.last = l.created_at;
    }
  }
  return [...found.values()];
}

/** Each dispute once. One from before D10440 is known only from its token pack, which keeps its state and not its amount. */
function disputesOf(reversals: any[], ledger: any[], purchases: any[]): Dispute[] {
  const found = new Map<string, Dispute>();
  for (const r of reversals) if (r.kind === 'dispute') {
    found.set(r.source_ref, { id: r.source_ref, pi: r.payment_intent_id, state: r.state, cents: whole(r.amount_cents), first: r.created_at, last: r.updated_at });
  }
  for (const l of ledger) {
    const id = l.kind === 'dispute' && l.source_ref.startsWith('dp:') ? l.source_ref.slice(3) : null;
    if (!id || found.has(id)) continue;
    const pack = purchases.find((p) => p.payment_intent_id === l.payment_intent_id);
    const won = ledger.find((w) => w.kind === 'dispute_won' && w.source_ref === `dw:${id}`);
    const state = won ? 'won' : pack?.dispute_state === 'lost' ? 'lost' : pack?.dispute_state === 'won' ? 'won' : 'open';
    found.set(id, { id, pi: l.payment_intent_id, state, cents: null, first: l.created_at, last: won?.created_at ?? (state === 'open' ? l.created_at : pack.updated_at) });
  }
  return [...found.values()];
}

/** The member's own order explained, or null when it is not theirs or does not exist: the two are not told apart. */
export async function explainCharge(env: Env, userId: number, orderRef: string, now = new Date()) {
  const order = await env.DB.prepare(`SELECT order_ref, status, currency, subtotal_cents, discount_cents, vat_cents, total_cents,
      payment_intent_id, invoice_number, created_at, paid_at FROM orders WHERE order_ref = ? AND user_id = ?`).bind(orderRef, userId).first<any>();
  if (!order) return null;
  const parts = await env.DB.batch<any>([
    env.DB.prepare(`SELECT source_ref, payment_intent_id, kind, state, amount_cents, created_at, updated_at
      FROM order_reversals WHERE order_ref = ? ORDER BY created_at, source_ref`).bind(orderRef),
    env.DB.prepare(`SELECT label, quantity, activated_at, expires_at, revoked_at
      FROM user_products WHERE order_ref = ? AND user_id = ? ORDER BY activated_at, rowid`).bind(orderRef, userId),
    env.DB.prepare(`SELECT payment_intent_id, dispute_state, credited_at, updated_at
      FROM ai_topup_purchases WHERE order_ref = ? AND user_id = ?`).bind(orderRef, userId),
    env.DB.prepare(`SELECT l.kind, l.delta_microusd, l.shortfall_microusd, l.source_ref, l.payment_intent_id, l.created_at
      FROM ai_credit_ledger l JOIN ai_topup_purchases p ON p.payment_intent_id = l.payment_intent_id
      WHERE p.order_ref = ? AND l.user_id = ? AND l.kind IN ('purchase', 'bonus', 'refund', 'dispute', 'dispute_won')
      ORDER BY l.created_at, l.uid`).bind(orderRef, userId),
  ]);
  if (parts.length !== 4 || parts.some((p) => p?.success !== true)) throw new Error('order charge unreadable');
  const [reversals, licenceRows, purchases, ledger] = parts.map((p) => p.results ?? []);

  const paid = order.status === 'paid';
  const total = whole(order.total_cents);
  const own = <T extends { pi?: string; payment_intent_id?: string }>(r: T) => (r.pi ?? r.payment_intent_id) === order.payment_intent_id;
  const allRefunds = refundsOf(reversals, ledger, total), allDisputes = disputesOf(reversals, ledger, purchases);
  const refunds = allRefunds.filter(own), disputes = allDisputes.filter(own), tokens = ledger.filter(own);
  const lost = disputes.filter((d) => d.state === 'lost'), open = disputes.filter((d) => d.state === 'open');
  const refunded = sum(refunds), lostCents = lost.some((d) => d.cents === null) ? null : sum(lost);

  // A refund and a lost dispute can overlap. Below zero is not an answer, so it is not verified rather than clamped.
  const left = paid && lostCents !== null ? total - refunded - lostCents : null;
  const net = left !== null && left >= 0 ? left : null;

  const licences = licenceRows.map((r: any) => {
    const ends = iso(r.expires_at), removed = iso(r.revoked_at);
    return {
      label: (r.label ?? null) as string | null, quantity: whole(r.quantity), added_at: iso(r.activated_at), ends_at: ends,
      state: removed ? 'removed_on_record' as const : ends && Date.parse(ends) <= now.getTime() ? 'ended' as const : 'active' as const,
      removed_at: removed, removal_reason: removed ? SECOND_PAYMENT : null,
    };
  });

  const events: ChargeEvent[] = [{ at: iso(order.created_at), kind: 'ordered', amount_cents: total }];
  if (paid) events.push({ at: iso(order.paid_at), kind: 'paid', amount_cents: total });
  for (const l of licences) {
    events.push({ at: l.added_at, kind: 'licence_added', label: l.label });
    if (l.removed_at) events.push({ at: l.removed_at, kind: 'licence_removed_on_record', label: l.label });
  }
  for (const r of refunds) events.push({ at: iso(r.last), kind: 'refund_recorded', amount_cents: r.cents });
  for (const d of disputes) {
    if (d.state === 'open' || d.first !== d.last) events.push({ at: iso(d.first), kind: 'dispute_opened', amount_cents: d.cents });
    if (d.state !== 'open') events.push({ at: iso(d.last), kind: d.state === 'won' ? 'dispute_won' : 'dispute_lost', amount_cents: d.cents });
  }
  for (const l of tokens) {
    const kind = l.kind === 'purchase' || l.kind === 'bonus' ? 'tokens_added' : l.kind === 'dispute_won' ? 'tokens_returned' : 'tokens_taken_back';
    events.push({ at: iso(l.created_at), kind, microusd: Math.abs(Number(l.delta_microusd)), ...(l.shortfall_microusd > 0 ? { shortfall_microusd: Number(l.shortfall_microusd) } : {}) });
  }
  // An event with no readable date goes last, never first.
  events.sort((a, b) => (a.at ?? '9').localeCompare(b.at ?? '9') || RANK.indexOf(a.kind) - RANK.indexOf(b.kind));

  const others = [...allRefunds, ...allDisputes].filter((r) => !own(r));
  return {
    order_ref: order.order_ref as string,
    status: paid ? 'paid' as const : order.status === 'failed' ? 'failed' as const : 'pending' as const,
    payer: 'you' as const,
    currency: order.currency as string,
    amounts: {
      charged_cents: paid ? total : null,
      refunded_cents: refunded,
      lost_dispute_cents: lostCents,
      open_dispute_cents: open.some((d) => d.cents === null) ? null : sum(open),
      net_cents: net,
      net_reason: net !== null ? null : paid ? NOT_VERIFIED : 'Not paid',
    },
    invoice: {
      number: (order.invoice_number ?? null) as string | null, reason: order.invoice_number ? null : NOT_RECORDED,
      /** Whether the invoice's own lines add up to what was charged. Null when there is no invoice to compare. */
      matches_charge: order.invoice_number && paid
        ? whole(order.subtotal_cents) - whole(order.discount_cents) + whole(order.vat_cents) === total : null,
    },
    refunds: refunds.map((r) => ({
      state: r.state, amount_cents: r.cents, first_recorded_at: iso(r.first), last_recorded_at: iso(r.last),
      requested_at: null, requested_reason: NOT_RECORDED, settled_at: null, settled_reason: NOT_RECORDED,
    })),
    disputes: disputes.map((d) => ({
      state: d.state, amount_cents: d.cents, amount_reason: d.cents === null ? NOT_RECORDED : null,
      first_recorded_at: iso(d.first), last_recorded_at: iso(d.last),
    })),
    licences,
    /** Refunds and disputes of another payment for this order. They never lower the net above. */
    other_payment: { seen: others.length > 0 || purchases.some((p: any) => !own(p) && p.credited_at), reason: 'A second payment is seen only from its token pack or its refund or dispute' },
    timeline: events,
    not_recorded: [
      { field: 'refund_requested_at', reason: NOT_RECORDED }, { field: 'refund_settled_at', reason: NOT_RECORDED },
      { field: 'credit_note', reason: NOT_RECORDED }, { field: 'refund_policy_version', reason: NOT_RECORDED },
      { field: 'billing_identity', reason: NOT_RECORDED }, { field: 'usage_hold_of_order', reason: NOT_RECORDED },
    ],
    as_of: now.toISOString(),
  };
}
