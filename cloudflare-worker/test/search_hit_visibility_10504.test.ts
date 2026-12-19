/**
 * D10504 (#10504) — global search returns a `project` or `document` hit only to a caller who can open it now
 * (the owner's rule (a)). Over a stubbed index that returns two founders' project and document hits, each caller's
 * hits, groups and group counts match the rule; deal and research behaviour is unchanged; the admin keeps every type.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/search_hit_visibility_10504.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { withThrownResponses } from '../src/util/thrownResponse.ts';
import search from '../src/routes/search.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';

const SECRET = ['d10504', 'search', 'visibility', 'fixture', 'secret'].join('-');
const ADA = 1, FAY = 2, OLI = 3, COL = 4, PIA = 5, IAN = 6;
const P_FAY = 100, P_OLI = 101, D_FAY = 500, D_OLI = 501, DOC_FAY = 900, DOC_OLI = 901;

function fixture() {
  const db = new DatabaseSync(':memory:', { ...SCHEMA_OPTIONS });
  loadSchema(db);
  db.exec('PRAGMA foreign_keys = OFF');
  const u = db.prepare('INSERT INTO users (id, email, role, name, founder_id, is_active) VALUES (?, ?, ?, ?, ?, 1)');
  u.run(ADA, 'ada@example.test', 'admin', 'Ada Admin', null);
  u.run(FAY, 'fay@example.test', 'founder', 'Fay Founder', 10);
  u.run(OLI, 'oli@example.test', 'founder', 'Oli Other', 11);
  u.run(COL, 'col@example.test', 'founder', 'Col Cofounder', null);
  u.run(PIA, 'pia@example.test', 'partner', 'Pia Partner', null);
  u.run(IAN, 'ian@example.test', 'investor', 'Ian Investor', null);
  const s = db.prepare("INSERT INTO user_sessions (user_id, jti, factor, created_at) VALUES (?, ?, 'password', datetime('now'))");
  for (const id of [ADA, FAY, OLI, COL, PIA, IAN]) s.run(id, `jti-${id}`);
  db.prepare("INSERT INTO founders (id, name, email) VALUES (10, 'Fay Founder', 'fay@example.test'), (11, 'Oli Other', 'oli@example.test')").run();
  db.prepare("INSERT INTO projects (id, name, founder_id) VALUES (?, 'Fay Labs', 10), (?, 'Oli Works', 11)").run(P_FAY, P_OLI);
  db.prepare("INSERT INTO project_members (project_id, user_id, role, status) VALUES (?, ?, 'cofounder', 'accepted')").run(P_FAY, COL);
  db.prepare("INSERT INTO deals (id, uid, project_id, status) VALUES (?, 'deal-fay', ?, 'active'), (?, 'deal-oli', ?, 'active')").run(D_FAY, P_FAY, D_OLI, P_OLI);
  db.prepare("INSERT INTO legal_documents (id, deal_id, type, status, content) VALUES (?, ?, 'SAFE', 'generated', '{}'), (?, ?, 'SAFE', 'generated', '{}')").run(DOC_FAY, D_FAY, DOC_OLI, D_OLI);
  db.prepare('INSERT INTO deal_invitations (deal_id, investor_user_id) VALUES (?, ?)').run(D_FAY, IAN);
  return db;
}

/** The stub index: both founders' project and document vectors, a stale research_doc vector, and nothing else. */
const hit = (type: string, id: number, title: string) => ({
  id: `${type}:${id}`, score: 0.9, metadata: { type, entity_id: id, title, url: `/${type}/${id}`, snippet: `${title} snippet` },
});
const searchEnv = {
  AI: { run: async () => ({ data: [new Array(768).fill(0.01)] }) },
  VECTORIZE: {
    query: async () => ({ matches: [
      hit('project', P_FAY, 'Fay Labs'), hit('project', P_OLI, 'Oli Works'),
      hit('document', DOC_FAY, 'SAFE (deal #500)'), hit('document', DOC_OLI, 'SAFE (deal #501)'),
      hit('research_doc', 77, 'Private research'),
    ] }),
  },
};

