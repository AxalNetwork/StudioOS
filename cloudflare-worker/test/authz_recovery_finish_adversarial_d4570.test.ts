// #4570: properties of the sign-in and recovery routes that the slice 30-32 suites leave unproven, on the real Worker:
//
//   - a one-time secret of one kind opens nothing on a route for another kind;
//   - a branch's support code used twice at once opens one session;
//   - a sign-in link follows its address, not the account that used to hold it, and a retired recovery link is refused;
//   - two different people must vouch for a recovery: not the holder, not a stranger, not one person twice, and never on a
//     session without an authenticator; an administrator's co-signature needs an administrator, and two of them;
//   - passkeys, trusted contacts and the recovery history are each account's own;
//   - a failed email changes no recovery answer.
//
// Every account, key, link and code here is synthetic, and mail is stubbed at fetch: none leaves.
//
//   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
//     --test cloudflare-worker/test/authz_recovery_finish_adversarial_d4570.test.ts
import test, { after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import worker from '../src/index.ts';
import { createJWT, hashToken } from '../src/auth.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const SECRET = ['d4570', 'recovery', 'finish', 'fixture', 'only', 'key'].join('-'); // A fixture key; never a service credential.
const HOLDER = 1, OTHER = 2, KIN = 3, FRIEND = 4, ADA = 5, ABE = 6;
const LATER = '2199-01-01T00:00:00.000Z';

let db: any, env: any, mailUp = true;
let mail: { to: string; text: string }[] = [];
const pending: Promise<unknown>[] = [];
const ctx: any = { waitUntil(p: Promise<unknown>) { pending.push(p); }, passThroughOnException() {} };
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: any, init?: any) => {
  const host = new URL(String(input?.url ?? input)).hostname;
  if (host === 'oauth2.googleapis.com') return Response.json({ access_token: 'stub-access' });
  if (host === 'gmail.googleapis.com') {
    if (!mailUp) return new Response('down', { status: 500 });
    const raw = Buffer.from(String(JSON.parse(String(init?.body)).raw).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    const text = [...raw.matchAll(/Content-Transfer-Encoding: base64\r?\n\r?\n([A-Za-z0-9+/=\r\n]+)/g)].map((m) => Buffer.from(m[1].replace(/\s+/g, ''), 'base64').toString('utf8')).join('\n');
    mail.push({ to: /^To: (.*)$/m.exec(raw)?.[1]?.trim() ?? '', text });
    return Response.json({ id: `gm-${mail.length}` });
  }
  return Response.json({ ok: true });
}) as typeof fetch;
after(() => { globalThis.fetch = realFetch; removeMigratedDatabases(); });

