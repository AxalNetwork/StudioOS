// #10168 (owner answer C): a lapsed investor trial reads Free in its status as well as its gates, whatever the role, and
// the nightly run writes it down for every role. Synthetic rows only.
//
// Clock: the route and the session token read a mocked `Date` fixed at NOW. The nightly run compares in SQLite against
// its own clock, which no mock reaches, so every row the run reads carries a literal date that is lapsed (before NOW) or
// live (LIVE, far after any real date) on both clocks. Rows within a millisecond of NOW are read through the route only.
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { aiBudgetFixture } from './_ai_budget_fixture.mjs';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import billing from '../src/routes/billing.ts';
import { downgradeExpiredInvestorTrials } from '../src/routes/investor_seats.ts';
import { investorPlanTier } from '../src/services/licencePlans.ts';

const JWT_SECRET = 's24-10168-fixture-only-secret-0123456789abcdef';
const NOW = Date.parse('2026-12-10T12:00:00.000Z');
const LAPSED = '2026-12-09T12:00:00.000Z';
const LIVE = '2999-01-01T00:00:00.000Z';
const U = 3, OTHER = 5;
const ROLES = ['admin', 'founder', 'partner', 'exploring', 'advisor', 'investor'];
const FREE = { tier: 'free', raw_tier: 'free', status: 'free', trial_ends_at: null };

function world(t: TestContext) {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const f = aiBudgetFixture();
  const env = { DB: f.DB, JWT_SECRET, ENVIRONMENT: 'development', APP_URL: 'https://app.example.test' } as any;
  f.db.exec(`CREATE TABLE IF NOT EXISTS user_sessions (jti TEXT PRIMARY KEY, user_id INTEGER, factor TEXT, created_at TEXT,
    last_step_up_at TEXT, revoked_at TEXT, expires_at TEXT, last_seen_at TEXT, ip TEXT, user_agent TEXT)`);
  return { ...f, env };
}
const app = () => { const a = new Hono(); a.onError((e: any, c) => c.json({ detail: e?.message }, AUTH_ERROR_STATUSES[e?.message] ?? 500)); a.route('/api/billing', billing); return a; };
let seq = 0;
async function status(f: any, user: number) {
  const jti = `j-${user}-${++seq}`;
  f.db.prepare("INSERT INTO user_sessions(jti,user_id,factor,created_at) VALUES(?,?,'password',?)").run(jti, user, new Date(NOW).toISOString());
  const token = await new SignJWT({ user_id: user, jti }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const r = await app().request('/api/billing/investor/status', { headers: { Authorization: `Bearer ${token}` } }, f.env);
  const b: any = await r.json(); assert.equal(r.status, 200, JSON.stringify(b));
  return { tier: b.tier, raw_tier: b.raw_tier, status: b.status, trial_ends_at: b.trial_ends_at };
}
const COLS = 'investor_tier AS tier, investor_subscription_status AS status, investor_trial_ends_at AS ends';
const row = (f: any, id: number) => ({ ...f.db.prepare(`SELECT ${COLS} FROM users WHERE id = ?`).get(id) });
const plan = (f: any, id: number) => ({ ...f.db.prepare('SELECT investor_tier, investor_subscription_status, investor_trial_ends_at FROM users WHERE id = ?').get(id) });
const trial = (f: any, id: number, role: string, ends: string) =>
  f.db.prepare(`UPDATE users SET role = ?, investor_tier = 'professional', investor_subscription_status = 'trialing', investor_trial_ends_at = ? WHERE id = ?`).run(role, ends, id);
const setRole = (f: any, id: number, role: string) => f.db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, id);
const liveRead = (ends: string) => ({ tier: 'professional', raw_tier: 'professional', status: 'trialing', trial_ends_at: ends });

test('#10168 04/05: a trial ending a millisecond after now is live, and at the end itself it reads Free, as the gates do', async (t) => {
  const f = world(t);
  await status(f, U); // the first read creates the paywall columns
  const before = new Date(NOW + 1).toISOString(), at = new Date(NOW).toISOString();
  trial(f, U, 'exploring', before);
  assert.deepEqual(await status(f, U), liveRead(before), '04: pending review, just before the end');
  assert.equal(investorPlanTier(plan(f, U), NOW), 'professional', '04: the gate agrees');
  trial(f, U, 'exploring', at);
  assert.deepEqual(await status(f, U), FREE, '05: at the end the status reads Free');
  assert.equal(investorPlanTier(plan(f, U), NOW), 'free', '05: the gate reads Free at the same instant (ends <= now)');
});

