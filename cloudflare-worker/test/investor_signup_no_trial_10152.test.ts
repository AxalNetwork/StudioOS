/**
 * D10152 (#10152) — an investor sign-up starts on the Free plan.
 *
 * The owner chose B on #7003 (2026-12-09): no trial is confirmed, so `POST /api/auth/register` no longer stamps a new
 * investor with a 14-day Professional trial. Trials granted before this change keep their recorded end and lapse by
 * `licencePlans.investorPlanTier`'s expiry rule; a trialing subscription Stripe reports is not this route's.
 *
 * Driven like register_verified_d306: the real `routes/auth.ts` over HTTP, against `node:sqlite` tables sliced from
 * `schema_baseline.sql`, with `fetch` swapped for a recorder that refuses, so nothing leaves the process.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import auth from '../src/routes/auth.ts';
import { investorPlanTier } from '../src/services/licencePlans.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { tableFromBaseline, stripForeignKeys } from './_baseline.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const BASELINE = readFileSync(resolve(ROOT, 'cloudflare-worker/sql/schema_baseline.sql'), 'utf8');
const TABLES = ['users', 'user_role_review', 'user_spinout_flags', 'auth_totp', 'queue_jobs', 'email_send_log',
  'notifications_inbox', 'activity_logs', 'trust_obligations', 'onboarding_progress'];
const NOW = Date.parse('2026-12-09T12:00:00Z');

function kv() {
  const m = new Map<string, string>();
  return { async get(k: string) { return m.get(k) ?? null; }, async put(k: string, v: string) { m.set(k, v); }, async delete(k: string) { m.delete(k); } };
}
function fixture() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  for (const t of TABLES) { try { db.exec(stripForeignKeys(tableFromBaseline(BASELINE, t))); } catch { /* a table the baseline does not hold */ } }
  const env = {
    JWT_SECRET: 'unit-test-jwt-secret-10152-0123456789-abcdef', ENVIRONMENT: 'development', DB: d1Over(db),
    RATE_LIMITS: kv(), TOKENS: kv(), APP_URL: 'https://app.example.test',
  } as any;
  return { db, env };
}
async function register(env: any, body: Record<string, unknown>) {
  const real = globalThis.fetch;
  globalThis.fetch = (async () => new Response('{"error":"no network in this test"}', { status: 503 })) as typeof fetch;
  try {
    const res = await auth.fetch(new Request('http://x/register', {
      method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.52' },
      body: JSON.stringify({ turnstileToken: 'solved-challenge', defer_email: true, ...body }),
    }), env);
    return { status: res.status, body: await res.json().catch(() => ({})) as any };
  } finally { globalThis.fetch = real; }
}
const PLAN = `SELECT investor_tier, investor_subscription_status, investor_trial_ends_at, investor_dealroom_max FROM users WHERE email = ?`;
const plan = (db: any, email: string) => ({ ...db.prepare(PLAN).get(email) });
const FREE = { investor_tier: 'free', investor_subscription_status: 'free', investor_trial_ends_at: null, investor_dealroom_max: 5 };

test('an investor sign-up is created on Free: no trialing status, no trial end, Free by the plan rule', async () => {
  const { db, env } = fixture();
  const r = await register(env, { email: 'new.investor.10152@example.invalid', name: '[Investor A]', role: 'investor' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.email_deferred, true, 'the rest of the response is unchanged');
  const row = plan(db, 'new.investor.10152@example.invalid');
  assert.deepEqual(row, FREE);
  assert.equal(investorPlanTier(row, NOW), 'free');
  assert.equal((db.prepare(`SELECT suggested_role FROM user_role_review r JOIN users u ON u.id = r.user_id WHERE u.email = ?`)
    .get('new.investor.10152@example.invalid') as any)?.suggested_role, 'investor', 'the lane is still recorded as the suggested role');
});

test('a founder sign-up is unchanged: Free investor columns, the founder lane suggested', async () => {
  const { db, env } = fixture();
  const r = await register(env, { email: 'new.founder.10152@example.invalid', name: '[Founder B]', role: 'founder' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(plan(db, 'new.founder.10152@example.invalid'), FREE);
});

test('a trial granted before this change keeps its end: Professional until then, Free after', () => {
  const granted = { investor_tier: 'professional', investor_subscription_status: 'trialing', investor_trial_ends_at: '2026-12-15T00:00:00.000Z' };
  assert.equal(investorPlanTier(granted, NOW), 'professional');
  assert.equal(investorPlanTier(granted, Date.parse('2026-12-15T00:00:01Z')), 'free');
});

test('the register route holds no trial grant (source check)', () => {
  const src = readFileSync(resolve(ROOT, 'cloudflare-worker/src/routes/auth.ts'), 'utf8').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(src, /investor_subscription_status\s*=\s*'trialing'/);
  assert.doesNotMatch(src, /investor_trial_ends_at\s*=/);
});
