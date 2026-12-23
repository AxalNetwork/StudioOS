/**
 * D10430 (#10430) — each secondary effect of a paid cart order (promo record,
 * invoice number, receipt email) has its own record, is run again only while
 * it is missing, and happens once. Local SQLite over the full migrated schema;
 * Gmail is stubbed at fetch and nothing else is reachable. Run:
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/order_effect_receipts_10430.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import {
  EFFECT_RETRY, ensureOrdersSchema, fulfilOrder, getOrderForUser, listOrdersForUser, orderFulfilment, retryMissingOrderEffects,
} from '../src/services/orders.ts';

type Step = 'accept' | 'refuse' | 'accept_then_timeout';
let mailPlan: Step[] = [];
let accepted = 0;
let sentBody = '';
let hold: { arrived: () => void; until: Promise<void> } | null = null;
const realFetch = globalThis.fetch;
const realWarn = console.warn;
const realError = console.error;
test.before(() => {
  console.warn = () => {};
  console.error = () => {};
  globalThis.fetch = (async (input: any, init?: any) => {
    const host = new URL(String(input?.url ?? input)).hostname;
    if (host === 'oauth2.googleapis.com') return new Response(JSON.stringify({ access_token: 'stub' }), { status: 200 });
    if (host !== 'gmail.googleapis.com') return new Response('{}', { status: 500 });
    if (hold) { const h = hold; hold = null; h.arrived(); await h.until; }
    const step = mailPlan.shift() ?? 'accept';
    if (step === 'refuse') return new Response('{"error":"unavailable"}', { status: 503 });
    accepted += 1;
    sentBody = Buffer.from(String(JSON.parse(String(init?.body ?? '{}')).raw), 'base64url').toString('utf8');
    if (step === 'accept_then_timeout') throw new DOMException('timed out', 'TimeoutError');
    return new Response(JSON.stringify({ id: `gm-${accepted}` }), { status: 200 });
  }) as any;
});
test.after(() => { globalThis.fetch = realFetch; console.warn = realWarn; console.error = realError; });
test.beforeEach(() => { mailPlan = []; accepted = 0; sentBody = ''; hold = null; });

const LINES = [{ price_id: 'price_course', product_id: 'prod_course', name: 'Course', kind: 'alacarte', quantity: 1, unit_amount: 3000, line_total: 3000 }];

/** A D1 over `db` where a statement matching `fail.on` throws, alone or in a batch, `fail.times` times. */
function faulty(db: DatabaseSync, fail: { on: RegExp | null; times: number }) {
  const base = d1Over(db) as any;
  const trip = (sql: string) => {
    if (fail.on?.test(sql) && fail.times > 0) { fail.times -= 1; throw new Error('D1_ERROR: injected'); }
  };
  const wrap = (sql: string, inner: any): any => ({
    ...inner,
    bind: (...a: any[]) => wrap(sql, inner.bind(...a)),
    run: async () => { trip(sql); return inner.run(); },
    runSync: () => { trip(sql); return inner.runSync(); },
    all: async () => { trip(sql); return inner.all(); },
  });
  return { ...base, prepare: (sql: string) => wrap(sql, base.prepare(sql)) };
}

