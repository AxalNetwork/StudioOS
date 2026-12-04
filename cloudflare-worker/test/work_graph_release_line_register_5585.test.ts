/**
 * D5585 part 22 (#5585, WorkGraph P1): a Super Admin registers a release line. The real router over the full migrated
 * schema, with part 2's synthetic world.
 *
 *   1. Flag off: 404 before any D1 read. Gates: no session 401; an admin who is not a Super Admin, and a Super Admin
 *      without a TOTP step-up, are refused, and nothing is written.
 *   2. Register: a line with its audience, read back by the line list; with a project of the company and a name, the
 *      name is the line's first (seq 1) and both reads show it; a replay answers the first and adds nothing; a key reused
 *      for another audience, project or name is refused. Every attempt is an admin audit row.
 *   3. Refusals before anything is written: a bad audience, key, project id or name type; an invalid name; a project of
 *      another company or a deleted one; a company whose release records are under another tenant.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/work_graph_release_line_register_5585.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import { d1Over } from './_d1_sqlite.mjs';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { T0, clock, newLine, type W } from './_work_graph_release_world_5585.ts';
import releases from '../src/routes/admin_work_graph_releases.ts';
import { RELEASE_REFUSAL_SENTENCES } from '../src/services/workGraphReleaseAdmin.ts';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const SUPER = 1, ADMIN = 2, LAZY = 4;
const BASE = '/api/admin/work-graph/releases';
const Q = 'tenant_id=7&company_id=70';
const IN = { tenant_id: 7, company_id: 70 };
const OWN_PROJECT = 700, OTHER_PROJECT = 710, GONE_PROJECT = 701;

function fresh(): W {
  clock.t = T0;
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  const u = db.prepare('INSERT INTO users (id, role, name, email, is_active) VALUES (?, ?, ?, ?, 1)');
  u.run(SUPER, 'admin', 'Super', 'super@axal.example');
  u.run(ADMIN, 'admin', 'Admin', 'admin@axal.example');
  u.run(LAZY, 'admin', 'Lazy', 'lazy@axal.example');
  u.run(11, 'founder', 'P11', 'p11@example.test');
  db.exec(`INSERT INTO super_admins (user_id) VALUES (${SUPER}), (${LAZY})`);
  const s = db.prepare("INSERT INTO user_sessions (jti, user_id, factor, created_at, last_step_up_at) VALUES (?, ?, 'totp', datetime('now'), datetime('now'))");
  for (const id of [SUPER, ADMIN]) s.run(`s-${id}`, id);
  db.prepare("INSERT INTO user_sessions (jti, user_id, factor, created_at, last_step_up_at) VALUES (?, ?, 'magic_link', datetime('now'), NULL)").run(`s-${LAZY}`, LAZY);
  db.exec(`INSERT INTO projects (id, uid, name, founder_id, company_id) VALUES (${OWN_PROJECT}, 'p-700', 'Launch site', 11, 70);
    INSERT INTO projects (id, uid, name, founder_id, company_id) VALUES (${OTHER_PROJECT}, 'p-710', 'Elsewhere', 11, 71);
    INSERT INTO projects (id, uid, name, founder_id, company_id, deleted_at) VALUES (${GONE_PROJECT}, 'p-701', 'Gone', 11, 70, '2026-11-01T00:00:00Z');`);
  return { env: { DB: d1Over(db) } as any, db } as W;
}
function untouchable() {
  const touched: string[] = [];
  const DB = new Proxy({}, { get(_t, k) { touched.push(String(k)); throw new Error(`D1 touched: ${String(k)}`); } });
  return { DB, touched };
}

const app = new Hono<any>();
app.route(BASE, releases);
app.onError((err: any, c) => c.json({ detail: String(err?.message || '') }, String(err?.message) === 'Unauthorized' ? 401 : 403));

const token = (who: number) => new SignJWT({ user_id: who, role: 'admin', jti: `s-${who}` })
  .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
const envOf = (w: W | null, over: Record<string, unknown> = {}) => ({ JWT_SECRET, ENVIRONMENT: 'development', DB: w?.env.DB, WORK_GRAPH_RELEASE_ADMIN: 'on', ...over } as any);
async function call(env: any, method: string, path: string, opts: { who?: number | null; body?: unknown } = {}) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const who = opts.who === undefined ? SUPER : opts.who;
  if (who !== null) headers.Authorization = `Bearer ${await token(who)}`;
  const w = console.warn, e = console.error, i = console.info; console.warn = () => {}; console.error = () => {}; console.info = () => {};
  try {
    const res = await app.request(`${BASE}${path}`, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) }, env);
    return { status: res.status, body: await res.json().catch(() => null) as any };
  } finally { console.warn = w; console.error = e; console.info = i; }
}
const register = (env: any, over: Record<string, unknown>, who?: number | null) =>
  call(env, 'POST', '/lines', { who, body: { ...IN, audience: 'investors', idempotency_key: 'k', ...over } });
const n = (w: W, sql: string) => Number((w.db.prepare(sql).get() as any).n);
const lines = (w: W) => n(w, 'SELECT COUNT(*) AS n FROM work_graph_release_lines');
const names = (w: W) => w.db.prepare('SELECT line_asset_uid, seq, name, actor_user_id FROM work_graph_release_line_names ORDER BY id').all().map((r: any) => ({ ...r }));
const auditRows = (w: W) => (w.db.prepare("SELECT admin_user_id, filters_json FROM admin_audit_log WHERE action = 'work_graph_release_line_register' ORDER BY id").all() as any[])
  .map((r) => ({ admin: r.admin_user_id, ...JSON.parse(r.filters_json) }));

test('1. flag off is 404 before any D1 read; only a stepped-up Super Admin registers, and a refused one writes nothing', async () => {
  const u = untouchable();
  const off = await call(envOf(null, { DB: u.DB, WORK_GRAPH_RELEASE_ADMIN: 'yes' }), 'POST', '/lines', { body: { ...IN, audience: 'public', idempotency_key: 'k' } });
  assert.deepEqual([off.status, off.body?.error], [404, 'release_admin_off']);
  assert.deepEqual(u.touched, []);

  const w = fresh();
  const env = envOf(w);
  assert.equal((await register(env, {}, null)).status, 401);
  for (const who of [ADMIN, LAZY]) {
    const r = await register(env, { idempotency_key: `k-${who}` }, who);
    assert.ok(r.status === 401 || r.status === 403, `${who}: ${r.status}`);
  }
  assert.equal(lines(w), 0);
  assert.deepEqual(auditRows(w), [], 'a refused session is not an act');
});

test('2. register: the audience, a project of the company and a first name; a replay adds nothing; a reused key is refused', async () => {
  const w = fresh();
  const env = envOf(w);

  // Bare: an audience only. The line list shows it, unnamed.
  const bare = await register(env, { audience: 'internal', idempotency_key: 'bare' });
  assert.equal(bare.status, 200, JSON.stringify(bare.body));
  assert.deepEqual(
    ((b) => [b.audience, b.projectId, b.lineName, b.lineNameSeq, b.lineNameReason, b.replayed])(bare.body),
    ['internal', null, null, 0, 'not_recorded', false],
  );
  const listed = (await call(env, 'GET', `/lines?${Q}`)).body.lines;
  assert.deepEqual(listed.map((l: any) => [l.lineAssetUid, l.audience, l.createdByUserId, l.headManifestUid, l.manifests]),
    [[bare.body.lineAssetUid, 'internal', SUPER, null, 0]], 'never published, no manifests, created by the Super Admin');

  // With a project of the company and a name: the name is the line's first.
  const full = await register(env, { audience: 'public', project_id: OWN_PROJECT, name: '  Launch   site  ', idempotency_key: 'full' });
  assert.equal(full.status, 200, JSON.stringify(full.body));
  assert.deepEqual(((b) => [b.audience, b.projectId, b.lineName, b.lineNameSeq, b.lineNameReason])(full.body),
    ['public', OWN_PROJECT, 'Launch site', 1, null], 'whitespace made one space, as part 16 does');
  const one = (await call(env, 'GET', `/lines/${full.body.lineAssetUid}?${Q}`)).body;
  assert.deepEqual([one.lineName, one.lineNameSeq, one.lineNameSetBy], ['Launch site', 1, SUPER]);
  const inList = (await call(env, 'GET', `/lines?${Q}`)).body.lines.find((l: any) => l.lineAssetUid === full.body.lineAssetUid);
  assert.deepEqual([inList.projectId, inList.projectName, inList.lineName], [OWN_PROJECT, 'Launch site', 'Launch site'], 'the project is the company\'s own');
  const row = w.db.prepare('SELECT project_id, audience, created_by_user_id FROM work_graph_release_lines WHERE line_asset_uid = ?').get(full.body.lineAssetUid) as any;
  assert.deepEqual({ ...row }, { project_id: OWN_PROJECT, audience: 'public', created_by_user_id: SUPER });
  assert.deepEqual(names(w), [{ line_asset_uid: full.body.lineAssetUid, seq: 1, name: 'Launch site', actor_user_id: SUPER }]);

  // A replay answers the first and adds nothing.
  const again = await register(env, { audience: 'public', project_id: OWN_PROJECT, name: 'Launch site', idempotency_key: 'full' });
  assert.deepEqual([again.status, again.body.lineAssetUid, again.body.lineName, again.body.lineNameSeq, again.body.replayed],
    [200, full.body.lineAssetUid, 'Launch site', 1, true]);
  assert.equal(lines(w), 2);
  assert.equal(names(w).length, 1);

  // The key reused for another audience, project or name.
  for (const over of [{ audience: 'partners' }, { project_id: null }, { name: 'Another name' }]) {
    const r = await register(env, { audience: 'public', project_id: OWN_PROJECT, name: 'Launch site', idempotency_key: 'full', ...over });
    assert.deepEqual([r.status, r.body.error], [409, 'idempotency_conflict'], JSON.stringify(over));
  }
  assert.equal(lines(w), 2);
  assert.equal(names(w).length, 1);

  // A rename later is part 16's, from seq 1.
  const renamed = await call(env, 'PUT', `/lines/${full.body.lineAssetUid}/name`, { body: { ...IN, name: 'Launch site v2', expected_seq: 1, idempotency_key: 'rn' } });
  assert.deepEqual([renamed.status, renamed.body.lineNameSeq], [200, 2]);

  assert.deepEqual(auditRows(w).map((a) => [a.admin, a.outcome, a.audience, a.project_id, a.named ?? null, a.replayed ?? null]), [
    [SUPER, 'registered', 'internal', null, false, false],
    [SUPER, 'registered', 'public', OWN_PROJECT, true, false],
    [SUPER, 'registered', 'public', OWN_PROJECT, true, true],
    [SUPER, 'idempotency_conflict', 'partners', OWN_PROJECT, null, null],
    [SUPER, 'idempotency_conflict', 'public', null, null, null],
    [SUPER, 'idempotency_conflict', 'public', OWN_PROJECT, null, null],
  ]);
});

test('3. refusals before anything is written: the body, the name, the project and the tenant', async () => {
  const w = fresh();
  const env = envOf(w);

  // Malformed bodies: refused, and not audited (the scope or the body could not be read).
  for (const over of [{ audience: 'everyone' }, { audience: undefined }, { idempotency_key: '' }, { idempotency_key: 7 },
    { project_id: 0 }, { project_id: 'p-700' }, { name: 12 }]) {
    const r = await register(env, over);
    assert.deepEqual([r.status, r.body.error], [400, 'malformed'], JSON.stringify(over));
  }
  assert.equal((await register(env, { company_id: 'x' })).status, 400);

  // An invalid name is refused before the line exists.
  for (const name of ['', '   ', 'x'.repeat(121), 'bad\u0007name', 'right‮left']) {
    const r = await register(env, { name, idempotency_key: `n-${name.length}` });
    assert.deepEqual([r.status, r.body.error, r.body.message], [400, 'line_name_invalid', RELEASE_REFUSAL_SENTENCES.line_name_invalid], JSON.stringify(name));
  }

  // A project of another company, a deleted one, one that does not exist.
  for (const project_id of [OTHER_PROJECT, GONE_PROJECT, 999]) {
    const r = await register(env, { project_id, idempotency_key: `p-${project_id}` });
    assert.deepEqual([r.status, r.body.error, r.body.ids], [400, 'unknown_project', [String(project_id)]]);
    assert.match(r.body.message, /not one of this company’s projects/);
  }
  assert.equal(lines(w), 0);
  assert.deepEqual(names(w), []);

  // Company 70's release records are under tenant 7 once it has a line there: tenant 8 is another tenant.
  await newLine(w, 'line-t7');
  const t8 = await register(env, { tenant_id: 8, idempotency_key: 't8' });
  assert.deepEqual([t8.status, t8.body.error], [403, 'wrong_tenant']);
  assert.equal(lines(w), 1);

  assert.deepEqual(auditRows(w).map((a) => a.outcome), [
    'line_name_invalid', 'line_name_invalid', 'line_name_invalid', 'line_name_invalid', 'line_name_invalid',
    'unknown_project', 'unknown_project', 'unknown_project', 'wrong_tenant',
  ], 'every refused act is audited; malformed bodies are not acts');
});

test('4. part 23: the projects a new line may name are the company\'s own, not deleted, by name; Super Admin only', async () => {
  const w = fresh();
  const env = envOf(w);
  w.db.exec(`INSERT INTO projects (id, uid, name, founder_id, company_id) VALUES (702, 'p-702', 'Annual report', 11, 70)`);
  const r = await call(env, 'GET', `/projects?${Q}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.projects, [{ id: 702, name: 'Annual report' }, { id: OWN_PROJECT, name: 'Launch site' }],
    'company 70 only, the deleted one left out, by name');
  assert.deepEqual(Object.keys(r.body).sort(), ['cost', 'ok', 'projects', 'scope']);
  assert.deepEqual((await call(env, 'GET', '/projects?tenant_id=7&company_id=71')).body.projects, [{ id: OTHER_PROJECT, name: 'Elsewhere' }]);
  assert.equal((await call(env, 'GET', '/projects?tenant_id=7')).status, 400);
  assert.ok([401, 403].includes((await call(env, 'GET', `/projects?${Q}`, { who: ADMIN })).status), 'a plain admin reads nothing');
  assert.equal((await call(env, 'GET', `/projects?${Q}`, { who: null })).status, 401);
  const u = untouchable();
  assert.deepEqual((await call(envOf(null, { DB: u.DB, WORK_GRAPH_RELEASE_ADMIN: 'off' }), 'GET', `/projects?${Q}`)).body?.error, 'release_admin_off');
  assert.deepEqual(u.touched, []);
});
