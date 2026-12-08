// #4570 slice 18 (S1 of #4554) — ten single-record routes the ledger left unreviewed, across eight families, on the
// Worker's own routers and the full migrated schema, every person and record synthetic. Run:
//   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
//     --test cloudflare-worker/test/authz_person_records_d4570.test.ts
//
// Each refusal is checked to change nothing (the IC meeting, referral, founder-invite, referral-invite, address-share
// and data-room access tables, the admin audit and the route-written activity), to make no outbound request, and to
// name nothing:
//   * IC minutes (`PATCH /api/ic/meetings/:uid/minutes`): an IC user (admin, investor, partner), then the organiser
//     or an admin.
//   * Investor fit (`GET /api/market-intel/fit/founder/:project_id`): the venture's founder or an admin.
//   * Skills (`GET /api/skills/users/:userId/aggregate`): the person, an admin, or a peer with an active co-founder
//     connection; everyone else gets `not_connected`, the same for a real person and an unknown id.
//   * Referrals (`GET /api/refer-earn/submissions/:uid`, its context): the referrer only; everyone else, an admin
//     included, gets the unknown referral's 404.
//   * Founder invites (`DELETE /api/settings/founder/invites/:id`): a founder, then the inviter only.
//   * Referral invite reminders (`POST /api/email/invites/:id/remind`): the sender only.
//   * Address shares (`DELETE /api/mail/shares/:uid`): one of the pair only; everyone else, an admin included, gets
//     the unknown share's 404.
//   * API usage events (`GET /api/developer/usage/events/:execution_id`): the caller's own; any other gets
//     `unknown_request`, the same as an unknown id.
//   * Shared evidence (`GET /api/data-room/shared/:projectUid/evidence`): an investor in the venture's audience (here,
//     an active data-room grant); an admin gets `support_read_required`; everyone else the unknown room's 404.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import ic from '../src/routes/ic.ts';
import marketIntel from '../src/routes/market_intel.ts';
import skillsRoutes from '../src/routes/skills.ts';
import referEarn from '../src/routes/refer_earn.ts';
import settings from '../src/routes/settings.ts';
import email from '../src/routes/email.ts';
import mailShares from '../src/routes/mail_shares.ts';
import { developerUsage } from '../src/routes/developer_usage.ts';
import dataRoomRoutes from '../src/routes/data_room.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const SECRET = ['d4570', 'person', 'records', 'fixture', 'only', 'key'].join('-'); // A fixture key; never a service credential.
const THIS_TEST = 'cloudflare-worker/test/authz_person_records_d4570.test.ts';

// The parties. ANON is no session at all.
const ANON = null;
const FOUNDER = 1;         // founds venture 20; owns every person-record below; party "low" of share ms-1
const PEER = 2;            // founds venture 30; an active co-founder connection with FOUNDER; party "high" of ms-1
const THIRD_FOUNDER = 3;   // a founder tied to nothing here
const INVESTOR = 4;        // organises IC meeting icm-n; holds an active data-room grant on venture 20
const OTHER_INVESTOR = 5;  // an investor tied to nothing here
const PARTNER = 6;         // an Operating Partner
const ADMIN = 7;
const SUPER = 8;           // the Super Admin
const WHO: Record<number, string> = {
  [FOUNDER]: 'the owner', [PEER]: 'a connected peer', [THIRD_FOUNDER]: 'another founder', [INVESTOR]: 'the investor',
  [OTHER_INVESTOR]: 'another investor', [PARTNER]: 'an Operating Partner', [ADMIN]: 'an admin', [SUPER]: 'the Super Admin',
};
const SIGNED_IN = [FOUNDER, PEER, THIRD_FOUNDER, INVESTOR, OTHER_INVESTOR, PARTNER, ADMIN, SUPER];

// Markers a leak check can find. None is a real person, company or document.
const LEAKS = ['Numbat', 'numbat', 'NUMBAT'];

