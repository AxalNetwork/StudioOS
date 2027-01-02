/**
 * D11035 (#11035): injected failures against a paid order's secondary effects. Each case stops, repeats or loses a step
 * and checks that the order still has one licence row, one redemption, one invoice number and at most one receipt.
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/order_effect_failures_11035.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { EFFECT_RETRY, ensureOrdersSchema, fulfilOrder, retryMissingOrderEffects } from '../src/services/orders.ts';

let mode: 'ok' | 'refuse' | 'timeout' = 'ok';
let accepted = 0; let calls: string[] = [];
const real = { fetch: globalThis.fetch, warn: console.warn, error: console.error };
test.before(() => {
  console.warn = () => {}; console.error = () => {};
  globalThis.fetch = (async (input: any) => {
    const url = new URL(String(input?.url ?? input)); calls.push(url.hostname);
    if (url.hostname === 'oauth2.googleapis.com') return new Response(JSON.stringify({ access_token: 'stub' }), { status: 200 });
    if (url.hostname !== 'gmail.googleapis.com') throw new Error(`external call to ${url.hostname}`);
    if (mode === 'refuse') return new Response('{}', { status: 503 });
    if (mode === 'timeout') throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    accepted += 1; return new Response(JSON.stringify({ id: `gm-${accepted}` }), { status: 200 });
  }) as any;
});
test.after(() => { globalThis.fetch = real.fetch; console.warn = real.warn; console.error = real.error; });
test.beforeEach(() => { mode = 'ok'; accepted = 0; calls = []; });

async function fixture(orders = 1) {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS); loadSchema(db);
  const DB = d1Over(db) as any;
  const env: any = { DB, ENVIRONMENT: 'test', GMAIL_CLIENT_ID: 'x', GMAIL_CLIENT_SECRET: 'x', GMAIL_REFRESH_TOKEN: 'x' };
  db.prepare("INSERT INTO users (id, role, name, email, is_active) VALUES (2, 'founder', 'Buyer', 'buyer@example.invalid', 1)").run();
  await ensureOrdersSchema(env);
  db.prepare("INSERT INTO promo_codes (id, code, code_normalized, coupon_id, percent_off) VALUES ('promo_1', 'TEN', 'TEN', 'coupon_1', 10)").run();
  const items = JSON.stringify([{ price_id: 'price_a', product_id: 'prod_a', kind: 'license', name: 'Licence', quantity: 2, unit_amount_cents: 1500, amount_cents: 3000 }]);
  for (let i = 1; i <= orders; i += 1) db.prepare(`INSERT INTO orders (id, order_ref, user_id, status, currency, subtotal_cents, discount_cents, total_cents, promo_code, items_json, payment_intent_id)
      VALUES (?, ?, 2, 'pending', 'usd', 3000, 300, 2700, 'TEN', ?, ?)`).run(`ord_${i}`, `MRD-${i}`, items, `pi_${i}`);
  const q = (sql: string, ...a: any[]) => ({ ...(db.prepare(sql).get(...a) as any) });
  return { db, env, DB, q,
    eff: (e: string, ref = 'MRD-1') => { const r = q('SELECT state, attempts FROM order_effects WHERE order_ref=? AND effect=?', ref, e); return `${r.state}/${r.attempts}`; },
    age: (m: number, e?: string) => db.prepare(`UPDATE order_effects SET updated_at = datetime('now', ?) ${e ? `WHERE effect='${e}'` : ''}`).run(`-${m} minutes`),
    once: () => assert.deepEqual([q('SELECT COUNT(*) n FROM user_products').n, q("SELECT times_redeemed n FROM promo_codes").n, q('SELECT COUNT(*) n FROM promo_redemptions').n, q('SELECT COUNT(DISTINCT invoice_number) n FROM orders WHERE invoice_number IS NOT NULL').n], [1, 1, 1, 1]) };
}
const tick = (f: any) => retryMissingOrderEffects(f.env, EFFECT_RETRY.tick);
/** Fails every statement matching `re` while `on()`. */
const fail = (f: any, re: RegExp, on: () => boolean) => { f.env.DB = { ...f.DB, prepare: (s: string) => { if (on() && re.test(s)) throw new Error('D1_ERROR: injected'); return f.DB.prepare(s); }, batch: (x: any) => f.DB.batch(x) }; };

