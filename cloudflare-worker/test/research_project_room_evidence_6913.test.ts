/**
 * D6913 part 5 (#6913, RS-15 B): a Research Project's evidence carries the room a data-room file came from, with the
 * grant's end while it is live, and its reason once the grant no longer reaches it (`routes/research_projects.ts`,
 * reading `roomRefsOf` from `services/roomLibrary.ts`, the same read as the Library).
 *
 * Real schema (`loadSchema`), real routes, synthetic fixtures:
 *   FOUNDER  owns venture 7's room, and a project of their own
 *   HOLDER   investor with an active grant on venture 7 and an NDA with the founder
 *   PEER     another investor with their own grant on venture 7
 *   ADMIN    an admin with a project of their own
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/research_project_room_evidence_6913.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import roomLibrary from '../src/routes/room_library.ts';
import research from '../src/routes/research.ts';
import projects from '../src/routes/research_projects.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-d6913-project-evidence-0123456789';
const FOUNDER = 1, HOLDER = 3, PEER = 4, ADMIN = 5;

function fixture(holderExpires: string | null = '2027-01-12T00:00:00Z') {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  loadSchema(db);
  const u = db.prepare(`INSERT INTO users (id, role, founder_id, name, email, is_active, investor_tier, investor_subscription_status) VALUES (?, ?, ?, ?, ?, 1, ?, 'active')`);
  u.run(FOUNDER, 'founder', 100, 'Mara', 'mara@co.example', 'free');
  u.run(HOLDER, 'investor', null, 'Theo', 'theo@vc.example', 'professional');
  u.run(PEER, 'investor', null, 'Pia', 'pia@vc.example', 'professional');
  u.run(ADMIN, 'admin', null, 'Ada', 'ada@axal.example', 'free');
  db.prepare(`INSERT INTO projects (id, uid, name, founder_id) VALUES (7, 'p-room', 'Halverton', 100)`).run();
  db.prepare(`INSERT INTO data_room_grants (id, uid, project_id, investor_user_id, granted_by_user_id, status, expires_at) VALUES (1, 'g-holder', 7, ?, ?, 'active', ?)`)
    .run(HOLDER, FOUNDER, holderExpires);
  db.prepare(`INSERT INTO data_room_grants (id, uid, project_id, investor_user_id, granted_by_user_id, status, expires_at) VALUES (2, 'g-peer', 7, ?, ?, 'active', NULL)`)
    .run(PEER, FOUNDER);
  db.exec(`
    INSERT INTO pairwise_ndas (party_a_user_id, party_b_user_id, status) VALUES (${FOUNDER}, ${HOLDER}, 'active');
    INSERT INTO data_room_files (id, uid, project_id, name, visibility, r2_key, content_type, size_bytes) VALUES
      (11, 'f-open', 7, 'Cohort retention Q3.xlsx', 'open', 'data-room/p-room/open', 'text/csv', 5000),
      (12, 'f-nda', 7, 'Term sheet draft.pdf', 'nda', 'data-room/p-room/nda', 'application/pdf', 9000);
    INSERT INTO data_room_library_settings (project_id, allow_library, updated_at) VALUES (7, 1, '2026-11-16');
    INSERT INTO research_documents (id, uid, owner_user_id, title, kind, index_state, chunk_count, r2_key, created_at) VALUES
      (900, 'own-upload', ${HOLDER}, 'Seed SaaS benchmarks 2026.pdf', 'report', 'indexed', 4, 'research/own', '2026-11-01'),
      (901, 'founder-doc', ${FOUNDER}, 'Market sizing.pdf', 'report', 'indexed', 2, 'research/f', '2026-11-01'),
      (902, 'admin-doc', ${ADMIN}, 'Sector notes.pdf', 'report', 'indexed', 2, 'research/a', '2026-11-01');
  `);
  return db;
}

const app = new Hono<any>();
app.route('/api/room-library', roomLibrary);
app.route('/api/research/projects', projects);
app.route('/api/research', research);

async function call(db: DatabaseSync, userId: number, method: string, path: string, body?: unknown) {
  const role = (db.prepare('SELECT role FROM users WHERE id = ?').get(userId) as any)?.role ?? 'founder';
  const token = await new SignJWT({ user_id: userId, role }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  let res: Response;
  try {
    res = await app.fetch(new Request(`http://t${path}`, {
      method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), {
      JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db),
      FILES: { put: async () => {}, delete: async () => {}, get: async () => null },
    } as any);
  } catch (e) {
    if (e instanceof Response) res = e; else throw e;
  }
  const text = await res.text();
  let parsed: any = null; try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: res.status, body: parsed };
}
const quiet = async <T>(f: () => Promise<T>): Promise<T> => {
  const [w, e, l] = [console.warn, console.error, console.log];
  console.warn = () => {}; console.error = () => {}; console.log = () => {};
  try { return await f(); } finally { console.warn = w; console.error = e; console.log = l; }
};

/** A project of `userId`'s, with `docs` linked to it. */
async function projectWith(db: DatabaseSync, userId: number, docs: string[]) {
  const made = await quiet(() => call(db, userId, 'POST', '/api/research/projects', { question: 'Does month-6 retention hold?' }));
  assert.equal(made.status, 201, JSON.stringify(made.body));
  for (const d of docs) {
    const link = await quiet(() => call(db, userId, 'POST', `/api/research/projects/${made.body.item.uid}/documents`, { document_uid: d }));
    assert.equal(link.status, 200, `${d}: ${JSON.stringify(link.body)}`);
  }
  return made.body.item.uid as string;
}
async function addFromRoom(db: DatabaseSync, file: string) {
  const add = await quiet(() => call(db, HOLDER, 'POST', '/api/room-library/items', { project_uid: 'p-room', file_uid: file }));
  assert.equal(add.status < 300, true, JSON.stringify(add.body));
  db.prepare(`UPDATE research_documents SET index_state = 'indexed', chunk_count = 3 WHERE uid = ?`).run(add.body.document_uid);
  return add.body.document_uid as string;
}
async function evidence(db: DatabaseSync, userId: number, uid: string) {
  const read = await quiet(() => call(db, userId, 'GET', `/api/research/projects/${uid}`));
  assert.equal(read.status, 200, JSON.stringify(read.body));
  return read.body.evidence as any[];
}

