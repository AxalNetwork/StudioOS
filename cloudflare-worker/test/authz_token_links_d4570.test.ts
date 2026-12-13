// #4570 slice 23 — the token-link routes, where a bearer token in the URL or the body is the only key
// to one record: partner onboarding, branch invitations, the marketing unsubscribe, the retired market-intel
// unsubscribe, event invitations, certificate verification and the subprocessor unsubscribe page. On the Worker's own
// routers and the full migrated schema, every person and record synthetic. Run:
//   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
//     --test cloudflare-worker/test/authz_token_links_d4570.test.ts
//
// For each route the suite proves:
//   * a valid token for record A reads or changes A only, never record B;
//   * an unknown, used, revoked or expired token changes nothing and names nothing of any record;
//   * no session is needed, and a session (an admin's included) never widens what a token reaches.
// Every stored timestamp is a fixed instant (D5614): "live" rows expire in 2099, "expired" rows expired in 2000.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import partnerOnboarding from '../src/routes/partner_onboarding.ts';
import branchInvitations from '../src/routes/branch_invitations.ts';
import notificationsRoutes from '../src/routes/notifications.ts';
import marketIntelPublic from '../src/routes/market_intel_public.ts';
import eventsPublicRoutes from '../src/routes/events_public.ts';
import { publicCertificateRoutes } from '../src/routes/spinout_certificates.ts';
import trustPublic from '../src/routes/trust_public.ts';
import { sha256Hex } from '../src/rpc/secret.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const SECRET = ['d4570', 'token', 'links', 'fixture', 'only', 'key'].join('-'); // A fixture key; never a service credential.
const THIS_TEST = 'cloudflare-worker/test/authz_token_links_d4570.test.ts';

const LIVE = '2099-01-01T00:00:00.000Z';
const PAST = '2000-01-01T00:00:00.000Z';
const AT = '2026-11-20T12:00:00.000Z';
// Unix seconds for the HMAC unsubscribe token: 2100-01-01 and 2000-01-01.
const EXP_LIVE = 4102444800;
const EXP_PAST = 946684800;

// The people. A and B are two recipients; ADMIN shows a session never widens a token.
const USER_A = 11;
const USER_B = 12;
const ADMIN = 13;

// Markers a leak check can find. None is a real person, company or document.
const A_MARK = 'Numbat';
const B_MARK = 'Quokka';

const ROUTES: Record<string, string[]> = {
  'partner-onboard': [
    'GET /api/partner-onboard/:token', 'GET /api/partner-onboard/:token/status', 'POST /api/partner-onboard/:token/finalize',
    'POST /api/partner-onboard/:token/profile', 'POST /api/partner-onboard/:token/propose', 'POST /api/partner-onboard/:token/select',
  ],
  branch: ['GET /api/branch/invitations/preview', 'POST /api/branch/invitations/accept'],
  notifications: ['GET /api/notifications/unsubscribe', 'POST /api/notifications/unsubscribe'],
  'market-intel-public': ['GET /api/market-intel-public/unsubscribe', 'POST /api/market-intel-public/unsubscribe'],
  public: [
    'GET /api/public/invite/:token', 'GET /api/public/trust/subprocessors/unsubscribe', 'GET /api/public/verify/:token',
    'POST /api/public/invite/:token/respond',
  ],
};
// Families whose every unreviewed route this slice verifies; the others keep routes for later slices.
const WHOLE_FAMILIES = ['partner-onboard', 'branch', 'notifications'];

// Tokens. Partner and event tokens are opaque random strings; branch tokens are `invt_` and 64 hex, stored hashed.
const P = { A: 'p'.repeat(64), B: 'q'.repeat(64), REVOKED: 'r'.repeat(64), SIGNED: 's'.repeat(64), EXPIRED: 'e'.repeat(64), UNKNOWN: 'u'.repeat(64) };
const BR = {
  A: `invt_${'a'.repeat(64)}`, B: `invt_${'b'.repeat(64)}`, USED: `invt_${'c'.repeat(64)}`,
  REVOKED: `invt_${'d'.repeat(64)}`, EXPIRED: `invt_${'e'.repeat(64)}`, UNKNOWN: `invt_${'f'.repeat(64)}`,
};
const EV = { A: 'evtoka'.padEnd(32, '1'), B: 'evtokb'.padEnd(32, '2'), REVOKED: 'evtokr'.padEnd(32, '3'), UNKNOWN: 'evtoku'.padEnd(32, '4') };
const CERT = { A: 'a'.repeat(32), HIDDEN: 'b'.repeat(32), REVOKED: 'c'.repeat(32), UNKNOWN: 'd'.repeat(32) };

