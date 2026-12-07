/**
 * D9818 (#9818): a stale profile draft names the change that made it stale,
 * its date and its source. Invented advisors with `.invalid` addresses, on the
 * tables built from the migration files themselves; no model call, no email.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { SignJWT } from 'jose';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import advisors from '../src/routes/advisors.ts';
import { mount as profileDraftMount } from '../src/routes/advisors_profile_draft.ts';
import { attachRouteRegistry } from '../src/util/routeRegistry.ts';
import { routeAnswer } from '../src/services/advisor/writeRouter.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const SQL = resolve(HERE, '../sql');
const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const migration = (n: string) => readFileSync(`${SQL}/migrations/${n}.sql`, 'utf8');
const ORLA = 91, ADMIN = 92;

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
  db.prepare('INSERT INTO advisors (id, uid, user_id, display_name, email, updated_at) VALUES (?,?,?,?,?,?)')
    .run(1, 'adv-orla', ORLA, 'Orla Quenby', 'orla@advisor.invalid', '2026-11-01T09:00:00.000Z');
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
async function call(env: any, method: string, path: string, body?: unknown, support = false) {
  const headers: Record<string, string> = { Authorization: `Bearer ${await jwt(ORLA, 'advisor', support)}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) },
    env, { waitUntil() {}, passThroughOnException() {} } as any);
  return { status: res.status, body: await res.json().catch(() => null) as any };
}
const DRAFT = '/api/advisors/me/profile-draft';

/** A draft saved on the current profile, then a write elsewhere; returns the GET's draft and the write's response. */
async function staleAfter(env: any, write: () => Promise<{ status: number; body: any }>) {
  const saved = await call(env, 'PATCH', DRAFT, { headline: 'Draft headline' });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.draft.stale_since, null, 'a draft just saved is fresh');
  const w = await write();
  assert.equal(w.status, 200, JSON.stringify(w.body));
  const { draft } = (await call(env, 'GET', DRAFT)).body;
  return { draft, written: w.body };
}

test('a profile saved from another tab makes the draft stale with the editor as its source', async () => {
  const { env } = fixture();
  const { draft, written } = await staleAfter(env, () => call(env, 'POST', '/api/advisors/me', { bio: 'Saved in tab B' }));
  assert.equal(draft.stale, true);
  assert.deepEqual(draft.stale_since, { at: written.updated_at, source: 'profile_editor' });
});

test('an admin support-session edit makes the draft stale with admin_support as its source', async () => {
  const { env } = fixture();
  const { draft, written } = await staleAfter(env, () => call(env, 'POST', '/api/advisors/me', { bio: 'Fixed by ops' }, true));
  assert.deepEqual(draft.stale_since, { at: written.updated_at, source: 'admin_support' });
  // Through the mentor mount, the support session still names the admin.
  await call(env, 'DELETE', DRAFT, { revision: draft.revision });
  const again = await staleAfter(env, () => call(env, 'POST', '/api/mentors/me', { bio: 'Fixed again by ops' }, true));
  assert.deepEqual(again.draft.stale_since, { at: again.written.updated_at, source: 'admin_support' });
});

test('an edit through the mentor route makes the draft stale with mentor_profile as its source', async () => {
  const { env } = fixture();
  const { draft, written } = await staleAfter(env, () => call(env, 'POST', '/api/mentors/me', { bio: 'Saved as mentor' }));
  assert.deepEqual(draft.stale_since, { at: written.updated_at, source: 'mentor_profile' });
});

test('an Eadwyn answer to a profile question makes the draft stale with eadwyn as its source', async () => {
  const { env, db } = fixture();
  const orla = { id: ORLA, role: 'advisor', advisor_id: 1, licences: ['advisor'], email: 'orla@advisor.invalid' } as any;
  const { draft } = await staleAfter(env, async () => {
    const r = await routeAnswer(env, orla, 'advisor.profile.bio', 'Answered in the Eadwyn chat');
    return { status: r.status === 'saved' ? 200 : 500, body: r };
  });
  const at = (db.prepare('SELECT updated_at FROM advisors WHERE id = 1').get() as any).updated_at;
  assert.deepEqual(draft.stale_since, { at, source: 'eadwyn' });
});

test('a fresh draft returns no source, also after a publish and a new draft', async () => {
  const { env } = fixture();
  const first = await call(env, 'PATCH', DRAFT, { headline: 'First' });
  let got = (await call(env, 'GET', DRAFT)).body.draft;
  assert.deepEqual([got.stale, got.stale_since], [false, null]);
  const published = await call(env, 'POST', `${DRAFT}/publish`, { revision: first.body.draft.revision });
  assert.equal(published.status, 200, JSON.stringify(published.body));
  await call(env, 'PATCH', DRAFT, { headline: 'Second' });
  got = (await call(env, 'GET', DRAFT)).body.draft;
  assert.deepEqual([got.stale, got.stale_since], [false, null], 'a publish is not a change that makes the next draft stale');
});

test('a change with no record, or whose record could not be stored, is stale with source null', async () => {
  const { env, db } = fixture();
  const { draft } = await staleAfter(env, async () => {
    db.prepare("UPDATE advisors SET bio = 'Older writer', updated_at = '2026-11-20T08:00:00.000Z' WHERE id = 1").run();
    return { status: 200, body: {} };
  });
  assert.deepEqual(draft.stale_since, { at: '2026-11-20T08:00:00.000Z', source: null });

  // Storage failure: the change table refuses the write. The save still lands; the reason reads "not recorded".
  const other = fixture();
  other.db.exec(`CREATE TRIGGER refuse_change BEFORE INSERT ON advisor_profile_changes
    BEGIN SELECT RAISE(ABORT, 'synthetic storage failure'); END`);
  const err = console.error; console.error = () => {};
  try {
    const r = await staleAfter(other.env, () => call(other.env, 'POST', '/api/advisors/me', { bio: 'Saved anyway' }));
    assert.deepEqual(r.draft.stale_since, { at: r.written.updated_at, source: null });
    assert.equal(r.written.bio, 'Saved anyway');
  } finally { console.error = err; }
});

test('the publish trigger advisor_profile_drafts_publish is unchanged', () => {
  const trigger = (s: string) => {
    const m = s.match(/CREATE TRIGGER IF NOT EXISTS advisor_profile_drafts_publish[\s\S]*?\bEND\b/);
    assert.ok(m, 'trigger found');
    return createHash('sha256').update(m[0].replace(/\s+/g, ' ')).digest('hex');
  };
  const pinned = '314f296092bcb39fa294fd550132d09ce59d6eb420d7e42c4a32a6e0fe7a6e58';
  assert.equal(trigger(migration('202611121450_5315_advisor_profile_drafts')), pinned, 'the D5315 migration');
  assert.equal(trigger(readFileSync(resolve(HERE, '../src/services/advisorStoresSchema.ts'), 'utf8')), pinned, 'the runtime bootstrap');
  assert.doesNotMatch(migration('202612051029_9818_advisor_profile_changes'), /(CREATE|DROP)\s+TRIGGER/i, 'D9818 adds or replaces no trigger');
});
