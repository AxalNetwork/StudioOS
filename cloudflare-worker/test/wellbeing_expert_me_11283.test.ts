/**
 * #11283 — an expert opens their own profile: GET /experts/me.
 *
 * `/experts/:uid` is registered first and Hono runs matching handlers in that order, so it looked up an expert whose
 * uid is "me", found none and answered 404. The practice page read that as "no profile yet". Every request here goes
 * through the router.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import wellbeing from '../src/routes/wellbeing.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const MEMBER = 1, EXPERT = 3, PAUSED = 4, INVESTOR = 5;
const BASELINE = readFileSync(resolve(process.cwd(), 'cloudflare-worker/sql/schema_baseline.sql'), 'utf8');
const ddl = (name: string) => {
  const at = `\n${BASELINE}`.indexOf(`\nCREATE TABLE ${name} (`);
  assert.ok(at >= 0, `${name} is not in schema_baseline.sql`);
  return BASELINE.slice(at, BASELINE.indexOf(');', at) + 2);
};

function setup() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, role TEXT NOT NULL, email TEXT, name TEXT,
    is_active INTEGER NOT NULL DEFAULT 1, jwt_min_iat INTEGER, subscription_tier TEXT, subscription_status TEXT);`);
  for (const t of ['experts', 'expert_services', 'expert_availability', 'expert_bookings', 'expert_ratings', 'expert_profile_views']) db.exec(ddl(t));
  db.exec(`
    INSERT INTO users (id, role, email, name, subscription_tier) VALUES
      (${MEMBER}, 'founder', 'm@example.test', 'Mia Member', 'growth'), (${EXPERT}, 'advisor', 'e@example.test', 'Eve Expert', 'growth'),
      (${PAUSED}, 'advisor', 'p@example.test', 'Pat Paused', 'growth'), (${INVESTOR}, 'investor', 'i@example.test', 'Ira Investor', 'growth');
    INSERT INTO experts (id, uid, user_id, name, is_active, verified, profile_completion_pct, stripe_account_id, stripe_charges_enabled) VALUES
      (1, 'exp1', ${EXPERT}, 'Eve Expert', 1, 1, 90, 'acct_test', 1), (2, 'exp2', ${PAUSED}, 'Pat Paused', 0, 0, 40, NULL, 0);
    INSERT INTO expert_services (uid, expert_id, title, duration_minutes, price_cents, currency, is_active, sort_order) VALUES
      ('svc-b', 1, 'Deep dive', 60, 0, 'usd', 1, 2), ('svc-off', 1, 'Retired', 30, 0, 'usd', 0, 1), ('svc-other', 2, 'Not theirs', 30, 0, 'usd', 1, 1);
    INSERT INTO expert_availability (uid, expert_id, day_of_week, start_minute, end_minute) VALUES ('win-2', 1, 2, 540, 600), ('win-1', 1, 1, 540, 600), ('win-other', 2, 1, 540, 600);
  `);
  const env = { JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db) } as any;
  return async (path: string, who: number | null) => {
    const headers: Record<string, string> = {};
    if (who !== null) {
      headers.Authorization = `Bearer ${await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET))}`;
    }
    const app = new Hono();
    app.route('/api/wellbeing', wellbeing);
    app.onError((err, c) => c.json({ error: err.message }, (AUTH_ERROR_STATUSES[err.message] || 500) as any));
    const saved = [console.warn, console.log, console.info] as const;
    console.warn = console.log = console.info = () => {};
    try {
      const res = await app.request(`https://unit.test/api/wellbeing${path}`, { headers }, env);
      return { status: res.status, body: (await res.json().catch(() => null)) as any };
    } finally { [console.warn, console.log, console.info] = saved; }
  };
}

test('an expert reads their own profile, with every service, the weekly hours and the payout state', async () => {
  const r = await setup()('/experts/me', EXPERT);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.uid, r.body.name], ['exp1', 'Eve Expert']);
  assert.deepEqual(r.body.services.map((s: any) => s.uid), ['svc-off', 'svc-b'], 'a retired service is still theirs to edit');
  assert.deepEqual(r.body.availability.map((a: any) => a.uid), ['win-1', 'win-2']);
  assert.deepEqual(r.body.stripe, { account_id: 'acct_test', charges_enabled: true, payouts_enabled: false });
});

test('an expert whose profile is not listed still reads it, though no member can open it', async () => {
  const call = setup();
  const own = await call('/experts/me', PAUSED);
  assert.deepEqual([own.status, own.body?.uid], [200, 'exp2']);
  assert.equal((await call('/experts/exp2', MEMBER)).status, 404);
});

test('someone with no expert profile is told that, and no one signed out is answered', async () => {
  const call = setup();
  assert.deepEqual(await call('/experts/me', MEMBER), { status: 404, body: { detail: 'No expert profile' } });
  assert.equal((await call('/experts/me', null)).status, 401);
});

test('a profile opened by its uid still answers as before, for a member and for someone who may not see it', async () => {
  const call = setup();
  const r = await call('/experts/exp1', MEMBER);
  assert.deepEqual([r.status, r.body?.uid, r.body?.services?.map((s: any) => s.uid)], [200, 'exp1', ['svc-b']]);
  assert.ok(!('stripe' in r.body) && !('availability' in r.body), 'the owner\'s fields stay the owner\'s');
  assert.deepEqual(await call('/experts/nobody', MEMBER), { status: 404, body: { detail: 'Expert not found' } });
  assert.equal((await call('/experts/exp1', INVESTOR)).status, 403);
});
