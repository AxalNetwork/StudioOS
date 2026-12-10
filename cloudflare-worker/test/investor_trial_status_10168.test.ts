// #10168: a lapsed investor trial reads Free in its status as well as its gates, whatever the account's role.
// Synthetic rows only. Covers before expiry, after expiry while role review is pending, after approval, and the nightly run.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { aiBudgetFixture } from './_ai_budget_fixture.mjs';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import billing from '../src/routes/billing.ts';
import { downgradeExpiredInvestorTrials } from '../src/routes/investor_seats.ts';

const JWT_SECRET = 's24-10168-fixture-only-secret-0123456789abcdef';
const U = 3, OTHER = 5;
const iso = (ms: number) => new Date(ms).toISOString();
function world() {
  const f = aiBudgetFixture();
  const env = { DB: f.DB, JWT_SECRET, ENVIRONMENT: 'development', APP_URL: 'https://app.example.test' } as any;
  f.db.exec(`CREATE TABLE IF NOT EXISTS user_sessions (jti TEXT PRIMARY KEY, user_id INTEGER, factor TEXT, created_at TEXT DEFAULT (datetime('now')),
    last_step_up_at TEXT, revoked_at TEXT, expires_at TEXT, last_seen_at TEXT, ip TEXT, user_agent TEXT)`);
  return { ...f, env };
}
const app = () => { const a = new Hono(); a.onError((e: any, c) => c.json({ detail: e?.message }, AUTH_ERROR_STATUSES[e?.message] ?? 500)); a.route('/api/billing', billing); return a; };
async function status(f: any, user: number) {
  const jti = `j-${user}-${Math.random().toString(36).slice(2)}`;
  f.db.prepare("INSERT INTO user_sessions(jti,user_id,factor,created_at) VALUES(?,?, 'password', datetime('now'))").run(jti, user);
  const token = await new SignJWT({ user_id: user, jti }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const r = await app().request('/api/billing/investor/status', { headers: { Authorization: `Bearer ${token}` } }, f.env);
  const b: any = await r.json(); assert.equal(r.status, 200, JSON.stringify(b));
  return { tier: b.tier, raw_tier: b.raw_tier, status: b.status, trial_ends_at: b.trial_ends_at };
}
const row = (f: any, id: number) => ({ ...f.db.prepare('SELECT investor_tier AS tier, investor_subscription_status AS status FROM users WHERE id = ?').get(id) });
const trial = (f: any, id: number, role: string, endMs: number) =>
  f.db.prepare(`UPDATE users SET role = ?, investor_tier = 'professional', investor_subscription_status = 'trialing', investor_trial_ends_at = ? WHERE id = ?`).run(role, iso(endMs), id);
const FREE = { tier: 'free', raw_tier: 'free', status: 'free', trial_ends_at: null };

test('#10168 a live trial reads as a trial, before and through the nightly run', async () => {
  const f = world();
  await status(f, U); // the first read creates the paywall columns
  const future = Date.now() + 2 * 86400e3;
  trial(f, U, 'exploring', future);
  const live = { tier: 'professional', raw_tier: 'professional', status: 'trialing', trial_ends_at: iso(future) };
  assert.deepEqual(await status(f, U), live);
  assert.deepEqual(await downgradeExpiredInvestorTrials(f.env), { scanned: 0, downgraded: 0 });
  assert.deepEqual(await status(f, U), live);
});

test('#10168 a lapsed trial pending role review reads Free at once, and the nightly run writes it down', async () => {
  const f = world();
  await status(f, U);
  const past = Date.now() - 86400e3;
  trial(f, U, 'exploring', past);
  assert.deepEqual(await status(f, U), FREE, 'the route reports the effective status before any run');
  assert.deepEqual(row(f, U), { tier: 'professional', status: 'trialing' }, 'the route only reads');
  assert.deepEqual(await downgradeExpiredInvestorTrials(f.env), { scanned: 1, downgraded: 1 }, 'the run covers a role still under review');
  assert.deepEqual(row(f, U), { tier: 'free', status: 'free' });
  f.db.prepare(`UPDATE users SET role = 'investor' WHERE id = ?`).run(U);
  // The row keeps its recorded trial end as history; Account › Billing shows a trial end only while the status is trialing.
  assert.deepEqual(await status(f, U), { ...FREE, trial_ends_at: iso(past) }, 'approval later does not revive the trial');
});

test('#10168 a lapsed trial approved before the run reads Free, and the run still downgrades investors', async () => {
  const f = world();
  await status(f, U);
  trial(f, U, 'investor', Date.now() - 86400e3);
  assert.deepEqual(await status(f, U), FREE);
  assert.deepEqual(await downgradeExpiredInvestorTrials(f.env), { scanned: 1, downgraded: 1 });
  assert.deepEqual(row(f, U), { tier: 'free', status: 'free' });
});

test('#10168 the run leaves paid, Stripe-held and live rows alone', async () => {
  const f = world();
  await status(f, U);
  const past = Date.now() - 86400e3;
  f.db.prepare(`UPDATE users SET role = 'investor', investor_tier = 'professional', investor_subscription_status = 'active', investor_trial_ends_at = ? WHERE id = ?`).run(iso(past), U);
  trial(f, OTHER, 'exploring', Date.now() + 86400e3);
  assert.deepEqual(await downgradeExpiredInvestorTrials(f.env), { scanned: 0, downgraded: 0 });
  assert.deepEqual(row(f, U), { tier: 'professional', status: 'active' }, 'a paid row with an old trial end keeps its plan');
  assert.deepEqual(await status(f, U), { tier: 'professional', raw_tier: 'professional', status: 'active', trial_ends_at: iso(past) }, 'the route rewrites only a lapsed trialing');
  assert.deepEqual(row(f, OTHER), { tier: 'professional', status: 'trialing' });
});
