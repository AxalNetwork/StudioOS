/**
 * D10656 part 5 (#10656): the scoped support request over the real route and the migrated schema. What the ticket holds,
 * what the public tracker is sent, and that a repeat files nothing. Every member and order is made up.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/support_request_10656.test.ts
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { mount } from '../src/routes/access_explanation.ts';
import tickets from '../src/routes/tickets.ts';
import { DETAILS_MAX } from '../src/services/supportRequests.ts';

mock.timers.enable({ apis: ['Date'], now: Date.UTC(2030, 0, 15, 12) });
const ME = 2, OTHER = 3, ADMIN = 4, SECRET = 'd10656-fixture-only-secret', KEY = '11111111-2222-4333-8444-555555555555';
const ISSUE = { number: 7, html_url: 'https://github.com/example/example/issues/7', labels: [], assignees: [], state: 'open' };

function world({ github = true } = {}) {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  for (const [id, role] of [[ME, 'founder'], [OTHER, 'founder'], [ADMIN, 'admin']] as const) db.prepare('INSERT INTO users (id, role, name, email, is_active) VALUES (?, ?, ?, ?, 1)').run(id, role, `Member ${id}`, `m${id}@example.invalid`);
  for (const [ref, user, pi] of [['MRD-1', ME, 'pi_mine'], ['MRD-2', OTHER, 'pi_other']] as const) db.prepare(`INSERT INTO orders (id, order_ref, user_id, status, currency, subtotal_cents, vat_cents, total_cents, items_json, payment_intent_id, created_at)
    VALUES (?, ?, ?, 'paid', 'eur', 4800, 200, 5000, '[{"name":"Synthetic top-up"}]', ?, '2029-11-14 10:12:00')`).run(ref, ref, user, pi);
  const env: any = { DB: d1Over(db), ENVIRONMENT: 'development', JWT_SECRET: SECRET, ...(github ? { GITHUB_ACCESS_TOKEN: 'fixture', GITHUB_REPO_OWNER: 'example', GITHUB_REPO_NAME: 'example' } : {}) };
  const sent: { url: string; body: any }[] = [];
  const reply = { status: 201 };
  globalThis.fetch = (async (url: any, init: any = {}) => { sent.push({ url: String(url), body: init.body ? JSON.parse(init.body) : null }); return Response.json(reply.status === 201 ? ISSUE : { message: 'no' }, { status: reply.status }); }) as any;
  const app = new Hono<any>();
  app.onError((err: any, c) => c.json({ detail: err.message }, (AUTH_ERROR_STATUSES[err?.message] ?? 500) as any));
  app.route(mount.path, mount.router); app.route('/api/tickets', tickets);
  const post = async (path: string, body: any, user: number | null = ME) => {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (user != null) headers.Authorization = `Bearer ${await new SignJWT({ user_id: user }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET))}`;
    const r = await app.request(path, { method: 'POST', headers, body: JSON.stringify(body) }, env);
    return { status: r.status, body: await r.json() as any };
  };
  const ask = (o: any = {}, user: number | null = ME) => post(`${mount.path}/support-requests`, { request_key: KEY, about: 'charge', order_ref: 'MRD-1', reason: 'refund_or_credit', details: 'My synthetic words', ...o }, user);
  const rows = () => db.prepare('SELECT * FROM tickets ORDER BY id').all() as any[];
  return { db, env, sent, reply, post, ask, rows };
}

test('the ticket holds the reference, the subject, the reason and the words, and no record', async () => {
  const w = world(); const r = await w.ask(); const [t] = w.rows();
  assert.equal(r.status, 201);
  assert.match(r.body.reference, /^SR-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
  assert.deepEqual([r.body.about, r.body.ticket_id, r.body.already_sent], ['Synthetic top-up, ordered 2029-11-14', t.id, false]);
  assert.equal(t.description, `Reference: ${r.body.reference}\nSection: Billing and orders\nAbout: Synthetic top-up, ordered 2029-11-14\nReason: A refund or credit looks wrong\n\nMy synthetic words`);
  assert.deepEqual([t.title, t.support_reference, t.user_id, t.category, t.type, t.status], [`Billing support request ${r.body.reference}`, r.body.reference, ME, 'billing', 'task', 'open']);
  assert.doesNotMatch(JSON.stringify([t.title, t.description, r.body]), /MRD-1|pi_mine|5000|50\.00|example\.invalid/);
});

test('the public tracker gets the reference alone, on the first copy and on a retry', async () => {
  const w = world(); const r = await w.ask();
  const clean = (call: any) => { assert.match(call.url, /\/repos\/example\/example\/issues$/); assert.match(JSON.stringify(call.body), new RegExp(r.body.reference)); assert.doesNotMatch(JSON.stringify(call.body), /synthetic|Synthetic|refund|2029|Member|example\.invalid|MRD/); };
  assert.equal(w.sent.length, 1); clean(w.sent[0]);
  assert.deepEqual([w.rows()[0].github_issue_number, w.rows()[0].github_sync_status], [7, 'synced']);
  w.db.exec('UPDATE tickets SET github_issue_number = NULL, github_sync_status = NULL');
  assert.equal((await w.post(`/api/tickets/${r.body.ticket_id}/mirror`, {}, ADMIN)).status, 200);
  assert.equal(w.sent.length, 2); clean(w.sent[1]);
  // An ordinary ticket is still copied as it was written.
  await w.post('/api/tickets', { title: 'Ordinary', description: 'Ordinary words', priority: 'low', type: 'bug' });
  assert.match(w.sent[2].body.body, /^Ordinary words\n/); assert.equal(w.rows()[1].support_reference, null);
});

test('sent twice is one ticket and one public copy, and answers what was first filed', async () => {
  const w = world(); const first = await w.ask(); const again = await w.ask({ about: 'billing', order_ref: null, details: 'Changed' });
  assert.deepEqual([again.status, again.body], [200, { ...first.body, already_sent: true }]);
  assert.equal(w.rows().length, 1); assert.equal(w.sent.length, 1);
  assert.notEqual((await w.ask({ request_key: KEY.replace('1111', '9999') })).body.reference, first.body.reference);
  const other = await w.ask({ order_ref: 'MRD-2' }, OTHER);
  assert.equal(other.status, 201); assert.notEqual(other.body.reference, first.body.reference, 'one key from two members is two references');
});

test('another member’s order and a missing one answer the same, and nothing is filed', async () => {
  const w = world(); const theirs = await w.ask({ order_ref: 'MRD-2' }), none = await w.ask({ order_ref: 'MRD-9' });
  assert.equal(theirs.status, 404); assert.deepEqual(theirs.body, none.body); assert.equal(w.rows().length, 0); assert.equal(w.sent.length, 0);
  assert.equal((await w.ask({}, null)).status, 401);
});

test('a request that is not one of the choices is refused', async () => {
  const w = world();
  for (const bad of [{ request_key: 'x' }, { request_key: null }, { about: 'other' }, { order_ref: null }, { about: 'billing' }, { reason: 'toString' }, { reason: null }, { details: 4 }, { details: 'x'.repeat(DETAILS_MAX + 1) }]) {
    const r = await w.ask(bad); assert.equal(r.status, 400, JSON.stringify(bad).slice(0, 60));
  }
  assert.equal((await w.post(`${mount.path}/support-requests`, null)).status, 400);
  assert.equal(w.rows().length, 0);
  assert.equal((await w.ask({ about: 'founder_lens', order_ref: null, reason: 'access', details: 'x'.repeat(DETAILS_MAX) })).status, 201);
});

test('a tracker that refuses or is not set up leaves the ticket saved; an unwritable store says nothing was saved', async () => {
  const w = world(); w.reply.status = 403;
  assert.equal((await w.ask()).status, 201); assert.deepEqual([w.rows()[0].github_sync_status, w.rows()[0].github_issue_number], ['failed', null]);
  assert.equal((await w.ask()).status, 200); assert.equal(w.sent.length, 1, 'a repeat tells nobody again');
  const off = world({ github: false });
  assert.equal((await off.ask()).status, 201); assert.equal(off.sent.length, 0); assert.equal(off.rows()[0].github_sync_status, 'not_configured');
  const down = world(); down.db.exec('ALTER TABLE tickets DROP COLUMN submitted_by');
  const r = await down.ask(); assert.equal(r.status, 503); assert.match(JSON.stringify(r.body), /support_request_not_saved/); assert.doesNotMatch(JSON.stringify(r.body), /no column|SQL/i); assert.equal(down.rows().length, 0);
});
