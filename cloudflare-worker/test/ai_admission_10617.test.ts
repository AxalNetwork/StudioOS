/**
 * #10617 (D10617): one capacity reservation for one AI operation (`services/aiAdmission.ts`), and the AI router behind it.
 *
 *   1. A burst above the limit admits no more than the limit; missing rates, an authority that cannot be read and a zero
 *      allowance are three different answers, and none reaches a provider.
 *   2. A redelivery reuses its reservation; a changed request is refused; a settled one cannot be cancelled or given back;
 *      an unknown outcome waits for reconciliation and keeps its room.
 *   3. Nested limits, rounding, window edges and mixed work; authorized = held + released + settled; a second tenant's
 *      wait is bounded while a first tenant floods.
 *   4. The rate revision, the defer reason and totals are kept without content; with the switch off the router behaves as
 *      before and the member's own budget still decides, and it still decides with the switch on.
 *
 * Synthetic members and amounts, SQLite D1, a fake model binding. The clock is passed in; nothing waits.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/ai_admission_10617.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { aiBudgetFixture, setFixtureAllowance } from './_ai_budget_fixture.mjs';
import { withGuard } from './_guard_stub.mjs';
import { run, __resetForTest } from '../src/services/aiRouter.ts';
import { reserveAiBudget, usdToMicro } from '../src/services/aiBudget.ts';
import {
  ADMISSION_TTL_S, WAITING_TTL_S, admissionLimits, admissionOn, admissionReport, admitAi, cancelAdmission, inputDigest, markAttempted, markUnknown,
  reconcileAdmission, releaseAdmission, returnAdmission, settleAdmission, type AdmissionInput,
} from '../src/services/aiAdmission.ts';

const MIGRATIONS = ['202612230846_10617_ai_admissions.sql', '525_ai_reservation_idempotency.sql'];
const sql = (f: string) => readFileSync(new URL(`../sql/migrations/${f}`, import.meta.url), 'utf8');
const LIMITS = { window_s: 600, platform_microusd: 1000, tenant_microusd: 600, workloads: { deck: 400 } };
const T0 = new Date('2026-12-01T00:00:00Z');
const at = (s: number) => new Date(T0.getTime() + s * 1000);

function fixture(limits: unknown = LIMITS) {
  const { DB, db } = aiBudgetFixture();
  for (const m of MIGRATIONS) db.exec(sql(m));
  const env: any = { DB, ENVIRONMENT: 'development', AI_ADMISSION: 'on', AI_ADMISSION_LIMITS: typeof limits === 'string' ? limits : JSON.stringify(limits) };
  return { env, db, row: (id: string) => db.prepare('SELECT * FROM ai_admissions WHERE operation_id = ?').get(id) as any };
}
const D = 'a'.repeat(64);
const op = (id: string, units: number | null, o: Partial<AdmissionInput> = {}): AdmissionInput => ({ operationId: id, digest: D, tenant: 'user:2', workload: 'chat', units, rateRevision: 'r1', ...o });
const said = (a: any) => (a.ok ? `ok:${a.status}${a.replayed ? ':again' : ''}` : `${a.kind}:${a.reason}`);
/** authorized = held + settled + released - over, over every row that was ever admitted. */
async function reconciles(env: any, now: Date) {
  const { groups } = await admissionReport(env, now);
  const s = (k: string, g = groups) => g.reduce((n: number, x: any) => n + Number(x[k]), 0);
  const admitted = groups.filter((g: any) => g.status !== 'deferred');
  assert.equal(s('authorized_microusd', admitted), s('held_microusd') + s('settled_microusd') + s('released_microusd') - s('over_microusd'));
  return { held: s('held_microusd'), settled: s('settled_microusd'), released: s('released_microusd') };
}

// ── 1 ────────────────────────────────────────────────────────────────────────

test('a burst of 40 above the limit admits exactly what fits, whatever order they land in', async () => {
  // Mutation checked: the platform condition removed from the insert → all of them are admitted.
  const f = fixture({ ...LIMITS, tenant_microusd: 1000 });
  const all = await Promise.all(Array.from({ length: 40 }, (_, i) => admitAi(f.env, op(`b${i}`, 90, { tenant: `user:${i % 5}` }), T0)));
  assert.equal(all.filter((a) => a.ok).length, 11, '11 × 90 = 990 of 1000');
  assert.deepEqual([...new Set(all.filter((a) => !a.ok).map(said))], ['defer:platform_cap']);
  assert.equal((await reconciles(f.env, T0)).held, 990);
});

