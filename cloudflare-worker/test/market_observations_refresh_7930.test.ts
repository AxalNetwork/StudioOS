/**
 * D7930 (#7930): the scheduled refresh of market-observation plans, over every migration and real SQLite, with no
 * network. Every provider reply is invented (World Bank JSON shape, made-up values and dates); the scheduling, budget
 * and concurrency tests use an invented in-memory importer over invented sources.
 */
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import imports, { mount } from '../src/routes/admin_market_observation_imports.ts';
import {
  backoffMs, CHECK_INTERVAL_DAYS, describePlan, nextPlanState, refreshEligible, refreshSummary, registerRefreshPlan,
  REFRESH_LIMITS, runMarketObservationRefresh, stopRefreshPlan,
} from '../src/services/marketObservations/refresh.ts';
import { ImportRequestError, type ImportReport } from '../src/services/marketObservations/write.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { refuse } from '../src/util/refusal.ts';

const NOW = Date.parse('2026-11-29T12:02:00Z');
const MIN = 60_000, DAY = 86_400_000;
const INDICATOR = 'SP.POP.TOTL', EDITION = '2026-11-01', TEST_AUTH = 'test-only'.repeat(4);
const PARAMS = { from: 2024, to: 2024, indicators: [INDICATOR] };
const CODES = ['CHE', 'USA', 'CAN', 'FRA', 'DEU', 'ITA'];
const COUNTRIES = [{ page: 1, pages: 1, total: CODES.length, per_page: '400' }, CODES.map(id => ({ id, region: { id: 'ECS' } }))];
const cell = (code: string, value: unknown) => ({ indicator: { id: INDICATOR }, countryiso3code: code, date: '2024', value });
/** Three invented pages: the importer reads two per batch, so one pass is two batches. USA is missing; FRA is a measured zero. */
const PAGES = (bump = 0) => [
  [cell('CHE', 100 + bump), cell('USA', null)],
  [cell('CAN', 200 + bump), cell('FRA', 0)],
  [cell('DEU', 300 + bump), cell('ITA', 400 + bump)],
];

function world(t: TestContext, env: Record<string, unknown> = { ENVIRONMENT: 'production' }) {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS); loadSchema(db); t.after(() => db.close());
  db.exec('PRAGMA foreign_keys=ON');
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const sql: string[] = [], base = d1Over(db);
  const e = { ...env, JWT_SECRET: TEST_AUTH, DB: { ...base, prepare(s: string) { sql.push(s); return base.prepare(s); } } } as any;
  let edition = EDITION, bump = 0, fail: number | null = null;
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (input: any) => {
    const url = new URL(String(input)); calls.push(url.href);
    if (url.pathname === '/v2/country') return Response.json(COUNTRIES);
    if (fail !== null) return new Response('invented outage', { status: fail });
    const page = Number(url.searchParams.get('page'));
    return Response.json([{ page, pages: 3, per_page: 20, total: 6, lastupdated: edition }, PAGES(bump)[page - 1]]);
  });
  const at = (ms: number) => t.mock.timers.setTime(ms);
  const tick = (ms: number, registry?: any) => { at(ms); return runMarketObservationRefresh(e, new Date(ms), registry); };
  const plan = (id: number) => ({ ...db.prepare('SELECT * FROM research_market_refresh_plans WHERE id=?').get(id) } as any);
  const stored = () => db.prepare("SELECT geography_code,value,vintage FROM research_market_observations WHERE source_id='world-bank' ORDER BY id").all() as any[];
  const runs = () => db.prepare("SELECT status,rows_inserted,rows_unchanged,error FROM research_market_ingestion_runs WHERE source_id='world-bank' ORDER BY id").all() as any[];
  return {
    db, env: e, sql, calls, tick, at, plan, stored, runs,
    serve: (o: { edition?: string; bump?: number; fail?: number | null }) => {
      if (o.edition !== undefined) edition = o.edition; if (o.bump !== undefined) bump = o.bump; if (o.fail !== undefined) fail = o.fail;
    },
  };
}
const register = (w: ReturnType<typeof world>, importer = 'world-bank', params: unknown = PARAMS) =>
  registerRefreshPlan(w.env, { importer, params, reason: 'Invented refresh check', actor: 1 }, new Date(NOW));

