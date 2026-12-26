/**
 * D11108 part 4 (#11108): a queue job's model call is made once per job, through the real consumer, handler and router.
 *
 *   1. Lost answer: the provider takes the call and never answers → no other model, no second call on redelivery, no score written.
 *   2. Interruption: the delivery dies with the call out → the delivery that takes the claim over sends nothing.
 *   3. Recovery: the answer came and the job then failed → the redelivery writes that answer and calls nothing.
 *   4. A call the provider refused falls back and is asked again. When every model refuses, no default is written.
 *   5. Concurrent and late: a second delivery sends nothing while the first is out, and the first's late answer is kept.
 *   6. Two jobs are two calls; one job's row in D1 is one, on every drain.
 *   7. Jobs whose result does not come from the model (the LPA template, the buyer ranking) finish without a second call.
 *   8. With the capacity ledger on, one operation.
 *   9. A call that cannot be put on record is not made. Rows go after 14 days.
 *
 * Synthetic projects and listings, SQLite D1, a fake model. Nothing here reaches a network.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/system_call_unanswered_11108.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { withGuard } from './_guard_stub.mjs';
import { __resetForTest, ROUTE } from '../src/services/aiRouter.ts';
import { queueConsumer } from '../src/queue-consumer.ts';
import { processQueueBatch } from '../src/services/queueWorker.ts';
import { SystemCallRefused, SystemCallUnconfirmed, systemRun } from '../ai-workers/systemRun.ts';

test.after(() => removeMigratedDatabases());

const SCORE = '{"market":20,"team":15,"product":10,"capital":10,"rationale":"Solid"}';
const REVIEW = '{"momentum":7,"trend":"up","summary":"MRR rose."}';
const SNAPSHOT = "INSERT INTO metrics_snapshots (id, deal_id, snapshot_date, arr) VALUES (1, 1, '2026-12-01', 1200)";
const NOW = new Date('2026-12-25T12:00:00Z');
type Answer = 'ok' | 'silent' | 'refused' | 'busy' | '503' | (() => Promise<string>);

function world(script: Answer[] = [], reply = SCORE) {
  __resetForTest();
  const db = migratedDatabase();
  db.exec(`
    INSERT INTO users (id, name, email, role, is_active) VALUES (3, 'Hana Made-up', 'hana@example.test', 'founder', 1), (4, 'Pia Made-up', 'pia@example.test', 'partner', 1);
    INSERT INTO projects (id, name, founder_id) VALUES (1, 'Synthetic venture', 3);
  `);
  const took: string[] = [];
  const AI = withGuard({ run: async (model: string) => {
    const a = script[took.push(model) - 1] ?? 'ok';
    if (typeof a === 'function') return { response: await a(), usage: {} };
    if (a === 'silent') throw new Error('The operation was aborted due to timeout');
    if (a !== 'ok') throw Object.assign(new Error({ refused: 'The request was refused', busy: '3040: Capacity temporarily exceeded', 503: 'upstream fault' }[a as 'busy']), { status: { refused: 400, busy: 429, 503: 503 }[a as 'busy'] });
    return { response: reply, usage: { prompt_tokens: 200, completion_tokens: 40 } };
  } });
  const kv = new Map<string, string>();
  const sent: any[] = [];
  const env: any = { DB: d1Over(db), ENVIRONMENT: 'development', AI, JOB_QUEUE: { send: async (b: any) => { sent.push(b); } },
    RATE_LIMITS: { get: async (k: string) => kv.get(k) ?? null, put: async (k: string, v: string) => { kv.set(k, v); } } };
  /** One delivery of the message: what the consumer told the queue. */
  const deliver = async (key = 'job-1', job_type = 'ai_scoring', payload: any = { project_id: 1, name: 'Synthetic venture' }, e = env) => {
    kv.clear(); // the per-minute AI budget is not what is under test
    const said: string[] = [];
    const message: any = { id: 'm', timestamp: NOW, attempts: 1, body: { job_type, payload, idempotency_key: key }, ack: () => said.push('ack'), retry: () => said.push('retry') };
    await queueConsumer({ messages: [message], queue: 'q' } as any, e, {} as any, { now: () => NOW });
    return said[0];
  };
  /** The delivery that held the claim died: its lease has passed. */
  const lapse = (key = 'job-1') => db.prepare("UPDATE job_idempotency SET first_seen_at = datetime('now', '-1 day') WHERE idempotency_key = ?").run(key);
  const drafts = () => db.prepare('SELECT total_0_75, rationale FROM ai_score_drafts').all().map((r: any) => ({ ...r })) as any[];
  const call = (key = 'ai_scoring:job-1') => db.prepare('SELECT state, tries, answer FROM system_ai_calls WHERE op_key = ?').get(key) as any;
  return { db, env, took, sent, deliver, lapse, drafts, call };
}
const until = async (ok: () => boolean) => { for (let i = 0; i < 1000 && !ok(); i++) await new Promise((r) => setImmediate(r)); assert.ok(ok(), 'reached'); };

