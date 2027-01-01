/**
 * D10440 (#10440): a cart order ends in the same licence state whatever order its payment, refund and dispute events
 * arrive in. The owner's rule: a full refund or a lost dispute removes the licence for good; an open dispute and a
 * partial refund leave it.
 *
 * Signed events through the real webhook route, over the full migrated schema. Events are invented; no provider answers.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/order_event_precedence_10440.test.ts
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { SignJWT } from 'jose';
import billing from '../src/routes/billing.ts';
import orders from '../src/routes/orders.ts';
import { summarizeUnresolved } from '../src/services/unresolvedOperations.ts';

const NOW = Date.UTC(2030, 0, 15, 12);
mock.timers.enable({ apis: ['Date'], now: NOW });
// D11193: Stripe is asked which invoice a refunded charge paid. None here paid one; every other call fails.
globalThis.fetch = (async (url: any) => (String(url?.url ?? url).includes('/v1/invoice_payments?')
  ? new Response('{"object":"list","data":[]}') : new Response('{}', { status: 500 }))) as any;

const LINES = ['price_course', 'price_licence'].map((id) => ({ price_id: id, product_id: `prod_${id}`, name: id, kind: 'alacarte', quantity: 1, unit_amount: 2500, line_total: 2500 }));
const PI = 'pi_fixture1';

function world() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.prepare("INSERT INTO users (id, role, name, email, is_active) VALUES (2, 'founder', 'Buyer', 'buyer@example.invalid', 1)").run();
  const env: any = { DB: d1Over(db), ENVIRONMENT: 'test', STRIPE_WEBHOOK_SECRET: 'whsec_fixture', STRIPE_SECRET_KEY: 'sk_test_fixture' };
  const reset = () => {
    for (const t of ['order_reversals', 'order_effects', 'user_products', 'orders']) db.exec(`DELETE FROM ${t}`);
    for (const [ref, pi] of [['MRD-1', PI], ['MRD-2', 'pi_other']]) {
      db.prepare(`INSERT INTO orders (id, order_ref, user_id, status, currency, subtotal_cents, total_cents, items_json, payment_intent_id)
        VALUES (?, ?, 2, 'pending', 'usd', 5000, 5000, ?, ?)`).run(`id_${ref}`, ref, JSON.stringify(LINES), pi);
    }
  };
  reset();
  let n = 0;
  const send = async (type: string, object: Record<string, unknown>, e: any = env) => {
    const body = JSON.stringify({ id: `evt_${++n}`, livemode: false, type, data: { object } });
    const t = Math.floor(NOW / 1000);
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode('whsec_fixture'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const mac = Buffer.from(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${body}`))).toString('hex');
    return billing.request('/stripe/webhook', { method: 'POST', headers: { 'stripe-signature': `t=${t},v1=${mac}`, 'content-type': 'application/json' }, body }, e);
  };
  const licences = (ref = 'MRD-1') => (db.prepare('SELECT price_id, revoked_at IS NOT NULL AS removed FROM user_products WHERE order_ref = ? ORDER BY price_id').all(ref) as any[]).map((r) => [r.price_id, !!r.removed]);
  const reversals = () => (db.prepare('SELECT source_ref, kind, state, amount_cents FROM order_reversals ORDER BY source_ref').all() as any[]).map((r) => ({ ...r }));
  const status = (ref = 'MRD-1') => (db.prepare('SELECT status FROM orders WHERE order_ref = ?').get(ref) as any).status;
  return { db, env, reset, send, licences, reversals, status };
}

const dispute = (status: string) => ({ id: 'dp_1', payment_intent: PI, charge: 'ch_1', amount: 5000, currency: 'usd', status });
const EVENTS: Record<string, [string, Record<string, unknown>]> = {
  paid: ['payment_intent.succeeded', { id: PI, currency: 'usd', amount: 5000, metadata: { kind: 'cart_order', order_ref: 'MRD-1', user_id: '2' } }],
  part: ['charge.refunded', { id: 'ch_1', payment_intent: PI, currency: 'usd', amount: 5000, amount_refunded: 2000 }],
  full: ['charge.refunded', { id: 'ch_1', payment_intent: PI, currency: 'usd', amount: 5000, amount_refunded: 5000 }],
  open: ['charge.dispute.created', dispute('needs_response')],
  won: ['charge.dispute.closed', dispute('won')],
  lost: ['charge.dispute.closed', dispute('lost')],
};
const permutations = (xs: string[]): string[][] => (xs.length < 2 ? [xs] : xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((r) => [x, ...r])));
const KEPT = [['price_course', false], ['price_licence', false]];
const REMOVED = [['price_course', true], ['price_licence', true]];

const shared = world();
for (const [set, licences, rows] of [
  [['paid', 'part'], KEPT, [['ch_1', 'partial', 2000]]],
  [['paid', 'full'], REMOVED, [['ch_1', 'full', 5000]]],
  [['paid', 'part', 'full'], REMOVED, [['ch_1', 'full', 5000]]],
  [['paid', 'open'], KEPT, [['dp_1', 'open', 5000]]],
  [['paid', 'open', 'won'], KEPT, [['dp_1', 'won', 5000]]],
  [['paid', 'open', 'lost'], REMOVED, [['dp_1', 'lost', 5000]]],
  [['paid', 'open', 'won', 'full'], REMOVED, [['ch_1', 'full', 5000], ['dp_1', 'won', 5000]]],
  [['paid', 'open', 'lost', 'part'], REMOVED, [['ch_1', 'partial', 2000], ['dp_1', 'lost', 5000]]],
] as const) {
  test(`every order of ${set.join(', ')}, each event repeated, ends in one state`, async () => {
    const w = shared;
    for (const seq of permutations([...set])) {
      // Each event twice in a row, then the whole sequence again: a late or repeated event never revives a licence.
      for (const deliveries of [seq, seq.flatMap((e) => [e, e]), [...seq, ...seq]]) {
        w.reset();
        for (const e of deliveries) {
          const res = await w.send(...EVENTS[e]);
          assert.deepEqual([res.status, await res.json()], [200, { received: true }], `${deliveries}: ${e}`);
        }
        const at = deliveries.join(' > ');
        assert.deepEqual(w.licences(), licences, at);
        assert.deepEqual(w.reversals().map((r) => [r.source_ref, r.state, r.amount_cents]), rows, at);
        assert.equal(w.status(), 'paid', at);
        assert.deepEqual([w.licences('MRD-2'), w.status('MRD-2')], [[], 'pending'], 'another order is untouched');
      }
    }
  });
}

test('a refund before the payment event removes nothing yet, and the late payment grants nothing usable', async () => {
  const w = world();
  await w.send(...EVENTS.full);
  assert.deepEqual([w.licences(), w.status()], [[], 'pending']);
  await w.send(...EVENTS.paid);
  assert.deepEqual([w.licences(), w.status()], [REMOVED, 'paid']);
  const orders = (await summarizeUnresolved(w.env, new Date(NOW))).find((k) => k.kind === 'orders');
  assert.equal(orders?.count, 0, 'a removed licence is not reported as a paid line without its grant');
});

test('a refund removes the licences of its own order only, whenever the other order is paid', async () => {
  const w = world();
  const other = ['payment_intent.succeeded', { ...EVENTS.paid[1], id: 'pi_other', metadata: { kind: 'cart_order', order_ref: 'MRD-2', user_id: '2' } }] as const;
  for (const order of [[EVENTS.paid, other, EVENTS.full], [EVENTS.paid, EVENTS.full, other]]) {
    w.reset();
    for (const e of order) await w.send(...e);
    assert.deepEqual([w.licences(), w.licences('MRD-2')], [REMOVED, KEPT]);
  }
});

test('a dispute recorded as lost stays lost, whatever the provider says after', async () => {
  const w = world();
  for (const order of [['paid', 'lost', 'won'], ['paid', 'won', 'lost']]) {
    w.reset();
    for (const e of order) await w.send(...EVENTS[e]);
    assert.deepEqual([w.licences(), w.reversals()[0].state], [REMOVED, 'lost'], order.join(' > '));
  }
});

test('a removed licence keeps the time it was first removed', async () => {
  const w = world();
  await w.send(...EVENTS.paid); await w.send(...EVENTS.full);
  w.db.exec("UPDATE user_products SET revoked_at = '2029-12-31 00:00:00'");
  await w.send(...EVENTS.full); await w.send(...EVENTS.open); await w.send(...EVENTS.lost);
  assert.deepEqual((w.db.prepare('SELECT DISTINCT revoked_at AS at FROM user_products').all() as any[]).map((r) => r.at), ['2029-12-31 00:00:00']);
});

test('a warning that closes is not a loss, and a second dispute that is lost still removes the licence', async () => {
  const w = world();
  await w.send(...EVENTS.paid);
  await w.send('charge.dispute.closed', dispute('warning_closed'));
  assert.deepEqual([w.licences(), w.reversals()[0].state], [KEPT, 'won']);
  await w.send('charge.dispute.closed', { ...dispute('lost'), id: 'du_2' });
  assert.deepEqual(w.licences(), REMOVED);
});

test('an unreadable refund, or one without a webhook secret, is retried and removes nothing', async () => {
  const w = world();
  await w.send(...EVENTS.paid);
  for (const bad of [{ amount_refunded: '5000' }, { amount: null }, { id: 'xx_1' }]) {
    assert.equal((await w.send('charge.refunded', { ...EVENTS.full[1], ...bad })).status, 503, JSON.stringify(bad));
  }
  const unsigned = { ...w.env, STRIPE_WEBHOOK_SECRET: undefined };
  assert.ok((await w.send(...EVENTS.full, unsigned)).status >= 400);
  assert.deepEqual([w.licences(), w.reversals()], [KEPT, []]);
});

test('a refund of a payment no cart order made writes nothing here', async () => {
  const w = world();
  assert.equal((await w.send('charge.refunded', { ...EVENTS.full[1], payment_intent: 'pi_elsewhere' })).status, 200);
  assert.equal((await w.send('charge.refunded', { ...EVENTS.full[1], payment_intent: null })).status, 200);
  assert.deepEqual(w.reversals(), []);
});

test('two checkouts of one order: only a refund or lost dispute of the payment that paid removes the licences', async () => {
  const w = world();
  const meta = { metadata: { kind: 'cart_order', order_ref: 'MRD-1', user_id: '2' } };
  const reversal = (pi: string) => ['charge.refunded', { ...EVENTS.full[1], ...meta, id: `ch_${pi.slice(3)}`, payment_intent: pi }] as const;
  const lost = (pi: string) => ['charge.dispute.closed', { ...dispute('lost'), payment_intent: pi }] as const;
  // The checkout was opened twice, so the pending order names `pi_newer`. The buyer completed the first one, PI.
  const again = () => { w.reset(); w.db.exec("UPDATE orders SET payment_intent_id = 'pi_newer' WHERE order_ref = 'MRD-1'"); };
  for (const [name, events, licences] of [
    ['paid, then refunded', [EVENTS.paid, reversal(PI)], REMOVED],
    ['refund first', [reversal(PI), EVENTS.paid], REMOVED],
    ['paid, then lost', [EVENTS.paid, lost(PI)], REMOVED],
    ['duplicate refunded after', [EVENTS.paid, reversal('pi_newer')], KEPT],
    ['duplicate refunded before', [reversal('pi_newer'), EVENTS.paid], KEPT],
    ['duplicate lost before', [lost('pi_newer'), EVENTS.paid], KEPT],
    ['duplicate, then the one that paid', [reversal('pi_newer'), EVENTS.paid, reversal(PI)], REMOVED],
  ] as const) {
    again();
    for (const e of events) assert.equal((await w.send(...e)).status, 200, name);
    assert.deepEqual([w.licences(), w.status()], [licences, 'paid'], name);
    assert.equal((w.db.prepare("SELECT payment_intent_id AS pi FROM orders WHERE order_ref = 'MRD-1'").get() as any).pi, PI, name);
  }
  // Another product's charge metadata never names a cart order.
  again();
  await w.send('charge.refunded', { ...reversal(PI)[1], metadata: { kind: 'other', order_ref: 'MRD-1' } });
  assert.deepEqual(w.reversals(), []);
});

test('the checkout page confirming the first payment names it on the order too', async () => {
  const w = world();
  w.db.exec("UPDATE orders SET payment_intent_id = 'pi_newer' WHERE order_ref = 'MRD-1'");
  const JWT_SECRET = 'fixture-secret-fixture-secret-fixture';
  const token = await new SignJWT({ user_id: 2 }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const before = globalThis.fetch;
  globalThis.fetch = (async (url: any) => (String(url?.url ?? url).endsWith(`/payment_intents/${PI}`)
    ? Response.json({ id: PI, status: 'succeeded', metadata: { kind: 'cart_order', order_ref: 'MRD-1', user_id: '2' } }) : new Response('{}', { status: 500 }))) as any;
  try {
    const res = await orders.request('/confirm', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ payment_intent_id: PI }) }, { ...w.env, JWT_SECRET });
    assert.equal(res.status, 200, await res.clone().text());
  } finally { globalThis.fetch = before; }
  assert.deepEqual([w.licences(), w.status()], [KEPT, 'paid']);
  await w.send(...EVENTS.full);
  assert.deepEqual(w.licences(), REMOVED);
});
