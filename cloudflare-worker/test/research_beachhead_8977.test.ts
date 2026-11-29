/**
 * #8977 review B — making a segment the beachhead is one owner-scoped, version-checked request: the old beachhead is
 * cleared and the new one set in one batch, or neither changes. Real SQLite with the baseline and every migration;
 * made-up data. The first-hand route for the old two-step client (clear, then set) is the PUT this replaces.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/research_beachhead_8977.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { d1Over } from './_d1_sqlite.mjs';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import projects from '../src/routes/research_projects.ts';
import studies from '../src/routes/research_studies.ts';

const app = new Hono().route('/api/research/projects', studies).route('/api/research/projects', projects);
app.onError((error, c) => c.json({ detail: error.message }, error.message === 'Unauthorized' ? 401 : 500));
const SECRET = 'unit-research-beachhead-8977-0123456789abcdef';
const RID = '5d1c7e2a-0b0f-4e8b-9a61-3f2d7c9e4a77';
const OWNER = 701, OTHER = 702, COFOUNDER = 703;

function fixture() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.exec(`INSERT INTO founders (id, name, email) VALUES (50, 'Ada', 'ada@example.test'), (51, 'Bo', 'bo@example.test');
    INSERT INTO users (id, email, name, role, founder_id, is_active) VALUES
      (701, 'owner@example.test', 'Owner', 'founder', 50, 1),
      (702, 'other@example.test', 'Other', 'founder', 51, 1),
      (703, 'cofounder@example.test', 'Cofounder', 'founder', 50, 1);
    INSERT INTO projects (id, name, founder_id) VALUES (900, 'North Venture', 50), (901, 'South Venture', 51);
    INSERT INTO customer_segments (id, project_id, name, name_norm, archived_at) VALUES
      (11, 900, 'Clinics', 'clinics', NULL), (12, 900, 'Old list', 'old list', '2026-10-01 00:00:00'),
      (13, 901, 'Theirs', 'theirs', NULL), (14, 900, 'Labs', 'labs', NULL);`);
  db.exec('PRAGMA foreign_keys=ON');
  const underlying = d1Over(db);
  const hooks: { failBatch?: boolean; failRead?: boolean; commitThenFail?: boolean } = {};
  const DB = {
    ...underlying,
    prepare(sql: string) {
      const st = underlying.prepare(sql);
      if (hooks.failRead && /FROM research_study_segments g/.test(sql)) {
        return { ...st, bind: (...a: any[]) => ({ ...st.bind(...a), first: async () => { throw new Error('D1_ERROR: read failed'); } }) };
      }
      return st;
    },
    async batch(stmts: any[]) {
      if (hooks.failBatch) throw new Error('D1_ERROR: connection closed');
      if (hooks.commitThenFail) { await underlying.batch(stmts); throw new Error('D1_ERROR: response lost'); }
      return underlying.batch(stmts);
    },
  };
  return { db, hooks, env: { DB, JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any };
}
type F = ReturnType<typeof fixture>;

async function call(f: F, method: string, path: string, body?: unknown, who = OWNER, support = false) {
  const token = await new SignJWT({ user_id: who, role: 'founder', ...(support ? { impersonated_by: 9000 } : {}) })
    .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
  const response = await app.request(`/api/research/projects${path}`, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }, f.env);
  return { status: response.status, body: await response.json() as any };
}
const count = (f: F, table: string) => Number((f.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as any).n);
const row = (f: F, sql: string, ...args: any[]) => f.db.prepare(sql).get(...args) as any;
const receipts = (f: F) => f.db.prepare("SELECT action, details FROM activity_logs WHERE action LIKE 'research_%' ORDER BY id").all() as any[];
const newProject = async (f: F, who = OWNER) => (await call(f, 'POST', '', { question: 'Who buys clinic scheduling software?' }, who)).body.item.uid as string;
/** A project with a study and one segment. */
async function withSegment(f: F, extra: Record<string, unknown> = {}) {
  const uid = await newProject(f);
  assert.equal((await call(f, 'PUT', `/${uid}/study`, { version: 0, product: 'Clinic scheduling' })).status, 201);
  const seg = await call(f, 'POST', `/${uid}/study/segments`, { name: 'Small clinics', ...extra });
  assert.equal(seg.status, 201);
  return { uid, seg: seg.body.segment };
}


/** A study with two segments: A is the beachhead, B is not. */
async function twoSegments(f: F) {
  const { uid, seg } = await withSegment(f, { beachhead: true });
  const b = await call(f, 'POST', `/${uid}/study/segments`, { name: 'Group practices' });
  assert.equal(b.status, 201);
  return { uid, a: seg, b: b.body.segment };
}
const seg = (f: F, uid: string) => ({ ...row(f, 'SELECT beachhead, version FROM research_study_segments WHERE uid = ?', uid) });

