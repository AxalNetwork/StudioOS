/**
 * The emailed verification link opens one session, and the setup token it
 * returns can only set up an authenticator, until a sign-out-everywhere.
 *
 * Run:
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/verify_email_one_use.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import auth from '../src/routes/auth.ts';
import { bumpJwtMinIat, hashToken } from '../src/auth.ts';
import { d1Over } from './_d1_sqlite.mjs';

const BASELINE = readFileSync(resolve(process.cwd(), 'cloudflare-worker/sql/schema_baseline.sql'), 'utf8');
const LINK = 'a'.repeat(64);
const EMAIL = 'new@example.test';

async function world() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  db.exec(BASELINE);
  db.prepare("INSERT INTO users (id, email, name, role, is_active, email_verified, verification_token, verification_token_expires) VALUES (31, ?, 'N', 'founder', 1, 0, ?, ?)")
    .run(EMAIL, await hashToken(LINK), new Date(Date.now() + 3600_000).toISOString()); // clock-ok: relative
  const m = new Map<string, string>();
  const kv = { async get(k: string) { return m.get(k) ?? null; }, async put(k: string, v: string) { m.set(k, v); }, async delete(k: string) { m.delete(k); } };
  const env = { JWT_SECRET: 'unit-test-jwt-secret-verify-email-0123456789', ENVIRONMENT: 'development', DB: d1Over(db), RATE_LIMITS: kv, TOKENS: kv, APP_URL: 'https://axal.vc' } as any;
  let ip = 0;
  const post = async (path: string, body: unknown) => {
    const res = await auth.fetch(new Request(`https://axal.vc${path}`, { method: 'POST', headers: { host: 'axal.vc', 'content-type': 'application/json', 'cf-connecting-ip': `10.0.0.${++ip}` }, body: JSON.stringify(body) }), env);
    return { status: res.status, body: await res.json() as any };
  };
  const check = async (token: string) => (await auth.fetch(new Request(`https://axal.vc/verify-email?token=${encodeURIComponent(token)}`, { headers: { 'cf-connecting-ip': `10.0.1.${++ip}` } }), env)).status;
  const sessions = () => Number((db.prepare('SELECT COUNT(*) AS n FROM user_sessions').get() as any).n);
  return { db, env, post, check, sessions };
}

test('the link opens one session; the setup token it returns opens none', async () => {
  const w = await world();
  const first = await w.post('/confirm-verify-email', { token: LINK });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(w.sessions(), 1);
  const stored = String((w.db.prepare('SELECT verification_token AS t FROM users WHERE id = 31').get() as any).t);
  for (const token of [LINK, first.body.setup_token, stored]) {
    assert.equal((await w.post('/confirm-verify-email', { token })).status, 400);
    assert.equal(await w.check(token), 400);
  }
  assert.equal(w.sessions(), 1, 'no second session');
});

test('of two requests that both read the link before either spends it, one opens a session', async () => {
  const w = await world();
  const both = await Promise.all([w.post('/confirm-verify-email', { token: LINK }), w.post('/confirm-verify-email', { token: LINK })]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 400]);
  assert.equal(w.sessions(), 1);
});

test('the setup token sets up an authenticator once', async () => {
  const w = await world();
  const { body } = await w.post('/confirm-verify-email', { token: LINK });
  assert.equal((await w.post('/setup-totp', { email: EMAIL, token: `${body.setup_token}0` })).status, 403);
  assert.equal((await w.post('/setup-totp', { email: EMAIL, token: body.setup_token })).status, 200);
  assert.equal((await w.post('/setup-totp', { email: EMAIL, token: body.setup_token })).status, 403);
});

test('sign-out-everywhere ends an unused setup token', async () => {
  const w = await world();
  const { body } = await w.post('/confirm-verify-email', { token: LINK });
  await bumpJwtMinIat(w.env, 31);
  assert.equal((await w.post('/setup-totp', { email: EMAIL, token: body.setup_token })).status, 403);
});

test('an emailed link is not a setup token', async () => {
  const w = await world();
  w.db.prepare('UPDATE users SET email_verified = 1 WHERE id = 31').run();
  assert.equal((await w.post('/setup-totp', { email: EMAIL, token: LINK })).status, 403);
});
