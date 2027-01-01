/**
 * D11056 (#11056): `GET /api/network-overview/sources` answers what each single route answers, for the same caller.
 *
 * Asked through the real Worker on the migrated schema, with synthetic accounts: a founder with a book, contacts and
 * introduction requests, an investor, an admin, a support session acting as the founder, a disabled account and no
 * session. Every line's status and body equal the single read's, so the combined read opens nothing that read refuses.
 * The propositions read writes, so it is run once, and only when it was asked for.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/network_overview_sources_11056.test.ts
 */
import test, { after, before, mock } from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';
import worker from '../src/index.ts';
import { SOURCES } from '../src/routes/network_overview_sources.ts';
import { NETWORK_PATHS } from '../../frontend/test/_network_sources.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const SECRET = 'd11056-fixture-only-'.repeat(4); // A fixture signing key; never a service credential.
const ADMIN = 1, FOUNDER = 2, MATE = 4, INVESTOR = 6, DISABLED = 14, SUPPORT = 'support';
const PATH = '/api/network-overview/sources';
const pending: Promise<unknown>[] = [];
const ctx: any = { waitUntil(p: Promise<unknown>) { pending.push(p); }, passThroughOnException() {} };
const sessions: Record<string, string> = {};
let db: any, env: any;

const ask = (path: string, who?: number | string, over: Record<string, unknown> = {}, init: RequestInit = {}) => worker.fetch(new Request(`https://unit.test${path}`, {
  ...init, headers: { 'content-type': 'application/json', ...(who ? { authorization: `Bearer ${sessions[who]}` } : {}) },
}), { ...env, RATE_LIMITS: memKV(), ...over }, ctx);
type Line = { source: string; status: number; body: any };
const lines = async (res: Response) => { assert.equal(res.status, 200); return (await res.text()).trim().split('\n').map((l) => JSON.parse(l) as Line); };
const of = async (who: number | string, over = {}) => Object.fromEntries((await lines(await ask(PATH, who, over))).map((l) => [l.source, l]));
const expired = () => db.prepare("SELECT status FROM intro_propositions WHERE uid = 'old'").get().status;