const ROUTES: Record<string, string[]> = {
  ic: ['PATCH /api/ic/meetings/:uid/minutes'],
  'market-intel': ['GET /api/market-intel/fit/founder/:project_id'],
  skills: ['GET /api/skills/users/:userId/aggregate'],
  'refer-earn': ['GET /api/refer-earn/submissions/:uid', 'POST /api/refer-earn/submissions/:uid/context'],
  settings: ['DELETE /api/settings/founder/invites/:id'],
  email: ['POST /api/email/invites/:id/remind'],
  mail: ['DELETE /api/mail/shares/:uid'],
  developer: ['GET /api/developer/usage/events/:execution_id'],
  'data-room': ['GET /api/data-room/shared/:projectUid/evidence'],
};

const pending: Promise<unknown>[] = [];
const ctx: any = { waitUntil(p: Promise<unknown>) { pending.push(p); }, passThroughOnException() {} };
// The Worker's mounts (index.ts).
const app = new Hono<any>();
app.route('/api/ic', ic);
app.route('/api/market-intel', marketIntel);
app.route('/api/skills', skillsRoutes);
app.route('/api/refer-earn', referEarn);
app.route('/api/settings', settings);
app.route('/api/email', email);
app.route('/api/mail', mailShares);
app.route('/api/developer/usage', developerUsage);
app.route('/api/data-room', dataRoomRoutes);
// As app.onError: a mapped refusal answers its own status; anything else is a 500, never a pass.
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
// A fixed clock (D5614): every stored timestamp is synthetic. Grants and invites expire far after it.
const AT = '2026-11-20T12:00:00.000Z';
const LATER = '2099-01-01T00:00:00.000Z';

