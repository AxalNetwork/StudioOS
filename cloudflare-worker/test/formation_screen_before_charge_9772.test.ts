/**
 * D9772 (#9772) — a v2 formation case is screened for sanctions before the founder is charged.
 *
 * The real order routes run over node:sqlite with the full migrated schema. Stripe and the public list hosts are
 * answered by a synthetic fetch that records every URL; the sanctions lists come from a synthetic KV. Every
 * principal, name, date and price is synthetic.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/formation_screen_before_charge_9772.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import legal from '../src/routes/legal.ts';
import legalIncorporationQuote from '../src/routes/legal_incorporation_quote.ts';
import formationCases from '../src/routes/formation_cases.ts';
import { recordPaidIncorporationFromPaymentIntent } from '../src/services/incorporations.ts';
import { decideScreening } from '../src/services/formationScreening.ts';
import { HQ_APPROVAL_SOURCES } from '../src/services/hqApprovalSources.ts';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';

const JWT_SECRET = 'unit-test-jwt-secret-9772-screen-before-charge-0123456789';
const FOUNDER = 10, HQ = 99;
const CASE = 'fc_synthetic_9772';
const PERSON = 'Synthetic Listed Person';

const one = (db: DatabaseSync, sql: string, ...a: unknown[]) => { const r = db.prepare(sql).get(...(a as any[])); return r ? { ...(r as any) } : r; };
const n = (db: DatabaseSync, sql: string, ...a: unknown[]) => Number(one(db, sql, ...a).n);

function fixture() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  const u = db.prepare('INSERT INTO users (id, role, name, email, is_active, founder_id) VALUES (?, ?, ?, ?, 1, ?)');
  u.run(FOUNDER, 'founder', 'Synthetic Founder', 'founder@example.invalid', 1001);
  u.run(HQ, 'admin', 'Synthetic HQ Reviewer', 'hq@example.invalid', null);
  db.exec("INSERT INTO projects (id, name, founder_id) VALUES (1, 'Synthetic Venture', 1001)");
  try { db.exec('ALTER TABLE stripe_products ADD COLUMN livemode INTEGER'); } catch { /* already there */ }
  db.prepare("INSERT INTO stripe_products (id, name, kind, active, metadata_json, prices_json, synced_at, livemode) VALUES ('prod_uk', 'Synthetic incorporation UK', 'alacarte', 1, ?, ?, '2026-11-03 09:00:00', 0)")
    .run(JSON.stringify({ jurisdiction_id: 'uk_ltd' }), JSON.stringify([{ id: 'price_prod_uk', product: 'prod_uk', unit_amount: 40000, currency: 'usd', type: 'one_time', interval: null, active: true }]));
  db.exec("DELETE FROM feature_flags WHERE key = 'formation_options'");
  db.exec("INSERT INTO feature_flags (key, scope, scope_id, enabled) VALUES ('formation_options', 'global', '', 1)");
  db.prepare("INSERT INTO formation_cases (id, uid, user_id, intent, project_id, track, stage, form_key, revision, waiting_on) VALUES (7, ?, ?, 'convert_project', 1, 'v2', 'chosen', 'uk_ltd', 3, 'founder')")
    .run(CASE, FOUNDER);
  db.prepare("INSERT INTO formation_case_people (id, case_id, name, nationality, date_of_birth, ownership_bps, is_entity) VALUES (71, 7, ?, 'GB', '1990-01-01', 10000, 0)")
    .run(PERSON);
  return db;
}

/** The synthetic lists, names stored normalised as the loaders store them: `listed` names the case's person with the same date of birth (a `block` match). */
const listsOf = (listed: boolean) => ({
  get: async (key: string) => [{
    source: key.split(':').at(-1), name: listed ? PERSON.toLowerCase() : 'unrelated list subject', aliases: [],
    dob: listed ? '1990-01-01' : null, nationality: null, ref: 'offline',
  }],
});
const noLists = { get: async () => null };
const kv = () => { const m = new Map<string, string>(); return { get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => { m.set(k, v); } }; };
const envOf = (db: DatabaseSync, lists: unknown) =>
  ({ JWT_SECRET, ENVIRONMENT: 'development', STRIPE_SECRET_KEY: 'sk_test_fixture', DB: d1Over(db), RATE_LIMITS: kv(), TOKENS: lists } as any);

