/**
 * #10899: the payout request and the Stripe mirror's sweep past D1's 100 parameters.
 * Both write, and neither was run past the limit end to end. The D1 here refuses a
 * statement that binds more than 100, as D1 does.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/bound_money_paths_10899.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { Hono } from 'hono';

import network from '../src/routes/network.ts';
import { syncCatalog } from '../src/services/catalog.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { withBoundLimit } from './_d1_bound_limit.mjs';
import { loadSchema } from './_schema_once.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const ME = 20, OTHER = 21, MANY = 250;
const open = () => {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  loadSchema(db);
  return db;
};
const app = new Hono<any>();
app.route('/', network);

async function call(db: any, path: string, body?: unknown, DB: any = withBoundLimit(d1Over(db))) {
  const token = await new SignJWT({ user_id: ME, role: 'partner' }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const res = await app.request(path, { method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } }, { JWT_SECRET, ENVIRONMENT: 'development', DB } as any);
  return { status: res.status, body: await res.json() as any };
}

function earnings() {
  const db = open();
  for (const id of [ME, OTHER]) db.prepare("INSERT INTO users (id, uid, role, name, email) VALUES (?, ?, 'partner', ?, ?)").run(id, `u${id}`, `P${id}`, `p${id}@example.invalid`);
  const add = db.prepare("INSERT INTO commissions (user_id, amount_cents, currency, source_type, source_id, status, created_at) VALUES (?, 100, ?, 'test', ?, 'accrued', '2026-09-01 10:00:00')");
  for (let i = 0; i < MANY; i++) { add.run(ME, 'USD', `m${i}`); if (i < 5) { add.run(OTHER, 'USD', `o${i}`); add.run(ME, 'EUR', `e${i}`); } }
  return db;
}
const count = (db: any, where: string) => Number(db.prepare(`SELECT COUNT(*) AS n FROM commissions WHERE ${where}`).get().n);
const ask = { amount_cents: MANY * 100, payout_method: 'wire', currency: 'USD' };

test('a payout of 250 commissions claims and links exactly those, and no other member’s or currency’s', async () => {
  const db = earnings();
  const r = await call(db, '/payout/request', ask);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.commission_ids.length, MANY);
  assert.equal(count(db, `user_id = ${ME} AND currency = 'USD' AND status = 'paid'`), MANY);
  assert.equal(count(db, "status = 'accrued'"), 10);
  assert.equal(count(db, `id IN (SELECT commission_id FROM payout_commissions WHERE payout_id = ${r.body.id})`), MANY);
  const mine = await call(db, '/payouts/me');
  assert.deepEqual(mine.body[0].commission_ids, r.body.commission_ids);
});

test('a 250-commission payout that lost one of them to another request writes nothing', async () => {
  const db = earnings();
  const d1: any = withBoundLimit(d1Over(db));
  const batch = d1.batch.bind(d1);
  d1.batch = async (statements: any[]) => {
    db.prepare("UPDATE commissions SET status = 'paid' WHERE id = (SELECT MAX(id) FROM commissions WHERE user_id = ? AND currency = 'USD')").run(ME);
    return batch(statements);
  };
  const r = await call(db, '/payout/request', ask, d1);
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(Number((db.prepare('SELECT COUNT(*) AS n FROM payouts').get() as any).n), 0);
  assert.equal(count(db, `user_id = ${ME} AND currency = 'USD' AND status = 'accrued'`), MANY - 1);
});

test('150 payouts each list their own commission', async () => {
  const db = earnings();
  for (let i = 1; i <= 150; i++) {
    db.prepare("INSERT INTO payouts (id, uid, user_id, amount_cents, currency, status, payout_method) VALUES (?, ?, ?, 100, 'USD', 'requested', 'wire')").run(i, `po${i}`, ME);
    db.prepare('INSERT INTO payout_commissions (payout_id, commission_id) VALUES (?, ?)').run(i, 1000 + i);
  }
  const r = await call(db, '/payouts/me');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.length, 150);
  for (const p of r.body) assert.deepEqual(p.commission_ids, [1000 + p.id]);
});

test('a sync of 150 Stripe products removes only the one Stripe no longer has', async (t) => {
  const db = open();
  db.prepare("INSERT INTO stripe_products (id, name, active, livemode) VALUES ('prod_gone', 'Gone', 1, 0)").run();
  const products = Array.from({ length: 150 }, (_, i) => ({ id: `prod_${i}`, name: `Product ${i}`, active: true, livemode: false, metadata: {} }));
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = (async (url: any) => new Response(JSON.stringify({ object: 'list', has_more: false, data: String(url).includes('/products') ? products : [] }), { headers: { 'content-type': 'application/json' } })) as typeof fetch;
  const kv = new Map<string, string>();
  const KV = { get: async (k: string) => kv.get(k) ?? null, put: async (k: string, v: string) => { kv.set(k, v); }, delete: async (k: string) => { kv.delete(k); } };
  const { synced } = await syncCatalog({ DB: withBoundLimit(d1Over(db)), STRIPE_SECRET_KEY: 'sk_' + 'test_' + 'x'.repeat(24), RATE_LIMITS: KV } as any);
  assert.equal(synced, 150);
  assert.deepEqual(db.prepare("SELECT COUNT(*) AS n, SUM(id = 'prod_gone') AS gone FROM stripe_products").get(), { __proto__: null, n: 150, gone: 0 });
});
