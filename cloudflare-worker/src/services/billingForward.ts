/**
 * D9747 (#9747) — HQ forwards a Stripe event to the branch that owns its customer, signed for that branch, and the
 * branch records it through the one ledger writer (`recordStripeFinancialEvent`, D5299).
 *
 * OFF UNLESS SWITCHED ON. `BILLING_EVENT_FORWARDING` must be exactly `on` at HQ, and nothing is sent without
 * `BILLING_FORWARD_KEY`. Off, the webhook does nothing here and the sweep reads nothing. A branch accepts nothing
 * without its own `BILLING_FORWARD_SECRET`.
 *
 * WHICH BRANCH. An event follows its payment: if an earlier event of the same charge, payment or invoice was routed,
 * this one goes to the same branch, so a refund lands beside its sale after a transfer. A refund or dispute whose sale
 * HQ holds and sent to nobody stays at HQ. Otherwise the event goes to the verified owner (`billingBranches.ownerAt`)
 * at the moment the money moved: the event's own time for a sale, the charge's time for a refund whose sale HQ never
 * saw. No owner means the customer is HQ's, and nothing is queued. A dispute
 * whose charge HQ's ledger does not hold is kept as `unresolved` for a person, never guessed.
 *
 * WHAT LEAVES HQ. Ids, amounts, a currency, dates and the revenue stream (`forwardBody`). Never a name, an email, an
 * address, a card or HQ's own account, company or project ids, which name other people in a branch's database.
 *
 * DELIVERY IS AT LEAST ONCE and the ledger's UNIQUE key makes it count once. The webhook only queues, in HQ's
 * database; the sweep signs, sends and records the answer. A branch that does not answer, or is not provisioned yet,
 * keeps its events queued with a growing wait. Only an event the branch calls invalid stops.
 *
 * IS A QUARTER WHOLE? Only HQ knows what it has not delivered, so the branch asks (`forwardedSales`) before it calls a
 * quarter complete. No answer is not a yes.
 */
import type { Env } from '../types';
import { authenticateBranch } from '../rpc/hqOps';
import { branchOf } from '../util/branch';
import { withDeadline } from '../util/deadline';
import { constantTimeEqual } from '../rpc/secret';
import { BRANCH_DEADLINE_MS, branchByCode } from './branches';
import { ownerAt, utcSecond } from './billingBranches';
import { LEDGER_STRIPE_EVENTS, recordStripeFinancialEvent, type StripeEventLike } from './financialEvents';

type Obj = Record<string, unknown>;
export type SignedEvent = { branch: string; sent_at: number; body: string; signature: string };
export type IntakeAnswer = { ok: true; recorded: boolean }
  | { ok: false; code: 'not_provisioned' | 'wrong_branch' | 'stale' | 'bad_signature' | 'invalid_event' };

export const SWEEP_MAX = 25;
export const SIGNATURE_TTL_MS = 10 * 60 * 1000;
const WAIT_MIN_MS = 60 * 1000;
const WAIT_MAX_MS = 6 * 60 * 60 * 1000;

export const forwardingOn = (env: Env): boolean => branchOf(env) === null && env.BILLING_EVENT_FORWARDING === 'on';

// ── what is sent ──────────────────────────────────────────────────────────────

const refOf = (v: unknown): string | null => {
  const id = v && typeof v === 'object' ? (v as Obj).id : v;
  return typeof id === 'string' && /^[a-z]{2,8}_[A-Za-z0-9_]{1,250}$/.test(id) ? id : null;
};
const timeOf = (sec: unknown): string | null =>
  (typeof sec === 'number' && Number.isSafeInteger(sec) && sec > 0 ? utcSecond(sec * 1000) : null);
/** The metadata keys that mean the same thing in every database. */
const META = ['kind', 'product_id', 'price_id'] as const;
const VALUES = ['currency', 'amount', 'amount_paid', 'amount_captured', 'amount_received', 'amount_refunded', 'captured', 'status'] as const;

