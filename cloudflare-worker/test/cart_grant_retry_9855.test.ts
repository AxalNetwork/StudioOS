/**
 * #9855 — a paid cart order whose grant fails once is granted on the retry.
 * A reconstruction from main (the original local commit is lost; the owner
 * authorised the rebuild on 2026-12-10). Local SQLite over the full migrated
 * schema; outbound fetch answers 500, so no provider is reached. Run:
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/cart_grant_retry_9855.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { ensureOrdersSchema, fulfilOrder } from '../src/services/orders.ts';

/** A D1 over `db` whose first statement matching `pattern` throws, whether it runs alone or in a batch. */
function failingOnce(db: DatabaseSync, pattern: RegExp) {
  const base = d1Over(db) as any;
  let armed = true;
  const trip = () => {
    if (armed) {
      armed = false;
      throw new Error('D1_ERROR: injected');
    }
  };
  return {
    ...base,
    prepare(sql: string) {
      const st = base.prepare(sql);
      if (!pattern.test(sql)) return st;
      const wrap = (inner: any): any => ({
        ...inner,
        bind: (...a: any[]) => wrap(inner.bind(...a)),
        run: async () => { trip(); return inner.run(); },
        runSync: () => { trip(); return inner.runSync(); },
      });
      return wrap(st);
    },
  };
}

const LINES = [
  { price_id: 'price_course', product_id: 'prod_course', name: 'Course', kind: 'alacarte', quantity: 1, unit_amount: 3000, line_total: 3000 },
  { price_id: 'price_licence', product_id: 'prod_licence', name: 'Licence', kind: 'alacarte', quantity: 2, unit_amount: 1000, line_total: 2000 },
];

async function fixture(failGrant: boolean) {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.prepare("INSERT INTO users (id, role, name, email, is_active) VALUES (2, 'founder', 'Buyer', 'buyer@example.invalid', 1)").run();
  const env: any = { DB: failGrant ? failingOnce(db, /INSERT OR IGNORE INTO user_products/) : d1Over(db), ENVIRONMENT: 'test' };
  await ensureOrdersSchema(env);
  db.prepare(`INSERT INTO orders (id, order_ref, user_id, status, currency, subtotal_cents, vat_cents, total_cents, items_json, payment_intent_id)
    VALUES ('ord_1', 'MRD-1', 2, 'pending', 'usd', 5000, 0, 5000, ?, 'pi_1')`).run(JSON.stringify(LINES));
  const status = () => (db.prepare("SELECT status FROM orders WHERE order_ref = 'MRD-1'").get() as any).status;
  const grants = () =>
    (db.prepare("SELECT price_id, quantity FROM user_products WHERE order_ref = 'MRD-1' ORDER BY price_id").all() as any[])
      .map((r) => [r.price_id, Number(r.quantity)]);
  return { db, env, status, grants };
}

async function offline<T>(fn: () => Promise<T>): Promise<T> {
  const before = globalThis.fetch;
  globalThis.fetch = (async () => new Response('{}', { status: 500 })) as any;
  try {
    return await fn();
  } finally {
    globalThis.fetch = before;
  }
}

test('#9855: a grant that fails leaves the order pending, and the retry grants every line once', async () => {
  const f = await fixture(true);
  await offline(async () => {
    // First delivery of payment_intent.succeeded: the grant throws, the webhook answers 503.
    await assert.rejects(fulfilOrder(f.env, 'MRD-1'), /injected/);
    assert.equal(f.status(), 'pending', 'the status rolled back with the failed grant');
    assert.deepEqual(f.grants(), [], 'nothing granted');
    // Stripe's retry, then two more deliveries (webhook again and /confirm).
    const paid = await fulfilOrder(f.env, 'MRD-1');
    assert.equal(paid?.status, 'paid');
    await fulfilOrder(f.env, 'MRD-1');
    await fulfilOrder(f.env, 'MRD-1');
  });
  assert.equal(f.status(), 'paid');
  assert.deepEqual(f.grants(), [['price_course', 1], ['price_licence', 2]], 'each line granted once, with its quantity');
});

test('#9855: an order that succeeds first time is granted once, and redeliveries change nothing', async () => {
  const f = await fixture(false);
  await offline(async () => {
    await fulfilOrder(f.env, 'MRD-1');
    assert.deepEqual(f.grants(), [['price_course', 1], ['price_licence', 2]]);
    const paidAt = (f.db.prepare("SELECT paid_at FROM orders WHERE order_ref = 'MRD-1'").get() as any).paid_at;
    await fulfilOrder(f.env, 'MRD-1');
    assert.equal((f.db.prepare("SELECT paid_at FROM orders WHERE order_ref = 'MRD-1'").get() as any).paid_at, paidAt);
  });
  assert.deepEqual(f.grants(), [['price_course', 1], ['price_licence', 2]]);
});

test('#9855: a redelivery for an order already paid grants nothing again, even a row removed since', async () => {
  const f = await fixture(false);
  await offline(async () => {
    await fulfilOrder(f.env, 'MRD-1');
    f.db.prepare("DELETE FROM user_products WHERE price_id = 'price_licence'").run();
    await fulfilOrder(f.env, 'MRD-1');
  });
  assert.deepEqual(f.grants(), [['price_course', 1]], 'a paid order runs no grant batch');
});