async function call(method: string, path: string, body?: unknown, token?: string) {
  const res = await worker.fetch(new Request(`https://unit.test/api/auth/${path}`, {
    method, redirect: 'manual', headers: { 'CF-Connecting-IP': '203.0.113.33', 'user-agent': 'd4570-fixture', ...(method === 'GET' ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
  }), { ...env, RATE_LIMITS: memKV() }, ctx);
  await Promise.all(pending.splice(0));
  const text = await res.text();
  let json: any = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, text, json, cookies: res.headers.getSetCookie(), to: res.headers.get('location') };
}
const all = (sql: string, ...args: any[]) => db.prepare(sql).all(...args).map((r: any) => ({ ...r })) as any[];
const opened = () => all("SELECT user_id, factor FROM user_sessions WHERE jti NOT LIKE 'fixture-%' ORDER BY id");
async function signedIn(id: number, factor = 'totp') {
  const u = all('SELECT email, role FROM users WHERE id = ?', id)[0], jti = `fixture-${id}-${factor}`;
  db.prepare('INSERT OR IGNORE INTO user_sessions (user_id, jti, factor) VALUES (?, ?, ?)').run(id, jti, factor);
  return createJWT(env, id, u.email, u.role, undefined, jti);
}
/** Starts a recovery and answers its ticket and the raw token its email carried. */
async function recoveryLink(email: string) {
  mail = []; await call('POST', 'recover/email/start', { email });
  const m = mail.map((x) => /recover\/email\?token=([^&"\s]+)&(?:amp;)?ticket=(\d+)/.exec(x.text)).find(Boolean)!;
  return { token: m[1], ticket: Number(m[2]) };
}
const lastTicket = () => all('SELECT id, status, state_json FROM auth_recovery_tickets ORDER BY id DESC LIMIT 1')[0];
const claimMail = () => mail.filter((m) => /recover\/email\?token=[^&"\s]+&(?:amp;)?ticket=\d+&(?:amp;)?(trusted|admin)=1/.test(m.text));

beforeEach(() => {
  db?.close(); mail = []; mailUp = true;
  db = migratedDatabase();
  const user = db.prepare('INSERT INTO users (id, uid, name, email, role, is_active, email_verified) VALUES (?, ?, ?, ?, ?, 1, 1)');
  user.run(HOLDER, 'u-1', 'Hana Holder', 'hana@example.test', 'founder');
  user.run(OTHER, 'u-2', 'Otto Other', 'otto@example.test', 'investor');
  user.run(KIN, 'u-3', 'Kin Contact', 'kin@example.test', 'partner');
  user.run(FRIEND, 'u-4', 'Fred Contact', 'fred@example.test', 'partner');
  user.run(ADA, 'u-5', 'Ada Admin', 'ada@example.test', 'admin');
  user.run(ABE, 'u-6', 'Abe Admin', 'abe@example.test', 'admin');
  const contact = db.prepare("INSERT INTO auth_trusted_contacts (user_id, contact_user_id, contact_email, status) VALUES (?, ?, ?, 'active')");
  contact.run(HOLDER, KIN, 'kin@example.test'); contact.run(HOLDER, FRIEND, 'fred@example.test');
  env = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', TOKENS: memKV(), APP_URL: 'https://axal.vc', PUBLIC_BASE_URL: 'https://axal.vc',
    GMAIL_CLIENT_ID: 'stub', GMAIL_CLIENT_SECRET: 'stub', GMAIL_REFRESH_TOKEN: 'stub' };
});

test('a one-time secret opens nothing on a route for another kind', async () => {
  const url = 'https://fr.axal.vc';
  db.prepare('INSERT INTO magic_link_tokens (email, token_hash, expires_at) VALUES (?, ?, ?)').run('hana@example.test', await hashToken('raw-magic'), LATER);
  db.prepare('UPDATE users SET verification_token = ?, verification_token_expires = ? WHERE id = ?').run(await hashToken('raw-verify'), LATER, HOLDER);
  db.prepare("INSERT INTO support_handoff_codes (code_hash, target_user_id, hq_actor_name, reason, expires_at) VALUES (?, ?, 'Ada Operator', 'fixture support reason', ?)").run(createHash('sha256').update('raw-support').digest('hex'), HOLDER, LATER);
  const link = await recoveryLink('hana@example.test'), lookup = JSON.parse(lastTicket().state_json).lookup_token;
  Object.assign(env, { BRANCH_CODE: 'fr', APP_URL: url, PUBLIC_BASE_URL: url, OAUTH_CALLBACK_BASE_URL: url, PUBLIC_MARKETING_URL: url });
  const DOORS: Record<string, (t: string) => Promise<any>> = {
    'raw-magic': (t) => call('GET', `magic/verify?token=${t}`),
    'raw-verify': (t) => call('POST', 'confirm-verify-email', { token: t }),
    'raw-support': (t) => call('POST', 'support/redeem', { code: t }),
    [link.token]: (t) => call('GET', `recover/email/verify?token=${t}&ticket=${link.ticket}`),
    '(claim)': (t) => call('POST', 'recover/claim', { token: t, ticket_id: link.ticket }),
  };
  for (const secret of [...Object.keys(DOORS), lookup]) for (const [own, door] of Object.entries(DOORS)) {
    if (own === secret) continue;
    const no = await door(secret);
    assert.ok(no.status === 400 || /magic_error=expired$/.test(no.to ?? ''), `${secret} at ${own}: ${no.status} ${no.text}`); assert.equal(no.json?.token, undefined);
  }
  assert.deepEqual(opened(), []);
  // Each was live all along: its own door still takes it.
  for (const own of ['raw-magic', 'raw-verify', 'raw-support', link.token]) await DOORS[own](own);
  assert.deepEqual(opened().map((s) => s.factor).sort(), ['email', 'hq_support', 'magic', 'recovery_email']);
});

test('a support code used twice at once opens one session', async () => {
  const url = 'https://fr.axal.vc';
  Object.assign(env, { BRANCH_CODE: 'fr', APP_URL: url, PUBLIC_BASE_URL: url, OAUTH_CALLBACK_BASE_URL: url, PUBLIC_MARKETING_URL: url });
  db.prepare("INSERT INTO support_handoff_codes (code_hash, target_user_id, hq_actor_name, reason, expires_at) VALUES (?, ?, 'Ada Operator', 'fixture support reason', ?)").run(createHash('sha256').update('raw-support').digest('hex'), HOLDER, LATER);
  const both = await Promise.all([1, 2, 3].map(() => call('POST', 'support/redeem', { code: 'raw-support' })));
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 400, 400]); assert.equal(opened().length, 1);
});

test('a sign-in link follows its address, not the account that used to hold it', async () => {
  db.prepare('INSERT INTO magic_link_tokens (email, token_hash, expires_at) VALUES (?, ?, ?)').run('hana@example.test', await hashToken('raw-magic'), LATER);
  db.prepare("UPDATE users SET email = 'hana.new@example.test' WHERE id = ?").run(HOLDER);
  await call('GET', 'magic/verify?token=raw-magic');
  const [s, ...rest] = opened(); assert.equal(rest.length, 0); assert.notEqual(s.user_id, HOLDER);
  assert.deepEqual(all('SELECT email, role FROM users WHERE id = ?', s.user_id), [{ email: 'hana@example.test', role: 'exploring' }]);
});

test('a recovery link signs in its own account at lower assurance; a retired, late, altered or spent one opens nothing', async () => {
  const old = await recoveryLink('hana@example.test'), theirs = await recoveryLink('otto@example.test'), link = await recoveryLink('hana@example.test');
  const open = (l: { token: string; ticket: number }) => call('GET', `recover/email/verify?token=${l.token}&ticket=${l.ticket}`);
  const refused = new Set<string>();
  for (const bad of [old, { token: link.token, ticket: theirs.ticket }, { token: theirs.token, ticket: link.ticket }, { token: 'wrong', ticket: link.ticket }, { token: link.token, ticket: 9999 }]) { const no = await open(bad); assert.equal(no.status, 400); assert.deepEqual(no.cookies, []); refused.add(no.text); }
  assert.equal(refused.size, 1, 'every refusal reads the same');
  db.prepare("UPDATE auth_recovery_tickets SET state_json = json_set(state_json, '$.expires_at', '2020-01-01T00:00:00.000Z') WHERE id = ?").run(theirs.ticket);
  assert.equal((await open(theirs)).status, 400, 'fifteen minutes, then nothing'); assert.deepEqual(opened(), []);
  const yes = await open(link);
  assert.deepEqual([yes.status, yes.json.user.id, yes.json.assurance_level], [200, HOLDER, 'email_only']);
  assert.equal((await open(link)).status, 400); assert.deepEqual(opened(), [{ user_id: HOLDER, factor: 'recovery_email' }]);
});

test('two of the holder’s own contacts must vouch, each on an authenticator session', async () => {
  await call('POST', 'recover/trusted-contact/start', { email: 'hana@example.test' });
  const { id } = lastTicket(); mail = [];
  const vouch = (token?: string) => call('POST', 'recover/trusted-contact/attest', { ticket_id: id, attestations: [KIN, FRIEND], status: 'resolved' }, token);
  assert.equal((await vouch()).status, 401);
  for (const [who, factor, why] of [[OTHER, 'totp', 'not_a_trusted_contact'], [ADA, 'totp', 'not_a_trusted_contact'], [HOLDER, 'totp', 'cannot_attest_self'], [KIN, 'magic', 'must_be_totp_session'], [KIN, 'recovery', 'must_be_totp_session'], [KIN, 'passkey', 'must_be_totp_session']] as const) {
    const no = await vouch(await signedIn(who, factor)); assert.deepEqual([no.status, no.json.error], [403, why], `${who} on ${factor}`);
  }
  for (let i = 0; i < 2; i += 1) { const one = await vouch(await signedIn(KIN)); assert.deepEqual([one.status, one.json.attestations], [200, 1], 'one person counts once'); }
  assert.equal(claimMail().length, 0);
  const two = await vouch(await signedIn(FRIEND)); assert.equal(two.json.attestations, 2); assert.equal(two.json.token, undefined, 'a contact is never handed the session');
  assert.deepEqual(claimMail().map((m) => m.to.includes('hana@example.test')), [true]); assert.ok(!/token=/.test(two.text)); assert.deepEqual(opened(), []);
});

test('two administrators must co-sign, and nobody else can read, sign or deny a ticket', async () => {
  await call('POST', 'recover/admin/escalate', { email: 'hana@example.test', co_signers: [ADA, ABE] });
  const { id } = lastTicket(); mail = [];
  for (const token of [undefined, await signedIn(OTHER), await signedIn(HOLDER)]) {
    for (const [method, path] of [['GET', 'admin/tickets'], ['POST', 'admin/cosign'], ['POST', 'admin/deny']]) {
      const no = await call(method, `recover/${path}`, { ticket_id: id }, token); assert.equal(no.status, token ? 403 : 401, path); assert.ok(!/hana@/.test(no.text));
    }
  }
  assert.equal(lastTicket().status, 'awaiting_admin');
  const sign = async (who: number) => call('POST', 'recover/admin/cosign', { ticket_id: id }, await signedIn(who));
  for (let i = 0; i < 2; i += 1) assert.equal((await sign(ADA)).json.co_signers, 1, 'one administrator counts once');
  assert.equal(claimMail().length, 0);
  const two = await sign(ABE); assert.deepEqual([two.json.co_signers, /token/.test(two.text)], [2, false]);
  assert.deepEqual(claimMail().map((m) => m.to.includes('hana@example.test')), [true]);
  await call('POST', 'recover/admin/escalate', { email: 'otto@example.test' }); const other = lastTicket().id;
  assert.equal((await call('POST', 'recover/admin/deny', { ticket_id: other, reason: 'fixture' }, await signedIn(ADA))).status, 200);
  assert.equal((await call('POST', 'recover/admin/cosign', { ticket_id: other }, await signedIn(ABE))).status, 400, 'a denied ticket takes no signature');
});

test('passkeys, trusted contacts and recovery history are each account’s own', async () => {
  db.prepare("INSERT INTO passkeys (id, user_id, credential_id, public_key, name) VALUES (71, ?, 'cred-hana', 'key-hana', 'Hana phone')").run(HOLDER);
  await call('POST', 'recover/admin/escalate', { email: 'hana@example.test' });
  const mine = await signedIn(HOLDER), theirs = await signedIn(OTHER), before = all('SELECT id, status FROM auth_trusted_contacts ORDER BY id');
  for (const path of ['passkey/list', 'recover/trusted-contacts', 'recover/activity']) {
    assert.equal((await call('GET', path)).status, 401, path);
    const no = await call('GET', `${path}?user_id=${HOLDER}`, undefined, theirs); assert.deepEqual([no.status, Object.values(no.json)], [200, [[]]], path);
    const yes = await call('GET', path, undefined, mine); assert.ok((Object.values(yes.json)[0] as any[]).length > 0, path); assert.ok(!/key-hana|lookup_token|state_json/.test(yes.text), path);
  }
  assert.equal((await call('DELETE', 'passkey/71', {}, theirs)).status, 404); assert.equal((await call('DELETE', 'passkey/71', {})).status, 401);
  await call('DELETE', `recover/trusted-contacts/${before[0].id}`, {}, theirs);
  assert.deepEqual(all('SELECT id, status FROM auth_trusted_contacts ORDER BY id'), before); assert.equal(all('SELECT COUNT(*) AS n FROM passkeys')[0].n, 1);
  assert.equal((await call('DELETE', 'passkey/71', {}, mine)).status, 200);
});

test('a failed email changes no recovery answer', async () => {
  mailUp = false;
  for (const path of ['email/start', 'trusted-contact/start', 'admin/escalate']) {
    const got = new Set<string>();
    for (const email of ['hana@example.test', 'otto@example.test', 'nobody@example.test']) { const r = await call('POST', `recover/${path}`, { email }); got.add(`${r.status} ${r.text} ${r.cookies}`); }
    assert.deepEqual([...got], ['200 {"ok":true} '], path);
  }
  assert.deepEqual(opened(), []);
});
