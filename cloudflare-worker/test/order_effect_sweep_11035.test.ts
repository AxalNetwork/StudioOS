/**
 * D11035 (#11035) — the scheduled handler runs a paid order's missing effects again, a few orders a tick, with a rest
 * that doubles after each run. Local SQLite over the full migrated schema; Gmail is stubbed at fetch. Run:
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/order_effect_sweep_11035.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { EFFECT_RETRY, ensureOrdersSchema, fulfilOrder, retryMissingOrderEffects } from '../src/services/orders.ts';

let mailUp = true;
let accepted = 0;
let inFlight: (() => Promise<void>) | null = null;
const real = { fetch: globalThis.fetch, warn: console.warn, error: console.error };
test.before(() => {
  console.warn = () => {}; console.error = () => {};
  globalThis.fetch = (async (input: any) => {
    const host = new URL(String(input?.url ?? input)).hostname;
    if (host === 'oauth2.googleapis.com') return new Response(JSON.stringify({ access_token: 'stub' }), { status: 200 });
    if (host !== 'gmail.googleapis.com' || !mailUp) return new Response('{}', { status: 503 });
    if (inFlight) { const wait = inFlight; inFlight = null; await wait(); }
    accepted += 1;
    return new Response(JSON.stringify({ id: `gm-${accepted}` }), { status: 200 });
  }) as any;
});
test.after(() => { globalThis.fetch = real.fetch; console.warn = real.warn; console.error = real.error; });
test.beforeEach(() => { mailUp = true; accepted = 0; inFlight = null; });

async function fixture(orders = 1) {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  const env: any = { DB: d1Over(db), ENVIRONMENT: 'test', GMAIL_CLIENT_ID: 'test-client', GMAIL_CLIENT_SECRET: 'not-real', GMAIL_REFRESH_TOKEN: 'not-real' };
  db.prepare("INSERT INTO users (id, role, name, email, is_active) VALUES (2, 'founder', 'Buyer', 'buyer@example.invalid', 1)").run();
  await ensureOrdersSchema(env);
  db.prepare("INSERT INTO promo_codes (id, code, code_normalized, coupon_id, percent_off) VALUES ('promo_1', 'TEN', 'TEN', 'coupon_1', 10)").run();
  for (let i = 1; i <= orders; i += 1) {
    db.prepare(`INSERT INTO orders (id, order_ref, user_id, status, currency, subtotal_cents, discount_cents, total_cents, promo_code, items_json, payment_intent_id)
      VALUES (?, ?, 2, 'pending', 'usd', 3000, 300, 2700, 'TEN', '[]', ?)`).run(`ord_${i}`, `MRD-${i}`, `pi_${i}`);
  }
  const receipt = (ref = 'MRD-1') => ({ ...(db.prepare("SELECT state, attempts FROM order_effects WHERE order_ref = ? AND effect = 'receipt_email'").get(ref) as any) });
  const aged = (minutes: number) => db.prepare("UPDATE order_effects SET updated_at = datetime('now', ?)").run(`-${minutes} minutes`);
  return { db, env, receipt, aged, redeemed: () => (db.prepare("SELECT times_redeemed AS n FROM promo_codes WHERE id = 'promo_1'").get() as any).n };
}

test('the rest doubles after each run, so eight runs span most of a day and an outage of hours does not use them up', async () => {
  const f = await fixture(); mailUp = false;
  await fulfilOrder(f.env, 'MRD-1');
  const rests: number[] = [];
  for (let run = 1; run < EFFECT_RETRY.maxAttempts; run += 1) {
    assert.equal(f.receipt().attempts, run);
    const rest = EFFECT_RETRY.restMinutes * 2 ** (run - 1);
    f.aged(rest - 1);
    assert.equal((await retryMissingOrderEffects(f.env, EFFECT_RETRY.tick)).tried, 0, `after run ${run} it rests ${rest} minutes`);
    f.aged(rest + 1);
    assert.deepEqual(await retryMissingOrderEffects(f.env, EFFECT_RETRY.tick), { tried: 1, complete: 0, partial: ['MRD-1'] });
    rests.push(rest);
  }
  assert.equal(rests.reduce((a, b) => a + b, 0), 1270);
  f.aged(60 * 24 * 30);
  assert.equal((await retryMissingOrderEffects(f.env, EFFECT_RETRY.tick)).tried, 0, 'past the cap it is left for a person');
  assert.equal(f.redeemed(), 1, 'the settled effects never ran again');
});

test('an effect a crash left before its first run waits one rest, not longer', async () => {
  const f = await fixture();
  await fulfilOrder(f.env, 'MRD-1');
  f.db.exec("UPDATE order_effects SET state = 'pending', attempts = 0 WHERE effect = 'invoice_number'");
  f.aged(EFFECT_RETRY.restMinutes + 1);
  assert.deepEqual(await retryMissingOrderEffects(f.env, EFFECT_RETRY.tick), { tried: 1, complete: 1, partial: [] });
  assert.equal(accepted, 1);
});

test('a tick takes a few orders and one that breaks does not stop the rest', async () => {
  const f = await fixture(EFFECT_RETRY.tick + 2); mailUp = false;
  for (let i = 1; i <= EFFECT_RETRY.tick + 2; i += 1) await fulfilOrder(f.env, `MRD-${i}`);
  f.aged(EFFECT_RETRY.restMinutes + 1);
  mailUp = true;
  const inner = f.env.DB;
  let broke = 0;
  f.env.DB = { ...inner, prepare: (sql: string) => {
    if (broke === 0 && /SELECT \* FROM orders WHERE order_ref/.test(sql)) { broke += 1; throw new Error('D1_ERROR: injected'); }
    return inner.prepare(sql);
  } };
  const r = await retryMissingOrderEffects(f.env, EFFECT_RETRY.tick);
  assert.deepEqual([broke, r.tried, r.complete, r.partial.length], [1, EFFECT_RETRY.tick, EFFECT_RETRY.tick - 1, 1]);
  assert.equal(accepted, EFFECT_RETRY.tick - 1);
});

test('a tick beside a confirm call sends one receipt', async () => {
  const f = await fixture(); mailUp = false;
  await fulfilOrder(f.env, 'MRD-1');
  f.aged(EFFECT_RETRY.restMinutes + 1); mailUp = true;
  // While the tick's send is in flight, the buyer's confirm runs the whole fulfilment.
  inFlight = async () => { await fulfilOrder(f.env, 'MRD-1'); };
  await retryMissingOrderEffects(f.env, EFFECT_RETRY.tick);
  assert.equal(accepted, 1);
  assert.equal(f.receipt().state, 'done');
  assert.equal(f.redeemed(), 1);
});

test('scheduled() runs it every five minutes on every deployment, and a failure is a named sub-task', () => {
  const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  const at = src.indexOf('retryMissingOrderEffects(env, EFFECT_RETRY.tick)');
  assert.ok(at > src.indexOf('async scheduled('), 'scheduled() calls the retry');
  const gate = src.slice(src.lastIndexOf('        if (', at), src.indexOf("taskFailed('order effect retry'", at));
  assert.match(gate, /^ {8}if \(now\.getUTCMinutes\(\) % 5 === 3\) \{\n {10}try \{/);
  assert.ok(gate.length < 700, 'the failure belongs to this call');
  assert.match(gate, /partial=\$\{r\.partial\.length\}/, 'counts, never order references');
});