test('missing rates, unreadable authority, a zero allowance, too large and no room are different answers', async () => {
  // Mutation checked: `units` null read as 0 → the unpriced run is admitted; the catch answering `defer` → the unreadable row changes.
  const f = fixture();
  assert.equal(said(await admitAi(f.env, op('a', null), T0)), 'refuse:rates_missing');
  assert.equal(said(await admitAi(f.env, op('a', 1.5), T0)), 'refuse:rates_missing');
  assert.equal(said(await admitAi(f.env, op('a', 1, { rateRevision: '' }), T0)), 'refuse:rates_missing');
  for (const bad of ['', '{', '{}', JSON.stringify({ ...LIMITS, tenant_microusd: -1 }), JSON.stringify({ ...LIMITS, workloads: { deck: 'x' } }), JSON.stringify({ ...LIMITS, window_s: 5 })]) {
    assert.equal(admissionLimits({ AI_ADMISSION_LIMITS: bad }), null, bad);
    assert.equal(said(await admitAi({ ...f.env, AI_ADMISSION_LIMITS: bad }, op('a', 1), T0)), 'refuse:authority_unavailable', bad);
  }
  const down = { ...f.env, DB: { prepare() { throw new Error('down'); }, batch() { throw new Error('down'); } } };
  const warn = console.warn; console.warn = () => {};
  try { assert.equal(said(await admitAi(down, op('a', 1), T0)), 'refuse:authority_unavailable'); } finally { console.warn = warn; }
  for (const zero of [{ platform_microusd: 0 }, { tenant_microusd: 0 }, { workloads: { chat: 0 } }]) {
    assert.equal(said(await admitAi({ ...f.env, AI_ADMISSION_LIMITS: JSON.stringify({ ...LIMITS, ...zero }) }, op('a', 0), T0)), 'refuse:no_allowance');
  }
  assert.equal(said(await admitAi(f.env, op('a', 601), T0)), 'refuse:too_large');
  assert.equal(f.row('a'), undefined, 'a refusal keeps no row');
  assert.equal(said(await admitAi(f.env, op('a', 600), T0)), 'ok:held');
  assert.deepEqual(await admitAi(f.env, op('b', 1), at(10)), { ok: false, kind: 'defer', reason: 'tenant_cap', retryAfterSec: 590 });
});

// ── 2 ────────────────────────────────────────────────────────────────────────

test('a redelivery reuses the reservation, also when both arrive together; a changed request is refused in every state', async () => {
  // Mutation checked: the digest comparison removed → the changed request is answered as a redelivery.
  const f = fixture();
  const two = await Promise.all([admitAi(f.env, op('x', 100), T0), admitAi(f.env, op('x', 100), T0)]);
  assert.deepEqual(two.map(said).sort(), ['ok:held', 'ok:held:again']);
  assert.equal((await reconciles(f.env, T0)).held, 100);
  const changed = () => admitAi(f.env, op('x', 100, { digest: 'b'.repeat(64) }), T0);
  assert.equal(said(await changed()), 'refuse:intent_changed');
  assert.ok(await markAttempted(f.env, 'x', 'res-1', T0));
  assert.equal(said(await admitAi(f.env, op('x', 100), T0)), 'ok:attempted:again');
  assert.ok(await settleAdmission(f.env, 'x', 40, T0));
  assert.equal(said(await admitAi(f.env, op('x', 100), T0)), 'ok:settled:again');
  assert.equal(said(await changed()), 'refuse:intent_changed');
  // A deferred one is not a reservation: asked again with room, it is admitted; changed, it is refused.
  await admitAi(f.env, op('fill', 560), T0);
  assert.equal(said(await admitAi(f.env, op('y', 50), T0)), 'defer:tenant_cap');
  assert.equal(said(await admitAi(f.env, op('y', 50, { digest: 'b'.repeat(64) }), T0)), 'refuse:intent_changed');
  assert.ok(await cancelAdmission(f.env, 'fill', T0));
  assert.equal(said(await admitAi(f.env, op('y', 50), T0)), 'ok:held');
});

