/**
 * D10431 part 2: the statements that real input could push past D1's 100 parameters.
 *
 * The D1 here refuses a statement that binds more than 100, as D1 does, so each test
 * fails on the old `?, ?, …` list and passes on the single JSON parameter. The bulk
 * board move, the told-many write and the partner-profile export are covered beside
 * their own fixtures.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/bound_params_sites_10431.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import notifications from '../src/routes/notifications.ts';
import follows from '../src/routes/follows.ts';
import { filterOptedInUserIds } from '../src/services/matchingConsent.ts';
import { loadIntroProfileFacts } from '../src/services/introductions.ts';
import { registeredCounts } from '../src/services/learningWebinars.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { D1_LIMIT, withBoundLimit } from './_d1_bound_limit.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const ME = 1000;
const OTHER = 1001;
const MANY = 200;

const app = new Hono<any>();
app.route('/notifications', notifications);
app.route('/follows', follows);

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, uid TEXT, role TEXT NOT NULL, is_active INTEGER NOT NULL DEFAULT 1,
                        jwt_min_iat INTEGER, name TEXT, display_name TEXT, headline TEXT, email TEXT);
    CREATE TABLE projects (id INTEGER PRIMARY KEY, uid TEXT, name TEXT, sector TEXT, stage TEXT, deleted_at TEXT);
    CREATE TABLE notifications_inbox (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, type TEXT, title TEXT, read_at TIMESTAMP, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE learning_webinar_registrations (webinar_id INTEGER NOT NULL, user_id INTEGER NOT NULL);
  `);
  const user = db.prepare("INSERT INTO users (id, uid, role, name) VALUES (?, ?, 'founder', ?)");
  for (const id of [ME, OTHER]) user.run(id, `u${id}`, `Member ${id}`);
  for (let i = 1; i <= MANY; i++) user.run(i, `u${i}`, `Member ${i}`);
  return db;
}

async function call(db: InstanceType<typeof DatabaseSync>, method: string, path: string, body?: unknown) {
  const token = await new SignJWT({ user_id: ME, role: 'founder' }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const res = await app.request(path, {
    method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, { JWT_SECRET, ENVIRONMENT: 'development', DB: withBoundLimit(d1Over(db)) } as any);
  return { status: res.status, body: await res.json() as any };
}

test('the stand-in refuses what D1 refuses: 101 parameters, and not 100', () => {
  const db = fixture();
  const d1 = withBoundLimit(d1Over(db));
  const list = (n: number) => `SELECT id FROM users WHERE id IN (${Array.from({ length: n }, () => '?').join(', ')})`;
  const values = Array.from({ length: D1_LIMIT + 1 }, (_, i) => i + 1);
  assert.throws(() => d1.prepare(list(D1_LIMIT + 1)).bind(...values), /too many SQL variables/);
  assert.doesNotThrow(() => d1.prepare(list(D1_LIMIT)).bind(...values.slice(0, D1_LIMIT)));
});

test('200 notifications are marked read in one request, and nobody else’s', async () => {
  const db = fixture();
  const add = db.prepare("INSERT INTO notifications_inbox (id, user_id, type, title) VALUES (?, ?, 'note', 'A notice')");
  for (let i = 1; i <= MANY; i++) add.run(i, i === MANY ? OTHER : ME);
  add.run(900, ME);
  const r = await call(db, 'POST', '/notifications/mark-read', { ids: Array.from({ length: MANY }, (_, i) => i + 1) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.updated, MANY - 1);
  const unread = db.prepare('SELECT id FROM notifications_inbox WHERE read_at IS NULL ORDER BY id').all().map((x: any) => x.id);
  assert.deepEqual(unread, [MANY, 900], 'another member’s notice and one that was not sent stay unread');
});

test('a member who follows 200 people and 150 ventures reads all of them, and no deleted venture', async () => {
  const db = fixture();
  await call(db, 'GET', '/follows/mine'); // creates the table, as the route does outside production
  const follow = db.prepare('INSERT INTO follows (follower_user_id, entity_type, entity_id) VALUES (?, ?, ?)');
  const venture = db.prepare('INSERT INTO projects (id, uid, name, deleted_at) VALUES (?, ?, ?, ?)');
  for (let i = 1; i <= MANY; i++) follow.run(ME, 'user', i);
  for (let i = 1; i <= 150; i++) { venture.run(i, `p${i}`, `Venture ${i}`, i === 150 ? '2026-12-01' : null); follow.run(ME, 'project', i); }
  const r = await call(db, 'GET', '/follows/mine');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.users.length, MANY);
  assert.equal(r.body.projects.length, 149);
});

test('registration counts for 150 webinars are each webinar’s own', async () => {
  const db = fixture();
  const add = db.prepare('INSERT INTO learning_webinar_registrations (webinar_id, user_id) VALUES (?, ?)');
  for (let w = 1; w <= 150; w++) for (let u = 0; u < (w % 3) + 1; u++) add.run(w, u);
  add.run(999, 1);
  const counts = await registeredCounts({ DB: withBoundLimit(d1Over(db)) } as any, Array.from({ length: 150 }, (_, i) => i + 1));
  assert.equal(counts.size, 150);
  assert.equal(counts.get(1), 2);
  assert.equal(counts.get(150), 1);
  assert.equal(counts.has(999), false);
});

test('matching consent for 200 candidates is read, not lost: before, more than 100 read as nobody opted in', async () => {
  const db = fixture();
  db.exec('CREATE TABLE user_settings (user_id INTEGER PRIMARY KEY, matching_opt_in INTEGER NOT NULL DEFAULT 0, show_in_directory INTEGER NOT NULL DEFAULT 1)');
  const set = db.prepare('INSERT INTO user_settings (user_id, matching_opt_in) VALUES (?, ?)');
  for (let i = 1; i <= MANY; i++) set.run(i, i % 2);
  set.run(OTHER, 1);
  const opted = await filterOptedInUserIds({ ENVIRONMENT: 'production', DB: withBoundLimit(d1Over(db)) } as any, Array.from({ length: MANY }, (_, i) => i + 1));
  assert.equal(opted.size, MANY / 2);
  assert.equal(opted.has(1), true);
  assert.equal(opted.has(2), false, 'a member who did not opt in stays out');
  assert.equal(opted.has(OTHER), false, 'a member who was not asked about is not returned');
});

test('introduction facts for 200 candidates carry each one’s country', async () => {
  const db = fixture();
  db.exec('ALTER TABLE users ADD COLUMN country TEXT; ALTER TABLE users ADD COLUMN nationality TEXT; ALTER TABLE users ADD COLUMN tax_residency_country TEXT;'
    + 'ALTER TABLE users ADD COLUMN founder_id INTEGER; ALTER TABLE users ADD COLUMN partner_id INTEGER; ALTER TABLE users ADD COLUMN investor_id INTEGER;'
    + "UPDATE users SET country = 'FR' WHERE id = 200;");
  const facts = await loadIntroProfileFacts({ DB: withBoundLimit(d1Over(db)) } as any, Array.from({ length: MANY }, (_, i) => i + 1));
  assert.equal(facts.size, MANY);
  assert.equal(facts.get(200)?.role, 'founder');
  assert.match(String(facts.get(200)?.country), /FR|France/i);
});
