/**
 * #9792 (D9792): capacity alert follow-ups, against real node:sqlite.
 *
 *   1. The alerts read returns who muted, by name, to a Super Admin; a mute
 *      whose person is gone keeps the id and names no one.
 *   2. Unmute without a step-up (a TOTP session older than 15 minutes) is
 *      refused, and the episode and both audit stores are unchanged. So are a
 *      plain admin's, and a Super Admin's on a password session.
 *   3. Unmute with a step-up clears the mute and writes exactly one
 *      `admin_audit_log` row, which records the mute it lifted. A second
 *      unmute is 409 and writes nothing; a cleared or unknown episode is 404.
 *   4. The notice a sweep stores links to that episode on the Capacity console.
 *
 * Tables come from schema_baseline.sql and the capacity migration off disk,
 * as advisory_refunds_resolve_5305.test.ts does. Every person here is invented.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/capacity_alert_unmute_9792.test.ts
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import platform from '../src/routes/admin_platform.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { alertNotice, sweepPlatformCapacity } from '../src/services/platformCapacityHistory.ts';
import { GB } from '../src/services/platformCapacity.ts';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const HOLDER = 901;      // a Super Admin
const OTHER = 902;       // a second Super Admin, who set the mute
const PLAIN_ADMIN = 903; // an admin without the elevation
const GONE = 904;        // a Super Admin whose account no longer exists

const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');
const BASELINE = read('cloudflare-worker/sql/schema_baseline.sql');
const CAPACITY = read('cloudflare-worker/sql/migrations/202611072340_platform_capacity_history.sql');
function ddl(name: string): string {
  const at = `\n${BASELINE}`.indexOf(`\nCREATE TABLE ${name} (`);
  assert.ok(at >= 0, `${name} is no longer defined in schema_baseline.sql`);
  return BASELINE.slice(at, BASELINE.indexOf(');', at) + 2);
}

const coerce = (a: any[]) => a.map((v) => (v === undefined ? null : v === true ? 1 : v === false ? 0 : v));
function makeD1(db: InstanceType<typeof DatabaseSync>) {
  return {
    prepare(sql: string) {
      let b: any[] = [];
      const api: any = {
        bind: (...x: any[]) => { b = coerce(x); return api; },
        async first() { return db.prepare(sql).get(...b) ?? null; },
        async all() { return { results: db.prepare(sql).all(...b) }; },
        async run() {
          const r = db.prepare(sql).run(...b);
          return { meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) } };
        },
      };
      return api;
    },
    async exec(sql: string) { db.exec(sql); return { count: 0, duration: 0 }; },
    async batch(x: any[]) {
      db.exec('SAVEPOINT d1_batch');
      try {
        const out = [];
        for (const st of x || []) out.push(await st.run());
        db.exec('RELEASE d1_batch');
        return out;
      } catch (e) {
        db.exec('ROLLBACK TO d1_batch'); db.exec('RELEASE d1_batch');
        throw e;
      }
    },
  };
}

// The route, the step-up check and the JWT all read Date: one frozen instant keeps
// every mute and session in this file on the same side of "now" (D5614).
mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-05T12:00:00Z') });

const FUTURE = () => new Date(Date.now() + 24 * 3_600_000).toISOString();
const PAST = () => new Date(Date.now() - 3_600_000).toISOString();

function freshDb() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  for (const t of ['users', 'super_admins', 'user_sessions', 'activity_logs', 'admin_audit_log', 'notifications', 'notifications_inbox']) db.exec(ddl(t));
  db.exec(CAPACITY);
  const u = db.prepare('INSERT INTO users (id, role, name, email) VALUES (?, ?, ?, ?)');
  u.run(HOLDER, 'admin', 'Synthetic Holder', 'holder@example.invalid');
  u.run(OTHER, 'admin', 'Synthetic Muter', 'muter@example.invalid');
  u.run(PLAIN_ADMIN, 'admin', 'Synthetic Admin', 'admin@example.invalid');
  for (const id of [HOLDER, OTHER]) db.prepare('INSERT INTO super_admins (user_id) VALUES (?)').run(id);
  const s = db.prepare('INSERT INTO user_sessions (user_id, jti, factor, created_at) VALUES (?, ?, ?, ?)');
  s.run(HOLDER, 'totp-fresh', 'totp', new Date().toISOString().replace('T', ' ').slice(0, 19));
  s.run(HOLDER, 'totp-stale', 'totp', '2026-01-01 00:00:00');   // signed in with TOTP long ago, no step-up since
  s.run(HOLDER, 'password', 'password', new Date().toISOString().replace('T', ' ').slice(0, 19));
  s.run(PLAIN_ADMIN, 'totp-plain', 'totp', new Date().toISOString().replace('T', ' ').slice(0, 19));
  const a = db.prepare(`INSERT INTO platform_capacity_alerts (id, scope, metric_key, severity, state, opened_at, last_seen_at, last_value,
    cleared_at, muted_until, muted_by, mute_reason) VALUES (?, 'hq', ?, 'warning', ?, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z', 6, ?, ?, ?, ?)`);
  a.run(1, 'd1.size_bytes', 'open', null, FUTURE(), OTHER, 'Planned migration this week');
  a.run(2, 'queue.job.backlog_messages', 'open', null, null, null, null);
  a.run(3, 'queue.agent.oldest_age_seconds', 'cleared', new Date().toISOString(), FUTURE(), OTHER, 'Known backlog');
  a.run(4, 'd1.size_ratio', 'open', null, PAST(), OTHER, 'Expired mute');
  a.run(5, 'queue.agent.backlog_messages', 'open', null, FUTURE(), GONE, 'Muted by a removed account');
  return db;
}

const envFor = (db: InstanceType<typeof DatabaseSync>) => ({ JWT_SECRET, ENVIRONMENT: 'development', DB: makeD1(db) }) as any;

async function token(userId: number, jti: string): Promise<string> {
  return new SignJWT({ user_id: userId, role: 'admin', jti })
    .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(JWT_SECRET));
}

const app = new Hono<any>();
app.route('/', platform);
app.onError((err: any, c) => {
  const s = AUTH_ERROR_STATUSES[String(err?.message || '')];
  if (s) return c.json({ detail: err.message }, s);
  throw err;
});

async function call(env: any, path: string, { as = HOLDER, jti = 'totp-fresh', method = 'POST' } = {}) {
  const res = await app.request(path, { method, headers: { Authorization: `Bearer ${await token(as, jti)}` } }, env);
  return { status: res.status, body: await res.json().catch(() => ({})) as any };
}
const unmute = (env: any, id: number | string, opts = {}) => call(env, `/capacity/alerts/${id}/unmute`, opts);

/** Everything an unmute could change: the episodes' mute columns and both audit stores. */
function snapshot(db: InstanceType<typeof DatabaseSync>) {
  return {
    alerts: db.prepare('SELECT id, muted_until, muted_by, mute_reason FROM platform_capacity_alerts ORDER BY id').all().map((r) => ({ ...r })),
    audit: (db.prepare('SELECT COUNT(*) AS n FROM admin_audit_log').get() as any).n,
    activity: (db.prepare('SELECT COUNT(*) AS n FROM activity_logs').get() as any).n,
  };
}