const pending: Promise<unknown>[] = [];
const ctx: any = { waitUntil(p: Promise<unknown>) { pending.push(p); }, passThroughOnException() {} };
// The Worker's mounts (index.ts).
const app = new Hono<any>();
app.route('/api/partner-onboard', partnerOnboarding);
app.route('/api/branch', branchInvitations);
app.route('/api/notifications', notificationsRoutes);
app.route('/api/market-intel-public', marketIntelPublic);
app.route('/api/public', eventsPublicRoutes);
app.route('/api/public', publicCertificateRoutes);
app.route('/api/public', trustPublic);
app.onError((err: any, c) => {
  if (err instanceof Response) return err;
  const mapped = AUTH_ERROR_STATUSES[String(err?.message ?? '')];
  return mapped ? c.json({ detail: err.message }, mapped) : c.json({ detail: 'Internal server error', why: String(err?.message) }, 500);
});

let realFetch: typeof fetch;
const outbound: string[] = [];
let adminSession = '';

async function hmacHex(message: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('');
}
/** The `{user_id}.{exp}.{hex_sig}` marketing unsubscribe token, as services/email/send.ts signs it. */
async function unsubToken(userId: number, exp: number): Promise<string> {
  return `${userId}.${exp}.${await hmacHex(`${userId}.${exp}`)}`;
}

