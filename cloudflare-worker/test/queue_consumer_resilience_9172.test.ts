/**
 * D9172 (#9172) — the job queue consumer neither dead-letters a burst of AI jobs nor lets one
 * message's D1 or KV error take the batch down.
 *
 *   · 30 AI jobs against a budget of 5 a minute all run, once each, and none reaches the DLQ:
 *     an over-budget job is sent again with a delay and the original acked, so a deferral
 *     spends no delivery (the platform below counts every `retry()` against `max_retries`);
 *   · a `RATE_LIMITS.get` that throws on one message leaves the others acked and run, and that
 *     message's claim released and retried with the first backoff;
 *   · a claim that throws, and a handler that throws, retry only that message, with a backoff by attempt;
 *   · when the resend itself fails, the deferral falls back to `retry({ delaySeconds })`;
 *   · each job queue consumer block in wrangler.toml has `retry_delay`.
 *
 * Real SQLite (the migrated schema); RATE_LIMITS is an in-memory KV; the clock is injected.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/queue_consumer_resilience_9172.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { d1Over } from './_d1_sqlite.mjs';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import {
  queueConsumer, retryDelaySeconds, AI_BUDGET_PER_MIN, AI_BUDGET_DEFER_SECONDS, JOB_RETRY_BASE_SECONDS,
} from '../src/queue-consumer.ts';

const MAX_RETRIES = 3;       // `max_retries` on studioos-job-queue in wrangler.toml
const MAX_BATCH = 25;        // `max_batch_size`

function kv(opts: { throwOn?: (n: number) => boolean } = {}) {
  const m = new Map<string, string>();
  let gets = 0;
  return {
    map: m,
    async get(k: string) { gets += 1; if (opts.throwOn?.(gets)) throw new Error('KV GET failed: 503'); return m.get(k) ?? null; },
    async put(k: string, v: string) { m.set(k, v); },
  };
}

function world(opts: { rateLimits?: any; queue?: any } = {}) {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  const env: any = { DB: d1Over(db), RATE_LIMITS: opts.rateLimits ?? kv(), JOB_QUEUE: opts.queue };
  return { db, env };
}

const quietly = async <T>(fn: () => Promise<T>): Promise<T> => {
  const { warn, error, info } = console;
  console.warn = () => {}; console.error = () => {}; console.info = () => {};
  try { return await fn(); } finally { console.warn = warn; console.error = error; console.info = info; }
};

type Outcome = { state: 'none' | 'ack' | 'retry'; delaySeconds?: number };
function message(body: any, attempts = 1, id = `m-${body.idempotency_key}`) {
  const o: Outcome = { state: 'none' };
  return {
    o,
    m: {
      id, body, attempts, timestamp: new Date('2026-11-29T09:00:00Z'),
      ack() { o.state = 'ack'; },
      retry(r?: { delaySeconds?: number }) { o.state = 'retry'; o.delaySeconds = r?.delaySeconds; },
    },
  };
}
const ctx: any = { waitUntil() {}, passThroughOnException() {} };
const aiJob = (i: number) => ({ job_type: 'ai_scoring', payload: { i }, idempotency_key: `job-${i}` });

test('30 AI jobs against a budget of 5 a minute all run once, and none reaches the DLQ', async () => {
  // Mutation checked: the budget deferral back to `message.retry({ delaySeconds: 60 })` → jobs reach the DLQ.
  assert.equal(AI_BUDGET_PER_MIN, 5);
  let clock = Date.parse('2026-11-29T10:00:00Z');
  type Pending = { body: any; attempts: number; at: number };
  const pending: Pending[] = [];
  const queue = { async send(body: any, o?: { delaySeconds?: number }) { pending.push({ body, attempts: 1, at: clock + (o?.delaySeconds ?? 0) * 1000 }); } };
  const { env } = world({ queue });
  for (let i = 0; i < 30; i += 1) pending.push({ body: aiJob(i), attempts: 1, at: clock });
  const ran = new Map<number, number>();
  const handleJob = async (_e: any, job: any) => { const i = JSON.parse(job.payload).i; ran.set(i, (ran.get(i) ?? 0) + 1); };
  let deadLettered = 0, retries = 0;
  for (let round = 0; pending.length && round < 200; round += 1) {
    const due = pending.filter((p) => p.at <= clock).slice(0, MAX_BATCH);
    if (!due.length) { clock = Math.min(...pending.map((p) => p.at)); continue; }
    for (const d of due) pending.splice(pending.indexOf(d), 1);
    const ms = due.map((d) => ({ d, ...message(d.body, d.attempts) }));
    await quietly(() => queueConsumer({ queue: 'studioos-job-queue', messages: ms.map((x) => x.m) } as any, env, ctx, { now: () => new Date(clock), handleJob }));
    for (const { d, o } of ms) {
      if (o.state !== 'retry') continue;
      retries += 1;
      if (d.attempts > MAX_RETRIES) deadLettered += 1;
      else pending.push({ body: d.body, attempts: d.attempts + 1, at: clock + (o.delaySeconds ?? 0) * 1000 });
    }
    clock += 1000;
  }
  assert.equal(pending.length, 0, 'every message settled');
  assert.equal(deadLettered, 0, 'no job reached the dead-letter queue');
  assert.equal(retries, 0, 'a deferral spends no delivery');
  assert.equal(ran.size, 30);
  for (const [i, n] of ran) assert.equal(n, 1, `job ${i} ran once`);
});

test('a RATE_LIMITS.get that throws on one message: the others run and ack; its claim is released and it retries with the first backoff', async () => {
  // Mutation checked: the per-message try/catch removed → the throw rejects the batch and the claim stays.
  const { db, env } = world({ rateLimits: kv({ throwOn: (n) => n === 2 }) });
  const ran: string[] = [];
  const handleJob = async (_e: any, job: any) => { ran.push(JSON.parse(job.payload).i); };
  const ms = [0, 1, 2].map((i) => message(aiJob(i)));
  await quietly(() => queueConsumer({ queue: 'studioos-job-queue', messages: ms.map((x) => x.m) } as any, env, ctx, { handleJob }));
  assert.deepEqual(ms.map((x) => x.o.state), ['ack', 'retry', 'ack']);
  assert.equal(ms[1].o.delaySeconds, JOB_RETRY_BASE_SECONDS);
  assert.deepEqual(ran, [0, 2]);
  // Mutation checked: the catch not releasing an owned claim → the row stays and the retry waits out the lease.
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM job_idempotency WHERE idempotency_key = ?').get('job-1')!.n, 0, 'the failed message holds no claim');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM job_idempotency WHERE result_json IS NOT NULL').get()!.n, 2);
});

test('a claim that throws retries only that message, and leaves any other delivery claim alone', async () => {
  const { db, env } = world();
  const inner = env.DB;
  let n = 0;
  env.DB = { prepare(sql: string) {
    const st = inner.prepare(sql);
    if (/INSERT OR IGNORE INTO job_idempotency/.test(sql) && ++n === 1) return { bind: () => ({ run: async () => { throw new Error('D1_ERROR: network connection lost'); } }) };
    return st;
  } };
  db.prepare(`INSERT INTO job_idempotency (idempotency_key) VALUES ('job-9')`).run(); // another delivery's claim
  const ms = [message({ job_type: 'webhook_noop', payload: {}, idempotency_key: 'job-9' }, 2), message({ job_type: 'webhook_noop', payload: {}, idempotency_key: 'job-8' })];
  await quietly(() => queueConsumer({ queue: 'studioos-job-queue', messages: ms.map((x) => x.m) } as any, env, ctx, { handleJob: async () => {} }));
  assert.equal(ms[0].o.state, 'retry');
  assert.equal(ms[0].o.delaySeconds, 2 * JOB_RETRY_BASE_SECONDS, 'the second attempt backs off twice the base');
  assert.equal(ms[1].o.state, 'ack');
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM job_idempotency WHERE idempotency_key = 'job-9'`).get()!.n, 1, 'not this delivery\'s claim to release');
});

test('a handler that throws releases its claim and retries with a backoff by attempt', async () => {
  const { db, env } = world();
  const { m, o } = message({ job_type: 'webhook_noop', payload: {}, idempotency_key: 'job-h' }, 3);
  await quietly(() => queueConsumer({ queue: 'studioos-job-queue', messages: [m] } as any, env, ctx, { handleJob: async () => { throw new Error('upstream 502'); } }));
  assert.equal(o.state, 'retry');
  assert.equal(o.delaySeconds, 4 * JOB_RETRY_BASE_SECONDS);
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM job_idempotency WHERE idempotency_key = 'job-h'`).get()!.n, 0);
});

test('a deferral whose resend fails falls back to retry with the same delay', async () => {
  // Mutation checked: the fallback acking anyway → the job is lost.
  const queue = { async send() { throw new Error('Queue send failed: 500'); } };
  const rateLimits = kv();
  const { env } = world({ queue, rateLimits });
  const at = new Date('2026-11-29T10:00:00Z');
  rateLimits.map.set(`ai:budget:${at.toISOString().slice(0, 16)}`, String(AI_BUDGET_PER_MIN));
  const { m, o } = message(aiJob(1));
  await quietly(() => queueConsumer({ queue: 'studioos-job-queue', messages: [m] } as any, env, ctx, { now: () => at, handleJob: async () => assert.fail('over budget') }));
  assert.equal(o.state, 'retry');
  assert.equal(o.delaySeconds, AI_BUDGET_DEFER_SECONDS);
});

test('the backoff doubles per attempt from 30 seconds and stops at five minutes', () => {
  assert.deepEqual([undefined, 0, 1, 2, 3, 4, 5, 50].map((a) => retryDelaySeconds(a as any)), [30, 30, 30, 60, 120, 240, 300, 300]);
});

test('every job queue consumer block in wrangler.toml sets retry_delay', () => {
  // Mutation checked: the preview block's retry_delay removed → this fails.
  const toml = readFileSync(new URL('../../wrangler.toml', import.meta.url), 'utf8');
  const blocks = toml.split(/^\[\[/m).filter((b) => /^(?:env\.\w+\.)?queues\.consumers\]\]/.test(b) && /^queue\s*=\s*"studioos-job-queue(?:-preview)?"/m.test(b));
  assert.equal(blocks.length, 3, 'top-level, production and preview');
  for (const b of blocks) assert.match(b, /^retry_delay\s*=\s*30$/m, b.split('\n')[0]);
});
