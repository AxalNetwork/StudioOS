/**
 * D9816 (#9816) part 3 — the Worker side of the private draft that the page relies on, through the real routes on
 * tables built from the migration files: a one-field draft publishes without clearing the rest, a publish sent twice
 * applies once, a draft or profile changed between the route's read and its write publishes nothing, and until Publish nobody else (another advisor, the published read, the public read) sees the
 * draft. Invented advisors with `.invalid` addresses. The harness is D9818's (`advisor_profile_draft_stale_9818`).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import advisors from '../src/routes/advisors.ts';
import { mount as profileDraftMount } from '../src/routes/advisors_profile_draft.ts';
import { attachRouteRegistry } from '../src/util/routeRegistry.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const SQL = resolve(HERE, '../sql');
const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const migration = (n: string) => readFileSync(`${SQL}/migrations/${n}.sql`, 'utf8');
const ORLA = 91, ADMIN = 92, PIET = 93;

function makeD1(db: InstanceType<typeof DatabaseSync>) {
  const coerce = (a: any[]) => a.map((v) => (v === undefined ? null : v === true ? 1 : v === false ? 0 : v));
  return {
    prepare(sql: string) {
      let b: any[] = [];
      const api: any = {
        bind: (...x: any[]) => { b = coerce(x); return api; },
        async first() { return db.prepare(sql).get(...b) ?? null; },
        async all() { return { results: db.prepare(sql).all(...b) }; },
        async run() { const r = db.prepare(sql).run(...b); return { meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) } }; },
      };
      return api;
    },
    async exec(sql: string) { db.exec(sql); return { count: 0, duration: 0 }; },
    async batch(x: any[]) { const o = []; for (const st of x || []) o.push(await st.run()); return o; },
  };
}

function fixture() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: true, enableDoubleQuotedStringLiterals: true });
  db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, role TEXT NOT NULL, advisor_id INTEGER,
    is_active INTEGER NOT NULL DEFAULT 1, jwt_min_iat INTEGER, name TEXT, email TEXT)`);
  for (const m of ['201_advisors_table_in_ledger', '202_advisor_profile_fields', '202611121450_5315_advisor_profile_drafts',
    '202611041822_account_licences', '202612051029_9818_advisor_profile_changes']) db.exec(migration(m));
  const u = db.prepare('INSERT INTO users (id, role, advisor_id, name, email) VALUES (?,?,?,?,?)');
  u.run(ORLA, 'advisor', 1, 'Orla Quenby', 'orla@advisor.invalid');
  u.run(ADMIN, 'admin', null, 'Ops Desk', 'ops@studio.invalid');
  u.run(PIET, 'advisor', 2, 'Piet Vandal', 'piet@advisor.invalid');
  db.prepare('INSERT INTO advisors (id, uid, user_id, display_name, email, updated_at) VALUES (?,?,?,?,?,?)')
    .run(1, 'adv-orla', ORLA, 'Orla Quenby', 'orla@advisor.invalid', '2026-11-01T09:00:00.000Z');
  db.prepare('INSERT INTO advisors (id, uid, user_id, display_name, email, updated_at) VALUES (?,?,?,?,?,?)')
    .run(2, 'adv-piet', PIET, 'Piet Vandal', 'piet@advisor.invalid', '2026-11-01T09:00:00.000Z');
  return { db, env: { JWT_SECRET, ENVIRONMENT: 'development', DB: makeD1(db) } as any };
}

const app = new Hono();
const registry = attachRouteRegistry(app, [{ file: 'advisors_profile_draft.ts', mount: profileDraftMount }]);
app.route('/api/advisors', advisors);
app.route('/api/mentors', advisors);
registry.mountRemaining();

/** `support` signs the token a Super Admin's support session carries (D5366). */
const jwt = (id: number, role: string, support = false) => new SignJWT({ user_id: id, role, ...(support ? { impersonated_by: ADMIN } : {}) })
  .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