test('a settled reservation cannot be cancelled, released, returned or settled again; an attempted one cannot be cancelled', async () => {
  // Mutation checked: 'settled' added to releaseAdmission's states, and 'attempted' to cancelAdmission's.
  const f = fixture();
  await admitAi(f.env, op('x', 100), T0);
  await markAttempted(f.env, 'x', null, T0);
  assert.equal(await cancelAdmission(f.env, 'x', T0), false, 'a provider may be working');
  assert.equal(await returnAdmission(f.env, 'x', T0), false);
  assert.equal(await settleAdmission(f.env, 'x', 70, T0), true);
  for (const f2 of [cancelAdmission, releaseAdmission, returnAdmission, markUnknown]) assert.equal(await f2(f.env, 'x', T0), false, f2.name);
  assert.equal(await settleAdmission(f.env, 'x', 1, T0), false);
  assert.equal(await reconcileAdmission(f.env, 'x', 0, T0), false);
  assert.deepEqual([f.row('x').status, f.row('x').settled_microusd], ['settled', 70]);
});

test('an unknown outcome keeps its room until it is reconciled; an unfinished hold lapses, and cannot begin afterwards', async () => {
  // Mutation checked: the sweep releasing attempted rows → the lapsed attempt gives its room back.
  const f = fixture();
  await admitAi(f.env, op('lost', 300), T0);
  await markAttempted(f.env, 'lost', null, T0);
  await admitAi(f.env, op('never', 300), T0);
  const later = at(ADMISSION_TTL_S);
  assert.equal(said(await admitAi(f.env, op('next', 300), later)), 'ok:held', 'the hold that never began went back');
  assert.deepEqual([f.row('lost').status, f.row('never').status], ['reconcile', 'released']);
  assert.equal(await markAttempted(f.env, 'never', null, later), false, 'a lapsed hold cannot call a provider');
  // The expiry holds by itself, with no sweep in between, and from its exact second.
  const g = fixture();
  await admitAi(g.env, op('late', 100), T0);
  assert.equal(await markAttempted(g.env, 'late', null, at(ADMISSION_TTL_S)), false);
  assert.equal(g.row('late').status, 'held', 'nothing had swept it');
  assert.deepEqual(await Promise.all([markAttempted(g.env, 'late', null, at(ADMISSION_TTL_S + 1)), admitAi(g.env, op('other', 100), at(ADMISSION_TTL_S + 1)).then(said)]), [false, 'ok:held']);
  assert.equal(g.row('late').status, 'released');
  const h = fixture();
  await admitAi(h.env, op('edge', 100), T0);
  assert.equal(await markAttempted(h.env, 'edge', null, at(ADMISSION_TTL_S - 1)), true);
  // Still counted in a later window.
  const nextWindow = at(1200);
  assert.equal(said(await admitAi(f.env, op('more', 301), nextWindow)), 'defer:tenant_cap');
  assert.equal(await reconcileAdmission(f.env, 'lost', 0, nextWindow), true);
  assert.equal(said(await admitAi(f.env, op('more', 301), nextWindow)), 'ok:held');
  assert.equal(await settleAdmission(f.env, 'lost', 5, nextWindow), false, 'closed once');
  // A late result that arrives while it is waiting closes it at its real units.
  await markAttempted(f.env, 'more', null, nextWindow);
  assert.equal(await markUnknown(f.env, 'more', nextWindow), true);
  assert.equal(await settleAdmission(f.env, 'more', 9, nextWindow), true);
  await reconciles(f.env, nextWindow);
});

// ── 3 ────────────────────────────────────────────────────────────────────────

test('the three limits nest: work, tenant, platform, each named when it is the one in the way', async () => {
  // Mutation checked: each of the insert's three conditions removed in turn.
  const f = fixture();
  assert.equal(said(await admitAi(f.env, op('d1', 400, { workload: 'deck' }), T0)), 'ok:held');
  assert.equal(said(await admitAi(f.env, op('d2', 1, { workload: 'deck', tenant: 'user:3' }), T0)), 'defer:workload_cap');
  assert.equal(said(await admitAi(f.env, op('c1', 200), T0)), 'ok:held', 'other work of the same tenant still fits');
  assert.equal(said(await admitAi(f.env, op('c2', 1), T0)), 'defer:tenant_cap');
  assert.equal(said(await admitAi(f.env, op('c3', 400, { tenant: 'user:3' }), T0)), 'ok:held');
  assert.equal(said(await admitAi(f.env, op('c4', 1, { tenant: 'user:4' }), T0)), 'defer:platform_cap');
  assert.equal((await reconciles(f.env, T0)).held, 1000);
});

