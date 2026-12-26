// #4570 slice 29 (S1 of #4554): a founder's need, its RFP and the quotes on it. An explicit role-by-relationship
// matrix on the Worker's own routers and the full migrated schema: every write, for every actor, with what it must
// answer and that a refusal changes nothing. Then the same actors after a role change. Every record is synthetic. Run:
//   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
//     --test cloudflare-worker/test/authz_needs_quotes_d4570.test.ts
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { needs, quotesRouter } from '../src/routes/needs.ts';
import legalcap from '../src/routes/legalcap.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const SECRET = ['d4570', 'needs', 'quotes', 'fixture', 'only', 'key'].join('-'); // A fixture key; never a service credential.
const THIS_TEST = 'cloudflare-worker/test/authz_needs_quotes_d4570.test.ts';
const LEDGER = fileURLToPath(new URL('../../scripts/baselines/auth-inventory/', import.meta.url));
const AT = '2026-11-20 12:00:00'; // A fixed clock (D5614).

/** Who acts: their account, and what they are to need 1 (tenant A's) and quote 1 (Firm A's bid on it). */
const ACTORS = {
  owner: { id: 1, role: 'founder', founder_id: 101, partner_id: null },
  otherFounder: { id: 2, role: 'founder', founder_id: 102, partner_id: null },
  bidder: { id: 3, role: 'partner', founder_id: null, partner_id: 201 },
  otherPartner: { id: 4, role: 'partner', founder_id: null, partner_id: 202 },
  investor: { id: 5, role: 'investor', founder_id: null, partner_id: null },
  advisor: { id: 6, role: 'advisor', founder_id: null, partner_id: null },
  exploring: { id: 7, role: 'exploring', founder_id: null, partner_id: null },
  admin: { id: 8, role: 'admin', founder_id: null, partner_id: null },
} as const;
type Actor = keyof typeof ACTORS | 'anonymous';
const EVERYONE: Actor[] = ['anonymous', ...(Object.keys(ACTORS) as Array<keyof typeof ACTORS>)];

/** The ledger routes, how each is called on tenant A's records, and exactly who may act. Everyone else is refused. */
const WRITES: Array<{ key: string; path: string; body?: unknown; allowed: Actor[] }> = [
  { key: 'PATCH /api/needs/:id', path: '/api/needs/1', body: { title: 'Rewritten title' }, allowed: ['owner', 'admin'] },
  { key: 'DELETE /api/needs/:id', path: '/api/needs/1', allowed: ['owner', 'admin'] },
  { key: 'POST /api/needs/:id/rfp', path: '/api/needs/1/rfp', body: { scope_md: 'Rewritten scope' }, allowed: ['owner', 'admin'] },
  { key: 'POST /api/quotes/:id/accept', path: '/api/quotes/1/accept', allowed: ['owner', 'admin'] },
  { key: 'POST /api/quotes/:id/reject', path: '/api/quotes/1/reject', allowed: ['owner', 'admin'] },
  { key: 'POST /api/quotes/:id/withdraw', path: '/api/quotes/1/withdraw', allowed: ['bidder', 'admin'] },
];
/** Who reads which bids on need 1: its founder and an admin read all, a firm reads its own, anyone else reads none. */
const QUOTES_READ: Record<string, number[]> = {
  owner: [1, 2], admin: [1, 2], bidder: [1], otherPartner: [2], otherFounder: [], investor: [], advisor: [], exploring: [],
};

const app = new Hono<any>();
app.route('/api/needs', needs);
app.route('/api/quotes', quotesRouter);
app.route('/api/legalcap', legalcap);
app.onError((err: any, c) => {
  if (err instanceof Response) return err;
  const mapped = AUTH_ERROR_STATUSES[String(err?.message ?? '')];
  return mapped ? c.json({ detail: err.message }, mapped) : c.json({ detail: 'Internal server error', why: String(err?.message) }, 500);
});

const ctx = { waitUntil() {}, passThroughOnException() {} };
let realFetch: typeof fetch;
const outbound: string[] = [];
const sessions: Record<string, string> = {};