async function fixture({ promo = true, email = 'buyer@example.invalid', status = 'pending' } = {}) {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  const fail = { on: null as RegExp | null, times: 0 };
  const env: any = {
    DB: faulty(db, fail), ENVIRONMENT: 'test',
    GMAIL_CLIENT_ID: 'test-client', GMAIL_CLIENT_SECRET: 'not-real', GMAIL_REFRESH_TOKEN: 'not-real',
  };
  db.prepare("INSERT INTO users (id, role, name, email, is_active) VALUES (2, 'founder', 'Buyer', ?, 1)").run(email);
  await ensureOrdersSchema(env);
  if (promo) {
    db.prepare("INSERT INTO promo_codes (id, code, code_normalized, coupon_id, percent_off) VALUES ('promo_1', 'TEN', 'TEN', 'coupon_1', 10)").run();
  }
  db.prepare(`INSERT INTO orders (id, order_ref, user_id, status, currency, subtotal_cents, discount_cents, total_cents, promo_code, items_json, payment_intent_id, paid_at)
    VALUES ('ord_1', 'MRD-1', 2, ?, 'usd', 3000, 300, 2700, ?, ?, 'pi_1', ?)`)
    .run(status, promo ? 'TEN' : null, JSON.stringify(LINES), status === 'paid' ? '2026-01-05 10:00:00' : null);
  const one = (sql: string) => Object.values(db.prepare(sql).get() as any)[0];
  return {
    db, env, fail,
    grants: () => one("SELECT COUNT(*) FROM user_products WHERE order_ref = 'MRD-1'"),
    redemptions: () => one('SELECT COUNT(*) FROM promo_redemptions'),
    redeemed: () => one("SELECT times_redeemed FROM promo_codes WHERE id = 'promo_1'"),
    invoice: () => one("SELECT invoice_number FROM orders WHERE order_ref = 'MRD-1'"),
    state: (effect: string) => (db.prepare("SELECT state, attempts, reason FROM order_effects WHERE order_ref = 'MRD-1' AND effect = ?").get(effect) as any),
    rest: () => db.exec("UPDATE order_effects SET updated_at = datetime('now', '-1 day')"),
  };
}

const settledOnce = (f: Awaited<ReturnType<typeof fixture>>) => {
  assert.equal(f.grants(), 1);
  assert.equal(f.redemptions(), 1);
  assert.equal(f.redeemed(), 1);
  assert.equal(f.invoice(), 'MRD-1');
  assert.equal(accepted, 1);
};

test('an order that succeeds first time is complete, and a redelivery repeats nothing', async () => {
  const f = await fixture();
  const first = await fulfilOrder(f.env, 'MRD-1');
  assert.equal(first?.status, 'paid');
  assert.deepEqual(first?.fulfilment, {
    status: 'complete', missing: [],
    effects: [{ effect: 'promo_redemption', state: 'done' }, { effect: 'invoice_number', state: 'done' }, { effect: 'receipt_email', state: 'done' }],
  });
  await fulfilOrder(f.env, 'MRD-1');
  settledOnce(f);
  assert.equal(f.state('receipt_email').attempts, 1);
});

test('a refused receipt reads partial, naming it, and the next delivery sends exactly one', async () => {
  const f = await fixture();
  mailPlan = ['refuse', 'refuse']; // the sender tries a refusal twice in one call
  const first = await fulfilOrder(f.env, 'MRD-1');
  assert.equal(first?.status, 'paid');
  assert.equal(first?.fulfilment?.status, 'partial');
  assert.deepEqual(first?.fulfilment?.missing, ['receipt_email']);
  assert.equal(f.state('receipt_email').state, 'failed');
  assert.equal(f.grants(), 1);
  assert.equal(accepted, 0);
  assert.deepEqual((await getOrderForUser(f.env, 'MRD-1', 2))?.fulfilment?.missing, ['receipt_email']);
  assert.deepEqual((await listOrdersForUser(f.env, 2))[0].fulfilment?.missing, ['receipt_email']);
  assert.equal((await fulfilOrder(f.env, 'MRD-1'))?.fulfilment?.status, 'complete');
  settledOnce(f);
});

test('a failed invoice stamp reads partial, and only the stamp runs again', async () => {
  const f = await fixture();
  Object.assign(f.fail, { on: /UPDATE orders SET invoice_number/, times: 1 });
  const first = await fulfilOrder(f.env, 'MRD-1');
  assert.deepEqual(first?.fulfilment?.missing, ['invoice_number']);
  assert.equal(f.invoice(), null);
  assert.equal((await fulfilOrder(f.env, 'MRD-1'))?.fulfilment?.status, 'complete');
  settledOnce(f);
  assert.equal(f.state('receipt_email').attempts, 1);
});

for (const [name, on] of [
  ['the redemption row', /INSERT OR IGNORE INTO promo_redemptions/],
  ['the redemption count', /UPDATE promo_codes SET times_redeemed/],
] as const) {
  test(`a failure writing ${name} reads partial, and the retry records one redemption, counted once`, async () => {
    const f = await fixture();
    Object.assign(f.fail, { on, times: 1 });
    assert.deepEqual((await fulfilOrder(f.env, 'MRD-1'))?.fulfilment?.missing, ['promo_redemption']);
    assert.equal(f.redemptions(), 0);
    assert.equal((await fulfilOrder(f.env, 'MRD-1'))?.fulfilment?.status, 'complete');
    settledOnce(f);
  });
}