test('rounding: a cost below one micro-dollar takes one, never none, and sums are whole', async () => {
  const f = fixture({ ...LIMITS, platform_microusd: 3, tenant_microusd: 3 });
  const tiny = usdToMicro(0.0000001); // a hundred-thousandth of a cent
  assert.equal(tiny, 1);
  assert.equal(usdToMicro(0.0000021), 3, 'up, once');
  const r = await Promise.all([1, 2, 3, 4].map((i) => admitAi(f.env, op(`t${i}`, tiny), T0)));
  assert.equal(r.filter((a) => a.ok).length, 3);
  await assert.rejects(settleAdmission(f.env, 't1', 0.5, T0), /unreadable/);
});

test('window edges: the last second still counts, the next window starts clean, open work carries over', async () => {
  // Mutation checked: open rows counted only in their own window → 'open' does not carry.
  const f = fixture();
  await admitAi(f.env, op('done', 500), at(1));
  await markAttempted(f.env, 'done', null, at(1));
  await settleAdmission(f.env, 'done', 500, at(2));
  await admitAi(f.env, op('open', 100), at(599));
  await markAttempted(f.env, 'open', null, at(599));
  assert.deepEqual(await admitAi(f.env, op('n', 1), at(599)), { ok: false, kind: 'defer', reason: 'tenant_cap', retryAfterSec: 1 });
  assert.equal(said(await admitAi(f.env, op('n', 501), at(600))), 'defer:tenant_cap', '100 is still open');
  assert.equal(said(await admitAi(f.env, op('n2', 500), at(600))), 'ok:held');
});

test('mixed work and an overage: authorized units equal held, settled and released, and an overage is recorded', async () => {
  const f = fixture();
  await admitAi(f.env, op('a', 100), T0); await markAttempted(f.env, 'a', null, T0); await settleAdmission(f.env, 'a', 30, T0);
  await admitAi(f.env, op('b', 100, { workload: 'deck' }), T0); await markAttempted(f.env, 'b', null, T0); await settleAdmission(f.env, 'b', 130, T0);
  await admitAi(f.env, op('c', 100, { tenant: 'user:3' }), T0); await cancelAdmission(f.env, 'c', T0);
  await admitAi(f.env, op('d', 100, { tenant: 'user:3' }), T0); await markAttempted(f.env, 'd', null, T0); await markUnknown(f.env, 'd', T0);
  assert.deepEqual(await reconciles(f.env, T0), { held: 100, settled: 160, released: 170 });
});

test('a second tenant is served in the first window after it asks, however hard the first ones push', async () => {
  // Mutation checked: the WAITING term removed → user:9 is still waiting after eight windows.
  // user:2 and user:3 can fill the platform between them, and always ask first in each round.
  const f = fixture({ window_s: 60, platform_microusd: 1000, tenant_microusd: 500, workloads: {} });
  let n = 0;
  const flood = async (now: Date) => { for (let i = 0; i < 12; i++) for (const t of [2, 3]) await admitAi(f.env, op(`f${n++}`, 100, { tenant: `user:${t}` }), now); };
  await flood(at(0));
  let admittedAt: number | null = null;
  const finishOpen = async (now: Date) => {
    for (const r of f.db.prepare("SELECT operation_id AS id, units_microusd AS u FROM ai_admissions WHERE status = 'held'").all() as any[]) { await markAttempted(f.env, r.id, null, now); await settleAdmission(f.env, r.id, r.u, now); }
  };
  for (let s = 1; s <= 8 * 60 && admittedAt == null; s += 20) {
    await finishOpen(at(s));
    await flood(at(s));
    if ((await admitAi(f.env, op('quiet', 200, { tenant: 'user:9' }), at(s))).ok) admittedAt = s;
  }
  assert.ok(admittedAt != null && admittedAt <= 61 + 20, `waited ${admittedAt} s`);
});

