/**
 * #11276: a failed read of the notification settings is a refusal, never an empty map.
 *
 * The page saves the whole map, so an empty answer to a failed read would erase every opt-out on the next save.
 * Driven through the mounted route with a signed-in member on SQLite.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/notification_prefs_unreadable_11276.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import notifications from '../src/routes/notifications.ts';
import { loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const MEL = 41;
const OPTED_OUT = JSON.stringify({ capital_call_issued: { email: false }, weekly_digest: { email: false, in_app: false } });

async function world(prefs: string | null) {
  const db = loadSchema(new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true }));
  db.prepare('INSERT INTO users (id, role, name, email, uid, is_active, notification_prefs) VALUES (?, ?, ?, ?, ?, 1, ?)')
    .run(MEL, 'founder', 'Mel Member', 'mel@example.test', 'uid-41', prefs);
  const d1: any = d1Over(db);
  const state = { broken: false };
  const DB = { ...d1, prepare(sql: string) {
    if (state.broken && /^\s*SELECT notification_prefs FROM users/.test(sql)) throw new Error('D1_ERROR: synthetic outage');
    return d1.prepare(sql);
  } };
  const env = { JWT_SECRET, ENVIRONMENT: 'test', DB } as any;
  const app = new Hono<any>();
  app.route('/api/notifications', notifications);
  const token = await new SignJWT({ user_id: MEL, role: 'founder' }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const get = async () => {
    const saved = [console.warn, console.error]; console.warn = () => {}; console.error = () => {};
    try {
      const res = await app.request('/api/notifications/prefs', { headers: { Authorization: `Bearer ${token}` } }, env);
      return { status: res.status, body: await res.json() as any };
    } finally { [console.warn, console.error] = saved; }
  };
  const stored = () => (db.prepare('SELECT notification_prefs AS p FROM users WHERE id = ?').get(MEL) as any).p;
  return { state, get, stored };
}

test('a failed read answers 503 with a code and our own sentence, and the stored settings are unchanged', async () => {
  const w = await world(OPTED_OUT);
  w.state.broken = true;
  const { status, body } = await w.get();
  assert.equal(status, 503);
  assert.equal(body.error, 'notification_prefs_unreadable');
  assert.equal('prefs' in body, false, 'no map to draw switches from');
  assert.match(body.message, /could not be loaded/);
  assert.doesNotMatch(JSON.stringify(body), /D1_ERROR|synthetic outage/);
  assert.equal(w.stored(), OPTED_OUT);
  w.state.broken = false;
  assert.deepEqual(await w.get(), { status: 200, body: { prefs: JSON.parse(OPTED_OUT) } }, 'a later read serves them');
});

test('an account that never saved a choice still reads as an empty map', async () => {
  const w = await world(null);
  assert.deepEqual(await w.get(), { status: 200, body: { prefs: {} } });
});