test('only the HQ production Worker refreshes; a branch, a preview and dev do nothing at all', async t => {
  assert.equal(refreshEligible({ ENVIRONMENT: 'production' }), true);
  assert.equal(refreshEligible({ ENVIRONMENT: 'production', BRANCH_CODE: '' }), true);
  assert.equal(refreshEligible({ ENVIRONMENT: 'production', BRANCH_CODE: 'lyon' }), false);
  assert.equal(refreshEligible({ ENVIRONMENT: 'production', BRANCH_CODE: 'Not A Code!' }), false);
  assert.equal(refreshEligible({ ENVIRONMENT: 'preview' }), false);
  assert.equal(refreshEligible({ ENVIRONMENT: 'development' }), false);
  assert.equal(refreshEligible({}), false);
  for (const env of [{ ENVIRONMENT: 'preview' }, { ENVIRONMENT: 'production', BRANCH_CODE: 'lyon' }]) await t.test(JSON.stringify(env), async st => {
    const w = world(st, env); const { id } = await register(w);
    w.sql.length = 0;
    const r = await w.tick(NOW + MIN);
    assert.deepEqual([r.eligible, r.ran, w.calls.length, w.sql.length], [false, 0, 0, 0]);
    assert.equal(w.plan(id).last_attempt_at, null);
  });
});

test('a pass runs in bounded batches, continues at the provider pace, completes, and replays without a duplicate row', async t => {
  const w = world(t); const { id } = await register(w);
  const first = await w.tick(NOW);
  assert.deepEqual(first.outcomes.map(o => o.outcome), ['continued']);
  assert.ok(w.plan(id).cursor, 'the continuation is kept');
  assert.equal(w.plan(id).due_at, new Date(NOW + REFRESH_LIMITS.continue_gap_ms).toISOString());
  assert.equal(w.plan(id).last_complete_at, null);
  // Not due again until the gap has passed: nothing is requested.
  const calls = w.calls.length;
  assert.equal((await w.tick(NOW + MIN)).ran, 0);
  assert.equal(w.calls.length, calls);
  const second = await w.tick(NOW + 5 * MIN);
  assert.deepEqual(second.outcomes.map(o => o.outcome), ['succeeded']);
  const done = w.plan(id);
  assert.deepEqual([done.cursor, done.last_outcome, done.consecutive_failures, done.last_complete_at],
    [null, 'succeeded', 0, new Date(NOW + 5 * MIN).toISOString()]);
  assert.equal(done.due_at, new Date(NOW + 5 * MIN + CHECK_INTERVAL_DAYS.monthly * DAY).toISOString());
  // The missing cell stores nothing; the measured zero is a stored row.
  assert.deepEqual(w.stored().map(r => [r.geography_code, r.value]), [['CHE', 100], ['CAN', 200], ['FRA', 0], ['DEU', 300], ['ITA', 400]]);
  // A replay a week later of the same edition inserts nothing.
  const later = NOW + 5 * MIN + 7 * DAY;
  await w.tick(later); await w.tick(later + 5 * MIN);
  assert.equal(w.stored().length, 5);
  assert.deepEqual(w.runs().slice(-2).map(r => [r.status, r.rows_inserted, r.rows_unchanged]), [['succeeded', 0, 3], ['succeeded', 0, 2]]);
  assert.equal(w.plan(id).last_complete_at, new Date(later + 5 * MIN).toISOString());
});

test('a new provider edition is a revision row linked to its predecessor, with the qualifiers and source identity kept', async t => {
  const w = world(t); const { id } = await register(w);
  await w.tick(NOW); await w.tick(NOW + 5 * MIN);
  w.serve({ edition: '2026-12-01', bump: 1 });
  const due = Date.parse(w.plan(id).due_at);
  await w.tick(due); await w.tick(due + 5 * MIN);
  const che = w.db.prepare("SELECT id,value,vintage,supersedes_observation_id,source_id,unit,observation_status FROM research_market_observations WHERE geography_code='CHE' ORDER BY id").all() as any[];
  assert.deepEqual(che.map(r => [r.value, r.vintage, r.source_id, r.observation_status]),
    [[100, EDITION, 'world-bank', 'unspecified'], [101, '2026-12-01', 'world-bank', 'unspecified']]);
  assert.equal(che[1].supersedes_observation_id, che[0].id);
  assert.equal((w.db.prepare("SELECT COUNT(*) n FROM research_market_observations WHERE geography_code='FRA'").get() as any).n, 1,
    'an unchanged zero is not stored again');
});