test('a waiting tenant that stops asking loses its place', async () => {
  const f = fixture({ window_s: 60, platform_microusd: 100, tenant_microusd: 100, workloads: {} });
  await admitAi(f.env, op('a', 100), T0);
  await admitAi(f.env, op('gone', 100, { tenant: 'user:3' }), at(1));
  await cancelAdmission(f.env, 'a', at(2));
  assert.equal(said(await admitAi(f.env, op('b', 50), at(3))), 'defer:platform_cap', 'its place is kept');
  assert.equal((await admissionReport(f.env, at(11))).oldest_wait_s, 10);
  assert.equal(said(await admitAi(f.env, op('b', 50), at(2 + WAITING_TTL_S))), 'ok:held');
});

test('places are kept per kind of work too, and one that cannot ask again keeps none', async () => {
  // Mutation checked: the workload's waiting term removed → 'late' takes the room; `waits` ignored → 'once' blocks it.
  const f = fixture();
  await admitAi(f.env, op('a', 400, { workload: 'deck' }), T0);
  assert.equal(said(await admitAi(f.env, op('first', 300, { workload: 'deck', tenant: 'user:3' }), at(1))), 'defer:workload_cap');
  await cancelAdmission(f.env, 'a', at(2));
  assert.equal(said(await admitAi(f.env, op('late', 200, { workload: 'deck' }), at(3))), 'defer:workload_cap');
  assert.equal(said(await admitAi(f.env, op('chat', 200), at(3))), 'ok:held', 'other work is not held up by it');
  assert.equal(said(await admitAi(f.env, op('first', 300, { workload: 'deck', tenant: 'user:3' }), at(4))), 'ok:held');
  const g = fixture();
  await admitAi(g.env, op('a', 400, { workload: 'deck' }), T0);
  await admitAi(g.env, op('once', 300, { workload: 'deck', tenant: 'user:3', waits: false }), at(1));
  await cancelAdmission(g.env, 'a', at(2));
  assert.equal(g.row('once').defer_reason, 'workload_cap');
  assert.equal(said(await admitAi(g.env, op('late', 200, { workload: 'deck' }), at(3))), 'ok:held');
});

// ── 4 ────────────────────────────────────────────────────────────────────────

const SECRET = 'zebra-prompt-7711';
function routed(o: { limits?: unknown; admission?: string; fail?: number | null } = {}) {
  __resetForTest();
  const f = fixture(o.limits ?? { window_s: 86_400, platform_microusd: 50_000_000, tenant_microusd: 50_000_000, workloads: {} });
  if (o.admission === undefined) f.env.AI_ADMISSION = 'on'; else f.env.AI_ADMISSION = o.admission;
  const calls: string[] = [];
  f.env.AI = withGuard({ run: async (model: string) => {
    if (!/guard/.test(model)) calls.push(model);
    if (o.fail) throw Object.assign(new Error('synthetic'), { status: o.fail });
    return { response: 'ok', usage: { prompt_tokens: 40, completion_tokens: 10 } };
  } });
  const holds = () => (f.db.prepare('SELECT status FROM ai_budget_reservations ORDER BY rowid').all() as any[]).map((r) => r.status);
  const rows = () => f.db.prepare('SELECT * FROM ai_admissions ORDER BY rowid').all() as any[];
  const ask = async (x: any = {}) => { const s = [console.warn, console.error]; console.warn = console.error = () => {}; try { return await run(f.env, { task: 'advisor_turn', userId: 2, text: SECRET, idempotencyKey: 'op-1', ...x }) as any; } finally { [console.warn, console.error] = s; } };
  return { ...f, calls, holds, rows, ask };
}