/** A fresh, seeded Worker. */
async function fixture() {
  const db = migratedDatabase();
  db.exec(`INSERT INTO users (id, uid, name, email, role, is_active) VALUES
    (${USER_A},'u-a','${A_MARK} Person','a@example.test','founder',1),
    (${USER_B},'u-b','${B_MARK} Person','b@example.test','founder',1),
    (${ADMIN},'u-adm','Abe Admin','admin@example.test','admin',1);
  INSERT INTO partner_invitations (id, token, recipient_email, recipient_name, invited_by_user_id, allowed_deal_types, personal_message, status, expires_at, created_at) VALUES
    (1, '${P.A}', 'pa@example.test', '${A_MARK} Partner', ${ADMIN}, '["services_partnership"]', '${A_MARK} private note', 'sent', '${LIVE}', '${AT}'),
    (2, '${P.B}', 'pb@example.test', '${B_MARK} Partner', ${ADMIN}, '["services_partnership"]', '${B_MARK} private note', 'sent', '${LIVE}', '${AT}'),
    (3, '${P.REVOKED}', 'pr@example.test', '${A_MARK} Revoked', ${ADMIN}, '["services_partnership"]', NULL, 'revoked', '${LIVE}', '${AT}'),
    (4, '${P.SIGNED}', 'ps@example.test', '${A_MARK} Signed', ${ADMIN}, '["services_partnership"]', NULL, 'signed', '${LIVE}', '${AT}'),
    (5, '${P.EXPIRED}', 'pe@example.test', '${A_MARK} Expired', ${ADMIN}, '["services_partnership"]', NULL, 'sent', '${PAST}', '${AT}');
  INSERT INTO partner_profiles (email, invitation_id, full_name, raw_chat_json) VALUES ('pb@example.test', 2, '${B_MARK} Profile', '{}');
  INSERT INTO partner_deals (id, invitation_id, deal_type, proposal_json, term_months, referral_code, status, created_at) VALUES
    (70, 2, 'services_partnership', '{}', 12, 'PART-${B_MARK}', 'proposed', '${AT}');
  INSERT INTO branch_invitations (id, uid, email, name, role, token_hash, status, invited_by_name, email_sent, created_at, updated_at, expires_at) VALUES
    (31, 'bi-a', 'ba@example.test', '${A_MARK} Invitee', 'founder', '${await sha256Hex(BR.A)}', 'pending', 'Inviter', 1, '${AT}', '${AT}', '${LIVE}'),
    (32, 'bi-b', 'bb@example.test', '${B_MARK} Invitee', 'investor', '${await sha256Hex(BR.B)}', 'pending', 'Inviter', 1, '${AT}', '${AT}', '${LIVE}'),
    (33, 'bi-u', 'bu@example.test', '${A_MARK} Used', 'founder', '${await sha256Hex(BR.USED)}', 'accepted', 'Inviter', 1, '${AT}', '${AT}', '${LIVE}'),
    (34, 'bi-r', 'br@example.test', '${A_MARK} Revoked', 'founder', '${await sha256Hex(BR.REVOKED)}', 'revoked', 'Inviter', 1, '${AT}', '${AT}', '${LIVE}'),
    (35, 'bi-e', 'be@example.test', '${A_MARK} Expired', 'founder', '${await sha256Hex(BR.EXPIRED)}', 'pending', 'Inviter', 1, '${AT}', '${AT}', '${PAST}');
  INSERT INTO events (id, slug, title, summary, starts_at, timezone, location_kind, visibility, status, created_at, updated_at, type, price_cents) VALUES
    (50, 'ev-a', '${A_MARK} Dinner', 'A summary', '${LIVE}', 'UTC', 'online', 'public', 'published', '${AT}', '${AT}', 'meetup', 0),
    (51, 'ev-b', '${B_MARK} Private Dinner', 'B summary', '${LIVE}', 'UTC', 'online', 'private', 'draft', '${AT}', '${AT}', 'meetup', 0);
  INSERT INTO event_invitations (id, event_id, token, invited_email, invited_name, source, comp, status, created_at) VALUES
    (60, 50, '${EV.A}', 'ea@example.test', '${A_MARK} Guest', 'manual', 0, 'sent', '${AT}'),
    (61, 51, '${EV.B}', 'eb@example.test', '${B_MARK} Guest', 'manual', 0, 'sent', '${AT}'),
    (62, 51, '${EV.REVOKED}', 'er@example.test', '${B_MARK} Revoked Guest', 'manual', 0, 'revoked', '${AT}');
  INSERT INTO spinout_certificates (id, credential_id, public_token, user_id, public_name, public_company, public_issued_on, status, public_share_enabled, issued_at, created_at, updated_at) VALUES
    (80, 'AXL-A', '${CERT.A}', ${USER_A}, '${A_MARK} Holder', '${A_MARK} Co', '2026-11-01', 'issued', 1, '${AT}', '${AT}', '${AT}'),
    (81, 'AXL-B', '${CERT.HIDDEN}', ${USER_B}, '${B_MARK} Holder', '${B_MARK} Co', '2026-11-01', 'issued', 0, '${AT}', '${AT}', '${AT}'),
    (82, 'AXL-C', '${CERT.REVOKED}', ${USER_B}, '${B_MARK} Revoked', '${B_MARK} Co', '2026-11-01', 'revoked', 1, '${AT}', '${AT}', '${AT}');`);
  const env: any = {
    DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', RATE_LIMITS: memKV(), TOKENS: memKV(),
    APP_URL: 'https://unit.test', PUBLIC_BASE_URL: 'https://unit.test', BRANCH_CODE: 'unit-branch',
  };
  async function call(method: string, path: string, opts: { body?: unknown; session?: string; accept?: string } = {}) {
    const read = method === 'GET';
    const res = await app.fetch(new Request(`https://unit.test${path}`, {
      method,
      headers: {
        ...(opts.session ? { authorization: `Bearer ${opts.session}` } : {}),
        ...(read ? {} : { 'content-type': 'application/json' }),
        accept: opts.accept ?? 'application/json',
      },
      body: read ? undefined : JSON.stringify(opts.body ?? {}),
    }), { ...env, RATE_LIMITS: memKV() }, ctx);
    await Promise.all(pending.splice(0));
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, text, json };
  }
  const snapshot = () => JSON.stringify([
    db.prepare('SELECT * FROM partner_invitations ORDER BY id').all(),
    db.prepare('SELECT * FROM partner_profiles ORDER BY email').all(),
    db.prepare('SELECT * FROM partner_deals ORDER BY id').all(),
    db.prepare('SELECT * FROM branch_invitations ORDER BY id').all(),
    db.prepare('SELECT id, email, role, is_active FROM users ORDER BY id').all(),
    db.prepare('SELECT * FROM user_marketing_prefs ORDER BY user_id').all(),
    db.prepare('SELECT * FROM event_invitations ORDER BY id').all(),
    db.prepare('SELECT * FROM event_registrations ORDER BY id').all(),
    db.prepare('SELECT * FROM spinout_certificates ORDER BY id').all(),
    db.prepare("SELECT COUNT(*) AS n FROM activity_logs WHERE action NOT LIKE 'http\\_%' ESCAPE '\\'").get(),
  ]);
  const rows = (sql: string) => (db.prepare(sql).all() as any[]).map((r) => ({ ...r }));
  return { db, env, call, snapshot, rows };
}

