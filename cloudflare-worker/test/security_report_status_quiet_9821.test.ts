/**
 * #9821 (HC17) — HQ changing a security report's status tells the member nothing new. The member reads the change
 * on /help/tickets (Your security reports) the next time they look; no notification, email or outbound request is
 * made for them. Filing still notices the Super Admins (D9823), and that is the only notification here.
 *
 * Through the mounted Worker over a migrated database. Every person and report is made up.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/security_report_status_quiet_9821.test.ts
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';
import worker from '../src/index.ts';
import type { Env } from '../src/types.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';
import { setRequestMetricDrawForTests } from '../src/middleware/observability.ts';

const secret = 'security-report-quiet-fixture-'.repeat(3);
const MEMBER = 51, SUPER = 61;
const sign = (claims: Record<string, unknown>) => new SignJWT(claims).setProtectedHeader({ alg: 'HS256' })
  .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(secret));

after(removeMigratedDatabases);
// The request metric is sampled one in ten (D9202). Keep every row here, so the
// table this test expects to grow grows on every run instead of 57% of them.
setRequestMetricDrawForTests(() => 0);
after(() => setRequestMetricDrawForTests());

/** Rows per table, for every table of the database. */
function counts(db: any): Record<string, number> {
  const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as any[]).map((r) => String(r.name));
  return Object.fromEntries(names.map((n) => [n, Number((db.prepare(`SELECT count(*) AS n FROM "${n}"`).get() as any).n)]));
}
const changed = (a: Record<string, number>, b: Record<string, number>) => Object.keys(b).filter((k) => a[k] !== b[k]).sort();

test('HQ moving a report through every status sends the member no notification, email or request', async (t) => {
  const db = migratedDatabase();
  t.after(() => db.close());
  const user = db.prepare('INSERT INTO users (id, uid, role, name, email, is_active) VALUES (?, ?, ?, ?, ?, 1)');
  user.run(MEMBER, 'fixture-member', 'founder', '[Sample Member]', 'member@example.invalid');
  user.run(SUPER, 'fixture-super', 'admin', '[Sample HQ]', 'hq@example.invalid');
  db.prepare('INSERT INTO super_admins (user_id) VALUES (?)').run(SUPER);
  const session = db.prepare("INSERT INTO user_sessions (user_id, jti, factor, assurance_level, created_at) VALUES (?, ?, 'totp', 'totp', datetime('now', '-1 second'))");
  session.run(MEMBER, 'quiet-member');
  session.run(SUPER, 'quiet-super');
  const tokens = { [MEMBER]: await sign({ user_id: MEMBER, jti: 'quiet-member' }), [SUPER]: await sign({ user_id: SUPER, jti: 'quiet-super' }) };
  const env = { DB: d1Over(db), JWT_SECRET: secret, ENVIRONMENT: 'development', APP_URL: 'https://unit.test', RATE_LIMITS: memKV(), TOKENS: memKV() } as unknown as Env;
  const outbound = t.mock.method(globalThis, 'fetch', async () => new Response('{}', { status: 599 }));
  const queued: unknown[] = [];
  const spyQueue = { send: async (m: unknown) => { queued.push(m); }, sendBatch: async (ms: unknown[]) => { queued.push(...ms); } };
  for (const k of ['EMAIL_QUEUE', 'NOTIFY_QUEUE', 'JOBS', 'QUEUE']) (env as any)[k] = spyQueue;
  async function call(who: number, method: string, path: string, body?: unknown) {
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil(p: Promise<unknown>) { pending.push(p); }, passThroughOnException() {} } as ExecutionContext;
    const res = await worker.fetch(new Request(new URL(path, 'https://unit.test'), {
      method, headers: { 'content-type': 'application/json', authorization: `Bearer ${tokens[who]}` }, body: body === undefined ? undefined : JSON.stringify(body),
    }), env, ctx);
    await Promise.all(pending);
    const text = await res.text();
    return { status: res.status, body: JSON.parse(text), text };
  }

  const filed = await call(MEMBER, 'POST', '/api/help/security-reports', { affected: '[Sample page]', what_happened: '[A made-up observation.]' });
  assert.equal(filed.status, 201, filed.text);
  const uid = filed.body.uid as string;
  const notices = () => (db.prepare('SELECT user_id, kind FROM notifications ORDER BY id').all() as any[]).map((r) => ({ ...r }));
  assert.deepEqual(notices(), [{ user_id: SUPER, kind: 'security_report' }], 'filing notices HQ only');

  const before = counts(db);
  const lastActivity = Number((db.prepare('SELECT coalesce(max(id), 0) AS n FROM activity_logs').get() as any).n);
  const fetchesBefore = outbound.mock.callCount();
  for (const status of ['acknowledged', 'resolved', 'closed', 'open']) {
    const r = await call(SUPER, 'PATCH', `/api/admin/security/reports/${uid}`, { status });
    assert.equal(r.status, 200, `${status}: ${r.text}`);
    const mine = await call(MEMBER, 'GET', '/api/help/security-reports/mine');
    assert.equal(mine.body.items.find((i: any) => i.uid === uid)?.status, status, 'the member reads the change on the page');
  }
  assert.deepEqual(notices(), [{ user_id: SUPER, kind: 'security_report' }], 'no notification for the member, or anyone, on a status change');
  assert.equal(outbound.mock.callCount(), fetchesBefore, 'no outbound request');
  assert.deepEqual(queued, [], 'nothing queued');
  // Besides the report's own row, only logs grew: HQ's audit trail and the request log. Request metrics are sampled
  // (D9202, one request in REQUEST_METRIC_SAMPLE_EVERY), so system_metrics may or may not grow (#10195: the merge-queue
  // run of 2026-12-12 sampled none of these eight requests); when it does, it holds only request rows.
  const grew = changed(before, counts(db));
  assert.deepEqual(grew.filter((n) => n !== 'system_metrics'), ['activity_logs', 'admin_audit_log']);
  const metricNames = (db.prepare('SELECT DISTINCT metric_name AS n FROM system_metrics').all() as any[]).map((r) => r.n);
  assert.ok(metricNames.every((n) => n === 'request'), `only request metrics were written: ${metricNames.join(', ')}`);
  const memberLines = (db.prepare('SELECT action FROM activity_logs WHERE id > ? AND user_id = ?').all(lastActivity, MEMBER) as any[]).map((r) => r.action);
  assert.deepEqual([...new Set(memberLines)], ['http_get'], 'the member\'s only lines are their own reads');
});