/** The reduced event: what `stripeFinancialEvent` reads and nothing else. The licence is the registry's. */
export function forwardBody(event: StripeEventLike, licenceUid: string, customer: string | null): StripeEventLike {
  const o = event.data.object;
  const charge = o.charge && typeof o.charge === 'object' ? (o.charge as Obj) : null;
  const metadata: Record<string, string> = {};
  for (const from of [o.metadata, (o.subscription_details as Obj | undefined)?.metadata, charge?.metadata]) {
    for (const k of META) {
      const v = (from as Obj | null | undefined)?.[k];
      if (typeof v === 'string' && !(k in metadata)) metadata[k] = v;
    }
  }
  metadata.licence_uid = licenceUid;
  const object: Obj = { id: refOf(o.id), metadata };
  for (const k of VALUES) if (o[k] !== undefined) object[k] = o[k];
  for (const k of ['customer', 'payment_intent', 'invoice', 'latest_charge', 'charge']) { const r = refOf(o[k]); if (r) object[k] = r; }
  if (event.type.startsWith('charge.dispute.')) object.charge = { id: refOf(o.charge), customer, invoice: refOf(charge?.invoice) };
  const before = event.data.previous_attributes?.amount_refunded;
  return {
    id: event.id, type: event.type, livemode: event.livemode, created: event.created,
    data: { object, ...(typeof before === 'number' ? { previous_attributes: { amount_refunded: before } } : {}) },
  };
}

// ── where it goes ─────────────────────────────────────────────────────────────

type Route = { branch_code: string; binding_id: number; licence_uid: string; customer: string | null };

async function routeOf(env: Env, event: StripeEventLike): Promise<{ route: Route | null; unresolved: boolean; refs: Array<string | null> }> {
  const o = event.data.object;
  const dispute = event.type.startsWith('charge.dispute.');
  const refund = event.type === 'charge.refunded';
  const own = refOf(o.id);
  const chargeRef = event.type.startsWith('charge.') && !dispute ? own : refOf(o.charge) ?? refOf(o.latest_charge);
  const paymentRef = event.type.startsWith('payment_intent.') ? own : refOf(o.payment_intent);
  const invoiceRef = event.type.startsWith('invoice.') ? own : refOf(o.invoice);
  const refs = [chargeRef, paymentRef, invoiceRef];
  let customer = refOf(o.customer) ?? refOf((o.charge as Obj | null)?.customer);
  let at = refund ? timeOf(o.created) : dispute ? null : timeOf(event.created);
  if (dispute) {
    const sale = chargeRef ? await env.DB.prepare(
      "SELECT customer_ref, occurred_at FROM financial_events WHERE source = 'stripe' AND kind = 'charge' AND charge_ref = ? LIMIT 1",
    ).bind(chargeRef).first<{ customer_ref: string | null; occurred_at: string | null }>() : null;
    customer = customer ?? sale?.customer_ref ?? null;
    at = sale?.occurred_at ?? null;
  }
  const earlier = await env.DB.prepare(
    `SELECT f.branch_code, f.binding_id, b.licence_uid, b.customer_ref FROM stripe_event_forwards f JOIN stripe_customer_branches b ON b.id = f.binding_id
      WHERE f.charge_ref = ? OR f.payment_intent_ref = ? OR f.invoice_ref = ? ORDER BY f.id LIMIT 1`,
  ).bind(...refs).first<{ branch_code: string; binding_id: number; licence_uid: string; customer_ref: string }>();
  if (earlier) return { route: { ...earlier, customer: customer ?? earlier.customer_ref }, unresolved: false, refs };
  // The sale went to no branch. When HQ's ledger holds it, its refund or dispute stays beside it: a branch never receives one without the sale.
  if (dispute) return { route: null, unresolved: !at, refs };
  if (refund && await env.DB.prepare(
    `SELECT 1 AS x FROM financial_events WHERE source = 'stripe' AND kind IN ('invoice', 'charge', 'payment') AND (charge_ref = ? OR payment_intent_ref = ? OR invoice_ref = ?) LIMIT 1`,
  ).bind(...refs).first()) return { route: null, unresolved: false, refs };
  const owner = customer && at ? await ownerAt(env, customer, at) : null;
  return { route: owner ? { branch_code: owner.branch_code, binding_id: owner.id, licence_uid: owner.licence_uid, customer } : null, unresolved: false, refs };
}

