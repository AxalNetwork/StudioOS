/**
 * A support session cannot change how a member signs in, on HQ or a branch.
 *
 * The real routers, over the production schema. Each route is called with an
 * HQ support token (`impersonated_by`), a branch one (`sid` alone, as
 * `redeemSupportCode` mints it) and the member's own session.
 *
 * Run:
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/support_session_credentials.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Hono } from 'hono';

import settings from '../src/routes/settings.ts';
import sms from '../src/routes/auth_sms.ts';
import recover from '../src/routes/auth_recover.ts';
import passkey from '../src/routes/auth_passkey.ts';
import google from '../src/routes/auth_google.ts';
import apple from '../src/routes/auth_apple.ts';
import { createJWT, isSupportToken } from '../src/auth.ts';
import { d1Over } from './_d1_sqlite.mjs';

const BASELINE = readFileSync(resolve(process.cwd(), 'cloudflare-worker/sql/schema_baseline.sql'), 'utf8');
const APPLE_LINKS = readFileSync(resolve(process.cwd(), 'cloudflare-worker/sql/migrations/202611161900_6957_user_apple_links.sql'), 'utf8');
const MEMBER = 21;
const OPERATOR = 7;
const kv = () => { const m = new Map<string, string>(); return { async get(k: string) { return m.get(k) ?? null; }, async put(k: string, v: string) { m.set(k, v); }, async delete(k: string) { m.delete(k); } }; };

const app = new Hono<any>();
app.route('/settings', settings); app.route('/sms', sms); app.route('/recover', recover);
app.route('/passkey', passkey); app.route('/google', google); app.route('/apple', apple);
app.onError((e, c) => c.json({ error: e.message }, 500));

function world() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  db.exec(BASELINE);
  db.exec(APPLE_LINKS);
  const add = db.prepare("INSERT INTO users (id, email, name, role, is_active, email_verified) VALUES (?, ?, 'N', ?, 1, 1)");
  add.run(MEMBER, 'member@example.test', 'founder');
  add.run(OPERATOR, 'operator@example.test', 'admin');
  const support = db.prepare('INSERT INTO impersonation_sessions (id, admin_user_id, target_user_id, context) VALUES (?, ?, ?, ?)');
  support.run(501, OPERATOR, MEMBER, 'hq');
  support.run(502, 0, MEMBER, 'hq_support:Op|reason');
  const session = db.prepare('INSERT INTO user_sessions (user_id, jti, factor) VALUES (?, ?, ?)');
  session.run(MEMBER, 'j-hq', 'impersonation'); session.run(MEMBER, 'j-branch', 'hq_support'); session.run(MEMBER, 'j-own', 'email');
  const env = {
    JWT_SECRET: 'unit-test-jwt-secret-support-credentials-0123456789', ENVIRONMENT: 'development', DB: d1Over(db),
    RATE_LIMITS: kv(), TOKENS: kv(), APP_URL: 'https://axal.vc', PUBLIC_BASE_URL: 'https://axal.vc',
    GOOGLE_AUTH_CLIENT_ID: 'gid', GOOGLE_AUTH_CLIENT_SECRET: 'gsecret',
    APPLE_SIGNIN_SERVICES_ID: 'vc.axal', APPLE_SIGNIN_TEAM_ID: 'TEAM123456', APPLE_SIGNIN_KEY_ID: 'KEY7654321', APPLE_SIGNIN_PRIVATE_KEY: 'unused',
    // SMS counts as available, so the enrolment routes reach their gate the usual way.
    GCIP_API_KEY: 'k', GCIP_PROJECT_ID: 'p',
  } as any;
  const token = {
    hq: () => createJWT(env, MEMBER, 'member@example.test', 'founder', OPERATOR, 'j-hq', '30m', 501),
    branch: () => createJWT(env, MEMBER, 'member@example.test', 'founder', undefined, 'j-branch', '30m', 502),
    own: () => createJWT(env, MEMBER, 'member@example.test', 'founder', undefined, 'j-own'),
  };
  return { db, env, token };
}

const ROUTES: Array<[string, string]> = [
  ['GET', '/google/start?action=link'], ['GET', '/apple/start?action=link'],
  ['GET', '/passkey/register-options'], ['POST', '/passkey/register-verify'], ['DELETE', '/passkey/1'],
  ['POST', '/settings/email-change/request'],
  ['POST', '/settings/totp/enrol/start'], ['POST', '/settings/totp/enrol/confirm'],
  ['POST', '/settings/totp/re-enrol/start'], ['POST', '/settings/totp/re-enrol/confirm'],
  ['POST', '/settings/totp/repair'], ['POST', '/settings/totp/recovery-codes/regenerate'],
  ['POST', '/settings/connected-accounts/google/unlink'], ['POST', '/settings/connected-accounts/apple/unlink'],
  ['POST', '/sms/sms/start-enrollment'], ['POST', '/sms/sms/confirm-enrollment'], ['POST', '/sms/sms/disable'],
  ['POST', '/recover/trusted-contacts'], ['DELETE', '/recover/trusted-contacts/1'], ['POST', '/recover/trusted-contact/attest'],
];
const call = (env: any, jwt: string, [method, path]: [string, string]) => app.fetch(new Request(`https://axal.vc${path}`, {
  method, headers: { host: 'axal.vc', authorization: `Bearer ${jwt}`, accept: 'application/json', 'content-type': 'application/json' },
  body: method === 'GET' ? undefined : '{}',
}), env);

for (const kind of ['hq', 'branch'] as const) {
  test(`a support session (${kind}) is refused on every sign-in and recovery change`, async () => {
    const w = world();
    const jwt = await w.token[kind]();
    for (const r of ROUTES) {
      const res = await call(w.env, jwt, r);
      assert.equal(res.status, 403, `${r.join(' ')}: ${res.status}`);
      assert.equal(((await res.json()) as any).error, 'support_session_refused', r.join(' '));
    }
    // Nothing was started either: no challenge a later request could finish, no email change.
    for (const t of ['webauthn_challenges', 'email_change_requests']) {
      const there = w.db.prepare('SELECT 1 FROM sqlite_master WHERE name = ?').get(t);
      if (there) assert.equal(Number((w.db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as any).n), 0, t);
    }
  });
}

test('the member’s own session is not a support session on any of them', async () => {
  const w = world();
  const jwt = await w.token.own();
  for (const r of ROUTES) {
    const res = await call(w.env, jwt, r);
    const body = await res.text();
    assert.doesNotMatch(body, /support_session_refused/, r.join(' '));
    assert.notEqual(res.status, 401, `${r.join(' ')} did not recognise the member`);
  }
  for (const r of [ROUTES[0], ROUTES[1], ROUTES[2], ROUTES[6]]) assert.equal((await call(w.env, jwt, r)).status, 200, r.join(' '));
});

test('a support token is told by its signed claims on both hosts', () => {
  assert.equal(isSupportToken({ impersonated_by: 7 }), true);
  assert.equal(isSupportToken({ sid: 502 }), true);
  assert.equal(isSupportToken({}), false);
  assert.equal(isSupportToken(null), false);
});

test('Google link: an account deactivated while Google’s page was open links nothing', async () => {
  const w = world();
  const startLink = async () => {
    const start = await call(w.env, await w.token.own(), ROUTES[0]);
    assert.equal(start.status, 200);
    const { url } = await start.json() as any;
    const cookie = /studioos_google_state=[^;]+/.exec(start.headers.get('set-cookie') ?? '')![0];
    const state = new URL(url).searchParams.get('state')!;
    return { cookie, state };
  };
  const original = await startLink();
  const real = globalThis.fetch;
  const claims = { aud: 'gid', iss: 'https://accounts.google.com', sub: 'g-1', email: 'member@example.test', email_verified: true, exp: Math.floor(Date.now() / 1000) + 600 }; // clock-ok: relative
  const seg = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  globalThis.fetch = (async () => Response.json({ id_token: `${seg({ alg: 'none' })}.${seg(claims)}.x` })) as any;
  const back = async ({ cookie, state }: { cookie: string; state: string }) => (await app.fetch(new Request(`https://axal.vc/google/callback?code=c&state=${encodeURIComponent(state)}`, { headers: { host: 'axal.vc', cookie } }), w.env)).headers.get('location') ?? '';
  const links = () => Number((w.db.prepare('SELECT COUNT(*) AS n FROM user_google_links').get() as any).n);
  try {
    w.db.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(MEMBER);
    assert.match(await back(original), /google_error=session_ended/);
    assert.equal(links(), 0);
    w.db.prepare('UPDATE users SET is_active = 1 WHERE id = ?').run(MEMBER);
    // A newly started link uses the reactivated member's own current session.
    assert.match(await back(await startLink()), /google_linked=1/);
    assert.equal(links(), 1);
  } finally { globalThis.fetch = real; }
});