function world() {
  const db = migratedDatabase();
  db.exec(`INSERT INTO founders (id, name, email) VALUES (101,'Fay Founder','fay@example.test'),(102,'Olu Other','olu@example.test');
    INSERT INTO partners (id, uid, name, email, company, status) VALUES
      (201,'pt-a','Firm A','firm-a@example.test','Firm A','active'),(202,'pt-b','Firm B','firm-b@example.test','Firm B','active');`);
  const user = db.prepare('INSERT INTO users (id, uid, name, email, role, founder_id, partner_id, is_active) VALUES (?,?,?,?,?,?,?,1)');
  for (const [name, a] of Object.entries(ACTORS)) user.run(a.id, `u-${a.id}`, name, `${name}@example.test`.toLowerCase(), a.role, a.founder_id, a.partner_id);
  db.exec(`INSERT INTO projects (id, uid, name, founder_id, status) VALUES (10,'pr-a','Venture A',101,'active'),(20,'pr-b','Venture B',102,'active');
    INSERT INTO founder_needs (id, uid, project_id, founder_id, category, title, description, status, created_at, updated_at)
      VALUES (1,'nd-1',10,101,'design','Numbat need','Numbat description','open','${AT}','${AT}');
    INSERT INTO rfps (id, uid, need_id, scope_md, status, created_at, updated_at) VALUES (1,'rf-1',1,'Numbat scope','open','${AT}','${AT}');
    INSERT INTO quotes (id, uid, need_id, partner_id, price, deliverables, status, created_at, updated_at) VALUES
      (1,'qt-1',1,201,4100,'Numbat deliverables A','submitted','${AT}','${AT}'),
      (2,'qt-2',1,202,5200,'Numbat deliverables B','submitted','${AT}','${AT}');
    INSERT INTO legal_documents (id, deal_id, type, status, content) VALUES (1,10,'SAFE','generated','{}');`);
  const env: any = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', APP_URL: 'https://axal.vc', RATE_LIMITS: memKV(), TOKENS: memKV(), SESSIONS: memKV() };
  return { db, env };
}

async function call(env: any, who: Actor, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { 'cf-connecting-ip': '203.0.113.9' };
  if (who !== 'anonymous') headers.Authorization = `Bearer ${sessions[who]}`;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, env, ctx as any);
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, text, json };
}

const snapshot = (db: any) => JSON.stringify(['founder_needs', 'rfps', 'quotes', 'engagements', 'legal_documents']
  .map((t) => db.prepare(`SELECT * FROM ${t} ORDER BY id`).all()));

before(async () => {
  realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: any) => { outbound.push(String(input?.url ?? input)); return new Response('{}', { status: 200 }); }) as any;
  for (const [name, a] of Object.entries(ACTORS)) {
    sessions[name] = await new SignJWT({ user_id: a.id, role: a.role }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt()
      .setExpirationTime('30m').sign(new TextEncoder().encode(SECRET));
  }
});
after(() => { globalThis.fetch = realFetch; removeMigratedDatabases(); });

/** A refused call: the status, nothing of tenant A's in the answer, and not one stored value changed. */
async function refused(w: ReturnType<typeof world>, who: Actor, route: (typeof WRITES)[number], label: string) {
  const was = snapshot(w.db);
  const [method] = route.key.split(' ');
  const r = await call(w.env, who, method, route.path, route.body);
  assert.equal(r.status, who === 'anonymous' ? 401 : 403, `${label}: ${r.text}`);
  assert.ok(!/numbat|4100|5200/i.test(r.text), `${label} names the record`);
  assert.equal(snapshot(w.db), was, `${label} wrote something`);
}

for (const route of WRITES) {
  test(`${route.key}: exactly ${route.allowed.join(' and ')} may act; everyone else is refused and changes nothing`, async () => {
    const w = world();
    for (const who of EVERYONE) if (!route.allowed.includes(who)) await refused(w, who, route, `${route.key} as ${who}`);
    // Each allowed actor on its own copy, so one success never hides the next.
    for (const who of route.allowed) {
      const own = world();
      const was = snapshot(own.db);
      const r = await call(own.env, who, route.key.split(' ')[0], route.path, route.body);
      assert.equal(r.status, 200, `${route.key} as ${who}: ${r.text}`);
      assert.notEqual(snapshot(own.db), was, `${route.key} as ${who} changed nothing`);
    }
    assert.deepEqual(outbound, []);
  });
}

test('GET /api/needs/:id/quotes: a firm never reads another firm\'s bid, and a member with no part in the need reads none', async () => {
  const w = world();
  assert.equal((await call(w.env, 'anonymous', 'GET', '/api/needs/1/quotes')).status, 401);
  for (const [who, ids] of Object.entries(QUOTES_READ)) {
    const r = await call(w.env, who as Actor, 'GET', '/api/needs/1/quotes');
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json.items.map((q: any) => q.id), ids, who);
    if (!ids.includes(1)) assert.ok(!r.text.includes('4100') && !r.text.includes('Firm A'), `${who} reads Firm A's bid`);
    if (!ids.includes(2)) assert.ok(!r.text.includes('5200') && !r.text.includes('Firm B'), `${who} reads Firm B's bid`);
  }
  assert.deepEqual(Object.keys(QUOTES_READ).sort(), Object.keys(ACTORS).sort(), 'every actor is in the read matrix');
});

