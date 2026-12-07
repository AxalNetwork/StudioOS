// #4570 slice 22 (S1 of #4554) — the last record-owning ledger routes: learning media (a course cover, an item's
// video and its captions), the Help Center's guide view and feedback, an assistant consent's deny, a shared deck's
// NDA, the `/api/items` aliases, and the connector "notify me" signup on both of its mounts. On the Worker's own
// routers and the full migrated schema, every person and record synthetic. Run:
//   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
//     --test cloudflare-worker/test/authz_member_records_d4570.test.ts
//
// Each refusal is checked to name nothing and to change nothing the route could write; every outbound request is
// recorded and the suite expects none.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import learningRoutes from '../src/routes/learning.ts';
import { learningVideo } from '../src/routes/learning_video.ts';
import helpCenterRoutes from '../src/routes/help_center.ts';
import { mcpConsent } from '../src/routes/mcp_consent.ts';
import deckShareActions from '../src/routes/deck_share_actions.ts';
import { mintSignedToken } from '../src/routes/decks.ts';
import watchlistRoutes from '../src/routes/watchlist.ts';
import integrations from '../src/routes/integrations.ts';
import { consentKey } from '../src/mcp/oauth.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const SECRET = ['d4570', 'member', 'records', 'fixture', 'only', 'key'].join('-'); // A fixture key; never a service credential.
const THIS_TEST = 'cloudflare-worker/test/authz_member_records_d4570.test.ts';

const ANON = null;
const MEMBER = 1;          // enrolled in program pg-1; owns watchlist item 300 (as an investor below, user 4)
const OTHER = 2;           // a founder enrolled in nothing
const ADMIN = 3;           // a plain admin
const INVESTOR = 4;        // owns watchlist item 300
const SUPER = 5;           // the Super Admin
const SUPPORT = 6;         // a support session acting as MEMBER (impersonated_by ADMIN)
const WHO: Record<number, string> = {
  [MEMBER]: 'an enrolled member', [OTHER]: 'another founder', [ADMIN]: 'an admin', [INVESTOR]: 'an investor',
  [SUPER]: 'the Super Admin', [SUPPORT]: 'a support session',
};
const LEAKS = ['Numbat', 'numbat', 'NUMBAT'];

const ROUTES = {
  learning: [
    'GET /api/learning/courses/:uid/cover/:filename', 'GET /api/learning/items/:uid/captions/:lang', 'GET /api/learning/items/:uid/video',
  ],
  help: ['POST /api/help/guides/:area/:guide/view', 'PUT /api/help/guides/:area/:guide/feedback'],
  mcp: ['POST /api/mcp/consent/:id/deny'],
  decks: ['GET /api/decks/share/:token/nda'],
  items: ['DELETE /api/items/:id', 'GET /api/items', 'POST /api/items'],
  connectors: ['POST /api/connectors/:provider/notify-me'],
  integrations: ['POST /api/integrations/:provider/notify-me'],
};

// A fixed clock (D5614): every stored timestamp is synthetic.
const AT = '2026-11-20 12:00:00';
const FAR = '2099-01-01 00:00:00';          // a share link's expiry, far after any run
const PARKED_AT = 4_102_444_800_000;        // a parked consent's createdAt (2100-01-01): never older than its TTL
const COVER = 'cover-0123abcd-0123-4abc-8def-0123456789ab.png';
const REQ = 'a'.repeat(32), REQ2 = 'b'.repeat(32), REQ_NONE = 'c'.repeat(32);

const pending: Promise<unknown>[] = [];
const ctx: any = { waitUntil(p: Promise<unknown>) { pending.push(p); }, passThroughOnException() {} };
// The Worker's mounts (index.ts), in its order.
const app = new Hono<any>();
app.route('/api/help', helpCenterRoutes);
app.route('/api/connectors', integrations);
app.route('/api/integrations', integrations);
app.route('/api/mcp/consent', mcpConsent);
app.route('/api/decks', deckShareActions);
app.route('/api/learning', learningRoutes);
app.route('/api/learning', learningVideo);
app.route('/api', watchlistRoutes);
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

/** R2, in memory: an object's bytes and type, nothing more. */
function fakeR2(objects: Record<string, string>) {
  const m = new Map(Object.entries(objects).map(([k, v]) => [k, new TextEncoder().encode(v)]));
  return {
    async head(key: string) { const b = m.get(key); return b ? { size: b.length, httpMetadata: { contentType: 'video/mp4' } } : null; },
    async get(key: string) { const b = m.get(key); return b ? { body: new Blob([b]).stream(), size: b.length } : null; },
    async put() { return null; }, async delete() {},
  };
}

