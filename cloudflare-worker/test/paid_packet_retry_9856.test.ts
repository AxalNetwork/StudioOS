/**
 * #9856: a paid incorporation whose packet job could not be queued is queued
 * by Stripe's retry, and the retry starts one filing and moves no money again.
 *
 * Signed events go through the real webhook route over the full migrated
 * schema in node:sqlite. The queue is a stub. Any network call
 * (Stripe, a filing provider) is recorded and fails the file.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/paid_packet_retry_9856.test.ts
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import billing from '../src/routes/billing.ts';
import { handleJob } from '../src/services/queueWorker.ts';

// The webhook refuses a signature more than 300 seconds from its own clock, so both read one held instant.
const NOW = Date.UTC(2026, 11, 23, 12);
mock.timers.enable({ apis: ['Date'], now: NOW });

const SIGNING = 'whsec_fixture9856';
const ORDER = 7;
const KEY = `incorp_packet:${ORDER}`;

function world(row: { session?: string; intent?: string }) {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.prepare("INSERT INTO users (id, role, name, email, is_active) VALUES (5, 'founder', 'F', 'f@example.test', 1)").run();
  db.prepare(`INSERT INTO incorporations (id, user_id, project_id, jurisdiction_id, company_name, amount_cents, currency, stripe_session_id, stripe_payment_intent, status)
    VALUES (?, 5, 1, 'us_de_ccorp', 'Example, Inc.', 50000, 'usd', ?, ?, 'pending_payment')`).run(ORDER, row.session ?? null, row.intent ?? null);
  const sent: any[] = [];
  const queue = { failures: 0 };
  const env: any = {
    DB: d1Over(db), ENVIRONMENT: 'test', USE_CF_QUEUE: 'true',
    STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: SIGNING,
    JOB_QUEUE: { async send(m: any) { if (queue.failures > 0) { queue.failures -= 1; throw new Error('injected queue failure'); } sent.push(m); } },
  };
  const app = new Hono();
  app.route('/api/billing', billing as any);
  const packets = () => sent.filter((m) => m.job_type === 'incorporation_packet_start');
  return {
    db, sent, queue, packets,
    order: () => db.prepare('SELECT status, stripe_payment_intent, amount_cents, paid_at FROM incorporations WHERE id = ?').get(ORDER) as any,
    count: (sql: string) => Number((db.prepare(sql).get() as any).n),
    async deliver(event: any) {
      const raw = JSON.stringify(event);
      const at = String(NOW / 1000);
      const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(SIGNING), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${at}.${raw}`));
      const v1 = Buffer.from(mac).toString('hex');
      return app.request('/api/billing/stripe/webhook', {
        method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': `t=${at},v1=${v1}` }, body: raw,
      }, env);
    },
    async runPackets() {
      for (const m of packets()) await handleJob(env, { id: 0, attempts: 1, max_retries: 3, ...m, payload: JSON.stringify(m.payload) } as any);
    },
  };
}

const intentEvent = (id: string, pi = 'pi_a') => ({
  id, type: 'payment_intent.succeeded', livemode: false,
  data: { object: { id: pi, object: 'payment_intent', status: 'succeeded', amount: 50000, amount_received: 50000, currency: 'usd', metadata: { kind: 'incorporation', incorporation_id: String(ORDER) } } },
});
const checkoutEvent = (id: string, session = 'cs_a', pi = 'pi_a') => ({
  id, type: 'checkout.session.completed', livemode: false,
  data: { object: { id: session, object: 'checkout.session', mode: 'payment', payment_status: 'paid', amount_total: 50000, currency: 'usd', payment_intent: pi, metadata: { kind: 'incorporation', incorporation_id: String(ORDER) } } },
});

const PATHS = [
  { name: 'embedded payment', row: { intent: 'pi_a' }, event: intentEvent, other: (id: string) => intentEvent(id, 'pi_other') },
  { name: 'Checkout', row: { session: 'cs_a' }, event: checkoutEvent, other: (id: string) => checkoutEvent(id, 'cs_other', 'pi_other') },
];

const network: string[] = [];
globalThis.fetch = (async (u: any) => { network.push(String(u)); throw new Error('no network in this test'); }) as any;
test.after(() => assert.deepEqual(network, [], 'no delivery or job may call Stripe or a filing provider'));

for (const p of PATHS) {
  test(`${p.name}: the retry queues the packet the first delivery could not`, async () => {
    const w = world(p.row);
    w.queue.failures = 1;
    assert.equal((await w.deliver(p.event('evt_1'))).status, 503);
    assert.equal(w.order().status, 'paid');
    assert.equal(w.packets().length, 0);
    const paid = w.order();

    assert.equal((await w.deliver(p.event('evt_1'))).status, 200);
    assert.deepEqual(w.packets().map((m) => m.idempotency_key), [KEY]);
    assert.deepEqual(w.order(), paid, 'the retry must not write the payment again');

    // The same event again is refused by the webhook ledger.
    assert.equal((await w.deliver(p.event('evt_1'))).status, 200);
    assert.equal(w.packets().length, 1);
  });

  test(`${p.name}: duplicate messages start one filing, and nothing is queued after it starts`, async () => {
    const w = world(p.row);
    assert.equal((await w.deliver(p.event('evt_1'))).status, 200);
    // A second event for the same payment, before the job has run.
    assert.equal((await w.deliver(p.event('evt_2'))).status, 200);
    assert.deepEqual(w.packets().map((m) => m.idempotency_key), [KEY, KEY]);
    await w.runPackets();
    assert.equal(w.order().status, 'packet_processing');
    assert.equal(w.count('SELECT COUNT(*) AS n FROM formation_cases'), 1);
    assert.equal(w.count("SELECT COUNT(*) AS n FROM formation_case_events WHERE to_stage = 'preparing'"), 1);

    assert.equal((await w.deliver(p.event('evt_3'))).status, 200);
    assert.equal(w.packets().length, 2);

    // A copy of the job that arrives after the case has moved on must not take it back to `preparing`.
    w.db.exec("UPDATE formation_cases SET stage = 'ready_to_file'; UPDATE incorporations SET status = 'packet_ready'");
    await w.runPackets();
    assert.equal(w.order().status, 'packet_ready');
    assert.equal(w.count("SELECT COUNT(*) AS n FROM formation_case_events WHERE to_stage = 'preparing'"), 1);
  });

  test(`${p.name}: another payment never advances a paid order`, async () => {
    const w = world(p.row);
    w.queue.failures = 1;
    assert.equal((await w.deliver(p.event('evt_1'))).status, 503);
    const paid = w.order();
    assert.equal((await w.deliver(p.other('evt_other'))).status, 200);
    assert.equal(w.packets().length, 0);
    assert.deepEqual(w.order(), paid);
  });
}