before(async () => {
  realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: any, init: any = {}) => {
    outbound.push(`${init?.method ?? 'GET'} ${String(url instanceof Request ? url.url : url)}`);
    return Response.json({ error: 'not a fixture path' }, { status: 404 });
  }) as typeof fetch;
  adminSession = await new SignJWT({ user_id: ADMIN }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('30m')
    .sign(new TextEncoder().encode(SECRET));
});
after(() => {
  if (realFetch) globalThis.fetch = realFetch;
  removeMigratedDatabases();
});

test('#4570 slice 23: the suite covers the token-link routes it claims, and each is verified by it', () => {
  for (const [family, routes] of Object.entries(ROUTES)) {
    const ledger = JSON.parse(readFileSync(new URL(`../../scripts/baselines/auth-inventory/%252Fapi%252F${family}.json`, import.meta.url), 'utf8'));
    const mine = Object.entries<any>(ledger).filter(([, e]) => e.test === THIS_TEST).map(([k]) => k).sort();
    assert.deepEqual(mine, [...routes].sort(), family);
    for (const key of routes) {
      assert.equal(ledger[key].state, 'verified', key);
      assert.equal(ledger[key].kind, 'link_token', key);
    }
    if (WHOLE_FAMILIES.includes(family)) {
      assert.deepEqual(Object.entries<any>(ledger).filter(([, e]) => e.state === 'unreviewed').map(([k]) => k), [],
        `no /api/${family} route is left unreviewed`);
    }
  }
});