function fixture(over: Record<string, unknown> = {}) {
  const db = migratedDatabase();
  db.exec(`INSERT INTO users (id, uid, name, email, role, founder_id, is_active) VALUES
    (${MEMBER},'u-m','Mia Member','mia@example.test','founder',101,1),
    (${OTHER},'u-o','Olu Other','olu@example.test','founder',102,1),
    (${ADMIN},'u-a','Abe Admin','abe@example.test','admin',NULL,1),
    (${INVESTOR},'u-i','Ivy Investor','ivy@example.test','investor',NULL,1),
    (${SUPER},'u-s','Sue Super','sue@example.test','admin',NULL,1);
  INSERT INTO super_admins (user_id) VALUES (${SUPER});
  INSERT INTO projects (id, uid, name, founder_id) VALUES (20, 'p-n', 'Numbat venture', 101), (30, 'p-e', 'Elsewhere venture', 102);
  INSERT INTO learning_items (id, uid, kind, title, video_source, r2_key, visibility, status, created_by, created_at, updated_at) VALUES
    (10, 'it-open', 'video', 'Open lesson', 'r2', 'learning/items/it-open/v.mp4', 'open', 'published', ${SUPER}, '${AT}', '${AT}'),
    (11, 'it-draft', 'video', 'Numbat draft lesson', 'r2', 'learning/items/it-draft/v.mp4', 'open', 'draft', ${SUPER}, '${AT}', '${AT}'),
    (12, 'it-prog', 'video', 'Numbat program lesson', 'r2', 'learning/items/it-prog/v.mp4', 'program', 'published', ${SUPER}, '${AT}', '${AT}');
  INSERT INTO learning_courses (id, uid, slug, title, visibility, status, created_by, created_at, updated_at) VALUES
    (40, 'co-pub', 'co-pub', 'Published course', 'open', 'published', ${SUPER}, '${AT}', '${AT}'),
    (41, 'co-draft', 'co-draft', 'Numbat draft course', 'open', 'draft', ${SUPER}, '${AT}', '${AT}');
  INSERT INTO learning_programs (id, uid, name, status, created_by, created_at, updated_at) VALUES (50, 'pg-1', 'Numbat program', 'published', ${SUPER}, '${AT}', '${AT}');
  INSERT INTO learning_program_contents (program_id, subject_kind, subject_uid, created_at) VALUES (50, 'item', 'it-prog', '${AT}');
  INSERT INTO learning_enrollments (program_id, user_id, enrolled_by, enrolled_at, status, updated_at) VALUES (50, ${MEMBER}, ${SUPER}, '${AT}', 'active', '${AT}');
  INSERT INTO pitch_decks (id, project_id, slides, title, created_at) VALUES (500, 20, '[]', 'Numbat deck', '${AT}'), (501, 30, '[]', 'Elsewhere deck', '${AT}');
  INSERT INTO watchlist_items (id, uid, owner_user_id, project_id, thesis, status, tags_json, created_at, updated_at) VALUES
    (300, 'wl-own', ${INVESTOR}, 20, 'Numbat thesis', 'watching', '[]', '${AT}', '${AT}');
  INSERT INTO integration_waitlist (user_id, provider_key, notes, created_at) VALUES (${OTHER}, 'carta', 'Numbat note', '${AT}');`);
  const files = fakeR2({
    'learning/items/it-open/v.mp4': 'open-bytes', 'learning/items/it-draft/v.mp4': 'Numbat draft bytes',
    'learning/items/it-prog/v.mp4': 'Numbat program bytes',
    [`learning/courses/co-pub/covers/${COVER}`]: 'pub-cover', [`learning/courses/co-draft/covers/${COVER}`]: 'Numbat draft cover',
  });
  const oauth = memKV();
  const env: any = {
    DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', RATE_LIMITS: memKV(), TOKENS: memKV(),
    APP_URL: 'https://unit.test', PUBLIC_BASE_URL: 'https://unit.test', FILES: files,
    MCP_SERVER_ENABLED: 'true', OAUTH_KV: oauth, ...over,
  };
  async function call(who: number | null, method: string, path: string, body?: unknown) {
    const read = method === 'GET';
    const res = await app.fetch(new Request(`https://unit.test${path}`, {
      method,
      headers: { ...(who ? { authorization: `Bearer ${sessions[who]}` } : {}), ...(read ? {} : { 'content-type': 'application/json' }) },
      body: read ? undefined : JSON.stringify(body ?? {}),
    }), { ...env, RATE_LIMITS: memKV() }, ctx);
    await Promise.all(pending.splice(0));
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, text, json };
  }
  return { db, env, oauth, call };
}