/** A fresh, seeded Worker: every person and record is synthetic. */
function fixture() {
  const db = migratedDatabase();
  db.exec(`INSERT INTO users (id, uid, name, email, role, founder_id, partner_id, is_active) VALUES
    (${FOUNDER},'u-f','Fay Founder','fay@example.test','founder',101,NULL,1),
    (${PEER},'u-p','Pia Peer','pia@example.test','founder',102,NULL,1),
    (${THIRD_FOUNDER},'u-tf','Tia Third','tia@example.test','founder',103,NULL,1),
    (${INVESTOR},'u-inv','Ivy Investor','ivy@example.test','investor',NULL,NULL,1),
    (${OTHER_INVESTOR},'u-inv2','Ira Investor','ira@example.test','investor',NULL,NULL,1),
    (${PARTNER},'u-op','Opal Partner','opal@example.test','partner',NULL,112,1),
    (${ADMIN},'u-adm','Abe Admin','abe@example.test','admin',NULL,NULL,1),
    (${SUPER},'u-sup','Sue Super','sue@example.test','admin',NULL,NULL,1);
  INSERT INTO super_admins (user_id) VALUES (${SUPER});
  INSERT INTO projects (id, uid, name, founder_id) VALUES (20, 'p-n', 'Numbat venture', 101), (30, 'p-else', 'Elsewhere venture', 102);
  INSERT INTO cofounder_connections (id, uid, user_a_id, user_b_id, status, created_at, updated_at) VALUES
    (600, 'cc-1', ${FOUNDER}, ${PEER}, 'active', '${AT}', '${AT}');
  INSERT INTO ic_meetings (id, uid, title, start_at, organizer_user_id, status, created_at, updated_at) VALUES
    (700, 'icm-n', 'Numbat IC', '${AT}', ${INVESTOR}, 'scheduled', '${AT}', '${AT}');
  INSERT INTO referral_submissions (id, uid, referrer_user_id, category, referred_name, context, status, created_at, updated_at) VALUES
    (710, 'rs-own', ${FOUNDER}, 'startup', 'Numbat Robotics', 'Numbat private context', 'more_info_needed', '${AT}', '${AT}');
  INSERT INTO founder_invites (id, project_id, inviter_user_id, invitee_email, invitee_name, role, token_hash, created_at, expires_at) VALUES
    (720, 20, ${FOUNDER}, 'numbat.cofounder@example.test', 'Numbat Cofounder', 'cofounder', 'hash-720', '${AT}', '${LATER}');
  INSERT INTO referral_invites (id, sender_user_id, recipient_email, recipient_name, referral_code, status, sent_at) VALUES
    (730, ${FOUNDER}, 'numbat.friend@example.test', 'Numbat Friend', 'REF-N', 'sent', '${AT}');
  INSERT INTO mail_address_shares (id, uid, user_low, user_high, source_kind, source_ref, low_shared_at, created_at, updated_at) VALUES
    (740, 'ms-1', ${FOUNDER}, ${PEER}, 'match', 'cc-1', '${AT}', '${AT}', '${AT}');
  INSERT INTO api_usage_events (id, execution_id, user_id, surface, operation, outcome, duration_ms, created_at) VALUES
    (750, 'ex-own', ${FOUNDER}, 'api', 'numbat.read', 'ok', 12, '${AT}');
  INSERT INTO data_room_grants (id, uid, project_id, investor_user_id, granted_by_user_id, status, expires_at, created_at, updated_at) VALUES
    (760, 'g-n', 20, ${INVESTOR}, ${FOUNDER}, 'active', '${LATER}', '${AT}', '${AT}');`);
  const env: any = {
    DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', RATE_LIMITS: memKV(), TOKENS: memKV(),
    APP_URL: 'https://unit.test', PUBLIC_BASE_URL: 'https://unit.test',
  };
  async function call(who: number | null, method: string, path: string, body?: unknown) {
    const read = method === 'GET';
    const res = await app.fetch(new Request(`https://unit.test${path}`, {
      method,
      headers: { ...(who ? { authorization: `Bearer ${sessions[who]}` } : {}), ...(read ? {} : { 'content-type': 'application/json' }) },
      body: read ? undefined : JSON.stringify(body ?? {}),
    // A fresh limiter per request: this suite is about gates, and the limiter would otherwise answer 429 first.
    }), { ...env, RATE_LIMITS: memKV() }, ctx);
    await Promise.all(pending.splice(0));
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, text, json };
  }
  /** Everything a refused route could have changed. */
  const snapshot = () => JSON.stringify([
    db.prepare('SELECT * FROM ic_meetings ORDER BY rowid').all(),
    db.prepare('SELECT * FROM referral_submissions ORDER BY rowid').all(),
    db.prepare('SELECT * FROM referral_submission_events ORDER BY rowid').all(),
    db.prepare('SELECT * FROM founder_invites ORDER BY rowid').all(),
    db.prepare('SELECT * FROM referral_invites ORDER BY rowid').all(),
    db.prepare('SELECT * FROM mail_address_shares ORDER BY rowid').all(),
    db.prepare('SELECT * FROM data_room_access_log ORDER BY rowid').all(),
    db.prepare('SELECT COUNT(*) AS n FROM admin_audit_log').get(),
    // The app-wide request log writes its own `http_*` row for every request, refused or not: not the route's write.
    db.prepare("SELECT COUNT(*) AS n FROM activity_logs WHERE action NOT LIKE 'http\\_%' ESCAPE '\\'").get(),
  ]);
  return { db, env, call, snapshot };
}

const named = (r: { text: string }) => LEAKS.filter((l) => r.text.includes(l));

before(async () => {
  realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: any, init: any = {}) => {
    outbound.push(`${init?.method ?? 'GET'} ${String(url instanceof Request ? url.url : url)}`);
    return Response.json({ error: 'not a fixture path' }, { status: 404 });
  }) as typeof fetch;
  for (const id of SIGNED_IN) sessions[id] = await jwt({ user_id: id });
});
after(() => {
  if (realFetch) globalThis.fetch = realFetch;
  removeMigratedDatabases();
});