test('a failed batch keeps the last good values, records the classed failure and backs off; recovery clears it', async t => {
  const w = world(t); const { id } = await register(w);
  await w.tick(NOW); await w.tick(NOW + 5 * MIN);
  const good = w.stored(), success = (w.db.prepare("SELECT last_success_at FROM research_market_sources WHERE id='world-bank'").get() as any).last_success_at;
  w.serve({ fail: 500, bump: 50 });
  let at = Date.parse(w.plan(id).due_at);
  const r = await w.tick(at);
  assert.deepEqual(r.outcomes.map(o => [o.outcome, o.error]), [['failed', 'provider_http HTTP 500']]);
  let p = w.plan(id);
  assert.deepEqual([p.last_outcome, p.last_error, p.consecutive_failures], ['failed', 'provider_http HTTP 500', 1]);
  assert.equal(p.due_at, new Date(at + 30 * MIN).toISOString());
  assert.equal(p.last_complete_at, new Date(NOW + 5 * MIN).toISOString(), 'the last complete pass is kept');
  assert.deepEqual(w.stored(), good, 'no observation is written or changed');
  assert.equal((w.db.prepare("SELECT last_success_at FROM research_market_sources WHERE id='world-bank'").get() as any).last_success_at, success);
  assert.equal(w.runs().at(-1).status, 'failed');
  at = Date.parse(p.due_at); await w.tick(at);
  p = w.plan(id);
  assert.deepEqual([p.consecutive_failures, p.due_at], [2, new Date(at + 60 * MIN).toISOString()]);
  w.serve({ fail: null, bump: 0 });
  at = Date.parse(p.due_at); await w.tick(at); await w.tick(at + 5 * MIN);
  p = w.plan(id);
  assert.deepEqual([p.consecutive_failures, p.last_outcome, p.last_error], [0, 'succeeded', null]);
  assert.deepEqual(w.stored(), good);
});

test('disabled and terms-unconfirmed sources stay off: no plan can be made, and a source disabled later is skipped', async t => {
  const w = world(t);
  for (const [importer, params] of [['sec-edgar-facts', { cik: '999001', concepts: ['revenues'], from: 2023, to: 2024 }],
    ['census-cbp', { year: 2022, industries: ['54'] }], ['bls-ce', { year: 2024 }]] as const) {
    await assert.rejects(register(w, importer, params), (e: any) => e instanceof ImportRequestError && e.code === 'source_disabled', importer);
  }
  await assert.rejects(register(w, 'sec-edgar-facts', { cik: '999001', concepts: ['revenues'], from: 2023, to: 2024 }),
    (e: any) => e.code === 'source_disabled' && e.status === 409);
  assert.equal((w.db.prepare("SELECT enabled FROM research_market_sources WHERE id='sec-edgar-facts'").get() as any).enabled, 0);
  const { id } = await register(w);
  w.db.exec("UPDATE research_market_sources SET enabled=0 WHERE id='world-bank'");
  const r = await w.tick(NOW);
  assert.deepEqual([r.ran, r.considered, r.held_disabled, w.calls.length], [0, 0, 1, 0]);
  assert.equal(w.plan(id).last_attempt_at, null);
  // A plan row of a disabled source written by hand is not run either.
  w.db.prepare(`INSERT INTO research_market_refresh_plans(source_id,importer,params_json,reason,created_at,due_at)
    VALUES('sec-edgar-facts','sec-edgar-facts',?,'invented','2026-11-01T00:00:00Z','2026-11-01T00:00:00Z')`)
    .run(JSON.stringify({ cik: '0000999001', concepts: ['revenues'], from: 2023, to: 2024 }));
  assert.deepEqual([(await w.tick(NOW + MIN)).ran, w.calls.length], [0, 0]);
});

