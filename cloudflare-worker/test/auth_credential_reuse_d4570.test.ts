/** One-time credentials work once, and what ended stays ended. The real Worker on the canonical schema; synthetic data. */
import assert from 'node:assert/strict';
import test, { after, beforeEach } from 'node:test';
import { TOTP, Secret } from 'otpauth';
import worker from '../src/index.ts';
import { createJWT, hashToken, bumpJwtMinIat } from '../src/auth.ts';
import { persistNewTotpEnrolment } from '../src/services/authTotp.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';
const KEY = ['rv', 'probe', 'fixture', 'only', 'key', 'long', 'enough', 'value'].join('-');
let db: any, env: any, mail: any[] = [], mailUp = true;
const pending: any[] = []; const ctx: any = { waitUntil(p: any) { pending.push(p); }, passThroughOnException() {} };
const real = globalThis.fetch;
globalThis.fetch = (async (input: any, init?: any) => {
  const host = new URL(String(input?.url ?? input)).hostname;
  if (host === 'oauth2.googleapis.com') return Response.json({ access_token: 's' });
  if (host === 'gmail.googleapis.com') {
    if (!mailUp) return new Response('no', { status: 500 });
    const raw = Buffer.from(String(JSON.parse(String(init?.body)).raw).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    const text = [...raw.matchAll(/Content-Transfer-Encoding: base64\r?\n\r?\n([A-Za-z0-9+/=\r\n]+)/g)].map((m) => Buffer.from(m[1].replace(/\s+/g, ''), 'base64').toString('utf8')).join('\n');
    mail.push({ to: /^To: (.*)$/m.exec(raw)?.[1]?.trim(), text }); return Response.json({ id: 'g' + mail.length });
  }
  return Response.json({ ok: true, success: true });
}) as any;
after(() => { globalThis.fetch = real; removeMigratedDatabases(); });
async function call(method: string, path: string, body?: any, headers: any = {}) {
  const res = await worker.fetch(new Request(`https://axal.vc/api/${path}`, { method, redirect: 'manual', headers: { 'CF-Connecting-IP': '203.0.113.9', ...(method === 'GET' ? {} : { 'content-type': 'application/json' }), ...headers }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) }), { ...env, RATE_LIMITS: memKV() }, ctx);
  await Promise.all(pending.splice(0)); const text = await res.text(); let json: any = null; try { json = JSON.parse(text); } catch {}
  return { status: res.status, text, json, to: res.headers.get('location'), cookies: res.headers.getSetCookie() };
}
const all = (s: string, ...a: any[]) => db.prepare(s).all(...a) as any[];
const auth = (t: string) => ({ authorization: `Bearer ${t}` });
async function sess(id: number, factor: string, level: string | null = null) { const u = all('SELECT * FROM users WHERE id=?', id)[0]; const jti = `j-${id}-${factor}-${Math.random()}`; db.prepare('INSERT INTO user_sessions (user_id,jti,factor,assurance_level) VALUES (?,?,?,?)').run(id, jti, factor, level); return createJWT(env, id, u.email, u.role, undefined, jti); }
const me = async (t: string) => (await call('GET', 'auth/me', undefined, auth(t))).status;
beforeEach(() => {
  db?.close(); mail = []; mailUp = true; db = migratedDatabase();
  const u = db.prepare('INSERT INTO users (id,uid,name,email,role,is_active,email_verified) VALUES (?,?,?,?,?,?,?)');
  u.run(1, 'u1', 'Hana', 'hana@example.test', 'founder', 1, 1); u.run(2, 'u2', 'Kin', 'kin@example.test', 'partner', 1, 1); u.run(3, 'u3', 'Fred', 'fred@example.test', 'partner', 1, 1);
  u.run(4, 'u4', 'Uma', 'uma@example.test', 'exploring', 1, 0); u.run(5, 'u5', 'Ada', 'ada@example.test', 'admin', 1, 1); u.run(6, 'u6', 'Abe', 'abe@example.test', 'admin', 1, 1);
  const c = db.prepare("INSERT INTO auth_trusted_contacts (user_id,contact_user_id,contact_email,status) VALUES (1,?,?,'active')"); c.run(2, 'kin@example.test'); c.run(3, 'fred@example.test');
  env = { DB: d1Over(db), JWT_SECRET: KEY, SCORING_HMAC_SECRET: KEY + 's', KEK_PII: KEY, ENVIRONMENT: 'development', TOKENS: memKV(), APP_URL: 'https://axal.vc', PUBLIC_BASE_URL: 'https://axal.vc', GMAIL_CLIENT_ID: 's', GMAIL_CLIENT_SECRET: 's', GMAIL_REFRESH_TOKEN: 's' };
});
const secret = 'JBSWY3DPEHPK3PXP'.repeat(2); const code = (s = secret) => new TOTP({ secret: Secret.fromBase32(s) }).generate();
const CODE = 'ABCD-EFGH-JKLM', CODE2 = 'NPQR-STUV-WXYZ';
const enrolTotp = async (id = 1, codes: string[] = []) => persistNewTotpEnrolment(env, id, secret, await Promise.all(codes.map(hashToken)));

