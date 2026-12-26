/**
 * D11035 (#11035) beside D10440 (#10440) and D10438 (#10438): the scheduled retry on an order that is also refunded,
 * disputed, or paid by an earlier payment than the one it names. Whatever is lost or repeated, one order has one licence
 * row, one redemption, one invoice number and at most one receipt, and a removed licence stays removed.
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/order_recovery_reversals_11035.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { EFFECT_RETRY, ensureOrdersSchema, fulfilOrder, recordOrderDispute, recordOrderRefund, retryMissingOrderEffects } from '../src/services/orders.ts';

type Mode = 'ok' | 'refuse' | 'timeout' | 'accepted_then_lost';
let mode: Mode = 'ok';
let accepted = 0;
let hosts = new Set<string>();
const real = { fetch: globalThis.fetch, warn: console.warn, error: console.error };
test.before(() => {
  console.warn = () => {}; console.error = () => {};
  globalThis.fetch = (async (input: any) => {
    const { hostname } = new URL(String(input?.url ?? input)); hosts.add(hostname);
    if (hostname === 'oauth2.googleapis.com') return new Response(JSON.stringify({ access_token: 'stub' }), { status: 200 });
    if (hostname !== 'gmail.googleapis.com') throw new Error(`external call to ${hostname}`);
    if (mode === 'refuse') return new Response('{}', { status: 503 });
    if (mode === 'accepted_then_lost') accepted += 1;
    if (mode !== 'ok') throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    accepted += 1; return new Response(JSON.stringify({ id: `gm-${accepted}` }), { status: 200 });
  }) as any;
});
test.after(() => { globalThis.fetch = real.fetch; console.warn = real.warn; console.error = real.error; });
test.beforeEach(() => { mode = 'ok'; accepted = 0; hosts = new Set(); });

const EARLIER = 'pi_earlier';
const NAMED = 'pi_named';
// Loading the schema takes over a second, so every case shares one database and starts by emptying what an order writes.
const shared = new DatabaseSync(':memory:', SCHEMA_OPTIONS); loadSchema(shared);
const WRITTEN = ['order_reversals', 'order_effects', 'user_products', 'promo_redemptions', 'email_send_refs', 'orders', 'promo_codes', 'users'];
async function fixture() {
  const db = shared; db.exec(`PRAGMA foreign_keys = OFF; ${WRITTEN.map((t) => `DELETE FROM ${t};`).join(' ')} PRAGMA foreign_keys = ON;`);
  const DB = d1Over(db) as any;
  const env: any = { DB, ENVIRONMENT: 'test', GMAIL_CLIENT_ID: 'x', GMAIL_CLIENT_SECRET: 'x', GMAIL_REFRESH_TOKEN: 'x', STRIPE_WEBHOOK_SECRET: 'whsec_fixture' };
  db.prepare("INSERT INTO users (id, role, name, email, is_active) VALUES (2, 'founder', 'Buyer', 'buyer@example.invalid', 1)").run();
  await ensureOrdersSchema(env);
  db.prepare("INSERT INTO promo_codes (id, code, code_normalized, coupon_id, percent_off) VALUES ('promo_1', 'TEN', 'TEN', 'coupon_1', 10)").run();
  const items = JSON.stringify([{ price_id: 'price_a', product_id: 'prod_a', kind: 'license', name: 'Licence', quantity: 2, unit_amount_cents: 1500, amount_cents: 3000 }]);
  db.prepare(`INSERT INTO orders (id, order_ref, user_id, status, currency, subtotal_cents, discount_cents, total_cents, promo_code, items_json, payment_intent_id)
      VALUES ('ord_1', 'MRD-1', 2, 'pending', 'usd', 3000, 300, 2700, 'TEN', ?, ?)`).run(items, NAMED);
  const q = (sql: string) => ({ ...(db.prepare(sql).get() as any) });
  const charge = (pi: string, refunded: number) => ({ id: `ch_${pi.replace(/\W|_/g, '')}`, payment_intent: pi, amount: 2700, amount_refunded: refunded, metadata: { kind: 'cart_order', order_ref: 'MRD-1' } });
  const f = { db, DB, env, q,
    paid: (pi: string) => fulfilOrder(env, 'MRD-1', pi),
    refund: (pi: string, amount: number) => recordOrderRefund(env, charge(pi, amount)),
    dispute: (pi: string, status: string) => recordOrderDispute(env, { id: `dp_${pi.replace(/\W|_/g, '')}`, payment_intent: pi, amount: 2700, status }),
    tick: () => retryMissingOrderEffects(env, EFFECT_RETRY.tick),
    age: (m: number) => db.prepare("UPDATE order_effects SET updated_at = datetime(updated_at, ?)").run(`-${m} minutes`),
    ageSends: (m: number) => db.prepare("UPDATE email_send_refs SET updated_at = datetime(updated_at, ?)").run(`-${m} minutes`),
    licences: () => db.prepare('SELECT revoked_at IS NOT NULL AS removed FROM user_products').all().map((r: any) => r.removed),
    redemptions: () => [q('SELECT COUNT(*) n FROM promo_redemptions').n, q('SELECT times_redeemed n FROM promo_codes').n],
    states: () => Object.fromEntries((db.prepare('SELECT effect, state FROM order_effects').all() as any[]).map((r) => [r.effect, r.state])) as Record<string, string>,
    /** Every statement matching `re` fails until `heal`. */
    lose: (re: RegExp) => { env.DB = { ...DB, prepare: (s: string) => { if (re.test(s)) throw new Error('D1_ERROR: injected'); return DB.prepare(s); }, batch: (x: any) => DB.batch(x) }; },
    heal: () => { env.DB = DB; } };
  return f;
}

