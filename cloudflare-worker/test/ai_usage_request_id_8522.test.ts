/**
 * D8522 part 2 (#8522): an AI usage row names the request it served, and a run with no token count is not read as
 * one that used none. Real SQLite on the whole migrated schema; the shipped middleware and the one writer.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { observabilityMiddleware } from '../src/middleware/observability.ts';
import { recordUsage, type UsageMeta } from '../src/services/aiRouter.ts';
import { loadTokenAnomalies } from '../src/services/tokenAnomalies.ts';
import { currentRequestId, requestIdOf, withRequestId } from '../src/util/requestContext.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';

const RAY_A = '8f2b1c3d4e5f6a7b-ZRH', RAY_B = '0123456789abcdef-CDG';
const META: UsageMeta = {
  task: 'chat' as any, model: '@cf/meta/llama', latency_ms: 1, prompt_tokens: 1, completion_tokens: 1,
  est_cost_usd: 0, fallback_used: false, cached: false, safety_score: null,
};
function fixture() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  loadSchema(db);
  return { db, env: { DB: d1Over(db), ENVIRONMENT: 'development' } as any };
}
const ids = (db: DatabaseSync) => Object.fromEntries((db.prepare('SELECT surface, request_id FROM ai_usage_logs').all() as any[]).map((r) => [r.surface, r.request_id]));
const tick = () => new Promise((r) => setTimeout(r, 5));

function app(env: any) {
  const pending: Promise<unknown>[] = [];
  const a = new Hono<any>();
  a.use('/api/*', async (c, next) => { c.set('currentUser', null); await next(); }, observabilityMiddleware({ random: () => 1 }));
  a.get('/api/run/:name', async (c) => {
    await tick(); // two requests interleave here
    await recordUsage(env, { userId: 1, surface: `/${c.req.param('name')}` }, META, null);
    c.executionCtx.waitUntil((async () => { await tick(); await recordUsage(env, { userId: 1, surface: `/${c.req.param('name')}/later` }, META, null); })());
    return c.json({ ok: true });
  });
  a.get('/api/own', async (c) => { await recordUsage(env, { userId: 1, surface: '/own', requestId: 'given' }, META, null); return c.json({}); });
  const get = (path: string, ray?: string) => a.request(path, { headers: ray ? { 'cf-ray': ray } : {} }, env,
    { waitUntil: (p: Promise<unknown>) => { pending.push(p); }, passThroughOnException() {} } as any);
  return { get, settle: () => Promise.all(pending) };
}

test('each request’s rows carry its own id, across an interleaved request and the work left after the response', async () => {
  const { db, env } = fixture();
  const { get, settle } = app(env);
  const done = await Promise.all([get('/api/run/a', RAY_A), get('/api/run/b', RAY_B)]);
  assert.deepEqual(done.map((r) => r.status), [200, 200]);
  await settle();
  assert.deepEqual(ids(db), { '/a': RAY_A, '/a/later': RAY_A, '/b': RAY_B, '/b/later': RAY_B });
});

test('an id the caller gives wins; no header, a header that is not a ray, or no request reads "not reported"', async () => {
  const { db, env } = fixture();
  const { get, settle } = app(env);
  await get('/api/own', RAY_A);
  await get('/api/run/none');
  await get('/api/run/bad', 'someone@example.com');
  await recordUsage(env, { userId: 1, surface: '/cron' }, META, null);
  await settle();
  assert.deepEqual(ids(db), {
    '/own': 'given', '/none': 'not reported', '/none/later': 'not reported', '/bad': 'not reported', '/bad/later': 'not reported', '/cron': 'not reported',
  });
});

test('only a ray is an id, and a context without one does not show the outer one’s', () => {
  assert.equal(requestIdOf(RAY_A), RAY_A);
  assert.equal(requestIdOf('8f2b1c3d4e5f6a7b'), '8f2b1c3d4e5f6a7b');
  for (const bad of [null, undefined, '', 'x', `${RAY_A} `, `x${RAY_A}`, RAY_A.toLowerCase(), '8F2B1C3D4E5F6A7B-ZRH']) assert.equal(requestIdOf(bad), null, String(bad));
  withRequestId(RAY_A, () => {
    withRequestId(null, () => assert.equal(currentRequestId(), null));
    assert.equal(currentRequestId(), RAY_A, 'the outer request has its own id again');
  });
  assert.equal(currentRequestId(), null);
});

test('runs with no token count are counted apart: never a spike, never a cleared account, and old rows are not guessed', async () => {
  const { db, env } = fixture();
  const row = (user: number | null, hoursAgo: number, reported: number | null, cached = 0) => db.prepare(
    `INSERT INTO ai_usage_logs (user_id, task, model, cached, tokens_reported, created_at) VALUES (?, 'chat', 'm', ?, ?, datetime('now', ?))`,
  ).run(user, cached, reported, `-${hoursAgo} hours`);
  row(1, 1, 0); row(1, 2, 0); row(2, 3, 0); row(3, 1, 1); row(4, 1, null);
  row(2, 48, 0); // before the window
  row(5, 1, 0, 1); // a cache hit spends nothing
  const a = await loadTokenAnomalies(env);
  assert.equal(a.available, true);
  if (!a.available) return;
  assert.deepEqual([a.count, a.no_baseline, a.unmeasured_runs, a.unmeasured_accounts, a.accounts_checked], [0, 0, 3, 2, 4]);
});
