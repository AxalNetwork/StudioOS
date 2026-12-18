/**
 * #9858 — accepting an investor seat spends the seat and grants the tier
 * together, or does neither.
 *
 * Before #9858, `POST /api/investor-seats/accept` wrote `investor_seats` and
 * then `users` in two separate statements. If the second failed, the seat was
 * spent, the user stayed on `free`, and every retry answered 409
 * `already_accepted`. A revoke that landed between the read and the write was
 * not seen either, so a revoked seat could still grant paid access.
 *
 * Synthetic users, seats and tokens on node:sqlite through the D1 shim, whose
 * `batch` is one transaction like D1's. No real member, seat or subscription.
 *
 * Run:
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/investor_seat_accept_atomic_9858.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import seats from '../src/routes/investor_seats.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const PRIMARY = 1, SEAT = 4;

function freshDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    email TEXT NOT NULL,
    name TEXT,
    role TEXT NOT NULL,
    is_active INTEGER NOT NULL DEFAULT 1,
    investor_tier TEXT NOT NULL DEFAULT 'free',
    investor_subscription_status TEXT NOT NULL DEFAULT 'free',
    investor_seat_count INTEGER NOT NULL DEFAULT 0,
    investor_seat_primary_user_id INTEGER
  );`);
  db.prepare(`INSERT INTO users (id, email, name, role, investor_tier, investor_subscription_status) VALUES (1, 'owner@firm.test', 'Owner', 'investor', 'institutional', 'active')`).run();
  db.prepare(`INSERT INTO users (id, email, name, role) VALUES (4, 'seat@firm.test', 'Seat', 'investor')`).run();
  db.exec(`CREATE TABLE activity_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, action TEXT NOT NULL, details TEXT, actor TEXT);`);
  db.exec(`CREATE TABLE investor_profiles (user_id INTEGER PRIMARY KEY, firm_name TEXT);`);
  // A switch the tests flip to make the user's tier write fail inside the batch.
  db.exec(`CREATE TABLE fail_switch (on_ INTEGER NOT NULL);`);
  db.exec(`INSERT INTO fail_switch VALUES (0);`);
  return db;
}

const app = (() => {
  const a = new Hono();
  a.route('/api/investor-seats', seats as any);
  a.onError((err: any, c) => {
    const st = AUTH_ERROR_STATUSES[err?.message ?? ''];
    return st ? c.json({ detail: err.message }, st) : c.json({ detail: 'Internal server error' }, 500);
  });
  return a;
})();

async function call(db: DatabaseSync, method: string, path: string, as: number, body?: unknown, wrap?: (d1: any) => any) {
  const role = db.prepare('SELECT role FROM users WHERE id = ?').get(as) as { role: string };
  const tok = await new SignJWT({ user_id: as, role: role.role }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const d1 = d1Over(db);
  const saved = console.error; console.error = () => {};
  try {
    const res = await app.fetch(new Request(`http://x/api${path}`, {
      method,
      headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), { JWT_SECRET, ENVIRONMENT: 'development', DB: wrap ? wrap(d1) : d1, APP_URL: 'https://axal.vc' } as any);
    let json: any = null; try { json = JSON.parse(await res.text()); } catch { /* not JSON */ }
    return { status: res.status, body: json };
  } finally { console.error = saved; }
}

const tokenOf = (link: string) => new URL(link).searchParams.get('token') as string;
const seatRow = (db: DatabaseSync) => ({ ...(db.prepare('SELECT seat_user_id, accepted_at, revoked_at FROM investor_seats').get() as any) });
const seatUser = (db: DatabaseSync) => ({ ...(db.prepare('SELECT investor_tier, investor_seat_primary_user_id FROM users WHERE id = ?').get(SEAT) as any) });

