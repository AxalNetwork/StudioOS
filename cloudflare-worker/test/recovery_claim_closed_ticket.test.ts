/**
 * An account-recovery claim link works once, and only while its ticket is waiting for the claim: a ticket an
 * admin denied, or one that was closed any other way, signs nobody in. Synthetic accounts; no email leaves.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/recovery_claim_closed_ticket.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import recover from '../src/routes/auth_recover.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';

const realFetch = globalThis.fetch, realError = console.error, realWarn = console.warn, realLog = console.log;
globalThis.fetch = (async () => { throw new Error('no request leaves this test'); }) as typeof fetch;
console.error = console.warn = console.log = () => {};
test.after(() => { globalThis.fetch = realFetch; console.error = realError; console.warn = realWarn; console.log = realLog; });

const TOKEN = 'synthetic-claim-token';
const kv = () => {
  const m = new Map<string, string>();
  return { get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => { m.set(k, v); }, delete: async (k: string) => { m.delete(k); } };
};
function world(layer: string, status: string, active = 1) {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  loadSchema(db);
  db.prepare('INSERT INTO users (id, role, name, email, is_active, email_verified) VALUES (?, ?, ?, ?, ?, 1)')
    .run(41, 'founder', 'Robin Holder', 'holder@example.test', active);
  const state = { claim_token_hash: createHash('sha256').update(TOKEN).digest('hex'), claim_expires_at: '9999-01-01T00:00:00.000Z' };
  db.prepare('INSERT INTO auth_recovery_tickets (id, user_id, layer, status, state_json) VALUES (7, 41, ?, ?, ?)').run(layer, status, JSON.stringify(state));
  const env = { APP_URL: 'https://axal.vc', ENVIRONMENT: 'development', JWT_SECRET: 'unit-test-jwt-secret-0123456789abcdef0123', DB: d1Over(db), RATE_LIMITS: kv() } as any;
  const claim = () => recover.request('/claim', {
    method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.7' },
    body: JSON.stringify({ token: TOKEN, ticket_id: 7 }),
  }, env);
  const row = () => db.prepare('SELECT status, state_json FROM auth_recovery_tickets WHERE id = 7').get() as any;
  const cooled = () => Number((db.prepare('SELECT COUNT(*) n FROM user_recovery_state WHERE user_id = 41').get() as any).n);
  /** Runs `act` once, right after the claim has read the account. */
  const afterRead = (act: () => void) => {
    const inner = env.DB, prepare = inner.prepare.bind(inner);
    let done = false;
    env.DB = new Proxy(inner, { get: (o, k) => k !== 'prepare' ? (typeof (o as any)[k] === 'function' ? (o as any)[k].bind(o) : (o as any)[k]) : (q: string) => {
      if (!done && /^\s*UPDATE auth_recovery_tickets/.test(q)) { done = true; act(); }
      return prepare(q);
    } });
  };
  const set = (s: string) => db.prepare('UPDATE auth_recovery_tickets SET status = ? WHERE id = 7').run(s);
  return { claim, row, cooled, afterRead, set };
}

for (const [layer, status] of [['admin_manual', 'awaiting_admin_cosign'], ['trusted_contact', 'awaiting_admin']]) {
  test(`${layer}: an approved ticket is claimed once`, async () => {
    const w = world(layer, status);
    const first = await w.claim();
    assert.equal(first.status, 200);
    assert.ok(((await first.json()) as any).token);
    assert.equal(w.row().status, 'resolved');
    const again = await w.claim();
    assert.equal(again.status, 400);
    assert.equal(((await again.json()) as any).error, 'already_used');
  });

  for (const closed of ['denied', 'expired', 'superseded']) {
    test(`${layer}: a ${closed} ticket signs nobody in and stays ${closed}`, async () => {
      const w = world(layer, closed);
      const res = await w.claim();
      const body = await res.json() as any;
      assert.equal(res.status, 400);
      assert.equal(body.error, 'invalid_or_used');
      assert.equal(body.token, undefined);
      assert.equal(w.row().status, closed);
      assert.equal(w.cooled(), 0, 'nothing about the account changed');
    });
  }

  test(`${layer}: two claims at the same moment open one session`, async () => {
    const w = world(layer, status);
    const res = await Promise.all([w.claim(), w.claim(), w.claim()]);
    assert.deepEqual(res.map((r) => r.status).sort(), [200, 400, 400]);
  });

  test(`${layer}: a denial that lands while the claim is running wins`, async () => {
    const w = world(layer, status);
    w.afterRead(() => w.set('denied'));
    const res = await w.claim();
    assert.equal(res.status, 400);
    assert.equal(((await res.json()) as any).token, undefined);
    assert.equal(w.row().status, 'denied');
    assert.equal(w.cooled(), 0);
  });

  test(`${layer}: a deactivated account is not signed in, and its ticket is not spent`, async () => {
    const w = world(layer, status, 0);
    const res = await w.claim();
    assert.equal(res.status, 403);
    assert.equal(((await res.json()) as any).token, undefined);
    assert.equal(w.row().status, status);
  });
}