const linkOf = (re: RegExp) => { for (const m of mail) { const x = re.exec(m.text); if (x) return x; } return null; };
async function ticket() { await call('POST', 'auth/recover/trusted-contact/start', { email: 'hana@example.test' }); return Number(all('SELECT max(id) id FROM auth_recovery_tickets')[0].id); }
const claimOf = () => { const m = linkOf(/recover\/email\?token=([^&"\s]+)&(?:amp;)?ticket=(\d+)/); return m && { token: m[1], ticket_id: Number(m[2]) }; };
/** Hold the first two reads matching `re` until both have answered, as two Worker isolates on D1 can. */
function together(re: RegExp) {
  const base = d1Over(db); let n = 0, go: any; const both = new Promise((r) => { go = r; });
  const wait = async (v: any) => { n++; if (n === 2) go(); if (n <= 2) await both; return v; };
  const wrap = (st: any): any => new Proxy(st, { get(t, k) { const f = t[k]; if (typeof f !== 'function') return f; if (k === 'bind') return (...a: any[]) => wrap(t.bind(...a)); if (['first', 'all'].includes(String(k))) return async (...a: any[]) => wait(await f.apply(t, a)); return f.bind(t); } });
  env.DB = new Proxy(base, { get(t: any, k) { if (k === 'prepare') return (q: string) => { const st = t.prepare(q); return re.test(q) ? wrap(st) : st; }; const f = t[k]; return typeof f === 'function' ? f.bind(t) : f; } });
}

const attest = (t: string, id: number) => call('POST', 'auth/recover/trusted-contact/attest', { ticket_id: id }, auth(t));
async function claimable() {
  const [k, f] = [await sess(2, 'totp'), await sess(3, 'totp')];
  const id = await ticket(); mail = []; await attest(k, id); await attest(f, id);
  return { id, claim: claimOf()! };
}
const statuses = (r: any[]) => r.map((x) => x.status).sort();
const sessions = () => Number(all("SELECT count(*) n FROM user_sessions WHERE user_id = 1")[0].n);

test('one recovery code opens one session at either door, and two codes sent together are both spent', async () => {
  for (const [path, body] of [['auth/recover/backup-code', { code: CODE }], ['auth/login', { totp_code: CODE }]] as const) {
    await enrolTotp(1, [CODE, CODE2]); db.exec('DELETE FROM user_sessions');
    together(/SELECT totp_recovery_codes/);
    const r = await Promise.all([1, 2].map(() => call('POST', path, { email: 'hana@example.test', ...body })));
    env.DB = d1Over(db);
    assert.deepEqual(statuses(r), [200, 401], path); assert.equal(sessions(), 1);
  }
  await enrolTotp(1, [CODE, CODE2]);
  together(/SELECT totp_recovery_codes/);
  const both = await Promise.all([CODE, CODE2].map((k) => call('POST', 'auth/recover/backup-code', { email: 'hana@example.test', code: k })));
  env.DB = d1Over(db);
  assert.deepEqual(statuses(both), [200, 200]);
  assert.equal(all('SELECT totp_recovery_codes c FROM users WHERE id = 1')[0].c, '[]');
  assert.equal(all('SELECT recovery_hashes c FROM auth_totp WHERE user_id = 1')[0].c, '[]');
});

test('a recovery link: one session, the address it went to, an active account', async () => {
  const link = async () => { mail = []; db.exec('DELETE FROM auth_recovery_tickets'); const s = await call('POST', 'auth/recover/email/start', { email: 'hana@example.test' }); assert.equal(s.status, 200); const m = linkOf(/token=([^&"\s]+)&(?:amp;)?ticket=(\d+)/)!; return `auth/recover/email/verify?token=${m[1]}&ticket=${m[2]}`; };
  let u = await link(); together(/SELECT \* FROM auth_recovery_tickets/);
  assert.deepEqual(statuses(await Promise.all([1, 2].map(() => call('GET', u)))), [200, 400]); env.DB = d1Over(db); assert.equal(sessions(), 1);
  u = await link(); db.exec("UPDATE users SET email = 'new@example.test' WHERE id = 1");
  assert.equal((await call('GET', u)).status, 400); db.exec("UPDATE users SET email = 'hana@example.test' WHERE id = 1");
  u = await link(); db.exec('UPDATE users SET is_active = 0 WHERE id = 1');
  assert.equal((await call('GET', u)).status, 403); assert.equal(sessions(), 1, 'only the first link opened a session');
});

test('a claim works once, and not after a denial, for a suspended account or past the ticket', async () => {
  let c = await claimable(); together(/SELECT \* FROM auth_recovery_tickets/);
  assert.deepEqual(statuses(await Promise.all([1, 2].map(() => call('POST', 'auth/recover/claim', c.claim)))), [200, 400]); env.DB = d1Over(db);
  const opened = sessions(); assert.equal(opened, 1);
  c = await claimable();
  assert.equal((await call('POST', 'auth/recover/admin/deny', { ticket_id: c.id, reason: 'fixture' }, auth(await sess(5, 'totp')))).status, 200);
  assert.equal((await call('POST', 'auth/recover/claim', c.claim)).status, 400);
  assert.equal(all('SELECT status FROM auth_recovery_tickets WHERE id = ?', c.id)[0].status, 'denied');
  c = await claimable(); db.exec('UPDATE users SET is_active = 0 WHERE id = 1');
  assert.equal((await call('POST', 'auth/recover/claim', c.claim)).status, 403); db.exec('UPDATE users SET is_active = 1 WHERE id = 1');
  db.prepare("UPDATE auth_recovery_tickets SET expires_at = '2020-01-01T00:00:00Z' WHERE id = ?").run(c.id);
  assert.equal((await call('POST', 'auth/recover/claim', c.claim)).status, 400);
  assert.equal(sessions(), opened);
});

test('a contact removed after the ticket opened attests nothing, and an expired ticket takes no attestation', async () => {
  const k = await sess(2, 'totp'); let id = await ticket();
  db.exec("UPDATE auth_trusted_contacts SET status = 'removed' WHERE contact_user_id = 2");
  assert.equal((await attest(k, id)).status, 403);
  db.exec("UPDATE auth_trusted_contacts SET status = 'active'"); id = await ticket();
  db.prepare("UPDATE auth_recovery_tickets SET expires_at = '2020-01-01T00:00:00Z' WHERE id = ?").run(id);
  assert.equal((await attest(k, id)).status, 400);
});

test('a verification link works once, and the setup token it returns only sets up an authenticator', async () => {
  const put = async () => db.prepare("UPDATE users SET verification_token = ?, verification_token_expires = '2199-01-01T00:00:00Z', email_verified = 0 WHERE id = 4").run(await hashToken('raw'));
  await put(); together(/SELECT \* FROM users WHERE verification_token/);
  const r = await Promise.all([1, 2].map(() => call('POST', 'auth/confirm-verify-email', { token: 'raw' }))); env.DB = d1Over(db);
  assert.deepEqual(statuses(r), [200, 400]);
  const setup = r.find((x) => x.status === 200)!.json.setup_token;
  for (const token of [setup, `setup:${setup}`]) {
    assert.equal((await call('GET', `auth/verify-email?token=${encodeURIComponent(token)}`)).status, 400);
    assert.equal((await call('POST', 'auth/confirm-verify-email', { token })).status, 400);
  }
  assert.equal((await call('POST', 'auth/setup-totp', { email: 'uma@example.test', token: 'raw' })).status, 403);
  assert.equal((await call('POST', 'auth/setup-totp', { email: 'uma@example.test', token: setup })).status, 200);
});

test('a support session, from HQ or on a branch, cannot change how the account signs in or is recovered', async () => {
  const sid = (admin: number) => Number(db.prepare("INSERT INTO impersonation_sessions (admin_user_id,target_user_id,context) VALUES (?,1,'fixture reason')").run(admin).lastInsertRowid);
  const hq = await createJWT(env, 1, 'hana@example.test', 'founder', 5, undefined, '30m', sid(5));
  db.exec("INSERT INTO user_sessions (user_id,jti,factor,assurance_level) VALUES (1,'branch','hq_support','hq_support')");
  const branch = await createJWT(env, 1, 'hana@example.test', 'founder', undefined, 'branch', '30m', sid(0));
  const own = await sess(1, 'magic', 'email_only');
  Object.assign(env, { GOOGLE_AUTH_CLIENT_ID: 'gc', GOOGLE_AUTH_CLIENT_SECRET: 'x' });
  const routes: Array<[string, string]> = [['GET', 'auth/passkey/register-options'], ['POST', 'auth/passkey/register-verify'], ['DELETE', 'auth/passkey/1'], ['GET', 'auth/google/start?action=link'],
    ...['settings/totp/enrol/start', 'settings/totp/enrol/confirm', 'settings/totp/re-enrol/start', 'settings/totp/re-enrol/confirm', 'settings/totp/repair', 'settings/totp/recovery-codes/regenerate',
      'settings/email-change/request', 'auth/recover/trusted-contacts'].map((p): [string, string] => ['POST', p]), ['DELETE', 'auth/recover/trusted-contacts/1']];
  for (const [method, path] of routes) {
    for (const t of [hq, branch]) { const r = await call(method, path, {}, auth(t)); assert.equal(r.status, 403, `${method} ${path}`); assert.equal(r.json.error, 'support_session_refused', path); }
    assert.notEqual((await call(method, path, {}, auth(own))).json?.error, 'support_session_refused', `the account holder: ${path}`);
  }
  assert.equal(all("SELECT factor FROM user_sessions WHERE jti = 'branch'")[0].factor, 'hq_support');
});

test('a Google link finishes only while the session that started it stands', async () => {
  Object.assign(env, { GOOGLE_AUTH_CLIENT_ID: 'gc', GOOGLE_AUTH_CLIENT_SECRET: 'x' });
  const old = globalThis.fetch;
  const claims = Buffer.from(JSON.stringify({ iss: 'https://accounts.google.com', aud: 'gc', sub: 'g-1', email: 'g@example.test', email_verified: true })).toString('base64url');
  const link = async (between: () => unknown) => {
    const t = await sess(1, 'magic', 'email_only');
    const s = await call('GET', 'auth/google/start?action=link', undefined, auth(t));
    const cookie = s.cookies.find((c) => c.startsWith('studioos_google_state='))!.split(';')[0]; await between();
    globalThis.fetch = (async () => Response.json({ id_token: `a.${claims}.c` })) as any;
    try { return (await call('GET', `auth/google/callback?code=c&state=${encodeURIComponent(new URL(s.to!).searchParams.get('state')!)}`, undefined, { cookie })).to; } finally { globalThis.fetch = old; }
  };
  for (const end of [() => bumpJwtMinIat(env, 1), () => db.exec("UPDATE user_sessions SET revoked_at = datetime('now')"), () => db.exec('UPDATE users SET is_active = 0 WHERE id = 1')]) {
    assert.match(String(await link(end)), /google_error=session_ended/); assert.equal(all('SELECT * FROM user_google_links').length, 0);
    db.exec('UPDATE users SET is_active = 1, jwt_min_iat = NULL WHERE id = 1');
  }
  assert.doesNotMatch(String(await link(() => {})), /google_error/); assert.equal(all('SELECT * FROM user_google_links').length, 1);
});

const HANA = { email: 'hana@example.test' };
/** One 30-second step per code, whatever the clock does while a test runs. */
const step = (n: number, s = secret) => new TOTP({ secret: Secret.fromBase32(s) }).generate({ timestamp: BASE + n * 30_000 });
const BASE = Date.UTC(2027, 0, 4, 12, 0, 5);
const at = async (n: number, fn: () => Promise<any>) => { const now = Date.now; Date.now = () => BASE + n * 30_000; try { return await fn(); } finally { Date.now = now; } };
const lastStep = () => all('SELECT last_used_step s FROM auth_totp WHERE user_id = 1')[0]?.s;
/** Was a use of the authenticator stamped since the last time this was asked? */
const stamped = () => { const at = all('SELECT last_used_at s FROM auth_totp WHERE user_id = 1')[0]?.s; db.exec('UPDATE auth_totp SET last_used_at = NULL'); return at != null; };
const passkeyOn = (id = 1) => db.prepare("INSERT INTO passkeys (user_id,credential_id,public_key,counter,name) VALUES (?,?,'k',0,'Key')").run(id, `cred-${id}`);
const passkeys = () => Number(all('SELECT count(*) n FROM passkeys WHERE user_id = 1')[0].n);

test('an authenticator code is accepted once, at whichever door it comes first', async () => {
  await enrolTotp();
  assert.equal((await at(0, () => call('POST', 'auth/login', { ...HANA, totp_code: step(0) }))).status, 200);
  assert.equal(stamped(), true, 'a sign-in is a use of the authenticator');
  const again = await at(0, () => call('POST', 'auth/login', { ...HANA, totp_code: step(0) }));
  assert.deepEqual([again.status, again.json.code], [401, 'code_already_used']); assert.match(again.json.error, /already used/);
  assert.equal((await at(0, () => call('POST', 'auth/login', { ...HANA, totp_code: step(-1) }))).status, 401, 'an earlier code is not accepted after a later one');
  assert.equal(sessions(), 1);
  // The same code at the step-up and settings doors, then the next one.
  const t = await sess(1, 'magic', 'email_only');
  assert.equal((await at(0, () => call('POST', 'auth/step-up', { totp_code: step(0) }, auth(t)))).json.code, 'code_already_used');
  assert.equal(all("SELECT last_step_up_at s FROM user_sessions WHERE factor = 'magic'")[0].s, null);
  for (const path of ['settings/totp/recovery-codes/regenerate', 'settings/totp/repair']) {
    const r = await at(0, () => call('POST', path, { totp_code: step(0) }, auth(t)));
    assert.deepEqual([r.status, r.json.error], [400, 'code_already_used'], path);
  }
  assert.equal((await at(1, () => call('POST', 'settings/totp/recovery-codes/regenerate', { totp_code: step(1) }, auth(t)))).status, 200);
  assert.equal(stamped(), false, 'nothing refused, and no new set of recovery codes, is a use (D430)');
  assert.equal((await at(2, () => call('POST', 'auth/step-up', { totp_code: step(2) }, auth(t)))).status, 200);
  assert.equal(stamped(), true, 'a step-up is a use of the authenticator');
  // A wrong code is still a wrong code, and spends nothing.
  const kept = lastStep(); const wrong = await at(3, () => call('POST', 'auth/step-up', { totp_code: step(40) }, auth(t)));
  assert.deepEqual([wrong.status, wrong.json.error, lastStep()], [401, 'Invalid authenticator code', kept]);
});

test('one code sent twice at the same moment opens one session', async () => {
  await enrolTotp(); together(/SELECT secret_ct, recovery_hashes/);
  const r = await at(0, () => Promise.all([1, 2].map(() => call('POST', 'auth/login', { ...HANA, totp_code: step(0) })))); env.DB = d1Over(db);
  assert.deepEqual(statuses(r), [200, 401]); assert.equal(sessions(), 1);
});

test('the code that confirms a new authenticator does not also sign in, and a new pairing starts afresh', async () => {
  const t = await sess(1, 'magic', 'email_only');
  assert.equal((await at(0, () => call('POST', 'settings/totp/enrol/confirm', { totp_secret: secret, totp_code: step(0) }, auth(t)))).status, 200);
  assert.equal((await at(0, () => call('POST', 'auth/login', { ...HANA, totp_code: step(0) }))).status, 401);
  assert.equal((await at(1, () => call('POST', 'auth/login', { ...HANA, totp_code: step(1) }))).status, 200);
  await enrolTotp(); assert.equal(lastStep(), null);
});

test('a session that only read an email cannot change the factors of an account that has a strong one', async () => {
  const added = 'KRSXG5CTMVRXEZLUKRSXG5CTMVRXEZLU';
  const doors: Array<[string, string, any?]> = [['GET', 'auth/passkey/register-options'], ['POST', 'auth/passkey/register-verify'], ['DELETE', 'auth/passkey/1'],
    ['POST', 'settings/totp/enrol/start'], ['POST', 'settings/totp/enrol/confirm', { totp_secret: added, totp_code: code(added) }]];
  const magic = await sess(1, 'magic', 'email_only');
  // An account with no strong factor adds its first one as before.
  assert.equal((await call('GET', 'auth/passkey/register-options', undefined, auth(magic))).status, 200);
  assert.equal((await call('POST', 'settings/totp/enrol/start', {}, auth(magic))).status, 200);
  // A passkey-only account: every door asks for the passkey.
  passkeyOn();
  for (const [m, p, b] of doors) { const r = await call(m, p, b, auth(magic)); assert.deepEqual([r.status, r.json.error], [403, 'passkey_sign_in_required'], p); assert.match(r.json.message, /passkey/); }
  assert.equal(passkeys(), 1); assert.equal(all('SELECT count(*) n FROM auth_totp')[0].n, 0);
  const strong = await sess(1, 'passkey', 'full');
  assert.equal((await call('GET', 'auth/passkey/register-options', undefined, auth(strong))).status, 200);
  db.exec("UPDATE user_sessions SET created_at = datetime('now','-20 minutes') WHERE factor = 'passkey'");
  assert.equal((await call('GET', 'auth/passkey/register-options', undefined, auth(strong))).status, 403, 'an old passkey sign-in is not a recent one');
  // An account with an authenticator: the prompt every page already answers, and then the change goes ahead.
  await enrolTotp();
  for (const [m, p] of doors.slice(0, 3)) assert.equal((await call(m, p, undefined, auth(magic))).json.code, 'step_up_required', p);
  assert.equal((await call('POST', 'auth/step-up', { totp_code: code() }, auth(magic))).status, 200);
  assert.equal((await call('GET', 'auth/passkey/register-options', undefined, auth(magic))).status, 200);
  assert.equal((await call('DELETE', 'auth/passkey/1', undefined, auth(magic))).status, 200); assert.equal(passkeys(), 0);
});

test('an account in recovery can add a factor without the one it lost; another session of it cannot', async () => {
  passkeyOn(); const magic = await sess(1, 'magic', 'email_only');
  await call('POST', 'auth/recover/email/start', HANA); const m = linkOf(/token=([^&"\s]+)&(?:amp;)?ticket=(\d+)/)!;
  const back = (await call('GET', `auth/recover/email/verify?token=${m[1]}&ticket=${m[2]}`)).json.token;
  assert.equal((await call('GET', 'auth/passkey/register-options', undefined, auth(back))).status, 200);
  assert.equal((await call('GET', 'auth/passkey/register-options', undefined, auth(magic))).status, 403);
  db.exec('UPDATE user_recovery_state SET step_up_due_at = NULL');
  assert.equal((await call('GET', 'auth/passkey/register-options', undefined, auth(back))).status, 403, 'recovery is over');
});

test('signing out everywhere ends a recovery link sent before it, and not one sent after', async () => {
  const link = async () => { mail = []; await call('POST', 'auth/recover/email/start', HANA); const m = linkOf(/token=([^&"\s]+)&(?:amp;)?ticket=(\d+)/)!; return `auth/recover/email/verify?token=${m[1]}&ticket=${m[2]}`; };
  const u = await link(); await bumpJwtMinIat(env, 1);
  const r = await call('GET', u); assert.deepEqual([r.status, r.json.error], [400, 'invalid_or_used']); assert.equal(sessions(), 0);
  db.exec("UPDATE users SET jwt_min_iat = CAST(strftime('%s','now') AS INTEGER) - 60 WHERE id = 1");
  assert.equal((await call('GET', await link())).status, 200); assert.equal(sessions(), 1);
});

test('a verification link goes to the address and never into the answer, sent or not', async () => {
  const body = { email: 'uma@example.test', name: 'Uma', role: 'founder' };
  for (const up of [true, false]) for (const [path, b] of [['auth/register', body], ['auth/register', { ...body, email: `new-${up}@example.test` }], ['auth/resend-verification', { email: body.email }]] as const) {
    mailUp = up; const r = await call('POST', path, b);
    assert.deepEqual([r.status, r.json.email_sent], [200, up], path); assert.doesNotMatch(r.text, /verify-email|token|http/i, path);
  }
  assert.equal(mail.length, 3);
});