test('registration stores the importer\'s canonical parameters once, re-activates a stopped plan and caps plans per source', async t => {
  const w = world(t);
  const a = await register(w, 'world-bank', { from: 2023, to: 2024, indicators: ['SP.POP.TOTL', 'NY.GDP.MKTP.CD'] });
  const b = await register(w, 'world-bank', { to: 2024, from: 2023, indicators: ['NY.GDP.MKTP.CD', 'SP.POP.TOTL'] });
  assert.equal(a.id, b.id);
  assert.deepEqual(a.params.indicators, ['NY.GDP.MKTP.CD', 'SP.POP.TOTL']);
  await assert.rejects(register(w, 'world-bank', { from: 1800, to: 2024 }), (e: any) => e.code === 'invalid_parameters');
  await assert.rejects(register(w, 'nope', {}), (e: any) => e.code === 'unknown_importer');
  await stopRefreshPlan(w.env, a.id, 1, new Date(NOW));
  assert.deepEqual([w.plan(a.id).active, w.plan(a.id).stopped_by], [0, 1]);
  await assert.rejects(stopRefreshPlan(w.env, a.id, 1), (e: any) => e.code === 'refresh_plan_not_found' && e.status === 404);
  assert.equal((await w.tick(NOW)).ran, 0, 'a stopped plan is never leased');
  const again = await register(w, 'world-bank', { from: 2023, to: 2024, indicators: ['SP.POP.TOTL', 'NY.GDP.MKTP.CD'] });
  assert.deepEqual([again.id, w.plan(a.id).active, w.plan(a.id).stopped_at], [a.id, 1, null]);
  for (let year = 2000; w.db.prepare("SELECT COUNT(*) n FROM research_market_refresh_plans WHERE active=1").get()!.n as number < REFRESH_LIMITS.plans_per_source; year++)
    await register(w, 'world-bank', { from: year, to: year, indicators: [INDICATOR] });
  await assert.rejects(register(w, 'world-bank', { from: 1990, to: 1990, indicators: [INDICATOR] }), (e: any) => e.code === 'refresh_plan_limit' && e.status === 409);
  assert.equal((await register(w, 'world-bank', { from: 2023, to: 2024, indicators: ['SP.POP.TOTL', 'NY.GDP.MKTP.CD'] })).id, a.id,
    'an active plan can still be re-registered at the cap');
});

/** An invented importer over invented sources: it records each call and answers as told. */
function fakes(w: ReturnType<typeof world>, ids: string[], answer: (source: string) => Promise<ImportReport> | ImportReport) {
  for (const id of ids) w.db.prepare(`INSERT INTO research_market_sources(id,name,source_url,dataset_or_edition,refresh_policy,enabled)
    VALUES(?,?,'https://example.org/invented','invented','monthly',1)`).run(id, 'Invented ' + id);
  const calls: { source: string; params: unknown; cursor: unknown }[] = [];
  const registry: Record<string, any> = {};
  for (const id of ids) registry[id] = { source_id: id, validate: (p: unknown) => p,
    run: async (_env: unknown, params: unknown, cursor: unknown) => { calls.push({ source: id, params, cursor }); return answer(id); } };
  const add = (source: string, n: number, due = NOW) => w.db.prepare(`INSERT INTO research_market_refresh_plans(source_id,importer,params_json,reason,created_at,due_at)
    VALUES(?,?,?,'invented',?,?) RETURNING id`).get(source, source, JSON.stringify({ n }), new Date(NOW).toISOString(), new Date(due).toISOString()) as { id: number };
  return { calls, registry, add };
}
const ok = (source: string, run_id = 1): ImportReport => ({ run_id, source_id: source, vintage: 'v', status: 'succeeded', rows_seen: 1,
  rows_inserted: 0, rows_unchanged: 1, next_cursor: null, failure: null });

