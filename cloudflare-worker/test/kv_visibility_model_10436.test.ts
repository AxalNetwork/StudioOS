/**
 * D10436 (#10436): what the Worker answers while a Workers KV write is not yet
 * visible, and after an R2 put whose outcome it never learned.
 *
 * The first half holds the stand-ins to their contract (`_mem_kv.mjs`'s delayed
 * mode, `_mem_r2.mjs`). The second runs one real caller per class that D10436
 * marks "acceptable" or "needs change", and says whether its answer is current,
 * stale or unresolved. A case marked EXPECTED FAILURE documents today's wrong
 * answer; the follow-up issue it names changes that case. Classes D10436 marks
 * "reported privately" have no case here: theirs lands with each fix.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { memKV } from './_mem_kv.mjs';
import { cachedR2, memR2 } from './_mem_r2.mjs';
import { governorNamespace } from './_ai_governor_fixture.ts';
import { bumpActiveWS, getActiveWS, getRealtimeStats } from '../src/services/realtime.ts';
import { firstInWindow } from '../src/services/agents/alerts.ts';
import { acquireRefreshLease } from '../src/integrations/refreshLease.ts';
import { HALT_KEY, haltedAll } from '../src/agents/runtime.ts';
import { getPublishableKey, setPublishableKey } from '../src/services/catalog.ts';
import { CACHE_KEY, forgetFlags, loadFlagRows } from '../src/services/featureFlags.ts';
import { emergencyThrown, readEmergencySwitch, writeEmergencySwitch } from '../src/services/emergencySwitches.ts';
import { putRecord } from '../src/services/recordStore.ts';

const DELAY = 60_000;
/** One delayed store, a clock the test moves, and two places that read it. */
function world() {
  let t = Date.parse('2026-12-01T00:00:00Z');
  const kv: any = memKV({ now: () => t, visibilityDelayMs: DELAY });
  return { kv, here: kv.location('here'), there: kv.location('there'), now: () => t, pass: (ms: number) => { t += ms; } };
}
const limits = (kv: unknown) => ({ RATE_LIMITS: kv }) as any;

// ── the KV stand-in ─────────────────────────────────────────────────────────

test('model: the default mode sees a write and a delete at once', async () => {
  const kv: any = memKV();
  assert.equal(await kv.get('k'), null);
  await kv.put('k', 'one');
  assert.equal(await kv.get('k'), 'one');
  assert.deepEqual((await kv.list()).keys.map((k: any) => k.name), ['k']);
  await kv.delete('k');
  assert.equal(await kv.get('k'), null);
  assert.equal(kv.location, undefined, 'locations belong to the delayed mode');
});

test('model: a previous miss is kept until the delay has passed, then the value', async () => {
  const w = world();
  await w.kv.put('k', 'one', { metadata: { a: 1 } });
  assert.equal(await w.kv.get('k'), null);
  assert.deepEqual(await w.kv.getWithMetadata('k'), { value: null, metadata: null });
  w.pass(DELAY - 1);
  assert.equal(await w.kv.get('k'), null, 'one millisecond early is still the miss');
  w.pass(1);
  assert.equal(await w.kv.get('k'), 'one');
  assert.deepEqual(await w.kv.getWithMetadata('k'), { value: 'one', metadata: { a: 1 } });
});

test('model: an overwrite and a delete keep the previous value for the delay, each from its own time', async () => {
  const w = world();
  await w.kv.put('k', '"one"'); w.pass(DELAY);
  await w.kv.put('k', '"two"'); w.pass(DELAY / 2);
  await w.kv.delete('k');
  assert.equal(await w.kv.get('k', 'json'), 'one');
  w.pass(DELAY / 2);
  assert.equal(await w.kv.get('k', { type: 'json' }), 'two', 'the overwrite is visible, the delete is not');
  w.pass(DELAY / 2);
  assert.equal(await w.kv.get('k'), null);
});

test('model: list follows the same rule as get', async () => {
  const w = world();
  await w.kv.put('a:1', 'x'); w.pass(DELAY);
  await w.kv.put('a:2', 'x'); await w.kv.delete('a:1');
  const names = async () => (await w.kv.list({ prefix: 'a:' })).keys.map((k: any) => k.name);
  assert.deepEqual(await names(), ['a:1']);
  w.pass(DELAY);
  assert.deepEqual(await names(), ['a:2']);
});

test('model: a place sees its own write at once; another place waits', async () => {
  const w = world();
  await w.here.put('k', 'one');
  assert.equal(await w.here.get('k'), 'one');
  assert.equal(await w.there.get('k'), null);
  assert.equal(await w.kv.get('k'), null);
  w.pass(DELAY);
  assert.equal(await w.there.get('k'), 'one');
});