test('router: one run takes one reservation and one hold, settles both, and a redelivery or a changed request calls nothing', async () => {
  // Mutation checked: the settle in `settleHold` removed → the row stays attempted; the digest given without the text → the changed request replays.
  const w = routed();
  assert.equal((await w.ask()).ok, true);
  const n = w.calls.length;
  const [r] = w.rows();
  assert.deepEqual([r.status, r.tenant, r.workload, r.operation_id, w.holds()], ['settled', 'user:2', 'advisor_turn', 'u2:op-1', ['settled']]);
  assert.ok(r.settled_microusd > 0 && r.settled_microusd <= r.units_microusd && r.rate_revision.length > 5);
  assert.equal(r.reservation_uid, (w.db.prepare('SELECT uid FROM ai_budget_reservations').get() as any).uid);
  assert.deepEqual([(await w.ask()).refusal, (await w.ask({ text: 'something else' })).refusal], ['step_replayed', 'intent_changed']);
  assert.deepEqual([w.calls.length, w.rows().length, w.holds()], [n, 1, ['settled']]);
  for (const t of ['ai_admissions', 'ai_budget_reservations', 'ai_usage_logs']) assert.equal(JSON.stringify(w.db.prepare(`SELECT * FROM ${t}`).all()).includes('zebra'), false, t);
});

test('router: no room, no limits, no price: a different answer each, with no hold and no provider call', async () => {
  const none = { window_s: 86_400, platform_microusd: 0, tenant_microusd: 0, workloads: {} };
  for (const [limits, refusal] of [[none, 'capacity_refused'], ['{', 'capacity_refused']] as const) {
    const w = routed({ limits });
    assert.equal((await w.ask()).refusal, refusal);
    assert.deepEqual([w.calls, w.holds()], [[], []]);
  }
  const w = routed();
  const unit = (await (async () => { await w.ask(); return w.rows()[0].units_microusd; })());
  const tight = routed({ limits: { window_s: 86_400, platform_microusd: unit * 5, tenant_microusd: unit + 1, workloads: {} } });
  await tight.db.exec(`INSERT INTO ai_admissions(operation_id,input_digest,tenant,workload,window_start,units_microusd,status,rate_revision,first_seen_at,last_seen_at,expires_at,updated_at)
    VALUES('other','${D}','user:2','advisor_turn',0,${unit},'reconcile','r1',0,0,0,0)`);
  const busy = await tight.ask();
  assert.deepEqual([busy.refusal, busy.retryAfterSec > 0, tight.calls, tight.holds()], ['capacity_deferred', true, [], []]);
  assert.deepEqual((tight.db.prepare('SELECT refusal FROM ai_usage_logs').all() as any[]).map((r) => r.refusal), ['capacity_deferred']);
});

test('router: a definite failure gives the room back; one that may have run waits for reconciliation', async () => {
  // Mutation checked: `unknown` always false → the 500 is released.
  const failed = routed({ fail: 429 });
  assert.equal((await failed.ask()).refusal, 'all_models_failed');
  const s = failed.rows()[0].status;
  const dropped = routed({ fail: 500 });
  assert.equal((await dropped.ask()).refusal, 'all_models_failed');
  assert.deepEqual([s, dropped.rows()[0].status], ['released', 'reconcile']);
  assert.deepEqual([failed.holds().length, dropped.holds().length], [1, 1], 'the member’s hold is settled by its own rule either way');
});

test('router: after a call with an unknown result nothing is sent again; after a refusal the next model is', async () => {
  // Mutation checked: the chain's break removed → a second model is called; the gateway condition removed → the call is sent twice; `unknown` guarded by !answered or 4xx counted as unknown → the states differ.
  const firstFails = async (status: number | null, env: any = {}, x: any = {}) => {
    const w = routed();
    Object.assign(w.env, env);
    const calls: string[] = [];
    w.env.AI = withGuard({ run: async (model: string) => {
      if (/guard/.test(model)) return { response: 'safe' };
      calls.push(model);
      if (calls.length === 1) throw Object.assign(new Error('synthetic'), status == null ? {} : { status });
      return { response: 'ok', usage: { prompt_tokens: 40, completion_tokens: 10 } };
    } });
    const r = await w.ask(x);
    return { r, calls, state: w.rows()[0]?.status };
  };
  for (const status of [500, 502, 503, 504, 408, null]) {
    const { r, calls, state } = await firstFails(status);
    assert.deepEqual([r.refusal, calls.length, state], ['all_models_failed', 1, 'reconcile'], String(status));
  }
  const refused = await firstFails(429);
  assert.deepEqual([refused.r.ok, refused.calls.length, refused.state], [true, 2, 'settled']);
  // Off, the chain is the one it always was.
  const off = await firstFails(500, { AI_ADMISSION: 'off' });
  assert.deepEqual([off.r.ok, off.calls.length], [true, 2]);
  // The same around the shared gateway.
  const gateway = { CF_AI_GATEWAY_SLUG_ADVISOR: 'synthetic-gateway' };
  const around = await firstFails(500, { ...gateway, AI_ADMISSION: 'off' });
  assert.deepEqual([around.r.ok, around.calls.length, new Set(around.calls).size], [true, 2, 1], 'off, the same model is asked again without the gateway');
  const held = await firstFails(500, gateway);
  assert.deepEqual([held.calls.length, held.state], [1, 'reconcile']);
});