/** Every signed-in account but `allowed` gets exactly the answer an unknown record gets, names nothing, changes nothing. */
async function refusedLikeUnknown(f: ReturnType<typeof fixture>, method: string, path: string, missing: string, allowed: number[], body?: unknown) {
  const before = f.snapshot();
  assert.equal((await f.call(ANON, method, path, body)).status, 401, `${method} ${path}: no session`);
  const probe = SIGNED_IN.find((w) => !allowed.includes(w))!;
  const unknown = await f.call(probe, method, missing, body);
  for (const who of SIGNED_IN.filter((w) => !allowed.includes(w))) {
    const res = await f.call(who, method, path, body);
    assert.deepEqual([res.status, res.text], [unknown.status, unknown.text], `${method} ${path}: ${WHO[who]} can tell the record exists`);
    assert.deepEqual(named(res), [], `${method} ${path}: ${WHO[who]}'s refusal names the record`);
  }
  assert.equal(f.snapshot(), before, `${method} ${path}: a refusal changed a row`);
  return unknown;
}

test('#4570 slice 18: the suite covers each route it names, and each is verified by it', () => {
  for (const [family, routes] of Object.entries(ROUTES)) {
    const ledger = JSON.parse(readFileSync(new URL(`../../scripts/baselines/auth-inventory/%252Fapi%252F${family}.json`, import.meta.url), 'utf8'));
    const mine = Object.entries<any>(ledger).filter(([, e]) => e.test === THIS_TEST).map(([k]) => k).sort();
    assert.deepEqual(mine, [...routes].sort(), family);
    for (const key of routes) assert.equal(ledger[key].state, 'verified', key);
  }
});