const named = (r: { text: string }) => LEAKS.filter((l) => r.text.includes(l));

before(async () => {
  realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: any, init: any = {}) => {
    outbound.push(`${init?.method ?? 'GET'} ${String(url instanceof Request ? url.url : url)}`);
    return Response.json({ error: 'not a fixture path' }, { status: 404 });
  }) as typeof fetch;
  for (const id of [MEMBER, OTHER, ADMIN, INVESTOR, SUPER]) sessions[id] = await jwt({ user_id: id });
  sessions[SUPPORT] = await jwt({ user_id: MEMBER, impersonated_by: ADMIN });
});
after(() => {
  if (realFetch) globalThis.fetch = realFetch;
  removeMigratedDatabases();
});

test('#4570 slice 22: the suite covers each family route the ledger left unreviewed, and each names this suite', () => {
  for (const [family, routes] of Object.entries(ROUTES)) {
    const ledger = JSON.parse(readFileSync(new URL(`../../scripts/baselines/auth-inventory/%252Fapi%252F${family}.json`, import.meta.url), 'utf8'));
    for (const route of routes) {
      assert.ok(ledger[route], `${route} is not in the ${family} ledger`);
      assert.equal(ledger[route].state, 'verified', `${route} is not verified`);
      assert.equal(ledger[route].test, THIS_TEST, `${route} does not name this suite`);
    }
  }
});

