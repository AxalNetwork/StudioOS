// #4570 slice 15 (S1 of #4554) — the `/api/watchlist` and `/api/tickets` ledger routes, on the Worker's own routers
// and the full migrated schema, every person and record synthetic. Run:
//   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
//     --test cloudflare-worker/test/authz_watchlist_tickets_d4570.test.ts
//
// Two groups, each refusal checked to change nothing (the watchlist, journal, ticket and ticket-sync tables, the
// admin audit and the route-written activity), to make no outbound request, and to name nothing:
//   * An investor's watchlist (`/api/watchlist/:uid`, its conversion, and the `anti-portfolio` alias): a role gate
//     first (an admin, an investor or an Operating Partner; a founder gets the same 403 for a real item and an unknown
//     one), then the item's owner; an admin reads any item but never edits, converts or deletes it (D4570-p15, the
//     owner's answer A). The alias reads the caller's own anti-portfolio only.
//   * Support tickets (`/api/tickets/:id`, its comments, its mapping and its mirror): a ticket is its filer's or an
//     admin's; the mapping and the mirror are an admin's only, refused before the ticket is read.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import watchlistRoutes from '../src/routes/watchlist.ts';
import tickets from '../src/routes/tickets.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const SECRET = ['d4570', 'watchlist', 'tickets', 'fixture', 'only', 'key'].join('-'); // A fixture key; never a service credential.
const THIS_TEST = 'cloudflare-worker/test/authz_watchlist_tickets_d4570.test.ts';

// The parties. ANON is no session at all.
const ANON = null;
const FOUNDER = 1;         // filed ticket 900
const OTHER_FOUNDER = 2;   // filed ticket 901
const INVESTOR = 3;        // owns watchlist items wl-own (watching) and wl-pass (passed on)
const OTHER_INVESTOR = 4;  // owns watchlist item wl-other
const PARTNER = 5;         // an Operating Partner: a watchlist user with no item of their own
const ADMIN = 6;
const SUPER = 7;           // the Super Admin
const WHO: Record<number, string> = {
  [FOUNDER]: 'the ticket\'s filer', [OTHER_FOUNDER]: 'another founder', [INVESTOR]: 'the item\'s owner',
  [OTHER_INVESTOR]: 'another investor', [PARTNER]: 'an Operating Partner', [ADMIN]: 'an admin', [SUPER]: 'the Super Admin',
};
const SIGNED_IN = [FOUNDER, OTHER_FOUNDER, INVESTOR, OTHER_INVESTOR, PARTNER, ADMIN, SUPER];

// Markers a leak check can find. None is a real person, company or document.
const LEAKS = ['Numbat', 'numbat', 'NUMBAT'];

const ROUTES = {
  watchlist: [
    'DELETE /api/watchlist/:uid', 'GET /api/watchlist/:uid', 'GET /api/watchlist/anti-portfolio',
    'POST /api/watchlist/:uid/convert', 'PUT /api/watchlist/:uid',
  ],
  tickets: [
    'GET /api/tickets/:id{[0-9]+}', 'GET /api/tickets/:id{[0-9]+}/mapping', 'POST /api/tickets/:id{[0-9]+}/comments',
    'POST /api/tickets/:id{[0-9]+}/mirror',
  ],
};
const ITEM_ROUTES = [
  { route: 'GET /api/watchlist/:uid', method: 'GET', path: '/api/watchlist/wl-own', missing: '/api/watchlist/wl-none' },
  { route: 'PUT /api/watchlist/:uid', method: 'PUT', path: '/api/watchlist/wl-own', missing: '/api/watchlist/wl-none', body: { thesis: 'A rewritten thesis' } },
  { route: 'POST /api/watchlist/:uid/convert', method: 'POST', path: '/api/watchlist/wl-own/convert', missing: '/api/watchlist/wl-none/convert', body: { deal_id: 20 } },
  { route: 'DELETE /api/watchlist/:uid', method: 'DELETE', path: '/api/watchlist/wl-own', missing: '/api/watchlist/wl-none' },
];
const TICKET_ROUTES = [
  { route: 'GET /api/tickets/:id{[0-9]+}', method: 'GET', path: '/api/tickets/900', missing: '/api/tickets/999' },
  { route: 'POST /api/tickets/:id{[0-9]+}/comments', method: 'POST', path: '/api/tickets/900/comments', missing: '/api/tickets/999/comments', body: { body: 'A reply of some length' } },
];
const ADMIN_TICKET_ROUTES = [
  { route: 'GET /api/tickets/:id{[0-9]+}/mapping', method: 'GET', path: '/api/tickets/900/mapping', missing: '/api/tickets/999/mapping' },
  { route: 'POST /api/tickets/:id{[0-9]+}/mirror', method: 'POST', path: '/api/tickets/900/mirror', missing: '/api/tickets/999/mirror' },
];