test('1. the answer is lost: nothing on redelivery, and no score nobody gave', async () => {
  // Mutation checked: the throw dropped → a draft of defaults is written.
  for (const lost of ['silent', '503'] as Answer[]) {
    const w = world([lost]);
    try {
      assert.equal(await w.deliver(), 'retry');
      assert.equal(await w.deliver(), 'retry');
      assert.deepEqual(w.took, [ROUTE.system_job.model], String(lost));
      assert.deepEqual([w.drafts(), w.call().state], [[], 'unknown']);
    } finally { w.db.close(); }
  }
});

test('1b. a job with a fallback model does not try it after a silent call, and the snapshot takes no review', async () => {
  // Mutation checked: `stopWhenUnknown` dropped → the second model is called and answers.
  for (const lost of ['silent', '503'] as Answer[]) {
    const w = world([lost], REVIEW);
    try {
      w.db.exec(SNAPSHOT);
      assert.equal(await w.deliver('job-1', 'traction_review', { project_id: 1 }), 'retry');
      assert.deepEqual(w.took, [ROUTE.system_review.model], String(lost));
      assert.equal((w.db.prepare('SELECT ai_review FROM metrics_snapshots WHERE id = 1').get() as any).ai_review, null);
    } finally { w.db.close(); }
  }
});

test('2. the delivery dies with the call out: the one that takes over sends nothing', async () => {
  // Mutation checked: an 'out' row claimed again → a second call.
  let stopped!: (e: Error) => void;
  const w = world([() => new Promise<string>((_, no) => { stopped = no; })]);
  let dead: Promise<unknown> = Promise.resolve();
  try {
    // A dead delivery writes nothing more: its database is gone.
    let gone = false;
    const env = { ...w.env, DB: { prepare: (sql: string) => { if (gone) throw new Error('stopped'); return w.env.DB.prepare(sql); } } };
    dead = w.deliver('job-1', 'ai_scoring', { project_id: 1, name: 'Synthetic venture' }, env);
    await until(() => w.took.length === 1);
    assert.equal(w.call().state, 'out', 'on record before it was sent');
    gone = true;
    w.lapse();
    assert.equal(await w.deliver(), 'retry');
    assert.deepEqual([w.took.length, w.drafts()], [1, []]);
  } finally { stopped?.(new Error('stopped')); await dead; w.db.close(); }
});

test('3. the answer came and the job failed after it: the redelivery uses it', async () => {
  // Mutation checked: the answer not stored → the redelivery cannot finish.
  const w = world([], REVIEW);
  try {
    w.db.exec(SNAPSHOT);
    let broken = true;
    const env = { ...w.env, DB: { ...w.env.DB, batch: w.env.DB.batch?.bind(w.env.DB), prepare: (sql: string) => { if (broken && /UPDATE metrics_snapshots/.test(sql)) throw new Error('D1 is overloaded'); return w.env.DB.prepare(sql); } } };
    assert.equal(await w.deliver('job-1', 'traction_review', { project_id: 1 }, env), 'retry');
    broken = false;
    assert.equal(await w.deliver('job-1', 'traction_review', { project_id: 1 }, env), 'ack');
    assert.equal(w.took.length, 1);
    assert.match(String((w.db.prepare('SELECT ai_review FROM metrics_snapshots WHERE id = 1').get() as any).ai_review), /MRR rose/);
  } finally { w.db.close(); }
});

