/**
 * D11193 (#11193): two fields the pinned Stripe version (`2026-04-22.dahlia`) no longer sends.
 *
 *   - A subscription's `current_period_end` is on its items. Read from the subscription alone, every subscription
 *     event wrote a blank renewal date, so a member whose renewal failed lost the plan at once: grace needs the date.
 *   - A charge and a PaymentIntent no longer name their `invoice`. A refunded or disputed plan payment was not
 *     recorded, a plan payment got a second receipt, and `invoice.paid` reached the ledger with no revenue stream.
 *
 * Each case goes through the real webhook route, with Stripe stubbed. Every id is invented.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/stripe_dahlia_shape_11193.test.ts
 */
import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';

import billing from '../src/routes/billing.ts';
import { inGrace } from '../src/middleware/planSubscription.ts';
import { userMeetsTier } from '../src/middleware/requireTier.ts';
import { forwardBody } from '../src/services/billingForward.ts';
import { invoiceSubscriptionMetadata } from '../src/services/stripeInvoiceShape.ts';
import { subscriptionPeriodEnd, subscriptionPeriodEndUnix } from '../src/services/accountPlans.ts';
import { loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';

const ADA = 81, IVY = 82, SEAT = 83, MIA = 84, PAT = 85;
/** 2096-10-02: always ahead of the clock a gate reads. */
const END = 4_000_000_000;
const END_ISO = new Date(END * 1000).toISOString();
const DAY = 86_400_000;

// ── Stripe, stubbed ─────────────────────────────────────────────────────────
let stripe: Record<string, { status?: number; body: unknown }> = {};
let calls: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init: any = {}) => {
  const url = String(typeof input === 'string' ? input : input?.url);
  const path = decodeURIComponent(url.replace('https://api.stripe.com/v1', ''));
  calls.push(`${String(init?.method || 'GET').toUpperCase()} ${path}`);
  const a = stripe[path];
  if (a) return new Response(JSON.stringify(a.body), { status: a.status ?? 200 });
  return new Response(JSON.stringify({ error: { message: 'no stub' } }), { status: 404 });
}) as typeof fetch;
process.on('exit', () => { globalThis.fetch = realFetch; });
beforeEach(() => { stripe = {}; calls = []; });
const paymentsOf = (pi: string) => `/invoice_payments?payment[type]=payment_intent&payment[payment_intent]=${pi}`;
/** Stripe as dahlia answers: the charge's PaymentIntent leads to the invoice, and the invoice to its subscription. */
function planPayment() {
  stripe[paymentsOf('pi_ada')] = { body: { object: 'list', data: [
    { id: 'inpay_0', object: 'invoice_payment', status: 'canceled', invoice: 'in_stale', payment: { type: 'payment_intent', payment_intent: 'pi_ada' } },
    { id: 'inpay_1', object: 'invoice_payment', status: 'paid', invoice: 'in_ada', payment: { type: 'payment_intent', payment_intent: 'pi_ada' } },
  ] } };
  stripe['/invoices/in_ada'] = { body: { id: 'in_ada', parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_ada' } } } };
}

function database() {
  const db = loadSchema(new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true }));
  const u = db.prepare('INSERT INTO users (id, role, name, email, uid, is_active) VALUES (?, ?, ?, ?, ?, 1)');
  for (const [id, role] of [[ADA, 'founder'], [IVY, 'investor'], [SEAT, 'investor'], [MIA, 'founder'], [PAT, 'partner']] as const) {
    u.run(id, role, `Fixture ${id}`, `u${id}@example.test`, `uid-${id}`);
  }
  db.exec(`UPDATE users SET stripe_customer_id = 'cus_ada', stripe_subscription_id = 'sub_ada', subscription_tier = 'studio', subscription_status = 'active' WHERE id = ${ADA};
    UPDATE users SET investor_stripe_customer_id = 'cus_ivy' WHERE id = ${IVY};
    UPDATE users SET investor_seat_primary_user_id = ${IVY} WHERE id = ${SEAT};`);
  return db;
}
const app = new Hono<any>();
app.route('/api/billing', billing);
let seq = 0;
async function hook(db: DatabaseSync, type: string, object: Record<string, unknown>) {
  const env = { JWT_SECRET: 'unit-test-jwt-secret-0123456789-abcdef', ENVIRONMENT: 'test', STRIPE_SECRET_KEY: 'sk_test_sentinel', DB: d1Over(db) } as any;
  const saved = [console.warn, console.error, console.log]; console.warn = () => {}; console.error = () => {}; console.log = () => {};
  try {
    return (await app.request('/api/billing/stripe/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: `evt_dahlia${++seq}`, livemode: false, created: 1_790_000_000 + seq, type, data: { object } }) }, env)).status;
  } finally { [console.warn, console.error, console.log] = saved; }
}
type Shape = 'pre-basil' | 'dahlia';
/** A subscription whose period end is where `shape` puts it, and nowhere else. */
function subscription(shape: Shape, id: string, customer: string, status: string, metadata: Record<string, string>) {
  const item = { id: 'si_1', quantity: 1, price: { id: 'price_1', unit_amount: 24900, currency: 'usd', recurring: { interval: 'month', interval_count: 1 } } };
  return shape === 'dahlia'
    ? { id, object: 'subscription', customer, status, metadata, items: { data: [{ ...item, current_period_end: END }] } }
    : { id, object: 'subscription', customer, status, metadata, current_period_end: END, items: { data: [item] } };
}
const one = (db: DatabaseSync, sql: string) => db.prepare(sql).get() as any;

// ── 1. the renewal date ─────────────────────────────────────────────────────

for (const shape of ['pre-basil', 'dahlia'] as Shape[]) {
  test(`${shape}: a subscription update writes the renewal date of every kind of plan`, async () => {
    const db = database();
    assert.equal(await hook(db, 'customer.subscription.updated', subscription(shape, 'sub_ada', 'cus_ada', 'active', { kind: 'tier', tier: 'studio', user_id: String(ADA) })), 200);
    assert.equal(await hook(db, 'customer.subscription.updated', subscription(shape, 'sub_ivy', 'cus_ivy', 'active', { kind: 'investor', investor_tier: 'professional', user_id: String(IVY) })), 200);
    assert.equal(await hook(db, 'customer.subscription.updated', subscription(shape, 'sub_mia', 'cus_mia', 'active', { kind: 'mi', user_id: String(MIA) })), 200);
    assert.equal(await hook(db, 'customer.subscription.updated', subscription(shape, 'sub_pat', 'cus_pat', 'active', { kind: 'plan', plan_group: 'partner', user_id: String(PAT) })), 200);
    assert.equal(one(db, `SELECT subscription_renews_at AS at FROM users WHERE id = ${ADA}`).at, END_ISO, 'founder tier');
    assert.equal(one(db, `SELECT investor_subscription_renews_at AS at FROM users WHERE id = ${IVY}`).at, END_ISO, 'investor');
    assert.equal(one(db, `SELECT investor_subscription_renews_at AS at FROM users WHERE id = ${SEAT}`).at, END_ISO, 'an accepted seat colleague');
    assert.equal(one(db, `SELECT period_end AS at FROM mi_pro_subscriptions WHERE user_id = ${MIA}`).at, END_ISO, 'MI Pro');
    assert.equal(one(db, `SELECT period_end AS at FROM account_subscriptions WHERE user_id = ${PAT}`).at, END_ISO, 'persona plan');
    assert.equal(one(db, "SELECT period_end AS at FROM member_subscription_amounts WHERE subscription_id = 'sub_ada'").at, END_ISO, 'the amount row');
  });

  test(`${shape}: a renewal that fails leaves the member in grace, and the tier gate still passes`, async () => {
    const db = database();
    assert.equal(await hook(db, 'customer.subscription.updated', subscription(shape, 'sub_ada', 'cus_ada', 'past_due', { kind: 'tier', tier: 'studio', user_id: String(ADA) })), 200);
    const ada = one(db, `SELECT * FROM users WHERE id = ${ADA}`);
    assert.equal(ada.subscription_status, 'past_due');
    assert.equal(inGrace(ada.subscription_status, ada.subscription_renews_at, END * 1000 + DAY), true, 'a day after the period ended');
    assert.equal(inGrace(ada.subscription_status, ada.subscription_renews_at, END * 1000 + 22 * DAY), false, 'and not for ever');
    assert.equal(userMeetsTier(ada, 'studio'), true);
  });
}

test('subscriptionPeriodEnd reads the subscription first, then its item, and nothing that is not a time', () => {
  assert.equal(subscriptionPeriodEndUnix({ current_period_end: 5, items: { data: [{ current_period_end: 9 }] } }), 5);
  assert.equal(subscriptionPeriodEnd({ items: { data: [{ current_period_end: END }] } }), END_ISO);
  for (const none of [null, undefined, 'sub_1', {}, { items: null }, { items: { data: [] } }, { items: { data: [null] } }, { current_period_end: 0 }, { current_period_end: 'soon' }]) {
    assert.equal(subscriptionPeriodEnd(none), null);
  }
});

// ── 2. the invoice a charge paid ────────────────────────────────────────────

const charge = (over: Record<string, unknown> = {}) => ({
  id: 'ch_ada', object: 'charge', paid: true, amount: 24900, amount_captured: 24900, amount_refunded: 0, currency: 'usd', customer: 'cus_ada',
  payment_intent: 'pi_ada', billing_details: { email: 'payer@example.test' }, metadata: {}, ...over,
});
const alerts = (db: DatabaseSync) => (db.prepare('SELECT user_id, kind, state, object_id, subscription_id, invoice_id, amount_cents FROM billing_alerts ORDER BY id').all() as any[]).map((a) => Object.values(a));
const told = (db: DatabaseSync, type: string) => {
  try { return (db.prepare('SELECT user_id FROM notifications_inbox WHERE type = ?').all(type) as any[]).map((r) => r.user_id); } catch { return []; }
};

test('a refunded plan payment is recorded once and its member told once', async () => {
  const db = database();
  planPayment();
  assert.equal(await hook(db, 'charge.refunded', charge({ amount_refunded: 24900 })), 200);
  assert.equal(await hook(db, 'charge.refunded', charge({ amount_refunded: 24900 })), 200);
  assert.deepEqual(alerts(db), [[ADA, 'refund', 'closed', 'ch_ada', 'sub_ada', 'in_ada', 24900]]);
  assert.deepEqual(told(db, 'billing.plan_refunded'), [ADA]);
});

test('a refund of a charge that paid no invoice records nothing; an unreadable answer makes Stripe retry', async () => {
  const db = database();
  stripe[paymentsOf('pi_once')] = { body: { object: 'list', data: [] } };
  assert.equal(await hook(db, 'charge.refunded', charge({ id: 'ch_once', payment_intent: 'pi_once', amount_refunded: 500 })), 200);
  assert.deepEqual(alerts(db), []);
  stripe[paymentsOf('pi_down')] = { status: 503, body: { error: { message: 'down' } } };
  assert.equal(await hook(db, 'charge.refunded', charge({ id: 'ch_down', payment_intent: 'pi_down', amount_refunded: 500 })), 503);
  assert.deepEqual(alerts(db), []);
});

test('a disputed plan payment opens one alert, whether the event holds the charge or only its id', async () => {
  for (const expanded of [false, true]) {
    const db = database();
    planPayment();
    stripe['/charges/ch_ada'] = { body: charge() };
    const dispute = { id: 'dp_ada', object: 'dispute', charge: expanded ? charge() : 'ch_ada', payment_intent: 'pi_ada', amount: 24900, currency: 'usd', status: 'needs_response' };
    assert.equal(await hook(db, 'charge.dispute.created', dispute), 200);
    assert.equal(await hook(db, 'charge.dispute.created', dispute), 200);
    assert.deepEqual(alerts(db), [[ADA, 'dispute', 'open', 'dp_ada', 'sub_ada', 'in_ada', 24900]]);
    assert.deepEqual(told(db, 'billing.plan_disputed'), [ADA]);
  }
});

test('a charge that paid an invoice gets no receipt of its own; one that paid none still does', async () => {
  const receipts = (db: DatabaseSync) => {
    try { return (db.prepare('SELECT dedupe_key FROM invoice_email_log').all() as any[]).map((r) => r.dedupe_key); } catch { return []; }
  };
  const db = database();
  planPayment();
  assert.equal(await hook(db, 'charge.succeeded', charge()), 200);
  assert.deepEqual(receipts(db), [], 'the invoice path owns this payment');
  // No mail provider here, so the send is refused; the receipt row shows it was tried.
  stripe[paymentsOf('pi_once')] = { body: { object: 'list', data: [] } };
  await hook(db, 'charge.succeeded', charge({ id: 'ch_once', payment_intent: 'pi_once' }));
  assert.deepEqual(receipts(db), ['ch_once']);
  // Unreadable: retried, never guessed to be a one-time payment.
  stripe[paymentsOf('pi_down')] = { status: 503, body: { error: { message: 'down' } } };
  assert.equal(await hook(db, 'charge.succeeded', charge({ id: 'ch_down', payment_intent: 'pi_down' })), 503);
  assert.deepEqual(receipts(db), ['ch_once']);
});

test('a charge that names its invoice costs no invoice_payments call', async () => {
  const db = database();
  assert.equal(await hook(db, 'charge.succeeded', charge({ invoice: 'in_ada' })), 200);
  assert.deepEqual(calls, []);
  planPayment();
  assert.equal(await hook(db, 'charge.refunded', charge({ invoice: 'in_ada', amount_refunded: 24900 })), 200);
  assert.deepEqual(calls, ['GET /invoices/in_ada']);
  assert.equal(alerts(db).length, 1);
});

// ── 3. the revenue stream ───────────────────────────────────────────────────

const paid = () => ({
  id: 'in_ada', object: 'invoice', billing_reason: 'subscription_cycle', customer: 'cus_ada', amount_paid: 24900, currency: 'usd', status: 'paid',
  parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_ada', metadata: { kind: 'tier', user_id: String(ADA) } } },
});

test('invoice.paid reaches the ledger with the subscription’s revenue stream', async () => {
  const db = database();
  assert.equal(await hook(db, 'invoice.paid', paid()), 200);
  assert.deepEqual({ ...one(db, "SELECT kind, revenue_stream, user_id, gross_cents FROM financial_events WHERE object_ref = 'in_ada'") },
    { kind: 'invoice', revenue_stream: 'tier', user_id: ADA, gross_cents: 24900 });
});

test('the event forwarded to a branch carries the revenue stream, and still no account id', () => {
  const body = forwardBody({ id: 'evt_f', type: 'invoice.paid', livemode: false, created: 1, data: { object: paid() } }, 'lic-1', 'cus_ada');
  assert.deepEqual(body.data.object.metadata, { kind: 'tier', licence_uid: 'lic-1' });
});

test('invoiceSubscriptionMetadata reads the older place first, then the newer', () => {
  assert.deepEqual(invoiceSubscriptionMetadata({ subscription_details: { metadata: { kind: 'a' } }, parent: { subscription_details: { metadata: { kind: 'b' } } } }), { kind: 'a' });
  assert.deepEqual(invoiceSubscriptionMetadata(paid()), { kind: 'tier', user_id: String(ADA) });
  for (const none of [null, 'in_1', {}, { parent: null }, { parent: { type: 'quote_details', subscription_details: null } }]) assert.equal(invoiceSubscriptionMetadata(none), null);
});
