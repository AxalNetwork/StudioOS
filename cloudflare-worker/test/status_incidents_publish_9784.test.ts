/**
 * D9784 (#9784, D4860-p6 Q1 A) — publishing to /status is held to HQ Super Admins on a TOTP-minted session with a
 * recent step-up, and each publish and each update writes exactly one admin audit row. Over the full migrated
 * schema with signed requests and invented incidents only:
 *   1. an Admin who is not a Super Admin, a Super Admin whose step-up is stale, a Super Admin whose session was not
 *      minted by TOTP, and no session at all are refused, and nothing is written;
 *   2. a Super Admin with a fresh step-up publishes and updates, one audit row each;
 *   3. an update to a missing incident is a 404 refusal that writes nothing;
 *   4. a malformed body keeps its existing 400;
 *   5. the console's read names who published, refuses a failed read (503, never an empty list), and the public
 *      `GET /status` keeps its contract.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/status_incidents_publish_9784.test.ts
 */
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import publicRoutes from '../src/routes/public.ts';
import { mount as consoleMount } from '../src/routes/admin_platform_incidents.ts';

const JWT_SECRET = 'synthetic-9784-only-not-a-real-credential-0123456789';
const DDL = (() => {
  const db = new DatabaseSync(':memory:', { enableDoubleQuotedStringLiterals: true });
  loadSchema(db);
  const out = (db.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 WHEN 'view' THEN 2 ELSE 3 END").all() as any[]).map((r) => r.sql as string);
  db.close();
  return out;
})();

const app = new Hono<any>();
app.route('/api/public', publicRoutes);
app.route(consoleMount.path, consoleMount.router as any);
app.onError((err: any, c) => {
  if (err instanceof Response) return err;
  const status = AUTH_ERROR_STATUSES[err?.message ?? ''];
  return c.json({ detail: err?.message }, status ?? 500);
});

// No network: the status probes and nothing else would reach for it.
const realFetch = globalThis.fetch;
beforeEach(() => { globalThis.fetch = (async () => { throw new Error('no network in D9784'); }) as any; });
afterEach(() => { globalThis.fetch = realFetch; });

const SUPER = 1, ADMIN = 2, STALE = 3, NOT_TOTP = 4, OTHER_SUPER = 5;

function world() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  DDL.forEach((s) => db.exec(s));
  db.exec(`
    INSERT INTO users (id, uid, role, name, email, is_active, email_verified, kyc_status) VALUES
      (1, 'u-iris', 'admin', 'Iris Incident', 'iris@example.invalid', 1, 1, 'approved'),
      (2, 'u-abe', 'admin', 'Abe Admin', 'abe@example.invalid', 1, 1, 'approved'),
      (3, 'u-sol', 'admin', 'Sol Stale', 'sol@example.invalid', 1, 1, 'approved'),
      (4, 'u-mae', 'admin', 'Mae Magiclink', 'mae@example.invalid', 1, 1, 'approved'),
      (5, 'u-oda', 'admin', 'Oda Other', 'oda@example.invalid', 1, 1, 'approved');
    INSERT INTO super_admins (user_id) VALUES (1), (3), (4), (5);
    INSERT INTO user_sessions (jti, user_id, factor, created_at, last_step_up_at) VALUES
      ('s-1', 1, 'totp', datetime('now'), datetime('now')),
      ('s-2', 2, 'totp', datetime('now'), datetime('now')),
      ('s-3', 3, 'totp', datetime('now', '-3 days'), datetime('now', '-3 days')),
      ('s-4', 4, 'magic_link', datetime('now'), datetime('now')),
      ('s-5', 5, 'totp', datetime('now'), datetime('now'));
  `);
  return { db, env: { JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db) } as any };
}

async function call(env: any, method: string, path: string, as: number | null, body?: unknown) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (as != null) {
    headers.Authorization = `Bearer ${await new SignJWT({ user_id: as, jti: `s-${as}` }).setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET))}`;
  }
  const res = await app.request(path, { method, headers, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) }, env);
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json };
}

const n = (db: DatabaseSync, sql: string) => (db.prepare(sql).get() as any).n as number;
/** Every row this task's writes could leave. Audit rows are counted by action so unrelated gate logging is not. */
function rows(db: DatabaseSync) {
  return {
    incidents: n(db, 'SELECT COUNT(*) AS n FROM status_incidents'),
    updates: n(db, 'SELECT COUNT(*) AS n FROM status_incident_updates'),
    audit: n(db, "SELECT COUNT(*) AS n FROM admin_audit_log WHERE action LIKE 'status_incident_%'"),
    activity: n(db, "SELECT COUNT(*) AS n FROM activity_logs WHERE action LIKE 'status_incident_%'"),
  };
}
const NONE = { incidents: 0, updates: 0, audit: 0, activity: 0 };
const PUBLISH = { title: 'Invented: sign-in slow for a synthetic region', severity: 'major', status: 'investigating', affected_services: ['Auth'], update: 'Invented first update.' };

