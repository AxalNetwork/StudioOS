/**
 * D11319 (#11319): a deck-link signup confirms its email address before it is signed in, and the first proof of an
 * address starts the account clean.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/deck_share_email_proof_11319.test.ts
 *
 * The real routers over the full schema on node:sqlite. Every account, deck and address is synthetic.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';

import auth from '../src/routes/auth.ts';
import passkey from '../src/routes/auth_passkey.ts';
import deckShare from '../src/routes/deck_share_actions.ts';
import invitations from '../src/routes/branch_invitations.ts';
import { createJWT, requireAuth, sessionStanding } from '../src/auth.ts';
import { clearBeforeFirstEmailProof } from '../src/services/firstEmailProof.ts';
import { rpID, expectedOrigins } from '../src/util/webauthn.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';

const SECRET = 'unit-test-jwt-secret-11319-0123456789abcdef';
const EMAIL = 'deck.viewer.11319@example.test';
const DECK = 5;
const NOW = Date.UTC(2027, 0, 15, 12, 0, 0);
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const b64u = (b: Uint8Array | string) => Buffer.from(b as any).toString('base64url');

function fixture(t: any) {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  loadSchema(db);
  const m = new Map<string, string>();
  const kv = { get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => { m.set(k, v); }, delete: async (k: string) => { m.delete(k); } };
  const sent: any[] = [];
  const env = { JWT_SECRET: SECRET, ENVIRONMENT: 'development', APP_URL: 'https://app.example.test', DB: d1Over(db), RATE_LIMITS: kv, TOKENS: kv,
    USE_CF_QUEUE: 'true', JOB_QUEUE: { send: async (b: any) => { sent.push(b); } } } as any;
  return { db, env, sent };
}
type F = ReturnType<typeof fixture>;

function addUser(f: F, over: Record<string, unknown> = {}): number {
  const u = { email: EMAIL, name: 'Sam Example', role: 'exploring', email_verified: 0, is_active: 1, ...over };
  return Number(f.db.prepare('INSERT INTO users (email, name, role, email_verified, is_active) VALUES (?, ?, ?, ?, ?) RETURNING id')
    .get(u.email, u.name, u.role, u.email_verified, u.is_active)!.id);
}
/** One of everything the first proof clears. */
function addCredentials(f: F, id: number) {
  f.db.prepare("INSERT INTO passkeys (user_id, credential_id, public_key) VALUES (?, ?, 'x')").run(id, `cred-${id}`);
  f.db.prepare("INSERT INTO auth_totp (user_id, secret_ct) VALUES (?, 'x')").run(id);
  f.db.prepare("INSERT INTO auth_sms (user_id, phone_ct, phone_last4, phone_country) VALUES (?, 'x', '0000', 'US')").run(id);
  f.db.prepare("INSERT INTO auth_trusted_contacts (user_id, contact_email) VALUES (?, 'contact@example.test')").run(id);
  f.db.prepare("INSERT INTO user_sessions (user_id, jti, factor) VALUES (?, ?, 'magic')").run(id, `old-${id}`);
  f.db.prepare("UPDATE users SET totp_recovery_codes = '[\"x\"]', tfa_methods = '[\"totp\"]' WHERE id = ?").run(id);
  f.db.prepare("INSERT INTO email_change_requests (user_id, old_email, new_email, confirm_token_hash, revoke_token_hash, confirm_expires_at, revoke_expires_at) VALUES (?, 'a@example.test', 'b@example.test', ?, ?, '2999-01-01', '2999-01-01')").run(id, sha(`c${id}`), sha(`r${id}`));
  f.db.prepare("INSERT INTO user_google_links (user_id, google_sub) VALUES (?, ?)").run(id, `g-${id}`);
  f.db.prepare("INSERT INTO user_apple_links (user_id, apple_sub) VALUES (?, ?)").run(id, `a-${id}`);
  f.db.prepare("UPDATE users SET linkedin_sub = 'x', linkedin_email = 'x', linkedin_name = 'x', linkedin_connected_at = 'x' WHERE id = ?").run(id);
  f.db.prepare("INSERT INTO user_profile_ext (user_id, linkedin_picture_url) VALUES (?, 'x')").run(id);
  f.db.prepare("INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (?, ?, 'x', 'x')").run(id, `https://push.example.test/${id}`);
  f.db.prepare('INSERT INTO calendar_feed_tokens (user_id, token_sha256) VALUES (?, ?)').run(id, sha(`f${id}`));
  for (const t of ['google_oauth_tokens', 'microsoft_oauth_tokens', 'google_sheets_oauth_tokens']) f.db.prepare(`INSERT INTO ${t} (user_id, refresh_token) VALUES (?, 'x')`).run(id);
  f.db.prepare("INSERT INTO mail_accounts (uid, user_id, provider, address, credentials) VALUES (?, ?, 'imap', 'm@example.test', 'x')").run(`mail-${id}`, id);
  f.db.prepare("INSERT INTO linkedin_connections (user_id, linkedin_sub, token_enc) VALUES (?, ?, 'x')").run(id, `li-${id}`);
  f.db.prepare("INSERT INTO integrations (uid, user_id, provider_key, status, auth_type, credentials_enc) VALUES (?, ?, 'slack', 'active', 'oauth2', 'x')").run(`int-${id}`, id);
}
function held(f: F, id: number) {
  const n = (sql: string) => Number((f.db.prepare(sql).get(id) as any).n);
  return {
    passkeys: n('SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ?'), totp: n('SELECT COUNT(*) AS n FROM auth_totp WHERE user_id = ?'),
    sms: n('SELECT COUNT(*) AS n FROM auth_sms WHERE user_id = ?'), contacts: n('SELECT COUNT(*) AS n FROM auth_trusted_contacts WHERE user_id = ?'),
    oldSessions: n("SELECT COUNT(*) AS n FROM user_sessions WHERE user_id = ? AND jti LIKE 'old-%' AND revoked_at IS NULL"),
    recovery: n("SELECT COUNT(*) AS n FROM users WHERE id = ? AND (totp_recovery_codes IS NOT NULL OR tfa_methods <> '[]')"),
    emailChange: n('SELECT COUNT(*) AS n FROM email_change_requests WHERE user_id = ? AND revoked_at IS NULL'),
    push: n('SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?'), feeds: n('SELECT COUNT(*) AS n FROM calendar_feed_tokens WHERE user_id = ?'),
    google: n('SELECT COUNT(*) AS n FROM google_oauth_tokens WHERE user_id = ?'), microsoft: n('SELECT COUNT(*) AS n FROM microsoft_oauth_tokens WHERE user_id = ?'),
    sheets: n('SELECT COUNT(*) AS n FROM google_sheets_oauth_tokens WHERE user_id = ?'),
    mail: n("SELECT COUNT(*) AS n FROM mail_accounts WHERE user_id = ? AND (status <> 'revoked' OR credentials IS NOT NULL)"),
    googleLink: n('SELECT COUNT(*) AS n FROM user_google_links WHERE user_id = ?'), appleLink: n('SELECT COUNT(*) AS n FROM user_apple_links WHERE user_id = ?'),
    linkedinName: n('SELECT COUNT(*) AS n FROM users WHERE id = ? AND COALESCE(linkedin_sub, linkedin_email, linkedin_name, linkedin_connected_at) IS NOT NULL'),
    linkedinPicture: n('SELECT COUNT(*) AS n FROM user_profile_ext WHERE user_id = ? AND linkedin_picture_url IS NOT NULL'),
    linkedin: n("SELECT COUNT(*) AS n FROM linkedin_connections WHERE user_id = ? AND (status <> 'revoked' OR token_enc IS NOT NULL)"),
    integrations: n("SELECT COUNT(*) AS n FROM integrations WHERE user_id = ? AND (status = 'active' OR credentials_enc IS NOT NULL)"),
  };
}
const KINDS = ['passkeys', 'totp', 'sms', 'contacts', 'oldSessions', 'recovery', 'emailChange', 'push', 'feeds', 'google', 'microsoft', 'sheets', 'mail', 'linkedin', 'integrations', 'googleLink', 'appleLink', 'linkedinName', 'linkedinPicture'];
const NONE = Object.fromEntries(KINDS.map((k) => [k, 0]));
const ALL = Object.fromEntries(KINDS.map((k) => [k, 1]));
const verified = (f: F, id: number) => Number((f.db.prepare('SELECT email_verified FROM users WHERE id = ?').get(id) as any).email_verified);

