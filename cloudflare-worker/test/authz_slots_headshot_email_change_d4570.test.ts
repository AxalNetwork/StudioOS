// #4570 slice 28 (S1 of #4554) — the last four ledger routes outside the held families: a wellbeing expert's
// booking slots, a member's headshot, and the two email-change links (confirm and revoke). On the Worker's own
// routers and the full migrated schema, every person, expert and token synthetic. Run:
//   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
//     --test cloudflare-worker/test/authz_slots_headshot_email_change_d4570.test.ts
//
// Each refusal is checked to name nothing and to change nothing the route could write; every outbound request is
// recorded and the suite expects none.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import wellbeingRoutes, { ensureWellbeingSchema } from '../src/routes/wellbeing.ts';
import settings from '../src/routes/settings.ts';
import { hashToken } from '../src/auth.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const SECRET = ['d4570', 'slots', 'headshot', 'fixture', 'only', 'key'].join('-'); // A fixture key; never a service credential.
const THIS_TEST = 'cloudflare-worker/test/authz_slots_headshot_email_change_d4570.test.ts';

const FOUNDER = 1;         // a founder; holds a pending email change (request 1) and a confirmed one (request 2)
const OTHER = 2;           // another founder, whose photo is hidden by their own choice
const ADMIN = 3;           // a plain admin
const INVESTOR = 4;        // investor-only: the wellbeing directory is not theirs
const GONE = 5;            // a deactivated founder whose photo key is still stored
const WHO: Record<number, string> = {
  [FOUNDER]: 'a founder', [OTHER]: 'another founder', [ADMIN]: 'an admin', [INVESTOR]: 'an investor',
};
const LEAKS = ['Numbat', 'numbat', 'NUMBAT'];

const ROUTES = {
  wellbeing: ['GET /api/wellbeing/experts/:uid/slots'],
  settings: [
    'GET /api/settings/headshot/:uid', 'POST /api/settings/email-change/confirm', 'POST /api/settings/email-change/revoke',
  ],
};

// A fixed clock (D5614): every stored timestamp is synthetic.
const AT = '2026-11-20 12:00:00';
const FAR = '2099-01-01T00:00:00.000Z';    // an unexpired link, far after any run
const PAST = '2026-01-01T00:00:00.000Z';   // an expired link
const CONFIRM = 'synthetic-confirm-' + 'a'.repeat(30);
const REVOKE = 'synthetic-revoke-' + 'b'.repeat(31);
const CONFIRM_EXPIRED = 'synthetic-confirm-' + 'c'.repeat(30);
const REVOKE_DONE = 'synthetic-revoke-' + 'd'.repeat(31);
const REVOKE_EXPIRED = 'synthetic-revoke-' + 'e'.repeat(31);
const CONFIRM_SUPERSEDED = 'synthetic-confirm-' + 'f'.repeat(30);

const app = new Hono<any>();
app.route('/api/settings', settings);
app.route('/api/wellbeing', wellbeingRoutes);
app.onError((err: any, c) => {
  if (err instanceof Response) return err;
  const mapped = AUTH_ERROR_STATUSES[String(err?.message ?? '')];
  return mapped ? c.json({ detail: err.message }, mapped) : c.json({ detail: 'Internal server error', why: String(err?.message) }, 500);
});

let realFetch: typeof fetch;
const outbound: string[] = [];
const sessions: Record<number, string> = {};
const jwt = (claims: Record<string, unknown>) =>
  new SignJWT(claims).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('30m').sign(new TextEncoder().encode(SECRET));

/** R2, in memory: a headshot's bytes under its key. */
function fakeR2(objects: Record<string, string>) {
  const m = new Map(Object.entries(objects).map(([k, v]) => [k, new TextEncoder().encode(v)]));
  return {
    async head(key: string) { const b = m.get(key); return b ? { size: b.length } : null; },
    async get(key: string) {
      const b = m.get(key);
      return b ? { body: new Blob([b]).stream(), size: b.length, httpMetadata: { contentType: 'image/png' } } : null;
    },
    async put() { return null; }, async delete() {},
  };
}

