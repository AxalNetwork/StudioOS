/**
 * D808 (#2250) — Send now is limited: once per five minutes per branch. The
 * window is claimed before HQ is called, and a claim that gets no answer
 * refuses without calling HQ. D10558 (#10558) moved the window from KV to D1;
 * `send_window_claim_10558.test.ts` covers presses in two places at once.
 *
 * On node:sqlite with the baseline's users and sessions. HQ's RPC is stubbed;
 * the people are placeholders.
 *
 *   node --experimental-strip-types --no-warnings \
 *     --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/usage_send_now_limit_d808.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import licence from '../src/routes/licence.ts';
import { SEND_NOW_WINDOW_SECONDS, sendUsageReportNow } from '../src/services/usageReport.ts';
import { tableFromBaseline } from './_baseline.mjs';
import { d1Over } from './_d1_sqlite.mjs';

const JWT_SECRET = 'd808-send-now-fixture-only-secret';
const ADMIN = 31;
const MEMBER = 32;
const BASELINE = readFileSync(resolve(process.cwd(), 'cloudflare-worker/sql/schema_baseline.sql'), 'utf8');

function fixture() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  for (const t of ['users', 'user_sessions']) db.exec(tableFromBaseline(BASELINE, t));
  db.exec(readFileSync(resolve(process.cwd(), 'cloudflare-worker/sql/migrations/202612230216_10558_send_window_claims.sql'), 'utf8'));
  const u = db.prepare('INSERT INTO users (id, role, name, email, is_active) VALUES (?, ?, ?, ?, 1)');
  u.run(ADMIN, 'admin', 'Branch admin', 'branch-admin@example.test');
  u.run(MEMBER, 'founder', 'Member', 'member@example.test');
  const log: string[] = [];
  const env: any = {
    DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development', BRANCH_CODE: 'fr', RPC_SECRET: 'fixture-rpc-secret',
    HQ: { reportUsage: async (_c: string, _s: string, period: string) => { log.push(`hq:${period}`); return { ok: true, period, streams: 1 }; } },
  };
  return { env, log, db };
}

const ERRORS: Record<string, 401 | 403> = { Unauthorized: 401, 'Admin required': 403 };
const app = new Hono<any>();
app.route('/licence', licence);
app.onError((err: any, c) => {
  const s = ERRORS[String(err?.message || '')];
  if (s) return c.json({ detail: err.message }, s);
  throw err;
});

async function press(env: any, userId = ADMIN) {
  const jwt = await new SignJWT({ user_id: userId }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const res = await app.request('/licence/mine/usage/send', { method: 'POST', headers: { Authorization: `Bearer ${jwt}` } }, env);
  return { status: res.status, body: await res.json().catch(() => null) as any };
}
const quietly = async <T>(fn: () => Promise<T>) => {
  const saved = [console.warn, console.error, console.info]; console.warn = () => {}; console.error = () => {}; console.info = () => {};
  try { return await fn(); } finally { [console.warn, console.error, console.info] = saved; }
};
const hqCalls = (log: string[]) => log.filter((l) => l.startsWith('hq:')).length;

test('a press calls HQ once; a second press inside five minutes is refused with when to retry, and HQ is not called', async () => {
  const { env, log, db } = fixture();
  const held: unknown[] = [];
  const report = env.HQ.reportUsage;
  env.HQ.reportUsage = async (...a: [string, string, string]) => { held.push(db.prepare('SELECT claim_key FROM send_window_claims').get()); return report(...a); };
  const first = await quietly(() => press(env));
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.called, true);
  assert.equal(first.body.sent, true);
  assert.equal(hqCalls(log), 2, 'the previous and current quarter, as the daily run sends');
  assert.equal((held[0] as any)?.claim_key, 'usage_send_now:fr', 'the window is claimed before HQ is called');
  assert.equal(SEND_NOW_WINDOW_SECONDS, 300);

  const second = await quietly(() => press(env));
  assert.equal(second.status, 429);
  assert.equal(second.body.error, 'send_now_refused');
  assert.equal(second.body.called, false);
  // `send_window_claim_10558.test.ts` holds the length to 300 seconds, on a fixed clock.
  const { until_ms } = db.prepare('SELECT until_ms FROM send_window_claims').get() as any;
  assert.equal(second.body.retry_after, new Date(until_ms).toISOString(), 'it says when to try again');
  assert.equal(hqCalls(log), 2, 'the second press did not call HQ');
});

test('when the window cannot be claimed, a press refuses and HQ is not called', async () => {
  const { env, log, db } = fixture();
  db.exec('DROP TABLE send_window_claims');
  const down = await quietly(() => press(env));
  assert.equal(down.status, 503);
  assert.equal(down.body.store_unavailable, true);
  assert.match(down.body.reason, /could not be recorded/);
  assert.doesNotMatch(JSON.stringify(down.body), /send_window_claims|no such table/);
  assert.equal(hqCalls(log), 0);
});

test('a member and HQ\'s own deployment are refused as before, and spend no window', async () => {
  const { env, log, db } = fixture();
  assert.equal((await press(env, MEMBER)).status, 403);
  const hq = await sendUsageReportNow({ ...env, BRANCH_CODE: undefined });
  assert.equal(hq.called, false);
  assert.equal(hqCalls(log), 0);
  assert.equal(db.prepare('SELECT * FROM send_window_claims').get(), undefined);
});
