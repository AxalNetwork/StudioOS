/**
 * D10656 (#10656): the access explanation and the AI hold reading, over the real routes. Every member is invented.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/access_explanation_10656.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { aiBudgetFixture, setFixtureAllowance } from './_ai_budget_fixture.mjs';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { mount } from '../src/routes/access_explanation.ts';
import { explainAiHolds, explainFounderLens, HOLDS_LISTED } from '../src/services/accessExplanation.ts';
import { HOLD_TTL_MS, reserveAiBudget, settleAiReservation } from '../src/services/aiBudget.ts';
import { callerHasFullLens } from '../src/util/marketIntelTier.ts';

const migration = (n: string) => readFileSync(new URL(`../sql/migrations/${n}`, import.meta.url), 'utf8');
const ME = 2, OTHER = 3, SECRET = 'd10656-fixture-only-secret';
const NOW = new Date('2026-12-18T09:40:00Z');

function world() {
  const f = aiBudgetFixture();
  f.db.exec(migration('510_member_ai_pauses.sql') + migration('525_ai_reservation_idempotency.sql') + migration('632_ai_hold_context.sql'));
  setFixtureAllowance(f.db, 5_000_000);
  return { f, env: { DB: f.DB, JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any };
}
async function get(env: any, path: string, user: number | null = ME) {
  const a = new Hono();
  a.onError((e: any, c) => c.json({ detail: e.message }, (AUTH_ERROR_STATUSES[e?.message] ?? 500) as any));
  a.route(mount.path, mount.router);
  const headers: Record<string, string> = {};
  if (user != null) headers.Authorization = `Bearer ${await new SignJWT({ user_id: user }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET))}`;
  const r = await a.request(`${mount.path}${path}`, { headers }, env);
  return { status: r.status, cache: r.headers.get('cache-control'), body: await r.json() as any };
}
const member = (over: Record<string, unknown> = {}) => ({
  id: ME, role: 'founder', licences: ['founder'], subscription_tier: 'free', subscription_status: 'active', subscription_renews_at: null,
  investor_tier: 'free', investor_subscription_status: 'free', ...over,
}) as any;
const both = (over: Record<string, unknown> = {}) => member({
  licences: ['founder', 'investor'], subscription_tier: 'growth', subscription_renews_at: '2027-01-10 00:00:00', stripe_subscription_id: 'sub_me',
  investor_tier: 'plus', investor_subscription_status: 'partner_grant', investor_subscription_renews_at: '2027-06-01T00:00:00Z', ...over,
});

/* ---------------------------------------------------------------- the sources */

test('overlap: both sources are listed, the longer-lasting first, each with its own payer', () => {
  const r = explainFounderLens(both(), NOW);
  assert.equal(r.allowed, true);
  assert.deepEqual(r.sources.map((s) => [s.kind, s.value, s.effective_to, s.effective_to_meaning, s.payer]), [
    ['investor_plan', 'plus', '2027-06-01T00:00:00.000Z', 'ends', 'another_party'],
    ['founder_plan', 'growth', '2027-01-10T00:00:00.000Z', 'period_ends', 'you'],
  ]);
  const swapped = explainFounderLens(both({ subscription_renews_at: '2027-09-01 00:00:00' }), NOW);
  assert.equal(swapped.sources[0].kind, 'founder_plan', 'the order follows the dates, not the kind');
});

test('ending one source keeps the other; ending both leaves none', () => {
  const past = { investor_subscription_renews_at: '2020-01-01T00:00:00Z' };
  assert.deepEqual(explainFounderLens(both(past), NOW).sources.map((s) => s.kind), ['founder_plan']);
  const none = explainFounderLens(both({ ...past, subscription_tier: 'free' }), NOW);
  assert.deepEqual([none.allowed, none.sources], [false, []]);
  assert.deepEqual(none.not_recorded, [{ kind: 'licence', reason: 'Not recorded' }], 'no source is not "no licence"');
});

test('a changed plan reads the plan stored now', () => {
  assert.equal(explainFounderLens(member({ subscription_tier: 'Studio' }), NOW).sources[0].value, 'studio');
});

test('a plan past its stored date is marked, because this lens still grants it', () => {
  const [s] = explainFounderLens(member({ subscription_tier: 'growth', subscription_status: 'cancelled', subscription_renews_at: '2026-12-01 00:00:00' }), NOW).sources;
  assert.deepEqual([s.past_date, s.status, s.effective_to_meaning], [true, 'cancelled', 'period_ends']);
  const [ahead] = explainFounderLens(member({ subscription_tier: 'growth', subscription_renews_at: '2026-12-18 09:40:01' }), NOW).sources;
  assert.equal(ahead.past_date, false);
});