const pending: Promise<unknown>[] = [];
const ctx: any = { waitUntil(p: Promise<unknown>) { pending.push(p); }, passThroughOnException() {} };
// The Worker's mounts (index.ts).
const app = new Hono<any>();
app.route('/api/tickets', tickets);
app.route('/api', watchlistRoutes);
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
  db.exec(`INSERT INTO users (id, uid, name, email, role, founder_id, partner_id, is_active) VALUES
    (${FOUNDER},'u-f','Fay Founder','fay@example.test','founder',101,NULL,1),
    (${OTHER_FOUNDER},'u-of','Olu Other','olu@example.test','founder',102,NULL,1),
    (${INVESTOR},'u-inv','Ivy Investor','ivy@example.test','investor',NULL,NULL,1),
    (${OTHER_INVESTOR},'u-inv2','Ira Investor','ira@example.test','investor',NULL,NULL,1),
    (${PARTNER},'u-op','Opal Partner','opal@example.test','partner',NULL,112,1),
    (${ADMIN},'u-adm','Abe Admin','abe@example.test','admin',NULL,NULL,1),
    (${SUPER},'u-sup','Sue Super','sue@example.test','admin',NULL,NULL,1);
  INSERT INTO super_admins (user_id) VALUES (${SUPER});
  INSERT INTO projects (id, uid, name, founder_id) VALUES (20, 'p-n', 'Numbat venture', 101);
  INSERT INTO watchlist_items (id, uid, owner_user_id, project_id, external_name, thesis, conviction, status, passed_reason, tags_json, created_at, updated_at) VALUES
    (300, 'wl-own', ${INVESTOR}, 20, NULL, 'Numbat private thesis', 'high', 'watching', NULL, '[]', '${AT}', '${AT}'),
    (301, 'wl-pass', ${INVESTOR}, NULL, 'Numbat passed prospect', 'Numbat passed thesis', 'low', 'passed_on', 'Numbat reason', '[]', '${AT}', '${AT}'),
    (302, 'wl-other', ${OTHER_INVESTOR}, NULL, 'Elsewhere prospect', 'Their thesis', 'medium', 'passed_on', 'Their reason', '[]', '${AT}', '${AT}');
  INSERT INTO tickets (id, title, description, priority, status, submitted_by, user_id, type, created_at, updated_at) VALUES
    (900, 'Numbat private ticket', 'Numbat private description', 'medium', 'open', 'Fay Founder', ${FOUNDER}, 'task', '${AT}', '${AT}'),
    (901, 'Other ticket', 'Their description', 'low', 'open', 'Olu Other', ${OTHER_FOUNDER}, 'task', '${AT}', '${AT}');`);
  // No GitHub sync is configured, so no route reaches the tracker.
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
  const tableExists = (t: string) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name = ?").get(t);
  /** Everything a refused route could have changed. */
  const snapshot = () => JSON.stringify([
    db.prepare('SELECT * FROM watchlist_items ORDER BY rowid').all(),
    db.prepare('SELECT * FROM decision_journal_entries ORDER BY rowid').all(),
    db.prepare('SELECT * FROM tickets ORDER BY rowid').all(),
    // The sync-event table is created on first use (ensureTicketSyncSchema); absent and empty read the same.
    tableExists('ticket_sync_events') ? db.prepare('SELECT * FROM ticket_sync_events ORDER BY rowid').all() : [],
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

test('#4570 slice 15: the suite covers every /api/watchlist and /api/tickets route the ledger left unreviewed, and each is verified by it', () => {
  for (const [family, routes] of Object.entries(ROUTES)) {
    const ledger = JSON.parse(readFileSync(new URL(`../../scripts/baselines/auth-inventory/%252Fapi%252F${family}.json`, import.meta.url), 'utf8'));
    const mine = Object.entries<any>(ledger).filter(([, e]) => e.test === THIS_TEST).map(([k]) => k).sort();
    assert.deepEqual(mine, [...routes].sort(), family);
    for (const key of routes) assert.equal(ledger[key].state, 'verified', key);
    assert.deepEqual(Object.entries<any>(ledger).filter(([, e]) => e.state === 'unreviewed').map(([k]) => k), [],
      `no /api/${family} route is left unreviewed`);
  }
});

test('#4570 slice 15: a watchlist item answers its role gate before any row, then only its owner or an admin; nothing changes', async () => {
  const f = fixture();
  const before = f.snapshot();
  for (const r of ITEM_ROUTES) {
    assert.equal((await f.call(ANON, r.method, r.path, r.body)).status, 401, `${r.route}: no session`);
    // A founder is refused by role, the same for a real item and an unknown one.
    for (const who of [FOUNDER, OTHER_FOUNDER]) {
      const real = await f.call(who, r.method, r.path, r.body);
      const none = await f.call(who, r.method, r.missing, r.body);
      assert.equal(real.status, 403, `${r.route}: ${WHO[who]}`);
      assert.deepEqual([real.status, real.text], [none.status, none.text], `${r.route}: ${WHO[who]} can tell the item exists`);
      assert.deepEqual(named(real), []);
    }
    // Another watchlist user is refused the item, and the refusal names nothing of it.
    for (const who of [OTHER_INVESTOR, PARTNER]) {
      const res = await f.call(who, r.method, r.path, r.body);
      assert.equal(res.status, 403, `${r.route}: ${WHO[who]} got ${res.status} ${res.text.slice(0, 120)}`);
      assert.deepEqual(named(res), [], `${r.route}: ${WHO[who]}'s refusal names the item`);
      assert.equal((await f.call(who, r.method, r.missing, r.body)).status, 404, `${r.route}: an unknown item`);
    }
  }
  assert.equal(f.snapshot(), before, 'a refused watchlist call changed a row');
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 15: the item\'s owner passes every watchlist gate', async () => {
  for (const who of [INVESTOR]) {
    const f = fixture();
    const read = await f.call(who, 'GET', '/api/watchlist/wl-own');
    assert.equal(read.status, 200, `${WHO[who]} read: ${read.text.slice(0, 160)}`);
    assert.equal(read.json.thesis, 'Numbat private thesis');
    const put = await f.call(who, 'PUT', '/api/watchlist/wl-own', { thesis: `Rewritten by ${who}` });
    assert.equal(put.status, 200, put.text);
    assert.equal(f.db.prepare("SELECT thesis FROM watchlist_items WHERE uid = 'wl-own'").get().thesis, `Rewritten by ${who}`);
    const conv = await f.call(who, 'POST', '/api/watchlist/wl-own/convert', { deal_id: 20 });
    assert.equal(conv.status, 200, conv.text);
    assert.equal(f.db.prepare("SELECT status FROM watchlist_items WHERE uid = 'wl-own'").get().status, 'converted');
    const drop = await f.call(who, 'DELETE', '/api/watchlist/wl-own');
    assert.equal(drop.status, 200, drop.text);
    assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM watchlist_items WHERE uid = 'wl-own'").get().n, 0);
  }
  // An admin reads any item for support but never rewrites, converts or deletes it (the owner's answer A).
  for (const who of [ADMIN, SUPER]) {
    const f = fixture();
    const read = await f.call(who, 'GET', '/api/watchlist/wl-own');
    assert.equal(read.status, 200, `${WHO[who]} read: ${read.text.slice(0, 160)}`);
    const before = f.snapshot();
    for (const [method, path, body] of [
      ['PUT', '/api/watchlist/wl-own', { thesis: 'Rewritten by an admin' }],
      ['POST', '/api/watchlist/wl-own/convert', { deal_id: 20 }],
      ['DELETE', '/api/watchlist/wl-own', undefined],
    ] as const) {
      const res = await f.call(who, method, path, body as any);
      assert.equal(res.status, 403, `${WHO[who]} ${method} ${path}: ${res.text.slice(0, 120)}`);
      assert.deepEqual(named(res), [], `${WHO[who]} ${method} ${path}: the refusal names the item`);
    }
    assert.equal(f.snapshot(), before, `${WHO[who]}: a refused watchlist write changed a row`);
  }
  // The owner's session does not reach another investor's item.
  const f = fixture();
  assert.equal((await f.call(INVESTOR, 'GET', '/api/watchlist/wl-other')).status, 403);
  assert.equal((await f.call(OTHER_INVESTOR, 'GET', '/api/watchlist/wl-other')).status, 200);
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 15: the anti-portfolio alias reads the caller\'s own passes only; a founder is refused and nothing changes', async () => {
  const f = fixture();
  const before = f.snapshot();
  assert.equal((await f.call(ANON, 'GET', '/api/watchlist/anti-portfolio')).status, 401);
  for (const who of [FOUNDER, OTHER_FOUNDER]) {
    const res = await f.call(who, 'GET', '/api/watchlist/anti-portfolio');
    assert.equal(res.status, 403, `${WHO[who]} got ${res.status} ${res.text.slice(0, 120)}`);
    assert.deepEqual(named(res), []);
  }
  // The owner reads their own passed item.
  const own = await f.call(INVESTOR, 'GET', '/api/watchlist/anti-portfolio');
  assert.equal(own.status, 200, own.text);
  assert.match(own.text, /Numbat passed prospect/);
  assert.doesNotMatch(own.text, /Elsewhere prospect/, 'the owner read another investor\'s pass');
  // Another watchlist user, an admin included, reads only their own: none of the owner's.
  for (const who of [OTHER_INVESTOR, PARTNER, ADMIN, SUPER]) {
    const res = await f.call(who, 'GET', '/api/watchlist/anti-portfolio');
    assert.equal(res.status, 200, `${WHO[who]}: ${res.text.slice(0, 120)}`);
    assert.deepEqual(named(res), [], `${WHO[who]} read the owner's pass`);
  }
  assert.equal(f.snapshot(), before, 'reading the anti-portfolio changed a row');
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 15: a ticket and its comments are its filer\'s or an admin\'s; everyone else is refused and nothing changes', async () => {
  const f = fixture();
  const before = f.snapshot();
  for (const r of TICKET_ROUTES) {
    assert.equal((await f.call(ANON, r.method, r.path, r.body)).status, 401, `${r.route}: no session`);
    for (const who of [OTHER_FOUNDER, INVESTOR, OTHER_INVESTOR, PARTNER]) {
      const res = await f.call(who, r.method, r.path, r.body);
      assert.equal(res.status, 403, `${r.route}: ${WHO[who]} got ${res.status} ${res.text.slice(0, 120)}`);
      assert.deepEqual(named(res), [], `${r.route}: ${WHO[who]}'s refusal names the ticket`);
    }
    assert.equal((await f.call(OTHER_FOUNDER, r.method, r.missing, r.body)).status, 404, `${r.route}: an unknown ticket`);
  }
  assert.equal(f.snapshot(), before, 'a refused ticket call changed a row');
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 15: a ticket\'s mapping and mirror are an admin\'s, refused before the ticket is read', async () => {
  const f = fixture();
  const before = f.snapshot();
  for (const r of ADMIN_TICKET_ROUTES) {
    assert.equal((await f.call(ANON, r.method, r.path)).status, 401, `${r.route}: no session`);
    // Everyone but an admin, the ticket's own filer included, gets one 403 for a real ticket and an unknown one.
    for (const who of [FOUNDER, OTHER_FOUNDER, INVESTOR, PARTNER]) {
      const real = await f.call(who, r.method, r.path);
      const none = await f.call(who, r.method, r.missing);
      assert.equal(real.status, 403, `${r.route}: ${WHO[who]} got ${real.status}`);
      assert.deepEqual([real.status, real.text], [none.status, none.text], `${r.route}: ${WHO[who]} can tell the ticket exists`);
      assert.deepEqual(named(real), []);
    }
  }
  assert.equal(f.snapshot(), before, 'a refused admin ticket call changed a row');
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 15: the filer and an admin pass every ticket gate', async () => {
  for (const who of [FOUNDER, ADMIN, SUPER]) {
    const f = fixture();
    const read = await f.call(who, 'GET', '/api/tickets/900');
    assert.equal(read.status, 200, `${WHO[who]} read: ${read.text.slice(0, 160)}`);
    assert.equal(read.json.title, 'Numbat private ticket');
    // Past the gate, a ticket with no linked issue has nothing to comment on: the route's own 409, not a refusal.
    const comment = await f.call(who, 'POST', '/api/tickets/900/comments', { body: 'A reply of some length' });
    assert.equal(comment.status, 409, comment.text);
    assert.equal(comment.json.error, 'no_linked_issue');
  }
  for (const who of [ADMIN, SUPER]) {
    const f = fixture();
    const map = await f.call(who, 'GET', '/api/tickets/900/mapping');
    assert.equal(map.status, 200, map.text);
    assert.equal(map.json.ticket_id, 900);
    // Past the gate, an environment without GitHub Sync answers its own 409 and opens nothing.
    const mirror = await f.call(who, 'POST', '/api/tickets/900/mirror');
    assert.equal(mirror.status, 409, mirror.text);
    assert.equal(mirror.json.error, 'github_not_configured');
  }
  // The filer's session does not reach another person's ticket.
  const f = fixture();
  assert.equal((await f.call(FOUNDER, 'GET', '/api/tickets/901')).status, 403);
  assert.equal((await f.call(OTHER_FOUNDER, 'GET', '/api/tickets/901')).status, 200);
  assert.deepEqual(outbound.splice(0), []);
});
