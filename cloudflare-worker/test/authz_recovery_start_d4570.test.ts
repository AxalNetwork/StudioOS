// #4570 slice 30 (S1 of #4554) — nine sign-in routes that answer without a session, on the real Worker:
//
//   GET  /api/auth/apple/config, /api/auth/google/config       whether the button is offered
//   POST /api/auth/logout                                      ends the sessions the request itself presents
//   POST /api/auth/recover/kyc/start                           not available, says so
//   POST /api/auth/recover/backup-code                         one printed code, once, for its own account
//   POST /api/auth/recover/email/start                         mails the account's own address
//   POST /api/auth/recover/trusted-contact/start               writes to that account's own active contacts
//   POST /api/auth/recover/admin/escalate                      opens a ticket for admins to decide
//   GET  /api/auth/recover/ticket/:id                          a ticket's state, to the holder of its lookup token
//
// The three "start" routes answer the same body whether or not the account exists, and write or mail only for one that
// does. No answer names another account, a ticket, a contact, a code or a token. Every account, address and code here is
// synthetic, and mail is stubbed at fetch: none leaves.
//
//   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
//     --test cloudflare-worker/test/authz_recovery_start_d4570.test.ts
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import worker from '../src/index.ts';
import { hashToken } from '../src/auth.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const SECRET = ['d4570', 'recovery', 'start', 'fixture', 'only', 'key'].join('-'); // A fixture key; never a service credential.
const THIS_TEST = 'cloudflare-worker/test/authz_recovery_start_d4570.test.ts';
const HOLDER = 1, OTHER = 2, OFF = 3, UNVERIFIED = 4, KIN = 5, FRIEND = 6;
const CODE = 'ABCD-EFGH-JKLM', OTHER_CODE = 'NPQR-STUV-WXYZ';
const ROUTES = ['GET /api/auth/apple/config', 'GET /api/auth/google/config', 'POST /api/auth/logout', 'POST /api/auth/recover/kyc/start',
  'POST /api/auth/recover/backup-code', 'POST /api/auth/recover/email/start', 'POST /api/auth/recover/trusted-contact/start',
  'POST /api/auth/recover/admin/escalate', 'GET /api/auth/recover/ticket/:id'];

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

const token = (id: number, jti: string) => new SignJWT({ user_id: id, jti }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('30m').sign(new TextEncoder().encode(SECRET));
async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}, kv = memKV()) {
  const res = await worker.fetch(new Request(`https://unit.test${path}`, {
    method, headers: { 'CF-Connecting-IP': '203.0.113.30', 'user-agent': 'd4570-fixture', ...(method === 'GET' ? {} : { 'content-type': 'application/json' }), ...headers },
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  }), { ...env, RATE_LIMITS: kv }, ctx);
  await Promise.all(pending.splice(0));
  const text = await res.text();
  let json: any = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, text, json, cookies: res.headers.getSetCookie() };
}
const start = (path: string, body?: unknown, kv?: any) => call('POST', `/api/auth/recover/${path}`, body, {}, kv);
const all = (sql: string, ...args: any[]) => db.prepare(sql).all(...args) as any[];
const tickets = () => all('SELECT id, user_id, layer, status, state_json FROM auth_recovery_tickets ORDER BY id');
const sessions = () => all('SELECT user_id, jti, factor, revoked_at FROM user_sessions ORDER BY id');
const codes = (id: number) => JSON.parse(all('SELECT totp_recovery_codes AS c FROM users WHERE id = ?', id)[0].c || '[]');