test('what has no store is Not recorded, never a guess', () => {
  const r = explainFounderLens(member({ subscription_tier: 'growth' }), NOW), [s] = r.sources;
  assert.deepEqual([s.effective_from, s.effective_from_reason], [null, 'Not recorded']);
  assert.deepEqual([s.effective_to, s.effective_to_meaning, s.effective_to_reason], [null, null, 'Not recorded']);
  assert.deepEqual([s.payer, s.payer_reason], [null, 'Not recorded'], 'no subscription id: the payer is not known to be the member');
  assert.deepEqual(r.policy, { version: null, effective_from: null, reason: 'Not recorded' });
  assert.equal(explainFounderLens(member({ subscription_tier: 'growth', subscription_renews_at: 'soon' }), NOW).sources[0].effective_to, null);
});

test('a seat is paid by another party, and nothing in the answer names them', () => {
  const user = both({ investor_tier: 'professional', investor_subscription_status: 'active', investor_seat_primary_user_id: 987654,
    investor_stripe_subscription_id: 'sub_theirs', email: 'me@example.test', stripe_customer_id: 'cus_me' });
  const r = explainFounderLens(user, NOW);
  assert.equal(r.sources.find((s) => s.kind === 'investor_plan')!.payer, 'another_party');
  assert.doesNotMatch(JSON.stringify(r), /987654|sub_|cus_|example\.test/);
});

test('a trial reads its own end; a role has no end and no purchase', () => {
  const trial = explainFounderLens(member({ role: 'investor', licences: ['investor'], investor_tier: 'plus', investor_subscription_status: 'trialing',
    investor_trial_ends_at: '2099-01-01T00:00:00Z', investor_subscription_renews_at: '2098-01-01T00:00:00Z' }), NOW).sources[0];
  assert.deepEqual([trial.effective_to, trial.effective_to_meaning], ['2099-01-01T00:00:00.000Z', 'trial_ends']);
  const r = explainFounderLens(both({ role: 'advisor', licences: ['advisor', 'founder', 'investor'] }), NOW);
  assert.deepEqual([r.sources[0].kind, r.sources[0].payer_reason, r.sources[0].effective_to_reason], ['role', 'Not a purchase', 'No end date']);
  assert.equal(r.sources.length, 3);
});

test('the explanation and the gate agree for every role, licence and plan', () => {
  let seen = 0;
  for (const role of ['founder', 'investor', 'advisor', 'partner', 'admin', 'other']) {
    for (const licences of [undefined, [], ['founder'], ['investor'], ['founder', 'investor']]) {
      for (const subscription_tier of [null, 'free', 'growth', 'studio', 'bogus']) {
        for (const investor_tier of ['free', 'plus']) for (const investor_subscription_status of ['active', 'unpaid']) {
          const u = member({ role, licences, subscription_tier, investor_tier, investor_subscription_status });
          assert.equal(explainFounderLens(u, NOW).allowed, callerHasFullLens(u), JSON.stringify(u));
          seen += 1;
        }
      }
    }
  }
  assert.equal(seen, 600);
  assert.equal(callerHasFullLens(null), false);
});

test("a partner's Founder grant is paid by another party and ends; a Founder tier an Investor does not hold gives nothing", () => {
  const [s] = explainFounderLens(member({ subscription_tier: 'growth', subscription_status: 'partner_grant', subscription_renews_at: '2027-02-01T00:00:00Z', stripe_subscription_id: 'sub_old' }), NOW).sources;
  assert.deepEqual([s.payer, s.effective_to_meaning], ['another_party', 'ends']);
  const investor = { role: 'investor', licences: ['investor'], subscription_tier: 'growth' };
  assert.equal(explainFounderLens(member(investor), NOW).allowed, false);
  assert.equal(explainFounderLens(member({ ...investor, role: 'other', licences: [] }), NOW).allowed, true);
});

/* ---------------------------------------------------------------- the holds */

test('a settled part-run splits into consumed and released; an open one is unconfirmed; the sum is checked', async () => {
  const w = world();
  try {
    const done = await reserveAiBudget(w.env, ME, 2_000, NOW, { context: { operation: 'ai.rail_numbers', surface: 'ai' } });
    await settleAiReservation(w.env, (done as any).reservation, 1_200);
    const back = await reserveAiBudget(w.env, ME, 500, NOW);
    await settleAiReservation(w.env, (back as any).reservation, 0, true);
    await reserveAiBudget(w.env, ME, 300, NOW);
    await reserveAiBudget(w.env, OTHER, 9_000, NOW);
    const r = await explainAiHolds(w.env, ME, NOW);
    assert.deepEqual(r.totals, { reserved_microusd: 2_800, consumed_microusd: 1_200, released_microusd: 1_300, unconfirmed_microusd: 300 });
    assert.deepEqual([r.reconciles, r.holds_total, r.truncated, r.month], [true, 3, false, '2026-12']);
    const part = r.holds.find((h) => h.reserved_microusd === 2_000)!;
    assert.deepEqual([part.consumed_microusd, part.released_microusd, part.unconfirmed_microusd, part.unconfirmed_reason, part.operation], [1_200, 800, 0, null, 'ai.rail_numbers']);
    assert.ok(part.settled_at);
    const open = r.holds.find((h) => h.reserved_microusd === 300)!;
    assert.deepEqual([open.consumed_microusd, open.released_microusd, open.unconfirmed_microusd, open.unconfirmed_reason, open.settled_at], [0, 0, 300, 'running', null]);
  } finally { w.f.db.close(); }
});