test('a run is bounded: one batch per source, at most the per-run budget, oldest due first, the rest deferred', async t => {
  const w = world(t), f = fakes(w, ['fixture-a', 'fixture-b', 'fixture-c'], s => ok(s));
  f.add('fixture-a', 1, NOW - 3 * MIN); f.add('fixture-a', 2, NOW - 4 * MIN); f.add('fixture-b', 3, NOW - 2 * MIN);
  f.add('fixture-c', 4, NOW - MIN); f.add('fixture-c', 5, NOW + MIN);
  const r = await w.tick(NOW, f.registry);
  assert.equal(REFRESH_LIMITS.batches_per_run, 2);
  assert.deepEqual(f.calls.map(c => [c.source, (c.params as any).n]), [['fixture-a', 2], ['fixture-b', 3]]);
  assert.deepEqual([r.considered, r.ran, r.deferred], [4, 2, 1]);
  assert.match(refreshSummary(r), /ran=2 succeeded=2 .* deferred=1/);
  const next = await w.tick(NOW + MIN, f.registry);
  assert.deepEqual(f.calls.slice(2).map(c => [c.source, (c.params as any).n]), [['fixture-a', 1], ['fixture-c', 4]]);
  assert.equal(next.ran, 2);
});

test('the wall budget stops a run from starting another batch', async t => {
  const w = world(t);
  const f = fakes(w, ['fixture-a', 'fixture-b'], s => { t.mock.timers.tick(REFRESH_LIMITS.wall_ms); return ok(s); });
  f.add('fixture-a', 1); f.add('fixture-b', 2);
  const r = await w.tick(NOW, f.registry);
  assert.deepEqual([r.ran, r.deferred, f.calls.length], [1, 1, 1]);
});

test('two overlapping ticks run each due plan once; an expired lease is taken again, a live one is not', async t => {
  const w = world(t);
  let release!: () => void; const gate = new Promise<void>(r => { release = r; });
  const f = fakes(w, ['fixture-a'], async s => { await gate; return ok(s); });
  const { id } = f.add('fixture-a', 1);
  const one = w.tick(NOW, f.registry), two = w.tick(NOW, f.registry);
  await new Promise(r => setImmediate(r)); release();
  const [a, b] = await Promise.all([one, two]);
  assert.equal(f.calls.length, 1);
  assert.deepEqual([a.ran + b.ran, a.raced + b.raced], [1, 1]);
  assert.equal(w.plan(id).lease_expires_at, null, 'the lease is released after the batch');
  // A tick that died holding a lease: the plan waits for the lease to expire, then runs.
  w.db.prepare('UPDATE research_market_refresh_plans SET due_at=?,lease_expires_at=? WHERE id=?')
    .run(new Date(NOW).toISOString(), new Date(NOW + 2 * MIN).toISOString(), id);
  assert.equal((await w.tick(NOW + MIN, f.registry)).ran, 0);
  assert.equal((await w.tick(NOW + 2 * MIN, f.registry)).ran, 1);
});

test('refusals and thrown errors are recorded on the plan with a class, never a message, and never stop the next plan', async t => {
  const w = world(t);
  const f = fakes(w, ['fixture-a', 'fixture-b'], s => {
    if (s === 'fixture-a') throw new ImportRequestError('sec_edgar_identity_not_configured', 409);
    throw new Error('invented secret detail');
  });
  const a = f.add('fixture-a', 1), b = f.add('fixture-b', 2);
  const r = await w.tick(NOW, f.registry);
  assert.deepEqual(r.outcomes.map(o => [o.outcome, o.error]), [['refused', 'refused sec_edgar_identity_not_configured'], ['failed', 'refresh_unavailable']]);
  assert.equal(w.plan(a.id).due_at, new Date(NOW + CHECK_INTERVAL_DAYS.monthly * DAY).toISOString());
  assert.deepEqual([w.plan(a.id).consecutive_failures, w.plan(b.id).consecutive_failures], [1, 1], 'a refusal reads as failing');
  assert.equal(w.plan(b.id).due_at, new Date(NOW + 30 * MIN).toISOString());
  assert.ok(!JSON.stringify(w.plan(b.id)).includes('invented secret'));
  // An importer that does not own the plan's source is refused before it runs.
  w.db.prepare("UPDATE research_market_refresh_plans SET importer='fixture-b',due_at=? WHERE id=?").run(new Date(NOW).toISOString(), a.id);
  const before = f.calls.length;
  await w.tick(NOW + 31 * MIN, { ...f.registry, 'fixture-b': { ...f.registry['fixture-b'], run: async () => ok('fixture-b') } });
  assert.equal(w.plan(a.id).last_error, 'refused unknown_importer');
  assert.equal(f.calls.length, before);
});