async function call(env: any, method: string, path: string, body?: unknown, support = false, as = ORLA) {
  const headers: Record<string, string> = { Authorization: `Bearer ${await jwt(as, 'advisor', support)}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) },
    env, { waitUntil() {}, passThroughOnException() {} } as any);
  return { status: res.status, body: await res.json().catch(() => null) as any };
}
const DRAFT = '/api/advisors/me/profile-draft';


const row = (db: any) => ({ ...db.prepare('SELECT headline, display_name, timezone, country FROM advisors WHERE id = 1').get() });
const drafts = (db: any) => Number((db.prepare('SELECT COUNT(*) AS n FROM advisor_profile_drafts').get() as any).n);

test('a draft that changes one field publishes that field and keeps every other published field', async () => {
  const { db, env } = fixture();
  db.exec("UPDATE advisors SET timezone = 'Europe/Berlin', country = 'Germany', headline = 'Published headline' WHERE id = 1");
  const saved = await call(env, 'PATCH', DRAFT, { headline: 'Draft headline' });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const keys = Object.keys(JSON.parse((db.prepare('SELECT fields_json AS f FROM advisor_profile_drafts').get() as any).f)).sort();
  assert.deepEqual(keys, ['availability_note', 'bio', 'country', 'display_name', 'expertise_json', 'headline', 'headshot_url',
    'hourly_rate_usd', 'languages_json', 'linkedin_url', 'sectors_json', 'stages_json', 'timezone'],
    'a draft carries every field the publish trigger copies, so publishing never clears one it did not change');
  const pub = await call(env, 'POST', `${DRAFT}/publish`, { revision: saved.body.draft.revision });
  assert.equal(pub.status, 200, JSON.stringify(pub.body));
  assert.deepEqual(row(db), { headline: 'Draft headline', display_name: 'Orla Quenby', timezone: 'Europe/Berlin', country: 'Germany' });
});

test('the same publish sent twice (a double click) applies once; the second is told the draft changed', async () => {
  const { db, env } = fixture();
  const saved = await call(env, 'PATCH', DRAFT, { headline: 'Published once' });
  const out = await Promise.all([1, 2].map(() => call(env, 'POST', `${DRAFT}/publish`, { revision: saved.body.draft.revision })));
  assert.deepEqual(out.map((r) => r.status).sort(), [200, 409], JSON.stringify(out.map((r) => r.body)));
  assert.equal(out.find((r) => r.status === 409)!.body.error, 'profile_draft_conflict');
  assert.equal(drafts(db), 0, 'the published draft is gone');
  const changes = Number((db.prepare("SELECT COUNT(*) AS n FROM advisor_profile_changes WHERE advisor_id = 1").get() as any)?.n ?? 0);
  assert.ok(changes <= 1, 'at most one recorded change for one publish');
  assert.equal(row(db).headline, 'Published once');
});

test('until Publish the draft is private: not in the published read, the public read or another advisor\'s draft', async () => {
  const { db, env } = fixture();
  assert.equal((await call(env, 'PATCH', DRAFT, { headline: 'Private draft text' })).status, 200);
  const mine = await call(env, 'GET', '/api/advisors/me');
  assert.equal(mine.status, 200, JSON.stringify(mine.body));
  assert.ok(!JSON.stringify(mine.body).includes('Private draft text'), 'the published read is the published row');
  const pub = await call(env, 'GET', '/api/advisors/adv-orla', undefined, false, PIET);
  assert.ok(!JSON.stringify(pub.body ?? {}).includes('Private draft text'), `the public read never shows a draft (${pub.status})`);
  const other = await call(env, 'GET', DRAFT, undefined, false, PIET);
  assert.equal(other.status, 200, JSON.stringify(other.body));
  assert.equal(other.body.draft, null, 'another advisor\'s /me/profile-draft is their own, and they have none');
  const otherPublish = await call(env, 'POST', `${DRAFT}/publish`, { revision: (await call(env, 'GET', DRAFT)).body.draft.revision }, false, PIET);
  assert.deepEqual([otherPublish.status, otherPublish.body.error], [409, 'profile_draft_conflict'], 'Orla\'s revision means nothing on Piet\'s draft');
  assert.equal(row(db).headline, null, 'nothing was published');
  assert.equal(drafts(db), 1);
});

/** Runs `hook` once, just before the publish's guarded UPDATE: a write that lands between the route's read and its write. */
function between(env: any, hook: () => void) {
  const real = env.DB;
  let armed = true;
  env.DB = { ...real, prepare(sql: string) {
    const st = real.prepare(sql);
    if (!/SET publish_requested_at/.test(sql)) return st;
    const make = (st: any): any => { const run = st.run.bind(st);
    const wrap: any = { ...st, bind: (...x: any[]) => make(st.bind(...x)), run: async () => { if (armed) { armed = false; hook(); } return run(); } };
    return wrap; }; return make(st);
  } };
}

test('a draft saved again, or a profile published elsewhere, between the read and the write publishes nothing', async () => {
  for (const [what, sql, code] of [
    ['a newer draft revision', "UPDATE advisor_profile_drafts SET revision = 'rev-newer' WHERE advisor_id = 1", 'profile_draft_conflict'],
    ['a profile write elsewhere', "UPDATE advisors SET headline = 'Written elsewhere', updated_at = '2026-11-30T00:00:00.000Z' WHERE id = 1", 'profile_draft_conflict'],
  ] as const) {
    const { db, env } = fixture();
    const saved = await call(env, 'PATCH', DRAFT, { headline: 'Draft headline' });
    between(env, () => db.exec(sql));
    const pub = await call(env, 'POST', `${DRAFT}/publish`, { revision: saved.body.draft.revision });
    assert.deepEqual([pub.status, pub.body?.error], [409, code], `${what}: ${JSON.stringify(pub.body)}`);
    assert.notEqual(row(db).headline, 'Draft headline', `${what}: the draft did not reach the published profile`);
    assert.equal(drafts(db), 1, `${what}: the draft is kept`);
  }
});