async function invited(db: DatabaseSync) {
  const res = await call(db, 'POST', '/investor-seats/invite', PRIMARY, { email: 'seat@firm.test' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return tokenOf(res.body.invite_link);
}

/** Make the user's tier write fail, inside the batch, the next time it runs. */
function failTierWriteOnce(db: DatabaseSync) {
  db.exec(`CREATE TRIGGER IF NOT EXISTS fail_tier BEFORE UPDATE OF investor_tier ON users
    WHEN (SELECT on_ FROM fail_switch) = 1
    BEGIN SELECT RAISE(ABORT, 'injected tier write failure'); END;`);
  db.exec('UPDATE fail_switch SET on_ = 1');
}

test('#9858 the happy path: one seat accepted, the user at the primary’s tier', async () => {
  const db = freshDb();
  const token = await invited(db);
  const res = await call(db, 'POST', '/investor-seats/accept', SEAT, { token });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.tier, 'institutional');
  assert.equal(seatRow(db).seat_user_id, SEAT);
  assert.ok(seatRow(db).accepted_at);
  assert.deepEqual(seatUser(db), { investor_tier: 'institutional', investor_seat_primary_user_id: PRIMARY });
  const again = await call(db, 'POST', '/investor-seats/accept', SEAT, { token });
  assert.equal(again.status, 409);
  assert.equal(again.body.error, 'already_accepted', 'a finished accept stays single-use');
});

test('#9858 the tier write fails: nothing commits, and the same link then finishes with one seat', async () => {
  const db = freshDb();
  const token = await invited(db);
  failTierWriteOnce(db);
  const first = await call(db, 'POST', '/investor-seats/accept', SEAT, { token });
  assert.equal(first.status, 500, 'the failed write is not reported as success');
  assert.equal(seatRow(db).accepted_at, null, 'the seat is not spent');
  assert.equal(seatRow(db).seat_user_id, null);
  assert.deepEqual(seatUser(db), { investor_tier: 'free', investor_seat_primary_user_id: null });
  db.exec('UPDATE fail_switch SET on_ = 0');
  const retry = await call(db, 'POST', '/investor-seats/accept', SEAT, { token });
  assert.equal(retry.status, 200, JSON.stringify(retry.body));
  assert.deepEqual(seatUser(db), { investor_tier: 'institutional', investor_seat_primary_user_id: PRIMARY });
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM investor_seats WHERE accepted_at IS NOT NULL').get() as any).n, 1);
});

test('#9858 a seat left spent with no tier (the old two-write failure) is finished by the same user, not refused', async () => {
  const db = freshDb();
  const token = await invited(db);
  db.prepare("UPDATE investor_seats SET seat_user_id = ?, accepted_at = '2026-12-01 10:00:00'").run(SEAT);
  const res = await call(db, 'POST', '/investor-seats/accept', SEAT, { token });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(seatUser(db), { investor_tier: 'institutional', investor_seat_primary_user_id: PRIMARY });
  assert.equal(seatRow(db).accepted_at, '2026-12-01 10:00:00', 'the original acceptance time is kept');
});

test('#9858 a revoke that lands between the read and the write wins: 410, and no tier is granted', async () => {
  const db = freshDb();
  const token = await invited(db);
  const res = await call(db, 'POST', '/investor-seats/accept', SEAT, { token }, (d1) => ({
    ...d1,
    prepare: d1.prepare.bind(d1),
    batch: async (list: unknown[]) => {
      db.exec("UPDATE investor_seats SET revoked_at = '2026-12-15 12:00:00'");
      return d1.batch(list);
    },
  }));
  assert.equal(res.status, 410, JSON.stringify(res.body));
  assert.equal(res.body.error, 'invite_revoked');
  assert.deepEqual(seatUser(db), { investor_tier: 'free', investor_seat_primary_user_id: null });
  assert.equal(seatRow(db).accepted_at, null);
});

test('#9858 two accepts of the same link by the same user at once spend one seat and grant once', async () => {
  const db = freshDb();
  const token = await invited(db);
  const [a, b] = await Promise.all([
    call(db, 'POST', '/investor-seats/accept', SEAT, { token }),
    call(db, 'POST', '/investor-seats/accept', SEAT, { token }),
  ]);
  assert.ok([a.status, b.status].includes(200));
  for (const r of [a, b]) assert.ok(r.status === 200 || (r.status === 409 && r.body.error === 'already_accepted'), JSON.stringify(r.body));
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM investor_seats WHERE accepted_at IS NOT NULL').get() as any).n, 1);
  assert.deepEqual(seatUser(db), { investor_tier: 'institutional', investor_seat_primary_user_id: PRIMARY });
});
