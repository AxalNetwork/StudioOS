/**
 * D9663 (#9663) — the member read of the formation_options switch, the founder's chosen → details → quoted
 * steps, and paying a v2 case through the order routes with `case_uid`.
 *
 * The real routers run over node:sqlite with the full migrated schema (catalogue version 1 and its legacy
 * forms present). Stripe is answered by a synthetic fetch; the sanctions lists by a synthetic KV. Every
 * principal, name and price is synthetic.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/formation_case_pay_9663.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import legal from '../src/routes/legal.ts';
import legalIncorporationQuote from '../src/routes/legal_incorporation_quote.ts';
import formationCases from '../src/routes/formation_cases.ts';
import formationOptionsSwitch from '../src/routes/formation_options_switch.ts';
import { recordPaidIncorporationFromPaymentIntent } from '../src/services/incorporations.ts';
import { caseOrder, failOrderStatement, linkOrderStatement } from '../src/services/formationCasePay.ts';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';

const JWT_SECRET = 'unit-test-jwt-secret-9663-formation-pay-0123456789';
const FOUNDER = 10, OTHER = 11;
const CASE = 'fc_synthetic_9663';

const one = (db: DatabaseSync, sql: string, ...a: unknown[]) => { const r = db.prepare(sql).get(...(a as any[])); return r ? { ...(r as any) } : r; };
const n = (db: DatabaseSync, sql: string, ...a: unknown[]) => Number(one(db, sql, ...a).n);

function fixture({ stage = 'chosen', flag = true }: { stage?: string; flag?: boolean } = {}) {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  const u = db.prepare('INSERT INTO users (id, role, name, email, is_active, founder_id) VALUES (?, ?, ?, ?, 1, ?)');
  u.run(FOUNDER, 'founder', 'Synthetic Founder', 'founder@example.invalid', 1001);
  u.run(OTHER, 'founder', 'Other Founder', 'other@example.invalid', 2002);
  db.exec("INSERT INTO projects (id, name, founder_id) VALUES (1, 'Synthetic Venture', 1001)");
  try { db.exec('ALTER TABLE stripe_products ADD COLUMN livemode INTEGER'); } catch { /* already there */ }
  db.prepare("INSERT INTO stripe_products (id, name, kind, active, metadata_json, prices_json, synced_at, livemode) VALUES ('prod_uk', 'Synthetic incorporation UK', 'alacarte', 1, ?, ?, '2026-11-03 09:00:00', 0)")
    .run(JSON.stringify({ jurisdiction_id: 'uk_ltd' }), JSON.stringify([{ id: 'price_prod_uk', product: 'prod_uk', unit_amount: 40000, currency: 'usd', type: 'one_time', interval: null, active: true }]));
  db.exec("DELETE FROM feature_flags WHERE key = 'formation_options'");
  if (flag) db.exec("INSERT INTO feature_flags (key, scope, scope_id, enabled) VALUES ('formation_options', 'global', '', 1)");
  db.prepare("INSERT INTO formation_cases (id, uid, user_id, intent, project_id, track, stage, form_key, revision, waiting_on) VALUES (7, ?, ?, 'convert_project', 1, 'v2', ?, 'uk_ltd', 3, 'founder')")
    .run(CASE, FOUNDER, stage);
  db.exec("INSERT INTO formation_case_people (id, case_id, name, nationality, date_of_birth, ownership_bps, is_entity) VALUES (71, 7, 'Synthetic Person', 'GB', '1990-01-01', 10000, 0)");
  return db;
}

const lists = { get: async (key: string) => [{ source: key.split(':').at(-1), name: 'unrelated list subject', aliases: [], dob: null, nationality: null, ref: 'offline' }] };
const kv = () => { const m = new Map<string, string>(); return { get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => { m.set(k, v); } }; };
const envOf = (db: DatabaseSync, extra: Record<string, unknown> = {}) =>
  ({ JWT_SECRET, ENVIRONMENT: 'development', STRIPE_SECRET_KEY: 'sk_test_fixture', DB: d1Over(db), RATE_LIMITS: kv(), TOKENS: lists, ...extra } as any);