test('model: expiry and the 60-second minimum hold in the delayed mode', async () => {
  const w = world();
  await assert.rejects(w.kv.put('k', 'x', { expirationTtl: 30 }), /at least 60/);
  await w.kv.put('k', 'x', { expirationTtl: 90 });
  w.pass(DELAY);
  assert.equal(await w.kv.get('k'), 'x');
  w.pass(30_000);
  assert.equal(await w.kv.get('k'), null);
});

// ── the R2 stand-in ─────────────────────────────────────────────────────────

test('model: R2 reads its own writes at once, and refuses a put whose condition fails', async () => {
  const r2 = memR2();
  const first: any = await r2.put('k', 'one', { onlyIf: { etagDoesNotMatch: '*' } });
  assert.equal(await (await r2.get('k'))!.text(), 'one');
  assert.equal(await r2.put('k', 'two', { onlyIf: { etagDoesNotMatch: '*' } }), null);
  assert.equal(await r2.put('k', 'two', { onlyIf: { etagMatches: 'other' } }), null);
  assert.ok(await r2.put('k', 'two', { onlyIf: { etagMatches: first.etag } }));
  assert.equal((await r2.head('k'))!.size, 3);
  await assert.rejects(r2.put('s', 'x', { sha256: '0'.repeat(64) }), /checksum/);
  await r2.put('l', 'x');
  const page: any = await r2.list({ limit: 1 });
  assert.deepEqual([page.objects.length, page.truncated, page.cursor], [1, true, '1']);
  await r2.delete(['k', 'l']);
  assert.equal(await r2.head('k'), null);
});

test('model: a failed put stores nothing, an unresolved one stores and still throws, a cache keeps its copy', async () => {
  let t = 0;
  const r2 = memR2();
  r2.failNextPut('failed');
  await assert.rejects(r2.put('k', 'one'));
  assert.equal(await r2.head('k'), null);
  const front = cachedR2(r2, { now: () => t, maxAgeMs: 1000 });
  assert.equal(await front.get('k'), null);
  r2.failNextPut('unresolved');
  await assert.rejects(r2.put('k', 'one'));
  assert.ok(await r2.head('k'), 'the bytes are there');
  assert.equal(await front.get('k'), null, 'the cached miss');
  t = 1000;
  assert.ok(await front.get('k'));
});

// ── one caller per class ────────────────────────────────────────────────────

test('RL-B: two sockets opened in two places inside the window count as one, for good, and the reader is told so (D10557)', async () => {
  const w = world();
  await bumpActiveWS(limits(w.here), 1);
  await bumpActiveWS(limits(w.there), 1);
  w.pass(DELAY);
  assert.equal(await getActiveWS(limits(w.here)), 1, 'two sockets are open');
  w.pass(10 * DELAY);
  for (const env of [limits(w.kv), { ...limits(w.kv), PIPELINE_ROOM: {}, ONBOARDING_CHAT: {} }]) {
    const stats = await getRealtimeStats(env);
    assert.deepEqual([stats.active_ws, stats.active_ws_approximate], [1, true], 'it never corrects, and says it is approximate');
    assert.match(stats.note, /active_ws is approximate/, 'with the rooms bound or not');
  }
});

test('RL-B: a gauge that cannot be read is null, never zero', async () => {
  const down = { get: async () => { throw new Error('synthetic'); } };
  for (const env of [limits(down), {} as any]) assert.equal((await getRealtimeStats(env)).active_ws, null);
  assert.equal(await getActiveWS(limits(memKV())), 0, 'no socket counted yet is a zero');
});

test('RL-C: a once-per-window marker lets one more through per place inside the window, then holds', async () => {
  const w = world();
  assert.equal(await firstInWindow(limits(w.here), 'k', 3600), true);
  assert.equal(await firstInWindow(limits(w.here), 'k', 3600), false);
  assert.equal(await firstInWindow(limits(w.there), 'k', 3600), true, 'stale: a duplicate notice');
  w.pass(DELAY);
  assert.equal(await firstInWindow(limits(w.there), 'k', 3600), false);
});