test('the schedule arithmetic: pace from the source policy, doubling backoff capped at the interval, retry cursor kept', () => {
  const plan = { cursor: 'c0', consecutive_failures: 0, refresh_policy: 'annual' };
  const failed = (cursor: string | null): ImportReport => ({ ...ok('x', 9), status: 'failed', failure: 'provider_transport', next_cursor: cursor });
  assert.deepEqual(nextPlanState(plan, NOW, { report: failed('retry') }),
    { outcome: 'failed', cursor: 'retry', due_at: new Date(NOW + 30 * MIN).toISOString(), failures: 1, complete: false, run_id: 9, error: 'provider_transport' });
  assert.equal(backoffMs(7 * DAY, 3), 120 * MIN);
  assert.equal(backoffMs(7 * DAY, 40), 7 * DAY);
  assert.equal(nextPlanState({ ...plan, refresh_policy: 'something_new' }, NOW, { report: ok('x') }).due_at, new Date(NOW + 30 * DAY).toISOString());
  assert.equal(nextPlanState({ ...plan, refresh_policy: 'quarterly' }, NOW, { report: ok('x') }).due_at, new Date(NOW + 14 * DAY).toISOString());
  assert.equal(nextPlanState(plan, NOW, { refused: 'invalid_cursor' }).cursor, null);
  assert.equal(nextPlanState(plan, NOW, { refused: 'source_disabled' }).cursor, 'c0');
  assert.equal(nextPlanState(plan, NOW, { report: { ...ok('x'), status: 'partial', failure: 'provider_http HTTP 503', next_cursor: 'c1' } }).cursor, 'c1');
});

test('operators read each plan as current, in progress, failing, stale, off or stopped from its own record', () => {
  const base = { id: 1, active: 1, source_enabled: 1, refresh_policy: 'monthly', created_at: new Date(NOW - DAY).toISOString(), last_complete_at: null,
    consecutive_failures: 0, cursor: null, last_error: null, params_json: '{"from":2024}' };
  const label = (o: Partial<typeof base> | Record<string, unknown>, now = NOW) => describePlan({ ...base, ...o } as any, now).status_label;
  assert.equal(label({}), 'Not yet refreshed');
  assert.equal(label({ cursor: 'c' }), 'In progress');
  assert.equal(label({ last_complete_at: new Date(NOW - 13 * DAY).toISOString() }), 'Current');
  assert.equal(label({ last_complete_at: new Date(NOW - 15 * DAY).toISOString() }), 'Stale');
  assert.equal(label({}, NOW + 15 * DAY), 'Stale', 'a plan that never completed goes stale too');
  assert.equal(label({ consecutive_failures: 1, last_complete_at: new Date(NOW).toISOString() }), 'Failing');
  assert.equal(label({ source_enabled: 0, consecutive_failures: 3 }), 'Off: source disabled');
  assert.equal(label({ active: 0, source_enabled: 0 }), 'Stopped');
  const d = describePlan({ ...base, cursor: 'secret-cursor' } as any, NOW);
  assert.deepEqual([d.params, d.in_progress, d.check_interval_days, 'cursor' in d], [{ from: 2024 }, true, 7, false]);
});