async function call(db: DatabaseSync, who: number, path: string) {
  const app = new Hono<any>();
  app.route('/api/search', search);
  app.onError((err: any, c) => {
    const status = AUTH_ERROR_STATUSES[String(err?.message || '')];
    if (status) return c.json({ detail: err.message }, status);
    throw err;
  });
  const token = await new SignJWT({ user_id: who, jti: `jti-${who}` }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(SECRET));
  const res = await withThrownResponses(() => app.request(path, { headers: { Authorization: `Bearer ${token}` } },
    { DB: d1Over(db), JWT_SECRET: SECRET, ...searchEnv } as any));
  const text = await res.text();
  return { status: res.status, body: JSON.parse(text), text };
}

const idsOf = (hits: any[], type: string) => hits.filter((h) => h.type === type).map((h) => h.entity_id).sort();

/** For each caller: the project and document ids the rule allows. */
const EXPECTED: Record<number, { project: number[]; document: number[] }> = {
  [ADA]: { project: [P_FAY, P_OLI], document: [DOC_FAY, DOC_OLI] }, // the admin: every type (positive control)
  [FAY]: { project: [P_FAY], document: [DOC_FAY] },                 // her own venture, deal and document only
  [OLI]: { project: [P_OLI], document: [DOC_OLI] },                 // the other founder: his own only
  [COL]: { project: [P_FAY], document: [] },                        // an accepted member opens the venture, not the deal
  [PIA]: { project: [], document: [DOC_FAY, DOC_OLI] },             // a partner is deal staff, but no project member
  [IAN]: { project: [P_FAY, P_OLI], document: [DOC_FAY] },          // D702: findable ventures; the deal he is invited to
};

test('grouped and ungrouped answers: each caller gets exactly the hits, groups and counts the rule allows', async () => {
  const db = fixture();
  for (const [who, want] of Object.entries(EXPECTED).map(([k, v]) => [Number(k), v] as const)) {
    for (const path of ['/api/search?q=safe', '/api/search?q=safe&grouped=1']) {
      const r = await call(db, who, path);
      assert.equal(r.status, 200, `${who} ${path}: ${r.text}`);
      for (const type of ['project', 'document'] as const) {
        const allowed = r.body.allowed_types.includes(type);
        assert.deepEqual(idsOf(r.body.hits, type), allowed ? want[type] : [], `${who} ${path} hits.${type}`);
        if (allowed) {
          assert.deepEqual((r.body.groups[type] || []).map((h: any) => h.entity_id).sort(), want[type], `${who} ${path} groups.${type}`);
          assert.equal((r.body.groups[type] || []).length, want[type].length, `${who} ${path} count of ${type}`);
        }
      }
      assert.ok(!r.text.includes('research_doc') && !r.text.includes('Private research'), 'research_doc stays out of general search');
    }
  }
});

test('the per-type request applies the same rule', async () => {
  const db = fixture();
  for (const [who, want] of Object.entries(EXPECTED).map(([k, v]) => [Number(k), v] as const)) {
    for (const type of ['project', 'document'] as const) {
      const r = await call(db, who, `/api/search?q=safe&type=${type}`);
      if (r.body.warning === 'type not available for your role') continue;
      assert.deepEqual(idsOf(r.body.hits, type), want[type], `${who} type=${type}`);
    }
  }
});

test('a title, snippet or deal number of a hit the caller cannot open never reaches the wire', async () => {
  const db = fixture();
  const r = await call(db, FAY, '/api/search?q=safe&grouped=1');
  assert.doesNotMatch(r.text, /Oli Works|deal #501/);
});

test('a deleted venture is dropped for everyone, the admin included', async () => {
  const db = fixture();
  db.prepare("UPDATE projects SET deleted_at = datetime('now') WHERE id = ?").run(P_OLI);
  for (const who of [ADA, OLI, IAN]) {
    const r = await call(db, who, '/api/search?q=safe');
    assert.ok(!idsOf(r.body.hits, 'project').includes(P_OLI), `${who}`);
    assert.ok(!idsOf(r.body.hits, 'document').includes(DOC_OLI), `${who}: its deal's document too`);
  }
});

test('D702 is unchanged: an investor loses a venture whose founder chose introductions only', async () => {
  const db = fixture();
  db.prepare('UPDATE projects SET investor_findable = 0 WHERE id = ?').run(P_OLI);
  const r = await call(db, IAN, '/api/search?q=safe');
  assert.deepEqual(idsOf(r.body.hits, 'project'), [P_FAY]);
});