test('#4570 slice 23: a partner invitation token reaches its own invitation only; a dead token changes nothing and names nothing', async () => {
  const f = await fixture();
  // Invitation A's read is A's, never B's, and a session does not change that.
  for (const session of [undefined, adminSession]) {
    const a = await f.call('GET', `/api/partner-onboard/${P.A}`, { session });
    assert.equal(a.status, 200, a.text);
    assert.equal(a.json.invitation.id, 1);
    assert.match(a.text, new RegExp(A_MARK));
    assert.doesNotMatch(a.text, new RegExp(B_MARK), 'token A read invitation B');
    const status = await f.call('GET', `/api/partner-onboard/${P.A}/status`, { session });
    assert.equal(status.status, 200, status.text);
    assert.equal(status.json.deal, null, 'token A read deal B');
    assert.doesNotMatch(status.text, new RegExp(B_MARK));
  }
  const before = f.snapshot();
  // A dead token: unknown 404, revoked 410, signed 409 (the gated routes), expired 410. None names a record or writes.
  const dead: Array<[string, number]> = [[P.UNKNOWN, 404], [P.REVOKED, 410], [P.SIGNED, 409], [P.EXPIRED, 410]];
  for (const [token, code] of dead) {
    for (const [method, suffix] of [['GET', ''], ['POST', '/profile'], ['POST', '/propose'], ['POST', '/select'], ['POST', '/finalize']] as const) {
      const res = await f.call(method, `/api/partner-onboard/${token}${suffix}`, { body: { full_name: 'Intruder', deal_type: 'advisor' }, session: adminSession });
      assert.equal(res.status, code, `${method} ${suffix || '/'} with a ${code} token: ${res.text.slice(0, 120)}`);
      assert.doesNotMatch(res.text, new RegExp(`${A_MARK}|${B_MARK}|@example`), `${method} ${suffix}: the refusal names a record`);
    }
  }
  // The status poll: unknown 404, revoked 410, expired 410; a signed invitation still reads its own status.
  for (const [token, code] of [[P.UNKNOWN, 404], [P.REVOKED, 410], [P.EXPIRED, 410]] as const) {
    const res = await f.call('GET', `/api/partner-onboard/${token}/status`);
    assert.equal(res.status, code, `status with a ${code} token`);
    assert.doesNotMatch(res.text, /PART-|@example/);
  }
  assert.equal(f.snapshot(), before, 'a dead partner token changed a row');
  // Token A writes A's profile only: keyed on A's address and invitation, B's profile and deal untouched.
  const prof = await f.call('POST', `/api/partner-onboard/${P.A}/profile`, { body: { full_name: `${A_MARK} Written`, organization: 'Org A' } });
  assert.equal(prof.status, 200, prof.text);
  const profiles = f.rows('SELECT email, invitation_id, full_name FROM partner_profiles ORDER BY email');
  assert.deepEqual(profiles, [
    { email: 'pa@example.test', invitation_id: 1, full_name: `${A_MARK} Written` },
    { email: 'pb@example.test', invitation_id: 2, full_name: `${B_MARK} Profile` },
  ]);
  // Past the gate, finalize with no selected deal is the route's own 412, and no envelope starts.
  const fin = await f.call('POST', `/api/partner-onboard/${P.A}/finalize`);
  assert.equal(fin.status, 412, fin.text);
  assert.equal((f.db.prepare('SELECT COUNT(*) AS n FROM esign_envelopes').get() as any).n, 0);
  assert.deepEqual(f.rows('SELECT id, invitation_id, status FROM partner_deals ORDER BY id'), [{ id: 70, invitation_id: 2, status: 'proposed' }],
    'token A changed deal B');
  // Token A proposes and selects for A: the deal it writes is A's own, and B's proposed deal keeps its terms.
  const prop = await f.call('POST', `/api/partner-onboard/${P.A}/propose`);
  assert.equal(prop.status, 200, prop.text);
  assert.doesNotMatch(prop.text, new RegExp(B_MARK));
  const sel = await f.call('POST', `/api/partner-onboard/${P.A}/select`, { body: { proposal_id: 1 } });
  assert.equal(sel.status, 200, sel.text);
  assert.deepEqual(f.rows('SELECT id, invitation_id, status, proposal_json FROM partner_deals WHERE id = 70'),
    [{ id: 70, invitation_id: 2, status: 'proposed', proposal_json: '{}' }], 'token A selected into deal B');
  assert.deepEqual(f.rows('SELECT invitation_id FROM partner_deals WHERE id <> 70'), [{ invitation_id: 1 }]);
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 23: a branch invitation token previews and accepts its own invitation only; a dead token changes nothing', async () => {
  const f = await fixture();
  const preview = await f.call('GET', `/api/branch/invitations/preview?token=${BR.A}`, { session: adminSession });
  assert.equal(preview.status, 200, preview.text);
  assert.equal(preview.json.email, 'ba@example.test');
  assert.doesNotMatch(preview.text, new RegExp(B_MARK));
  const before = f.snapshot();
  // A malformed token is not a token (400); unknown 404; used, revoked, expired 410. None names an address.
  const dead: Array<[string, number, string]> = [
    ['not-a-token', 400, 'invitation_token_invalid'], [BR.UNKNOWN, 404, 'invitation_not_found'], [BR.USED, 410, 'invitation_used'],
    [BR.REVOKED, 410, 'invitation_revoked'], [BR.EXPIRED, 410, 'invitation_expired'],
  ];
  for (const [token, code, err] of dead) {
    const res = await f.call('POST', '/api/branch/invitations/accept', { body: { token }, session: adminSession });
    assert.equal(res.status, code, `${err}: ${res.text.slice(0, 120)}`);
    assert.equal(res.json.error, err);
    assert.doesNotMatch(res.text, /@example/, `${err} names an address`);
  }
  assert.equal((await f.call('GET', `/api/branch/invitations/preview?token=${BR.UNKNOWN}`)).status, 404);
  // An expired pending row is marked expired by the refusal and nothing else changes; reset that one field to compare.
  f.db.exec(`UPDATE branch_invitations SET status = 'pending' WHERE id = 35`);
  const settled = JSON.parse(f.snapshot());
  const was = JSON.parse(before);
  settled[3] = settled[3].map((r: any) => ({ ...r, updated_at: null }));
  was[3] = was[3].map((r: any) => ({ ...r, updated_at: null }));
  assert.deepEqual(settled, was, 'a dead branch token changed a row');
  // Token A accepts A only: A's account is created with A's role; B's invitation stays pending.
  const ok = await f.call('POST', '/api/branch/invitations/accept', { body: { token: BR.A } });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.json.email, 'ba@example.test');
  assert.equal((f.db.prepare("SELECT role FROM users WHERE email = 'ba@example.test'").get() as any).role, 'founder');
  assert.equal(f.db.prepare("SELECT 1 FROM users WHERE email = 'bb@example.test'").get(), undefined, 'token A created B\'s account');
  assert.deepEqual(f.rows('SELECT id, status FROM branch_invitations WHERE id IN (31, 32) ORDER BY id'),
    [{ id: 31, status: 'accepted' }, { id: 32, status: 'pending' }]);
  // A spent token is used.
  assert.equal((await f.call('POST', '/api/branch/invitations/accept', { body: { token: BR.A } })).json.error, 'invitation_used');
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 23: the signed marketing unsubscribe reaches its own user only; a forged, re-pointed or expired token changes nothing', async () => {
  const f = await fixture();
  const tokenA = await unsubToken(USER_A, EXP_LIVE);
  const before = f.snapshot();
  const [, , sigA] = tokenA.split('.');
  const dead = [
    `${USER_B}.${EXP_LIVE}.${sigA}`,                   // A's signature re-pointed at B
    `${USER_A}.${EXP_LIVE}.${'0'.repeat(64)}`,          // a forged signature
    await unsubToken(USER_A, EXP_PAST),                 // a genuine but expired token
    'garbage', '',
  ];
  for (const method of ['GET', 'POST']) {
    for (const token of dead) {
      const res = await f.call(method, `/api/notifications/unsubscribe?token=${encodeURIComponent(token)}`, { session: adminSession, accept: 'text/html' });
      assert.equal(res.status, 400, `${method} ${token.slice(0, 24)}: ${res.status}`);
      assert.doesNotMatch(res.text, /@example|Person/);
    }
  }
  assert.equal(f.snapshot(), before, 'a dead unsubscribe token changed a row');
  for (const method of ['GET', 'POST']) {
    const ok = await f.call(method, `/api/notifications/unsubscribe?token=${encodeURIComponent(tokenA)}`, { accept: 'text/html' });
    assert.equal(ok.status, 200, ok.text);
  }
  assert.deepEqual((f.rows('SELECT user_id FROM user_marketing_prefs ORDER BY user_id')).map((r) => r.user_id), [USER_A],
    'token A unsubscribed someone else');
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 23: the retired market-intel unsubscribe reads no token and changes nothing, for anyone', async () => {
  const f = await fixture();
  const before = f.snapshot();
  const answers = new Set<string>();
  for (const method of ['GET', 'POST']) {
    for (const token of ['', 'anything', `${USER_A}.${EXP_LIVE}.deadbeef`]) {
      const res = await f.call(method, `/api/market-intel-public/unsubscribe?token=${encodeURIComponent(token)}`, { session: adminSession, accept: 'text/html' });
      assert.equal(res.status, 200, `${method} ${token}`);
      answers.add(res.text);
    }
  }
  assert.equal(answers.size, 1, 'the retired page varies with the token');
  assert.equal(f.snapshot(), before);
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 23: an event invitation token reads and answers its own invitation only; unknown and revoked change nothing', async () => {
  const f = await fixture();
  const a = await f.call('GET', `/api/public/invite/${EV.A}`, { session: adminSession });
  assert.equal(a.status, 200, a.text);
  assert.equal(a.json.event.title, `${A_MARK} Dinner`);
  assert.doesNotMatch(a.text, new RegExp(B_MARK), 'token A read the private event B');
  const before = f.snapshot();
  const none = await f.call('GET', `/api/public/invite/${EV.UNKNOWN}`);
  assert.equal(none.status, 404);
  const revoked = await f.call('GET', `/api/public/invite/${EV.REVOKED}`);
  assert.equal(revoked.status, 409);
  assert.doesNotMatch(revoked.text, new RegExp(B_MARK), 'a revoked invitation still discloses its private event');
  for (const token of [EV.UNKNOWN, EV.REVOKED]) {
    for (const action of ['accept', 'decline']) {
      const res = await f.call('POST', `/api/public/invite/${token}/respond`, { body: { action }, session: adminSession });
      assert.ok([404, 409].includes(res.status), `${action} with ${token.slice(0, 6)}: ${res.status}`);
      assert.doesNotMatch(res.text, new RegExp(`${A_MARK}|${B_MARK}|@example`));
    }
  }
  assert.equal(f.snapshot(), before, 'a dead event token changed a row');
  // Token B declining changes B's invitation only.
  const dec = await f.call('POST', `/api/public/invite/${EV.B}/respond`, { body: { action: 'decline' } });
  assert.equal(dec.status, 200, dec.text);
  assert.deepEqual(f.rows('SELECT id, status FROM event_invitations ORDER BY id'),
    [{ id: 60, status: 'sent' }, { id: 61, status: 'declined' }, { id: 62, status: 'revoked' }]);
  // Token B accepting its unpublished event is the route's own 400, and no seat is claimed.
  const acc = await f.call('POST', `/api/public/invite/${EV.B}/respond`, { body: { action: 'accept' } });
  assert.equal(acc.status, 400, acc.text);
  assert.equal(acc.json.error, 'not_open');
  assert.equal((f.db.prepare('SELECT COUNT(*) AS n FROM event_registrations').get() as any).n, 0);
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 23: a certificate verify token reads its own public fields only; a hidden one is the unknown one', async () => {
  const f = await fixture();
  const before = f.snapshot();
  const a = await f.call('GET', `/api/public/verify/${CERT.A.toUpperCase()}`, { session: adminSession });
  assert.equal(a.status, 200, a.text);
  assert.equal(a.json.verified, true);
  assert.equal(a.json.name, `${A_MARK} Holder`);
  for (const key of ['user_id', 'project_id', 'public_token', 'id']) assert.equal(key in a.json, false, `the public read carries ${key}`);
  assert.doesNotMatch(a.text, new RegExp(B_MARK));
  const hidden = await f.call('GET', `/api/public/verify/${CERT.HIDDEN}`);
  const unknown = await f.call('GET', `/api/public/verify/${CERT.UNKNOWN}`);
  assert.deepEqual([hidden.status, hidden.text], [unknown.status, unknown.text], 'a holder\'s hidden certificate can be told from an unknown one');
  assert.equal(unknown.status, 404);
  const revoked = await f.call('GET', `/api/public/verify/${CERT.REVOKED}`);
  assert.equal(revoked.status, 200);
  assert.equal(revoked.json.verified, false);
  assert.equal(revoked.json.status, 'revoked');
  assert.equal(f.snapshot(), before, 'a verify read changed a row');
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 23: the subprocessor unsubscribe page changes nothing for any token and echoes it escaped', async () => {
  const f = await fixture();
  const before = f.snapshot();
  for (const token of ['', 'whatever', 'x"><script>alert(1)</script>']) {
    const json = await f.call('GET', `/api/public/trust/subprocessors/unsubscribe?token=${encodeURIComponent(token)}`, { session: adminSession });
    assert.equal(json.status, 200);
    assert.deepEqual(json.json, { ok: true, status: 'pending' });
    const page = await f.call('GET', `/api/public/trust/subprocessors/unsubscribe?token=${encodeURIComponent(token)}`, { accept: 'text/html' });
    assert.equal(page.status, 200);
    assert.doesNotMatch(page.text, /<script(?=[\s/>])/i, 'the token is echoed unescaped');
  }
  assert.equal(f.snapshot(), before, 'the unsubscribe page changed a row');
  assert.deepEqual(outbound.splice(0), []);
});