async function fixture() {
  const db = migratedDatabase();
  db.exec(`INSERT INTO users (id, uid, name, email, role, founder_id, is_active) VALUES
    (${FOUNDER},'u-f','Fay Founder','fay@example.test','founder',101,1),
    (${OTHER},'u-o','Olu Other','olu@example.test','founder',102,1),
    (${ADMIN},'u-a','Abe Admin','abe@example.test','admin',NULL,1),
    (${INVESTOR},'u-i','Ivy Investor','ivy@example.test','investor',NULL,1),
    (${GONE},'u-g','Gus Gone','gus@example.test','founder',103,0);`);
  const env: any = {
    DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', APP_URL: 'https://axal.vc',
    RATE_LIMITS: memKV(), TOKENS: memKV(), SESSIONS: memKV(),
    FILES: fakeR2({
      'headshots/1/fay.png': 'fay-photo', 'headshots/2/olu.png': 'olu-photo', 'headshots/5/gus.png': 'gus-photo',
      'kyc/1/passport.png': 'not-a-headshot',
    }),
  };
  await ensureWellbeingSchema(env);
  // The settings router adds its own columns and tables on first use; an unknown token makes sure they exist.
  await call(env, null, 'POST', '/api/settings/email-change/confirm', { token: 'synthetic-unknown' });
  db.exec(`UPDATE users SET headshot_r2_key = 'headshots/1/fay.png' WHERE id = ${FOUNDER};
    UPDATE users SET headshot_r2_key = 'headshots/2/olu.png', privacy_prefs = '{"public_profile":{"headshot":false}}' WHERE id = ${OTHER};
    UPDATE users SET headshot_r2_key = 'headshots/5/gus.png' WHERE id = ${GONE};
    UPDATE users SET headshot_r2_key = 'kyc/1/passport.png' WHERE id = ${ADMIN};
    INSERT INTO experts (id, uid, name, calendly_url, is_active, created_at) VALUES
      (40, 'ex-ext', 'Eda External', 'https://scheduler.example.test/eda', 1, '${AT}'),
      (41, 'ex-int', 'Ian Internal', NULL, 1, '${AT}'),
      (42, 'ex-off', 'Numbat Retired', 'https://scheduler.example.test/numbat', 0, '${AT}'),
      (43, 'ex-hid', 'Numbat Hidden', 'https://scheduler.example.test/numbat-hidden', 1, '${AT}'),
      (44, 'seed_ex', 'Numbat Sample', 'https://scheduler.example.test/numbat-sample', 1, '${AT}');
    UPDATE experts SET hidden_by_admin = 1 WHERE id = 43;`);
  const ins = db.prepare(`INSERT INTO email_change_requests (id, user_id, old_email, new_email, confirm_token_hash, revoke_token_hash,
      confirm_expires_at, revoke_expires_at, confirmed_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  ins.run(1, FOUNDER, 'fay@example.test', 'fay.new@example.test', await hashToken(CONFIRM), await hashToken(REVOKE), FAR, FAR, null, null);
  ins.run(2, OTHER, 'olu.old@example.test', 'olu@example.test', await hashToken('synthetic-confirm-used'), await hashToken(REVOKE_DONE), FAR, FAR, AT, AT);
  ins.run(3, OTHER, 'olu.prev@example.test', 'olu@example.test', await hashToken(CONFIRM_EXPIRED), await hashToken(REVOKE_EXPIRED), PAST, PAST, null, null);
  // A pending request a newer one superseded: revoked, never confirmed, its links unexpired.
  ins.run(4, FOUNDER, 'fay@example.test', 'fay.older@example.test', await hashToken(CONFIRM_SUPERSEDED), await hashToken('synthetic-revoke-superseded'), FAR, FAR, null, AT);
  return { db, env };
}

async function call(env: any, who: number | null, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { 'cf-connecting-ip': '203.0.113.9' };
  if (who) headers.Authorization = `Bearer ${sessions[who]}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, env);
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* a stream */ }
  return { status: res.status, text, json, headers: res.headers };
}

const snapshot = (db: any) => JSON.stringify([
  db.prepare('SELECT id, email, headshot_r2_key, jwt_min_iat FROM users ORDER BY id').all(),
  db.prepare('SELECT * FROM email_change_requests ORDER BY id').all(),
  db.prepare("SELECT action, user_id FROM activity_logs WHERE action LIKE 'email_change%' ORDER BY id").all(),
]);