test('a refunded order’s missing effects are finished once, and the tick never gives the licence back', async () => {
  for (const refundFirst of [true, false]) {
    accepted = 0; const f = await fixture();
    if (refundFirst) await f.refund(NAMED, 2700);
    f.lose(/UPDATE order_effects SET attempts/); await f.paid(NAMED); f.heal();
    if (!refundFirst) await f.refund(NAMED, 2700);
    assert.deepEqual([f.licences(), accepted], [[1], 0]);
    f.age(11); await Promise.all([f.tick(), f.tick()]); f.age(5000); await f.tick();
    assert.deepEqual([f.licences(), f.redemptions(), accepted, f.q('SELECT invoice_number n FROM orders').n], [[1], [1, 1], 1, 'MRD-1'], `refund first: ${refundFirst}`);
  }
});

test('an order paid by an earlier payment is redeemed once, under the payment that paid', async () => {
  const f = await fixture();
  f.lose(/UPDATE order_effects SET attempts/); await f.paid(EARLIER); f.heal(); f.age(11);
  await Promise.all([f.tick(), f.paid(NAMED), f.paid(EARLIER)]); f.age(5000); await f.tick();
  assert.deepEqual(f.redemptions(), [1, 1]);
  assert.deepEqual([f.q('SELECT payment_intent_id p FROM promo_redemptions').p, f.q('SELECT payment_intent_id p FROM orders').p], [EARLIER, EARLIER]);
  await f.refund(NAMED, 2700); assert.deepEqual(f.licences(), [0], 'a refund of the other payment');
  await f.refund(EARLIER, 2700); assert.deepEqual(f.licences(), [1]);
});

test('a receipt retried after the member renamed the account still names the buyer the order recorded', async () => {
  const f = await fixture(); mode = 'refuse'; await f.paid(NAMED); mode = 'ok';
  assert.equal(f.states().receipt_email, 'failed'); f.age(11);
  f.db.exec("UPDATE orders SET billing_name = 'Name At Purchase'; UPDATE users SET name = 'Renamed Since'");
  let body = ''; const inner = globalThis.fetch;
  globalThis.fetch = (async (i: any, init: any) => { if (String(i?.url ?? i).includes('gmail')) body = JSON.parse(init.body).raw; return inner(i, init); }) as any;
  try { await f.tick(); } finally { globalThis.fetch = inner; }
  const mime = Buffer.from(body, 'base64url').toString('utf8');
  const text = mime + [...mime.matchAll(/\r?\n\r?\n([A-Za-z0-9+/=\r\n]{40,})/g)].map((m) => Buffer.from(m[1], 'base64').toString('utf8')).join('');
  assert.match(text, /Name At Purchase/); assert.doesNotMatch(text, /Renamed/); assert.equal(accepted, 1);
});