async function opens(env: any, headers: Record<string, string>): Promise<number | null> {
  const a = new Hono();
  a.get('/me', async (c) => c.json({ id: (await requireAuth(c as any)).id }));
  a.onError((_e, c) => c.json({}, 401));
  const r = await a.request('/me', { headers }, env);
  return r.status === 200 ? Number(((await r.json()) as any).id) : null;
}
const cookiesOf = (res: Response) => res.headers.getSetCookie().map((x) => x.split(';')[0]).join('; ');

async function shareLink(f: F): Promise<string> {
  f.db.prepare("INSERT INTO projects (id, name) VALUES (1, 'Testventure Labs')").run();
  f.db.prepare("INSERT INTO pitch_decks (id, project_id, title, slides) VALUES (?, 1, 'Seed deck', '[]')").run(DECK);
  const body = b64u(JSON.stringify({ k: `deck:${DECK}:v1`, exp: Math.floor(NOW / 1000) + 3600 }));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const token = `${body}.${b64u(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body))))}`;
  f.db.prepare("INSERT INTO pitch_deck_share_tokens (deck_id, token_hash, expires_at, view_limit, view_count) VALUES (?, ?, '2999-01-01 00:00:00', 2147483647, 0)").run(DECK, sha(token));
  return token;
}
const signup = (f: F, token: string, body: Record<string, unknown> = {}) => deckShare.request(`/share/${token}/signup`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: EMAIL, name: 'Sam Example', role: 'partner', ...body }),
}, f.env);
function magicToken(f: F, email = EMAIL, token = 'magic-token-11319') {
  f.db.prepare("INSERT INTO magic_link_tokens (token_hash, email, expires_at) VALUES (?, ?, '2999-01-01 00:00:00')").run(sha(token), email);
  return auth.request(`/magic/verify?token=${token}`, {}, f.env);
}

