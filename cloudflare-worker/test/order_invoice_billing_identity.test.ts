/**
 * D10438 (#10438) — an order's invoice names the buyer as they were at
 * purchase. The real /api/orders/intent route and the real invoice and receipt
 * run over the full migrated schema in local SQLite; Stripe and Gmail are
 * stubbed at fetch and nothing else is reachable. Run:
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/order_invoice_billing_identity.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import orders from '../src/routes/orders.ts';
import {
  BILLING_TEXT_MAX, cleanBillingText, ensureOrdersSchema, fulfilOrder, getOrderForUser, listOrdersForUser, orderInvoiceInput, renderOrderInvoicePdf, upsertPendingOrder,
} from '../src/services/orders.ts';
import { pdfText } from './_pdf_text.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';

const JWT_SECRET = 'd10438-unit-test-jwt-secret-0123456789-abcdef';
const BUYER = 20;
const real = { fetch: globalThis.fetch, warn: console.warn, error: console.error, log: console.log };
let mails: string[] = [];
let intents: string[] = [];
let refuseMail = false;
let logged: string[] = [];
const decode = (raw: string) => {
  const mime = Buffer.from(raw, 'base64url').toString('utf8');
  // The parts are base64 or plain; reading both ways finds the greeting either way.
  return mime + mime.split(/\r?\n\r?\n/).map((part) => Buffer.from(part.split(/\r?\n--/)[0].replace(/\s/g, ''), 'base64').toString('utf8')).join('\n');
};
test.before(() => {
  for (const k of ['warn', 'error', 'log'] as const) console[k] = (...a: unknown[]) => { logged.push(a.map(String).join(' ')); };
  globalThis.fetch = (async (input: any, init: any = {}) => {
    const url = new URL(String(input?.url ?? input));
    const json = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s });
    if (url.hostname === 'api.stripe.com' && url.pathname === '/v1/payment_intents') {
      intents.push(String(init.body));
      return json({ id: 'pi_cart', client_secret: 'pi_cart_secret_fixture', status: 'requires_payment_method' });
    }
    if (url.hostname === 'api.stripe.com') return json({ id: 'cus_fixture', times_redeemed: 0 });
    if (url.hostname === 'oauth2.googleapis.com') return json({ access_token: 'stub' });
    if (url.hostname === 'gmail.googleapis.com') {
      if (refuseMail) return json({ error: 'unavailable' }, 503);
      mails.push(decode(String(JSON.parse(String(init.body)).raw)));
      return json({ id: `gm-${mails.length}` });
    }
    return json({}, 599);
  }) as any;
});
test.after(() => { globalThis.fetch = real.fetch; Object.assign(console, { warn: real.warn, error: real.error, log: real.log }); });
test.beforeEach(() => { mails = []; intents = []; logged = []; refuseMail = false; });

const app = new Hono<any>();
app.route('/api/orders', orders);

async function world() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.prepare("INSERT INTO users (id, role, name, email, uid, is_active, email_verified, stripe_customer_id) VALUES (?, 'founder', 'Bea Buyer', 'bea@example.test', 'uid-bea', 1, 1, 'cus_bea')").run(BUYER);
  db.prepare("INSERT INTO user_sessions (user_id, jti, factor, assurance_level, created_at) VALUES (?, 'totp-bea', 'totp', 'totp', datetime('now'))").run(BUYER);
  db.prepare("INSERT INTO stripe_products (id, name, kind, active, metadata_json, prices_json, livemode) VALUES ('prod_report', 'Report', 'alacarte', 1, '{}', ?, 0)")
    .run(JSON.stringify([{ id: 'price_report', unit_amount: 5000, currency: 'usd', interval: null, interval_count: null, nickname: null, type: 'one_time', active: true }]));
  db.prepare("INSERT INTO promo_codes (id, code, code_normalized, coupon_id, percent_off, duration, product_ids_json, active) VALUES ('promo_full', 'FULL', 'FULL', 'cpn', 100, 'once', '[]', 1)").run();
  const env = {
    DB: d1Over(db), ENVIRONMENT: 'test', JWT_SECRET, STRIPE_SECRET_KEY: 'sk_test_sentinel', STRIPE_PUBLISHABLE_KEY: 'pk_test_fixture',
    GMAIL_CLIENT_ID: 'test-client', GMAIL_CLIENT_SECRET: 'not-real', GMAIL_REFRESH_TOKEN: 'not-real',
  } as any;
  await ensureOrdersSchema(env);
  const token = await new SignJWT({ user_id: BUYER, role: 'founder', jti: 'totp-bea' }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const intent = async (extra: Record<string, unknown> = {}) => {
    const res = await app.request('/api/orders/intent', {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: [{ price_id: 'price_report', quantity: 1 }], nonce: 'n1', ...extra }),
    }, env);
    const body: any = await res.json();
    assert.equal(res.status, 200, JSON.stringify(body));
    return body;
  };
  const stored = () => db.prepare('SELECT billing_name, billing_email, billing_company, billing_vat_number FROM orders').all()
    .map((r: any) => [r.billing_name, r.billing_email, r.billing_company, r.billing_vat_number]);
  const rename = () => db.prepare("UPDATE users SET name = 'Renamed Person', email = 'renamed@example.test' WHERE id = ?").run(BUYER);
  return { db, env, intent, stored, rename };
}
const billedTo = async (env: any, ref: string) => (await orderInvoiceInput(env, ref)).billedTo;
const TYPED = { billing_company: 'Fixture GmbH', billing_vat_number: 'DE123456789' };

test('the invoice of a paid order keeps the buyer it was sold to when the account changes', async () => {
  const w = await world();
  const { order_ref } = await w.intent(TYPED);
  await fulfilOrder(w.env, order_ref);
  const lines = ['Billed to: Bea Buyer · bea@example.test', 'Company: Fixture GmbH', 'VAT number: DE123456789'];
  assert.deepEqual(await billedTo(w.env, order_ref), lines);
  w.rename();
  assert.deepEqual(await billedTo(w.env, order_ref), lines);
  const text = await pdfText(await renderOrderInvoicePdf(w.env, order_ref));
  for (const part of ['bea@example.test', 'Fixture GmbH', 'DE123456789']) assert.ok(text.includes(part), part);
  assert.doesNotMatch(text, /Renamed|renamed@/);
});

test('a later intent replaces the identity while the order is pending, and a field left out is cleared', async () => {
  const w = await world();
  const first = await w.intent(TYPED);
  assert.deepEqual(w.stored(), [['Bea Buyer', 'bea@example.test', 'Fixture GmbH', 'DE123456789']]);
  w.rename();
  const second = await w.intent({ billing_company: 'Other SARL', billing_name: 'Bea B. Buyer' });
  assert.equal(second.order_ref, first.order_ref, 'the identity is not part of the order’s signature');
  assert.equal(second.client_secret, first.client_secret);
  assert.equal(intents[1], intents[0], 'Stripe is sent the same request, under the same idempotency key');
  assert.deepEqual(w.stored(), [['Bea B. Buyer', 'renamed@example.test', 'Other SARL', null]]);
});

test('an intent after payment never rewrites the identity, on a charged order or a free one', async () => {
  for (const cart of [{}, { promo_code: 'FULL' }]) {
    const w = await world();
    const { order_ref, free } = await w.intent({ ...TYPED, ...cart });
    assert.equal(free, 'promo_code' in cart);
    if (!free) await fulfilOrder(w.env, order_ref);
    const before = w.stored();
    assert.deepEqual(before, [['Bea Buyer', 'bea@example.test', 'Fixture GmbH', 'DE123456789']]);
    w.rename();
    const again = await w.intent({ ...cart, billing_name: 'Someone Else', billing_company: 'Rewritten Ltd' });
    assert.equal(again.order_ref, order_ref);
    assert.deepEqual(w.stored(), before);
  }
});

test('a free order whose fulfilment failed is still pending, so the retry records who is buying now', async () => {
  const w = await world();
  await w.intent({ ...TYPED, promo_code: 'FULL' });
  w.db.exec("UPDATE orders SET status = 'pending', paid_at = NULL");
  await w.intent({ promo_code: 'FULL', billing_company: 'Other SARL' });
  assert.deepEqual(w.stored(), [['Bea Buyer', 'bea@example.test', 'Other SARL', null]]);
  assert.equal((w.db.prepare('SELECT status FROM orders').get() as any).status, 'paid');
});

test('an order made before the columns existed reads the account; one with a stored buyer never mixes the two', async () => {
  const w = await world();
  const { order_ref } = await w.intent(TYPED);
  w.db.exec("UPDATE orders SET status = 'paid', billing_name = NULL, billing_email = NULL, billing_company = NULL, billing_vat_number = NULL");
  assert.deepEqual(await billedTo(w.env, order_ref), ['Billed to: Bea Buyer · bea@example.test'], 'no company or VAT line when none is stored');
  w.db.exec("UPDATE orders SET billing_email = 'old@example.test'");
  assert.deepEqual(await billedTo(w.env, order_ref), ['Billed to: old@example.test'], 'the account’s name today is not put beside the stored address');
});

test('the receipt greets the buyer on the order, also when a retry sends it after a rename', async () => {
  const w = await world();
  const { order_ref } = await w.intent({ ...TYPED, billing_name: 'Bea At Purchase' });
  refuseMail = true;
  assert.equal((await fulfilOrder(w.env, order_ref))?.fulfilment?.status, 'partial');
  w.rename();
  refuseMail = false;
  assert.equal((await fulfilOrder(w.env, order_ref))?.fulfilment?.status, 'complete');
  assert.equal(mails.length, 1);
  assert.match(mails[0], /Bea At Purchase/);
  assert.doesNotMatch(mails[0], /Renamed Person/);
  assert.match(mails[0], /To: .*renamed@example\.test/, 'and is delivered to the address the member uses now');
});

test('an order placed without a checkout (auto-reload) records the account too', async () => {
  const w = await world();
  await upsertPendingOrder(w.env, {
    id: 'ord_auto', orderRef: 'MRD-AUTO', userId: BUYER, currency: 'usd', subtotal: 1, discountCents: 0, vatCents: 0, total: 1,
    promoCode: null, billingCountry: null, paymentIntentId: 'pi_auto', items: [],
  });
  assert.deepEqual(w.stored(), [['Bea Buyer', 'bea@example.test', null, null]]);
});

test('typed values are one line of plain text, cut to their cap, and anything but text is nothing', async () => {
  assert.equal(cleanBillingText('  Fixture\r\n\tGmbH \u0000 & \u202ECo ', 200), 'Fixture GmbH & Co');
  assert.equal(cleanBillingText('🏢'.repeat(5), 3), '🏢🏢🏢', 'a character is never cut in half');
  for (const v of ['', ' \n ', 7, null, undefined, {}, ['x']]) assert.equal(cleanBillingText(v, 9), null);
  const w = await world();
  await w.intent({ billing_name: 'n'.repeat(999), billing_company: 'c'.repeat(999), billing_vat_number: 'v'.repeat(999) });
  const [[name, , company, vat]] = w.stored();
  assert.deepEqual([name.length, company.length, vat.length], [BILLING_TEXT_MAX.name, BILLING_TEXT_MAX.company, BILLING_TEXT_MAX.vatNumber]);
});

test('the identity stays off Stripe, the logs and the order the API answers', async () => {
  const w = await world();
  const answer = await w.intent(TYPED);
  refuseMail = true;
  const paid = await fulfilOrder(w.env, answer.order_ref);
  const seen = [answer, paid, await getOrderForUser(w.env, answer.order_ref, BUYER), await listOrdersForUser(w.env, BUYER), intents, logged];
  assert.doesNotMatch(JSON.stringify(seen), /Fixture GmbH|DE123456789|bea@example|billing_/i);
});