/** One incident that already exists, written straight to the store, so a refused update has something to miss. */
function seedIncident(db: DatabaseSync) {
  db.exec(`INSERT INTO status_incidents (id, title, status, severity, created_by) VALUES (40, 'Invented: queue backlog', 'identified', 'minor', 5)`);
  return { incidents: 1, updates: 0, audit: 0, activity: 0 };
}

test('D9784: no Super Admin write bar, no write — not a Super Admin, a stale step-up, a session not minted by TOTP, no session', async () => {
  const w = world();
  const before = seedIncident(w.db);
  for (const [who, why] of [[ADMIN, 'Super admin required'], [STALE, 'step_up_required'], [NOT_TOTP, 'TOTP required'], [null, null]] as const) {
    const p = await call(w.env, 'POST', '/api/public/status/incidents', who, PUBLISH);
    const u = await call(w.env, 'POST', '/api/public/status/incidents/40/updates', who, { status: 'resolved', body: 'Invented: fixed.' });
    for (const r of [p, u]) {
      assert.equal(r.status, who == null ? 401 : 403, `caller ${who}`);
      if (why) assert.equal(r.body.detail, why, `caller ${who}`);
    }
    assert.deepEqual(rows(w.db), before, `caller ${who} wrote nothing`);
  }
  assert.equal((w.db.prepare('SELECT status FROM status_incidents WHERE id = 40').get() as any).status, 'identified', 'the incident was not resolved by a refused update');
});

test('D9784: a Super Admin with a fresh step-up publishes and updates, one audit row each', async () => {
  const w = world();
  const p = await call(w.env, 'POST', '/api/public/status/incidents', SUPER, PUBLISH);
  assert.equal(p.status, 200);
  assert.equal(p.body.ok, true);
  const id = p.body.id;
  assert.ok(Number.isInteger(id));
  assert.deepEqual(rows(w.db), { incidents: 1, updates: 1, audit: 1, activity: 1 });
  const pub = w.db.prepare("SELECT admin_user_id, viewed_user_id, filters_json FROM admin_audit_log WHERE action = 'status_incident_published'").get() as any;
  assert.equal(pub.admin_user_id, SUPER);
  assert.deepEqual(JSON.parse(pub.filters_json), { incident_id: id, title: PUBLISH.title, severity: 'major', status: 'investigating' });

  const u = await call(w.env, 'POST', `/api/public/status/incidents/${id}/updates`, SUPER, { status: 'resolved', body: 'Invented: the synthetic region recovered.' });
  assert.deepEqual([u.status, u.body], [200, { ok: true }]);
  assert.deepEqual(rows(w.db), { incidents: 1, updates: 2, audit: 2, activity: 2 });
  const upd = w.db.prepare("SELECT admin_user_id, filters_json FROM admin_audit_log WHERE action = 'status_incident_updated'").all() as any[];
  assert.equal(upd.length, 1, 'exactly one audit row for the update');
  assert.equal(upd[0].admin_user_id, SUPER);
  assert.deepEqual(JSON.parse(upd[0].filters_json), { incident_id: id, severity: 'major', status: 'resolved' });
  assert.ok(!upd[0].filters_json.includes('recovered'), 'the update text is not copied into the audit row');
  const inc = w.db.prepare('SELECT status, resolved_at, created_by FROM status_incidents WHERE id = ?').get(id) as any;
  assert.equal(inc.status, 'resolved');
  assert.ok(inc.resolved_at);
  assert.equal(inc.created_by, SUPER);
});

test('D9784: an update to a missing incident is refused 404 with a code and writes nothing', async () => {
  const w = world();
  const before = seedIncident(w.db);
  const r = await call(w.env, 'POST', '/api/public/status/incidents/999/updates', SUPER, { status: 'monitoring', body: 'Invented: watching.' });
  assert.equal(r.status, 404);
  assert.equal(r.body.error, 'incident_not_found');
  assert.equal(r.body.message, r.body.detail);
  assert.deepEqual(rows(w.db), before);
});