before(async () => {
  // One moment for every read, so two answers are compared whole, their read times included.
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-20T12:00:00Z') });
  db = migratedDatabase();
  const u = db.prepare('INSERT INTO users (id, uid, name, email, role, founder_id, is_active) VALUES (?, ?, ?, ?, ?, ?, ?)');
  for (const [id, role, fid, on] of [[ADMIN, 'admin', null, 1], [FOUNDER, 'founder', 100, 1], [MATE, 'founder', null, 1], [INVESTOR, 'investor', null, 1], [DISABLED, 'founder', 140, 0]] as const) {
    u.run(id, `u-${id}`, `Synthetic member ${id}`, `synthetic-${id}@example.test`, role, fid, on);
  }
  db.exec(`INSERT INTO projects (id, uid, name, founder_id) VALUES (1, 'p-syn', 'Synthetic venture', 100);
    INSERT INTO project_members (project_id, user_id, role, status) VALUES (1, ${MATE}, 'cofounder', 'accepted');
    INSERT INTO contacts (uid, project_id, audience, name, email, status) VALUES ('ct-1', 1, 'customer', 'Synthetic Customer', 'customer@example.test', 'new'), ('ct-2', 1, 'investor', 'Synthetic Backer', 'backer@example.test', 'new');
    INSERT INTO network_connections (id, user_id, name, company, title, source, linkedin_url) VALUES (41, ${MATE}, 'Synthetic Ada', 'Synthetic Co', 'CTO', 'csv', 'https://www.linkedin.com/in/synthetic-ada'), (21, ${FOUNDER}, 'Synthetic Bob', 'Synthetic Co', 'CEO', 'manual', NULL);
    INSERT INTO contact_sources (owner_user_id, contact_table, contact_id, source, created_row) VALUES (${MATE}, 'network_connections', 41, 'csv', 1), (${FOUNDER}, 'network_connections', 21, 'typed', 1);
    INSERT INTO impersonation_sessions (id, admin_user_id, target_user_id, context) VALUES (71, ${ADMIN}, ${FOUNDER}, 'd11056 fixture');
    INSERT INTO intro_propositions (uid, user_id, target_user_id, status, expires_at) VALUES ('old', ${FOUNDER}, ${INVESTOR}, 'pending', '2026-12-01 00:00:00');`);
  env = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', TOKENS: memKV() };
  const sign = (id: number, extra = {}) => new SignJWT({ user_id: id, ...extra }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('30m').sign(new TextEncoder().encode(SECRET));
  for (const id of [ADMIN, FOUNDER, MATE, INVESTOR, DISABLED]) sessions[id] = await sign(id);
  sessions[SUPPORT] = await sign(FOUNDER, { impersonated_by: ADMIN, sid: 71 });
});
after(async () => { mock.timers.reset(); while (pending.length) await Promise.all(pending.splice(0)); db.close(); removeMigratedDatabases(); });

// `founder_network_a6_contract.test.mjs` holds the page's own list to the same `NETWORK_PATHS`.
test('the Worker and the page\'s test fixture name the same nine sources and addresses', () => {
  assert.deepEqual(NETWORK_PATHS, SOURCES);
});

test('only what was asked for is read: matches expire when propositions is asked, and not before', async () => {
  const some = await lines(await ask(`${PATH}?keys=book,pending,book`, FOUNDER));
  assert.deepEqual(some.map((l) => l.source).sort(), ['book', 'pending'], 'each once');
  assert.equal(expired(), 'pending', 'propositions was not read');
  for (const bad of ['', 'nope', 'book,nope', 'constructor', '__proto__']) {
    const res = await ask(`${PATH}?keys=${bad}`, FOUNDER);
    assert.deepEqual([res.status, (await res.json() as any).error], [400, 'source_unknown'], bad);
  }
  assert.deepEqual((await lines(await ask(`${PATH}?keys=propositions`, FOUNDER))).map((l) => [l.source, l.status]), [['propositions', 200]]);
  assert.equal(expired(), 'expired');
});

for (const [name, who] of [['a founder', FOUNDER], ['an investor', INVESTOR], ['an admin', ADMIN], ['a support session', SUPPORT]] as const) {
  test(`${name}: every line is the single read's own answer`, async () => {
    const res = await ask(PATH, who);
    assert.match(res.headers.get('content-type') || '', /^application\/x-ndjson/);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    const got = await lines(res);
    assert.deepEqual(got.map((l) => l.source).sort(), Object.keys(SOURCES).sort());
    for (const { source, status, body } of got) {
      const own = await ask(SOURCES[source], who);
      assert.equal(status, own.status, `${source}: ${JSON.stringify(body).slice(0, 200)}`);
      assert.deepEqual(body, await own.json(), source);
    }
  });
}

test('the fixture reaches each rule: support, role, investor rows', async () => {
  const founder = await of(FOUNDER), investor = await of(INVESTOR), support = await of(SUPPORT);
  assert.deepEqual(Object.values(founder).map((l) => l.status), Array(9).fill(200));
  assert.equal(founder.book.body.total, 1);
  assert.equal(founder.contacts.body.total, 2);
  assert.equal(investor.contacts.status, 403);
  for (const k of ['summary', 'pending', 'accepted', 'made', 'activity']) assert.deepEqual([support[k].status, support[k].body.error], [403, 'support_session_refused'], k);
  assert.deepEqual([support.book.status, support.followUps.status, support.propositions.status], [200, 200, 200]);
  assert.deepEqual([support.contacts.body.total, JSON.stringify(support.contacts.body).includes('Synthetic Backer')], [1, false], 'investor rows stay hidden');
});

test('each introduction read keeps the totals of its own status', async () => {
  const add = db.prepare(`INSERT INTO relationship_interactions (uid, kind, requester_user_id, teammate_user_id, team_key, person_name, status, created_at)
    VALUES (?, 'intro_requested', ${FOUNDER}, ${MATE}, 'venture:1', 'Synthetic Ada', ?, '2026-12-10 09:00:00')`);
  for (const [i, status] of ['pending', 'pending', 'accepted', 'made', 'declined'].entries()) add.run(`req-${i}`, status);
  const got = await of(FOUNDER);
  assert.deepEqual(['pending', 'accepted', 'made'].map((k) => [got[k].body.totals.sent, got[k].body.sent.length]), [[2, 2], [1, 1], [1, 1]]);
});

test('no session and a disabled account get the shared 401, and no line', async () => {
  for (const who of [undefined, DISABLED]) {
    const res = await ask(PATH, who);
    assert.equal(res.status, 401);
    assert.equal('source' in (await res.json() as any), false);
  }
});

/** The database, with statements that name `table` held until `gate` settles. */
const holding = (table: string, gate: Promise<unknown>) => {
  const wrap = (st: any): any => new Proxy(st, { get(t, k) {
    if (k === 'bind') return (...a: unknown[]) => wrap(t.bind(...a));
    if (k === 'all' || k === 'first' || k === 'raw' || k === 'run') return async (...a: unknown[]) => { await gate; return t[k](...a); };
    return typeof t[k] === 'function' ? t[k].bind(t) : t[k];
  } });
  return new Proxy(env.DB, { get(t, k) {
    if (k === 'prepare') return (sql: string) => { const st = t.prepare(sql); return new RegExp(`\\b${table}\\b`).test(sql) ? wrap(st) : st; };
    return typeof t[k] === 'function' ? t[k].bind(t) : t[k];
  } });
};
const failing = () => { const p = Promise.reject(new Error('synthetic private failure')); p.catch(() => {}); return p; };

test('a slow source holds nobody: the others are written first', async () => {
  let release!: () => void;
  const gate = new Promise<void>((done) => { release = done; });
  const reader = (await ask(PATH, FOUNDER, { DB: holding('intro_propositions', gate) })).body!.getReader();
  const decoder = new TextDecoder();
  let seen = '';
  while (seen.split('\n').length - 1 < 8) { const { value } = await reader.read(); seen += decoder.decode(value, { stream: true }); }
  assert.equal(seen.includes('"source":"propositions"'), false, 'the matches are still waiting');
  release();
  for (;;) { const { value, done } = await reader.read(); if (done) break; seen += decoder.decode(value, { stream: true }); }
  assert.match(seen, /"source":"propositions","status":200/);
});

test('a store that is down fails its own sources as their routes do, and says nothing of why', async () => {
  const over = { DB: holding('relationship_interactions', failing()) };
  const got = await of(FOUNDER, over);
  assert.equal(JSON.stringify(got).includes('synthetic private failure'), false);
  for (const [source, line] of Object.entries(got)) assert.equal(line.status, (await ask(SOURCES[source], FOUNDER, over)).status, source);
  assert.deepEqual(['summary', 'pending', 'accepted', 'made'].map((k) => got[k].status), [503, 503, 503, 503], 'a summary with a part unrecorded is a failed read');
  assert.deepEqual([got.contacts.status, got.propositions.status], [200, 200]);
});

test('a route that throws answers here as it does on its own', async () => {
  const over = { DB: holding('intro_propositions', failing()) };
  const got = (await of(FOUNDER, over)).propositions;
  const own = await ask(SOURCES.propositions, FOUNDER, over);
  assert.ok(own.status >= 500, 'the matches are really down');
  assert.deepEqual([got.status, got.body], [own.status, await own.json()]);
});