/** A small seeded generator, so a failing sequence can be run again from its seed. */
const random = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const LOSS = [/UPDATE order_effects SET attempts/, /UPDATE order_effects SET state/, /email_send_refs/, /email_send_refs|UPDATE order_effects SET state/, /promo_redemptions/, /UPDATE orders SET invoice_number/, /SELECT .* FROM order_effects/s];

const SEEDS = Number(process.env.RECOVERY_SEEDS) || 200;

test('random sequences of payments, confirms, ticks, refunds, disputes and failures never do anything twice', async () => {
  let recovered = 0; let unknown = 0;
  for (let seed = 1; seed <= SEEDS; seed += 1) {
    const r = random(seed); const pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)];
    accepted = 0; mode = 'ok'; const f = await fixture(); const log: string[] = []; let removed = false;
    const step: Record<string, () => Promise<unknown>> = {
      webhook: () => f.paid(pick([NAMED, NAMED, EARLIER])), confirm: () => f.paid(NAMED), tick: f.tick,
      overlap: () => Promise.allSettled([f.paid(EARLIER), f.paid(NAMED), f.tick(), f.tick(), f.refund(NAMED, 500)]),
      partial: () => f.refund(NAMED, pick([100, 900])), full: () => f.refund(pick([NAMED, EARLIER]), 2700),
      open: () => f.dispute(NAMED, 'needs_response'), won: () => f.dispute(NAMED, 'won'), lost: () => f.dispute(NAMED, 'lost'),
      wait: async () => { const m = pick([4, 11, 700]); f.age(m); f.ageSends(m); },
    };
    for (let i = 0; i < 14; i += 1) {
      const name = pick(['webhook', 'confirm', 'tick', 'tick', 'overlap', 'partial', 'full', 'open', 'won', 'lost', 'wait', 'wait', 'wait']);
      mode = pick<Mode>(['ok', 'refuse', 'refuse', 'timeout', 'accepted_then_lost']);
      const loss = r() < 0.4 ? pick(LOSS) : null; if (loss) f.lose(loss);
      log.push(`${name}/${mode}${loss ? `/lose ${loss.source.slice(0, 40)}` : ''}`);
      await step[name]().catch(() => {}); f.heal();
      const at = `seed ${seed}: ${log.join(', ')}`;
      const [rows, times] = f.redemptions();
      assert.ok(accepted <= 1, `two receipts, ${at}`);
      assert.ok(rows <= 1 && times <= 1, `two redemptions, ${at}`);
      assert.ok(f.licences().length <= 1, `two licences, ${at}`);
      if (f.licences()[0] === 1) removed = true; else assert.ok(!removed, `a removed licence came back, ${at}`);
      const paid = f.q("SELECT status s, payment_intent_id p FROM orders");
      const reversed = f.q(`SELECT COUNT(*) n FROM order_reversals WHERE state IN ('full', 'lost') AND payment_intent_id = '${paid.p}'`).n > 0;
      if (paid.s === 'paid') assert.equal(f.licences()[0], reversed ? 1 : 0, `licence against the reversals, ${at}`);
    }
    // The faults stop. The order finishes by itself, unless a receipt's outcome is unknown or its eight runs are used.
    mode = 'ok'; await f.paid(NAMED);
    for (let i = 0; i < 9; i += 1) { f.age(700); f.ageSends(700); await f.tick(); }
    const s = f.states(); const at = `seed ${seed}: ${log.join(', ')} -> ${JSON.stringify(s)}`;
    const used = (e: string) => f.q(`SELECT attempts n FROM order_effects WHERE effect = '${e}'`).n >= EFFECT_RETRY.maxAttempts;
    for (const e of ['promo_redemption', 'invoice_number']) assert.ok(s[e] === 'done' || used(e), at);
    assert.ok(['done', 'unconfirmed'].includes(s.receipt_email) || used('receipt_email'), at);
    if (s.receipt_email === 'done') { recovered += 1; assert.equal(accepted, 1, at); }
    if (s.receipt_email === 'unconfirmed') unknown += 1;
    if (s.promo_redemption === 'done') assert.deepEqual(f.redemptions(), [1, 1], at);
  }
  assert.ok(recovered > SEEDS / 10 && unknown > SEEDS / 10, `both ends were reached: ${recovered} sent, ${unknown} unknown`);
  assert.deepEqual([...hosts].sort(), ['gmail.googleapis.com', 'oauth2.googleapis.com'], 'no payment provider is ever contacted');
});