test('D9784: a malformed body keeps its existing 400 and writes nothing', async () => {
  const w = world();
  const before = seedIncident(w.db);
  const cases: Array<[string, unknown, string]> = [
    ['/api/public/status/incidents', { title: '   ', severity: 'major' }, 'title required'],
    ['/api/public/status/incidents', '{not json', 'title required'],
    ['/api/public/status/incidents/abc/updates', { status: 'resolved', body: 'Invented.' }, 'invalid id'],
    ['/api/public/status/incidents/40/updates', { status: 'resolved', body: '' }, 'body required'],
    ['/api/public/status/incidents/40/updates', '{not json', 'body required'],
  ];
  for (const [path, body, detail] of cases) {
    const r = await call(w.env, 'POST', path, SUPER, body);
    assert.deepEqual([r.status, r.body], [400, { detail }], path);
  }
  assert.deepEqual(rows(w.db), before);
});

test('D9784: the console read names who published, is Super Admin only, and refuses a failed read', async () => {
  const w = world();
  seedIncident(w.db);
  w.db.exec(`INSERT INTO status_incident_updates (incident_id, status, body, created_by) VALUES (40, 'identified', 'Invented: the cause is known.', 1)`);
  w.db.exec(`INSERT INTO status_incidents (id, title, status, severity, created_by, created_at) VALUES (41, 'Invented: an old incident', 'resolved', 'minor', 1, datetime('now', '-120 days'))`);
  const r = await call(w.env, 'GET', '/api/admin/platform/incidents', OTHER_SUPER);
  assert.equal(r.status, 200);
  assert.equal(r.body.window_days, 90);
  assert.deepEqual(r.body.incidents.map((i: any) => i.id), [40], 'only the 90-day window, as /status shows');
  const [i] = r.body.incidents;
  assert.deepEqual(i.created_by, { id: OTHER_SUPER, name: 'Oda Other' });
  assert.deepEqual(i.updates.map((u: any) => [u.status, u.created_by]), [['identified', { id: SUPER, name: 'Iris Incident' }]]);

  assert.equal((await call(w.env, 'GET', '/api/admin/platform/incidents', ADMIN)).status, 403, 'an Admin who is not a Super Admin');
  assert.equal((await call(w.env, 'GET', '/api/admin/platform/incidents', null)).status, 401);

  const empty = world();
  const e = await call(empty.env, 'GET', '/api/admin/platform/incidents', SUPER);
  assert.deepEqual([e.status, e.body.incidents], [200, []], 'none published is an empty list');

  w.db.exec('DROP TABLE status_incident_updates');
  const f = await call(w.env, 'GET', '/api/admin/platform/incidents', SUPER);
  assert.equal(f.status, 503);
  assert.equal(f.body.error, 'incidents_unreadable');
  assert.ok(!('incidents' in f.body), 'a failed read is never an empty list');
});

test('D9784: the console reads updates for multiple selected incidents in chronological order', async () => {
  const w = world();
  seedIncident(w.db);
  w.db.exec(`
    INSERT INTO status_incidents (id, title, status, severity, created_by) VALUES
      (41, 'Invented: another current incident', 'monitoring', 'minor', 1);
    INSERT INTO status_incidents (id, title, status, severity, created_by, created_at) VALUES
      (42, 'Invented: outside the window', 'resolved', 'minor', 1, datetime('now', '-120 days'));
    INSERT INTO status_incident_updates (incident_id, status, body, created_by, created_at) VALUES
      (40, 'monitoring', 'Invented: later update.', 1, datetime('now')),
      (41, 'monitoring', 'Invented: other incident update.', 5, datetime('now')),
      (40, 'identified', 'Invented: earlier update.', 5, datetime('now', '-1 minute')),
      (42, 'resolved', 'Invented: old incident update.', 1, datetime('now'));
  `);
  const r = await call(w.env, 'GET', '/api/admin/platform/incidents', SUPER);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.incidents.map((i: any) => [i.id, i.updates.map((u: any) => u.body)]), [
    [41, ['Invented: other incident update.']],
    [40, ['Invented: earlier update.', 'Invented: later update.']],
  ]);
});

test('D9784: the public GET /status keeps its contract — incidents without who published them, a failed read still an empty list', async () => {
  const w = world();
  seedIncident(w.db);
  const ok = await call(w.env, 'GET', '/api/public/status', null);
  assert.equal(ok.status, 200);
  assert.deepEqual(Object.keys(ok.body).sort(), ['incidents', 'services']);
  assert.deepEqual(ok.body.incidents.map((i: any) => i.id), [40]);
  assert.ok(!('created_by' in ok.body.incidents[0]), 'the public read names no one');
  w.db.exec('DROP TABLE status_incident_updates');
  w.db.exec('DROP TABLE status_incidents');
  w.db.exec('CREATE TABLE status_incidents (id INTEGER)');
  const down = await call(w.env, 'GET', '/api/public/status', null);
  assert.equal(down.status, 200);
  assert.deepEqual(down.body.incidents, []);
});