test('#4570 slice 18: IC minutes are an IC user\'s, then the organiser\'s or an admin\'s; nothing changes for anyone else', async () => {
  const f = fixture();
  const before = f.snapshot();
  const path = '/api/ic/meetings/icm-n/minutes';
  const body = { minutes: 'Minutes of some length' };
  assert.equal((await f.call(ANON, 'PATCH', path, body)).status, 401);
  // A founder is refused by role, the same for a real meeting and an unknown one.
  for (const who of [FOUNDER, PEER, THIRD_FOUNDER]) {
    const real = await f.call(who, 'PATCH', path, body);
    const none = await f.call(who, 'PATCH', '/api/ic/meetings/icm-none/minutes', body);
    assert.equal(real.status, 403, WHO[who]);
    assert.deepEqual([real.status, real.text], [none.status, none.text], `${WHO[who]} can tell the meeting exists`);
  }
  // Another IC user is refused the meeting and names nothing of it; an unknown meeting is 404.
  for (const who of [OTHER_INVESTOR, PARTNER]) {
    const res = await f.call(who, 'PATCH', path, body);
    assert.equal(res.status, 403, `${WHO[who]} got ${res.status}`);
    assert.deepEqual(named(res), []);
    assert.equal((await f.call(who, 'PATCH', '/api/ic/meetings/icm-none/minutes', body)).status, 404);
  }
  assert.equal(f.snapshot(), before, 'a refused minutes write changed a row');
  for (const who of [INVESTOR, ADMIN, SUPER]) {
    const res = await f.call(who, 'PATCH', path, { minutes: `Recorded by ${who}` });
    assert.equal(res.status, 200, `${WHO[who]}: ${res.text.slice(0, 160)}`);
    assert.equal(f.db.prepare("SELECT minutes FROM ic_meetings WHERE uid = 'icm-n'").get().minutes, `Recorded by ${who}`);
  }
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 18: a venture\'s investor fit is its founder\'s or an admin\'s', async () => {
  const f = fixture();
  const path = '/api/market-intel/fit/founder/20';
  assert.equal((await f.call(ANON, 'GET', path)).status, 401);
  for (const who of SIGNED_IN.filter((w) => ![FOUNDER, ADMIN, SUPER].includes(w))) {
    const res = await f.call(who, 'GET', path);
    assert.equal(res.status, 403, `${WHO[who]} got ${res.status} ${res.text.slice(0, 120)}`);
    assert.deepEqual(named(res), []);
  }
  assert.equal((await f.call(OTHER_INVESTOR, 'GET', '/api/market-intel/fit/founder/999')).status, 404, 'an unknown venture');
  for (const who of [FOUNDER, ADMIN, SUPER]) {
    const res = await f.call(who, 'GET', path);
    assert.equal(res.status, 200, `${WHO[who]}: ${res.text.slice(0, 160)}`);
    assert.ok(Array.isArray(res.json.matches));
  }
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 18: a person\'s skills read by themselves, an admin or a connected peer; anyone else gets not_connected, real or not', async () => {
  const f = fixture();
  const path = `/api/skills/users/${FOUNDER}/aggregate`;
  assert.equal((await f.call(ANON, 'GET', path)).status, 401);
  const unknown = await f.call(THIRD_FOUNDER, 'GET', '/api/skills/users/9999/aggregate');
  assert.equal(unknown.status, 403);
  assert.equal(unknown.json.error, 'not_connected');
  for (const who of [THIRD_FOUNDER, INVESTOR, OTHER_INVESTOR, PARTNER]) {
    const res = await f.call(who, 'GET', path);
    assert.deepEqual([res.status, res.text], [unknown.status, unknown.text], `${WHO[who]} can tell the person exists`);
  }
  for (const who of [FOUNDER, PEER, ADMIN, SUPER]) {
    const res = await f.call(who, 'GET', path);
    assert.equal(res.status, 200, `${WHO[who]}: ${res.text.slice(0, 160)}`);
    assert.equal(res.json.user_id, FOUNDER);
  }
  // A connection that is not active connects no one.
  f.db.exec("UPDATE cofounder_connections SET status = 'pending_nda' WHERE id = 600");
  assert.equal((await f.call(PEER, 'GET', path)).status, 403, 'a pending connection read the peer\'s skills');
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 18: a referral and its context are the referrer\'s only; everyone else gets the unknown referral\'s 404', async () => {
  const f = fixture();
  await refusedLikeUnknown(f, 'GET', '/api/refer-earn/submissions/rs-own', '/api/refer-earn/submissions/rs-none', [FOUNDER]);
  await refusedLikeUnknown(f, 'POST', '/api/refer-earn/submissions/rs-own/context', '/api/refer-earn/submissions/rs-none/context', [FOUNDER],
    { note: 'More detail of some length' });
  const read = await f.call(FOUNDER, 'GET', '/api/refer-earn/submissions/rs-own');
  assert.equal(read.status, 200, read.text);
  const ctxRes = await f.call(FOUNDER, 'POST', '/api/refer-earn/submissions/rs-own/context', { note: 'More detail of some length' });
  assert.equal(ctxRes.status, 200, ctxRes.text);
  assert.match(f.db.prepare("SELECT context FROM referral_submissions WHERE uid = 'rs-own'").get().context, /More detail of some length/);
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 18: a founder invite is revoked by a founder who sent it; another founder gets the unknown invite\'s 404', async () => {
  const f = fixture();
  const before = f.snapshot();
  const path = '/api/settings/founder/invites/720';
  assert.equal((await f.call(ANON, 'DELETE', path)).status, 401);
  // A non-founder is refused by role, the same for a real invite and an unknown one.
  for (const who of [INVESTOR, OTHER_INVESTOR, PARTNER, ADMIN, SUPER]) {
    const real = await f.call(who, 'DELETE', path);
    const none = await f.call(who, 'DELETE', '/api/settings/founder/invites/799');
    assert.equal(real.status, 403, WHO[who]);
    assert.deepEqual([real.status, real.text], [none.status, none.text], `${WHO[who]} can tell the invite exists`);
  }
  // Another founder gets exactly what an unknown invite gets.
  const unknown = await f.call(PEER, 'DELETE', '/api/settings/founder/invites/799');
  for (const who of [PEER, THIRD_FOUNDER]) {
    const res = await f.call(who, 'DELETE', path);
    assert.deepEqual([res.status, res.text], [unknown.status, unknown.text], `${WHO[who]} can tell the invite exists`);
  }
  assert.equal(f.snapshot(), before, 'a refused revoke changed a row');
  const ok = await f.call(FOUNDER, 'DELETE', path);
  assert.equal(ok.status, 200, ok.text);
  assert.ok(f.db.prepare('SELECT revoked_at FROM founder_invites WHERE id = 720').get().revoked_at, 'the inviter\'s revoke is stored');
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 18: a referral invite is reminded by its sender only; nothing is sent or changed for anyone else', async () => {
  const f = fixture();
  const before = f.snapshot();
  const path = '/api/email/invites/730/remind';
  assert.equal((await f.call(ANON, 'POST', path)).status, 401);
  for (const who of SIGNED_IN.filter((w) => w !== FOUNDER)) {
    const res = await f.call(who, 'POST', path);
    assert.equal(res.status, 403, `${WHO[who]} got ${res.status} ${res.text.slice(0, 120)}`);
    assert.deepEqual(named(res), []);
  }
  assert.equal((await f.call(OTHER_INVESTOR, 'POST', '/api/email/invites/799/remind')).status, 404, 'an unknown invite');
  assert.equal(f.snapshot(), before, 'a refused reminder changed a row');
  assert.deepEqual(outbound.splice(0), [], 'a refused reminder sent mail');
  // The sender passes the gate and stops at the next check (no referral code on the account), so nothing is sent here.
  const own = await f.call(FOUNDER, 'POST', path);
  assert.equal(own.status, 400, own.text);
  assert.match(own.json.error, /Referral code missing/);
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 18: an address share is revoked by one of its pair only; everyone else gets the unknown share\'s 404', async () => {
  const f = fixture();
  await refusedLikeUnknown(f, 'DELETE', '/api/mail/shares/ms-1', '/api/mail/shares/ms-none', [FOUNDER, PEER]);
  // The other member has not shared, so they have nothing to revoke; the sharer revokes their own.
  const peer = await f.call(PEER, 'DELETE', '/api/mail/shares/ms-1');
  assert.equal(peer.status, 409, peer.text);
  const own = await f.call(FOUNDER, 'DELETE', '/api/mail/shares/ms-1');
  assert.equal(own.status, 200, own.text);
  assert.ok(f.db.prepare("SELECT low_revoked_at FROM mail_address_shares WHERE uid = 'ms-1'").get().low_revoked_at);
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 18: an API usage event is its caller\'s own; any other answers unknown_request, as an unknown id does', async () => {
  const f = fixture();
  await refusedLikeUnknown(f, 'GET', '/api/developer/usage/events/ex-own', '/api/developer/usage/events/ex-none', [FOUNDER]);
  const own = await f.call(FOUNDER, 'GET', '/api/developer/usage/events/ex-own');
  assert.equal(own.status, 200, own.text);
  assert.equal(own.json.event.execution_id, 'ex-own');
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 18: a venture\'s shared evidence is read by its investor audience; an admin needs a support read; everyone else gets the unknown room\'s 404', async () => {
  const f = fixture();
  const before = f.snapshot();
  const path = '/api/data-room/shared/p-n/evidence';
  assert.equal((await f.call(ANON, 'GET', path)).status, 401);
  const unknown = await f.call(OTHER_INVESTOR, 'GET', '/api/data-room/shared/p-none/evidence');
  assert.equal(unknown.status, 404);
  // The venture's own founder is not its investor audience either.
  for (const who of [FOUNDER, PEER, THIRD_FOUNDER, OTHER_INVESTOR, PARTNER]) {
    const res = await f.call(who, 'GET', path);
    assert.deepEqual([res.status, res.text], [unknown.status, unknown.text], `${WHO[who]} can tell the room exists`);
  }
  for (const who of [ADMIN, SUPER]) {
    const res = await f.call(who, 'GET', path);
    assert.equal(res.status, 403, WHO[who]);
    assert.equal(res.json.error ?? res.json.code, 'support_read_required');
  }
  assert.equal(f.snapshot(), before, 'a refused evidence read changed a row');
  // The investor with an active grant reads; a lapsed grant reads nothing.
  const ok = await f.call(INVESTOR, 'GET', path);
  assert.equal(ok.status, 200, ok.text);
  f.db.exec("UPDATE data_room_grants SET status = 'revoked' WHERE id = 760");
  assert.deepEqual([(await f.call(INVESTOR, 'GET', path)).status], [404], 'a revoked grant read the evidence');
  assert.deepEqual(outbound.splice(0), []);
});
