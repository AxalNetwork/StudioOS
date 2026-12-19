/**
 * D9857 (#9857) — a late `customer.subscription.updated` after the
 * subscription was deleted gives nothing back.
 *
 * Stripe does not promise event order. A deletion clears the subscription id
 * from the member's row, so an older `updated` that arrived after it matched
 * the row by customer and wrote the paid tier back. The deletion now records
 * the subscription as ended and a created/updated event for it changes
 * nothing. A new subscription has its own id and is granted as before.
 *
 * Synthetic events through the real webhook route, Stripe stubbed, D1 over
 * node:sqlite.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';

import billing from '../src/routes/billing.ts';
import { recordSubscriptionEnded, hasSubscriptionEnded } from '../src/services/subscriptionEnds.ts';
import { tableFromBaseline } from './_baseline.mjs';
import { d1Over } from './_d1_sqlite.mjs';

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');
const FOUNDER = 61, INVESTOR = 62, COLLEAGUE = 63, PARTNER = 64;

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any) => {
  const url = String(typeof input === 'string' ? input : input?.url);
  if (url.startsWith('https://api.stripe.com/')) return new Response(JSON.stringify({ id: 'obj_1', data: [] }), { status: 200 });
  return new Response('unexpected call in test', { status: 599 });
}) as typeof fetch;
process.on('exit', () => { globalThis.fetch = realFetch; });

const price = (id: string, cents: number, interval: string) => ({
  id, unit_amount: cents, currency: 'usd', interval, interval_count: 1, nickname: null, type: 'recurring', active: true,
});
function database() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  const baseline = read('cloudflare-worker/sql/schema_baseline.sql');
  for (const t of ['users', 'user_sessions', 'activity_logs', 'account_subscriptions', 'super_admins', 'admin_audit_log']) db.exec(tableFromBaseline(baseline, t));
  db.exec(`CREATE TABLE IF NOT EXISTS mi_pro_subscriptions(user_id INTEGER PRIMARY KEY, status TEXT NOT NULL DEFAULT 'free', subscription_id TEXT UNIQUE, plan TEXT, period_end TEXT, stripe_customer_id TEXT, updated_at TEXT);
    CREATE TABLE stripe_products (id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'subscription',
      active INTEGER NOT NULL DEFAULT 1, metadata_json TEXT NOT NULL DEFAULT '{}', prices_json TEXT NOT NULL DEFAULT '[]', synced_at TEXT NOT NULL DEFAULT (datetime('now')), livemode INTEGER);`);
  const product = db.prepare('INSERT INTO stripe_products (id, name, metadata_json, prices_json, livemode) VALUES (?, ?, ?, ?, 0)');
  product.run('prod_growth', 'Founder — Growth', JSON.stringify({ tier: 'growth' }), JSON.stringify([price('price_growth_m', 7900, 'month')]));
  product.run('prod_pro', 'Investor — Professional', JSON.stringify({ investor_tier: 'professional' }), JSON.stringify([price('price_pro_m', 14900, 'month')]));
  product.run('prod_partner', 'Operating Partner', JSON.stringify({ plan_group: 'partner' }), JSON.stringify([price('price_partner_m', 9900, 'month')]));
  product.run('prod_mi', 'Market Intelligence Pro', JSON.stringify({ plan: 'mi_pro' }), JSON.stringify([price('price_mi_y', 29000, 'year')]));
  const u = db.prepare('INSERT INTO users (id, role, name, email, uid, is_active, stripe_customer_id) VALUES (?, ?, ?, ?, ?, 1, ?)');
  u.run(FOUNDER, 'founder', 'Synthetic Founder', 'founder9857@example.test', 'uid-61', 'cus_f9857');
  u.run(INVESTOR, 'investor', 'Synthetic Investor', 'investor9857@example.test', 'uid-62', null);
  u.run(COLLEAGUE, 'investor', 'Synthetic Colleague', 'colleague9857@example.test', 'uid-63', null);
  u.run(PARTNER, 'partner', 'Synthetic Partner', 'partner9857@example.test', 'uid-64', 'cus_p9857');
  db.prepare("UPDATE users SET investor_stripe_customer_id = 'cus_i9857' WHERE id = ?").run(INVESTOR);
  db.prepare('UPDATE users SET investor_seat_primary_user_id = ? WHERE id = ?').run(INVESTOR, COLLEAGUE);
  db.exec(read('cloudflare-worker/sql/migrations/691_stripe_mode_stamps.sql').split('CREATE TABLE IF NOT EXISTS stripe_webhook_events')[1].replace(/^/, 'CREATE TABLE IF NOT EXISTS stripe_webhook_events'));
  db.exec(read('cloudflare-worker/sql/migrations/202611071527_promo_ceiling_reservations.sql'));
  db.exec(read('cloudflare-worker/sql/migrations/202612182126_9857_stripe_subscription_ends.sql'));
  return db;
}
const env = (db: DatabaseSync) => ({ JWT_SECRET: 'unit-test-jwt-secret-0123456789-abcdef', ENVIRONMENT: 'test', STRIPE_SECRET_KEY: 'sk_test_sentinel', DB: d1Over(db) } as any);
const app = (() => { const a = new Hono<any>(); a.route('/api/billing', billing); return a; })();

let seq = 0;
async function hook(db: DatabaseSync, type: string, object: Record<string, unknown>, created = 1_700_000_000 + seq) {
  seq += 1;
  const saved = [console.warn, console.error]; console.warn = () => {}; console.error = () => {};
  try {
    const res = await app.request('/api/billing/stripe/webhook', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: `evt_9857_${seq}`, livemode: false, created, type, data: { object } }),
    }, env(db));
    return res.status;
  } finally { [console.warn, console.error] = saved; }
}
const sub = (id: string, customer: string, status: string, metadata: Record<string, string>, priceId: string, cents = 7900) => ({
  id, object: 'subscription', status, customer, current_period_end: 1_800_000_000, metadata,
  items: { data: [{ quantity: 1, price: { id: priceId, unit_amount: cents, currency: 'usd', recurring: { interval: 'month', interval_count: 1 } } }] },
});
const row = (db: DatabaseSync, id: number) => ({ ...(db.prepare('SELECT * FROM users WHERE id = ?').get(id) as any) });
const founder = (db: DatabaseSync) => { const u = row(db, FOUNDER); return [u.subscription_tier, u.subscription_status, u.stripe_subscription_id]; };
const growth = (id: string, status: string) => sub(id, 'cus_f9857', status, { kind: 'tier', tier: 'growth', user_id: String(FOUNDER) }, 'price_growth_m');

test('the bug: an older updated that arrives after the deletion leaves the founder on free', async () => {
  const db = database();
  assert.equal(await hook(db, 'customer.subscription.updated', growth('sub_A', 'active')), 200);
  assert.deepEqual(founder(db), ['growth', 'active', 'sub_A']);
  assert.equal(await hook(db, 'customer.subscription.deleted', growth('sub_A', 'canceled')), 200);
  assert.deepEqual(founder(db), ['free', 'cancelled', null]);
  // Stripe delivers the older `updated` (still active) after the deletion.
  assert.equal(await hook(db, 'customer.subscription.updated', growth('sub_A', 'active'), 1_600_000_000), 200);
  assert.deepEqual(founder(db), ['free', 'cancelled', null], 'a late update for an ended subscription grants nothing');
  // And a late `created` likewise.
  assert.equal(await hook(db, 'customer.subscription.created', growth('sub_A', 'active'), 1_600_000_000), 200);
  assert.deepEqual(founder(db), ['free', 'cancelled', null]);
});

test('a redelivered deletion is harmless and keeps the first record', async () => {
  const db = database();
  assert.equal(await hook(db, 'customer.subscription.updated', growth('sub_A', 'active')), 200);
  assert.equal(await hook(db, 'customer.subscription.deleted', growth('sub_A', 'canceled')), 200);
  const first = db.prepare('SELECT event_id FROM stripe_subscription_ends WHERE subscription_id = ?').get('sub_A') as any;
  assert.equal(await hook(db, 'customer.subscription.deleted', growth('sub_A', 'canceled')), 200);
  const rows = db.prepare('SELECT event_id FROM stripe_subscription_ends WHERE subscription_id = ?').all('sub_A') as any[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0].event_id, first.event_id);
  assert.deepEqual(founder(db), ['free', 'cancelled', null]);
});

test('a new subscription after the old one ended is granted, and a late event for the old one does not take it over', async () => {
  const db = database();
  assert.equal(await hook(db, 'customer.subscription.updated', growth('sub_A', 'active')), 200);
  assert.equal(await hook(db, 'customer.subscription.deleted', growth('sub_A', 'canceled')), 200);
  assert.equal(await hook(db, 'customer.subscription.updated', growth('sub_B', 'active')), 200);
  assert.deepEqual(founder(db), ['growth', 'active', 'sub_B'], 'a new subscription is never refused');
  // A late `updated` for the ended sub_A, now past_due: sub_B's row stays as it is.
  assert.equal(await hook(db, 'customer.subscription.updated', growth('sub_A', 'past_due'), 1_600_000_000), 200);
  assert.deepEqual(founder(db), ['growth', 'active', 'sub_B']);
  assert.equal(await hook(db, 'customer.subscription.deleted', growth('sub_B', 'canceled')), 200);
  assert.deepEqual(founder(db), ['free', 'cancelled', null]);
});

test('an investor primary and its accepted seat colleague stay on free after a late update', async () => {
  const db = database();
  const inv = (status: string) => sub('sub_I', 'cus_i9857', status, { kind: 'investor', investor_tier: 'professional', user_id: String(INVESTOR) }, 'price_pro_m', 14900);
  const rows = () => { const p = row(db, INVESTOR), s = row(db, COLLEAGUE); return [p.investor_tier, p.investor_stripe_subscription_id, s.investor_tier]; };
  assert.equal(await hook(db, 'customer.subscription.updated', inv('active')), 200);
  assert.deepEqual(rows(), ['professional', 'sub_I', 'professional']);
  assert.equal(await hook(db, 'customer.subscription.deleted', inv('canceled')), 200);
  assert.deepEqual(rows(), ['free', null, 'free']);
  assert.equal(await hook(db, 'customer.subscription.updated', inv('active'), 1_600_000_000), 200);
  assert.deepEqual(rows(), ['free', null, 'free'], 'neither the primary nor the colleague gets the tier back');
});

test('MI Pro and a persona account plan stay cancelled after a late update', async () => {
  const db = database();
  const mi = (status: string) => sub('sub_M', 'cus_f9857', status, { kind: 'mi', plan: 'mi_pro_annual', user_id: String(FOUNDER) }, 'price_mi_y', 29000);
  const miRow = () => ({ ...(db.prepare('SELECT status, subscription_id FROM mi_pro_subscriptions WHERE user_id = ?').get(FOUNDER) as any) });
  assert.equal(await hook(db, 'customer.subscription.updated', mi('active')), 200);
  assert.equal(miRow().status, 'active');
  assert.equal(await hook(db, 'customer.subscription.deleted', mi('canceled')), 200);
  assert.equal(miRow().status, 'cancelled');
  assert.equal(await hook(db, 'customer.subscription.updated', mi('active'), 1_600_000_000), 200);
  assert.equal(miRow().status, 'cancelled', 'MI Pro is not given back');

  const plan = (status: string) => sub('sub_P', 'cus_p9857', status, { kind: 'plan', plan_group: 'partner', user_id: String(PARTNER) }, 'price_partner_m', 9900);
  const planRow = () => ({ ...(db.prepare('SELECT status FROM account_subscriptions WHERE user_id = ?').get(PARTNER) as any) });
  assert.equal(await hook(db, 'customer.subscription.updated', plan('active')), 200);
  assert.equal(planRow().status, 'active');
  assert.equal(await hook(db, 'customer.subscription.deleted', plan('canceled')), 200);
  assert.notEqual(planRow().status, 'active');
  const after = planRow().status;
  assert.equal(await hook(db, 'customer.subscription.updated', plan('active'), 1_600_000_000), 200);
  assert.equal(planRow().status, after, 'the account plan is not given back');
});

test('the service: recorded once, read back, and a missing table is made on first use', async () => {
  const db = new DatabaseSync(':memory:');
  const e = { DB: d1Over(db) } as any;
  assert.equal(await hasSubscriptionEnded(e, 'sub_X'), false);
  await recordSubscriptionEnded(e, 'sub_X', 'evt_1');
  await recordSubscriptionEnded(e, 'sub_X', 'evt_2');
  assert.equal(await hasSubscriptionEnded(e, 'sub_X'), true);
  assert.equal(await hasSubscriptionEnded(e, 'sub_Y'), false);
  assert.deepEqual({ ...(db.prepare('SELECT event_id FROM stripe_subscription_ends').get() as any) }, { event_id: 'evt_1' });
});

test('the migration declares the table with the id as its key', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(read('cloudflare-worker/sql/migrations/202612182126_9857_stripe_subscription_ends.sql'));
  const cols = (db.prepare("PRAGMA table_info('stripe_subscription_ends')").all() as any[]).map((c) => [c.name, c.pk, c.notnull]);
  assert.deepEqual(cols, [['subscription_id', 1, 0], ['ended_at', 0, 1], ['event_id', 0, 0]]);
});