test('4. a refused call never ran, so the next model answers, and a refused job may ask again', async () => {
  // Mutation checked: every failure read as unknown → no second model.
  for (const refusal of ['refused', 'busy'] as Answer[]) {
    const w = world([refusal], REVIEW);
    try {
      w.db.exec(SNAPSHOT);
      assert.equal(await w.deliver('job-1', 'traction_review', { project_id: 1 }), 'ack');
      assert.deepEqual(w.took, [ROUTE.system_review.model, ROUTE.system_review.fallbackChain![0]]);
      assert.equal(w.call('traction_review:job-1').state, 'answered');
    } finally { w.db.close(); }
  }
  const w = world(['refused']);
  try {
    const input = { messages: [{ role: 'user' as const, content: 'score it' }], max_tokens: 50, op: 'ai_scoring:job-9' };
    await assert.rejects(systemRun(w.env, input), SystemCallRefused);
    assert.deepEqual([w.call('ai_scoring:job-9').state, w.call('ai_scoring:job-9').tries], ['refused', 1]);
    assert.deepEqual(await systemRun(w.env, input), { response: SCORE });
    assert.deepEqual([w.call('ai_scoring:job-9').state, w.call('ai_scoring:job-9').tries, w.took.length], ['answered', 2, 2]);
  } finally { w.db.close(); }
});

test('4b. every model refuses: no score, review or valuation is written, and the next delivery asks again', async () => {
  // Mutation checked: the refusal read as an empty answer → a draft of 38, a "flat" review and a floor price; any one job's rethrow dropped → its own default.
  const jobs = [
    ['ai_scoring', { project_id: 1, name: 'Synthetic venture' }, SCORE, 'SELECT total_0_75 AS v FROM ai_score_drafts', undefined, 55],
    ['traction_review', { project_id: 1 }, REVIEW, "SELECT json_extract(ai_review, '$.trend') AS v FROM metrics_snapshots WHERE id = 1", null, 'up'],
    ['liquidity_valuation', { listing_id: 9, subsidiary_id: 5 }, '{"valuation_usd":2000000,"confidence":"low","rationale":"x"}', 'SELECT ai_valuation_cents AS v FROM secondary_listings WHERE id = 9', null, 200_000_000],
  ] as const;
  for (const [job, payload, reply, sql, before, after] of jobs) {
    const script: Answer[] = ['refused', 'refused', 'refused', 'refused'];
    const w = world(script, reply);
    try {
      w.db.exec(SNAPSHOT);
      w.db.exec(`INSERT INTO subsidiaries (id, subsidiary_name, deal_id) VALUES (5, 'Synthetic Co', 1);
        INSERT INTO secondary_listings (id, user_id, subsidiary_id, shares, asking_price_cents) VALUES (9, 3, 5, 100, 5000000);`);
      const value = () => (w.db.prepare(sql).get() as any)?.v;
      assert.equal(await w.deliver('job-1', job, payload), 'retry', job);
      assert.deepEqual([value(), w.call(`${job}:job-1`).state], [before, 'refused'], job);
      script.length = 0;
      assert.equal(await w.deliver('job-1', job, payload), 'ack', job);
      assert.deepEqual([value(), w.call(`${job}:job-1`).state, w.call(`${job}:job-1`).tries], [after, 'answered', 2], job);
    } finally { w.db.close(); }
  }
});

test('5. two at once make one call, and an answer that comes late is still this job\'s', async () => {
  let answer!: (s: string) => void;
  const w = world([() => new Promise<string>((r) => { answer = r; })]);
  try {
    const input = { messages: [{ role: 'user' as const, content: 'score it' }], max_tokens: 50, op: 'ai_scoring:job-1' };
    const slow = systemRun(w.env, input);
    await until(() => !!answer);
    await assert.rejects(systemRun(w.env, input), SystemCallUnconfirmed);
    answer(SCORE);
    assert.deepEqual(await slow, { response: SCORE });
    assert.deepEqual(await systemRun(w.env, input), { response: SCORE });
    assert.equal(w.took.length, 1);
  } finally { w.db.close(); }
});

test('6. two jobs are two calls, by message key or by D1 row, and one row is one call on every drain', async () => {
  // Mutation checked: the consumer not passing its key → job 2 reads job 1's answer, or neither is on record.
  const w = world(['ok', 'ok', 'silent', 'ok']);
  try {
    await w.deliver('job-1'); await w.deliver('job-2');
    assert.deepEqual([w.took.length, w.drafts().length], [2, 2]);
    const add = () => Number(w.db.prepare("INSERT INTO queue_jobs (job_type, payload, status, max_retries) VALUES ('ai_scoring', '{\"project_id\":1,\"name\":\"Synthetic venture\"}', 'pending', 5)").run().lastInsertRowid);
    const first = add();
    await processQueueBatch(w.env);
    w.db.prepare("UPDATE queue_jobs SET status = 'pending', attempts = 1 WHERE id = ?").run(first);
    await processQueueBatch(w.env);
    assert.deepEqual([w.took.length, w.call(`ai_scoring:d1:${first}`).state], [3, 'unknown']);
    w.db.prepare("UPDATE queue_jobs SET status = 'dead' WHERE id = ?").run(first);
    add();
    await processQueueBatch(w.env);
    assert.deepEqual([w.took.length, w.drafts().length], [4, 3]);
  } finally { w.db.close(); }
});

