/**
 * D9804 (#9804, canvas RMP-15) — removing a market reading takes its proposal links with it in the same write, and
 * never another owner's reading or links.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/research_reading_remove_9804.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import clientPrep from '../src/routes/research_client_prep.ts';

const JWT_SECRET = 'unit-test-jwt-secret-d9804-remove-0123456789';
const ME = 91, OTHER = 92;

function world() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  const u = db.prepare('INSERT INTO users (id, role, name, email, is_active) VALUES (?, ?, ?, ?, 1)');
  u.run(ME, 'partner', '[Sample Partner A]', 'partner-a@example.invalid');
  u.run(OTHER, 'partner', '[Sample Partner B]', 'partner-b@example.invalid');
  db.exec(`INSERT INTO quotes (id, uid, need_id, partner_id, price, deliverables) VALUES
    (301, 'q-a', 1, ${ME}, 100, '[]'), (302, 'q-b', 2, ${ME}, 100, '[]'), (303, 'q-c', 1, ${OTHER}, 100, '[]')`);
  return db;
}

const app = new Hono<any>();
app.route('/api/research', clientPrep as any);
app.onError((err: any, c) => c.json({ detail: String(err?.message || '') }, 500));

async function call(db: DatabaseSync, method: string, path: string, body?: unknown, who = ME) {
  const token = await new SignJWT({ user_id: who, role: 'partner' }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const saved = [console.warn, console.error]; console.warn = () => {}; console.error = () => {};
  try {
    const res = await app.request(path, {
      method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    }, { JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db) } as any);
    return { status: res.status, body: await res.json().catch(() => null) as any };
  } finally { [console.warn, console.error] = saved; }
}

async function record(db: DatabaseSync, who = ME): Promise<string> {
  const res = await call(db, 'POST', '/api/research/market-readings', {
    metric: 'Retainer, monthly', range_low_cents: 400000, range_high_cents: 650000, comparable_count: 7,
    ran_at: '2026-11-20', // a fixed day, so the test reads no clock
  }, who);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.item.uid;
}

const link = (db: DatabaseSync, owner: number, ref: string, quote: number, kind = 'reading') => db.prepare(
  'INSERT INTO research_attachments (uid, owner_user_id, kind, ref_key, quote_id) VALUES (?, ?, ?, ?, ?)',
).run(`att-${owner}-${kind}-${ref}-${quote}`, owner, kind, ref, quote);

const links = (db: DatabaseSync, ref: string) => (db.prepare(
  'SELECT owner_user_id AS o, kind, quote_id AS q FROM research_attachments WHERE ref_key = ? ORDER BY id',
).all(ref) as any[]).map((r) => `${r.o}:${r.kind}:${r.q}`);

test('removing a reading removes its proposal links in the same write, and says how many', async () => {
  const db = world();
  const uid = await record(db);
  link(db, ME, uid, 301);
  link(db, ME, uid, 302);
  // A brief that happens to share the key is another zone's record and stays.
  link(db, ME, uid, 301, 'brief');
  const res = await call(db, 'DELETE', `/api/research/market-readings/${uid}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.attachments_removed, 2);
  assert.deepEqual(links(db, uid), [`${ME}:brief:301`]);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM research_market_readings WHERE uid = ?').get(uid) as any).n, 0);
});

test('another owner cannot remove the reading or its links, and a second remove is a 404 that touches nothing', async () => {
  const db = world();
  const uid = await record(db);
  link(db, ME, uid, 301);
  link(db, OTHER, uid, 303);
  const theirs = await call(db, 'DELETE', `/api/research/market-readings/${uid}`, undefined, OTHER);
  assert.equal(theirs.status, 404);
  assert.deepEqual(links(db, uid), [`${ME}:reading:301`, `${OTHER}:reading:303`], 'a refused remove clears no link');
  assert.equal((await call(db, 'DELETE', `/api/research/market-readings/${uid}`)).status, 200);
  assert.deepEqual(links(db, uid), [`${OTHER}:reading:303`], 'only the caller’s own links go');
  assert.equal((await call(db, 'DELETE', `/api/research/market-readings/${uid}`)).status, 404);
});