test('HQ routes: a Super Admin with a fresh step-up registers and stops plans with a reason and an audit; HQ admins read them', async t => {
  const w = world(t, { ENVIRONMENT: 'development' });
  for (const [id, role] of [[1, 'admin'], [2, 'admin'], [3, 'founder']] as const)
    w.db.prepare('INSERT INTO users(id,uid,role,name,email,is_active,email_verified) VALUES(?,?,?,?,?,1,1)')
      .run(id, 'fixture-' + id, role, 'Synthetic user', `fixture-${id}@example.test`);
  w.db.prepare('INSERT INTO super_admins(user_id) VALUES(?)').run(1);
  for (const id of [1, 2, 3]) w.db.prepare("INSERT INTO user_sessions(user_id,jti,factor,assurance_level,created_at,last_step_up_at) VALUES(?,?,'totp','totp',?,?)")
    .run(id, 'fixture-' + id, new Date(NOW).toISOString(), new Date(NOW).toISOString());
  const app = new Hono<any>().route(mount.path, imports);
  app.onError((error, c) => refuse(c, AUTH_ERROR_STATUSES[error.message] ?? 500, { code: 'auth_required', message: 'The required operator access is missing.', raw: error }));
  const call = async (who: number, method: string, path: string, body?: unknown) => {
    const token = await new SignJWT({ user_id: who, role: who === 3 ? 'founder' : 'admin', jti: 'fixture-' + who })
      .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(TEST_AUTH));
    const res = await app.request(mount.path + path, { method, headers: { Authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, w.env);
    return { status: res.status, body: await res.json().catch(() => null) as any };
  };
  const ask = { importer: 'world-bank', params: PARAMS, reason: 'Invented monthly refresh' };
  assert.equal((await call(2, 'POST', '/refresh-plans', ask)).status, 403);
  assert.equal((await call(3, 'POST', '/refresh-plans', ask)).status, 403);
  assert.equal((await call(1, 'POST', '/refresh-plans', { ...ask, reason: 'x' })).body.error, 'reason_required');
  const disabled = await call(1, 'POST', '/refresh-plans', { importer: 'sec-edgar-facts', params: { cik: '999001', concepts: ['revenues'], from: 2023, to: 2024 }, reason: 'Invented' });
  assert.deepEqual([disabled.status, disabled.body.error], [409, 'source_disabled']);
  const made = await call(1, 'POST', '/refresh-plans', ask);
  assert.equal(made.status, 201);
  assert.equal(w.calls.length, 0, 'registering a plan calls no provider');
  const id = made.body.plan.id;
  const list = await call(2, 'GET', '/refresh-plans?source=world-bank');
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.items.map((p: any) => [p.id, p.status_label, p.stale, p.failing, p.params]), [[id, 'Not yet refreshed', false, false, PARAMS]]);
  w.db.prepare("UPDATE research_market_refresh_plans SET last_error='raw provider text' WHERE id=?").run(id);
  assert.equal((await call(2, 'GET', '/refresh-plans')).body.items[0].last_error, 'previous_import_error');
  assert.equal((await call(3, 'GET', '/refresh-plans')).status, 403);
  assert.equal((await call(1, 'GET', '/refresh-plans?limit=0')).status, 400);
  assert.equal((await call(2, 'POST', `/refresh-plans/${id}/stop`, { reason: 'Invented stop' })).status, 403);
  assert.equal((await call(1, 'POST', `/refresh-plans/${id}/stop`, {})).body.error, 'reason_required');
  assert.equal((await call(1, 'POST', `/refresh-plans/${id}/stop`, { reason: 'Invented stop' })).status, 200);
  assert.equal((await call(1, 'POST', `/refresh-plans/${id}/stop`, { reason: 'Invented stop' })).status, 404);
  assert.equal((await call(1, 'POST', '/refresh-plans/0/stop', { reason: 'Invented stop' })).status, 400);
  const audits = w.db.prepare("SELECT action FROM admin_audit_log WHERE action LIKE 'market_observation_refresh_plan_%' ORDER BY id").all() as any[];
  assert.deepEqual(audits.map(a => a.action), ['market_observation_refresh_plan_registered', 'market_observation_refresh_plan_stopped']);
});

test('the existing tick is the only scheduler, gated on HQ, and the refresh writes no market-intelligence row or index', () => {
  const index = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  const hook = index.match(/if \(hqCadences && now\.getUTCMinutes\(\) % 5 === 2\) \{\s*try \{\s*const \{ runMarketObservationRefresh, refreshSummary \} = await import\('\.\/services\/marketObservations\/refresh'\);/g);
  assert.equal(hook?.length, 1, 'one hook, inside scheduled(), gated on hqCadences');
  assert.equal(index.match(/marketObservations\/refresh/g)?.length, 1);
  const service = readFileSync(new URL('../src/services/marketObservations/refresh.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(service, /market_intel|setInterval|setTimeout|scheduled\(|crons?\b/i);
  const workflows = new URL('../../.github/workflows/', import.meta.url);
  for (const f of readdirSync(workflows)) assert.doesNotMatch(readFileSync(new URL(f, workflows), 'utf8'), /refresh-plans|marketObservations\/refresh/, f);
  const toml = readFileSync(new URL('../../wrangler.toml', import.meta.url), 'utf8');
  assert.doesNotMatch(toml, /market.observation/i, 'no cron of its own');
});