test('7. a valuation nobody gave is not recorded; a buyer ranking and an LPA template do not wait for the model', async () => {
  const w = world(['silent', 'silent', 'silent']);
  try {
    w.db.exec(`
      INSERT INTO subsidiaries (id, subsidiary_name, deal_id) VALUES (5, 'Synthetic Co', 1);
      INSERT INTO secondary_listings (id, user_id, subsidiary_id, shares, asking_price_cents) VALUES (9, 3, 5, 100, 5000000);
      INSERT INTO vc_funds (id, name, gp_user_id) VALUES (6, 'Synthetic Fund I', 3);`);
    assert.equal(await w.deliver('v', 'liquidity_valuation', { listing_id: 9, subsidiary_id: 5 }), 'retry');
    assert.equal((w.db.prepare('SELECT ai_valuation_cents AS v FROM secondary_listings WHERE id = 9').get() as any).v, null, 'pending, not a floor price');
    assert.equal(await w.deliver('m', 'liquidity_matching', { listing_id: 9 }), 'ack');
    assert.equal(await w.deliver('l', 'lpa_generation', { fund_id: 6 }), 'ack');
    assert.equal(w.took.length, 3);
    assert.deepEqual(['liquidity_valuation:v', 'liquidity_matching:m', 'lpa_generation:l'].map((k) => w.call(k)?.state), ['unknown', 'unknown', 'unknown'], 'each under its own job');
    assert.match(String((w.db.prepare("SELECT content FROM legal_documents WHERE fund_id = 6").get() as any).content), /^LIMITED PARTNERSHIP AGREEMENT/);
  } finally { w.db.close(); }
});

test('8. with the capacity ledger on: one operation for a lost answer, and a refused one asks again under its next try', async () => {
  const limits = JSON.stringify({ window_s: 3600, platform_microusd: 100_000_000, tenant_microusd: 100_000_000, workloads: {} });
  for (const [script, calls, ops] of [[['silent'], 1, 1], [['refused'], 2, 2]] as Array<[Answer[], number, number]>) {
    const w = world(script);
    try {
      const env = { ...w.env, AI_ADMISSION: 'on', AI_ADMISSION_LIMITS: limits };
      const input = { messages: [{ role: 'user' as const, content: 'score it' }], max_tokens: 50, op: 'ai_scoring:job-1' };
      await systemRun(env, input).catch(() => {}); await systemRun(env, input).catch(() => {});
      const rows = w.db.prepare('SELECT operation_id FROM ai_admissions ORDER BY operation_id').all() as any[];
      assert.deepEqual([w.took.length, rows.map((r) => r.operation_id)], [calls, Array.from({ length: ops }, (_, i) => `u0:ai_scoring:job-1:${i + 1}`)]);
      // The job's row is gone but the ledger knows the operation: not run again, and not read as an empty answer.
      w.db.exec('DELETE FROM system_ai_calls');
      if (script[0] === 'silent') await assert.rejects(systemRun(env, input), SystemCallUnconfirmed);
      assert.equal(w.took.length, calls);
    } finally { w.db.close(); }
  }
});

test('9. a call that cannot be put on record is not made; a row goes after 14 days', async () => {
  const w = world();
  try {
    const env = { ...w.env, DB: { prepare: (sql: string) => { if (/INSERT INTO system_ai_calls/.test(sql)) throw new Error('D1 is overloaded'); return w.env.DB.prepare(sql); } } };
    const input = (op: string) => ({ messages: [{ role: 'user' as const, content: 'score it' }], max_tokens: 50, op });
    await assert.rejects(systemRun(env, input('a')), SystemCallUnconfirmed);
    assert.equal(w.took.length, 0);
    await systemRun(w.env, input('old')); await systemRun(w.env, input('new'));
    w.db.exec("UPDATE system_ai_calls SET started_at = datetime('now', '-15 days') WHERE op_key = 'old'; UPDATE system_ai_calls SET started_at = datetime('now', '-13 days') WHERE op_key = 'new';");
    await systemRun(w.env, input('next'));
    assert.deepEqual((w.db.prepare('SELECT op_key FROM system_ai_calls ORDER BY op_key').all() as any[]).map((r) => r.op_key), ['new', 'next']);
  } finally { w.db.close(); }
});
