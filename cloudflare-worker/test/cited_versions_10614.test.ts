/**
 * D10614 part 2 (#10614): an Ask citation names the content version it read, and every read of the answer says whether
 * its source still holds it. Real schema, the real indexer, reconcile and routes, synthetic people and files.
 *
 *   'room-doc' HOLDER's live reference to a data-room file, which the founder can replace
 *   'own-doc'  HOLDER's own upload, whose file is written once
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/cited_versions_10614.test.ts
 */
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import research, { citationOf, eligiblePassages } from '../src/routes/research.ts';
import { reconcileRoomRefs } from '../src/services/roomLibrary.ts';
import { embedAndUpsertById } from '../src/services/vectorize.ts';
import { d1Over, onStatements } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-d10614-cited-versions-0123456789';
const FOUNDER = 1, HOLDER = 3;
const FIRST = '# Period\n\nDistributions in the period were 4.1 million.';
const RESTATED = '# Period\n\nRestated: distributions in the period were 0.9 million.';
const OWN = '# Note\n\nRounds closed in eleven weeks.';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

const app = new Hono<any>();
app.route('/api/research', research);

function world(t: TestContext) {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  loadSchema(db);
  t.after(() => db.close());
  t.mock.method(console, 'error', () => {}); t.mock.method(console, 'warn', () => {}); t.mock.method(console, 'log', () => {});
  const u = db.prepare("INSERT INTO users (id, role, founder_id, name, email, is_active, investor_tier, investor_subscription_status) VALUES (?, ?, ?, ?, ?, 1, 'professional', 'active')");
  u.run(FOUNDER, 'founder', 100, 'Founder', 'founder@co.example');
  u.run(HOLDER, 'investor', null, 'Holder', 'holder@vc.example');
  db.exec(`
    INSERT INTO projects (id, uid, name, founder_id) VALUES (7, 'p-room', 'Fixture venture', 100);
    INSERT INTO data_room_grants (id, uid, project_id, investor_user_id, granted_by_user_id, status) VALUES (1, 'g', 7, ${HOLDER}, ${FOUNDER}, 'active');
    INSERT INTO data_room_files (id, uid, project_id, name, visibility, r2_key, content_type, size_bytes) VALUES (11, 'f', 7, 'Report.md', 'open', 'room/v1', 'text/markdown', 10);
    INSERT INTO data_room_library_settings (project_id, allow_library, updated_at) VALUES (7, 1, '2026-12-01');
    INSERT INTO research_documents (id, uid, owner_user_id, title, kind, r2_key, content_type) VALUES
      (900, 'own-doc', ${HOLDER}, 'Own upload', 'report', 'research/own', 'text/markdown'),
      (901, 'room-doc', ${HOLDER}, 'Report', 'diligence', 'room/v1', 'text/markdown');
    INSERT INTO research_room_refs (id, document_id, owner_user_id, project_id, file_id, grant_id, added_at) VALUES (1, 901, ${HOLDER}, 7, 11, 1, '2026-12-01');
    INSERT INTO research_ask_sessions (id, uid, owner_user_id) VALUES (1, 'ses', ${HOLDER});
  `);
  const files: Record<string, string> = { 'research/own': OWN, 'room/v1': FIRST };
  const env: any = {
    JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db),
    FILES: { get: async (key: string) => (key in files ? { arrayBuffer: async () => new TextEncoder().encode(files[key]).buffer } : null) },
    AI: { run: async () => ({ data: [Array.from({ length: 768 }, () => 0.02)] }) },
    VECTORIZE: { upsert: async () => {}, deleteByIds: async () => {}, query: async () => ({ matches: [] }) },
  };
  const index = (id: number) => embedAndUpsertById(env, 'research_doc' as any, id);
  /** The founder replaces the room file; `follow` lets the Library notice it, and `read` indexes what it now holds. */
  const replace = async (key: string, body: string, { follow = true, read = true } = {}) => {
    files[key] = body;
    db.prepare('UPDATE data_room_files SET r2_key = ? WHERE id = 11').run(key);
    if (follow) await reconcileRoomRefs(env, HOLDER);
    if (follow && read) assert.equal(await index(901), true);
  };
  /** An answer citing both documents, with the citations Ask itself would record now. */
  const answer = async (edit: (c: any) => any = (c) => c) => {
    const hits = [901, 900].map((id) => ({
      entity_id: id, title: 'T', snippet: 's', score: 0.9, passage: 'words',
      revision: (db.prepare('SELECT indexed_at FROM research_documents WHERE id = ?').get(id) as any).indexed_at,
    })) as any[];
    const cites = (await eligiblePassages(env, HOLDER, hits)).map((p, i) => edit({ n: i + 1, ...citationOf(p, p.document_uid) }));
    db.prepare("INSERT OR REPLACE INTO research_ask_answers (id, uid, session_id, owner_user_id, question, answer, reason, citations) VALUES (1, 'ans', 1, ?, 'Q?', 'Paid out [1] and quick [2].', 'answered', ?)").run(HOLDER, JSON.stringify(cites));
    return cites;
  };
  const read = async (over = {}) => {
    const token = await new SignJWT({ user_id: HOLDER, role: 'investor' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
    const res = await app.fetch(new Request('http://t/api/research/ask/sessions?scope=all', { headers: { Authorization: `Bearer ${token}` } }), { ...env, ...over });
    const text = await res.text();
    return { text, item: JSON.parse(text).items[0] };
  };
  const states = async (over = {}) => (await read(over)).item.citations.map((c: any) => c.source_version?.state ?? null);
  const versions = (id = 901) => (db.prepare('SELECT version_no, content_sha256, read_at FROM research_document_versions WHERE document_id = ? ORDER BY version_no').all(id) as any[]);
  return { db, env, files, index, replace, answer, read, states, versions };
}

test('an index run records a version when the file’s content differs, and none when it reads the same content again', async (t) => {
  const w = world(t);
  await w.index(901);
  const indexedAt = () => (w.db.prepare('SELECT indexed_at FROM research_documents WHERE id = 901').get() as any).indexed_at;
  assert.deepEqual(w.versions().map((v) => [v.version_no, v.content_sha256, v.read_at]), [[1, sha(FIRST), indexedAt()]]);
  await w.index(901);
  assert.equal(w.versions().length, 1, 'indexing the same file again is not a new version');
  await w.replace('room/v2', RESTATED);
  assert.deepEqual(w.versions().map((v) => [v.version_no, v.content_sha256]), [[1, sha(FIRST)], [2, sha(RESTATED)]]);
  assert.equal(w.versions()[1].read_at, indexedAt());
  await w.replace('room/v3', FIRST);
  assert.deepEqual(w.versions().map((v) => [v.version_no, v.content_sha256]).at(-1), [3, sha(FIRST)], 'going back is a version too');
  assert.throws(() => w.db.exec("UPDATE research_document_versions SET read_at = 'x'"), /never changed/);
});

test('a run that cannot read the file records no version', async (t) => {
  const w = world(t);
  w.files['room/v1'] = '   ';
  assert.equal(await w.index(901), false);
  delete w.files['room/v1'];
  assert.equal(await w.index(901), false);
  assert.deepEqual(w.versions(), []);
});

test('a version and indexed_at are written together or not at all', async (t) => {
  const w = world(t);
  w.db.exec("CREATE TRIGGER fail_finish BEFORE UPDATE OF indexed_at ON research_documents BEGIN SELECT RAISE(ABORT, 'synthetic'); END");
  await w.index(901).catch(() => null);
  assert.deepEqual(w.versions(), []);
});

test('a new citation records the version it read', async (t) => {
  const w = world(t);
  await w.index(900); await w.index(901);
  await w.replace('room/v2', RESTATED);
  assert.deepEqual((await w.answer()).map((c) => [c.document_uid, c.version]), [['room-doc', 2], ['own-doc', 1]]);
});

test('a replaced file marks only the citation that read the earlier one; the answer and its passage stay as given', async (t) => {
  const w = world(t);
  await w.index(900); await w.index(901);
  await w.answer();
  const before = (w.db.prepare('SELECT citations FROM research_ask_answers').get() as any).citations;
  assert.deepEqual(await w.states(), ['same', 'same']);

  await w.replace('room/v2', RESTATED);
  const { item, text } = await w.read();
  const [v1, v2] = w.versions();
  assert.deepEqual(item.citations[0].source_version, { state: 'changed', cited: { version: 1, read_at: v1.read_at }, current: { version: 2, read_at: v2.read_at } });
  assert.equal(item.citations[1].source_version.state, 'same', 'the independent source is not flagged');
  assert.deepEqual([item.answer, item.citations[0].passage], ['Paid out [1] and quick [2].', 'words']);
  assert.equal((w.db.prepare('SELECT citations FROM research_ask_answers').get() as any).citations, before);
  assert.ok(!text.includes(sha(FIRST)) && !text.includes(sha(RESTATED)), 'a digest is not sent to the browser');
});

test('part 3: every read of the answer says which of its statements the change touches', async (t) => {
  const w = world(t);
  await w.index(900); await w.index(901);
  await w.answer();
  const conclusions = async () => (await w.read()).item.conclusions.map((c: any) => [c.text, c.state]);
  assert.deepEqual(await conclusions(), [['Paid out', 'intact'], ['quick', 'intact']]);
  await w.replace('room/v2', RESTATED);
  assert.deepEqual(await conclusions(), [['Paid out', 'affected'], ['quick', 'intact']]);
  await w.replace('room/back', FIRST);
  assert.deepEqual(await conclusions(), [['Paid out', 'intact'], ['quick', 'intact']]);
  w.db.exec("UPDATE data_room_grants SET status = 'revoked'");
  assert.deepEqual(await conclusions(), [['Paid out', 'affected'], ['quick', 'intact']]);
});

test('indexing a file again, or replacing it with the same content, is not a change', async (t) => {
  const w = world(t);
  await w.index(900); await w.index(901);
  await w.answer();
  await w.index(900); await w.index(901);
  assert.deepEqual(await w.states(), ['same', 'same']);
  await w.replace('room/copy', FIRST);
  assert.deepEqual(await w.states(), ['same', 'same']);
  await w.replace('room/v2', RESTATED);
  await w.replace('room/back', FIRST);
  assert.deepEqual(await w.states(), ['same', 'same'], 'the file holds again what the answer read');
});

test('until the replaced file has been read there is nothing to compare, and it is not called the same', async (t) => {
  const w = world(t);
  await w.index(900); await w.index(901);
  await w.answer();
  await w.replace('room/v2', RESTATED, { follow: false });
  // The answer read does not itself follow the room: the key says the file moved on.
  assert.deepEqual(await w.states(), ['not_read', 'same']);
  await reconcileRoomRefs(w.env, HOLDER);
  const { item } = await w.read();
  assert.deepEqual([item.citations[0].source_version.state, item.citations[0].source_version.current], ['not_read', null]);
  await w.index(901);
  assert.deepEqual(await w.states(), ['changed', 'same']);
});

test('an answer from before versions: the same index run is the same content, a later one is not recorded, an own upload never changes', async (t) => {
  const w = world(t);
  await w.index(900); await w.index(901);
  await w.answer(({ version, ...c }) => c);
  w.db.exec('DELETE FROM research_document_versions');
  assert.deepEqual(await w.states(), ['same', 'same']);
  w.db.exec("UPDATE research_documents SET indexed_at = '2030-01-01 00:00:00.000'");
  assert.deepEqual(await w.states(), ['not_recorded', 'same']);
  await w.answer(({ version, revision, ...c }) => c);
  assert.deepEqual(await w.states(), ['not_recorded', 'same'], 'nor can one that recorded no index run say');
});

test('versions that cannot be read say so, and withhold nothing', async (t) => {
  const w = world(t);
  await w.index(900); await w.index(901);
  await w.answer();
  const down = { DB: onStatements(w.env.DB, (sql: string, st: any) => { if (/FROM research_document_versions v JOIN/.test(sql)) st.all = async () => { throw new Error('storage down'); }; }) };
  const { item } = await w.read(down);
  assert.deepEqual(item.citations.map((c: any) => [c.passage, c.source_version.state]), [['words', 'unreadable'], ['words', 'same']]);
});

test('a withheld passage says only why it is withheld, and a source gone from the Library is not compared', async (t) => {
  const w = world(t);
  await w.index(900); await w.index(901);
  await w.answer();
  await w.replace('room/v2', RESTATED);
  w.db.exec("UPDATE data_room_grants SET status = 'revoked'; DELETE FROM research_documents WHERE id = 900");
  const { item } = await w.read();
  assert.deepEqual(item.citations.map((c: any) => [c.withheld?.reason ?? null, 'source_version' in c]), [['revoked', false], [null, false]]);
});

test('versions go with their document', async (t) => {
  const w = world(t);
  await w.index(900);
  w.db.exec('PRAGMA foreign_keys = ON; DELETE FROM research_documents WHERE id = 900');
  assert.deepEqual(w.versions(900), []);
});
