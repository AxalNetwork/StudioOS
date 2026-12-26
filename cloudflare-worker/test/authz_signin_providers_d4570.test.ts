// #4570 slice 32 (S1 of #4554) — six sign-in routes whose proof comes from outside: Google, Apple or a passkey, on the real Worker:
//
//   GET  /api/auth/google/start          sends the browser to Google, to sign in or (signed in) to link
//   GET  /api/auth/google/callback       Google's return
//   POST /api/auth/google/popup          the same sign-in, from Google's own window
//   GET  /api/auth/apple/start           as Google's
//   POST /api/auth/apple/callback        Apple's return
//   POST /api/auth/passkey/auth-verify   a signature from an enrolled passkey
//
// The provider's own checks are held in detail by auth_google_popup_d722 and auth_apple_6957, on the bare routers. This suite
// holds who each proof signs in, and that a refused one opens nothing. Every account, key and token here is synthetic; the
// providers are played at fetch, and any other outbound call fails the test.
//
//   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
//     --test cloudflare-worker/test/authz_signin_providers_d4570.test.ts
import test, { after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createSign, generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { SignJWT, decodeJwt, exportJWK, exportPKCS8, generateKeyPair } from 'jose';
import worker from '../src/index.ts';
import { createJWT } from '../src/auth.ts';
import { hashNonce } from '../src/services/appleIdToken.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const KEY = ['d4570', 'providers', 'fixture', 'only', 'key'].join('-'); // A fixture key; never a service credential.
const THIS_TEST = 'cloudflare-worker/test/authz_signin_providers_d4570.test.ts';
const ROUTES = ['GET /api/auth/google/start', 'GET /api/auth/google/callback', 'POST /api/auth/google/popup', 'GET /api/auth/apple/start', 'POST /api/auth/apple/callback', 'POST /api/auth/passkey/auth-verify'];
const HOLDER = 1, OTHER = 2, OFF = 3, UNPROVEN = 4;
const ORIGIN = 'https://axal.vc', GOOGLE = 'google-client', APPLE = 'vc.example.signin';
const NOW = Date.parse('2026-11-16T12:00:00.000Z'), SEC = NOW / 1000;
const LATER = '2199-01-01T00:00:00.000Z', PAST = '2020-01-01T00:00:00.000Z';
const POPUP_STATE = 'p'.repeat(43);
const rsa = await generateKeyPair('RS256', { extractable: true }), stranger = await generateKeyPair('RS256', { extractable: true });
const JWK = { ...(await exportJWK(rsa.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
const P8 = await exportPKCS8((await generateKeyPair('ES256', { extractable: true })).privateKey);
mock.timers.enable({ apis: ['Date'], now: NOW }); // A fixed clock: the routes and the tokens read the same one.

let db: any, env: any, answer = '', exchanges = 0;
const pending: Promise<unknown>[] = [], stray: string[] = [];
const ctx: any = { waitUntil(p: Promise<unknown>) { pending.push(p); }, passThroughOnException() {} };
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any) => {
  const url = String(input?.url ?? input);
  if (url === 'https://oauth2.googleapis.com/token' || url === 'https://appleid.apple.com/auth/token') { exchanges++; return Response.json({ id_token: answer }); }
  if (url === 'https://www.googleapis.com/oauth2/v3/certs' || url === 'https://appleid.apple.com/auth/keys') return Response.json({ keys: [JWK] });
  stray.push(url); throw new Error('no outbound call here');
}) as typeof fetch;
after(() => { globalThis.fetch = realFetch; mock.timers.reset(); removeMigratedDatabases(); });

async function call(method: string, path: string, { body, form, headers = {}, kv = memKV() }: { body?: unknown; form?: Record<string, string>; headers?: Record<string, string>; kv?: any } = {}) {
  const res = await worker.fetch(new Request(`${ORIGIN}/api/auth/${path}`, {
    method, redirect: 'manual', body: form ? new URLSearchParams(form).toString() : body === undefined ? undefined : JSON.stringify(body),
    headers: { host: 'axal.vc', 'CF-Connecting-IP': '203.0.113.32', ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
  }), { ...env, RATE_LIMITS: kv }, ctx);
  await Promise.all(pending.splice(0));
  const text = await res.text();
  let json: any = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
  const cookies = res.headers.getSetCookie();
  return { status: res.status, text, json, cookies, to: res.headers.get('location') ?? '', session: cookies.find((c) => /^studioos_auth=[^;]/.test(c))?.split(/[=;]/)[1] };
}
const all = (sql: string, ...args: any[]) => db.prepare(sql).all(...args) as any[];
const state = () => JSON.stringify([all('SELECT id, email, role, is_active, email_verified FROM users ORDER BY id'), all('SELECT user_id, google_sub FROM user_google_links ORDER BY user_id'), all('SELECT user_id, apple_sub FROM user_apple_links ORDER BY user_id'), all('SELECT user_id, factor, revoked_at FROM user_sessions ORDER BY id')]);
const lastSession = () => all('SELECT user_id, factor, assurance_level, step_up_due_at FROM user_sessions ORDER BY id DESC LIMIT 1')[0];
const signed = (claims: Record<string, unknown>, key = rsa.privateKey) => new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k1' }).sign(key);
const google = (over: Record<string, unknown> = {}, key?: any) => signed({ iss: 'https://accounts.google.com', aud: GOOGLE, sub: 'g-new', email: 'new@gmail.com', email_verified: true, iat: SEC - 5, exp: SEC + 3000, ...over }, key);
const apple = (over: Record<string, unknown> = {}, key?: any) => signed({ iss: 'https://appleid.apple.com', aud: APPLE, sub: 'a-new', email: 'new@icloud.com', email_verified: 'true', iat: SEC - 5, exp: SEC + 500, ...over }, key);
async function bearer(id: number, email: string, role: string) {
  const jti = `jti-${id}`; db.prepare("INSERT INTO user_sessions (user_id, jti, factor) VALUES (?, ?, 'magic')").run(id, jti);
  return createJWT(env, id, email, role, undefined, jti);
}

type Provider = 'google' | 'apple';
/** What the browser holds after /start: the provider's URL, and the one cookie that names this attempt. */
async function start(p: Provider, query = '', token?: string) {
  const res = await call('GET', `${p}/start${query}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
  const set = res.cookies.find((c) => c.startsWith(`studioos_${p}_state=`));
  return { res, set, cookie: set?.split(';')[0] ?? '', state: res.to ? new URL(res.to).searchParams.get('state') ?? '' : '' };
}
/** The provider sends the browser back with `claims`. */
async function comeBack(p: Provider, s: { cookie: string; state: string }, claims: Record<string, unknown> = {}, { posted, headers = {}, extra = {} }: { posted?: string; headers?: Record<string, string>; extra?: Record<string, string> } = {}) {
  answer = await (p === 'google' ? google(claims) : apple(claims));
  const h = { ...(s.cookie ? { cookie: s.cookie } : {}), ...headers };
  if (p === 'google') return call('GET', `google/callback?${new URLSearchParams({ code: 'c1', state: s.state, ...extra })}`, { headers: h });
  const nonce = await hashNonce(s.cookie.split('=')[1] ?? '');
  return call('POST', 'apple/callback', { form: { code: 'c1', state: s.state, id_token: posted ?? await apple({ nonce, ...claims }), ...extra }, headers: { origin: 'https://appleid.apple.com', ...h } });
}
const popup = async (claims: Record<string, unknown> = {}, body: Record<string, unknown> = {}, headers: Record<string, string> = {}, kv?: any, key?: any) => {
  answer = await google(claims, key);
  return call('POST', 'google/popup', { body: { code: 'c1', state: POPUP_STATE, ...body }, headers: { origin: ORIGIN, 'x-requested-with': 'XmlHttpRequest', cookie: `studioos_google_popup=${POPUP_STATE}`, ...headers }, kv });
};

/** An enrolled passkey, and the signature its authenticator gives. */
function enrol(userId: number, id: string) {
  const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' }), jwk = pair.publicKey.export({ format: 'jwk' });
  const cose = Buffer.concat([Buffer.from('a5010203262001215820', 'hex'), Buffer.from(jwk.x!, 'base64url'), Buffer.from('225820', 'hex'), Buffer.from(jwk.y!, 'base64url')]);
  db.prepare('INSERT INTO passkeys (user_id, credential_id, public_key, counter) VALUES (?, ?, ?, 5)').run(userId, id, cose.toString('base64url'));
  return pair.privateKey;
}
const challenge = (value: string, userId: number | null = null, kind = 'authentication', until = LATER) => {
  const text = Buffer.from(value.padEnd(32, '.')).toString('base64url');
  db.prepare('INSERT INTO webauthn_challenges (challenge, user_id, kind, expires_at) VALUES (?, ?, ?, ?)').run(text, userId, kind, until);
  return text;
};
function assertion(id: string, key: any, value: string, { origin = ORIGIN, rp = 'axal.vc', counter = 6, type = 'webauthn.get' } = {}, extra: Record<string, unknown> = {}) {
  const client = Buffer.from(JSON.stringify({ type, challenge: value, origin }));
  const count = Buffer.alloc(4); count.writeUInt32BE(counter);
  const data = Buffer.concat([createHash('sha256').update(rp).digest(), Buffer.from([0x05]), count]);
  const signature = createSign('SHA256').update(Buffer.concat([data, createHash('sha256').update(client).digest()])).sign(key);
  return { ...extra, response: { id, rawId: id, type: 'public-key', clientExtensionResults: {}, response: { clientDataJSON: client.toString('base64url'), authenticatorData: data.toString('base64url'), signature: signature.toString('base64url') } } };
}
const verify = (body: unknown, headers: Record<string, string> = {}) => call('POST', 'passkey/auth-verify', { body, headers });

beforeEach(() => {
  db?.close(); exchanges = 0; stray.length = 0;
  db = migratedDatabase();
  const user = db.prepare('INSERT INTO users (id, uid, name, email, role, is_active, email_verified) VALUES (?, ?, ?, ?, ?, ?, ?)');
  user.run(HOLDER, 'u-1', 'Hana Holder', 'hana@gmail.com', 'founder', 1, 1);
  user.run(OTHER, 'u-2', 'Otto Other', 'otto@icloud.com', 'investor', 1, 1);
  user.run(OFF, 'u-3', 'Ola Off', 'ola@gmail.com', 'founder', 0, 1);
  user.run(UNPROVEN, 'u-4', 'Uma New', 'uma@gmail.com', 'exploring', 1, 0);
  env = { DB: d1Over(db), JWT_SECRET: KEY, SCORING_HMAC_SECRET: `${KEY}-scoring`, ENVIRONMENT: 'production', TOKENS: memKV(), APP_URL: ORIGIN, PUBLIC_BASE_URL: ORIGIN,
    GOOGLE_AUTH_CLIENT_ID: GOOGLE, GOOGLE_AUTH_CLIENT_SECRET: 'stub', GOOGLE_SIGNIN_POPUP: 'on',
    APPLE_SIGNIN_SERVICES_ID: APPLE, APPLE_SIGNIN_TEAM_ID: 'TEAM', APPLE_SIGNIN_KEY_ID: 'KEYID', APPLE_SIGNIN_PRIVATE_KEY: P8 };
});
const PROVIDERS: Provider[] = ['google', 'apple'];
const linkTo = (p: Provider, id: number, sub: string) => db.prepare(`INSERT INTO user_${p}_links (user_id, ${p}_sub) VALUES (?, ?)`).run(id, sub);

test('the ledger names the six routes, each reviewed against this suite', () => {
  const ledger = JSON.parse(readFileSync('scripts/baselines/auth-inventory/%2Fapi%2Fauth.json', 'utf8'));
  for (const key of ROUTES) {
    assert.ok(ledger[key], `${key} is in the ledger`);
    assert.equal(ledger[key].state, 'verified', key); assert.equal(ledger[key].test, THIS_TEST, key);
    assert.ok(ledger[key].note.length > 40, `${key} says why`);
  }
});

test('a start changes nothing; linking needs a session, and is for that session’s own account', async () => {
  const token = await bearer(HOLDER, 'hana@gmail.com', 'founder');
  const before = state();
  for (const p of PROVIDERS) {
    const open = await start(p, '?redirect=//elsewhere.test&lane=admin');
    assert.equal(open.res.status, 302); assert.equal(new URL(open.res.to).origin, p === 'google' ? 'https://accounts.google.com' : 'https://appleid.apple.com');
    assert.match(open.set!, /HttpOnly; Secure/); assert.equal(open.res.session, undefined);
    const inside = (s: string) => JSON.parse(Buffer.from(s.split('.')[0], 'base64url').toString());
    assert.deepEqual([inside(open.state).redirect, inside(open.state).lane, inside(open.state).uid], ['/dashboard', undefined, undefined], p);
    const no = await start(p, `?action=link&uid=${HOLDER}`);
    assert.deepEqual([no.res.status, no.set, no.res.to], [401, undefined, ''], p);
    assert.equal(inside((await start(p, `?action=link&uid=${OTHER}`, token)).state).uid, HOLDER, p);
  }
  assert.equal(state(), before); assert.equal(exchanges, 0);
});

test('a return counts only in the browser that started it, unaltered and within ten minutes', async () => {
  linkTo('google', HOLDER, 'g-hana'); linkTo('apple', HOLDER, 'a-hana');
  const before = state();
  for (const p of PROVIDERS) {
    const mine = await start(p), theirs = await start(p), other = await start(p === 'google' ? 'apple' : 'google');
    const name = `studioos_${p}_state=`, [body, sig] = mine.state.split('.');
    const altered = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString()), action: 'link', uid: OTHER })).toString('base64url');
    const cases: Record<string, { cookie: string; state: string }> = {
      'no cookie': { cookie: '', state: mine.state }, 'another attempt’s cookie': { cookie: theirs.cookie, state: mine.state }, 'an altered state': { cookie: mine.cookie, state: `${altered}.${sig}` },
      'no state': { cookie: mine.cookie, state: '' }, 'the other provider’s state': { cookie: `${name}${other.cookie.split('=')[1]}`, state: other.state },
    };
    for (const [why, s] of Object.entries(cases)) {
      const no = await comeBack(p, s, { sub: `${p[0]}-hana` });
      assert.match(no.to, /^https:\/\/axal\.vc\/(login|account\/security)\?/, why); assert.match(no.to, /_error=(bad_state|missing_code)/, `${p}: ${why}`); assert.equal(no.session, undefined, why);
    }
    mock.timers.setTime(NOW + 601e3);
    try { assert.match((await comeBack(p, mine, { sub: `${p[0]}-hana` })).to, /_error=bad_state/, `${p}: too late`); } finally { mock.timers.setTime(NOW); }
  }
  assert.equal(exchanges, 0, 'no code was spent'); assert.equal(state(), before);
});

test('a linked identity signs in its own account and no other, whatever else the request or the token names', async () => {
  linkTo('google', HOLDER, 'g-hana'); linkTo('apple', HOLDER, 'a-hana');
  const extra = { user_id: String(OTHER), email: 'otto@icloud.com', role: 'admin' };
  const claims = (p: string) => ({ sub: `${p}-hana`, email: 'otto@icloud.com', hd: 'icloud.com' });
  for (const p of PROVIDERS) {
    const old = await bearer(OTHER, 'otto@icloud.com', 'investor');
    const s = await start(p), yes = await comeBack(p, s, claims(p[0]), { extra, headers: { authorization: `Bearer ${old}` } });
    assert.match(yes.to, /^https:\/\/axal\.vc\/dashboard\?/); assert.equal(decodeJwt(yes.session!).user_id, HOLDER, p);
    assert.deepEqual({ ...lastSession() }, { user_id: HOLDER, factor: p, assurance_level: null, step_up_due_at: null }, 'one factor, not full assurance');
    assert.ok(all('SELECT revoked_at FROM user_sessions WHERE jti = ?', `jti-${OTHER}`)[0].revoked_at, 'the other person’s session ends');
    assert.ok(yes.cookies.some((c) => c.startsWith(`studioos_${p}_state=;`) && /Domain=\.axal\.vc/i.test(c) && /Max-Age=0/.test(c)), 'the attempt is spent');
    db.prepare('DELETE FROM user_sessions').run();
  }
  const pop = await popup(claims('g'), extra);
  assert.deepEqual([pop.status, pop.json.user.id, pop.json.user.role, decodeJwt(pop.json.token).user_id], [200, HOLDER, 'founder', HOLDER]);
  assert.deepEqual({ ...lastSession() }, { user_id: HOLDER, factor: 'google', assurance_level: null, step_up_due_at: null });
});

test('an address alone opens an account only when it is proven on both sides, and never an inactive one', async () => {
  linkTo('google', OFF, 'g-off'); linkTo('apple', OFF, 'a-off');
  db.prepare("INSERT INTO users (id, uid, name, email, role, is_active, email_verified) VALUES (5, 'u-5', 'Wes Work', 'wes@work.example', 'partner', 1, 1), (6, 'u-6', 'Una Cloud', 'una@icloud.com', 'exploring', 1, 0), (7, 'u-7', 'Osk Off', 'osk@icloud.com', 'founder', 0, 1)").run();
  const before = state();
  const refused: [Provider, Record<string, unknown>, string][] = [
    ['google', { email: 'uma@gmail.com' }, 'link_blocked_unverified'], ['apple', { email: 'una@icloud.com' }, 'link_blocked_unverified'],
    ['google', { email: 'wes@work.example' }, 'link_requires_email_proof'], ['apple', { email: 'wes@work.example' }, 'link_requires_email_proof'],
    ['google', { email: 'nobody@work.example' }, 'link_requires_email_proof'], ['apple', { email: 'nobody@work.example' }, 'link_requires_email_proof'],
    ['google', { email: 'ola@gmail.com' }, 'account_inactive'], ['apple', { email: 'osk@icloud.com' }, 'account_inactive'],
    ['google', { sub: 'g-off' }, 'account_inactive'], ['apple', { sub: 'a-off' }, 'account_inactive'],
    ['google', { email: 'hana@gmail.com', email_verified: false }, 'email_unverified_at_google'], ['apple', { email: 'otto@icloud.com', email_verified: 'false' }, 'email_unverified'],
  ];
  for (const [p, claims, code] of refused) {
    const no = await comeBack(p, await start(p), claims);
    assert.equal(new URL(no.to).searchParams.get(`${p}_error`), code, JSON.stringify(claims)); assert.equal(no.session, undefined);
    if (p === 'google') { const w = await popup(claims); assert.deepEqual([w.json.code, w.session, w.json.token], [code, undefined, undefined]); }
  }
  assert.equal(state(), before, 'a refusal links nothing, creates nothing and opens nothing');
});

test('a proven address is linked to its own account; a new one becomes an exploring member, never a role', async () => {
  const linked = await comeBack('google', await start('google'), { email: 'HANA@gmail.com' });
  assert.equal(decodeJwt(linked.session!).user_id, HOLDER); assert.deepEqual(all('SELECT user_id, google_sub FROM user_google_links').map((r) => [r.user_id, r.google_sub]), [[HOLDER, 'g-new']]);
  const a = await comeBack('apple', await start('apple'), { email: 'otto@icloud.com' });
  assert.equal(decodeJwt(a.session!).user_id, OTHER);
  const fresh: [string, () => Promise<any>][] = [
    ['one@gmail.com', async () => comeBack('google', await start('google', '?lane=partner&role=admin'), { sub: 'g-1', email: 'one@gmail.com', role: 'admin' }, { extra: { role: 'admin' } })],
    ['two@icloud.com', async () => comeBack('apple', await start('apple', '?lane=partner&role=admin'), { sub: 'a-2', email: 'two@icloud.com', role: 'admin' }, { extra: { role: 'admin' } })],
    ['three@gmail.com', () => popup({ sub: 'g-3', email: 'three@gmail.com', role: 'admin' }, { lane: 'partner', role: 'admin' })],
  ];
  for (const [email, go] of fresh) {
    const res = await go(); assert.ok(res.session, `${email} ${res.to}${res.text}`);
    const [u] = all('SELECT id, role FROM users WHERE email = ?', email); assert.equal(u.role, 'exploring', email);
    assert.deepEqual([decodeJwt(res.session).user_id, decodeJwt(res.session).role], [u.id, 'exploring']);
  }
});

test('a link binds the provider to the account that asked, opens no session, and never takes another account’s', async () => {
  const hana = await bearer(HOLDER, 'hana@gmail.com', 'founder'), uma = await bearer(UNPROVEN, 'uma@gmail.com', 'exploring');
  for (const p of PROVIDERS) {
    linkTo(p, OTHER, `${p[0]}-otto`);
    const before = state(), sub = `${p[0]}-hana`;
    const say = (r: any) => new URL(r.to).searchParams.get(`${p}_error`);
    assert.equal(say(await comeBack(p, await start(p, '?action=link', hana), { sub: `${p[0]}-otto` })), 'sub_owned_by_other');
    assert.equal(say(await comeBack(p, await start(p, '?action=link', uma), { sub })), 'caller_email_unverified');
    assert.equal(state(), before);
    const yes = await comeBack(p, await start(p, '?action=link&redirect=/account/security', hana), { sub, email: 'otto@icloud.com' }, { extra: { uid: String(OTHER) } });
    assert.match(yes.to, /\/account\/security\?(google|apple)_linked=1$/); assert.equal(yes.session, undefined, 'no session is opened');
    assert.deepEqual(all(`SELECT user_id, ${p}_sub AS sub FROM user_${p}_links ORDER BY user_id`).map((r) => [r.user_id, r.sub]), [[HOLDER, sub], [OTHER, `${p[0]}-otto`]]);
    assert.equal(say(await comeBack(p, await start(p, '?action=link', hana), { sub: `${p[0]}-second` })), 'already_linked');
  }
  assert.equal(all('SELECT id FROM user_sessions').length, 2);
});

test('an account closed while its person was at Apple is not linked', async () => {
  const s = await start('apple', '?action=link', await bearer(HOLDER, 'hana@gmail.com', 'founder'));
  db.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(HOLDER);
  const before = state(), no = await comeBack('apple', s, { sub: 'a-hana' });
  assert.equal(new URL(no.to).searchParams.get('apple_error'), 'account_inactive'); assert.equal(no.session, undefined);
  assert.equal(state(), before, 'nothing is linked');
});

test('a token meant for someone else, or signed by someone else, signs nobody in', async () => {
  linkTo('google', HOLDER, 'g-hana'); linkTo('apple', HOLDER, 'a-hana');
  const before = state();
  for (const bad of [{ aud: 'another-client' }, { iss: 'https://issuer.test' }, { sub: '' }]) {
    const claims = { sub: 'g-hana', ...bad };
    assert.match((await comeBack('google', await start('google'), claims)).to, /google_error=exchange_failed/, JSON.stringify(bad));
    assert.equal((await popup(claims)).json.code, 'token_invalid', JSON.stringify(bad));
  }
  assert.equal((await popup({ sub: 'g-hana' }, {}, {}, undefined, stranger.privateKey)).json.code, 'token_invalid');
  assert.equal((await popup({ sub: 'g-hana', iat: SEC - 9000, exp: SEC - 6000 })).json.code, 'token_invalid');
  const s = await start('apple'), nonce = await hashNonce(s.cookie.split('=')[1]);
  const posts = { 'another key': await apple({ nonce, sub: 'a-hana' }, stranger.privateKey), 'another app': await apple({ nonce, sub: 'a-hana', aud: 'x' }), 'another attempt': await apple({ nonce: 'x', sub: 'a-hana' }), 'another person': await apple({ nonce, sub: 'a-else' }) };
  for (const [why, posted] of Object.entries(posts)) assert.match((await comeBack('apple', s, { sub: 'a-hana' }, { posted })).to, /apple_error=token_invalid/, why);
  assert.match((await comeBack('apple', s, { sub: 'a-hana', nonce: 'x' }, { posted: await apple({ nonce, sub: 'a-hana' }) })).to, /apple_error=token_invalid/, 'the exchanged token names another attempt');
  assert.equal(state(), before);
});

test('the window signs in only from this site’s own page, for the attempt and the address that page named', async () => {
  linkTo('google', HOLDER, 'g-hana'); const before = state(), me = { sub: 'g-hana', email: 'hana@gmail.com' };
  const cases: [string, Record<string, unknown>, Record<string, string>, number, string][] = [
    ['another site', {}, { origin: 'https://elsewhere.test' }, 403, 'bad_origin'], ['cross-site', {}, { 'sec-fetch-site': 'cross-site' }, 403, 'bad_origin'], ['no script header', {}, { 'x-requested-with': '' }, 403, 'bad_origin'],
    ['another attempt', {}, { cookie: `studioos_google_popup=${'q'.repeat(43)}` }, 403, 'bad_state'], ['no attempt', {}, { cookie: 'a=b' }, 403, 'bad_state'], ['a malformed attempt', { state: 'x' }, { cookie: 'studioos_google_popup=x' }, 400, 'bad_request'],
  ];
  for (const [why, body, headers, status, code] of cases) { const no = await popup(me, body, headers); assert.deepEqual([no.status, no.json.code, no.session], [status, code, undefined], why); }
  assert.equal(exchanges, 0, 'refused before Google is asked');
  assert.deepEqual([(await popup(me, { expected_email: 'otto@icloud.com' })).json.code, state()], ['different_account', before]);
  env.GOOGLE_SIGNIN_POPUP = 'off'; assert.equal((await popup(me)).json.code, 'popup_off'); assert.equal(state(), before);
});

test('a passkey signs in the account it is enrolled on, with its own key, once per challenge', async () => {
  const hana = enrol(HOLDER, 'cred-hana'), otto = enrol(OTHER, 'cred-otto'), off = enrol(OFF, 'cred-off');
  const before = state();
  const bad: [string, any, number][] = [
    ['another person’s key', assertion('cred-hana', otto, challenge('c1')), 401], ['an unknown passkey', assertion('cred-none', hana, challenge('c2')), 401],
    ['a challenge for another account', assertion('cred-otto', otto, challenge('c3', HOLDER)), 401], ['an enrolment challenge', assertion('cred-hana', hana, challenge('c4', null, 'registration')), 400],
    ['an expired challenge', assertion('cred-hana', hana, challenge('c5', null, 'authentication', PAST)), 400], ['a challenge we never gave', assertion('cred-hana', hana, Buffer.from('made up').toString('base64url')), 400],
    ['another site', assertion('cred-hana', hana, challenge('c6'), { origin: 'https://elsewhere.test' }), 401], ['another relying party', assertion('cred-hana', hana, challenge('c7'), { rp: 'elsewhere.test' }), 401],
    ['a copied passkey', assertion('cred-hana', hana, challenge('c8'), { counter: 4 }), 401], ['an inactive account', assertion('cred-off', off, challenge('c9')), 403], ['nothing', {}, 400],
  ];
  for (const [why, body, status] of bad) { const no = await verify(body); assert.deepEqual([no.status, no.session], [status, undefined], `${why}: ${no.text}`); assert.ok(!/@/.test(no.text), why); }
  assert.equal(state(), before);
  const old = await bearer(OTHER, 'otto@icloud.com', 'investor');
  const body = assertion('cred-hana', hana, challenge('d1'), {}, { user_id: OTHER, email: 'otto@icloud.com', role: 'admin' });
  const both = await Promise.all([verify(body, { authorization: `Bearer ${old}` }), verify(body, { authorization: `Bearer ${old}` })]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 400], 'one signature opens one session');
  const yes = both.find((r) => r.status === 200)!;
  assert.deepEqual([yes.json.user.id, yes.json.user.role, decodeJwt(yes.json.token).user_id], [HOLDER, 'founder', HOLDER]);
  assert.deepEqual({ ...lastSession() }, { user_id: HOLDER, factor: 'passkey', assurance_level: 'full', step_up_due_at: null });
  assert.ok(all('SELECT revoked_at FROM user_sessions WHERE jti = ?', `jti-${OTHER}`)[0].revoked_at, 'the other person’s session ends');
  assert.equal(all("SELECT counter FROM passkeys WHERE credential_id = 'cred-hana'")[0].counter, 6);
});

test('the two routes that spend a provider’s code stop at sixty a minute per network', async () => {
  for (const [path, opts] of [['google/popup', { body: {} }], ['apple/callback', { form: { state: 'x' } }]] as const) {
    const kv = memKV(); let last = 0;
    for (let i = 0; i < 60; i++) last = (await call('POST', path, { ...opts, kv })).status;
    assert.notEqual(last, 429, path); assert.equal((await call('POST', path, { ...opts, kv })).status, 429, path);
  }
  assert.deepEqual(stray, []);
});
