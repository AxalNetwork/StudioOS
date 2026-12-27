/**
 * D11337 (#11337) — authenticator and recovery code checks are limited per account.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/code_check_limit_11337.test.ts
 *
 * The real auth router on tables sliced from the baseline, with the real `AiGovernor` class behind the counter.
 * Every account and address is synthetic.
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { TOTP, Secret } from 'otpauth';
import auth from '../src/routes/auth.ts';
import settings from '../src/routes/settings.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { governorNamespace } from './_ai_governor_fixture.ts';

const JWT_SECRET = 'unit-test-jwt-secret-code-limit-0123456789';
const TOTP_SECRET = 'JBSWY3DPEHPK3PXP';
const START = Date.parse('2026-06-01T00:00:10Z');
const BASELINE = readFileSync(resolve(process.cwd(), 'cloudflare-worker/sql/schema_baseline.sql'), 'utf8');

function ddl(name: string): string {
  const at = `\n${BASELINE}`.indexOf(`\nCREATE TABLE ${name} (`);
  assert.ok(at >= 0, `${name} is not in schema_baseline.sql`);
  return BASELINE.slice(at, BASELINE.indexOf(');', at) + 2);
}

/** A KV store whose reads and writes yield, so requests sent together overlap. */
function kv() {
  const m = new Map<string, string>();
  const pause = () => new Promise<void>((r) => { setImmediate(r); });
  return {
    async get(k: string) { await pause(); return m.get(k) ?? null; },
    async put(k: string, v: string) { await pause(); m.set(k, v); },
    async delete(k: string) { m.delete(k); },
  };
}

function world(governor: unknown) {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  for (const t of ['users', 'user_sessions', 'activity_logs', 'auth_totp']) db.exec(ddl(t));
  for (const [id, email] of [[1, 'one@example.test'], [2, 'two@example.test']] as const) {
    db.prepare(`INSERT INTO users (id, role, name, email, email_verified, is_active, password_hash) VALUES (?, 'founder', 'Synthetic', ?, 1, 1, '${TOTP_SECRET}')`).run(id, email);
  }
  const env = {
    JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db), RATE_LIMITS: kv(), TOKENS: kv(),
    APP_URL: 'https://app.example.test', ...(governor ? { AI_GOVERNOR: governor } : {}),
  } as any;
  const app = new Hono();
  app.route('/api/auth', auth);
  app.route('/api/settings', settings);
  app.onError((err: any, c) => (err instanceof Response ? err : c.json({ detail: String(err?.message || err) }, 500)));
  const post = async (path: string, body: unknown, headers: Record<string, string> = {}) => {
    const r = await app.fetch(new Request(`http://x/api${path.startsWith('/settings') ? '' : '/auth'}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
    }), env);
    return { status: r.status, body: (await r.json().catch(() => ({}))) as any };
  };
  return { db, env, post };
}

const login = (w: ReturnType<typeof world>, email: unknown, code = 'not-a-code') => w.post('/login', { email, totp_code: code });
const count = (rs: Array<{ status: number }>, status: number) => rs.filter((r) => r.status === status).length;

test.beforeEach(() => { mock.timers.enable({ apis: ['Date'], now: START }); });
test.afterEach(() => { mock.timers.reset(); });

test('sign-in: of twelve code checks sent together, five are checked and seven are refused', async () => {
  const w = world(governorNamespace().ns);
  const rs = await Promise.all(Array.from({ length: 12 }, () => login(w, 'one@example.test')));
  assert.equal(count(rs, 429), 7, JSON.stringify(rs));
  assert.equal(count(rs, 401), 5, JSON.stringify(rs));
  assert.equal((await login(w, 'two@example.test')).status, 401, 'another account has its own count');
  mock.timers.setTime(START + 300_000);
  assert.equal((await login(w, 'one@example.test')).status, 401, 'the next five minutes start again');
});

for (const governed of [true, false]) {
  test(`sign-in: one account has one count however its address is written (${governed ? 'atomic counter' : 'KV'})`, async () => {
    const w = world(governed ? governorNamespace().ns : null);
    for (const email of ['one@example.test', ' one@example.test', 'ONE@example.test', 'one@example.test  ', '\tOne@Example.test']) {
      assert.equal((await login(w, email)).status, 401, JSON.stringify(email));
    }
    for (const email of ['one@example.test', '  one@example.test ', 'one@EXAMPLE.test\n']) {
      assert.equal((await login(w, email)).status, 429, JSON.stringify(email));
    }
  });
}

test('sign-in: an email that is not text, or is blank, is a 400', async () => {
  const w = world(governorNamespace().ns);
  for (const email of [['one@example.test'], { a: 1 }, 7, '   ']) {
    assert.equal((await login(w, email)).status, 400, JSON.stringify(email));
  }
});

test('a counter that cannot answer refuses the check with 503', async () => {
  const w = world({ idFromName: (n: string) => n, get: () => ({ fetch: async () => { throw new Error('offline'); } }) });
  assert.equal((await login(w, 'one@example.test')).status, 503);
});

const signedIn = async (w: ReturnType<typeof world>) => {
  const jwt = await new SignJWT({ user_id: 1, role: 'founder', email: 'one@example.test', jti: 'synthetic-jti' })
    .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  w.db.prepare("INSERT INTO user_sessions (jti, user_id) VALUES ('synthetic-jti', 1)").run();
  return { Authorization: `Bearer ${jwt}` };
};

for (const path of ['/settings/totp/repair', '/settings/totp/recovery-codes/regenerate']) {
  test(`${path} shares the step-up count: a sixth check is refused, with a right code too`, async () => {
    const w = world(governorNamespace().ns);
    const headers = await signedIn(w);
    for (let i = 0; i < 3; i += 1) assert.equal((await w.post('/step-up', { totp_code: 'not-a-code' }, headers)).status, 401);
    for (let i = 0; i < 2; i += 1) {
      const r = await w.post(path, { totp_code: 'not-a-code' }, headers);
      assert.equal(r.status, 400);
      assert.equal(r.body.error, 'invalid_code');
    }
    const code = new TOTP({ secret: Secret.fromBase32(TOTP_SECRET) }).generate({ timestamp: START });
    assert.equal((await w.post(path, { totp_code: code }, headers)).status, 429);
    mock.timers.setTime(START + 300_000);
    const later = new TOTP({ secret: Secret.fromBase32(TOTP_SECRET) }).generate({ timestamp: START + 300_000 });
    assert.equal((await w.post(path, { totp_code: later }, headers)).status, 200, 'a right code works once the wait is over');
  });
}

test('step-up: of eight code checks sent together, five are checked and three are refused', async () => {
  const w = world(governorNamespace().ns);
  const headers = await signedIn(w);
  const rs = await Promise.all(Array.from({ length: 8 }, () => w.post('/step-up', { totp_code: 'not-a-code' }, headers)));
  assert.equal(count(rs, 429), 3, JSON.stringify(rs));
  assert.equal(count(rs, 401), 5, JSON.stringify(rs));
});

test('a confirmation email resend has one count per address', async () => {
  const w = world(null);
  const send = (email: string) => w.post('/resend-verification', { email });
  const first = [];
  for (const email of ['none@example.test', ' none@example.test', 'NONE@example.test']) first.push((await send(email)).status);
  assert.ok(first.every((s) => s !== 429), JSON.stringify(first));
  assert.equal((await send('none@example.test  ')).status, 429);
});

test('POST /api/auth/verify-totp is gone', async () => {
  const w = world(null);
  assert.equal((await w.post('/verify-totp', { email: 'one@example.test', totp_code: '000000' })).status, 404);
});