function assertNamesNothing(text: string, what: string) {
  for (const leak of [...LEAKS, '@example.test', 'scheduler.example.test']) assert.ok(!text.includes(leak), `${what} names ${leak}`);
}

before(async () => {
  realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: any) => { outbound.push(String(input?.url ?? input)); return new Response('{}', { status: 200 }); }) as any;
  for (const [id, role] of [[FOUNDER, 'founder'], [OTHER, 'founder'], [ADMIN, 'admin'], [INVESTOR, 'investor']] as const) {
    sessions[id] = await jwt({ user_id: id, role });
  }
});
after(() => { globalThis.fetch = realFetch; removeMigratedDatabases(); });

test('the ledger names the four routes, each reviewed against this suite', () => {
  for (const [family, keys] of Object.entries(ROUTES)) {
    const ledger = JSON.parse(readFileSync(`scripts/baselines/auth-inventory/%2Fapi%2F${family}.json`, 'utf8'));
    const entries = ledger.entries || ledger;
    for (const key of keys) {
      const e = entries[key];
      assert.ok(e, `${key} is in the ${family} ledger`);
      assert.notEqual(e.state, 'unreviewed', `${key} is reviewed`);
      if (e.state === 'verified') assert.equal(e.test, THIS_TEST, `${key} cites this suite`);
      assert.ok(String(e.note || '').length > 40, `${key} says why`);
    }
  }
});

test('expert slots: a session is required, and an investor-only account is refused before any expert is read', async () => {
  const { db, env } = await fixture();
  const before = snapshot(db);
  const anon = await call(env, null, 'GET', '/api/wellbeing/experts/ex-ext/slots');
  assert.equal(anon.status, 401);
  assertNamesNothing(anon.text, 'the signed-out refusal');
  for (const uid of ['ex-ext', 'ex-off', 'ex-missing']) {
    const inv = await call(env, INVESTOR, 'GET', `/api/wellbeing/experts/${uid}/slots`);
    assert.equal(inv.status, 403, `the investor is refused on ${uid}`);
    assert.equal(inv.json?.detail, 'Not available for investors', 'one refusal whatever the expert');
  }
  assert.equal(snapshot(db), before, 'a refusal writes nothing');
});

test('expert slots: a retired and an unknown expert are the same 404 to every member, admins included', async () => {
  const { env } = await fixture();
  for (const who of [FOUNDER, OTHER, ADMIN]) {
    const off = await call(env, who, 'GET', '/api/wellbeing/experts/ex-off/slots');
    const none = await call(env, who, 'GET', '/api/wellbeing/experts/ex-missing/slots');
    assert.equal(off.status, 404, `${WHO[who]}: a retired expert`);
    assert.deepEqual(off.json, none.json, `${WHO[who]}: a retired expert reads as an unknown one`);
    assertNamesNothing(off.text, 'the retired expert refusal');
  }
});

test('expert slots: an admin-hidden or sample expert is booking\'s refusal to a member, and served to an admin (D4570-p28 A)', async () => {
  const { db, env } = await fixture();
  const before = snapshot(db);
  for (const who of [FOUNDER, OTHER]) {
    const hid = await call(env, who, 'GET', '/api/wellbeing/experts/ex-hid/slots');
    assert.equal(hid.status, 404, `${WHO[who]}: a hidden expert`);
    assert.deepEqual(hid.json, { detail: 'Expert unavailable' }, 'the same refusal booking gives');
    const sample = await call(env, who, 'GET', '/api/wellbeing/experts/seed_ex/slots');
    const none = await call(env, who, 'GET', '/api/wellbeing/experts/ex-missing/slots');
    assert.equal(sample.status, 404, `${WHO[who]}: a sample expert`);
    assert.deepEqual(sample.json, none.json, 'a sample reads as an unknown expert');
    for (const r of [hid, sample]) assertNamesNothing(r.text, 'a hidden or sample refusal');
  }
  for (const uid of ['ex-hid', 'seed_ex']) {
    const admin = await call(env, ADMIN, 'GET', `/api/wellbeing/experts/${uid}/slots`);
    assert.equal(admin.status, 200, `an admin still reads ${uid}`);
    assert.equal(admin.json.external, true);
  }
  assert.equal(snapshot(db), before, 'a refusal writes nothing');
});

