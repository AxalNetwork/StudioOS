/**
 * D9833 (#9833): `GET /api/research/brief-notes/open-counts` counts the
 * caller's unsettled brief notes per client and in total, over live advisor
 * grants only, and returns counts, never note text. Invented advisors,
 * founders, projects and notes at `.invalid` addresses; no model call, no email.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/research_brief_note_counts_9833.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import research from '../src/routes/research.ts';
import researchClientPrep from '../src/routes/research_client_prep.ts';
import counts, { mount } from '../src/routes/research_brief_note_counts.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { isUnauthenticated, unauthenticatedBody } from '../src/util/authErrors.ts';

const app = new Hono().route('/api/research', counts).route('/api/research', researchClientPrep).route('/api/research', research);
// The Worker's own mapping (index.ts): no session is the shared 401.
app.onError((error, c) => isUnauthenticated(error) ? c.json(unauthenticatedBody(), 401) : c.json({ detail: 'error' }, 500));
const SECRET = 'unit-research-brief-note-counts-secret-0123456789';
const sql = (name: string) => readFileSync(new URL(`../sql/${name}`, import.meta.url), 'utf8');

const FOUNDER_A = 911, FOUNDER_B = 912, FOUNDER_C = 913;
const ADVISOR = 921, OTHER_ADVISOR = 922;
const [HALDEN, MORROW, QUILL] = [81, 82, 83];

function fixture() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
  const baseline = sql('schema_baseline.sql');
  for (const t of ['users', 'projects']) {
    const at = baseline.indexOf(`CREATE TABLE ${t} (`);
    db.exec(baseline.slice(at, baseline.indexOf(';', at) + 1));
  }
  db.exec(sql('migrations/218_advisor_client_grants.sql'));
  db.exec(sql('migrations/222_research_brief_notes.sql'));
  db.exec(`INSERT INTO users (id,email,name,role,founder_id) VALUES
    (${FOUNDER_A},'ines@halden.invalid','Ines Varga','founder',6001),
    (${FOUNDER_B},'teo@morrow.invalid','Teo Lindqvist','founder',6002),
    (${FOUNDER_C},'ama@quill.invalid','Ama Osei','founder',6003),
    (${ADVISOR},'rhea@advisor.invalid','Rhea Falk','advisor',NULL),
    (${OTHER_ADVISOR},'bram@advisor.invalid','Bram Ostin','advisor',NULL)`);
  db.exec(`INSERT INTO projects (id,uid,name,founder_id) VALUES
    (${HALDEN},'p-halden','Halden Kiln',6001), (${MORROW},'p-morrow','Morrow Freight',6002), (${QUILL},'p-quill','Quill Dairy',6003)`);
  const env: any = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development' };
  return { db, env };
}
type F = ReturnType<typeof fixture>;

let seq = 0;
const grant = (f: F, advisor: number, project: number, by: number, status = 'active', expiresAt: string | null = null) =>
  f.db.prepare(`INSERT INTO advisor_client_grants (uid,advisor_user_id,project_id,granted_by_user_id,status,expires_at,scope_project)
                VALUES (?,?,?,?,?,?,1)`).run(`g-${++seq}`, advisor, project, by, status, expiresAt);
const note = (f: F, owner: number, project: number, open: 0 | 1, body = 'Confirm the pallet-rate assumption') =>
  f.db.prepare(`INSERT INTO research_brief_notes (uid,owner_user_id,project_id,section,body,open) VALUES (?,?,?,?,?,?)`)
    .run(`n-${++seq}`, owner, project, 'Still open', body, open);

async function call(f: F, who: number) {
  const token = await new SignJWT({ user_id: who, role: 'advisor' })
    .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(SECRET));
  const res = await app.request('/api/research/brief-notes/open-counts', { headers: { Authorization: `Bearer ${token}` } }, f.env);
  return { status: res.status, body: await res.json() as any };
}

test('counts the caller\'s open notes per live client and in total, and returns no note text', async () => {
  const f = fixture();
  grant(f, ADVISOR, HALDEN, FOUNDER_A);
  grant(f, ADVISOR, MORROW, FOUNDER_B);
  note(f, ADVISOR, HALDEN, 1, 'SECRET-BODY-halden-1'); note(f, ADVISOR, HALDEN, 1); note(f, ADVISOR, HALDEN, 0);
  note(f, ADVISOR, MORROW, 1);
  const r = await call(f, ADVISOR);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body, { clients: [{ project: 'p-halden', open: 2 }, { project: 'p-morrow', open: 1 }], total: 3 });
  assert.doesNotMatch(JSON.stringify(r.body), /SECRET-BODY|Still open|pallet/);
});

test('a revoked or expired grant drops its client and its notes out; a future expiry still counts', async () => {
  const f = fixture();
  grant(f, ADVISOR, HALDEN, FOUNDER_A, 'revoked');
  grant(f, ADVISOR, MORROW, FOUNDER_B, 'active', '2020-01-01T00:00:00Z');
  grant(f, ADVISOR, QUILL, FOUNDER_C, 'active', '2099-01-01T00:00:00Z');
  note(f, ADVISOR, HALDEN, 1); note(f, ADVISOR, MORROW, 1); note(f, ADVISOR, QUILL, 1);
  assert.deepEqual((await call(f, ADVISOR)).body, { clients: [{ project: 'p-quill', open: 1 }], total: 1 });
});

test('another advisor\'s notes never count, on a shared client or on their own', async () => {
  const f = fixture();
  grant(f, ADVISOR, HALDEN, FOUNDER_A);
  grant(f, OTHER_ADVISOR, HALDEN, FOUNDER_A);
  grant(f, OTHER_ADVISOR, MORROW, FOUNDER_B);
  note(f, ADVISOR, HALDEN, 1);
  note(f, OTHER_ADVISOR, HALDEN, 1); note(f, OTHER_ADVISOR, HALDEN, 1); note(f, OTHER_ADVISOR, MORROW, 1);
  assert.deepEqual((await call(f, ADVISOR)).body, { clients: [{ project: 'p-halden', open: 1 }], total: 1 });
  assert.deepEqual((await call(f, OTHER_ADVISOR)).body,
    { clients: [{ project: 'p-halden', open: 2 }, { project: 'p-morrow', open: 1 }], total: 3 });
});

test('a real zero: a live client with only settled notes is listed at 0, and no grant is an empty list', async () => {
  const f = fixture();
  grant(f, ADVISOR, HALDEN, FOUNDER_A);
  note(f, ADVISOR, HALDEN, 0);
  assert.deepEqual((await call(f, ADVISOR)).body, { clients: [{ project: 'p-halden', open: 0 }], total: 0 });
  assert.deepEqual((await call(f, OTHER_ADVISOR)).body, { clients: [], total: 0 });
});

test('a storage failure is a 503 refusal, not 0, and leaks no store text', async () => {
  const f = fixture();
  grant(f, ADVISOR, HALDEN, FOUNDER_A);
  f.db.exec('DROP TABLE research_brief_notes');
  const err = console.error; const warn = console.warn; console.error = () => {}; console.warn = () => {};
  try {
    const r = await call(f, ADVISOR);
    assert.equal(r.status, 503);
    assert.equal(r.body.error, 'brief_note_counts_unavailable');
    assert.equal('total' in r.body, false);
    assert.doesNotMatch(JSON.stringify(r.body), /no such table|research_brief_notes/);
  } finally { console.error = err; console.warn = warn; }
});

test('signed out is refused', async () => {
  const f = fixture();
  const res = await app.request('/api/research/brief-notes/open-counts', {}, f.env);
  assert.equal(res.status, 401);
});

test('mounts at /api/research ahead of research.ts, and no other route answers its path', async () => {
  assert.deepEqual({ path: mount.path, before: mount.before }, { path: '/api/research', before: [research] });
  const matched = (app.router.match('GET', '/api/research/brief-notes/open-counts')[0] as any[])
    .map((e) => e[0][1]).filter((m) => m.method !== 'ALL').map((m) => `${m.method} ${m.path}`);
  assert.deepEqual(matched, ['GET /api/research/brief-notes/open-counts']);
});
