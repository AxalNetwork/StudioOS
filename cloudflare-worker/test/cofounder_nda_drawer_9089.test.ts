/**
 * D9089 (#9089) — the co-founder NDA drawer reads what the Worker stored and never returned: the name each party typed
 * when signing, and when and why the connection closed. A name appears only for a side that has signed; the close
 * fields only on a closed connection. Signing and closing keep D639 and D610: only the two parties sign, and the email
 * is still withheld until both have signed.
 *
 * Driven through the real router on node:sqlite with the schema_baseline tables.
 *
 * Run:
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/cofounder_nda_drawer_9089.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import cofounder from '../src/routes/cofounder.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const BASELINE = readFileSync(resolve(process.cwd(), 'cloudflare-worker/sql/schema_baseline.sql'), 'utf8');
function ddl(name: string): string {
  const at = `\n${BASELINE}`.indexOf(`\nCREATE TABLE ${name} (`);
  assert.ok(at >= 0, `${name} is no longer defined in schema_baseline.sql`);
  return BASELINE.slice(at, BASELINE.indexOf(');', at) + 2);
}
const ROLE: Record<number, string> = { 1: 'founder', 2: 'founder', 3: 'founder', 9: 'admin' };
const NAME: Record<number, string> = { 1: 'Ada', 2: 'Ben', 3: 'Cy', 9: 'Admin' };

function freshDb() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  for (const t of ['users', 'cofounder_profiles', 'cofounder_connections', 'documents']) db.exec(ddl(t));
  const u = db.prepare('INSERT INTO users (id, email, name, role, is_active) VALUES (?, ?, ?, ?, 1)');
  for (const [id, role] of Object.entries(ROLE)) u.run(Number(id), `${NAME[Number(id)].toLowerCase()}@example.test`, NAME[Number(id)], role);
  const c = db.prepare(`INSERT INTO cofounder_connections (uid, user_a_id, user_b_id, nda_signed_at_a, nda_signed_name_a, nda_signed_at_b,
    nda_signed_name_b, status, closed_at, closed_reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  c.run('c-open', 1, 2, null, null, null, null, 'pending_nda', null, null);
  // A stale name on a side with no signature must not be shown as a signature.
  c.run('c-half', 1, 3, '2026-11-01 10:00:00', 'Ada Lovelace', null, 'Cy (draft)', 'pending_nda', null, null);
  c.run('c-shut', 2, 3, null, null, null, null, 'closed', '2026-11-02 09:00:00', 'We went separate ways');
  return db;
}

const app = (() => {
  const a = new Hono();
  a.route('/api/cofounder', cofounder as any);
  a.onError((err: any, c) => {
    const st = AUTH_ERROR_STATUSES[err?.message ?? ''];
    return st ? c.json({ detail: err.message }, st) : c.json({ detail: 'Internal server error' }, 500);
  });
  return a;
})();

async function call(db: DatabaseSync, who: number, method: string, path: string, body?: unknown) {
  const tok = await new SignJWT({ user_id: who, role: ROLE[who] }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const init: RequestInit = { method, headers: { Authorization: `Bearer ${tok}`, 'content-type': 'application/json' } };
  if (body !== undefined) init.body = JSON.stringify(body);
  const res = await app.fetch(new Request(`http://x/api/cofounder${path}`, init), { JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db) } as any);
  return { status: res.status, body: await res.json().catch(() => null) as any };
}

test('D9089/D9802: a founder reads the name they typed; the other founder\'s typed name is for an admin\'s read, only for a side that has signed', async () => {
  // D9802 (#9802 item 2): the typed name is on "that founder's own copy and the admin's read", so a party never
  // reads the other's (S08's draft returned it to both). Mutations checked: names returned without the signed-at
  // guard → Cy's stale "Cy (draft)" appears; they_signed_name returned to a party → Cy's read names Ada.
  const db = freshDb();
  const ada = await call(db, 1, 'GET', '/connections/c-half');
  assert.equal(ada.status, 200);
  assert.deepEqual([ada.body.i_signed_name, ada.body.they_signed_name], ['Ada Lovelace', null]);
  const cy = await call(db, 3, 'GET', '/connections/c-half');
  assert.deepEqual([cy.body.i_signed_name, cy.body.they_signed_name], [null, null], 'Cy has not signed; Ada\'s typed name is not Cy\'s to read');
  assert.doesNotMatch(JSON.stringify(cy.body), /Cy \(draft\)|Ada Lovelace/);
  // An admin who is neither party is read as side B (Cy), so "they" is party A (Ada).
  const admin = await call(db, 9, 'GET', '/connections/c-half');
  assert.deepEqual([admin.body.i_signed_name, admin.body.they_signed_name], [null, 'Ada Lovelace']);
});

test('D9089: a closed connection says when and why; an open one carries neither', async () => {
  // Mutation checked: closed_reason never returned → the closed row's reason assert fails.
  const db = freshDb();
  const ben = await call(db, 2, 'GET', '/connections/c-shut');
  assert.deepEqual([ben.body.status, ben.body.closed_at, ben.body.closed_reason], ['closed', '2026-11-02 09:00:00', 'We went separate ways']);
  const open = await call(db, 1, 'GET', '/connections/c-open');
  assert.deepEqual([open.body.closed_at, open.body.closed_reason], [null, null]);
});

test('D9089: signing returns the typed name, closing with a reason returns it, and the email stays withheld until both sign', async () => {
  const db = freshDb();
  const signed = await call(db, 2, 'POST', '/connections/c-open/nda/sign', { accepted: true, signer_name: 'Ben Okafor' });
  assert.equal(signed.status, 200);
  assert.equal(signed.body.i_signed_name, 'Ben Okafor');
  assert.equal(signed.body.counterparty.email, null, 'one signature does not reveal the email (D610)');
  const ada = await call(db, 1, 'GET', '/connections/c-open');
  assert.equal(ada.body.they_signed_name, null, 'D9802: the other founder\'s typed name is not a party\'s to read');
  assert.ok(ada.body.they_signed_at, 'that they signed, and when, still is');
  const closed = await call(db, 1, 'DELETE', `/connections/c-open?reason=${encodeURIComponent('Timing')}`);
  assert.equal(closed.status, 200);
  assert.deepEqual([closed.body.status, closed.body.closed_reason], ['closed', 'Timing']);
  assert.ok(closed.body.closed_at);
  const again = await call(db, 1, 'POST', '/connections/c-open/nda/sign', { accepted: true, signer_name: 'Ada' });
  assert.equal(again.status, 400);
  assert.equal(again.body?.error, 'connection_closed');
});

test('D9089: the reply says whether the reader is a party, so an admin who is not one gets no sign form or Close', async () => {
  // Mutation checked: i_am_party always true → the admin's read asserts false and fails.
  const db = freshDb();
  const ada = await call(db, 1, 'GET', '/connections/c-half');
  assert.equal(ada.body.i_am_party, true);
  const admin = await call(db, 9, 'GET', '/connections/c-half');
  assert.equal(admin.status, 200);
  assert.equal(admin.body.i_am_party, false);
});
