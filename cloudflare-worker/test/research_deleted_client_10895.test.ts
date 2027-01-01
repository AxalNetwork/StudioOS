/**
 * D10895 (#10895) — a deleted venture is not "open to you". A soft delete keeps
 * the advisor's grant, so the client list and the open-items count check the
 * venture itself, as the brief does. Invented people and ventures.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/research_deleted_client_10895.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import grants from '../src/routes/advisor_grants.ts';
import counts from '../src/routes/research_brief_note_counts.ts';

const SECRET = 'unit-test-jwt-secret-d10895-0123456789';
const ADVISOR = 921;
const app = new Hono().route('/api/advisor-grants', grants).route('/api/research', counts);
app.onError((e, c) => c.json({ detail: (e as Error).message }, 500));

function fixture() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.exec(`INSERT INTO users (id,uid,email,name,role,is_active,kyc_status) VALUES
    (${ADVISOR},'u-921','rhea@advisor.invalid','Rhea Falk','advisor',1,'approved'),
    (911,'u-911','ines@halden.invalid','Ines Varga','founder',1,'approved')`);
  db.exec("INSERT INTO projects (id,uid,name) VALUES (81,'p-halden','Halden Kiln'),(82,'p-morrow','Morrow Freight')");
  db.exec(`INSERT INTO advisor_client_grants (uid,project_id,advisor_user_id,granted_by_user_id,scope_project,status) VALUES
    ('g-81',81,${ADVISOR},911,1,'active'),('g-82',82,${ADVISOR},911,1,'active')`);
  db.exec(`INSERT INTO research_brief_notes (uid,owner_user_id,project_id,section,body,open) VALUES
    ('n-1',${ADVISOR},81,'Open','One',1),('n-2',${ADVISOR},82,'Open','Two',1),('n-3',${ADVISOR},82,'Open','Three',1)`);
  return { db, env: { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any };
}
async function get(f: ReturnType<typeof fixture>, path: string) {
  const token = await new SignJWT({ user_id: ADVISOR, role: 'advisor' }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
  const r = await app.request(path, { headers: { Authorization: `Bearer ${token}` } }, f.env);
  return { status: r.status, body: await r.json() as any };
}
const listed = async (f: ReturnType<typeof fixture>) => {
  const r = await get(f, '/api/advisor-grants/shared/list');
  assert.equal(r.status, 200);
  return r.body.items.map((i: any) => i.project_uid).sort();
};
const brief = async (f: ReturnType<typeof fixture>, uid: string) => (await get(f, `/api/advisor-grants/shared/${uid}/brief`)).status;

test('a deleted venture leaves the client list and the open-items count, as its brief is refused; another client stays', async () => {
  const f = fixture();
  assert.deepEqual(await listed(f), ['p-halden', 'p-morrow']);
  f.db.exec("UPDATE projects SET deleted_at = '2026-12-01 00:00:00' WHERE id = 82");
  assert.equal(await brief(f, 'p-morrow'), 404);
  assert.deepEqual(await listed(f), ['p-halden']);
  assert.deepEqual((await get(f, '/api/research/brief-notes/open-counts')).body, { clients: [{ project: 'p-halden', open: 1 }], total: 1 });
});

test('restoring the venture brings its live grant and its count back; nothing was revoked', async () => {
  const f = fixture();
  f.db.exec("UPDATE projects SET deleted_at = '2026-12-01 00:00:00' WHERE id = 82");
  assert.deepEqual(await listed(f), ['p-halden']);
  f.db.exec('UPDATE projects SET deleted_at = NULL WHERE id = 82');
  assert.deepEqual(await listed(f), ['p-halden', 'p-morrow']);
  assert.equal((await get(f, '/api/research/brief-notes/open-counts')).body.total, 3);
  assert.deepEqual(f.db.prepare('SELECT DISTINCT status FROM advisor_client_grants').all().map((r: any) => r.status), ['active']);
});
