/**
 * D10431 part 2: a founder with more ventures than D1 takes parameters (100) still reads their contacts and their
 * raise pipeline. The database here refuses a statement that binds more than 100, as D1 does. Every row is made up.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/contacts_many_ventures_10431.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import contacts from '../src/routes/contacts.ts';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { withBoundLimit } from './_d1_bound_limit.mjs';

test.after(() => removeMigratedDatabases());

const SECRET = 'unit-contacts-many-ventures-10431-secret';
const ME = 80, OTHER = 81, NONE = 82, VENTURES = 150;

function world() {
  const db = migratedDatabase();
  db.exec('PRAGMA foreign_keys = OFF');
  const user = db.prepare("INSERT INTO users (id, uid, role, founder_id, name, email, is_active) VALUES (?, ?, 'founder', ?, ?, ?, 1)");
  for (const id of [ME, OTHER, NONE]) user.run(id, `u-${id}`, 100 + id, `Founder ${id}`, `f${id}@example.test`);
  const venture = db.prepare('INSERT INTO projects (id, uid, name, founder_id) VALUES (?, ?, ?, ?)');
  const contact = db.prepare("INSERT INTO contacts (uid, project_id, audience, email, name) VALUES (?, ?, 'customer', ?, ?)");
  const prospect = db.prepare("INSERT INTO raise_prospects (uid, project_id, name) VALUES (?, ?, ?)");
  for (let i = 1; i <= VENTURES + 1; i += 1) {
    venture.run(i, `p-${i}`, `Venture ${i}`, 100 + (i > VENTURES ? OTHER : ME));
    contact.run(`c-${i}`, i, `c${i}@example.test`, `Contact ${i}`);
    prospect.run(`r-${i}`, i, `Investor ${i}`);
  }
  const app = new Hono<any>();
  app.route('/api/contacts', contacts as any);
  const env: any = { DB: withBoundLimit(d1Over(db)), JWT_SECRET: SECRET, ENVIRONMENT: 'development' };
  const get = async (who: number, path: string) => {
    const token = await new SignJWT({ user_id: who, role: 'founder' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const res = await app.request(`/api/contacts${path}`, { headers: { Authorization: `Bearer ${token}` } }, env, { waitUntil() {}, passThroughOnException() {} } as any);
    const text = await res.text();
    assert.equal(res.status, 200, text);
    return JSON.parse(text);
  };
  return { get };
}
const mine = (prefix: string) => Array.from({ length: VENTURES }, (_, i) => `${prefix}-${i + 1}`).sort();

test('contacts across 150 ventures: every one of the founder’s, and nobody else’s', async () => {
  const w = world();
  const all = await w.get(ME, '');
  assert.equal(all.total, VENTURES);
  assert.deepEqual(all.items.map((c: any) => c.uid).sort(), mine('c'));
  assert.deepEqual((await w.get(ME, '?project_id=150')).items.map((c: any) => c.uid), ['c-150'], 'a filter after the list still binds in order');
  assert.deepEqual((await w.get(OTHER, '')).items.map((c: any) => c.uid), ['c-151']);
  assert.deepEqual((await w.get(NONE, '')).items, []);
});

test('the raise pipeline across 150 ventures: every one of the founder’s, and nobody else’s', async () => {
  const w = world();
  assert.deepEqual((await w.get(ME, '/raise-prospects')).items.map((p: any) => p.uid).sort(), mine('r'));
  assert.deepEqual((await w.get(ME, '/raise-prospects?project_id=150')).items.map((p: any) => p.uid), ['r-150']);
  assert.deepEqual((await w.get(OTHER, '/raise-prospects')).items.map((p: any) => p.uid), ['r-151']);
  assert.deepEqual((await w.get(NONE, '/raise-prospects')).items, []);
});
