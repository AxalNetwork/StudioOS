// #4570 slice 14 (S1 of #4554) — the `/api/deck-reviewer` ledger routes, on the Worker's own router and the full
// migrated schema, every person and record synthetic. (The `/api/liquidity` half left with that router, which no
// client called; the file keeps its name because the deck-reviewer ledger cites it.) Run:
//   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
//     --test cloudflare-worker/test/authz_decks_liquidity_d4570.test.ts
//
// Each refusal is checked to change nothing (the deck-review table, the record erasure ledger, the object store,
// the admin audit and the route-written activity) and to name nothing:
//   * Pitch-deck reviews (`/api/deck-reviewer/:id`, its raw-file purge): a review is its uploader's own
//     (`user_id = caller` on every route). Every other account, an admin and the Super Admin included, gets the same
//     404 an unknown review gets; nothing is read, rewritten, purged or deleted.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import deckReviewer from '../src/routes/deck_reviewer.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const SECRET = ['d4570', 'decks', 'liquidity', 'fixture', 'only', 'key'].join('-'); // A fixture key; never a service credential.
const THIS_TEST = 'cloudflare-worker/test/authz_decks_liquidity_d4570.test.ts';

// The parties. ANON is no session at all.
const ANON = null;
const SELLER = 1;          // uploaded deck review dr-own
const OTHER_FOUNDER = 2;   // a founder with a review (dr-other) of their own
const INVESTOR = 3;        // an investor
const PARTNER = 4;         // an Operating Partner
const ADMIN = 5;
const SUPER = 6;           // the Super Admin
const BUYER = 7;           // another investor
const WHO: Record<number, string> = {
  [SELLER]: 'the seller', [OTHER_FOUNDER]: 'another founder', [INVESTOR]: 'an investor', [PARTNER]: 'an Operating Partner',
  [ADMIN]: 'an admin', [SUPER]: 'the Super Admin', [BUYER]: 'another investor',
};
const SIGNED_IN = [SELLER, OTHER_FOUNDER, INVESTOR, PARTNER, ADMIN, SUPER, BUYER];

// Markers a leak check can find. None is a real person, company or document.
const LEAKS = ['Numbat', 'numbat', 'NUMBAT'];
const RAW_KEY = 'deck-reviews/1/dr-own/numbat-deck.pdf';

const ROUTES = {
  'deck-reviewer': [
    'DELETE /api/deck-reviewer/:id', 'DELETE /api/deck-reviewer/:id/raw', 'GET /api/deck-reviewer/:id', 'PATCH /api/deck-reviewer/:id',
  ],
};

const DECK_ROUTES = [
  { route: 'GET /api/deck-reviewer/:id', method: 'GET', path: '/api/deck-reviewer/dr-own', missing: '/api/deck-reviewer/dr-none' },
  { route: 'PATCH /api/deck-reviewer/:id', method: 'PATCH', path: '/api/deck-reviewer/dr-own', missing: '/api/deck-reviewer/dr-none', body: { title: 'A rewritten title' } },
  { route: 'DELETE /api/deck-reviewer/:id/raw', method: 'DELETE', path: '/api/deck-reviewer/dr-own/raw', missing: '/api/deck-reviewer/dr-none/raw' },
  { route: 'DELETE /api/deck-reviewer/:id', method: 'DELETE', path: '/api/deck-reviewer/dr-own', missing: '/api/deck-reviewer/dr-none' },
];

const pending: Promise<unknown>[] = [];
const ctx: any = { waitUntil(p: Promise<unknown>) { pending.push(p); }, passThroughOnException() {} };
// The Worker's mounts (index.ts).
const app = new Hono<any>();
app.route('/api/deck-reviewer', deckReviewer);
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
// A fixed clock (D5614): every stored timestamp is synthetic.
const AT = '2026-11-20T12:00:00.000Z';

