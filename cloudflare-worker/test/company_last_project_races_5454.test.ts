/**
 * D5454 part 7 (#5454): a permanent delete checks the last-project rule inside its own batch, and the first project of a
 * founder-licence holder whose primary role is another one is theirs. The whole schema; everyone is made up.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/company_last_project_races_5454.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { loadSchema } from './_schema_once.mjs';
import { call, envOf } from './_portfolio_d1415_fixture.ts';
import adminRoutes from '../src/routes/admin.ts';
import { sweepTrashedProjects } from '../src/services/projectTrash.ts';

const FOUNDER = 4, ADMIN = 5, DUAL = 6, COMPANY = 4, A = 14, B = 92;

function fixture() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true } as any);
  loadSchema(db);
  db.exec(`INSERT INTO founders (id, name, email) VALUES (104, 'Dee', 'dee@example.test'), (106, 'Dot', 'dot@example.test');
    INSERT INTO users (id, uid, email, name, role, founder_id) VALUES (${FOUNDER}, 'u4', 'dee@example.test', 'Dee', 'founder', 104),
      (${ADMIN}, 'u5', 'eve@example.test', 'Eve', 'admin', NULL), (${DUAL}, 'u6', 'dot@example.test', 'Dot', 'advisor', 106);
    INSERT INTO account_licences (user_id, licence, source) VALUES (${DUAL}, 'founder', 'test');
    INSERT INTO company_profiles (id, uid, company_name, slug) VALUES (${COMPANY}, 'co-west', 'Westwind', 'westwind');
    INSERT INTO user_company_links (uid, company_id, user_id, role_in_company, is_primary_admin) VALUES ('l1', ${COMPANY}, ${FOUNDER}, 'Admin', 1), ('l2', ${COMPANY}, ${ADMIN}, 'Admin', 0);
    INSERT INTO projects (id, uid, name, founder_id, company_id, slug) VALUES (${A}, 'pa', 'A', 104, ${COMPANY}, 'a'), (${B}, 'pb', 'B', 104, ${COMPANY}, 'b');
    INSERT INTO deals (project_id, status) VALUES (${A}, 'applied'), (${B}, 'applied');`);
  return db;
}
const count = (db: any, sql: string) => Number((db.prepare(sql).get() as any).n);
const live = (db: any) => count(db, `SELECT COUNT(*) AS n FROM projects WHERE company_id = ${COMPANY} AND deleted_at IS NULL`);

async function hqDelete(env: any, id: number) {
  const token = await new SignJWT({ user_id: ADMIN, role: 'admin' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(env.JWT_SECRET));
  const app = new Hono(); app.route('/api/admin', adminRoutes);
  const res = await app.request(`/api/admin/projects/${id}/hard-delete`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } }, env);
  return { status: res.status, body: await res.json() as any };
}
/** Runs `other` once, between this request's checks and its own batch. */
function during(env: any, other: (plain: any) => Promise<unknown>) {
  const inner = env.DB; let done = false;
  env.DB = { ...inner, async batch(s: any[]) { if (!done) { done = true; await other({ ...env, DB: inner }); } return inner.batch(s); } };
}

for (const [name, run] of [
  ['the HQ route', hqDelete],
  ['?hard=true', (env: any, id: number) => call(env, ADMIN, 'DELETE', `/api/projects/${id}?hard=true`)],
] as const) {
  test(`${name}: the other project goes while this permanent delete runs, so this one stays whole`, async () => {
    for (const other of [
      (env: any) => hqDelete(env, B),
      (env: any) => call(env, FOUNDER, 'DELETE', `/api/projects/${B}`),
      (env: any) => call(env, FOUNDER, 'POST', `/api/projects/${B}/move`, { company_id: null }),
    ]) {
      const db = fixture(); const env = envOf(db);
      during(env, async (plain) => { assert.equal(((await other(plain)) as any).status, 200); });
      const res = await run(env, A);
      assert.deepEqual([res.status, res.body.error], [409, 'last_project']);
      assert.deepEqual([live(db), count(db, `SELECT COUNT(*) AS n FROM deals WHERE project_id = ${A}`)], [1, 1]);
    }
  });
}

test('a project beside another goes, and the sweep still takes a company\'s last one from the trash', async () => {
  const db = fixture(); const env = envOf(db);
  assert.equal((await hqDelete(env, A)).status, 200);
  db.exec(`UPDATE projects SET deleted_at = '2026-01-01' WHERE id = ${B}`);
  assert.deepEqual(await sweepTrashedProjects(env), { scanned: 1, deleted: 1, failed: 0 });
});

test('a founder-licence holder with another primary role owns the first project, and Free\'s cap counts it', async () => {
  const db = fixture(); const env = envOf(db);
  const create = (n: string) => call(env, DUAL, 'POST', '/api/company/create', { company_name: n, first_project: { name: `${n} one` } });
  assert.equal((await create('Dot')).status, 200);
  const p = db.prepare("SELECT id, founder_id FROM projects WHERE name = 'Dot one'").get() as any;
  assert.equal(p.founder_id, 106);
  assert.equal((await call(env, DUAL, 'GET', `/api/projects/${p.id}`)).status, 200);
  assert.equal((await create('Dash')).status, 402);
});

test('a founder licence is what counts, whatever the primary role: asked, and the project is theirs to open and rename', async () => {
  for (const role of ['founder', 'advisor', 'partner', 'investor']) for (const record of [106, null]) {
    const db = fixture(); db.prepare('UPDATE users SET role = ?, founder_id = ? WHERE id = ?').run(role, record, DUAL);
    const env = envOf(db); const at = `${role}, founder record ${record}`;
    const none = await call(env, DUAL, 'POST', '/api/company/create', { company_name: 'Dot' });
    assert.deepEqual([none.status, none.body.error], [400, 'first_project_required'], at);
    const res = await call(env, DUAL, 'POST', '/api/company/create', { company_name: 'Dot', first_project: { name: 'Mine' } });
    assert.equal(res.status, 200, `${at}: ${res.text}`);
    const p = db.prepare('SELECT id, founder_id FROM projects WHERE company_id = ?').get(res.body.id) as any;
    assert.equal(p.founder_id, 106, at);
    assert.equal((await call(env, DUAL, 'GET', `/api/projects/${p.id}`)).status, 200, at);
    assert.equal((await call(env, DUAL, 'PUT', `/api/projects/${p.id}`, { name: 'Renamed' })).status, 200, at);
    assert.equal((await call(env, DUAL, 'DELETE', `/api/projects/${p.id}`)).body.error, 'last_project', at);
  }
});
