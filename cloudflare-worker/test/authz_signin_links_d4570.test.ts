// #4570 slice 31 (S1 of #4554) — five sign-in routes whose only proof is a one-time secret, on the real Worker:
//
//   GET  /api/auth/verify-email            is this emailed verification link live
//   POST /api/auth/confirm-verify-email    proves the address, and opens a lower-assurance session
//   POST /api/auth/magic/start             mails a sign-in link to the address given
//   GET  /api/auth/magic/verify            spends the link, and opens a lower-assurance session
//   POST /api/auth/support/redeem          a branch only: spends HQ's hand-off code for a 30-minute support session
//
// A secret is matched by its hash, works for the one account it was issued for, and works once. Every account, address,
// link and code here is synthetic, and mail is stubbed at fetch: none leaves.
//
//   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
//     --test cloudflare-worker/test/authz_signin_links_d4570.test.ts
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { SignJWT, decodeJwt } from 'jose';
import worker from '../src/index.ts';
import { hashToken } from '../src/auth.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const SECRET = ['d4570', 'signin', 'links', 'fixture', 'only', 'key'].join('-'); // A fixture key; never a service credential.
const THIS_TEST = 'cloudflare-worker/test/authz_signin_links_d4570.test.ts';
const HOLDER = 1, OTHER = 2, OFF = 3, UNPROVEN = 4;
const ROUTES = ['GET /api/auth/verify-email', 'POST /api/auth/confirm-verify-email', 'POST /api/auth/magic/start', 'GET /api/auth/magic/verify', 'POST /api/auth/support/redeem'];
const LATER = () => '2199-01-01T00:00:00.000Z', PAST = () => '2020-01-01T00:00:00.000Z'; // Fixed dates: nothing here reads the clock.

let db: any, env: any;
let mail: { to: string; text: string }[] = [];
const pending: Promise<unknown>[] = [];
const ctx: any = { waitUntil(p: Promise<unknown>) { pending.push(p); }, passThroughOnException() {} };
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init?: any) => {
  const host = new URL(String(input?.url ?? input)).hostname;
  if (host === 'oauth2.googleapis.com') return Response.json({ access_token: 'stub-access' });
  if (host === 'gmail.googleapis.com') {
    const raw = Buffer.from(String(JSON.parse(String(init?.body)).raw).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    const text = [...raw.matchAll(/Content-Transfer-Encoding: base64\r?\n\r?\n([A-Za-z0-9+/=\r\n]+)/g)].map((m) => Buffer.from(m[1].replace(/\s+/g, ''), 'base64').toString('utf8')).join('\n');
    mail.push({ to: /^To: (.*)$/m.exec(raw)?.[1]?.trim() ?? '', text });
    return Response.json({ id: `gm-${mail.length}` });
  }
  return Response.json({ ok: true });
}) as typeof fetch;
after(() => { globalThis.fetch = realFetch; removeMigratedDatabases(); });

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}, kv: any = memKV()) {
  const res = await worker.fetch(new Request(`https://unit.test/api/auth/${path}`, {
    method, redirect: 'manual', headers: { 'CF-Connecting-IP': '203.0.113.31', 'user-agent': 'd4570-fixture', ...(method === 'GET' ? {} : { 'content-type': 'application/json' }), ...headers },
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  }), { ...env, RATE_LIMITS: kv }, ctx);
  await Promise.all(pending.splice(0));
  const text = await res.text();
  let json: any = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, text, json, cookies: res.headers.getSetCookie(), to: res.headers.get('location') };
}
const down = { get: async () => { throw new Error('down'); }, put: async () => { throw new Error('down'); } };
const all = (sql: string, ...args: any[]) => db.prepare(sql).all(...args) as any[];
const sessions = () => all('SELECT user_id, jti, factor, assurance_level, step_up_due_at, revoked_at, created_at FROM user_sessions ORDER BY id');
const users = () => all('SELECT id, name, email, role, is_active, email_verified, verification_token FROM users ORDER BY id');
const issue = async (id: number, raw: string, until = LATER()) => db.prepare('UPDATE users SET verification_token = ?, verification_token_expires = ? WHERE id = ?').run(await hashToken(raw), until, id);
const link = async (email: string, raw: string, until = LATER()) => db.prepare('INSERT INTO magic_link_tokens (email, token_hash, expires_at) VALUES (?, ?, ?)').run(email, await hashToken(raw), until);
const code = (target: number, raw: string, until = '+5 minutes') => db.prepare("INSERT INTO support_handoff_codes (code_hash, target_user_id, hq_actor_name, reason, expires_at) VALUES (?, ?, 'Ada Operator', 'fixture support reason', datetime('now', ?))").run(createHash('sha256').update(raw).digest('hex'), target, until);
/** A week after the session was opened, give or take a minute: when a lower-assurance one must be raised. */
const inAWeek = (s: any) => Math.abs(Date.parse(s.step_up_due_at) - Date.parse(`${s.created_at.replace(' ', 'T')}Z`) - 7 * 86400e3) < 60e3;