test('RL-D (#10556): two places inside the window, and one of them holds the refresh lease', async () => {
  const w = world();
  // The lease is in the Durable Object, which both places reach; the KV they also have is never asked.
  const { ns } = governorNamespace();
  const from = (kv: unknown) => ({ ...limits(kv), AI_GOVERNOR: ns });
  const [a, b] = await Promise.all([acquireRefreshLease(from(w.here), 'calendly', 'conn_1'), acquireRefreshLease(from(w.there), 'calendly', 'conn_1')]);
  assert.deepEqual([a.acquired, b.acquired], [true, false], 'current: the other waits');
  assert.equal((await acquireRefreshLease(from(w.kv), 'calendly', 'conn_2')).acquired, true, 'and a reader that cannot see its own KV write can hold one');
  await a.release();
  assert.equal((await acquireRefreshLease(from(w.there), 'calendly', 'conn_1')).acquired, true, 'the release is seen at once');
  assert.equal(w.kv._map.size, 0);
});

test('RL-E: a halt reaches another place after the delay, and so does lifting it', async () => {
  const w = world();
  await w.here.put(HALT_KEY, 'halt');
  assert.equal(await haltedAll(limits(w.here)), true);
  assert.equal(await haltedAll(limits(w.there)), false, 'stale, for at most the delay');
  w.pass(DELAY);
  assert.equal(await haltedAll(limits(w.there)), true);
  await w.here.delete(HALT_KEY);
  assert.equal(await haltedAll(limits(w.there)), true, 'stale on the safe side');
  w.pass(DELAY);
  assert.equal(await haltedAll(limits(w.there)), false);
});

test('RL-G: a new Stripe publishable key is served elsewhere after the delay, the old one until then', async () => {
  const w = world();
  await setPublishableKey(limits(w.here), 'pk_test_old'); w.pass(DELAY);
  await setPublishableKey(limits(w.here), 'pk_test_new');
  assert.equal(await getPublishableKey(limits(w.here)), 'pk_test_new');
  assert.equal(await getPublishableKey(limits(w.there)), 'pk_test_old', 'stale');
  w.pass(DELAY);
  assert.equal(await getPublishableKey(limits(w.there)), 'pk_test_new');
});

test('T-A: a feature flag written in D1 is read from the old cached rows elsewhere until the delay, then from D1', async () => {
  const w = world();
  let enabled = 1;
  const DB = { prepare: () => ({ bind: () => ({ all: async () => ({ results: [{ key: 'grid_generate', scope: 'global', scope_id: '', enabled }] }) }) }) };
  const env = (kv: unknown) => ({ TOKENS: kv, DB }) as any;
  const flag = async (kv: unknown) => (await loadFlagRows(env(kv)))[0].enabled;
  // A cached copy every place can see. Its real TTL equals this delay, so it is written longer-lived here.
  await w.here.put(CACHE_KEY, JSON.stringify([{ key: 'grid_generate', scope: 'global', scope_id: '', enabled: 1 }]), { expirationTtl: 180 });
  w.pass(DELAY);
  enabled = 0; await forgetFlags(env(w.here));
  assert.equal(await flag(w.here), 0, 'current where it was written');
  assert.equal(await flag(w.there), 1, 'stale');
  w.pass(DELAY);
  assert.equal(await flag(w.there), 0);
});

test('T-D: the emergency switch mirror says "not thrown" elsewhere until the delay, even on a fresh read', async () => {
  const w = world();
  const env = (kv: unknown) => ({ TOKENS: kv, DB: {} }) as any;
  const here = env(w.here); const there = env(w.there);
  assert.equal(await writeEmergencySwitch(here, 'ai', { thrown: true, revision: 3 }, w.now()), true);
  const read = async (e: any) => emergencyThrown(await readEmergencySwitch(e, 'ai', { now: w.now(), fresh: true }));
  assert.equal(await read(here), true);
  assert.equal(await read(there), false, 'stale: D1 still decides while it answers');
  w.pass(DELAY);
  assert.equal(await read(there), true);
});

test('F-A: a write-once put whose answer was lost is unresolved, and the retry reads as "already stored"', async () => {
  const r2: any = memR2();
  r2.failNextPut('unresolved');
  await assert.rejects(putRecord(r2, 'records/a.pdf', 'bytes'), 'the caller learns only that it failed');
  assert.deepEqual(await putRecord(r2, 'records/a.pdf', 'bytes'), { ok: false, refusal: 'record_exists', key: 'records/a.pdf' });
  assert.equal(await (await r2.get('records/a.pdf')).text(), 'bytes', 'its own bytes, never replaced');
  r2.failNextPut('failed');
  await assert.rejects(putRecord(r2, 'records/b.pdf', 'bytes'));
  assert.equal((await putRecord(r2, 'records/b.pdf', 'bytes')).ok, true, 'a put that stored nothing can be retried');
});