test('one request moves the beachhead from A to B, both rows versioned, with a receipt', async () => {
  const f = fixture();
  const { uid, a, b } = await twoSegments(f);
  const r = await call(f, 'POST', `/${uid}/study/segments/${b.uid}/beachhead`, { version: b.version, replaces: { uid: a.uid, version: a.version } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.segment.beachhead, true);
  assert.equal(r.body.replaced.beachhead, false);
  assert.deepEqual(seg(f, a.uid), { beachhead: 0, version: a.version + 1 });
  assert.deepEqual(seg(f, b.uid), { beachhead: 1, version: b.version + 1 });
  assert.ok(receipts(f).some((x) => x.action === 'research_study_beachhead_replaced'));
});

test('a stale version on the new beachhead changes neither row: the old one is kept', async () => {
  // Mutation checked: the clear statement without the target's version check → A is cleared and B is not set.
  const f = fixture();
  const { uid, a, b } = await twoSegments(f);
  f.db.prepare('UPDATE research_study_segments SET version = version + 1 WHERE uid = ?').run(b.uid); // someone saved B
  const r = await call(f, 'POST', `/${uid}/study/segments/${b.uid}/beachhead`, { version: b.version, replaces: { uid: a.uid, version: a.version } });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.error, 'beachhead_changed');
  assert.match(r.body.message, /Nothing was changed/);
  assert.deepEqual(seg(f, a.uid), { beachhead: 1, version: a.version }, 'the original beachhead is kept');
  assert.equal(seg(f, b.uid).beachhead, 0);
});

for (const moved of ['A', 'B'] as const) {
  test(`a change to ${moved} between the read and the batch changes neither row`, async () => {
    // Mutations checked: (A) the set statement without NOT EXISTS → the unique index throws and the route answers
    // 500 save_rolled_back; (B) the clear statement without the target's version check → A is cleared, B is not set,
    // and the route answers 503.
    const f = fixture();
    const { uid, a, b } = await twoSegments(f);
    const real = f.env.DB.batch;
    f.env.DB.batch = async (stmts: any[]) => {
      f.db.prepare('UPDATE research_study_segments SET version = version + 1 WHERE uid = ?').run(moved === 'A' ? a.uid : b.uid);
      return real(stmts);
    };
    const r = await call(f, 'POST', `/${uid}/study/segments/${b.uid}/beachhead`, { version: b.version, replaces: { uid: a.uid, version: a.version } });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.error, 'beachhead_changed');
    assert.equal(seg(f, a.uid).beachhead, 1, 'the original beachhead is kept');
    assert.equal(seg(f, b.uid).beachhead, 0);
  });
}

test('replaces must name the beachhead that is there; a missing one, another one or a stale version is refused', async () => {
  const f = fixture();
  const { uid, a, b } = await twoSegments(f);
  for (const replaces of [null, { uid: b.uid, version: b.version }, { uid: a.uid, version: a.version + 5 }]) {
    const r = await call(f, 'POST', `/${uid}/study/segments/${b.uid}/beachhead`, { version: b.version, replaces });
    assert.equal(r.status, 409, JSON.stringify(replaces));
    assert.equal(r.body.error, 'beachhead_changed');
  }
  assert.equal((await call(f, 'POST', `/${uid}/study/segments/${b.uid}/beachhead`, { version: b.version, replaces: 'A' })).body.error, 'invalid_replaces');
  assert.equal(seg(f, a.uid).beachhead, 1);
});

test('with no beachhead yet, replaces is null and the segment is set', async () => {
  const f = fixture();
  const { uid, seg: s } = await withSegment(f);
  const r = await call(f, 'POST', `/${uid}/study/segments/${s.uid}/beachhead`, { version: s.version, replaces: null });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.replaced, null);
  assert.equal(seg(f, s.uid).beachhead, 1);
});

test('another member cannot move it, and a support session or an archived project is refused', async () => {
  const f = fixture();
  const { uid, a, b } = await twoSegments(f);
  const body = { version: b.version, replaces: { uid: a.uid, version: a.version } };
  assert.equal((await call(f, 'POST', `/${uid}/study/segments/${b.uid}/beachhead`, body, OTHER)).status, 404);
  assert.equal((await call(f, 'POST', `/${uid}/study/segments/${b.uid}/beachhead`, body, OWNER, true)).status, 403);
  f.db.prepare("UPDATE research_projects SET status = 'archived', archived_at = datetime('now') WHERE uid = ?").run(uid);
  assert.equal((await call(f, 'POST', `/${uid}/study/segments/${b.uid}/beachhead`, body)).status, 409);
  assert.equal(seg(f, a.uid).beachhead, 1);
});

test('a batch that fails is read back: undone says so, and a commit whose answer was lost reads as done', async () => {
  // Mutation checked: answering from the batch's throw instead of the rows → the committed case answers 500.
  const f = fixture();
  const { uid, a, b } = await twoSegments(f);
  const body = { version: b.version, replaces: { uid: a.uid, version: a.version } };
  f.hooks.failBatch = true;
  const undone = await call(f, 'POST', `/${uid}/study/segments/${b.uid}/beachhead`, body);
  assert.equal(undone.status, 500, JSON.stringify(undone.body));
  assert.equal(undone.body.error, 'save_rolled_back');
  assert.equal(undone.body.rolled_back, true);
  assert.equal(seg(f, a.uid).beachhead, 1);
  f.hooks.failBatch = false;
  f.hooks.commitThenFail = true;
  const done = await call(f, 'POST', `/${uid}/study/segments/${b.uid}/beachhead`, body);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(seg(f, b.uid).beachhead, 1);
  assert.equal(seg(f, a.uid).beachhead, 0);
});