test('a send that timed out stays partial and unconfirmed, and is never sent again', async () => {
  const f = await fixture();
  mailPlan = ['accept_then_timeout'];
  const first = await fulfilOrder(f.env, 'MRD-1');
  assert.deepEqual(first?.fulfilment?.missing, ['receipt_email']);
  assert.equal(f.state('receipt_email').state, 'unconfirmed');
  f.rest();
  await fulfilOrder(f.env, 'MRD-1');
  assert.deepEqual(await retryMissingOrderEffects(f.env), { tried: 0, complete: 0, partial: [] });
  assert.equal(accepted, 1);
  assert.equal(f.state('receipt_email').attempts, 1);
});

test('a receipt whose record was lost after the send is answered from the ledger, not mailed again', async () => {
  const f = await fixture();
  Object.assign(f.fail, { on: /UPDATE order_effects SET state/, times: 3 });
  assert.equal((await fulfilOrder(f.env, 'MRD-1'))?.fulfilment?.status, 'partial');
  assert.equal(f.state('receipt_email').state, 'pending');
  assert.equal((await fulfilOrder(f.env, 'MRD-1'))?.fulfilment?.status, 'complete');
  settledOnce(f);
});

test('an order with no promo and no email on file is complete, and neither is recorded as done', async () => {
  const f = await fixture({ promo: false, email: '' });
  const order = await fulfilOrder(f.env, 'MRD-1');
  assert.equal(order?.fulfilment?.status, 'complete');
  assert.equal(f.state('promo_redemption').state, 'not_applicable');
  assert.equal(f.state('receipt_email').state, 'not_applicable');
  assert.equal(accepted, 0);
});

test('an order paid before the records existed is not recorded: nothing runs and nobody is mailed', async () => {
  const f = await fixture({ status: 'paid' });
  assert.equal((await fulfilOrder(f.env, 'MRD-1'))?.fulfilment?.status, 'not_recorded');
  assert.equal((await retryMissingOrderEffects(f.env)).tried, 0);
  assert.equal(accepted, 0);
  assert.equal(f.redemptions(), 0);
  assert.equal(f.grants(), 0);
});

test('a failed grant leaves the order pending with no effect records and no email', async () => {
  const f = await fixture();
  Object.assign(f.fail, { on: /INSERT OR IGNORE INTO user_products/, times: 1 });
  await assert.rejects(fulfilOrder(f.env, 'MRD-1'), /injected/);
  assert.equal(f.state('receipt_email'), undefined);
  assert.equal((await getOrderForUser(f.env, 'MRD-1', 2))?.fulfilment, undefined);
  assert.equal(accepted, 0);
});

test('unreadable records are said to be unreadable, never complete', async () => {
  const f = await fixture();
  await fulfilOrder(f.env, 'MRD-1');
  Object.assign(f.fail, { on: /FROM order_effects/, times: 1 });
  assert.equal((await getOrderForUser(f.env, 'MRD-1', 2))?.fulfilment?.status, 'unreadable');
});

test('an effect with no row beside recorded ones is missing', () => {
  assert.deepEqual(orderFulfilment([{ effect: 'invoice_number', state: 'done' }, { effect: 'receipt_email', state: 'done' }]).missing, ['promo_redemption']);
});

test('the retry finishes a rested order, waits for a fresh one, and stops at the attempt cap', async () => {
  const f = await fixture();
  mailPlan = ['refuse', 'refuse'];
  await fulfilOrder(f.env, 'MRD-1');
  assert.equal((await retryMissingOrderEffects(f.env)).tried, 0, 'just tried: it rests first');
  mailPlan = Array(100).fill('refuse');
  for (let i = 0; i < EFFECT_RETRY.maxAttempts + 3; i += 1) { f.rest(); await retryMissingOrderEffects(f.env); }
  assert.equal(f.state('receipt_email').attempts, EFFECT_RETRY.maxAttempts);
  assert.equal((await getOrderForUser(f.env, 'MRD-1', 2))?.fulfilment?.status, 'partial');
  mailPlan = [];
  f.db.exec("UPDATE order_effects SET attempts = 1");
  f.rest();
  assert.deepEqual(await retryMissingOrderEffects(f.env), { tried: 1, complete: 1, partial: [] });
  settledOnce(f);
});