test('a live room file in an investor’s project carries its room and the grant’s end; an upload carries none', async () => {
  const db = fixture('2027-01-12T00:00:00Z');
  const ref = await addFromRoom(db, 'f-open');
  const uid = await projectWith(db, HOLDER, [ref, 'own-upload']);
  const rows = await evidence(db, HOLDER, uid);
  const room = rows.find((r) => r.uid === ref);
  assert.equal(room.room.project_name, 'Halverton');
  assert.equal(room.room.project_uid, 'p-room');
  assert.equal(room.room.lost_at, null);
  assert.deepEqual(room.room.access, { until: '2027-01-12T00:00:00Z' });
  assert.equal(room.read_only, true);
  assert.equal(room.in_ask, true, 'a live, indexed room file is answerable');
  assert.equal(room.title, 'Cohort retention Q3');
  const own = rows.find((r) => r.uid === 'own-upload');
  assert.equal(own.room, null);
  assert.equal(own.read_only, false);
});

test('a grant with no end reads access { until: null }, never a guessed date', async () => {
  const db = fixture(null);
  const ref = await addFromRoom(db, 'f-open');
  const uid = await projectWith(db, HOLDER, [ref]);
  const [row] = await evidence(db, HOLDER, uid);
  assert.deepEqual(row.room.access, { until: null });
});

