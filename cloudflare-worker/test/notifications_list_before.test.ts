/**
 * #10476 — `GET /api/notifications` takes a stable `before` cursor of
 * `created_at|id`. Timestamp ties are broken by id, the cursor composes with
 * `limit` and `only_unread`, and no page ever returns another member's row.
 *
 * Run with:
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/notifications_list_before.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import notifications from '../src/routes/notifications.ts';
import { d1Over } from './_d1_sqlite.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const ME = 42;
const OTHER = 43;
const T = '2026-12-12 10:00:00';

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, role TEXT NOT NULL, is_active INTEGER NOT NULL DEFAULT 1,
                        jwt_min_iat INTEGER, name TEXT, email TEXT);
    CREATE TABLE notifications_inbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      type TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT,
      link TEXT,
      payload TEXT,
      channel TEXT DEFAULT 'in_app',
      read_at TIMESTAMP,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);
  db.prepare("INSERT INTO users (id, role, name, email) VALUES (?, 'founder', 'Rae', 'rae@axal.example')").run(ME);
  db.prepare("INSERT INTO users (id, role, name, email) VALUES (?, 'founder', 'Ola', 'ola@axal.example')").run(OTHER);
  return db;
}

function baseEnv(db: InstanceType<typeof DatabaseSync>): any {
  return { JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db) };
}

const app = new Hono<any>();
app.route('/notifications', notifications);
app.onError((err: any, c) => c.json({ detail: String(err?.message || '') }, 500));

async function tokenFor(userId: number) {
  return new SignJWT({ user_id: userId, role: 'founder' })
    .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(JWT_SECRET));
}

function add(db: InstanceType<typeof DatabaseSync>, userId: number, createdAt: string, readAt: string | null = null) {
  const r = db.prepare(
    'INSERT INTO notifications_inbox (user_id, type, title, created_at, read_at) VALUES (?, ?, ?, ?, ?)',
  ).run(userId, 'ticket_update', `Notice ${createdAt}`, createdAt, readAt);
  return Number(r.lastInsertRowid);
}

async function list(db: InstanceType<typeof DatabaseSync>, query: string) {
  const token = await tokenFor(ME);
  const res = await app.request(`/notifications${query}`, { headers: { Authorization: `Bearer ${token}` } }, baseEnv(db));
  assert.equal(res.status, 200);
  const body: any = await res.json();
  return body.notifications.map((n: any) => ({ id: n.id, created_at: n.created_at, read_at: n.read_at }));
}

test('a page before a cursor returns only older rows, never one already shown', async () => {
  const db = fixture();
  const a = add(db, ME, '2026-12-10 10:00:00');
  const b = add(db, ME, '2026-12-11 10:00:00');
  const c = add(db, ME, T);
  const first = await list(db, '?limit=2');
  assert.deepEqual(first.map((n) => n.id), [c, b]);
  const cursor = `${first[1].created_at}|${first[1].id}`;
  const second = await list(db, `?limit=2&before=${encodeURIComponent(cursor)}`);
  assert.deepEqual(second.map((n) => n.id), [a]);
});

test('timestamp ties are broken by id, so a tied row is neither skipped nor repeated', async () => {
  const db = fixture();
  const a = add(db, ME, T);
  const b = add(db, ME, T);
  const c = add(db, ME, T);
  const first = await list(db, '?limit=2');
  assert.deepEqual(first.map((n) => n.id), [c, b], 'newest tie is the higher id');
  const second = await list(db, `?limit=2&before=${encodeURIComponent(`${T}|${b}`)}`);
  assert.deepEqual(second.map((n) => n.id), [a], 'the remaining tied row still comes');
});

test('the cursor composes with only_unread — a read row inside the window stays out', async () => {
  const db = fixture();
  const a = add(db, ME, '2026-12-10 10:00:00');
  add(db, ME, '2026-12-11 10:00:00', '2026-12-12 09:00:00'); // read
  const c = add(db, ME, T);
  const rows = await list(db, `?only_unread=1&before=${encodeURIComponent(`${T}|${c}`)}`);
  assert.deepEqual(rows.map((n) => n.id), [a]);
});

test('the cursor never crosses into another member\'s inbox', async () => {
  const db = fixture();
  const mine = add(db, ME, '2026-12-10 10:00:00');
  add(db, OTHER, '2026-12-09 10:00:00');
  const c = add(db, ME, T);
  const rows = await list(db, `?limit=50&before=${encodeURIComponent(`${T}|${c}`)}`);
  assert.deepEqual(rows.map((n) => n.id), [mine]);
});

test('a malformed cursor is refused, not silently ignored', async () => {
  const db = fixture();
  add(db, ME, T);
  const token = await tokenFor(ME);
  const res = await app.request('/notifications?before=nonsense', { headers: { Authorization: `Bearer ${token}` } }, baseEnv(db));
  assert.equal(res.status, 422);
  const body: any = await res.json();
  assert.equal(body.error, 'invalid_cursor');
});
