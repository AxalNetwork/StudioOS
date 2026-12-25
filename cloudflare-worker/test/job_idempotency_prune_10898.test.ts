/**
 * D10898 (#10898) — finished queue-job claims keep 30 days; unfinished ones and once-only markers are never pruned.
 * Batches are bounded, a failure is one failed cron sub-task, and the delete walks the time index.
 *
 * Real SQLite (the migrated schema through `_schema_once.mjs`), synthetic keys, a fixed clock.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/job_idempotency_prune_10898.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { d1Over } from './_d1_sqlite.mjs';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { CronTaskLog } from '../src/util/cronHistory.ts';
import infra from '../src/routes/infra.ts';
import { queueConsumer } from '../src/queue-consumer.ts';
import { HARNESS_ADMIN_ID, HARNESS_JWT_SECRET, seedHarnessAdmin } from './_queue_scenarios.ts';
import { JOB_CLAIM_DELETE, JOB_CLAIM_RETENTION_DAYS, pruneJobClaims, runJobClaimPrune } from '../src/services/jobClaimPrune.ts';
import { runLogPrune } from '../src/services/logRetention.ts';
import { NON_CLAIM_KEY_PATTERNS } from '../src/services/unresolvedOperations.ts';

const NOW = new Date('2026-12-23T03:00:00Z');
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString().slice(0, 19).replace('T', ' ');

function world() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  const claim = (key: string, at: string, result: string | null = '{"ok":true}') =>
    db.prepare('INSERT INTO job_idempotency(idempotency_key, first_seen_at, result_json) VALUES (?,?,?)').run(key, at, result);
  const keys = () => db.prepare('SELECT idempotency_key AS k FROM job_idempotency ORDER BY rowid').all().map((r: any) => r.k);
  return { db, claim, keys, env: { DB: d1Over(db) } as any };
}

test('a finished claim goes after 30 days; one a day younger, and one with an offset inside the window, stay', async () => {
  const w = world();
  w.claim('old', daysAgo(31));
  w.claim('null-result', daysAgo(31), 'null');
  w.claim('young', daysAgo(29));
  w.claim('at-cutoff', daysAgo(JOB_CLAIM_RETENTION_DAYS));
  // 04:30 UTC on the cutoff's day, written with an offset: as text it sorts before the cutoff.
  w.claim('offset', '2026-11-22T23:30:00-05:00');
  w.claim('offset-at-cutoff', '2026-11-22T22:00:00-05:00');
  assert.deepEqual(await pruneJobClaims(w.env, { now: NOW }), { deleted: 2, batches: 1, capped: false });
  assert.deepEqual(w.keys(), ['young', 'at-cutoff', 'offset', 'offset-at-cutoff']);
});

test('an unfinished claim is kept whatever its age, and so is a once-only marker, even one holding a result', async () => {
  const w = world();
  w.claim('unfinished', daysAgo(400), null);
  const markers = NON_CLAIM_KEY_PATTERNS.map((p) => p.replace('%', '2020-01-01'));
  for (const m of markers) { w.claim(m, daysAgo(400), null); w.claim(`${m}:held`, daysAgo(400)); }
  w.claim('finished', daysAgo(400));
  assert.equal((await pruneJobClaims(w.env, { now: NOW })).deleted, 1);
  assert.deepEqual(w.keys(), ['unfinished', ...markers.flatMap((m) => [m, `${m}:held`])]);
});

/** The admin route, the queue and the consumer: what an operator's repeated capital call really does to the fund. */
function operator(t: any) {
  const w = world();
  for (const k of ['warn', 'error', 'info', 'log'] as const) t.mock.method(console, k, () => {});
  seedHarnessAdmin(w.db);
  w.db.exec("INSERT INTO vc_funds (id, name, deployed_capital) VALUES (1, 'Fund', 0)");
  const sent: any[] = [];
  const env: any = { ...w.env, JWT_SECRET: HARNESS_JWT_SECRET, ENVIRONMENT: 'development', USE_CF_QUEUE: 'true', JOB_QUEUE: { send: async (b: any) => { sent.push(JSON.parse(JSON.stringify(b))); } } };
  const send = async (key = 'q4-call') => {
    const token = await new SignJWT({ user_id: HARNESS_ADMIN_ID, role: 'admin' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(HARNESS_JWT_SECRET));
    const res = await infra.request('/enqueue', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ job_type: 'capital_call', payload: { fund_id: 1, amount: 500 }, idempotency_key: key }) }, env);
    await queueConsumer({ queue: 'studioos-job-queue', messages: sent.splice(0).map((body, i) => ({ id: `m${i}`, body, attempts: 1, timestamp: new Date(0), ack: () => {}, retry: () => {} })) } as any, env, {} as any);
    return await res.json() as any;
  };
  const age = () => w.db.exec("UPDATE job_idempotency SET first_seen_at = '2026-11-01 00:00:00'");
  return { ...w, env, send, age, deployed: () => (w.db.prepare('SELECT deployed_capital AS n FROM vc_funds WHERE id = 1').get() as any).n };
}