test('expert slots: an external scheduler answers its link and no slots; an internal grid answers slot times only', async () => {
  const { db, env } = await fixture();
  // Take the first time the grid offers (the grid is relative to the route's own day), then read again.
  const first = await call(env, FOUNDER, 'GET', '/api/wellbeing/experts/ex-int/slots');
  assert.ok(first.json.slots.length > 0, 'the default hours offer times');
  const taken = first.json.slots[0];
  db.prepare(`INSERT INTO expert_bookings (expert_id, user_id, scheduled_at, status) VALUES (41, ?, ?, 'confirmed')`).run(OTHER, taken);
  const before = snapshot(db);
  for (const who of [FOUNDER, ADMIN]) {
    const ext = await call(env, who, 'GET', '/api/wellbeing/experts/ex-ext/slots');
    assert.equal(ext.status, 200);
    assert.deepEqual(ext.json, { external: true, launch_url: 'https://scheduler.example.test/eda', slots: [] });
    const int = await call(env, who, 'GET', '/api/wellbeing/experts/ex-int/slots');
    assert.equal(int.status, 200);
    assert.deepEqual(Object.keys(int.json).sort(), ['external', 'launch_url', 'slots', 'source']);
    assert.equal(int.json.external, false);
    assert.ok(int.json.slots.every((s: unknown) => typeof s === 'string'), 'a slot is a time, never a booking');
    assert.ok(!int.json.slots.includes(taken), 'a taken slot is not offered');
    assert.equal(int.json.slots.length, first.json.slots.length - 1, 'only the taken slot is removed');
  }
  assert.equal(snapshot(db), before, 'reading slots writes nothing');
  assert.deepEqual(outbound, [], 'no outbound request');
});

test('headshot: served by uid to anyone, only while the member allows it and only from the headshots prefix', async () => {
  const { db, env } = await fixture();
  const before = snapshot(db);
  for (const who of [null, FOUNDER, ADMIN]) {
    const ok = await call(env, who, 'GET', '/api/settings/headshot/u-f');
    assert.equal(ok.status, 200, 'the uid serves');
    assert.equal(ok.text, 'fay-photo');
    assert.equal(ok.headers.get('cache-control'), 'public, max-age=300');
    assert.equal(ok.headers.get('set-cookie'), null);
    const hidden = await call(env, who, 'GET', '/api/settings/headshot/u-o');
    const none = await call(env, who, 'GET', '/api/settings/headshot/u-missing');
    assert.equal(hidden.status, 404, 'a photo its member hid is not found');
    assert.deepEqual(hidden.json, none.json, 'and reads as an unknown member');
    // A key outside headshots/ is never streamed, even when a row points at one.
    const repointed = await call(env, who, 'GET', '/api/settings/headshot/u-a');
    assert.notEqual(repointed.status, 200);
    assert.ok(!repointed.text.includes('not-a-headshot'), 'the other prefix is not served');
  }
  // The member's own session does not lift their own choice on this public stream.
  const own = await call(env, OTHER, 'GET', '/api/settings/headshot/u-o');
  assert.equal(own.status, 404);
  assert.equal(snapshot(db), before, 'reading a photo writes nothing');
});

test('headshot: the public card\'s rule, a deactivated member and a numeric id read as unknown (D4570-p28 A)', async () => {
  const { env } = await fixture();
  for (const who of [null, FOUNDER, ADMIN]) {
    const none = await call(env, who, 'GET', '/api/settings/headshot/u-missing');
    for (const ref of ['u-g', String(FOUNDER), String(GONE)]) {
      const r = await call(env, who, 'GET', `/api/settings/headshot/${ref}`);
      assert.equal(r.status, 404, `${ref} is not served`);
      assert.deepEqual(r.json, none.json, `${ref} reads as an unknown member`);
      assert.ok(!r.text.includes('-photo'), 'no photo bytes');
    }
  }
});