test('each lapse turns the row into its own reason: it stays, out of Ask, its past citations still counted', async () => {
  const cases: Array<[string, (db: DatabaseSync) => void, string]> = [
    ['revoked', (db) => db.exec(`UPDATE data_room_grants SET status = 'revoked' WHERE id = 1`), 'f-open'],
    ['expired', (db) => db.exec(`UPDATE data_room_grants SET expires_at = '2020-01-01T00:00:00Z' WHERE id = 1`), 'f-open'],
    ['removed', (db) => db.exec(`DELETE FROM data_room_files WHERE id = 11`), 'f-open'],
    ['moved', (db) => db.exec(`UPDATE data_room_files SET access_tier = 'nobody' WHERE id = 11`), 'f-open'],
    ['nda_lapsed', (db) => db.exec(`UPDATE pairwise_ndas SET status = 'expired'`), 'f-nda'],
    ['library_off', (db) => db.exec(`UPDATE data_room_library_settings SET allow_library = 0`), 'f-open'],
  ];
  for (const [reason, lapse, file] of cases) {
    const db = fixture();
    const ref = await addFromRoom(db, file);
    const uid = await projectWith(db, HOLDER, [ref]);
    db.exec(`INSERT INTO research_ask_sessions (id, uid, owner_user_id) VALUES (50, 'ses-h', ${HOLDER})`);
    db.prepare(`INSERT INTO research_ask_answers (id, uid, session_id, owner_user_id, question, answer, reason, citations) VALUES (60, 'ans-h', 50, ?, 'q', 'a', 'answered', ?)`)
      .run(HOLDER, JSON.stringify([{ document_uid: ref }, { document_uid: ref }]));
    const linked = await quiet(() => call(db, HOLDER, 'POST', `/api/research/projects/${uid}/answers`, { answer_uid: 'ans-h' }));
    assert.equal(linked.status, 200, JSON.stringify(linked.body));
    lapse(db);
    // No read in between: the project read reconciles itself, so the lapse shows on first view.
    const rows = await evidence(db, HOLDER, uid);
    assert.equal(rows.length, 1, `${reason}: the row stays`);
    const [row] = rows;
    assert.equal(row.room.lost_reason, reason, reason);
    assert.ok(row.room.lost_at, `${reason}: when it was lost`);
    assert.equal(row.room.access, null, `${reason}: no access is claimed once lost`);
    assert.equal(row.in_ask, false, `${reason}: out of Ask`);
    assert.equal(row.read_only, true);
    assert.equal(row.passages_used, 2, `${reason}: past citations still counted`);
    if (reason === 'nda_lapsed') assert.equal(row.title, null, 'a lapsed NDA file is never named');
    else assert.equal(typeof row.title, 'string', `${reason}: still named`);
  }
});

test('a founder’s and an admin’s project evidence is unchanged: no room, not read only', async () => {
  const db = fixture();
  for (const [user, doc] of [[FOUNDER, 'founder-doc'], [ADMIN, 'admin-doc']] as const) {
    const uid = await projectWith(db, user, [doc]);
    const [row] = await evidence(db, user, uid);
    assert.equal(row.uid, doc);
    assert.equal(row.room, null);
    assert.equal(row.read_only, false);
    assert.equal(row.in_ask, true);
    assert.equal(row.title, doc === 'founder-doc' ? 'Market sizing.pdf' : 'Sector notes.pdf');
  }
});

test('another investor never sees the holder’s references, whatever the project uid', async () => {
  const db = fixture();
  const ref = await addFromRoom(db, 'f-open');
  const uid = await projectWith(db, HOLDER, [ref]);
  const read = await quiet(() => call(db, PEER, 'GET', `/api/research/projects/${uid}`));
  assert.equal(read.status, 404);
  assert.equal(JSON.stringify(read.body).includes('Cohort retention'), false);
  // The peer's own project cannot link the holder's reference either.
  const own = await quiet(() => call(db, PEER, 'POST', '/api/research/projects', { question: 'Peer question' }));
  const link = await quiet(() => call(db, PEER, 'POST', `/api/research/projects/${own.body.item.uid}/documents`, { document_uid: ref }));
  assert.equal(link.status, 404);
  assert.deepEqual(await evidence(db, PEER, own.body.item.uid), []);
});