/** The webhook's step, after HQ's own ledger row. Throws on a failed read or write, so Stripe retries the event. */
export async function queueStripeForward(env: Env, event: StripeEventLike): Promise<'off' | 'not_recorded' | 'hq' | 'queued' | 'unresolved' | 'replayed'> {
  if (!forwardingOn(env)) return 'off';
  if (!LEDGER_STRIPE_EVENTS.includes(event.type)) return 'not_recorded';
  const { route, unresolved, refs } = await routeOf(env, event);
  if (!route && !unresolved) return 'hq';
  const body = route ? JSON.stringify(forwardBody(event, route.licence_uid, route.customer)) : null;
  const res = await env.DB.prepare(
    `INSERT INTO stripe_event_forwards (event_id, event_type, branch_code, binding_id, charge_ref, payment_intent_ref, invoice_ref, body, state)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (event_id) DO NOTHING`,
  ).bind(event.id, event.type, route?.branch_code ?? null, route?.binding_id ?? null, ...refs, body,
    route ? 'queued' : 'unresolved').run();
  if (Number(res.meta?.changes ?? 0) !== 1) return 'replayed';
  return route ? 'queued' : 'unresolved';
}

// ── the signature ─────────────────────────────────────────────────────────────

async function hmacHex(key: string, text: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(text));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
/** One branch's secret, derived from HQ's key: HQ holds one value, and no branch can work out another's. */
export const branchForwardSecret = (key: string, code: string) => hmacHex(key, `billing-forward:v1:${code}`);
const signed = (branch: string, sentAt: number, body: string) => `v1.${branch}.${sentAt}.${body}`;
export async function signForBranch(key: string, branch: string, body: string, now: number): Promise<SignedEvent> {
  return { branch, sent_at: now, body, signature: await hmacHex(await branchForwardSecret(key, branch), signed(branch, now, body)) };
}

// ── HQ: the sweep ─────────────────────────────────────────────────────────────

/** Sends what is due. One slow or missing branch costs one deadline and holds nobody else's events. */
export async function deliverStripeForwards(env: Env, now = Date.now(), deadlineMs = BRANCH_DEADLINE_MS): Promise<{ delivered: number; waiting: number; refused: number }> {
  const out = { delivered: 0, waiting: 0, refused: 0 };
  const key = String(env.BILLING_FORWARD_KEY ?? '').trim();
  if (!forwardingOn(env) || !key) return out;
  const rows = (await env.DB.prepare(
    `SELECT id, branch_code, body, attempts FROM stripe_event_forwards WHERE state = 'queued' AND (next_attempt_at IS NULL OR next_attempt_at <= ?) ORDER BY next_attempt_at, id LIMIT ?`,
  ).bind(utcSecond(now), SWEEP_MAX).all<{ id: number; branch_code: string; body: string; attempts: number }>()).results ?? [];
  const down = new Map<string, string>();
  for (const row of rows) {
    let error = down.get(row.branch_code) ?? null;
    if (!error) {
      const branch = branchByCode(env, row.branch_code);
      if (!branch) error = 'not_bound';
      else {
        try {
          const answer = await withDeadline(
            branch.stub.recordForwardedStripeEvent(await signForBranch(key, branch.code, row.body, now)) as Promise<IntakeAnswer>,
            deadlineMs, `billing forward to ${branch.code}`);
          if (answer?.ok === true) {
            await env.DB.prepare(`UPDATE stripe_event_forwards SET state = 'delivered', delivered_at = ?, attempts = attempts + 1, last_error = NULL WHERE id = ? AND state = 'queued'`)
              .bind(utcSecond(now), row.id).run();
            out.delivered += 1;
            continue;
          }
          error = String(answer?.ok === false ? answer.code : 'unreadable_answer').slice(0, 40);
        } catch { error = 'unreachable'; }
      }
      if (error !== 'invalid_event') down.set(row.branch_code, error);
    }
    const refused = error === 'invalid_event';
    const wait = Math.min(WAIT_MAX_MS, WAIT_MIN_MS * 2 ** Math.min(row.attempts, 12));
    await env.DB.prepare(`UPDATE stripe_event_forwards SET state = ?, attempts = attempts + 1, last_error = ?, next_attempt_at = ? WHERE id = ? AND state = 'queued'`)
      .bind(refused ? 'refused' : 'queued', error, utcSecond(now + wait), row.id).run();
    out[refused ? 'refused' : 'waiting'] += 1;
  }
  return out;
}

// ── is a quarter whole? ───────────────────────────────────────────────────────

/**
 * HQ's answer to a branch about one quarter: how many of its customers' live subscription invoices the branch does not
 * hold (queued, refused, or never queued), and whether HQ's own ledger covers the quarter. Counts only.
 */