/** A fresh, seeded Worker: every person and record is synthetic. */
function fixture() {
  const db = migratedDatabase();
  db.exec(`INSERT INTO users (id, uid, name, email, role, founder_id, is_active) VALUES
    (${SELLER},'u-s','Sam Seller','sam@example.test','founder',101,1),
    (${OTHER_FOUNDER},'u-of','Olu Other','olu@example.test','founder',102,1),
    (${INVESTOR},'u-inv','Ivy Investor','ivy@example.test','investor',NULL,1),
    (${PARTNER},'u-op','Opal Partner','opal@example.test','partner',NULL,1),
    (${ADMIN},'u-adm','Abe Admin','abe@example.test','admin',NULL,1),
    (${SUPER},'u-sup','Sue Super','sue@example.test','admin',NULL,1),
    (${BUYER},'u-buy','Bo Buyer','bo@example.test','investor',NULL,1);
  INSERT INTO super_admins (user_id) VALUES (${SUPER});
  INSERT INTO deck_reviews (id, user_id, project_id, source, filename, mime, size, r2_key, raw_retained, extraction_status, chunks_json, sections_json, review_json, status, title, created_at, updated_at) VALUES
    ('dr-own', ${SELLER}, NULL, 'upload', 'numbat-deck.pdf', 'application/pdf', 1234, '${RAW_KEY}', 1, 'done', '[]',
     '[{"key":"problem","label":"Problem","content":"Numbat private problem statement"}]', '{"summary":"Numbat private review"}', 'reviewed', 'Numbat deck', '${AT}', '${AT}'),
    ('dr-other', ${OTHER_FOUNDER}, NULL, 'upload', 'other.pdf', 'application/pdf', 10, NULL, 0, 'done', '[]', '[]', '{}', 'reviewed', 'Other deck', '${AT}', '${AT}');`);
  const objects = new Map<string, Uint8Array>([[RAW_KEY, new Uint8Array([1, 2, 3])]]);
  const FILES: any = {
    async put(key: string, body: any) { objects.set(key, body instanceof Uint8Array ? body : new Uint8Array([0])); return { key }; },
    async get(key: string) { const b = objects.get(key); return b ? { body: b, arrayBuffer: async () => b.slice().buffer, httpMetadata: {}, customMetadata: {} } : null; },
    async head(key: string) { return objects.has(key) ? { key, size: objects.get(key)!.length } : null; },
    async delete(key: string | string[]) { for (const k of [key].flat()) objects.delete(k); },
    async list() { return { objects: [], truncated: false }; },
  };
  const env: any = {
    DB: d1Over(db), FILES, JWT_SECRET: SECRET, ENVIRONMENT: 'development', RATE_LIMITS: memKV(), TOKENS: memKV(),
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
  const TABLES = ['deck_reviews', 'record_suppression_ledger'];
  /** Everything a refused route could have changed. */
  const snapshot = () => JSON.stringify([
    ...TABLES.map((t) => db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()),
    [...objects.keys()].sort(),
    db.prepare('SELECT COUNT(*) AS n FROM admin_audit_log').get(),
    // The app-wide request log writes its own `http_*` row for every request, refused or not: not the route's write.
    db.prepare("SELECT COUNT(*) AS n FROM activity_logs WHERE action NOT LIKE 'http\\_%' ESCAPE '\\'").get(),
  ]);
  return { db, env, call, snapshot, objects };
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

test('#4570 slice 14: the suite covers every /api/deck-reviewer route the ledger left unreviewed, and each is verified by it', () => {
  for (const [family, routes] of Object.entries(ROUTES)) {
    const ledger = JSON.parse(readFileSync(new URL(`../../scripts/baselines/auth-inventory/%252Fapi%252F${family}.json`, import.meta.url), 'utf8'));
    const mine = Object.entries<any>(ledger).filter(([, e]) => e.test === THIS_TEST).map(([k]) => k).sort();
    assert.deepEqual(mine, [...routes].sort(), family);
    for (const key of routes) assert.equal(ledger[key].state, 'verified', key);
    assert.deepEqual(Object.entries<any>(ledger).filter(([, e]) => e.state === 'unreviewed').map(([k]) => k), [],
      `no /api/${family} route is left unreviewed`);
  }
});

test('#4570 slice 14: a deck review is its uploader\'s own; everyone else, admins included, gets the unknown review\'s 404 and nothing changes', async () => {
  const f = fixture();
  const before = f.snapshot();
  for (const r of DECK_ROUTES) {
    assert.equal((await f.call(ANON, r.method, r.path, r.body)).status, 401, `${r.route}: no session`);
    const unknown = await f.call(OTHER_FOUNDER, r.method, r.missing, r.body);
    assert.equal(unknown.status, 404, `${r.route}: an unknown review`);
    for (const who of [OTHER_FOUNDER, INVESTOR, PARTNER, ADMIN, SUPER, BUYER]) {
      const res = await f.call(who, r.method, r.path, r.body);
      assert.deepEqual([res.status, res.text], [unknown.status, unknown.text], `${r.route}: ${WHO[who]} can tell the review exists`);
      assert.deepEqual(named(res), [], `${r.route}: ${WHO[who]}'s refusal names the review`);
    }
  }
  assert.equal(f.snapshot(), before, 'a refused deck-review call changed a row or an object');
  assert.ok(f.objects.has(RAW_KEY), 'a refused purge removed the raw file');
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 14: the uploader passes every deck-review gate: read, edit, purge the raw file, delete', async () => {
  const f = fixture();
  const read = await f.call(SELLER, 'GET', '/api/deck-reviewer/dr-own');
  assert.equal(read.status, 200, read.text);
  assert.equal(read.json.title, 'Numbat deck');
  const edit = await f.call(SELLER, 'PATCH', '/api/deck-reviewer/dr-own', { title: 'Edited by its uploader' });
  assert.equal(edit.status, 200, edit.text);
  assert.equal(f.db.prepare("SELECT title FROM deck_reviews WHERE id = 'dr-own'").get().title, 'Edited by its uploader');
  const purge = await f.call(SELLER, 'DELETE', '/api/deck-reviewer/dr-own/raw');
  assert.equal(purge.status, 200, purge.text);
  assert.equal(f.objects.has(RAW_KEY), false, 'the purge did not remove the raw file');
  assert.equal(f.db.prepare("SELECT r2_key FROM deck_reviews WHERE id = 'dr-own'").get().r2_key, null);
  const drop = await f.call(SELLER, 'DELETE', '/api/deck-reviewer/dr-own');
  assert.equal(drop.status, 200, drop.text);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM deck_reviews WHERE id = 'dr-own'").get().n, 0);
  // Another founder's own review is theirs, and the uploader's session does not reach it.
  assert.equal((await f.call(SELLER, 'GET', '/api/deck-reviewer/dr-other')).status, 404);
  assert.equal((await f.call(OTHER_FOUNDER, 'GET', '/api/deck-reviewer/dr-other')).status, 200);
  assert.deepEqual(outbound.splice(0), []);
});
