/**
 * D10558 (#10558): the two usage reports go to HQ once per window however many presses arrive, and wherever. The KV
 * each place has is the delayed stand-in (D10436), in which neither place sees the other's write.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/send_window_claim_10558.test.ts
 */
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { claimSendWindow } from '../src/services/sendWindow.ts';
import { sendProgramUsageNow } from '../src/services/programUsage.ts';
import { sendUsageReportNow } from '../src/services/usageReport.ts';

const NOW = new Date('2026-12-23T00:00:00Z');
const after = (ms: number) => new Date(NOW.getTime() + ms);

/** One branch on the migrated schema, reached from two places. */
function branch(t: TestContext) {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.exec('PRAGMA foreign_keys = OFF');
  db.prepare("INSERT INTO branch_licence (id, licence_uid, status, pushed_at, program_grants_json) VALUES (1, 'lic_fixture', 'active', '2026-12-01T00:00:00.000Z', ?)")
    .run(JSON.stringify({ grants: [{ program_key: 'perks', state: 'granted' }], offered: {} }));
  t.after(() => db.close());
  t.mock.method(console, 'info', () => {});
  t.mock.method(console, 'warn', () => {});
  const kv: any = memKV({ now: () => NOW.getTime(), visibilityDelayMs: 60_000 });
  const calls: string[] = [];
  const HQ = {
    reportUsage: async (_c: string, _s: string, period: string) => { calls.push(period); return { ok: true, period, streams: 1 }; },
    reportProgramUsage: async (_c: string, _s: string, _p: string, _a: string, figures: unknown[]) => { calls.push('programs'); return { ok: true, programs: figures.length }; },
  };
  const place = (name: string) => ({ DB: d1Over(db), RATE_LIMITS: kv.location(name), BRANCH_CODE: 'fr', RPC_SECRET: 'fixture-rpc-secret', ENVIRONMENT: 'development', HQ }) as any;
  return { db, calls, here: place('here'), there: place('there'), rows: () => (db.prepare('SELECT * FROM send_window_claims ORDER BY claim_key').all() as any[]).map((r) => ({ ...r })) };
}

test('of any number of claims at once one holds the window, and the others are told when it ends', async (t) => {
  const b = branch(t);
  const claims = await Promise.all([b.here, b.there, b.here, b.there].map((env) => claimSendWindow(env, 'k', 300, NOW)));
  assert.deepEqual(claims.map((c) => c.claimed), [true, false, false, false]);
  assert.ok(claims.every((c) => c.until.getTime() === after(300_000).getTime()));
});

test('the window runs from the press that took it, a refused press does not extend it, and keys are separate', async (t) => {
  const b = branch(t);
  await claimSendWindow(b.here, 'k', 300, NOW);
  assert.equal((await claimSendWindow(b.there, 'k', 300, after(299_999))).claimed, false);
  assert.equal((await claimSendWindow(b.there, 'other', 300, NOW)).claimed, true);
  const next = await claimSendWindow(b.there, 'k', 300, after(300_000));
  assert.deepEqual([next.claimed, next.until], [true, after(600_000)]);
  assert.deepEqual(b.rows(), [{ claim_key: 'k', until_ms: after(600_000).getTime() }, { claim_key: 'other', until_ms: after(300_000).getTime() }], 'one row per key');
});

test('no answer from D1 throws: it is never read as a free window', async () => {
  const none = { prepare: () => ({ bind: () => ({ first: async () => null }) }) };
  await assert.rejects(() => claimSendWindow({ DB: none } as any, 'k', 300, NOW), /send_window_unreadable/);
});

test('usage report: two presses in two places send once, and again once the window is over', async (t) => {
  const b = branch(t);
  const [first, second] = await Promise.all([sendUsageReportNow(b.here, NOW), sendUsageReportNow(b.there, NOW)]);
  const perSend = b.calls.length;
  assert.deepEqual([first.called, first.sent, second.called, second.limited], [true, true, false, true], first.reason);
  assert.equal(new Set(b.calls).size, perSend, 'each period went to HQ once');
  assert.equal(second.retry_after, after(300_000).toISOString());
  assert.equal((await sendUsageReportNow(b.there, after(300_000))).called, true);
  assert.equal(b.calls.length, perSend * 2);
});

test('program figures: two presses in two places send once, and the two reports do not share a window', async (t) => {
  const b = branch(t);
  const answers = await Promise.all([sendProgramUsageNow(b.here, NOW), sendProgramUsageNow(b.there, NOW)]);
  assert.deepEqual(answers.map((a) => a.status).sort(), [200, 429], JSON.stringify(answers));
  assert.deepEqual(b.calls, ['programs']);
  assert.equal((await sendUsageReportNow(b.there, NOW)).called, true);
  const until_ms = after(300_000).getTime();
  assert.deepEqual(b.rows(), [{ claim_key: 'program_usage_send:fr', until_ms }, { claim_key: 'usage_send_now:fr', until_ms }]);
});