beforeEach(() => {
  db?.close(); mail = [];
  db = migratedDatabase();
  const user = db.prepare('INSERT INTO users (id, uid, name, email, role, is_active, email_verified) VALUES (?, ?, ?, ?, ?, ?, ?)');
  user.run(HOLDER, 'u-1', 'Hana Holder', 'hana@example.test', 'founder', 1, 1);
  user.run(OTHER, 'u-2', 'Otto Other', 'otto@example.test', 'investor', 1, 1);
  user.run(OFF, 'u-3', 'Ola Off', 'ola@example.test', 'founder', 0, 1);
  user.run(UNPROVEN, 'u-4', 'Uma New', 'uma@example.test', 'exploring', 1, 0);
  env = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', TOKENS: memKV(), APP_URL: 'https://axal.vc', PUBLIC_BASE_URL: 'https://axal.vc',
    GMAIL_CLIENT_ID: 'stub', GMAIL_CLIENT_SECRET: 'stub', GMAIL_REFRESH_TOKEN: 'stub' };
});

test('the ledger names the five routes, each reviewed against this suite', () => {
  const ledger = JSON.parse(readFileSync('scripts/baselines/auth-inventory/%2Fapi%2Fauth.json', 'utf8'));
  for (const key of ROUTES) {
    assert.ok(ledger[key], `${key} is in the ledger`);
    assert.equal(ledger[key].state, 'verified', key); assert.equal(ledger[key].test, THIS_TEST, key);
    assert.ok(ledger[key].note.length > 40, `${key} says why`);
  }
});

test('checking a verification link says only whether it is live, and changes nothing', async () => {
  await issue(UNPROVEN, 'raw-uma'); await issue(OTHER, 'raw-old', PAST());
  const before = JSON.stringify(users());
  const ok = await call('GET', 'verify-email?token=raw-uma');
  assert.deepEqual([ok.status, ok.json, ok.cookies], [200, { valid: true }, []]);
  for (const [token, say] of [['wrong', /Invalid or expired/], [await hashToken('raw-uma'), /Invalid or expired/], ['raw-old', /has expired/], ['', /Token required/]] as const) {
    const no = await call('GET', `verify-email?token=${token}`);
    assert.equal(no.status, 400, token); assert.match(no.json.error, say); assert.ok(!/@|Uma|Otto/.test(no.text), 'a refusal names nobody');
  }
  assert.equal(JSON.stringify(users()), before); assert.deepEqual(sessions(), []);
});

test('confirming a link proves its own account once, and opens a session that still has to step up', async () => {
  await issue(UNPROVEN, 'raw-uma'); await issue(OFF, 'raw-off'); await issue(OTHER, 'raw-old', PAST());
  const before = JSON.stringify(users());
  for (const [body, status] of [[{ token: 'wrong' }, 400], [{ token: await hashToken('raw-uma') }, 400], [{ token: 'raw-old' }, 400], [{}, 400], [{ token: 'raw-off' }, 403]] as const) {
    const no = await call('POST', 'confirm-verify-email', body);
    assert.deepEqual([no.status, no.cookies], [status, []], JSON.stringify(body)); assert.ok(!/@/.test(no.text));
  }
  assert.equal(JSON.stringify(users()), before, 'a refusal changes no account'); assert.deepEqual(sessions(), []);
  const yes = await call('POST', 'confirm-verify-email', { token: 'raw-uma', email: 'otto@example.test', user_id: OTHER, role: 'admin' });
  assert.equal(yes.status, 200, yes.text); assert.deepEqual([yes.json.user.id, yes.json.user.role, decodeJwt(yes.json.token).user_id], [UNPROVEN, 'exploring', UNPROVEN]);
  const [s, ...rest] = sessions();
  assert.deepEqual([s.user_id, s.factor, s.assurance_level, rest.length], [UNPROVEN, 'email', 'email_only', 0]); assert.ok(inAWeek(s));
  assert.equal(users()[UNPROVEN - 1].email_verified, 1);
  assert.equal((await call('POST', 'confirm-verify-email', { token: 'raw-uma' })).status, 400, 'the link is spent'); assert.equal(sessions().length, 1);
});