test('a deck-link signup starts in Exploring with the lane as the suggested role, and answers without a session', async (t) => {
  const f = fixture(t);
  const token = await shareLink(f);
  const res = await signup(f, token);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, requires_verification: true, email: EMAIL, name: 'Sam Example' });
  assert.deepEqual(res.headers.getSetCookie(), [], 'the signup set a cookie');
  const u = f.db.prepare('SELECT id, role, email_verified FROM users WHERE email = ?').get(EMAIL) as any;
  assert.deepEqual([u.role, u.email_verified], ['exploring', 0]);
  assert.equal((f.db.prepare('SELECT suggested_role FROM user_role_review WHERE user_id = ?').get(u.id) as any).suggested_role, 'partner');
  assert.equal((f.db.prepare('SELECT flow FROM onboarding_progress WHERE user_id = ?').get(u.id) as any).flow, 'licence');
  assert.equal((f.db.prepare('SELECT COUNT(*) AS n FROM user_sessions').get() as any).n, 0);
  assert.equal((f.db.prepare("SELECT COUNT(*) AS n FROM deck_share_conversions WHERE user_id = ? AND type = 'signup'").get(u.id) as any).n, 1);
});

test('the emailed link signs that account in, and the deck then knows who is viewing', async (t) => {
  const f = fixture(t);
  const token = await shareLink(f);
  await signup(f, token);
  const context = (headers = {}) => deckShare.request(`/share/${token}/context`, { headers }, f.env).then((r) => r.json()) as Promise<any>;
  assert.equal((await context()).viewer, null);
  const res = await magicToken(f);
  assert.match(res.headers.get('location') || '', /magic=ok/);
  const cookie = cookiesOf(res);
  const u = f.db.prepare('SELECT id, role, email_verified FROM users WHERE email = ?').get(EMAIL) as any;
  assert.deepEqual([u.role, u.email_verified], ['exploring', 1]);
  assert.equal(await opens(f.env, { cookie }), Number(u.id), 'the session from the link does not stand');
  assert.deepEqual((await context({ cookie })).viewer, { name: 'Sam Example', email: EMAIL });
});