const app = new Hono<any>();
app.route('/api/formation/options-switch', formationOptionsSwitch);
app.route('/api/formation/cases', formationCases);
app.route('/api/legal', legalIncorporationQuote);
app.route('/api/legal', legal);
app.onError((err: any, c) => c.json({ detail: String(err?.message || '') }, (AUTH_ERROR_STATUSES[err?.message] || 500) as any));

async function call(env: any, who: number | null, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (who != null) headers.Authorization = `Bearer ${await new SignJWT({ user_id: who, role: 'founder' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET))}`;
  const res = await app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, env);
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json, text };
}

/** Runs `fn` with Stripe answered synthetically and the console quiet; returns its result and the number of fetches. */
async function stripe<T>(fn: () => Promise<T>): Promise<{ value: T; fetches: number }> {
  const w = console.warn, e = console.error, l = console.log, f = globalThis.fetch;
  let fetches = 0;
  console.warn = () => {}; console.error = () => {}; console.log = () => {};
  globalThis.fetch = (async () => {
    fetches += 1;
    return new Response(JSON.stringify({ id: `obj_${fetches}`, client_secret: 'pi_secret_synthetic', payment_intent: { id: 'pi_synthetic', client_secret: 'pi_secret_synthetic' } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as any;
  try { return { value: await fn(), fetches }; } finally { console.warn = w; console.error = e; console.log = l; globalThis.fetch = f; }
}
const advance = (env: any, to: string, body: unknown, who = FOUNDER) => call(env, who, 'POST', `/api/formation/cases/${CASE}/${to}`, body);
const order = (env: any, body: unknown, who = FOUNDER) => stripe(() => call(env, who, 'POST', '/api/legal/incorporation/order', body));
const events = (db: DatabaseSync) => n(db, "SELECT COUNT(*) AS n FROM formation_case_events WHERE case_id = 7 AND kind = 'stage_change'");

async function toQuoted(db: DatabaseSync, env: any) {
  assert.equal((await advance(env, 'details', { revision: 3 })).status, 200);
  const q = await stripe(() => call(env, FOUNDER, 'POST', `/api/legal/incorporation/cases/${CASE}/itemised-quote`));
  assert.equal(q.value.status, 200, q.value.text);
  const r = await advance(env, 'quoted', { revision: 4, quote_uid: q.value.body.quote_uid });
  assert.equal(r.status, 200, r.text);
  return q.value.body.quote_uid as string;
}

// Mutation checked: reading any scope's row (a user row turns it on, fails); a missing row read as on (fails);
// the branch check removed (fails).
test('options-switch: the global row only, missing is off, no override, a branch studio is off, signed in only', async () => {
  const db = fixture({ flag: false });
  const env = envOf(db);
  assert.equal((await call(env, null, 'GET', '/api/formation/options-switch')).status, 401);
  assert.deepEqual((await call(env, FOUNDER, 'GET', '/api/formation/options-switch')).body, { on: false }, 'no row is off');
  db.prepare("INSERT INTO feature_flags (key, scope, scope_id, enabled) VALUES ('formation_options', 'user', ?, 1)").run(String(FOUNDER));
  db.exec("INSERT INTO feature_flags (key, scope, scope_id, enabled) VALUES ('formation_options', 'role', 'founder', 1)");
  assert.deepEqual((await call(env, FOUNDER, 'GET', '/api/formation/options-switch')).body, { on: false }, 'a user or role row is no override');
  db.exec("INSERT INTO feature_flags (key, scope, scope_id, enabled) VALUES ('formation_options', 'global', '', 0)");
  assert.deepEqual((await call(env, FOUNDER, 'GET', '/api/formation/options-switch')).body, { on: false });
  db.exec("UPDATE feature_flags SET enabled = 1 WHERE scope = 'global'");
  const on = await call(env, OTHER, 'GET', '/api/formation/options-switch');
  assert.deepEqual([on.status, on.body], [200, { on: true }], 'any member reads it');
  assert.deepEqual((await call(envOf(db, { BRANCH_CODE: 'synthbranch' }), FOUNDER, 'GET', '/api/formation/options-switch')).body, { on: false }, 'a branch studio never shows the flow');
});

// Mutation checked: the already-at-stage answer removed (the second call 409s, fails); the from-stage check removed
// (draft → details moves, fails); the revision check removed (fails); the hold check removed (fails).
test('details and quoted: one step at a time, at the revision read, idempotent, the owner only', async () => {
  const db = fixture();
  const env = envOf(db);
  assert.equal((await advance(env, 'details', { revision: 3 }, OTHER)).status, 404, 'another founder');
  const stale = await advance(env, 'details', { revision: 2 });
  assert.equal(stale.status, 409);
  assert.equal(stale.text.includes('formation_case_moved'), true, stale.text);
  assert.equal(events(db), 0);
  const early = await advance(env, 'quoted', { revision: 3, quote_uid: 'fq_x' });
  assert.equal(early.status, 409, 'quoted only from details');
  assert.ok(early.text.includes('formation_case_stage'));

  const first = await advance(env, 'details', { revision: 3 });
  assert.deepEqual([first.status, first.body], [200, { stage: 'details', revision: 4, moved: true }]);
  const again = await advance(env, 'details', { revision: 3 });
  assert.deepEqual([again.status, again.body], [200, { stage: 'details', revision: 4, moved: false }], 'a retry moves nothing');
  assert.equal(events(db), 1);

  assert.equal((await advance(env, 'quoted', { revision: 4 })).status, 400, 'a quote is required');
  const unknown = await advance(env, 'quoted', { revision: 4, quote_uid: 'fq_not-this-case' });
  assert.equal(unknown.status, 409);
  assert.ok(unknown.text.includes('formation_quote_unknown'));
  const q = await stripe(() => call(env, FOUNDER, 'POST', `/api/legal/incorporation/cases/${CASE}/itemised-quote`));
  const quoted = await advance(env, 'quoted', { revision: 4, quote_uid: q.value.body.quote_uid });
  assert.deepEqual([quoted.status, quoted.body], [200, { stage: 'quoted', revision: 5, moved: true }], quoted.text);
  const twice = await advance(env, 'quoted', { revision: 4, quote_uid: q.value.body.quote_uid });
  assert.deepEqual(twice.body, { stage: 'quoted', revision: 5, moved: false }, 'an already-quoted case is not moved twice');
  assert.equal(events(db), 2);
  assert.equal(one(db, "SELECT json_extract(detail_json, '$.quote_uid') AS q FROM formation_case_events WHERE case_id = 7 AND to_stage = 'quoted'").q, q.value.body.quote_uid);

  const held = fixture();
  held.exec("UPDATE formation_cases SET hold_reason = 'screening', waiting_on = 'hq' WHERE id = 7");
  const h = await advance(envOf(held), 'details', { revision: 3 });
  assert.equal(h.status, 409);
  assert.ok(h.text.includes('formation_case_held'));
  const off = await advance(envOf(fixture({ flag: false })), 'details', { revision: 3 });
  assert.equal(off.status, 403, 'the flow is off without the switch');
});

// Mutation checked: ownership or the people check skipped for quoted (fails: an incomplete case is quoted); a form
// that is not orderable quoted (fails).
test('quoted needs complete people and an orderable form', async () => {
  const db = fixture({ stage: 'details' });
  db.exec('UPDATE formation_case_people SET ownership_bps = 6000 WHERE id = 71');
  const env = envOf(db);
  const q = await stripe(() => call(env, FOUNDER, 'POST', `/api/legal/incorporation/cases/${CASE}/itemised-quote`));
  const r = await advance(env, 'quoted', { revision: 3, quote_uid: q.value.body.quote_uid });
  assert.equal(r.status, 409);
  assert.ok(r.text.includes('formation_details_incomplete'), r.text);
  db.exec('UPDATE formation_case_people SET ownership_bps = 10000 WHERE id = 71');
  db.exec("INSERT INTO formation_form_switches (form_key, paused, reason, changed_by) VALUES ('uk_ltd', 1, 'Synthetic pause', 10)");
  const paused = await advance(env, 'quoted', { revision: 3, quote_uid: q.value.body.quote_uid });
  assert.equal(paused.status, 409);
  assert.ok(paused.text.includes('formation_form_not_orderable'), paused.text);
  assert.equal(one(db, 'SELECT stage FROM formation_cases WHERE id = 7').stage, 'details');
});

// Mutation checked: the link removed (a legacy case is opened on payment, fails); advanceCaseOnPayment removed (the
// case stays quoted, fails); the already-paid check removed (a second order is placed, fails).
test('a case_uid order links exactly that case; the payment moves it to paid and opens no legacy case', async () => {
  const db = fixture();
  const env = envOf(db);
  await toQuoted(db, env);
  const placed = await order(env, { case_uid: CASE, company_name: 'Synthetic Ltd' });
  assert.equal(placed.value.status, 200, placed.value.text);
  const incId = Number(placed.value.body.incorporation_id);
  assert.deepEqual(one(db, 'SELECT project_id, subject_company_id, jurisdiction_id, status, amount_cents FROM incorporations WHERE id = ?', incId),
    { project_id: 1, subject_company_id: null, jurisdiction_id: 'uk_ltd', status: 'pending_payment', amount_cents: 40000 });
  assert.deepEqual(one(db, 'SELECT case_id FROM formation_case_orders WHERE incorporation_id = ?', incId), { case_id: 7 });

  const w = console.error; console.error = () => {};
  try { await recordPaidIncorporationFromPaymentIntent(env, { id: 'pi_synthetic', metadata: { incorporation_id: String(incId) }, amount: 40000, currency: 'usd' }); }
  finally { console.error = w; }
  assert.equal(one(db, 'SELECT stage FROM formation_cases WHERE id = 7').stage, 'paid');
  assert.equal(n(db, "SELECT COUNT(*) AS n FROM formation_cases WHERE uid LIKE 'fc_legacy_%'"), 0, 'no legacy case');
  assert.equal(n(db, 'SELECT COUNT(*) AS n FROM formation_case_orders'), 1);
  assert.equal(one(db, "SELECT party FROM formation_case_events WHERE case_id = 7 AND to_stage = 'paid'").party, 'system');

  const second = await order(env, { case_uid: CASE, company_name: 'Synthetic Ltd' });
  assert.equal(second.value.status, 409);
  assert.ok(second.value.text.includes('formation_case_already_paid'));
  assert.equal(second.fetches, 0, 'refused before Stripe');
  assert.equal(n(db, 'SELECT COUNT(*) AS n FROM incorporations'), 1);
});

// Mutation checked: the not-quoted check removed (a details case is ordered, fails); subject from the request
// (project_id honoured beside case_uid, fails).
test('a case_uid order is refused before any write unless the case is the caller’s, quoted, open and unpaid', async () => {
  const db = fixture({ stage: 'details' });
  const env = envOf(db);
  const count = () => n(db, 'SELECT COUNT(*) AS n FROM incorporations');
  const cases: [string, unknown, number, string, number?][] = [
    ['not quoted', { case_uid: CASE, company_name: 'X' }, 409, 'formation_case_not_quoted'],
    ['with a venture', { case_uid: CASE, project_id: 1, company_name: 'X' }, 400, 'formation_case_subject'],
    ['a bad uid', { case_uid: 'x; drop', company_name: 'X' }, 400, 'formation_case_invalid'],
    ['another founder', { case_uid: CASE, company_name: 'X' }, 404, 'formation_case_not_found', OTHER],
  ];
  for (const [name, body, status, code, who] of cases) {
    const r = await order(env, body, who ?? FOUNDER);
    assert.equal(r.value.status, status, `${name}: ${r.value.text}`);
    assert.ok(r.value.text.includes(code), `${name}: ${r.value.text}`);
    assert.equal(r.fetches, 0, `${name}: Stripe not called`);
  }
  db.exec("UPDATE formation_cases SET stage = 'quoted' WHERE id = 7");
  const other = await order(env, { case_uid: CASE, jurisdiction_id: 'us_de_ccorp', company_name: 'X' });
  assert.equal(other.value.status, 409);
  assert.ok(other.value.text.includes('formation_case_form_mismatch'));
  db.exec("UPDATE formation_cases SET hold_reason = 'screening' WHERE id = 7");
  assert.ok((await order(env, { case_uid: CASE, company_name: 'X' })).value.text.includes('formation_case_held'));
  const branch = await order(envOf(db, { BRANCH_CODE: 'synthbranch' }), { case_uid: CASE, company_name: 'X' });
  assert.equal(branch.value.status, 403);
  assert.equal(count(), 0, 'nothing was written');
});

// Mutation checked: the link not guarded on the revision read (a moved case is linked, fails); the failed order left
// pending_payment (fails).
test('the link holds only for the case as read; an order that cannot be linked is never left payable', async () => {
  const db = fixture({ stage: 'quoted' });
  const env = envOf(db);
  const read = await caseOrder(env, { id: FOUNDER, role: 'founder', founder_id: 1001 } as any, CASE);
  assert.equal(read.ok, true);
  db.exec("INSERT INTO incorporations (id, user_id, project_id, jurisdiction_id, company_name, amount_cents, currency, status) VALUES (90, 10, 1, 'uk_ltd', 'Synthetic Ltd', 40000, 'usd', 'pending_payment')");
  db.exec('UPDATE formation_cases SET revision = revision + 1 WHERE id = 7');
  const linked = await linkOrderStatement(env, read as any, 90).run();
  assert.equal(Number(linked.meta.changes), 0, 'a moved case is not linked');
  await failOrderStatement(env, 90).run();
  assert.equal(one(db, 'SELECT status FROM incorporations WHERE id = 90').status, 'failed');
});

// Mutation checked: case orders made the only path (a plain order 400s, fails).
test('an order without case_uid is unchanged: no case is linked before payment, and payment opens the legacy case', async () => {
  const db = fixture({ stage: 'quoted' });
  const env = envOf(db);
  const r = await order(env, { project_id: 1, jurisdiction_id: 'uk_ltd', company_name: 'Synthetic Ltd' });
  assert.equal(r.value.status, 200, r.value.text);
  const incId = Number(r.value.body.incorporation_id);
  assert.equal(n(db, 'SELECT COUNT(*) AS n FROM formation_case_orders'), 0);
  await recordPaidIncorporationFromPaymentIntent(env, { id: 'pi_plain', metadata: { incorporation_id: String(incId) }, amount: 40000, currency: 'usd' });
  assert.equal(one(db, 'SELECT stage FROM formation_cases WHERE id = 7').stage, 'quoted', 'the v2 case is not touched');
  assert.equal(n(db, "SELECT COUNT(*) AS n FROM formation_cases WHERE uid = ?", `fc_legacy_${incId}`), 1);
});

test('the switch has one reader, and the routes file names it', () => {
  const routes = readFileSync(resolve(process.cwd(), 'cloudflare-worker/src/routes/formation_cases.ts'), 'utf8');
  assert.doesNotMatch(routes, /FROM feature_flags/, 'formation_cases.ts reads the switch through formationCasePay');
});