test('#9792: the alerts read names who muted, to a Super Admin; a removed account keeps its id and no name', async () => {
  const db = freshDb();
  const env = envFor(db);
  const res = await call(env, '/capacity/alerts', { method: 'GET', jti: 'password' });
  assert.equal(res.status, 200);
  const byId = new Map([...res.body.open, ...res.body.cleared].map((a: any) => [a.id, a]));
  assert.equal(byId.get(1).muted_by, 'Synthetic Muter');
  assert.equal(byId.get(1).muted_by_id, OTHER);
  assert.equal(byId.get(1).muted, true);
  assert.equal(byId.get(2).muted_by, null, 'never muted: no one');
  assert.equal(byId.get(3).muted_by, 'Synthetic Muter', 'a cleared episode keeps who muted it');
  assert.equal(byId.get(5).muted_by, null, 'the account is gone: no name is made up');
  assert.equal(byId.get(5).muted_by_id, GONE);
  // A plain admin reads nothing.
  assert.equal((await call(env, '/capacity/alerts', { method: 'GET', as: PLAIN_ADMIN, jti: 'totp-plain' })).status, 403);
});

test('#9792: unmute without a step-up is refused and writes nothing; so is a plain admin\'s and a password session\'s', async () => {
  const db = freshDb();
  const env = envFor(db);
  const before = snapshot(db);
  const stale = await unmute(env, 1, { jti: 'totp-stale' });
  assert.equal(stale.status, 403);
  assert.equal(stale.body.detail, 'step_up_required', 'the refusal is the step-up, not the role or the factor');
  assert.deepEqual(snapshot(db), before, 'no mute lifted, no audit row, no activity row');
  const plain = await unmute(env, 1, { as: PLAIN_ADMIN, jti: 'totp-plain' });
  assert.equal(plain.status, 403);
  const pw = await unmute(env, 1, { jti: 'password' });
  assert.equal(pw.status, 403);
  assert.deepEqual(snapshot(db), before);
});

