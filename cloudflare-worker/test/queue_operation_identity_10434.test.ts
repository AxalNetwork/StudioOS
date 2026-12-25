/**
 * D10434 (#10434): one operation key is one job on either transport, and a key
 * reused with a different payload is a conflict that runs nothing.
 *
 * The same cases run against the D1 drain and the Cloudflare Queues consumer
 * (a stubbed queue), over the migrated schema. The effect is the one
 * `capital_call` makes: a fund's `deployed_capital` goes up by the amount.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { d1Over } from './_d1_sqlite.mjs';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { HARNESS_ADMIN_ID, HARNESS_JWT_SECRET, seedHarnessAdmin } from './_queue_scenarios.ts';
import { enqueueJob } from '../src/services/queue.ts';
import { processQueueBatch } from '../src/services/queueWorker.ts';
import { queueConsumer } from '../src/queue-consumer.ts';
import { Jobs, canonicalJson, payloadDigest } from '../src/models/jobs.ts';
import infra from '../src/routes/infra.ts';

const quiet = async <T>(fn: () => Promise<T>) => {
  const { warn, error, info } = console;
  console.warn = () => {}; console.error = () => {}; console.info = () => {};
  try { return await fn(); } finally { console.warn = warn; console.error = error; console.info = info; }
};

function world(transport: 'd1' | 'cf_queue') {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  seedHarnessAdmin(db);
  db.exec("INSERT INTO vc_funds (id, name, deployed_capital) VALUES (1, 'Fund', 0)");
  const sent: any[] = [];
  const settled: string[] = [];
  const env: any = { DB: d1Over(db), JWT_SECRET: HARNESS_JWT_SECRET, ENVIRONMENT: 'development' };
  if (transport === 'cf_queue') Object.assign(env, { USE_CF_QUEUE: 'true', JOB_QUEUE: { send: async (b: any) => { sent.push(JSON.parse(JSON.stringify(b))); } } });
  const deliver = (bodies: any[]) => quiet(() => queueConsumer({
    queue: 'studioos-job-queue',
    messages: bodies.map((body, i) => ({ id: `m${i}`, body, attempts: 1, timestamp: new Date(0), ack: () => settled.push('ack'), retry: () => settled.push('retry') })),
  } as any, env, {} as any));
  return {
    db, env, sent, settled, deliver,
    call: (key: string | undefined, amount: number, type: any = 'capital_call') => quiet(() => enqueueJob(env, type, { fund_id: 1, amount }, key ? { idempotency_key: key } : undefined)),
    drain: () => (transport === 'd1' ? quiet(() => processQueueBatch(env, 50)) : deliver(sent.splice(0))),
    deployed: () => (db.prepare('SELECT deployed_capital AS n FROM vc_funds WHERE id = 1').get() as any).n,
    rows: () => (db.prepare('SELECT COUNT(*) AS n FROM queue_jobs').get() as any).n,
    conflicts: () => db.prepare("SELECT source, details FROM error_logs WHERE message = 'idempotency key reused with a different payload'").all() as any[],
  };
}

for (const transport of ['d1', 'cf_queue'] as const) {
  test(`${transport}: the same key enqueued three times has one effect`, async () => {
    const w = world(transport);
    const first = await w.call('op-1', 100);
    const again = [await w.call('op-1', 100), await w.call('op-1', 100)];
    assert.equal(first.outcome, 'queued');
    if (transport === 'd1') {
      assert.deepEqual(again.map((r) => [r.outcome, r.job!.id]), [['duplicate', first.job!.id], ['duplicate', first.job!.id]]);
      assert.equal(w.rows(), 1);
    }
    await w.drain();
    assert.equal(w.deployed(), 100);
    assert.equal(w.conflicts().length, 0);
  });

  test(`${transport}: the same key with a changed payload is a conflict: no second effect, one record without the key or payload`, async () => {
    const w = world(transport);
    await w.call('op-1', 100);
    const changed = await w.call('op-1', 250);
    assert.equal(changed.outcome, transport === 'd1' ? 'conflict' : 'queued', 'only the consumer can see it on Cloudflare Queues');
    await w.drain();
    assert.equal(w.deployed(), 100);
    assert.equal(w.settled.includes('retry'), false, 'never redelivered');
    const logged = w.conflicts();
    assert.equal(logged.length, 1);
    assert.deepEqual(JSON.parse(logged[0].details), { class: 'idempotency_conflict', job_type: 'capital_call' });
  });

  test(`${transport}: a key reused for another job type is a conflict`, async () => {
    const w = world(transport);
    await w.call('op-1', 100);
    await w.call('op-1', 100, 'metrics_aggregation');
    await w.drain();
    assert.equal(w.conflicts().length, 1);
    assert.equal((w.db.prepare("SELECT COUNT(*) AS n FROM system_metrics WHERE metric_name = 'projects_24h'").get() as any).n, 0);
  });

  test(`${transport}: a new key, and a call with no key, are each their own effect`, async () => {
    const w = world(transport);
    await w.call('op-1', 100); await w.call('op-2', 100);
    await w.call(undefined, 10); await w.call(undefined, 10);
    await w.drain();
    assert.equal(w.deployed(), 220);
  });

  test(`${transport}: after completion a late duplicate does nothing, and a late changed payload is a conflict`, async () => {
    const w = world(transport);
    await w.call('op-1', 100); await w.drain();
    await w.call('op-1', 100); await w.drain();
    assert.equal(w.deployed(), 100);
    assert.equal(w.conflicts().length, 0);
    await w.call('op-1', 250); await w.drain();
    assert.equal(w.deployed(), 100);
    assert.equal(w.conflicts().length, 1);
  });
}

test('d1: a row with no digest is a duplicate, never a conflict, and enqueueMany keys each payload', async () => {
  const w = world('d1');
  w.db.exec(`INSERT INTO queue_jobs (job_type, payload, idempotency_key) VALUES ('capital_call', '{"fund_id":1,"amount":100}', 'old')`);
  assert.equal((await w.call('old', 250)).outcome, 'duplicate');
  const many = await quiet(() => Jobs.enqueueMany(w.env, 'capital_call', [{ fund_id: 1, amount: 5 }, { fund_id: 1, amount: 5 }, { fund_id: 1, amount: 6 }], { idempotency_key: (p) => `many-${p.fund_id}` }));
  assert.deepEqual(many!.map((r) => r.outcome), ['queued', 'duplicate', 'conflict']);
  assert.equal(await Jobs.enqueueMany(w.env, 'capital_call', [], { idempotency_key: () => 'x' }), undefined);
  await w.drain();
  assert.equal(w.deployed(), 105);
});

test('d1: the key is free again once cleanup has deleted its finished row', async () => {
  const w = world('d1');
  await w.call('op-1', 100); await w.drain();
  w.db.exec("UPDATE queue_jobs SET created_at = datetime('now', '-8 days')");
  await quiet(() => Jobs.cleanup(w.env));
  assert.equal((await w.call('op-1', 250)).outcome, 'queued');
});

test('cf_queue: a message with no digest, and a claim row with none, run and dedupe as before', async () => {
  const w = world('cf_queue');
  const bare = (key: string, amount: number) => ({ job_type: 'capital_call', payload: { fund_id: 1, amount }, idempotency_key: key });
  await w.deliver([bare('old', 100), bare('old', 100)]);
  assert.equal(w.deployed(), 100);
  await w.call('old', 250); await w.drain();
  assert.equal(w.deployed(), 100, 'the claim is done; no digest to compare');
  await w.call('new', 1); await w.drain(); await w.deliver([bare('new', 999)]);
  assert.equal(w.deployed(), 101);
  assert.equal(w.conflicts().length, 0);
});

test('cf_queue: a stale claim is taken over by the same payload only, and the takeover records its digest', async () => {
  const w = world('cf_queue');
  const claim = (key: string, digest: string | null) => w.db.prepare("INSERT INTO job_idempotency (idempotency_key, first_seen_at, payload_digest) VALUES (?, datetime('now', '-1 hour'), ?)").run(key, digest);
  const same = await payloadDigest('capital_call', { fund_id: 1, amount: 100 });
  claim('same', same); claim('other', 'f'.repeat(64)); claim('bare', null);
  await w.call('same', 100); await w.call('other', 100); await w.call('bare', 100);
  await w.drain();
  assert.equal(w.deployed(), 200);
  assert.equal(w.conflicts().length, 1);
  const row = (k: string) => w.db.prepare('SELECT result_json, payload_digest FROM job_idempotency WHERE idempotency_key = ?').get(k) as any;
  assert.equal(row('bare').payload_digest, same);
  assert.equal(row('other').result_json, null, 'the other claim is left as it was');
});

test('the digest ignores key order and what JSON drops, and nothing else', async () => {
  assert.equal(canonicalJson({ b: [{ d: 1, c: undefined }], a: 2 }), '{"a":2,"b":[{"d":1}]}');
  assert.equal(canonicalJson(undefined), '{}');
  const d = (v: any) => payloadDigest('capital_call', v);
  assert.equal(await d({ a: 1, b: { c: 1, d: 2 } }), await d({ b: { d: 2, c: 1 }, a: 1 }));
  assert.notEqual(await d({ a: [1, 2] }), await d({ a: [2, 1] }));
  assert.notEqual(await d({ a: 1 }), await d({ a: '1' }));
});

test('the admin enqueue answers 409 on a conflict and names the outcome otherwise', async () => {
  const w = world('d1');
  const token = await new SignJWT({ user_id: HARNESS_ADMIN_ID, role: 'admin' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(HARNESS_JWT_SECRET));
  const post = (amount: number) => quiet(async () => infra.request('/enqueue', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ job_type: 'capital_call', payload: { fund_id: 1, amount }, idempotency_key: 'admin-1' }),
  }, w.env));
  assert.equal((await (await post(100)).json() as any).outcome, 'queued');
  assert.equal((await (await post(100)).json() as any).outcome, 'duplicate');
  const refused = await post(250);
  assert.equal(refused.status, 409);
  assert.equal((await refused.json() as any).error, 'idempotency_key_conflict');
  assert.equal(w.rows(), 1);
});