test('email-change confirm: only the confirm token moves the address, once, before it expires', async () => {
  const { db, env } = await fixture();
  const start = snapshot(db);
  const cases: Array<[unknown, number]> = [
    [{}, 400], [{ token: '' }, 400], [{ token: 'synthetic-unknown' }, 400],
    [{ token: REVOKE }, 400],            // the revoke token is not a confirm token
    [{ token: CONFIRM_EXPIRED }, 400],   // expired
    [{ token: 'synthetic-confirm-used' }, 400], // already confirmed
    [{ token: CONFIRM_SUPERSEDED }, 400],          // revoked before it was confirmed
  ];
  for (const [body, status] of cases) {
    for (const who of [null, OTHER, ADMIN]) {
      const r = await call(env, who, 'POST', '/api/settings/email-change/confirm', body);
      assert.equal(r.status, status, `confirm ${JSON.stringify(body)} as ${who ? WHO[who] : 'no session'}`);
      assertNamesNothing(r.text, 'a confirm refusal');
    }
  }
  assert.equal(snapshot(db), start, 'no refusal writes anything');

  // A session is neither needed nor consulted: another member holding the link confirms that link's change only.
  const ok = await call(env, OTHER, 'POST', '/api/settings/email-change/confirm', { token: CONFIRM });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal(ok.json.email, 'fay.new@example.test');
  const users = db.prepare('SELECT id, email FROM users ORDER BY id').all() as any[];
  assert.equal(users.find((u) => u.id === FOUNDER).email, 'fay.new@example.test');
  assert.equal(users.find((u) => u.id === OTHER).email, 'olu@example.test', 'the caller is untouched');
  const again = await call(env, null, 'POST', '/api/settings/email-change/confirm', { token: CONFIRM });
  assert.equal(again.status, 400, 'a confirm link works once');
});

test('email-change confirm: a new address another account took in the meantime is refused and nothing moves', async () => {
  const { db, env } = await fixture();
  db.exec(`UPDATE users SET email = 'fay.new@example.test' WHERE id = ${ADMIN}`);
  const start = snapshot(db);
  const r = await call(env, null, 'POST', '/api/settings/email-change/confirm', { token: CONFIRM });
  assert.equal(r.status, 409);
  assertNamesNothing(r.text, 'the taken refusal');
  assert.equal(snapshot(db), start);
});

test('email-change revoke: only the revoke token reverts, once, inside its window, and it ends every session', async () => {
  const { db, env } = await fixture();
  const start = snapshot(db);
  const cases: Array<[unknown, number]> = [
    [{}, 400], [{ token: 'synthetic-unknown' }, 400],
    [{ token: CONFIRM }, 400],          // the confirm token is not a revoke token
    [{ token: REVOKE_DONE }, 400],      // already revoked
    [{ token: REVOKE_EXPIRED }, 400],   // window over
  ];
  for (const [body, status] of cases) {
    for (const who of [null, FOUNDER, ADMIN]) {
      const r = await call(env, who, 'POST', '/api/settings/email-change/revoke', body);
      assert.equal(r.status, status, `revoke ${JSON.stringify(body)} as ${who ? WHO[who] : 'no session'}`);
      assertNamesNothing(r.text, 'a revoke refusal');
    }
  }
  assert.equal(snapshot(db), start, 'no refusal writes anything');

  // Confirm, then revoke from the old address's link: the address goes back and the account's sessions end.
  assert.equal((await call(env, null, 'POST', '/api/settings/email-change/confirm', { token: CONFIRM })).status, 200);
  const back = await call(env, null, 'POST', '/api/settings/email-change/revoke', { token: REVOKE });
  assert.equal(back.status, 200, JSON.stringify(back.json));
  const fay = db.prepare(`SELECT email, jwt_min_iat FROM users WHERE id = ${FOUNDER}`).get() as any;
  assert.equal(fay.email, 'fay@example.test');
  assert.ok(Number(fay.jwt_min_iat) > 0, 'sessions minted before the revert are forced out');
  const others = db.prepare(`SELECT id, email, jwt_min_iat FROM users WHERE id != ${FOUNDER} ORDER BY id`).all() as any[];
  assert.ok(others.every((u) => !u.jwt_min_iat), 'no other account is signed out');
  assert.equal((await call(env, null, 'POST', '/api/settings/email-change/revoke', { token: REVOKE })).status, 400, 'once');
  assert.deepEqual(outbound, [], 'no outbound request');
});