test('a sign-in link clears an unverified account first, and touches nothing on a verified one', async (t) => {
  const f = fixture(t);
  const id = addUser(f); addCredentials(f, id);
  const other = addUser(f, { email: 'verified.11319@example.test', email_verified: 1 }); addCredentials(f, other);
  const old = await createJWT(f.env, id, EMAIL, 'exploring' as any, undefined, `old-${id}`);
  assert.equal(await opens(f.env, { Authorization: `Bearer ${old}` }), id, 'premise: the earlier session stands');
  t.mock.timers.tick(5_000);
  const res = await magicToken(f);
  assert.match(res.headers.get('location') || '', /magic=ok/);
  assert.deepEqual(held(f, id), NONE);
  assert.equal(verified(f, id), 1);
  assert.equal((f.db.prepare('SELECT jwt_min_iat FROM users WHERE id = ?').get(id) as any).jwt_min_iat, NOW / 1000 + 5);
  assert.equal(await opens(f.env, { Authorization: `Bearer ${old}` }), null, 'an earlier session survived the proof');
  assert.equal(await opens(f.env, { cookie: cookiesOf(res) }), id);

  await magicToken(f, 'verified.11319@example.test', 'magic-token-verified');
  assert.deepEqual(held(f, other), ALL, 'a verified account lost what it had set up');
});

test('the verification link clears an unverified account first, and touches nothing on a verified one', async (t) => {
  const f = fixture(t);
  const confirm = (token: string) => auth.request('/confirm-verify-email', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }),
  }, f.env);
  for (const [email, was, after] of [['first.11319@example.test', 0, NONE], ['again.11319@example.test', 1, ALL]] as const) {
    const id = addUser(f, { email, email_verified: was }); addCredentials(f, id);
    f.db.prepare("UPDATE users SET verification_token = ?, verification_token_expires = '2999-01-01T00:00:00.000Z' WHERE id = ?").run(sha(email), id);
    const res = await confirm(email);
    assert.equal(res.status, 200);
    assert.deepEqual(held(f, id), after, email);
    assert.equal(verified(f, id), 1);
    assert.equal(await opens(f.env, { cookie: cookiesOf(res) }), id);
  }
});

test('an accepted branch invitation clears a restored account whose address was never proven', async (t) => {
  const f = fixture(t);
  f.env.BRANCH_CODE = 'dach';
  const INVITE = `invt_${'a'.repeat(64)}`;
  const id = addUser(f, { is_active: 0 }); addCredentials(f, id);
  f.db.prepare("INSERT INTO branch_invitations (uid, email, name, role, token_hash, status, invited_by_name, moved_from_code, expires_at) VALUES ('inv_bbbbbbbbbbbbbbbbbbbb', ?, 'Sam Example', 'founder', ?, 'pending', 'Sue Example', 'fr', '2999-01-01 00:00:00')")
    .run(EMAIL, sha(INVITE));
  const res = await invitations.request('/invitations/accept', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: INVITE }),
  }, f.env);
  assert.equal(res.status, 200, await res.clone().text());
  assert.equal(((await res.json()) as any).account, 'reactivated');
  assert.deepEqual(held(f, id), NONE);
});

test('a proof that cannot be completed leaves the account unverified', async (t) => {
  const f = fixture(t);
  const id = addUser(f); addCredentials(f, id);
  const real = f.env.DB;
  f.env.DB = { ...real, batch: real.batch.bind(real), prepare: (sql: string) => {
    if (/DELETE FROM passkeys/.test(sql)) throw new Error('Synthetic D1 outage');
    return real.prepare(sql);
  } };
  await assert.rejects(clearBeforeFirstEmailProof(f.env, id), /Synthetic D1 outage/);
  const res = await magicToken(f);
  assert.deepEqual(res.headers.getSetCookie().filter((x) => !/=;/.test(x)), [], 'a session was issued');
  assert.equal(verified(f, id), 0);
});