test('the retry takes at most one batch of orders', async () => {
  const f = await fixture();
  for (let i = 2; i <= EFFECT_RETRY.batch + 5; i += 1) {
    f.db.prepare(`INSERT INTO orders (id, order_ref, user_id, status, items_json) VALUES (?, ?, 2, 'paid', '[]')`).run(`ord_${i}`, `MRD-${i}`);
    f.db.prepare("INSERT INTO order_effects (order_ref, effect) VALUES (?, 'invoice_number')").run(`MRD-${i}`);
  }
  f.rest();
  assert.equal((await retryMissingOrderEffects(f.env, 1000)).tried, EFFECT_RETRY.batch);
});

test('a receipt sent on a later day carries the day the order was paid', async () => {
  const f = await fixture();
  mailPlan = ['refuse', 'refuse'];
  await fulfilOrder(f.env, 'MRD-1');
  f.db.exec("UPDATE orders SET paid_at = '2026-01-05 10:00:00' WHERE order_ref = 'MRD-1'");
  await fulfilOrder(f.env, 'MRD-1');
  const text = [...sentBody.matchAll(/Content-Transfer-Encoding: base64\r?\n\r?\n([A-Za-z0-9+/=\r\n]+)/g)]
    .map((m) => Buffer.from(m[1].replace(/\s+/g, ''), 'base64').toString('utf8')).join('\n');
  assert.match(text, /Jan(uary)? 5, 2026|5 Jan(uary)? 2026|2026-01-05/);
});

const RECEIPT_WRITE = /UPDATE order_effects SET state/;

/** Two calls for one order: the second runs to its end while the first one's email is still being sent. */
async function overlap(f: Awaited<ReturnType<typeof fixture>>, whileSending: () => void) {
  let release = () => {};
  const arrived = new Promise<void>((resolve) => {
    hold = { arrived: resolve, until: new Promise<void>((r) => { release = r; }) };
  });
  const first = fulfilOrder(f.env, 'MRD-1');
  await arrived;
  await fulfilOrder(f.env, 'MRD-1');
  whileSending();
  release();
  await first;
}

test('a call that finds the receipt still being sent leaves its record open, and a refused send is then retried once', async () => {
  const f = await fixture();
  mailPlan = Array(3).fill('refuse');
  await overlap(f, () => assert.equal(f.state('receipt_email').state, 'pending'));
  assert.equal(f.state('receipt_email').state, 'failed');
  assert.equal(accepted, 0);
  mailPlan = [];
  assert.equal((await fulfilOrder(f.env, 'MRD-1'))?.fulfilment?.status, 'complete');
  settledOnce(f);
});

test('an accepted send whose record was lost during an overlap is finished from the ledger, with no second email', async () => {
  const f = await fixture();
  await overlap(f, () => { f.fail.on = RECEIPT_WRITE; f.fail.times = 1; });
  assert.equal(f.fail.times, 0, 'the first call must have lost its record');
  assert.equal(f.state('receipt_email').state, 'pending');
  assert.equal((await fulfilOrder(f.env, 'MRD-1'))?.fulfilment?.status, 'complete');
  settledOnce(f);
});

test('a real timeout whose record was lost still settles as unconfirmed, and is not sent again', async () => {
  const f = await fixture({ promo: false });
  mailPlan = ['accept_then_timeout'];
  await overlap(f, () => { f.fail.on = RECEIPT_WRITE; f.fail.times = 1; });
  assert.equal(f.state('receipt_email').state, 'pending');
  await fulfilOrder(f.env, 'MRD-1');
  assert.equal(f.state('receipt_email').state, 'unconfirmed');
  await fulfilOrder(f.env, 'MRD-1');
  assert.equal(accepted, 1);
});