test('an operator’s own key still stops a second capital call after the prune', async (t) => {
  const w = operator(t);
  assert.equal((await w.send()).idempotency_key, 'q4-call', 'the operator is told the key they typed');
  assert.deepEqual([w.deployed(), w.keys()], [500, ['operator:q4-call']]);
  w.age(); w.claim('finished', daysAgo(40));
  assert.equal((await pruneJobClaims(w.env, { now: NOW })).deleted, 1);
  await w.send();
  assert.equal(w.deployed(), 500);
  await w.send('another');
  assert.equal(w.deployed(), 1000, 'a new key is a new call');
});

test('a key already used without the mark still stops a second run', async (t) => {
  const w = operator(t);
  w.claim('q4-call', daysAgo(3));
  await w.send();
  assert.deepEqual([w.deployed(), w.keys()], [0, ['q4-call']]);
  const d1 = operator(t); delete d1.env.USE_CF_QUEUE; delete d1.env.JOB_QUEUE;
  d1.db.exec("INSERT INTO queue_jobs (job_type, payload, status, idempotency_key) VALUES ('capital_call', '{}', 'completed', 'q4-call')");
  await d1.send();
  assert.equal((d1.db.prepare('SELECT COUNT(*) AS n FROM queue_jobs').get() as any).n, 1);
});

test('a run stops at its bound and the next run deletes the rest', async () => {
  const w = world();
  w.claim('unfinished', daysAgo(99), null);
  for (let i = 0; i < 7; i += 1) w.claim(`old-${i}`, daysAgo(40));
  const bound = { now: NOW, batchRows: 2, maxBatches: 2 };
  assert.deepEqual(await pruneJobClaims(w.env, bound), { deleted: 4, batches: 2, capped: true });
  assert.equal(w.keys().length, 4);
  assert.deepEqual(await pruneJobClaims(w.env, bound), { deleted: 3, batches: 2, capped: false });
  assert.deepEqual(w.keys(), ['unfinished']);
});

test('a failed delete is one failed sub-task, and the log prune beside it still runs', async () => {
  const w = world();
  w.claim('old', daysAgo(40));
  const tasks = new CronTaskLog();
  const record = { done: (t: string, n?: string) => tasks.done(t, n), failed: (t: string, ...d: unknown[]) => tasks.failed(t, ...d) };
  const inner: any = w.env.DB;
  const DB = new Proxy(inner, { get: (t, k) => (k === 'prepare' ? (sql: string) => {
    if (/DELETE FROM job_idempotency/.test(sql)) throw new Error('D1_ERROR: injected failure');
    return t.prepare(sql);
  } : Reflect.get(t, k)) });
  await runJobClaimPrune({ DB } as any, NOW, record);
  await runLogPrune({ DB } as any, NOW, record);
  assert.deepEqual(tasks.outcomes.map((o) => [o.task, o.outcome]), [['job claim prune', 'failed'],
    ...['system_metrics', 'error_logs', 'rate_limit_logs', 'cf_dlq_mirror'].map((t) => [`log prune ${t}`, 'done'])]);
  assert.deepEqual(w.keys(), ['old']);
  await runJobClaimPrune(w.env, NOW, record);
  assert.deepEqual([tasks.outcomes.at(-1)!.outcome, tasks.outcomes.at(-1)!.note], ['done', 'deleted=1 batches=1']);
});

test('the delete walks the time index, and the 03:00 block runs it in its own try', () => {
  const plan = world().db.prepare(`EXPLAIN QUERY PLAN ${JOB_CLAIM_DELETE}`).all(daysAgo(30), ...NON_CLAIM_KEY_PATTERNS, 500).map((r: any) => r.detail);
  assert.ok(plan.includes('SEARCH job_idempotency USING INDEX idx_job_idem_first_seen (first_seen_at<?)'), plan.join(' | '));
  assert.ok(!plan.some((d: string) => d.startsWith('SCAN')), plan.join(' | '));
  const src = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  const blocks = src.match(/if \(now\.getUTCHours\(\) === 3 && now\.getUTCMinutes\(\) === 0\) \{[\s\S]*?\n {8}\}/g) ?? [];
  const mine = blocks.filter((b) => b.includes('runJobClaimPrune(env, now, {'));
  assert.equal(mine.length, 1);
  assert.match(mine[0], /try \{[\s\S]*catch \(e\) \{ taskFailed\('job claim prune', e\); \}/);
  assert.doesNotMatch(mine[0], /runLogPrune|Jobs\.cleanup/);
});