export async function forwardedSales(env: Env, callerCode: string, secret: string, start: string, end: string): Promise<{ covered: boolean; missing: number }> {
  const who = await authenticateBranch(env, callerCode, secret);
  if (![start, end].every((d) => /^\d{4}-(01|04|07|10)-01$/.test(String(d))) || start >= end) throw new Error('rpc: forwardedSales takes a quarter');
  const coverage = await env.DB.prepare("SELECT coverage_starts_at AS at FROM financial_event_coverage WHERE source = 'stripe'").first<{ at: string }>();
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM financial_events e LEFT JOIN stripe_event_forwards f ON f.event_id = e.source_event_id
      WHERE e.source = 'stripe' AND e.kind = 'invoice' AND e.livemode IS NOT 0 AND (e.revenue_stream IN ('tier', 'investor', 'mi') OR e.revenue_stream IS NULL)
        AND e.occurred_at >= ? AND e.occurred_at < ?
        AND CASE WHEN f.id IS NOT NULL THEN f.branch_code = ? AND f.state <> 'delivered'
            ELSE EXISTS (SELECT 1 FROM stripe_customer_branches b WHERE b.customer_ref = e.customer_ref AND b.branch_code = ?
              AND b.state IN ('live', 'ended') AND b.effective_from <= e.occurred_at AND (b.effective_to IS NULL OR b.effective_to > e.occurred_at)) END`,
  ).bind(start, end, who.code, who.code).first<{ n: number }>();
  if (!row) throw new Error('rpc: the forwarded sales could not be counted');
  return { covered: !!coverage && Date.parse(coverage.at) <= Date.parse(start), missing: Number(row.n) };
}

type HqForwards = { forwardedSales?: (callerCode: string, secret: string, start: string, end: string) => Promise<{ covered: boolean; missing: number }> };

/** On a branch: why HQ does not confirm that it sent every sale of the quarter, or null when it does. */
export async function forwardingGap(env: Env, start: string, end: string, deadlineMs = BRANCH_DEADLINE_MS): Promise<string | null> {
  const unconfirmed = 'HQ did not confirm that every sale of this period was forwarded, so some may be missing (D9747).';
  const code = branchOf(env);
  const secret = String(env.RPC_SECRET ?? '').trim();
  const hq = (env as { HQ?: HqForwards }).HQ;
  if (!code || !secret || !hq || typeof hq.forwardedSales !== 'function') return unconfirmed;
  try {
    const a = await withDeadline(hq.forwardedSales(code, secret, start, end), deadlineMs, 'forwarded sales');
    if (a?.covered !== true || !Number.isSafeInteger(a.missing)) return unconfirmed;
    return a.missing === 0 ? null : `HQ has not delivered ${a.missing} subscription ${a.missing === 1 ? 'invoice' : 'invoices'} of this period to this branch (D9747).`;
  } catch { return unconfirmed; }
}

// ── the branch: intake ────────────────────────────────────────────────────────

/** Records one event HQ signed for this branch. A store failure throws, and HQ keeps the event queued. */
export async function recordForwardedStripeEvent(env: Env, msg: SignedEvent, now = Date.now()): Promise<IntakeAnswer> {
  const code = branchOf(env);
  if (!code) throw new Error('recordForwardedStripeEvent is only live on a branch');
  const secret = String(env.BILLING_FORWARD_SECRET ?? '').trim();
  if (!secret) return { ok: false, code: 'not_provisioned' };
  if (msg?.branch !== code) return { ok: false, code: 'wrong_branch' };
  if (typeof msg.body !== 'string' || !Number.isSafeInteger(msg.sent_at)
    || !constantTimeEqual(await hmacHex(secret, signed(code, msg.sent_at, msg.body)), String(msg.signature ?? ''))) return { ok: false, code: 'bad_signature' };
  if (Math.abs(now - msg.sent_at) > SIGNATURE_TTL_MS) return { ok: false, code: 'stale' };
  let event: StripeEventLike;
  try { event = JSON.parse(msg.body); } catch { return { ok: false, code: 'invalid_event' }; }
  if (typeof event?.id !== 'string' || !event.id || !LEDGER_STRIPE_EVENTS.includes(event.type) || !event.data?.object || typeof event.data.object !== 'object') {
    return { ok: false, code: 'invalid_event' };
  }
  return { ok: true, recorded: await recordStripeFinancialEvent(env, event) };
}
