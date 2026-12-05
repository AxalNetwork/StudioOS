/**
 * D9831 (#9831): removing one notification from the inbox.
 *
 * - `DELETE /api/notifications/:id` removes only the caller's row, and a table
 *   that cannot be set up, or a batch that fails, is a 503
 *   `notifications_unreadable` that leaves the row where it was.
 * - A removed notice still counts as delivered for the three producers that
 *   use an inbox row as their duplicate guard: Stripe's redelivered failed
 *   renewal (`recordRenewalFailure`), an ambiguous update delivery and an
 *   ambiguous ask reminder (`routes/portfolio_updates.ts`). A redelivery after
 *   the member removed the notice does not put it back.
 *
 * Real SQLite on the full schema (baseline and every migration). Invented
 * people at `.invalid` addresses; no model call, no email sent (no mail binding).
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/notifications_remove_9831.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import notifications from '../src/routes/notifications.ts';
import updates from '../src/routes/portfolio_updates.ts';
import { recordRenewalFailure } from '../src/services/planSubscription.ts';
import { STALE_ATTEMPT_MS } from '../src/services/updateLifecycle.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const FOUNDER = 1, INVESTOR = 2, OTHER = 3;

function fixture() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  loadSchema(db);
  const u = db.prepare('INSERT INTO users (id, role, founder_id, name, email, is_active) VALUES (?, ?, ?, ?, ?, 1)');
  u.run(FOUNDER, 'founder', 10, 'Odile Marsh', 'odile@venture.invalid');
  u.run(INVESTOR, 'investor', null, 'Piet Varga', 'piet@fund.invalid');
  u.run(OTHER, 'founder', 11, 'Lena Ostrow', 'lena@other.invalid');
  db.prepare(`INSERT INTO projects (id, uid, name, founder_id) VALUES (7, 'p7', 'Kestrel Looms', 10)`).run();
  db.prepare(`INSERT INTO raise_prospects (uid, project_id, name, email, stage) VALUES ('rp1', 7, 'Piet Varga', 'piet@fund.invalid', 'contacted')`).run();
  return db;
}
const env = (db: DatabaseSync, DB: any = d1Over(db)) => ({ JWT_SECRET, ENVIRONMENT: 'development', DB }) as any;

const app = new Hono<any>();
app.route('/api/notifications', notifications);
app.route('/api/portfolio-updates', updates);
app.onError((err: any, c) => c.json({ detail: 'error' }, 500));
const pending: Promise<unknown>[] = [];
const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p.catch(() => {})); }, passThroughOnException() {} };

async function call(e: any, userId: number, method: string, path: string, body?: unknown) {
  const role = userId === INVESTOR ? 'investor' : 'founder';
  const token = await new SignJWT({ user_id: userId, role }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const res = await app.fetch(new Request(`http://t/api${path}`, {
    method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), e, ctx as any);
  const text = await res.text();
  await Promise.all(pending.splice(0));
  return { status: res.status, body: JSON.parse(text) as any };
}
const remove = (e: any, userId: number, id: number) => call(e, userId, 'DELETE', `/notifications/${id}`);
const rows = (db: DatabaseSync, userId: number, type?: string) => db.prepare(
  `SELECT id, type, payload, read_at FROM notifications_inbox WHERE user_id = ?${type ? ' AND type = ?' : ''} ORDER BY id`,
).all(...(type ? [userId, type] : [userId])) as any[];
const quiet = async <T>(fn: () => Promise<T>) => {
  const [e, w] = [console.error, console.warn]; console.error = () => {}; console.warn = () => {};
  try { return await fn(); } finally { console.error = e; console.warn = w; }
};
function seed(db: DatabaseSync, userId: number, title = 'Your plan renews on [12 Jan]', read = false) {
  const r = db.prepare(`INSERT INTO notifications_inbox (user_id, type, title, body, payload, read_at) VALUES (?, 'system', ?, 'A body', ?, ?)`)
    .run(userId, title, JSON.stringify({ k: 'v' }), read ? '2026-12-01T00:00:00Z' : null);
  return Number(r.lastInsertRowid);
}

// ── The route ────────────────────────────────────────────────────────────────

test('removes the caller\'s own row once, keeps what the guards match on and not its words, and never another member\'s', async () => {
  const db = fixture();
  const mine = seed(db, FOUNDER, 'SECRET-TITLE');
  const theirs = seed(db, OTHER);
  assert.deepEqual((await remove(env(db), FOUNDER, theirs)).body, { deleted: 0 }, 'another member\'s row is not found');
  assert.equal(rows(db, OTHER).length, 1);
  assert.deepEqual((await remove(env(db), FOUNDER, mine)).body, { deleted: 1 });
  assert.equal(rows(db, FOUNDER).length, 0);
  const kept = db.prepare('SELECT * FROM notifications_inbox_removed').all() as any[];
  assert.deepEqual(kept.map((k) => [k.notification_id, k.user_id, k.type, k.payload]), [[mine, FOUNDER, 'system', '{"k":"v"}']]);
  assert.doesNotMatch(JSON.stringify(kept), /SECRET-TITLE|A body/);
  assert.deepEqual((await remove(env(db), FOUNDER, mine)).body, { deleted: 0 }, 'already removed');
});

test('a table that cannot be set up is a 503 and the row stays', async () => {
  const db = fixture();
  const id = seed(db, FOUNDER);
  const real = d1Over(db);
  const broken = { ...real, prepare(sql: string) {
    if (/CREATE TABLE IF NOT EXISTS notifications_inbox\b/.test(sql)) return { bind: () => ({ run: async () => { throw new Error('disk I/O error'); } }), run: async () => { throw new Error('disk I/O error'); } };
    return real.prepare(sql);
  } };
  const r = await quiet(() => remove(env(db, broken), FOUNDER, id));
  assert.equal(r.status, 503);
  assert.equal(r.body.error, 'notifications_unreadable');
  assert.doesNotMatch(JSON.stringify(r.body), /disk I\/O/);
  assert.equal(rows(db, FOUNDER).length, 1, 'nothing was removed');
});

test('a removal whose record cannot be kept is a 503 and the row stays (one batch)', async () => {
  const db = fixture();
  const id = seed(db, FOUNDER);
  db.exec(`CREATE TRIGGER refuse_removed BEFORE INSERT ON notifications_inbox_removed BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END`);
  const r = await quiet(() => remove(env(db), FOUNDER, id));
  assert.deepEqual([r.status, r.body.error], [503, 'notifications_unreadable']);
  assert.equal(rows(db, FOUNDER).length, 1, 'the delete rolled back with the record');
});

// ── The duplicate guards: a redelivery after removal does not notify again ──

test('a Stripe redelivery of a failed renewal does not bring back a notice the member removed', async () => {
  const db = fixture();
  db.prepare("UPDATE users SET subscription_tier = 'growth', subscription_status = 'active', stripe_subscription_id = 'sub_kestrel_1' WHERE id = ?").run(FOUNDER);
  const invoice = { id: 'in_kestrel_1', object: 'invoice', subscription: 'sub_kestrel_1', billing_reason: 'subscription_cycle', attempt_count: 1, next_payment_attempt: 1_793_000_000 };
  assert.ok(await quiet(() => recordRenewalFailure(env(db), invoice)), 'the first delivery notifies');
  const [notice] = rows(db, FOUNDER, 'billing.renewal_failed');
  assert.ok(notice);
  assert.deepEqual((await remove(env(db), FOUNDER, notice.id)).body, { deleted: 1 });
  assert.equal(await quiet(() => recordRenewalFailure(env(db), invoice)), null, 'the redelivery is recognised');
  assert.equal(rows(db, FOUNDER, 'billing.renewal_failed').length, 0, 'the removed notice did not come back');
  // A new attempt is a new event, and still notifies.
  assert.ok(await quiet(() => recordRenewalFailure(env(db), { ...invoice, attempt_count: 2, next_payment_attempt: null })));
  assert.equal(rows(db, FOUNDER, 'billing.renewal_failed').length, 1);
});

test('an ambiguous update delivery resent after the member removed its notice is reconciled, not sent again', async () => {
  const db = fixture();
  const e = env(db);
  const created = await call(e, FOUNDER, 'POST', '/portfolio-updates', { project_id: 7, title: '[October]', body: 'Words', status: 'draft' });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const uid = created.body.uid;
  assert.equal((await call(e, FOUNDER, 'PUT', `/portfolio-updates/${uid}/share`, { audience: { investors: true, team: false, network: false } })).status, 200);
  assert.equal((await call(e, FOUNDER, 'POST', `/portfolio-updates/${uid}/send`)).status, 200);
  const [notice] = rows(db, INVESTOR);
  assert.ok(notice, 'delivered once');
  assert.deepEqual((await remove(e, INVESTOR, notice.id)).body, { deleted: 1 });
  // The outcome was never stored: the delivery is still held by an old attempt.
  const d = db.prepare('SELECT id, delivery_uid FROM update_recipients WHERE user_id = ?').get(INVESTOR) as any;
  db.prepare(`UPDATE update_recipients SET delivery_state = 'attempting', delivered_via = NULL, provider_ref = NULL, attempt_claim = 'old',
    last_attempt_at = ? WHERE id = ?`).run(new Date(Date.now() - STALE_ATTEMPT_MS - 60_000).toISOString(), d.id); // clock-ok: relative
  const again = await call(e, FOUNDER, 'POST', `/portfolio-updates/${uid}/send`, { resend_ambiguous: true });
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.equal(rows(db, INVESTOR).length, 0, 'the removed notice did not come back');
  const row = db.prepare('SELECT delivery_state, provider_ref FROM update_recipients WHERE id = ?').get(d.id) as any;
  assert.deepEqual([row.delivery_state, row.provider_ref], ['delivered', String(notice.id)], 'reconciled from the removal');
});

test('an ambiguous ask reminder resent after the member removed its notice is reconciled, not sent again', async () => {
  const db = fixture();
  const e = env(db);
  const LONG_AGO = '2026-01-01T00:00:00Z';
  db.prepare(`INSERT INTO portfolio_updates (id, uid, project_id, author_user_id, title, status, sent_at, published_version)
              VALUES (1, 'u1', 7, ?, '[October]', 'sent', ?, 1)`).run(FOUNDER, LONG_AGO);
  db.prepare(`INSERT INTO portfolio_update_versions (id, uid, update_id, version, title, content_sha256, published_by_user_id, published_at)
              VALUES (1, 'v1', 1, 1, '[October]', ?, ?, ?)`).run('a'.repeat(64), FOUNDER, LONG_AGO);
  db.prepare(`INSERT INTO update_asks (id, uid, update_id, kind, text) VALUES (1, 'ask-1', 1, 'market', '[Someone in Lisbon]')`).run();
  db.prepare(`INSERT INTO update_recipients (update_id, audience, user_id, version_id, recipient_key, delivery_uid, delivery_state)
              VALUES (1, 'investor', ?, 1, ?, 'd-p1', 'delivered')`).run(INVESTOR, `user:${INVESTOR}`);
  const claimed = new Date(Date.now() - 60 * 60_000).toISOString(); // clock-ok: relative
  const stale = new Date(Date.now() - STALE_ATTEMPT_MS - 60_000).toISOString(); // clock-ok: relative
  db.prepare('UPDATE update_asks SET asked_again_at = ? WHERE id = 1').run(claimed);
  db.prepare(`INSERT INTO update_ask_reminders (id, uid, ask_id, update_id, version_id, requested_by_user_id, claimed_at)
              VALUES (1, 'round-1', 1, 1, 1, ?, ?)`).run(FOUNDER, claimed);
  db.prepare(`INSERT INTO update_ask_reminder_deliveries (reminder_id, user_id, delivery_uid, delivery_state, attempts, attempt_claim, last_attempt_at)
              VALUES (1, ?, 'rd-piet', 'attempting', 1, 'tok', ?)`).run(INVESTOR, stale);
  // The reminder landed, and the member removed it before the outcome was stored.
  const landed = Number(db.prepare(`INSERT INTO notifications_inbox (user_id, type, title, payload) VALUES (?, 'followed_entity_news', 'Asked again', ?)`)
    .run(INVESTOR, JSON.stringify({ ask_uid: 'ask-1', reminder_delivery_uid: 'rd-piet' })).lastInsertRowid);
  assert.deepEqual((await remove(e, INVESTOR, landed)).body, { deleted: 1 });
  const res = await call(e, FOUNDER, 'POST', '/portfolio-updates/asks/ask-1/ask-again', { reminder_uid: 'round-1', resend_ambiguous: true });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(rows(db, INVESTOR).length, 0, 'the removed reminder did not come back');
  const d = db.prepare(`SELECT delivery_state, provider_ref FROM update_ask_reminder_deliveries WHERE user_id = ?`).get(INVESTOR) as any;
  assert.deepEqual([d.delivery_state, d.provider_ref], ['delivered', String(landed)]);
});