test('#4570 slice 22: learning media answers only a subject the caller can see; a hidden one is the unknown one\'s 404', async () => {
  const f = fixture();
  // A course cover: a published course's to anyone, a draft's to the Super Admin only.
  for (const who of [ANON, OTHER, ADMIN]) {
    assert.equal((await f.call(who, 'GET', `/api/learning/courses/co-pub/cover/${COVER}`)).status, 200, `published cover: ${who}`);
    const draft = await f.call(who, 'GET', `/api/learning/courses/co-draft/cover/${COVER}`);
    assert.equal(draft.status, 404, `draft cover: ${who === null ? 'no session' : WHO[who]}`);
    assert.deepEqual(named(draft), []);
  }
  assert.equal((await f.call(SUPER, 'GET', `/api/learning/courses/co-draft/cover/${COVER}`)).status, 200);
  assert.equal((await f.call(ANON, 'GET', `/api/learning/courses/co-none/cover/${COVER}`)).status, 404);

  // An item's video and captions need a session, then a subject the caller can see.
  for (const path of ['/api/learning/items/it-open/video', '/api/learning/items/it-open/captions/en']) {
    assert.equal((await f.call(ANON, 'GET', path)).status, 401, path);
  }
  for (const who of [MEMBER, OTHER, ADMIN]) {
    assert.equal((await f.call(who, 'GET', '/api/learning/items/it-open/video')).status, 200, `open video: ${WHO[who]}`);
    for (const uid of ['it-draft', 'it-none']) {
      const v = await f.call(who, 'GET', `/api/learning/items/${uid}/video`);
      assert.equal(v.status, 404, `${uid} video: ${WHO[who]}`);
      assert.deepEqual(named(v), []);
    }
  }
  assert.equal((await f.call(SUPER, 'GET', '/api/learning/items/it-draft/video')).status, 200, 'the Super Admin previews a draft');
  // A program lesson: never to someone outside its program, a plain admin included.
  for (const who of [OTHER, ADMIN]) {
    const v = await f.call(who, 'GET', '/api/learning/items/it-prog/video');
    assert.equal(v.status, 404, `program video: ${WHO[who]}`);
    assert.deepEqual(named(v), []);
  }

  // Captions: the access check answers before Stream is asked; with no Stream configured, a visible item is 503.
  for (const who of [MEMBER, OTHER, ADMIN]) {
    assert.equal((await f.call(who, 'GET', '/api/learning/items/it-open/captions/en')).status, 503, `open captions: ${WHO[who]}`);
    assert.equal((await f.call(who, 'GET', '/api/learning/items/it-draft/captions/en')).status, 404, `draft captions: ${WHO[who]}`);
  }
  assert.equal((await f.call(MEMBER, 'GET', '/api/learning/items/it-prog/captions/en')).status, 503, 'an enrolled member passes the gate');
  for (const who of [OTHER, ADMIN]) {
    assert.equal((await f.call(who, 'GET', '/api/learning/items/it-prog/captions/en')).status, 404, `program captions: ${WHO[who]}`);
  }
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 22: a guide view and a guide answer are the caller\'s own; one view counts once a day per person', async () => {
  const f = fixture();
  const guide = '/api/help/guides/founders/getting-started';
  assert.equal((await f.call(ANON, 'POST', `${guide}/view`)).status, 401);
  assert.equal((await f.call(ANON, 'PUT', `${guide}/feedback`, { answer: 'yes' })).status, 401);
  assert.equal((await f.call(MEMBER, 'POST', '/api/help/guides/../view')).status, 404);

  assert.equal((await f.call(MEMBER, 'POST', `${guide}/view`)).json.counted, true);
  assert.equal((await f.call(MEMBER, 'POST', `${guide}/view`)).json.counted, false, 'a second view the same day counts nothing');
  assert.equal((await f.call(OTHER, 'POST', `${guide}/view`)).json.counted, true);
  assert.equal((f.db.prepare("SELECT SUM(views) AS n FROM help_guide_views WHERE anchor = 'founders/getting-started'").get() as any).n, 2);
  assert.deepEqual((f.db.prepare('SELECT user_id FROM help_guide_view_marks ORDER BY user_id').all() as any[]).map((r) => r.user_id), [MEMBER, OTHER]);

  assert.equal((await f.call(MEMBER, 'PUT', `${guide}/feedback`, { answer: 'yes' })).status, 200);
  const theirs = await f.call(OTHER, 'PUT', `${guide}/feedback`, { answer: 'no', missing: 'An example' });
  assert.equal(theirs.status, 200);
  const rows = f.db.prepare('SELECT user_id, answer, missing FROM help_guide_feedback ORDER BY user_id').all() as any[];
  assert.deepEqual(rows.map((r) => [r.user_id, r.answer, r.missing]), [[MEMBER, 'yes', null], [OTHER, 'no', 'An example']],
    'one person\'s answer changed another\'s');
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 22: an assistant consent is denied once, by a signed-in person who is not a support session', async () => {
  const parked = (state: string) => JSON.stringify({
    authRequest: { responseType: 'code', clientId: 'client-x', redirectUri: 'https://assistant.example.test/callback', scope: [], state }, createdAt: PARKED_AT,
  });
  const off = fixture({ MCP_SERVER_ENABLED: 'false' });
  await off.oauth.put(consentKey(REQ), parked('s1'));
  assert.equal((await off.call(MEMBER, 'POST', `/api/mcp/consent/${REQ}/deny`)).status, 404, 'off: answers as no route');

  const f = fixture();
  await f.oauth.put(consentKey(REQ), parked('s1'));
  await f.oauth.put(consentKey(REQ2), parked('s2'));
  assert.equal((await f.call(ANON, 'POST', `/api/mcp/consent/${REQ}/deny`)).status, 401);
  const support = await f.call(SUPPORT, 'POST', `/api/mcp/consent/${REQ}/deny`);
  assert.equal(support.status, 403, support.text);
  assert.ok(await f.oauth.get(consentKey(REQ)), 'a refused support session spent the request');
  assert.equal((await f.call(MEMBER, 'POST', `/api/mcp/consent/${REQ_NONE}/deny`)).status, 410, 'an unknown request');
  assert.equal((await f.call(MEMBER, 'POST', '/api/mcp/consent/not-an-id/deny')).status, 410, 'a malformed id');

  const denied = await f.call(MEMBER, 'POST', `/api/mcp/consent/${REQ}/deny`);
  assert.equal(denied.status, 200, denied.text);
  const to = new URL(denied.json.redirectTo);
  assert.deepEqual([to.host, to.searchParams.get('error'), to.searchParams.get('state')], ['assistant.example.test', 'access_denied', 's1']);
  assert.equal(await f.oauth.get(consentKey(REQ)), null, 'the request was not spent');
  assert.equal((await f.call(MEMBER, 'POST', `/api/mcp/consent/${REQ}/deny`)).status, 409, 'a request answers once');
  assert.ok(await f.oauth.get(consentKey(REQ2)), 'denying one request spent another');
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 22: a shared deck\'s NDA opens only through that deck\'s own live link', async () => {
  const f = fixture();
  const sha = async (s: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
  const live = await mintSignedToken(f.env, 'deck:500:v1', 3600, null);
  const revoked = await mintSignedToken(f.env, 'deck:500:v1', 3600, null);
  const crossed = await mintSignedToken(f.env, 'deck:501:v1', 3600, null);
  const unstored = await mintSignedToken(f.env, 'deck:500:v1', 3600, null);
  const foreign = await mintSignedToken({ ...f.env, JWT_SECRET: 'another-key-'.repeat(3) }, 'deck:500:v1', 3600, null);
  f.db.prepare(`INSERT INTO pitch_deck_share_tokens (deck_id, token_hash, expires_at, allow_forwarding, revoked_at, created_at) VALUES
    (500, ?, '${FAR}', 1, NULL, '${AT}'), (500, ?, '${FAR}', 1, '${AT}', '${AT}'), (500, ?, '${FAR}', 1, NULL, '${AT}')`)
    .run(await sha(live), await sha(revoked), await sha(crossed));
  for (const [label, token] of [['revoked', revoked], ['signed for another deck than its row', crossed],
    ['signed but never stored', unstored], ['signed with another key', foreign], ['malformed', 'not.a-token']] as const) {
    for (const who of [ANON, OTHER, ADMIN]) {
      const r = await f.call(who, 'GET', `/api/decks/share/${encodeURIComponent(token)}/nda`);
      assert.equal(r.status, 401, `${label}: ${r.status}`);
      assert.deepEqual(named(r), [], `${label}: the refusal names the venture`);
    }
  }
  // The live link opens its own deck's NDA to anyone holding it (a token link). It names only that deck's venture,
  // is marked filled for a signed-in reader (from their own account only), and names no other person.
  for (const who of [ANON, OTHER]) {
    const r = await f.call(who, 'GET', `/api/decks/share/${encodeURIComponent(live)}/nda`);
    assert.equal(r.status, 200, `the live link was refused: ${r.text.slice(0, 120)}`);
    assert.equal(r.json.venture, 'Numbat venture');
    assert.ok(!r.text.includes('Elsewhere'), 'another deck\'s venture was named');
    assert.equal(r.json.filled_for_you, who !== null);
    for (const other of ['mia@example.test', 'abe@example.test', 'ivy@example.test', 'sue@example.test']) {
      assert.ok(!r.text.includes(other), `the NDA named ${other}`);
    }
  }
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 22: the /api/items aliases reach no handler, for anyone, and change nothing', async () => {
  const f = fixture();
  const before = JSON.stringify(f.db.prepare('SELECT * FROM watchlist_items').all());
  assert.equal((await f.call(ANON, 'DELETE', '/api/items/300')).status, 401);
  for (const who of [INVESTOR, ADMIN, OTHER]) {
    for (const [method, path, body] of [['DELETE', '/api/items/300', undefined], ['DELETE', '/api/items/999', undefined],
      ['GET', '/api/items', undefined], ['POST', '/api/items', { thesis: 'An alias entry of some length', project_id: 20 }]] as const) {
      const r = await f.call(who, method, path, body);
      assert.equal(r.status, 404, `${WHO[who]} ${method} ${path}: ${r.status}`);
      assert.deepEqual(named(r), []);
    }
  }
  assert.equal(JSON.stringify(f.db.prepare('SELECT * FROM watchlist_items').all()), before, 'an alias changed a watchlist item');
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 22: "notify me" writes only the caller\'s own waitlist row, on both mounts', async () => {
  const f = fixture();
  const rows = () => (f.db.prepare('SELECT user_id, provider_key, notes FROM integration_waitlist ORDER BY user_id, provider_key').all() as any[])
    .map((r) => [r.user_id, r.provider_key, r.notes]);
  for (const base of ['/api/integrations', '/api/connectors']) {
    assert.equal((await f.call(ANON, 'POST', `${base}/carta/notify-me`)).status, 401, base);
    assert.equal((await f.call(MEMBER, 'POST', `${base}/no-such-provider/notify-me`)).status, 404, base);
  }
  const before = rows();
  assert.equal((await f.call(MEMBER, 'POST', '/api/integrations/carta/notify-me', { notes: 'Mine' })).status, 200);
  assert.equal((await f.call(MEMBER, 'POST', '/api/connectors/carta/notify-me', { notes: 'Mine again' })).status, 200);
  assert.deepEqual(rows(), [...before.filter(([u]) => u !== MEMBER), [MEMBER, 'carta', 'Mine again']].sort((a: any, b: any) => a[0] - b[0]),
    'another person\'s waitlist row changed');
  assert.deepEqual(rows().find(([u]) => u === OTHER), [OTHER, 'carta', 'Numbat note']);
  assert.deepEqual(outbound.splice(0), []);
});