const app = new Hono<any>();
app.route('/api/formation/cases', formationCases);
app.route('/api/legal', legalIncorporationQuote);
app.route('/api/legal', legal);
app.onError((err: any, c) => c.json({ detail: String(err?.message || '') }, (AUTH_ERROR_STATUSES[err?.message] || 500) as any));

async function call(env: any, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  headers.Authorization = `Bearer ${await new SignJWT({ user_id: FOUNDER, role: 'founder' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET))}`;
  const res = await app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, env);
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json, text };
}

/**
 * Runs `fn` with a synthetic fetch and the console quiet. Stripe answers 200; any other host (a public sanctions
 * list) answers 503, so a list read that reaches the network fails. Returns the result and the Stripe calls.
 */
async function offline<T>(fn: () => Promise<T>): Promise<{ value: T; stripeCalls: number }> {
  const w = console.warn, e = console.error, l = console.log, f = globalThis.fetch;
  let stripeCalls = 0;
  console.warn = () => {}; console.error = () => {}; console.log = () => {};
  globalThis.fetch = (async (input: any) => {
    const url = String(input?.url ?? input);
    if (new URL(url).origin !== 'https://api.stripe.com') return new Response('unavailable', { status: 503 });
    stripeCalls += 1;
    return new Response(JSON.stringify({ id: `obj_${stripeCalls}`, client_secret: 'pi_secret_synthetic', url: 'https://checkout.stripe.com/c/synthetic', payment_intent: { id: 'pi_synthetic', client_secret: 'pi_secret_synthetic' } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as any;
  try { return { value: await fn(), stripeCalls }; } finally { console.warn = w; console.error = e; console.log = l; globalThis.fetch = f; }
}

const ROUTES = {
  paymentIntent: '/api/legal/incorporation/order',
  checkout: '/api/legal/incorporate/checkout',
} as const;
const order = (env: any, route: keyof typeof ROUTES = 'paymentIntent') =>
  offline(() => call(env, 'POST', ROUTES[route], { case_uid: CASE, company_name: 'Synthetic Ltd' }));

/** chosen → details → quoted. Neither step screens, so the case reaches `quoted` whatever the lists say. */
async function toQuoted(env: any) {
  assert.equal((await call(env, 'POST', `/api/formation/cases/${CASE}/details`, { revision: 3 })).status, 200);
  const q = await offline(() => call(env, 'POST', `/api/legal/incorporation/cases/${CASE}/itemised-quote`));
  assert.equal(q.value.status, 200, q.value.text);
  const r = await call(env, 'POST', `/api/formation/cases/${CASE}/quoted`, { revision: 4, quote_uid: q.value.body.quote_uid });
  assert.equal(r.status, 200, r.text);
}

async function pay(env: any, incId: number) {
  const w = console.error; console.error = () => {};
  try { await recordPaidIncorporationFromPaymentIntent(env, { id: `pi_${incId}`, metadata: { incorporation_id: String(incId) }, amount: 40000, currency: 'usd' }); }
  finally { console.error = w; }
}

const paymentScreenings = (db: DatabaseSync) =>
  db.prepare("SELECT id, severity, decision FROM formation_case_screenings WHERE person_id = 71 AND checkpoint = 'payment' ORDER BY id").all().map((r: any) => ({ ...r }));
const hqInbox = (db: DatabaseSync) => {
  const source = HQ_APPROVAL_SOURCES.find((s) => s.key === 'formation_cases')!;
  return db.prepare(source.rowsSql).all(50).map((r: any) => r.who);
};

// Mutation checked: the screen removed from the order route (the held case is ordered and charged, fails); the
// held result ignored (fails); the `submission` checkpoint screened instead of `payment` (fails).
test('a held party: neither order route calls Stripe or writes an order, the refusal says why, and HQ has the case', async () => {
  for (const route of ['paymentIntent', 'checkout'] as const) {
    const db = fixture();
    const env = envOf(db, listsOf(true));
    await toQuoted(env);
    const r = await order(env, route);
    assert.equal(r.value.status, 409, `${route}: ${r.value.text}`);
    assert.equal(r.value.body?.error, 'formation_review_required', route);
    assert.match(r.value.body?.message, /Nothing was charged/, route);
    assert.equal(r.stripeCalls, 0, `${route}: Stripe is not called`);
    assert.equal(n(db, 'SELECT COUNT(*) AS n FROM incorporations'), 0, `${route}: no order`);
    assert.equal(n(db, 'SELECT COUNT(*) AS n FROM formation_case_orders'), 0, `${route}: nothing linked`);
    assert.deepEqual(one(db, 'SELECT stage, hold_reason, waiting_on FROM formation_cases WHERE id = 7'),
      { stage: 'quoted', hold_reason: 'screening', waiting_on: 'hq' }, route);
    assert.deepEqual(paymentScreenings(db).map((s) => [s.severity, s.decision]), [['block', null]], `${route}: one open payment screening`);
    assert.deepEqual(hqInbox(db), [CASE], `${route}: the case is in HQ's queue`);

    // Pressing pay again is refused as held, and records nothing more.
    const again = await order(env, route);
    assert.equal(again.value.body?.error, 'formation_case_held', route);
    assert.equal(again.stripeCalls, 0, route);
    assert.equal(paymentScreenings(db).length, 1, `${route}: still one screening`);
  }
});

// Mutation checked: the earlier screening read only on a hit, as before D9772 (the backstop records a second
// payment row, fails).
test('a cleared case pays and moves quoted → paid as before, with its payment screening recorded once', async () => {
  const db = fixture();
  const env = envOf(db, listsOf(false));
  await toQuoted(env);
  const before = one(db, 'SELECT revision FROM formation_cases WHERE id = 7').revision;
  const placed = await order(env);
  assert.equal(placed.value.status, 200, placed.value.text);
  assert.equal(placed.stripeCalls > 0, true, 'Stripe is called for a cleared case');
  assert.equal(one(db, 'SELECT revision FROM formation_cases WHERE id = 7').revision, before, 'a clear screen moves nothing');
  const incId = Number(placed.value.body.incorporation_id);
  assert.deepEqual(one(db, 'SELECT case_id FROM formation_case_orders WHERE incorporation_id = ?', incId), { case_id: 7 });
  assert.deepEqual(paymentScreenings(db).map((s) => s.severity), ['none']);

  await pay(env, incId);
  assert.equal(one(db, 'SELECT stage FROM formation_cases WHERE id = 7').stage, 'paid');
  assert.equal(n(db, "SELECT COUNT(*) AS n FROM formation_case_events WHERE case_id = 7 AND to_stage = 'paid'"), 1);
  assert.deepEqual(paymentScreenings(db).map((s) => s.severity), ['none'], 'the post-payment backstop records no second row');
});

// Mutation checked: a cleared decision not honoured at the backstop (the paid case is held again, fails).
test('after HQ clears the held screening the founder pays, and the backstop reuses that decision', async () => {
  const db = fixture();
  const env = envOf(db, listsOf(true));
  await toQuoted(env);
  assert.equal((await order(env)).value.body?.error, 'formation_review_required');
  const [held] = paymentScreenings(db);
  assert.equal(await decideScreening(env, CASE, held.id, HQ, true, 'clear', 'A different individual'), true);
  assert.equal(one(db, 'SELECT hold_reason FROM formation_cases WHERE id = 7').hold_reason, null);

  const placed = await order(env);
  assert.equal(placed.value.status, 200, placed.value.text);
  await pay(env, Number(placed.value.body.incorporation_id));
  assert.equal(one(db, 'SELECT stage FROM formation_cases WHERE id = 7').stage, 'paid');
  assert.deepEqual(paymentScreenings(db).map((s) => [s.severity, s.decision]), [['block', 'clear']]);
});

// Mutation checked: unreadable lists treated as a clear screen (the order is charged, fails); refused under another
// code (fails).
test('lists that cannot be read refuse the charge: nothing is written, Stripe is not called', async () => {
  const db = fixture();
  const env = envOf(db, noLists);
  await toQuoted(env);
  const r = await order(env);
  assert.equal(r.value.status, 503, r.value.text);
  assert.equal(r.value.body?.error, 'formation_screening_unavailable');
  assert.equal(r.stripeCalls, 0);
  assert.equal(n(db, 'SELECT COUNT(*) AS n FROM incorporations'), 0);
  assert.equal(n(db, 'SELECT COUNT(*) AS n FROM formation_case_screenings'), 0, 'no result is recorded without the lists');
  assert.deepEqual(one(db, 'SELECT stage, hold_reason FROM formation_cases WHERE id = 7'), { stage: 'quoted', hold_reason: null });
});
