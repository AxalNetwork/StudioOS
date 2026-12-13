/**
 * D10225 (#10225) — the queue delivery rows can go red. The owner's answer on #10225
 * (option C) keeps queue delivery proof offline: duplicate delivery, retry and dead-letter
 * are checked by `_queue_scenarios.ts` against the real job-queue consumers
 * (`queue_consumer_scenarios_8533.test.ts`). This file checks the checker: a synthetic
 * consumer that behaves passes every row, and each way a consumer can break turns the
 * row that guards it red.
 *
 *   duplicate   a consumer that double-applies a redelivered message     → runDuplicate fails
 *   transient   a consumer that acks a failed delivery instead of retrying → runTransient fails
 *   exhausted   the same consumer never reaches the dead letter          → runExhausted fails
 *               a dead-letter consumer that records nothing              → runExhausted fails
 *
 * Everything is in memory: the job type is `synthetic.invalid` and nothing reaches a queue,
 * D1 or a provider.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/queue_delivery_rows_10225.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { runDuplicate, runExhausted, runTransient, type QueueConsumerSpec, type QueueWorld } from './_queue_scenarios.ts';

interface World extends QueueWorld {
  effects: number;
  seen: Set<string>;
  deadLetters: string[];
  failing: boolean;
}

interface Flaws { doubleApplies?: boolean; neverRetries?: boolean; dropsDeadLetters?: boolean }

const BODY = { job_type: 'synthetic.invalid', idempotency_key: 'synthetic-10225-1' };

/** A job-queue consumer in miniature: dedupe on the key, apply the effect once, retry a failure. */
function spec(flaws: Flaws = {}): QueueConsumerSpec<World> {
  return {
    name: `synthetic consumer${Object.keys(flaws).length ? ` (${Object.keys(flaws).join(', ')})` : ''}`,
    queue: 'synthetic-queue',
    dlqQueue: 'synthetic-queue-dlq',
    maxRetries: 3,
    async setup() {
      return { env: {}, body: structuredClone(BODY), effects: 0, seen: new Set(), deadLetters: [], failing: false } as World;
    },
    consumer: async (batch, env) => {
      const w = env.world as World;
      for (const m of batch.messages) {
        const key = m.body.idempotency_key as string;
        if (!flaws.doubleApplies && w.seen.has(key)) { m.ack(); continue; }
        try {
          if (w.failing) throw new Error('synthetic transient failure');
          w.effects += 1;
          w.seen.add(key);
          m.ack();
        } catch {
          if (flaws.neverRetries) m.ack(); else m.retry({ delaySeconds: 30 });
        }
      }
    },
    dlqConsumer: async (batch, env) => {
      const w = env.world as World;
      for (const m of batch.messages) {
        if (!flaws.dropsDeadLetters) w.deadLetters.push(m.body.idempotency_key);
        m.ack();
      }
    },
    outcomes: (w) => w.effects,
    status: (w) => (w.effects > 0 ? 'done' : w.deadLetters.length ? 'dead-lettered' : 'pending'),
    deadLetters: (w) => w.deadLetters.length,
    expect: { done: 'done', deadLettered: 'dead-lettered' },
    breakIt: (w) => { w.failing = true; },
    heal: (w) => { w.failing = false; },
    replay: async () => { throw new Error('replay is not part of this self-test'); },
  };
}

/** The consumer reads its world through env, as a real one reads D1 through env.DB. */
function wired(s: QueueConsumerSpec<World>): QueueConsumerSpec<World> {
  return { ...s, async setup(h) { const w = await s.setup(h); w.env = { world: w }; return w; } };
}

const good = wired(spec());

test('a consumer that dedupes, retries and dead-letters passes the duplicate, transient and exhausted rows', async () => {
  const dup = await runDuplicate(good);
  assert.equal(dup.outcomes, 1);
  const transient = await runTransient(good);
  assert.deepEqual(transient.deliveries.map((d) => d.result), ['retry', 'ack']);
  const { result } = await runExhausted(good);
  assert.equal(result.deadLetters, 1);
  assert.equal(result.deliveries.filter((d) => d.queue === 'synthetic-queue').length, 4, 'one delivery plus max_retries (3)');
});

test('a consumer that double-applies a redelivered message turns the duplicate row red', async () => {
  await assert.rejects(runDuplicate(wired(spec({ doubleApplies: true }))), /happened 2 times, not once/);
});

test('a consumer that acks a failed delivery instead of retrying turns the transient and exhausted rows red', async () => {
  const flawed = wired(spec({ neverRetries: true }));
  await assert.rejects(runTransient(flawed), /the failing delivery was acked/);
  await assert.rejects(runExhausted(flawed), /an always-failing message is dead-lettered/);
});

test('a dead-letter consumer that records nothing turns the exhausted row red', async () => {
  // Its status never reads dead-lettered either, so the row's status assertion is the first to fail.
  await assert.rejects(runExhausted(wired(spec({ dropsDeadLetters: true }))), /exhausted: (the visible status|one dead letter, visible to an admin)/);
});