test('a deck-link session issued earlier ends unless its account has proven its address', async (t) => {
  const f = fixture(t);
  const id = addUser(f);
  f.db.prepare("INSERT INTO user_sessions (user_id, jti, factor) VALUES (?, 'deck-jti', 'totp')").run(id);
  f.db.prepare("INSERT INTO deck_share_conversions (deck_id, user_id, type) VALUES (?, ?, 'signup')").run(DECK, id);
  const token = await createJWT(f.env, id, EMAIL, 'investor' as any, undefined, 'deck-jti');
  const payload = { user_id: id, jti: 'deck-jti', iat: NOW / 1000 } as any;
  assert.equal(await opens(f.env, { Authorization: `Bearer ${token}` }), null);
  assert.deepEqual(await sessionStanding(f.env, payload, { id, email_verified: 0 }), { ok: false, reason: 'email_unproven' });
  // A support session on that account is an operator's, and one that did not come from a deck link is not in question.
  f.db.prepare("INSERT INTO users (id, email, name, role, is_active) VALUES (900, 'hq.11319@example.test', 'HQ Example', 'admin', 1)").run();
  f.db.prepare("INSERT INTO impersonation_sessions (id, admin_user_id, target_user_id) VALUES (70, 900, ?)").run(id);
  assert.equal((await sessionStanding(f.env, { ...payload, sid: 70, impersonated_by: 900 }, { id, email_verified: 0 })).ok, true);
  // A branch's HQ support session names its record and no operator.
  f.db.prepare('INSERT INTO impersonation_sessions (id, admin_user_id, target_user_id) VALUES (71, 0, ?)').run(id);
  assert.equal((await sessionStanding(f.env, { ...payload, sid: 71 }, { id, email_verified: 0 })).ok, true);
  f.db.prepare("UPDATE deck_share_conversions SET type = 'nda_signed'").run();
  assert.equal((await sessionStanding(f.env, payload, { id, email_verified: 0 })).ok, true);
  f.db.prepare("UPDATE deck_share_conversions SET type = 'signup'").run();
  f.db.prepare('UPDATE users SET email_verified = 1 WHERE id = ?').run(id);
  assert.equal(await opens(f.env, { Authorization: `Bearer ${token}` }), id);
});

/** A real ES256 assertion for one stored passkey, so the sign-in is refused or allowed after it verifies. */
function assertion(f: F, id: number, challenge: string) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  // COSE_Key { 1: 2, 3: -7, -1: 1, -2: x, -3: y }
  const cose = Buffer.concat([Buffer.from('a5010203262001215820', 'hex'), Buffer.from(jwk.x!, 'base64url'), Buffer.from('225820', 'hex'), Buffer.from(jwk.y!, 'base64url')]);
  const cred = b64u(`cred-real-${id}`);
  f.db.prepare('INSERT INTO passkeys (user_id, credential_id, public_key) VALUES (?, ?, ?)').run(id, cred, b64u(cose));
  f.db.prepare("INSERT INTO webauthn_challenges (challenge, user_id, kind, expires_at) VALUES (?, NULL, 'authentication', '2999-01-01 00:00:00')").run(challenge);
  const client = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin: [expectedOrigins(f.env)].flat()[0] }));
  const data = Buffer.concat([createHash('sha256').update(rpID(f.env)).digest(), Buffer.from('0500000001', 'hex')]);
  const signature = sign('sha256', Buffer.concat([data, createHash('sha256').update(client).digest()]), privateKey);
  return { id: cred, rawId: cred, type: 'public-key', clientExtensionResults: {},
    response: { clientDataJSON: b64u(client), authenticatorData: b64u(data), signature: b64u(signature) } };
}

test('a passkey signs in only an account whose email is proven', async (t) => {
  const f = fixture(t);
  const verify = (response: unknown) => passkey.request('/auth-verify', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ response }),
  }, f.env);
  const id = addUser(f);
  const no = await verify(assertion(f, id, b64u('challenge-one')));
  assert.equal(no.status, 403);
  assert.equal(((await no.json()) as any).error, 'email_unverified');
  assert.deepEqual(no.headers.getSetCookie(), []);
  const yes = addUser(f, { email: 'verified.11319@example.test', email_verified: 1 });
  const ok = await verify(assertion(f, yes, b64u('challenge-two')));
  assert.equal(ok.status, 200, await ok.clone().text());
  assert.equal(await opens(f.env, { cookie: cookiesOf(ok) }), yes);
});