beforeEach(async () => {
  db?.close(); mail = [];
  db = migratedDatabase();
  const user = db.prepare('INSERT INTO users (id, uid, name, email, role, is_active, email_verified, totp_recovery_codes) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const own = JSON.stringify([await hashToken(CODE)]), other = JSON.stringify([await hashToken(OTHER_CODE)]);
  user.run(HOLDER, 'u-1', 'Hana Holder', 'hana@example.test', 'founder', 1, 1, own);
  user.run(OTHER, 'u-2', 'Otto Other', 'otto@example.test', 'investor', 1, 1, other);
  user.run(OFF, 'u-3', 'Ola Off', 'ola@example.test', 'founder', 0, 1, own);
  user.run(UNVERIFIED, 'u-4', 'Uma New', 'uma@example.test', 'founder', 1, 0, own);
  user.run(KIN, 'u-5', 'Kin Contact', 'kin@example.test', 'partner', 1, 1, null);
  user.run(FRIEND, 'u-6', 'Fred Contact', 'fred@example.test', 'partner', 1, 1, null);
  const contact = db.prepare('INSERT INTO auth_trusted_contacts (user_id, contact_user_id, contact_email, status) VALUES (?, ?, ?, ?)');
  contact.run(HOLDER, KIN, 'kin@example.test', 'active'); contact.run(HOLDER, FRIEND, 'fred@example.test', 'active');
  contact.run(HOLDER, null, 'gone@example.test', 'removed');
  // One active contact is not enough, and a removed one does not count.
  contact.run(OTHER, KIN, 'kin@example.test', 'active'); contact.run(OTHER, FRIEND, 'fred@example.test', 'removed');
  // These two are refused for the account itself, not for want of contacts.
  for (const id of [OFF, UNVERIFIED]) { contact.run(id, KIN, 'kin@example.test', 'active'); contact.run(id, FRIEND, 'fred@example.test', 'active'); }
  env = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', TOKENS: memKV(), APP_URL: 'https://axal.vc', PUBLIC_BASE_URL: 'https://axal.vc',
    GMAIL_CLIENT_ID: 'stub', GMAIL_CLIENT_SECRET: 'stub', GMAIL_REFRESH_TOKEN: 'stub' };
});

test('the ledger names the nine routes, each reviewed against this suite', () => {
  const ledger = JSON.parse(readFileSync('scripts/baselines/auth-inventory/%2Fapi%2Fauth.json', 'utf8'));
  for (const key of ROUTES) {
    assert.ok(ledger[key], `${key} is in the ledger`);
    assert.notEqual(ledger[key].state, 'unreviewed', key); assert.equal(ledger[key].test, THIS_TEST, key);
    assert.ok(ledger[key].note.length > 40, `${key} says why`);
  }
});

test('the two config reads say only whether sign-in is offered, never a secret', async () => {
  const apple = await call('GET', '/api/auth/apple/config'), google = await call('GET', '/api/auth/google/config');
  assert.deepEqual([apple.status, apple.json], [200, { configured: false }]);
  assert.deepEqual([google.status, google.json], [200, { configured: false, popup: false, client_id: null }]);
  Object.assign(env, { GOOGLE_AUTH_CLIENT_ID: 'numbat-client', GOOGLE_AUTH_CLIENT_SECRET: 'numbat-secret', APPLE_PRIVATE_KEY: 'numbat-key', APPLE_CLIENT_ID: 'numbat-apple' });
  for (const provider of ['apple', 'google']) {
    const res = await call('GET', `/api/auth/${provider}/config`);
    assert.ok(!/numbat-secret|numbat-key|numbat-apple/.test(res.text), `${provider} answers a stored value`);
    assert.deepEqual(res.cookies, []);
  }
});