test('a changed role takes effect on the next request: the session\'s own role claim is never trusted', async () => {
  // The owner is made an investor and the bidder an advisor. Both keep the session minted before, whose claim still
  // says founder and partner, and both keep their profile ids.
  for (const [who, role, routes] of [
    ['owner', 'investor', WRITES.filter((r) => r.allowed.includes('owner'))],
    ['bidder', 'advisor', WRITES.filter((r) => r.allowed.includes('bidder'))],
    ['admin', 'investor', WRITES],
  ] as const) {
    const w = world();
    w.db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, ACTORS[who].id);
    for (const route of routes) await refused(w, who, route, `${route.key} as a former ${ACTORS[who].role}`);
    const list = await call(w.env, who, 'GET', '/api/needs/1/quotes');
    assert.deepEqual(list.json.items, [], `a former ${ACTORS[who].role} still reads the bids`);
  }
  // A deactivated owner is refused before any record is read.
  const w = world();
  w.db.prepare('UPDATE users SET is_active = 0 WHERE id = 1').run();
  const was = snapshot(w.db);
  for (const route of WRITES) assert.ok([401, 403].includes((await call(w.env, 'owner', route.key.split(' ')[0], route.path, route.body)).status), route.key);
  assert.equal(snapshot(w.db), was);
  // And gaining the role alone gives nothing: a new founder with no part in the need stays out.
  const gained = world();
  gained.db.prepare("UPDATE users SET role = 'founder', founder_id = 102 WHERE id = 7").run();
  for (const route of WRITES) await refused(gained, 'exploring', route, `${route.key} as a new founder`);
});

test('a need moved to another founder moves the authority with it; the former owner keeps none', async () => {
  const w = world();
  w.db.exec('UPDATE founder_needs SET founder_id = 102, project_id = 20 WHERE id = 1');
  for (const route of WRITES.filter((r) => r.allowed.includes('owner'))) await refused(w, 'owner', route, `${route.key} as the former owner`);
  assert.equal((await call(w.env, 'otherFounder', 'PATCH', '/api/needs/1', { title: 'Mine now' })).status, 200);
});

test('an owner cannot move a need, or a bid\'s firm or price, through the request body', async () => {
  const w = world();
  const r = await call(w.env, 'owner', 'PATCH', '/api/needs/1', { title: 'Kept', founder_id: 102, project_id: 20, uid: 'nd-x', id: 9 });
  assert.equal(r.status, 200, r.text);
  const row = w.db.prepare('SELECT id, uid, founder_id, project_id, title FROM founder_needs').get() as any;
  assert.deepEqual({ ...row }, { id: 1, uid: 'nd-1', founder_id: 101, project_id: 10, title: 'Kept' });
  await call(w.env, 'owner', 'POST', '/api/quotes/1/accept', { price: 1, partner_id: 202 });
  const e = w.db.prepare('SELECT partner_id, founder_id, project_id, price FROM engagements').get() as any;
  assert.deepEqual({ ...e }, { partner_id: 201, founder_id: 101, project_id: 10, price: 4100 }, 'the engagement is the stored bid\'s');
});

test('the two /api/needs/inquiries aliases answer nothing and write nothing for anyone, an owner and an admin included', async () => {
  // Neither reaches its target today: GET is taken by `/:id`, and POST forwards to a path this router does not hold.
  // Nothing in the app calls them. A repair that makes one answer fails here, and has to bring its own matrix.
  const w = world();
  const was = snapshot(w.db);
  const body = { project_id: 10, category: 'design', title: 'New need', description: 'What is needed' };
  for (const who of EVERYONE) {
    const get = await call(w.env, who, 'GET', '/api/needs/inquiries');
    assert.equal(get.status, who === 'anonymous' ? 401 : 404, `GET as ${who}: ${get.text}`);
    const post = await call(w.env, who, 'POST', '/api/needs/inquiries', body);
    assert.equal(post.status, 404, `POST as ${who}: ${post.text}`);
    assert.ok(!/numbat|Venture A/i.test(get.text + post.text), who);
  }
  assert.equal(snapshot(w.db), was);
});

test('PATCH /api/legalcap/legal/docs/:id/sign signs nothing for anyone: 401 without a session, 410 with one', async () => {
  const w = world();
  const was = snapshot(w.db);
  for (const who of EVERYONE) {
    const r = await call(w.env, who, 'PATCH', '/api/legalcap/legal/docs/1/sign', { signed_by: 1 });
    assert.equal(r.status, who === 'anonymous' ? 401 : 410, who);
  }
  assert.equal(snapshot(w.db), was);
});

test('the ledger records these routes as verified by this suite', () => {
  const ledger = (f: string) => JSON.parse(readFileSync(join(LEDGER, `%2Fapi%2F${f}.json`), 'utf8'));
  const all = { ...ledger('needs'), ...ledger('quotes'), ...ledger('legalcap') };
  for (const key of [...WRITES.map((r) => r.key), 'GET /api/needs/:id/quotes', 'GET /api/needs/inquiries', 'POST /api/needs/inquiries', 'PATCH /api/legalcap/legal/docs/:id/sign']) {
    assert.equal(all[key]?.state, 'verified', key);
    assert.equal(all[key]?.test, THIS_TEST, key);
  }
});