test('#10168 06/07/08: a lapsed trial reads Free before the run, the run writes it down for every role, and a second run changes nothing', async (t) => {
  const f = world(t);
  await status(f, U);
  const ids = ROLES.map((_, i) => 10 + i);
  ROLES.forEach((role, i) => trial(f, ids[i], role, LAPSED));
  for (const id of ids) assert.deepEqual(await status(f, id), FREE, `06: user ${id} reads Free before the run`);
  for (const id of ids) assert.deepEqual(row(f, id), { tier: 'professional', status: 'trialing', ends: LAPSED }, '06: the route only reads');

  assert.deepEqual(await downgradeExpiredInvestorTrials(f.env), { scanned: ROLES.length, downgraded: ROLES.length }, '07: every role');
  for (const id of ids) assert.deepEqual(row(f, id), { tier: 'free', status: 'free', ends: LAPSED }, '07: tier and status written, the end kept');
  const after = ids.map((id) => row(f, id));

  assert.deepEqual(await downgradeExpiredInvestorTrials(f.env), { scanned: 0, downgraded: 0 }, '08: the second run finds nothing');
  assert.deepEqual(ids.map((id) => row(f, id)), after, '08: and changes nothing');
  // The row keeps its recorded end as history. Account › Billing shows a trial end only while the status is trialing.
  for (const id of ids) assert.deepEqual(await status(f, id), { ...FREE, trial_ends_at: LAPSED });
});

test('#10168 09: approval after the trial ended does not bring it back, before or after the run', async (t) => {
  const f = world(t);
  await status(f, U);
  trial(f, U, 'exploring', LAPSED);
  setRole(f, U, 'investor');
  assert.deepEqual(await status(f, U), FREE, 'approved before the run');
  assert.deepEqual(await downgradeExpiredInvestorTrials(f.env), { scanned: 1, downgraded: 1 });
  trial(f, OTHER, 'exploring', LAPSED);
  assert.deepEqual(await downgradeExpiredInvestorTrials(f.env), { scanned: 1, downgraded: 1 });
  setRole(f, OTHER, 'investor');
  assert.deepEqual(row(f, OTHER), { tier: 'free', status: 'free', ends: LAPSED }, 'approved after the run');
  assert.deepEqual(await status(f, OTHER), { ...FREE, trial_ends_at: LAPSED });
});

test('#10168 10: approval during a live trial keeps its end, and the run leaves it', async (t) => {
  const f = world(t);
  await status(f, U);
  trial(f, U, 'exploring', LIVE);
  assert.deepEqual(await status(f, U), liveRead(LIVE));
  setRole(f, U, 'investor');
  assert.deepEqual(await downgradeExpiredInvestorTrials(f.env), { scanned: 0, downgraded: 0 });
  assert.deepEqual(row(f, U), { tier: 'professional', status: 'trialing', ends: LIVE });
  assert.deepEqual(await status(f, U), liveRead(LIVE));
});

test('#10168 11: a live trial reads as a trial for every role, through the run', async (t) => {
  const f = world(t);
  await status(f, U);
  const ids = ROLES.map((_, i) => 20 + i);
  ROLES.forEach((role, i) => trial(f, ids[i], role, LIVE));
  assert.deepEqual(await downgradeExpiredInvestorTrials(f.env), { scanned: 0, downgraded: 0 });
  for (const id of ids) assert.deepEqual(await status(f, id), liveRead(LIVE));
});

test('#10168 12/13/14: paid, Stripe-held and never-trialled rows keep their plan through the run and the read', async (t) => {
  const f = world(t);
  await status(f, U);
  // 12: a paid row that once trialled.
  f.db.prepare(`UPDATE users SET role = 'investor', investor_tier = 'professional', investor_subscription_status = 'active', investor_trial_ends_at = ? WHERE id = ?`).run(LAPSED, U);
  // 13: a trial Stripe reports. Checkout never sets one, and the webhook never writes investor_trial_ends_at.
  f.db.prepare(`UPDATE users SET role = 'investor', investor_tier = 'professional', investor_subscription_status = 'trialing',
    investor_trial_ends_at = NULL, investor_stripe_subscription_id = 'sub_fixture_10168' WHERE id = ?`).run(OTHER);
  // 14: a Free account with no trial dates.
  const FREE_ID = 6;
  f.db.prepare(`UPDATE users SET role = 'founder', investor_tier = 'free', investor_subscription_status = 'free', investor_trial_ends_at = NULL WHERE id = ?`).run(FREE_ID);

  assert.deepEqual(await downgradeExpiredInvestorTrials(f.env), { scanned: 0, downgraded: 0 });
  assert.deepEqual(row(f, U), { tier: 'professional', status: 'active', ends: LAPSED }, '12: the paid plan is untouched');
  assert.deepEqual(await status(f, U), { tier: 'professional', raw_tier: 'professional', status: 'active', trial_ends_at: LAPSED }, '12: the route rewrites only a lapsed trialing');
  assert.deepEqual(row(f, OTHER), { tier: 'professional', status: 'trialing', ends: null }, '13: the Stripe trial is untouched');
  assert.deepEqual(await status(f, OTHER), liveRead(null as any), '13: and reads as Stripe reports it');
  assert.deepEqual(row(f, FREE_ID), { tier: 'free', status: 'free', ends: null }, '14');
  assert.deepEqual(await status(f, FREE_ID), FREE, '14: Free stays Free');
});