test('asking for a sign-in link answers the same for every address, and mails only the address given', async () => {
  const answers = new Set<string>();
  for (const email of ['hana@example.test', 'ola@example.test', 'nobody@example.test']) {
    const res = await call('POST', 'magic/start', { email, to: 'otto@example.test', user_id: OTHER });
    answers.add(`${res.status} ${res.text} ${res.cookies}`);
    const [m] = mail.splice(0); assert.ok(m.to.includes(email), m.to);
    const raw = /magic\/verify\?token=([^&"\s]+)/.exec(m.text)![1];
    assert.ok(!res.text.includes(raw), 'the answer never carries the link');
    assert.equal(all('SELECT token_hash FROM magic_link_tokens WHERE email = ?', email)[0].token_hash, await hashToken(raw), 'only the hash is stored');
  }
  assert.equal(answers.size, 1, [...answers].join(' | ')); assert.match([...answers][0], /^202 /);
  assert.deepEqual(sessions(), []); assert.equal(users().length, 4, 'asking creates no account');
  // A new link retires the earlier one of that address, and no other's.
  await call('POST', 'magic/start', { email: ' HANA@example.test ' });
  const live = all("SELECT email FROM magic_link_tokens WHERE datetime(expires_at) > datetime('now') ORDER BY id").map((r) => r.email);
  assert.deepEqual(live, ['ola@example.test', 'nobody@example.test', 'hana@example.test']);
  assert.equal((await call('POST', 'magic/start', { email: 'not an address' })).status, 400);
});

test('a sign-in link opens its own account once, at lower assurance', async () => {
  await link('hana@example.test', 'raw-hana'); await link('otto@example.test', 'raw-old', PAST()); await link('ola@example.test', 'raw-off');
  for (const [token, why] of [['', 'invalid'], ['wrong', 'expired'], [await hashToken('raw-hana'), 'expired'], ['raw-old', 'expired'], ['raw-off', 'inactive']]) {
    const no = await call('GET', `magic/verify?token=${token}`);
    assert.deepEqual([no.status, no.to, no.cookies], [302, `https://axal.vc/login?magic_error=${why}`, []], token);
  }
  assert.deepEqual(sessions(), []);
  const two = await Promise.all([1, 2].map(() => call('GET', 'magic/verify?token=raw-hana&next=https://elsewhere.example')));
  assert.deepEqual(two.map((r) => r.to).sort(), ['https://axal.vc/dashboard?magic=ok', 'https://axal.vc/login?magic_error=expired'], 'two uses at once open one session');
  const [s, ...rest] = sessions();
  assert.deepEqual([s.user_id, s.factor, s.assurance_level, rest.length], [HOLDER, 'magic', 'email_only', 0]); assert.ok(inAWeek(s));
});

test('a link for an address with no account makes an exploring member, never a role', async () => {
  await link('fresh@example.test', 'raw-fresh');
  const res = await call('GET', 'magic/verify?token=raw-fresh&role=admin');
  assert.equal(res.to, 'https://axal.vc/onboarding/chat?magic=ok');
  const made = users().filter((u) => u.id > UNPROVEN); assert.deepEqual(made.map((u) => [u.email, u.role, u.email_verified]), [['fresh@example.test', 'exploring', 1]]);
});

test('signing in as someone else ends the session the browser held', async () => {
  const old = await new SignJWT({ user_id: OTHER, jti: 'jti-otto' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('30m').sign(new TextEncoder().encode(SECRET));
  const cookie = { cookie: `studioos_auth=${old}` }, held = () => db.prepare("INSERT INTO user_sessions (user_id, jti, factor) VALUES (?, 'jti-otto', 'totp')").run(OTHER);
  const ended = () => sessions().find((s) => s.jti === 'jti-otto').revoked_at;
  held(); await link('hana@example.test', 'raw-hana'); await call('GET', 'magic/verify?token=raw-hana', undefined, cookie); assert.ok(ended());
  db.exec("DELETE FROM user_sessions"); held();
  await issue(UNPROVEN, 'raw-uma'); await call('POST', 'confirm-verify-email', { token: 'raw-uma' }, { authorization: `Bearer ${old}` }); assert.ok(ended());
});

test('a support code opens one 30-minute session on its own branch account, and HQ redeems none', async () => {
  code(HOLDER, 'code-hana'); code(OTHER, 'code-old', '-1 minute'); code(OFF, 'code-off');
  assert.equal((await call('POST', 'support/redeem', { code: 'code-hana' })).status, 404, 'HQ has no hand-off to redeem');
  const url = 'https://fr.axal.vc';
  Object.assign(env, { BRANCH_CODE: 'fr', APP_URL: url, PUBLIC_BASE_URL: url, OAUTH_CALLBACK_BASE_URL: url, PUBLIC_MARKETING_URL: url });
  const refusals = new Set<string>();
  for (const bad of ['wrong', 'code-old', createHash('sha256').update('code-hana').digest('hex')]) { const no = await call('POST', 'support/redeem', { code: bad }); assert.deepEqual([no.status, no.cookies], [400, []]); refusals.add(no.text); }
  assert.equal(refusals.size, 1, 'unknown and expired read the same');
  const off = await call('POST', 'support/redeem', { code: 'code-off' }); assert.deepEqual([off.status, off.cookies], [400, []]);
  assert.deepEqual(sessions(), []);
  const yes = await call('POST', 'support/redeem', { code: 'code-hana', target_user_id: OTHER, role: 'admin' });
  assert.equal(yes.status, 200, yes.text); assert.equal(yes.json.target.id, HOLDER);
  const jwt = decodeJwt(yes.json.token); assert.equal(jwt.user_id, HOLDER); assert.equal(Number(jwt.exp) - Number(jwt.iat), 1800);
  assert.deepEqual(sessions().map((s) => [s.user_id, s.factor, s.assurance_level]), [[HOLDER, 'hq_support', 'hq_support']]);
  const again = await call('POST', 'support/redeem', { code: 'code-hana' }); assert.deepEqual([again.status, refusals.has(again.text)], [400, true], 'a used code reads as an unknown one');
  assert.equal(sessions().length, 1);
  assert.equal(all("SELECT COUNT(*) AS n FROM activity_logs WHERE action = 'hq_support_session_opened' AND user_id = ?", HOLDER)[0].n, 1, 'the branch keeps a record');
});

test('each route stops at its limit, and when the limit cannot be read', async () => {
  const url = 'https://fr.axal.vc';
  const RUNS: [string, string, unknown, number][] = [['GET', 'verify-email?token=wrong', undefined, 10], ['POST', 'confirm-verify-email', { token: 'wrong' }, 10], ['GET', 'magic/verify?token=wrong', undefined, 20], ['POST', 'magic/start', { email: 'nobody@example.test' }, 3], ['POST', 'support/redeem', { code: 'wrong' }, 10]];
  for (const [method, path, body, max] of RUNS) {
    if (path === 'support/redeem') Object.assign(env, { BRANCH_CODE: 'fr', APP_URL: url, PUBLIC_BASE_URL: url, OAUTH_CALLBACK_BASE_URL: url, PUBLIC_MARKETING_URL: url });
    const kv = memKV(), limited = (r: any) => r.status === 429 || /magic_error=rate$/.test(r.to ?? ''), got: boolean[] = [];
    for (let i = 0; i <= max; i += 1) got.push(limited(await call(method, path, body, {}, kv)));
    assert.deepEqual(got, [...Array(max).fill(false), true], path);
    const off = await call(method, path, body, {}, down); assert.ok(off.status === 503 || /magic_error=limiter$/.test(off.to ?? ''), `${path} with no limiter: ${off.status}`);
  }
  // One network asking for many addresses stops as well.
  delete env.BRANCH_CODE; const kv = memKV(), got: number[] = [];
  for (let i = 0; i < 6; i += 1) got.push((await call('POST', 'magic/start', { email: `n${i}@example.test` }, {}, kv)).status);
  assert.deepEqual(got, [202, 202, 202, 202, 202, 429]); assert.deepEqual(sessions(), []);
});