test('logout ends only the sessions the request presents, and a forged token ends none', async () => {
  const add = db.prepare("INSERT INTO user_sessions (user_id, jti, factor) VALUES (?, ?, 'totp')");
  add.run(HOLDER, 'jti-one'); add.run(HOLDER, 'jti-two'); add.run(HOLDER, 'jti-three'); add.run(OTHER, 'jti-other');
  const ended = () => sessions().filter((s) => s.revoked_at).map((s) => s.jti);
  const bare = await call('POST', '/api/auth/logout');
  assert.deepEqual([bare.status, bare.json, ended()], [200, { ok: true, session_revoked: 'none' }, []]);
  const forged = await new SignJWT({ user_id: HOLDER, jti: 'jti-one' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('30m').sign(new TextEncoder().encode('another-key-entirely-0123456789'));
  await call('POST', '/api/auth/logout', {}, { authorization: `Bearer ${forged}` }); assert.deepEqual(ended(), []);
  // A token naming one account cannot end another's session, whatever the body asks.
  await call('POST', '/api/auth/logout', { user_id: OTHER, jti: 'jti-other' }, { authorization: `Bearer ${await token(HOLDER, 'jti-other')}` }); assert.deepEqual(ended(), []);
  const res = await call('POST', '/api/auth/logout', {}, { authorization: `Bearer ${await token(HOLDER, 'jti-one')}`, cookie: `studioos_auth=${await token(HOLDER, 'jti-two')}` });
  assert.equal(res.json.session_revoked, 'revoked'); assert.deepEqual(ended().sort(), ['jti-one', 'jti-two']);
  assert.ok(res.cookies.some((c) => c.startsWith('studioos_auth=;') || /studioos_auth=.*Max-Age=0/i.test(c)), 'the cookie is cleared');
});

test('KYC recovery is not offered: 501 for everyone, and nothing is written', async () => {
  const res = await start('kyc/start', { email: 'hana@example.test' });
  assert.equal(res.status, 501); assert.equal(res.json.error, 'vendor_unconfigured');
  assert.deepEqual([tickets(), sessions(), mail], [[], [], []]);
});

test('a backup code signs in its own account once; every other attempt is one 401', async () => {
  for (const [email, code] of [['hana@example.test', OTHER_CODE], ['hana@example.test', 'AAAA'], ['nobody@example.test', CODE], ['ola@example.test', CODE], ['uma@example.test', CODE], ['otto@example.test', CODE]]) {
    const no = await start('backup-code', { email, code });
    assert.deepEqual([no.status, no.json, no.cookies], [401, { error: 'invalid_code' }, []], `${email} with ${code}`);
  }
  assert.deepEqual([sessions(), tickets(), mail], [[], [], []], 'a refusal opens nothing');
  const yes = await start('backup-code', { email: ' HANA@example.test ', code: 'abcd efgh jklm', user_id: OTHER, role: 'admin' });
  assert.equal(yes.status, 200, yes.text); assert.deepEqual([yes.json.user.id, yes.json.user.role], [HOLDER, 'founder']);
  assert.deepEqual(sessions().map((s) => [s.user_id, s.factor]), [[HOLDER, 'recovery']]);
  assert.equal(codes(HOLDER).length, 0); assert.equal(codes(OTHER).length, 1);
  assert.equal(all('SELECT user_id FROM user_recovery_state WHERE cooling_off_until > datetime(\'now\')').map((r) => r.user_id).join(), String(HOLDER), 'sensitive actions pause');
  assert.ok(mail.length > 0 && mail.every((m) => m.to.includes('hana@example.test')), 'the holder is told');
  assert.equal((await start('backup-code', { email: 'hana@example.test', code: CODE })).status, 401, 'a used code is spent');
});

test('the three starts answer the same whether or not the account exists, and act only for one that does', async () => {
  for (const path of ['email/start', 'trusted-contact/start', 'admin/escalate']) {
    const known = await start(path, { email: 'hana@example.test', reason: 'lost phone' });
    const made = tickets(); assert.equal(made.length, 1, path); assert.equal(made[0].user_id, HOLDER);
    const state = JSON.parse(made[0].state_json); mail = [];
    for (const email of ['nobody@example.test', ...(path === 'admin/escalate' ? [] : ['ola@example.test', 'uma@example.test']), ...(path === 'trusted-contact/start' ? ['otto@example.test'] : [])]) {
      const other = await start(path, { email });
      assert.deepEqual([other.status, other.text, other.cookies], [known.status, known.text, known.cookies], `${path} tells ${email} apart`);
    }
    assert.deepEqual([known.status, known.json], [200, { ok: true }]);
    assert.deepEqual([tickets().length, mail], [1, []], `${path} acts for an account it should not`);
    assert.ok(state.lookup_token && !known.text.includes(state.lookup_token)); assert.deepEqual(sessions(), [], 'no start signs anyone in');
    db.exec('DELETE FROM auth_recovery_tickets');
  }
});

test('a recovery link goes only to the account’s own address, whatever the body names', async () => {
  await start('email/start', { email: 'hana@example.test', to: 'otto@example.test', user_id: OTHER });
  const links = mail.filter((m) => /auth\/recover\/email\?token=/.test(m.text));
  assert.equal(links.length, 1); assert.ok(links[0].to.includes('hana@example.test'));
  const raw = /token=([^&"\s]+)/.exec(links[0].text)![1];
  assert.ok(!tickets()[0].state_json.includes(raw), 'only the hash is stored');
  // A second link retires the first.
  await start('email/start', { email: 'hana@example.test' }); assert.deepEqual(tickets().map((t) => t.status), ['superseded', 'open']);
});

test('trusted contacts are the account’s own active ones, and an escalation decides nothing by itself', async () => {
  await start('trusted-contact/start', { email: 'hana@example.test', contacts: [{ email: 'otto@example.test' }] });
  // Who is written to. What the contact's email says is not judged here.
  assert.deepEqual(mail.map((m) => m.to).sort(), ['fred@example.test', 'hana@example.test', 'kin@example.test']);
  assert.deepEqual(JSON.parse(tickets()[0].state_json).attestations, []);
  await start('admin/escalate', { email: 'hana@example.test', reason: 'x'.repeat(3000), status: 'resolved', co_signers: [KIN, FRIEND] });
  const t = tickets()[1], state = JSON.parse(t.state_json);
  assert.deepEqual([t.status, state.co_signers, state.reason.length, state.claim_token_hash], ['awaiting_admin', [], 2000, undefined]);
});

test('a ticket is read only with its own lookup token, and its answer holds no private state', async () => {
  for (const email of ['hana@example.test', 'otto@example.test']) await start('admin/escalate', { email, reason: 'numbat private reason' });
  const [mine, theirs] = tickets(), key = (t: any) => JSON.parse(t.state_json).lookup_token;
  const read = (id: unknown, lookup: string) => call('GET', `/api/auth/recover/ticket/${id}?lookup=${encodeURIComponent(lookup)}`);
  const ok = await read(mine.id, key(mine));
  assert.equal(ok.status, 200); assert.deepEqual(Object.keys(ok.json).sort(), ['created_at', 'expires_at', 'id', 'layer', 'resolved_at', 'status']);
  const missing = await read(9999, key(mine)), wrong = await read(theirs.id, key(mine));
  assert.deepEqual([wrong.status, wrong.text], [404, missing.text], 'a wrong token reads as an unknown ticket');
  assert.equal((await read(mine.id, '')).status, 400);
  db.prepare("UPDATE auth_recovery_tickets SET state_json = '{}' WHERE id = ?").run(theirs.id);
  assert.equal((await read(theirs.id, 'undefined')).status, 404, 'a ticket with no token is read by nobody');
});

test('each of the four recovery writes stops at its limit, and when the limit cannot be read', async () => {
  const LIMITS: Record<string, number> = { 'backup-code': 5, 'email/start': 3, 'trusted-contact/start': 10, 'admin/escalate': 5 };
  const down = { get: async () => { throw new Error('down'); }, put: async () => { throw new Error('down'); } };
  for (const [path, max] of Object.entries(LIMITS)) {
    const kv = memKV(), send = (box: any) => start(path, { email: 'nobody@example.test', code: CODE }, box), got: number[] = [];
    for (let i = 0; i <= max; i += 1) got.push((await send(kv)).status);
    assert.ok(got.slice(0, max).every((s) => s !== 429), `${path}: ${got}`); assert.equal(got[max], 429, path);
    assert.equal((await start(path, { email: 'hana@example.test', code: CODE }, down)).status, 429, `${path} with no limiter`);
  }
  assert.deepEqual([tickets(), sessions()], [[], []]);
});