test('#9792: unmute with a step-up clears the mute and writes exactly one audit row naming the mute it lifted', async () => {
  const db = freshDb();
  const env = envFor(db);
  const before = snapshot(db);
  const ok = await unmute(env, 1);
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body, { ok: true, id: 1, muted: false });
  const row = db.prepare('SELECT muted_until, muted_by, mute_reason, state FROM platform_capacity_alerts WHERE id = 1').get() as any;
  assert.deepEqual({ ...row }, { muted_until: null, muted_by: null, mute_reason: null, state: 'open' }, 'still open, still tracked');
  const audit = db.prepare('SELECT admin_user_id, action, filters_json FROM admin_audit_log').all() as any[];
  assert.equal(audit.length, 1, 'one audit row');
  assert.equal(audit[0].admin_user_id, HOLDER);
  assert.equal(audit[0].action, 'platform_capacity_alert_unmuted');
  const details = JSON.parse(audit[0].filters_json);
  assert.equal(details.alert_id, 1);
  assert.equal(details.was_muted_by, OTHER);
  assert.equal(details.was_reason, 'Planned migration this week');
  assert.equal(details.was_muted_until, before.alerts[0].muted_until);
  // The other episodes are untouched.
  assert.deepEqual(snapshot(db).alerts.slice(1), before.alerts.slice(1));

  // A second unmute: 409, and still one audit row.
  const again = await unmute(env, 1);
  assert.equal(again.status, 409);
  assert.equal(again.body.error, 'alert_not_muted');
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM admin_audit_log').get() as any).n, 1);
});

test('#9792: not muted, mute ran out, cleared, unknown or a bad id: refused, nothing written', async () => {
  const db = freshDb();
  const env = envFor(db);
  const before = snapshot(db);
  const cases: Array<[number | string, number, string]> = [
    [2, 409, 'alert_not_muted'], [4, 409, 'alert_not_muted'], [3, 404, 'alert_not_found'], [99, 404, 'alert_not_found'], ['x', 404, 'alert_not_found'],
  ];
  for (const [id, status, code] of cases) {
    const r = await unmute(env, id);
    assert.equal(r.status, status, `episode ${id}`);
    assert.equal(r.body.error, code, `episode ${id}`);
    assert.equal(typeof r.body.message, 'string');
  }
  assert.deepEqual(snapshot(db), before);
});

test('#9792: an unreadable store is 503 and writes nothing', async () => {
  const db = freshDb();
  const env = envFor(db);
  const before = snapshot(db);
  const broken = { ...env, DB: { ...env.DB, batch: async () => { throw new Error('D1 down'); } } };
  const r = await unmute(broken, 1);
  assert.equal(r.status, 503);
  assert.equal(r.body.error, 'store_unavailable');
  assert.doesNotMatch(JSON.stringify(r.body), /D1 down/, 'the raw error is never sent');
  assert.deepEqual(snapshot(db), before);
});

test('#9792: the notice links to that episode on the Capacity console', async () => {
  assert.equal(alertNotice({ kind: 'open', key: 'd1.size_bytes', severity: 'critical', value: 1 } as any, 'D1 database size', 42).link,
    '/admin/platform/capacity?alert=42');
  assert.equal(alertNotice({ kind: 'clear', id: 7, key: 'd1.size_bytes', value: 1 } as any, 'D1 database size', 7).link,
    '/admin/platform/capacity?alert=7');

  // A real sweep: the stored notice carries the id of the episode it opened.
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  for (const t of ['users', 'super_admins', 'notifications', 'notifications_inbox']) db.exec(ddl(t));
  db.exec(CAPACITY);
  db.prepare('INSERT INTO users (id, role, name, email) VALUES (?, ?, ?, ?)').run(HOLDER, 'admin', 'Synthetic Holder', 'holder@example.invalid');
  db.prepare('INSERT INTO super_admins (user_id) VALUES (?)').run(HOLDER);
  const d1 = makeD1(db);
  let size = 8 * GB;
  const DB = new Proxy(d1, {
    get(t: any, k) {
      if (k !== 'prepare') return t[k];
      return (sql: string) => sql === 'SELECT 1' ? { run: async () => ({ meta: { size_after: size } }) } : t.prepare(sql);
    },
  });
  const env = { DB } as any;
  const t0 = new Date('2026-12-05T04:11:00Z');
  await sweepPlatformCapacity(env, t0, { snapshot: true });
  await sweepPlatformCapacity(env, new Date(t0.getTime() + 3_600_000));
  const open = db.prepare(`SELECT id FROM platform_capacity_alerts WHERE metric_key = 'd1.size_bytes' AND state = 'open'`).get() as any;
  assert.ok(open, 'the sweep opened an episode');
  const links = db.prepare('SELECT link FROM notifications_inbox WHERE user_id = ?').all(HOLDER).map((r: any) => r.link);
  assert.ok(links.length >= 1);
  assert.ok(links.includes(`/admin/platform/capacity?alert=${open.id}`), `links: ${links.join(', ')}`);
  for (const l of links) assert.match(l, /^\/admin\/platform\/capacity\?alert=\d+$/);

});