test('router: a reservation that lapsed before the first call calls nothing and returns the member’s hold', async () => {
  // Mutation checked: the `!begun` branch skipped → the model is called.
  const w = routed();
  w.db.exec("CREATE TRIGGER lapse AFTER INSERT ON ai_budget_reservations BEGIN UPDATE ai_admissions SET status = 'released', settled_microusd = 0; END");
  assert.equal((await w.ask()).refusal, 'capacity_refused');
  assert.deepEqual([w.calls, w.holds()], [[], ['refunded']]);
});

test('the switch: off, nothing is read or written here and the member’s budget decides as before; on, it still decides', async () => {
  // Mutation checked: admissionOn answering true for any value → the off runs write rows; the reservation returned as
  // the member's approval (the hold skipped while admitted) → the member with no allowance is served.
  for (const v of ['', 'off', 'true', undefined]) assert.equal(admissionOn({ AI_ADMISSION: v }), false, String(v));
  const off = routed({ admission: 'off', limits: '{' });
  assert.equal((await off.ask()).ok, true);
  assert.equal((await off.ask()).refusal, 'step_replayed', 'the ledger’s own key still stops a repeat');
  assert.deepEqual([off.rows().length, off.holds()], [0, ['settled']]);
  for (const admission of ['off', 'on']) {
    const w = routed({ admission });
    setFixtureAllowance(w.db, 0);
    assert.equal((await w.ask()).refusal, 'budget_user_month', admission);
    assert.deepEqual([w.calls, w.holds()], [[], []], admission);
    if (admission === 'on') {
      assert.deepEqual([w.rows()[0].status, w.rows()[0].defer_reason], ['deferred', 'member_budget'], 'the room went back');
      w.db.prepare('UPDATE ai_topup_accounts SET balance_microusd = 5000000 WHERE user_id = 2').run();
      assert.equal((await w.ask()).ok, true, 'and the same operation may ask again once it is paid for');
    }
  }
  const direct = routed({ admission: 'on' });
  assert.equal((await reserveAiBudget(direct.env, 2, 10)).ok, true, 'the ledger does not depend on this guard');
});

test('the report holds totals by work, state, reason and rate revision, and names nobody', async () => {
  const f = fixture();
  await admitAi(f.env, op('secret-op', 600), T0);
  await admitAi(f.env, op('w', 10, { rateRevision: 'r2' }), T0);
  await admitAi(f.env, op('w', 10, { rateRevision: 'r2' }), at(5));
  const r = await admissionReport(f.env, at(5));
  assert.deepEqual(r.groups.map((g: any) => [g.workload, g.status, g.defer_reason, g.rate_revision, g.operations, g.defers]),
    [['chat', 'deferred', 'tenant_cap', 'r2', 1, 2], ['chat', 'held', null, 'r1', 1, 0]]);
  assert.equal(/secret-op|user:2|aaaa/.test(JSON.stringify(r)), false);
});

test('the digest is stable, bound to its operation, and changes with text, order or bytes', async () => {
  const d = await inputDigest('o', ['a', { b: 1 }, new Uint8Array([1, 2])]);
  assert.match(d, /^[0-9a-f]{64}$/);
  assert.equal(await inputDigest('o', ['a', { b: 1 }, new Uint8Array([1, 2])]), d);
  for (const other of [await inputDigest('p', ['a', { b: 1 }, new Uint8Array([1, 2])]), await inputDigest('o', ['a', { b: 2 }, new Uint8Array([1, 2])]), await inputDigest('o', ['a', { b: 1 }, new Uint8Array([2, 1])]), await inputDigest('o', [{ b: 1 }, 'a', new Uint8Array([1, 2])])]) assert.notEqual(other, d);
});