for (const e of ['promo_redemption', 'invoice_number', 'receipt_email']) test(`missed effect: the process dies before ${e}; the tick finishes it once`, async () => {
  const f = await fixture();
  fail(f, /UPDATE order_effects SET attempts/, () => true); await fulfilOrder(f.env, 'MRD-1'); f.env.DB = f.DB;
  assert.equal(accepted, 0); f.age(11);
  assert.deepEqual(await tick(f), { tried: 1, complete: 1, partial: [] }); f.once(); assert.equal(accepted, 1);
});
test('outcome write lost for each effect: the next tick settles without a repeat', async () => {
  const f = await fixture(); fail(f, /UPDATE order_effects SET state/, () => true); await fulfilOrder(f.env, 'MRD-1'); f.env.DB = f.DB;
  assert.equal(accepted, 1); f.age(11); assert.equal((await tick(f)).complete, 1); f.once(); assert.equal(accepted, 1);
});
test('duplicate deliveries: 2 ticks and 3 confirms at once', async () => {
  const f = await fixture(); mode = 'refuse'; await fulfilOrder(f.env, 'MRD-1'); mode = 'ok'; f.age(11);
  await Promise.all([tick(f), tick(f), fulfilOrder(f.env, 'MRD-1'), fulfilOrder(f.env, 'MRD-1'), fulfilOrder(f.env, 'MRD-1')]);
  f.once(); assert.equal(accepted, 1); f.age(1000); await tick(f); assert.equal(f.eff('receipt_email').split('/')[0], 'done'); assert.equal(accepted, 1);
});
test('webhook and confirm race on a pending order', async () => {
  const f = await fixture(); await Promise.all([fulfilOrder(f.env, 'MRD-1'), fulfilOrder(f.env, 'MRD-1')]); f.once(); assert.equal(accepted, 1);
});
test('provider uncertainty: never sent again by any number of ticks', async () => {
  const f = await fixture(); mode = 'timeout'; await fulfilOrder(f.env, 'MRD-1'); mode = 'ok';
  for (let i = 0; i < 4; i++) { f.age(5000); assert.equal((await tick(f)).tried, 0); } assert.equal(accepted, 0); assert.equal(f.eff('receipt_email'), 'unconfirmed/1');
});
test('a resting effect is not run because a sibling is due', async () => {
  const f = await fixture(); mode = 'refuse'; await fulfilOrder(f.env, 'MRD-1');
  f.db.exec("UPDATE order_effects SET state='failed', attempts=6, updated_at=datetime('now','-300 minutes') WHERE effect='receipt_email'");
  f.db.exec("UPDATE order_effects SET state='failed', attempts=1, updated_at=datetime('now','-11 minutes') WHERE effect='invoice_number'");
  await tick(f); assert.equal(f.eff('invoice_number'), 'done/2'); assert.equal(f.eff('receipt_email'), 'failed/6');
});
test('an effect past its cap is not run because a sibling is due', async () => {
  const f = await fixture(); mode = 'refuse'; await fulfilOrder(f.env, 'MRD-1');
  f.db.exec("UPDATE order_effects SET state='failed', attempts=8, updated_at=datetime('now','-9 days') WHERE effect='receipt_email'");
  f.db.exec("UPDATE order_effects SET state='failed', attempts=1, updated_at=datetime('now','-11 minutes') WHERE effect='invoice_number'");
  await tick(f); assert.equal(f.eff('receipt_email'), 'failed/8');
});
test('D1 goes away while the receipt is being sent, so neither record of it lands', async () => {
  const f = await fixture(); let down = false;
  fail(f, /email_send_refs|UPDATE order_effects SET state = \?/, () => down);
  const inner = f.env.DB.prepare; f.env.DB.prepare = (s: string) => { if (/SELECT email, name FROM users/.test(s)) down = true; return inner(s); };
  await fulfilOrder(f.env, 'MRD-1'); f.env.DB = f.DB; f.age(11); await tick(f); assert.equal(accepted, 1);
});
test('the process dies after the provider call; never sent again, and says unconfirmed rather than retrying to the cap', async () => {
  const f = await fixture(); mode = 'refuse'; await fulfilOrder(f.env, 'MRD-1'); mode = 'ok';
  f.db.exec("UPDATE email_send_refs SET state='sending', updated_at=datetime('now','-1 day')"); const n: string[] = [];
  for (let i = 0; i < 10; i++) { f.age(5000); await tick(f); n.push(f.eff('receipt_email')); }
  assert.equal(accepted, 0); assert.equal(n[0], 'unconfirmed/2', n.join(' '));
});
test('a removed licence is not granted again by a tick, and only mail is contacted', async () => {
  const f = await fixture(); mode = 'refuse'; await fulfilOrder(f.env, 'MRD-1'); mode = 'ok'; f.db.exec('DELETE FROM user_products'); f.age(11); await tick(f);
  assert.equal(f.q('SELECT COUNT(*) n FROM user_products').n, 0); assert.deepEqual([...new Set(calls)].sort(), ['gmail.googleapis.com', 'oauth2.googleapis.com']);
});
test('a send another call started a minute ago is left open, not called unknown', async () => {
  const f = await fixture(); mode = 'refuse'; await fulfilOrder(f.env, 'MRD-1'); mode = 'ok';
  f.db.exec("UPDATE email_send_refs SET state='sending', updated_at=datetime('now','-1 minute')"); f.age(11); await tick(f);
  assert.equal(accepted, 0); assert.equal(f.eff('receipt_email').split('/')[0], 'failed');
});
test('the buyer confirming still runs a resting effect at once', async () => {
  const f = await fixture(); mode = 'refuse'; await fulfilOrder(f.env, 'MRD-1'); mode = 'ok'; await fulfilOrder(f.env, 'MRD-1'); assert.equal(accepted, 1);
});