test('an expired hold stays unconfirmed and is not released by the read; a review hold says so', async () => {
  const w = world();
  try {
    await reserveAiBudget(w.env, ME, 400, NOW);
    const over = await reserveAiBudget(w.env, ME, 100, NOW);
    await assert.rejects(settleAiReservation(w.env, (over as any).reservation, 250), /exceeds reservation/);
    const before = w.f.db.prepare('SELECT * FROM ai_budget_reservations ORDER BY uid').all();
    const r = await explainAiHolds(w.env, ME, new Date(NOW.getTime() + HOLD_TTL_MS + 1000));
    assert.deepEqual(r.holds.map((h) => [h.reserved_microusd, h.unconfirmed_reason]).sort(), [[100, 'review'], [400, 'expired']]);
    assert.deepEqual([r.totals.unconfirmed_microusd, r.totals.released_microusd, r.reconciles], [500, 0, true]);
    assert.deepEqual(w.f.db.prepare('SELECT * FROM ai_budget_reservations ORDER BY uid').all(), before, 'a read writes nothing');
  } finally { w.f.db.close(); }
});

test('an open hold from an earlier month is still listed; a settled one is not', async () => {
  const w = world();
  try {
    const november = new Date('2026-11-20T10:00:00Z');
    const settled = await reserveAiBudget(w.env, ME, 700, november);
    await settleAiReservation(w.env, (settled as any).reservation, 700);
    const review = await reserveAiBudget(w.env, ME, 50, november);
    await assert.rejects(settleAiReservation(w.env, (review as any).reservation, 90));
    const r = await explainAiHolds(w.env, ME, NOW);
    assert.deepEqual(r.holds.map((h) => h.reserved_microusd), [50]);
    assert.equal(r.totals.reserved_microusd, 50);
  } finally { w.f.db.close(); }
});

test('the list stops at its limit and says so, while the totals cover every hold', async () => {
  const w = world();
  try {
    const add = w.f.db.prepare(`INSERT INTO ai_budget_reservations(uid,user_id,day_key,month_key,included_microusd,topup_microusd,expires_at)
      VALUES(?,?,'2026-12-18','2026-12',1,2,'2026-12-18 10:00:00')`);
    for (let i = 0; i <= HOLDS_LISTED; i++) add.run(`hold_${i}`, ME);
    const r = await explainAiHolds(w.env, ME, NOW);
    assert.deepEqual([r.holds.length, r.holds_total, r.truncated, r.totals.reserved_microusd], [HOLDS_LISTED, HOLDS_LISTED + 1, true, 3 * (HOLDS_LISTED + 1)]);
  } finally { w.f.db.close(); }
});

/* ---------------------------------------------------------------- the routes */

test('the routes answer for the caller only, are never cached, and refuse a signed-out read', async () => {
  const w = world();
  try {
    w.f.db.prepare("UPDATE users SET subscription_tier = 'growth' WHERE id = ?").run(ME);
    const mine = await get(w.env, '/founder-lens');
    assert.deepEqual([mine.status, mine.cache, mine.body.allowed, mine.body.sources[0].kind], [200, 'private, no-store', true, 'founder_plan']);
    const theirs = await get(w.env, '/founder-lens', OTHER);
    assert.deepEqual([theirs.status, theirs.body.allowed], [200, false], 'no access is an answer, not a refusal');
    await reserveAiBudget(w.env, OTHER, 100);
    const holds = await get(w.env, '/ai-holds');
    assert.deepEqual([holds.status, holds.cache, holds.body.holds, holds.body.totals.reserved_microusd], [200, 'private, no-store', [], 0]);
    for (const path of ['/founder-lens', '/ai-holds']) assert.equal((await get(w.env, path, null)).status, 401, path);
  } finally { w.f.db.close(); }
});

test('unreadable holds answer 503 with a code, never zero', async () => {
  const w = world();
  try {
    w.f.db.exec('ALTER TABLE ai_budget_reservations RENAME TO gone');
    const r = await get(w.env, '/ai-holds');
    assert.deepEqual([r.status, r.body.error], [503, 'ai_holds_unreadable']);
    assert.doesNotMatch(JSON.stringify(r.body), /no such table/);
  } finally { w.f.db.close(); }
});
