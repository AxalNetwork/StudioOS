/**
 * #10619 (D10619): one privacy rule for a file, its passages, the search over it, its citations and its clean-up.
 *
 *   1. Two companies and sibling ventures: a restricted file has no title, count, excerpt, index hit or copy for anyone
 *      outside; withheld and absent read alike; a personal library stays its owner's. An allowed read is the control.
 *   2. Bytes are checked before extraction; coverage, version and place are kept; a cut or failed read is never complete.
 *   3. Rights, holds and erasure are asked again at each step and at download; a restored copy of an erased file stays
 *      shut; what a store still owes is recorded.
 *   4. No text, file name, uid or question reaches the model log, the console or any other table.
 *
 * Synthetic companies and text, SQLite D1, an in-memory index and bucket, a fake model binding.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/data_room_privacy_10619.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import dataRoom, { dataRoomLinkOpen } from '../src/routes/data_room.ts';
import { __resetForTest } from '../src/services/aiRouter.ts';
import { DIMENSIONS, defaultDeps, filesToIndex, forgetFile, indexFile, searchRoom, vectorId, type SearchDeps } from '../src/services/dataRoomSearch.ts';
import {
  cleanupOwed, coverageOf, holdFile, passageSpans, releaseHold, retryVectorCleanup, sha256Hex, usableFiles, verifyFile,
} from '../src/services/dataRoomProcessing.ts';
import { PurgeIncomplete, RestoreBlocked, purgeExpiredTrash, purgeFile, restoreFile, trashFile } from '../src/services/dataRoomTrash.ts';
import { deleteRaiseGoogleCopy } from '../src/services/google/raise.ts';
import { readDocumentTerms } from '../src/services/capTableDocumentRead.ts';
import { extractDataroomFile } from '../src/services/decks/dataroomExtract.ts';
import { citeFromLibrary } from '../src/services/fills/citations.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';
import { withGuard } from './_guard_stub.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-10619-dataroom-0123456789';
const enc = new TextEncoder();
const SECRET = 'quetzal-term-4821';
const vec = () => Array.from({ length: DIMENSIONS }, () => 0.02);

// Company 1: founder 1, ventures 7 and 8 (siblings). Company 2: founder 3, venture 9. User 2 is an investor with a grant on 7.
function world() {
  __resetForTest();
  const db = loadSchema(new DatabaseSync(':memory:', { enableForeignKeyConstraints: false }));
  db.exec(`INSERT INTO founders (id, name, email) VALUES (10, 'Founder A', 'fa@example.test'), (30, 'Founder B', 'fb@example.test');
    INSERT INTO users (id, email, name, role, founder_id) VALUES (1, 'a@example.test', 'A', 'founder', 10), (2, 'i@example.test', 'I', 'investor', NULL), (3, 'b@example.test', 'B', 'founder', 30);
    INSERT INTO projects (id, uid, name, founder_id) VALUES (7, 'p-seven', 'Seven', 10), (8, 'p-eight', 'Eight', 10), (9, 'p-nine', 'Nine', 30);
    INSERT INTO ai_topup_accounts (user_id, balance_microusd) VALUES (1, 5000000), (2, 5000000), (3, 5000000);
    INSERT INTO data_room_grants (uid, project_id, investor_user_id, granted_by_user_id, status) VALUES ('g1', 7, 2, 1, 'active');`);
  const objects = new Map<string, Uint8Array>();
  const add = (id: number, project: number, uid: string, name: string, text: string | Uint8Array, visibility = 'open', type = 'text/plain') => {
    const key = `data-room/${['p-seven', 'p-eight', 'p-nine'][project - 7]}/${uid}`;
    const bytes = typeof text === 'string' ? enc.encode(text) : text;
    objects.set(key, bytes);
    db.prepare('INSERT INTO data_room_files (id, uid, project_id, name, r2_key, content_type, size_bytes, visibility) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, uid, project, name, key, type, bytes.length, visibility);
  };
  add(1, 7, 'f-open', 'Pilot results.txt', 'Pilot results: three customers renewed.');
  add(2, 7, 'f-secret', 'Zanzibar terms.txt', `Terms: ${SECRET} at closing.`, 'nda');
  add(3, 8, 'f-sibling', 'Sibling plan.txt', `Sibling: ${SECRET} as well.`);
  add(4, 9, 'f-other', 'Other company.txt', `Other: ${SECRET} too.`);
  const store = new Map<string, { project_id: number; file_id: number }>();
  let failDelete = false;
  // The index ignores its filter: a hit from any venture can come back, and D1 must still decide.
  const index: any = {
    upsert: async (vs: any[]) => { for (const v of vs) store.set(v.id, v.metadata); },
    deleteByIds: async (ids: string[]) => { if (failDelete) throw new Error('index down'); for (const id of ids) store.delete(id); },
    query: async () => ({ matches: [...store.keys()].map((id) => ({ id, score: 0.9 })) }),
  };
  const reranked: string[][] = [];
  const deps = (o: Partial<SearchDeps> = {}): SearchDeps => ({
    index, embed: async () => vec(), rerank: async (_q, c) => { reranked.push(c); return null; },
    extract: async (f) => { const b = objects.get(f.r2_key)!; return { text: new TextDecoder().decode(b), sha256: await sha256Hex(b), type: 'text' }; }, ...o,
  });
  const FILES: any = {
    get: async (k: string) => { const b = objects.get(k); return b ? { size: b.length, arrayBuffer: async () => b.slice().buffer } : null; },
    delete: async (k: string | string[]) => { for (const x of [k].flat()) objects.delete(x); },
  };
  const env: any = { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development', FILES, DATAROOM_INDEX: index };
  const file = (id: number) => db.prepare('SELECT id, uid, name, r2_key, content_type, size_bytes FROM data_room_files WHERE id = ?').get(id) as any;
  const indexAll = async (d = deps()) => { for (const [p, id] of [[7, 1], [7, 2], [8, 3], [9, 4]]) assert.equal((await indexFile(env, d, p, file(id))).available, true); };
  const n = (sql: string) => Number((db.prepare(sql).get() as any).n);
  return { db, env, deps, index, store, objects, reranked, file, indexAll, n, fail: (v: boolean) => { failDelete = v; } };
}
const hits = (r: any) => { assert.equal(r.available, true, JSON.stringify(r)); return r.value.hits.map((h: any) => h.file_uid).sort(); };

async function call(env: any, method: string, path: string, user: number, body?: any) {
  const app = new Hono<any>().route('/api/data-room', dataRoom);
  const role = user === 2 ? 'investor' : 'founder';
  const token = await new SignJWT({ user_id: user, role }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(enc.encode(JWT_SECRET));
  const res = await app.fetch(new Request(`http://t/api/data-room${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }),
    env, { waitUntil() {}, passThroughOnException() {} } as any);
  const raw = await res.text();
  return { status: res.status, raw, body: (() => { try { return JSON.parse(raw); } catch { return null; } })() };
}
/** A model binding that embeds, ranks and converts, recording what it was sent. */
function models(env: any) {
  const sent: string[] = [];
  env.AI = withGuard({
    run: async (model: string, input: any) => {
      sent.push(JSON.stringify(input));
      return /embed/.test(model) ? { data: [vec()], usage: { prompt_tokens: 5, completion_tokens: 0 } } : { response: [{ id: 0, score: 1 }], usage: { prompt_tokens: 5, completion_tokens: 1 } };
    },
  });
  env.AI.toMarkdown = async (docs: any[]) => { sent.push(docs[0].name); return [{ format: 'markdown', data: await docs[0].blob.text() }]; };
  return sent;
}

// ── 1 ────────────────────────────────────────────────────────────────────────

test('two companies and sibling ventures: only the venture’s own files come back, though the index offers all of them', async () => {
  // Mutation checked: the venture condition removed from the passage read and from usableFiles → the sibling's file appears.
  const w = world();
  await w.indexAll();
  assert.deepEqual(hits(await searchRoom(w.env, w.deps(), 7, 'terms', null)), ['f-open', 'f-secret'], 'the control: the founder reads both');
  assert.deepEqual(hits(await searchRoom(w.env, w.deps(), 8, 'terms', null)), ['f-sibling']);
  assert.deepEqual(hits(await searchRoom(w.env, w.deps(), 9, 'terms', null)), ['f-other']);
  assert.deepEqual([...(await usableFiles(w.env, 7, [1, 2, 3, 4])).keys()], [1, 2]);
});

test('an investor without the NDA sees no title, count, excerpt or rerank of the restricted file, and withheld reads like absent', async () => {
  // Mutation checked: the reader's rights not applied before the reranker → the secret passage is sent to it.
  const w = world();
  await w.indexAll();
  models(w.env);
  const r = await call(w.env, 'POST', '/shared/p-seven/search', 2, { q: 'terms at closing' });
  assert.deepEqual(hits(r.body), ['f-open'], 'the control: the open file comes back');
  assert.doesNotMatch(r.raw, /Zanzibar|f-secret|quetzal/);
  await searchRoom(w.env, w.deps(), 7, 'terms', new Set([1]));
  assert.doesNotMatch(JSON.stringify(w.reranked), /quetzal/);
  // The same question where the restricted file is all there is, and where there is nothing.
  const withheld = await searchRoom(w.env, w.deps(), 7, 'terms', new Set<number>());
  w.store.clear();
  assert.deepEqual(withheld, await searchRoom(w.env, w.deps(), 7, 'terms', null), 'insufficient evidence is no hits, with no count of what was withheld');
  for (const [user, path] of [[3, '/p-seven/search'], [2, '/shared/p-eight/search'], [3, '/shared/p-seven/search']] as const) assert.equal((await call(w.env, 'POST', path, user, { q: 'x' })).status, 404);
});

test('a personal library is cited for its owner only, and only while the document is there', async () => {
  // Mutation checked: the row check removed → the deleted document is still cited.
  const w = world();
  const passage = 'Interview notes: seven of nine buyers asked for a shorter contract.';
  w.env.VECTORIZE = { query: async () => ({ matches: [{ id: 'research_doc:5:0', score: 0.95, metadata: { type: 'research_doc', entity_id: 5, title: 'Notes', snippet: passage, owner_user_id: 1, chunk: 0, revision: '2026-12-01 00:00:00' } }] }) };
  w.env.AI = withGuard({ run: async () => ({ data: [new Array(768).fill(0.1)] }) });
  w.db.exec("INSERT INTO research_documents (id, uid, owner_user_id, title, r2_key, index_state, indexed_at) VALUES (5, 'd5', 1, 'Notes', 'research/1/d5', 'indexed', '2026-12-01 00:00:00')");
  assert.equal((await citeFromLibrary(w.env, 1, 'contract length'))?.quote, passage, 'the control');
  assert.equal(await citeFromLibrary(w.env, 3, 'contract length'), null, 'another member, same company or not');
  w.db.exec("UPDATE research_documents SET indexed_at = '2026-12-02 00:00:00'");
  assert.equal(await citeFromLibrary(w.env, 1, 'contract length'), null, 'a passage from an earlier read of the document');
  w.db.exec('DELETE FROM research_documents');
  assert.equal(await citeFromLibrary(w.env, 1, 'contract length'), null, 'its vector was left behind');
});

// ── 2 ────────────────────────────────────────────────────────────────────────

test('bytes are checked before anything reads them: type, size, emptiness and a declared type that lies', () => {
  const zip = (part: string) => new Uint8Array([0x50, 0x4b, 3, 4, ...enc.encode(`[Content_Types].xml ${part}`)]);
  const docx = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  const says = (b: Uint8Array, t: string | null) => { const v = verifyFile(b, t); return v.ok ? v.type : v.reason; };
  assert.deepEqual([
    says(enc.encode('%PDF-1.7 x'), 'application/pdf'), says(enc.encode('%PDF-1.7 x'), null), says(zip('word/document.xml'), docx), says(zip('xl/workbook.xml'), null),
    says(enc.encode('a,b'), 'text/csv; charset=utf-8'),
    says(new Uint8Array(), 'text/plain'), says(new Uint8Array(20 * 1024 * 1024 + 1), 'text/plain'), says(enc.encode('MZ program'), 'application/pdf'),
    says(zip('xl/workbook.xml'), docx), says(zip('evil.exe'), null), says(enc.encode('hello'), null), says(new Uint8Array([0xff, 0xfe, 0x41]), 'text/plain'), says(new Uint8Array([65, 0, 66]), 'text/plain'),
  ], ['pdf', 'pdf', 'docx', 'xlsx', 'text', 'empty', 'too_large', 'type_mismatch', 'type_mismatch', 'unsupported_type', 'unsupported_type', 'unsupported_type', 'unsupported_type']);
});

test('a file refused on its bytes is quarantined: the converter is never called, and its earlier passages go', async () => {
  // Mutation checked: verifyFile skipped in the default reader → the converter receives the program.
  const w = world();
  await w.indexAll();
  const sent = models(w.env);
  w.objects.set(w.file(1).r2_key, enc.encode('%PDF-1.7 not the text it was declared as'));
  const r: any = await indexFile(w.env, defaultDeps(w.env, 1, 7), 7, w.file(1));
  assert.deepEqual([r.available, r.code, sent], [false, 'type_mismatch', []]);
  const s = w.db.prepare('SELECT status, error, quarantined_at FROM data_room_search_state WHERE file_id = 1').get() as any;
  assert.deepEqual([s.status, s.error, s.quarantined_at != null], ['failed', 'type_mismatch', true]);
  assert.deepEqual(hits(await searchRoom(w.env, w.deps(), 7, 'pilot', null)), ['f-secret']);
  // A stored object past the limit is refused by its real size, whatever the row says; one that is missing is a failure, not "no text".
  w.env.FILES.get = async () => ({ size: 20 * 1024 * 1024 + 1, arrayBuffer: () => { throw new Error('must not load'); } });
  assert.equal(((await indexFile(w.env, defaultDeps(w.env, 1, 7), 7, w.file(1))) as any).code, 'too_large');
  w.env.FILES.get = async () => null;
  assert.equal(((await indexFile(w.env, defaultDeps(w.env, 1, 7), 7, w.file(1))) as any).code, 'missing_object');
  w.env.FILES.get = async () => ({ size: 5, arrayBuffer: async () => enc.encode('hello').buffer });
  w.env.AI.toMarkdown = async () => [{ format: 'error', error: 'synthetic' }];
  assert.equal(((await indexFile(w.env, defaultDeps(w.env, 1, 7), 7, w.file(1))) as any).code, 'extract_failed');
});

test('a hit names its place and the version it was read from; a cut read is partial, an old one not recorded, a failed one no hit', async () => {
  // Mutation checked: coverageOf answering complete when kept < total → the long file reads as complete.
  const w = world();
  const long = Array.from({ length: 9000 }, (_, i) => `Line ${i} about the pilot customers.`).join(' ');
  w.objects.set(w.file(1).r2_key, enc.encode(long));
  await w.indexAll();
  const [h] = ((await searchRoom(w.env, w.deps(), 7, 'pilot', new Set([1]))) as any).value.hits;
  assert.equal(h.coverage, 'partial');
  assert.equal(long.slice(h.locator.start, h.locator.end).slice(0, 320), h.snippet, 'the place is exact');
  assert.equal(h.locator.source_sha256, await sha256Hex(enc.encode(long)));
  const s = w.db.prepare('SELECT passages, passages_total, chars_kept, chars_total FROM data_room_search_state WHERE file_id = 1').get() as any;
  assert.ok(s.passages === 200 && s.passages_total > 200 && s.chars_kept < s.chars_total && s.chars_total === long.length);
  const small = ((await searchRoom(w.env, w.deps(), 7, 'terms', new Set([2]))) as any).value.hits[0];
  assert.equal(small.coverage, 'complete');
  assert.deepEqual([coverageOf(3, null), coverageOf(null, 3), coverageOf(3, 3), coverageOf(2, 3)], ['not_recorded', 'not_recorded', 'complete', 'partial']);
  w.db.exec("UPDATE data_room_search_state SET status = 'failed' WHERE file_id = 2");
  assert.deepEqual(hits(await searchRoom(w.env, w.deps(), 7, 'terms', new Set([2]))), []);
  assert.deepEqual(passageSpans('', 1200, 150, 200).total, 0);
});

test('a replaced file’s old passages answer nothing until the new version is read', async () => {
  // Mutation checked: the source_key condition removed → the old text is still cited.
  const w = world();
  await w.indexAll();
  w.objects.set('data-room/p-seven/v2', enc.encode('A new version.'));
  w.db.exec("UPDATE data_room_files SET r2_key = 'data-room/p-seven/v2', updated_at = datetime('now', '+1 hour') WHERE id = 1");
  assert.deepEqual(hits(await searchRoom(w.env, w.deps(), 7, 'pilot', null)), ['f-secret']);
  await indexFile(w.env, w.deps(), 7, w.file(1));
  assert.deepEqual(hits(await searchRoom(w.env, w.deps(), 7, 'pilot', null)), ['f-open', 'f-secret']);
});

// ── 3 ────────────────────────────────────────────────────────────────────────

test('a grant withdrawn while the search runs: nothing leaves, and nothing more is sent to a model', async () => {
  // Mutation checked: the second rights read removed → the passage leaves after the grant ended.
  for (const when of ['embed', 'rerank'] as const) {
    const w = world();
    await w.indexAll();
    const revoke = () => w.db.exec("UPDATE data_room_grants SET status = 'revoked'");
    const allowed = async () => new Set(w.n("SELECT COUNT(*) AS n FROM data_room_grants WHERE status = 'active'") ? [1] : []);
    const d = w.deps({ [when]: async (_q: string, c: string[]) => { if (when === 'rerank') w.reranked.push(c); revoke(); return when === 'embed' ? vec() : null; } } as any);
    assert.deepEqual(hits(await searchRoom(w.env, d, 7, 'pilot', allowed)), [], when);
    assert.equal(w.reranked.length, when === 'embed' ? 0 : 1);
  }
  const w = world();
  await w.indexAll();
  models(w.env);
  const run = w.env.AI.run;
  w.env.AI.run = async (m: string, i: any) => { w.db.exec("UPDATE data_room_grants SET status = 'revoked'"); return run(m, i); };
  assert.deepEqual(hits((await call(w.env, 'POST', '/shared/p-seven/search', 2, { q: 'pilot' })).body), [], 'through the route');
});

test('an index run asks again before the model and before it writes: a file trashed, held or replaced meanwhile leaves nothing', async () => {
  // Mutation checked: the check before the write removed → passages of the trashed file are stored.
  const change: Record<string, string> = {
    trashed: "UPDATE data_room_files SET removed_at = '2026-12-01' WHERE id = 1", held: "INSERT INTO data_room_file_holds (file_id, project_id, reason) VALUES (1, 7, 'legal')",
    replaced: "UPDATE data_room_files SET r2_key = 'data-room/p-seven/new' WHERE id = 1",
  };
  for (const [name, sql] of Object.entries(change)) for (const step of ['extract', 'embed'] as const) {
    const w = world();
    const file = w.file(1);
    let embedded = 0;
    const base = w.deps();
    const r: any = await indexFile(w.env, { ...base,
      extract: async (f) => { const t = await base.extract(f); if (step === 'extract') w.db.exec(sql); return t; },
      embed: async () => { embedded += 1; if (step === 'embed') w.db.exec(sql); return vec(); } }, 7, file);
    assert.deepEqual([r.code, embedded, w.n('SELECT COUNT(*) AS n FROM data_room_passages'), w.store.size], ['changed', step === 'embed' ? 1 : 0, 0, 0], `${name} at ${step}`);
  }
});

test('a file on hold is kept, unread and unpurged; released, it is read again from its bytes', async () => {
  // Mutation checked: the hold left out of usableFiles → the download is served; out of purgeFile → the object is deleted.
  const w = world();
  await w.indexAll();
  const key = w.file(1).r2_key;
  assert.equal((await call(w.env, 'POST', '/shared/p-seven/files/f-open/download', 2)).status, 200, 'the control');
  assert.equal(await dataRoomLinkOpen(w.env, 'p-seven', 2, key), true);
  const forget = (id: number) => forgetFile(w.env, { index: w.index }, id);
  assert.equal(await holdFile(w.env, 7, 4, 'legal', forget), false, 'another venture’s file cannot be held from here');
  assert.equal(await holdFile(w.env, 7, 1, 'legal', forget), true);
  assert.equal((await call(w.env, 'POST', '/shared/p-seven/files/f-open/download', 2)).status, 404);
  assert.equal(await dataRoomLinkOpen(w.env, 'p-seven', 2, key), false, 'a link minted before the hold');
  assert.deepEqual([w.n('SELECT COUNT(*) AS n FROM data_room_passages WHERE file_id = 1'), w.store.has(vectorId(1, 0))], [0, false]);
  assert.equal((await filesToIndex(w.env, 7)).files.some((f) => f.id === 1), false);
  await trashFile(w.env, { project: { id: 7, uid: 'p-seven' }, userId: 1, fileId: 1 });
  const purge = () => purgeFile(w.env, { project: { id: 7, uid: 'p-seven' }, userId: 1, fileId: 1, reason: 'expired' });
  await assert.rejects(purge());
  assert.ok(w.objects.has(key));
  assert.equal(await releaseHold(w.env, 7, 1), true);
  assert.ok(await purge());
  assert.equal(w.objects.has(key), false);
});

test('a deleted file restored from a local copy stays shut: no hit, no download, no new read', async () => {
  // Mutation checked: the erasure ledger left out of usableFiles → the restored file answers again.
  const w = world();
  await w.indexAll();
  const copy = { file: w.db.prepare('SELECT * FROM data_room_files WHERE id = 1').get() as any, passages: w.db.prepare('SELECT * FROM data_room_passages WHERE file_id = 1').all() as any[],
    state: w.db.prepare('SELECT * FROM data_room_search_state WHERE file_id = 1').get() as any, bytes: w.objects.get(w.file(1).r2_key)!, meta: w.store.get(vectorId(1, 0))! };
  await trashFile(w.env, { project: { id: 7, uid: 'p-seven' }, userId: 1, fileId: 1 });
  assert.ok(await purgeFile(w.env, { project: { id: 7, uid: 'p-seven' }, userId: 1, fileId: 1, reason: 'delete_now' }));
  assert.deepEqual([w.n('SELECT COUNT(*) AS n FROM data_room_passages WHERE file_id = 1'), w.store.has(vectorId(1, 0)), await cleanupOwed(w.env)], [0, false, []]);
  const put = (t: string, r: any) => w.db.prepare(`INSERT INTO ${t} (${Object.keys(r).join(',')}) VALUES (${Object.keys(r).map(() => '?').join(',')})`).run(...Object.values(r) as any[]);
  put('data_room_files', copy.file); copy.passages.forEach((p) => put('data_room_passages', p)); put('data_room_search_state', copy.state);
  w.objects.set(copy.file.r2_key, copy.bytes); w.store.set(vectorId(1, 0), copy.meta);
  assert.deepEqual(hits(await searchRoom(w.env, w.deps(), 7, 'pilot', null)), ['f-secret'], 'the control beside it still answers');
  assert.equal((await call(w.env, 'POST', '/shared/p-seven/files/f-open/download', 2)).status, 404);
  assert.equal((await call(w.env, 'POST', '/p-seven/files/f-open/download', 1)).status, 404, 'nor for the venture');
  assert.equal(((await indexFile(w.env, w.deps(), 7, w.file(1))) as any).code, 'erased');
  assert.equal(w.n('SELECT COUNT(*) AS n FROM data_room_passages WHERE file_id = 1'), 0, 'and its restored passages go');
  assert.equal((await filesToIndex(w.env, 7)).files.some((f) => f.id === 1), false, 'no later run picks it again');
});

test('what a store still owes is recorded by store, retried, and never deletes what was written since', async () => {
  // Mutation checked: the live ids not excluded in retryVectorCleanup → the re-read file loses its vectors.
  const w = world();
  await w.indexAll();
  const warn = console.warn; const lines: string[] = [];
  console.warn = (...a: any[]) => { lines.push(a.join(' ')); };
  try {
    w.fail(true);
    await forgetFile(w.env, { index: w.index }, 1);
    assert.deepEqual((await cleanupOwed(w.env)).map((r) => [r.store, r.owed]), [['vector_index', 1]]);
    assert.deepEqual(hits(await searchRoom(w.env, w.deps(), 7, 'pilot', null)), ['f-secret'], 'the vector is still there and answers nothing');
    assert.deepEqual(await retryVectorCleanup(w.env, w.index), { done: 0, owed: 1 });
    w.fail(false);
    await indexFile(w.env, w.deps(), 7, w.file(1));
    assert.deepEqual(await retryVectorCleanup(w.env, w.index), { done: 1, owed: 0 });
    assert.ok(w.store.has(vectorId(1, 0)), 'the new read’s vector stays');
    // A purge that stops at the bucket says so, for every store it had not reached.
    await trashFile(w.env, { project: { id: 7, uid: 'p-seven' }, userId: 1, fileId: 1 });
    const del = w.env.FILES.delete; w.env.FILES.delete = async () => { throw new Error('down'); };
    const error = console.error; console.error = () => {};
    const purge = () => purgeFile(w.env, { project: { id: 7, uid: 'p-seven' }, userId: 1, fileId: 1, reason: 'expired' });
    await assert.rejects(purge()); console.error = error;
    assert.deepEqual((await cleanupOwed(w.env)).map((r) => r.store), ['file_objects', 'passages']);
    w.env.FILES.delete = del;
    await purge();
    assert.deepEqual(await cleanupOwed(w.env), []);
  } finally { console.warn = warn; }
  assert.doesNotMatch(lines.join('\n'), /Pilot|f-open|p-seven/);
});

const SEVEN = { id: 7, uid: 'p-seven' };
const quiet = async <T,>(f: () => Promise<T>): Promise<T> => {
  const { warn, error } = console; console.warn = () => {}; console.error = () => {};
  try { return await f(); } finally { console.warn = warn; console.error = error; }
};
const longText = (n: number) => Array.from({ length: n }, (_, i) => `Clause ${i} ${'word '.repeat(220)}`).join('\n\n');

test('a hold keeps the file from every reader and every delete, and a held or erased file is not listed', async () => {
  const w = world();
  await w.indexAll();
  const sent = models(w.env);
  w.db.exec(`INSERT INTO integrations (id, uid, user_id, provider_key, auth_type) VALUES (5, 'int5', 1, 'google', 'oauth2');
    INSERT INTO connector_fed_items (integration_id, project_id, module, kind, external_id, local_table, local_id) VALUES (5, 7, 'data_room', 'file', 'drive:1', 'data_room_files', 1);
    UPDATE data_room_files SET deck_source = 1, deck_source_token = 't1', deck_extract_state = 'queued', deck_source_user_id = 1, content_type = 'text/csv' WHERE id = 1;`);
  const names = async () => (await call(w.env, 'GET', '/shared/p-seven', 2)).body.files.map((f: any) => f.uid);
  const terms = () => readDocumentTerms(w.env, 7, 1, { document_ref: 'data_room_files:1' }, { page: 'x' }).then(() => 'read', (e: any) => e.code);
  const copy = () => deleteRaiseGoogleCopy(w.env, { integrationId: 5, projectId: 7, id: 1, user: { id: 1 } as any });
  assert.deepEqual(await names(), ['f-open'], 'the control');
  assert.equal(await terms(), 'read');
  assert.ok(sent.some((x) => /renewed/.test(x)), 'the control: the reader sends the text to the model');
  assert.equal(sent[0], 'document.txt', 'the converter gets a neutral name');
  sent.length = 0;
  await holdFile(w.env, 7, 1, 'legal', (id) => forgetFile(w.env, { index: w.index }, id));
  assert.deepEqual(await names(), []);
  const listing = await call(w.env, 'GET', '/shared/p-seven', 2);
  assert.doesNotMatch(listing.raw, /Pilot/);
  assert.equal(listing.body.withheld_behind_nda, 1, 'the control: only the file behind the NDA is counted');
  assert.equal(await terms(), 'unknown_document');
  const get = w.env.FILES.get; let reads = 0;
  w.env.FILES.get = async (k: string) => { reads += 1; return get(k); };
  await extractDataroomFile(w.env, { project_id: 7, file_uid: 'f-open', token: 't1' });
  assert.equal(reads, 0, 'its bytes are not even asked for');
  assert.equal((w.db.prepare('SELECT deck_extract_state AS s FROM data_room_files WHERE id = 1').get() as any).s, 'unreadable');
  assert.deepEqual([w.n('SELECT COUNT(*) AS n FROM dataroom_deck_values'), sent], [0, []], 'nothing of a held file is read');
  assert.equal(await copy(), 'held');
  assert.ok(w.objects.has(w.file(1).r2_key));
  await releaseHold(w.env, 7, 1);
  assert.deepEqual(await names(), ['f-open']);
  w.db.exec("UPDATE data_room_files SET deck_extract_state = 'queued', deck_extract_started_at = NULL WHERE id = 1");
  await extractDataroomFile(w.env, { project_id: 7, file_uid: 'f-open', token: 't1' });
  assert.equal(reads, 1, 'the control: released, they are');
  await indexFile(w.env, w.deps(), 7, w.file(1));
  const key = w.file(1).r2_key;
  assert.equal(await copy(), 'deleted');
  assert.deepEqual([w.n('SELECT COUNT(*) AS n FROM data_room_files WHERE id = 1'), w.n('SELECT COUNT(*) AS n FROM data_room_passages WHERE file_id = 1'), w.store.has(vectorId(1, 0)), w.objects.has(key),
    w.n("SELECT COUNT(*) AS n FROM connector_fed_items WHERE external_id = 'drive:1' AND local_id IS NULL"), await cleanupOwed(w.env)], [0, 0, false, false, 1, []], 'a Drive copy leaves every store');
  assert.equal(await copy(), 'not_found');
});

test('a hold that lands while the index is written leaves no passage, no vector and no state', async () => {
  const w = world();
  const real = w.index.upsert;
  w.index.upsert = async (vs: any[]) => { await holdFile(w.env, 7, 1, 'legal', (id) => forgetFile(w.env, { index: w.index }, id)); return real(vs); };
  assert.equal(((await indexFile(w.env, w.deps(), 7, w.file(1))) as any).code, 'changed');
  assert.deepEqual([w.n('SELECT COUNT(*) AS n FROM data_room_passages'), w.store.size, w.n('SELECT COUNT(*) AS n FROM data_room_search_state'), await cleanupOwed(w.env)], [0, 0, 0, []]);
  w.index.upsert = real;
  await releaseHold(w.env, 7, 1);
  assert.ok((await filesToIndex(w.env, 7)).files.some((f) => f.id === 1), 'released, it is read again');
});

test('every vector a file ever had is deleted: after a shorter re-read, and after a write that failed half-way', async () => {
  const w = world();
  const long = { ...w.deps(), extract: async () => ({ text: longText(12), sha256: null, type: null }) };
  await indexFile(w.env, long, 7, w.file(1));
  assert.ok(w.store.size > 5);
  w.fail(true);
  await quiet(() => indexFile(w.env, w.deps(), 7, w.file(1)));
  w.fail(false);
  assert.ok(w.store.size > 5, 'the older vectors are still there');
  assert.ok((await cleanupOwed(w.env)).some((r) => r.store === 'vector_index'), 'and still owed');
  await forgetFile(w.env, { index: w.index }, 1);
  assert.deepEqual([w.store.size, await cleanupOwed(w.env)], [0, []]);

  const real = w.index.upsert;
  w.index.upsert = async (vs: any[]) => { await real(vs.slice(0, 3)); throw new Error('index down'); };
  await assert.rejects(indexFile(w.env, long, 7, w.file(1)));
  assert.deepEqual([w.store.size, w.n('SELECT COUNT(*) AS n FROM data_room_passages')], [0, 0]);
  // The D1 write is all or none.
  w.index.upsert = real;
  w.db.exec("CREATE TRIGGER stop BEFORE INSERT ON data_room_passages WHEN NEW.seq = 3 BEGIN SELECT RAISE(ABORT, 'full'); END");
  await assert.rejects(indexFile(w.env, long, 7, w.file(1)));
  assert.deepEqual([w.store.size, w.n('SELECT COUNT(*) AS n FROM data_room_passages')], [0, 0]);
});

test('passages a purge could not delete are deleted by the sweep, though the file’s row is gone', async () => {
  const w = world();
  await w.indexAll();
  await trashFile(w.env, { project: SEVEN, userId: 1, fileId: 1 });
  w.db.exec("CREATE TRIGGER stop BEFORE DELETE ON data_room_passages BEGIN SELECT RAISE(ABORT, 'busy'); END");
  assert.ok(await quiet(() => purgeFile(w.env, { project: SEVEN, userId: 1, fileId: 1, reason: 'delete_now' })));
  assert.deepEqual([w.n('SELECT COUNT(*) AS n FROM data_room_passages WHERE file_id = 1'), (await cleanupOwed(w.env)).map((r) => r.store)], [1, ['passages', 'vector_index']]);
  await quiet(() => purgeExpiredTrash(w.env));
  assert.equal(w.n('SELECT COUNT(*) AS n FROM data_room_passages WHERE file_id = 1'), 1, 'still refused, still owed');
  w.db.exec('DROP TRIGGER stop');
  await purgeExpiredTrash(w.env);
  assert.deepEqual([w.n('SELECT COUNT(*) AS n FROM data_room_passages WHERE file_id = 1'), w.store.has(vectorId(1, 0)), await cleanupOwed(w.env)], [0, false, []]);
});

test('a deletion that has started is finished, never undone: Restore is refused and the next sweep completes it', async () => {
  const w = world();
  await w.indexAll();
  await trashFile(w.env, { project: SEVEN, userId: 1, fileId: 1 });
  const del = w.env.FILES.delete; w.env.FILES.delete = async () => { throw new Error('down'); };
  await quiet(() => assert.rejects(purgeFile(w.env, { project: SEVEN, userId: 1, fileId: 1, reason: 'delete_now' }), PurgeIncomplete));
  await assert.rejects(restoreFile(w.env, { project: SEVEN, userId: 1, uid: 'f-open' }), RestoreBlocked);
  const r = await call(w.env, 'POST', '/p-seven/trash/f-open/restore', 1);
  assert.deepEqual([r.status, r.body.code], [409, 'deletion_started']);
  w.env.FILES.delete = del;
  // The rows' delete failing after the objects went is the same: not restorable, and finished later.
  w.db.exec("CREATE TRIGGER keep BEFORE DELETE ON data_room_files BEGIN SELECT RAISE(ABORT, 'busy'); END");
  assert.equal((await quiet(() => purgeExpiredTrash(w.env))).failed, 1, 'a file trashed today whose deletion started is in the sweep');
  assert.equal(w.objects.has('data-room/p-seven/f-open'), false);
  await assert.rejects(restoreFile(w.env, { project: SEVEN, userId: 1, uid: 'f-open' }), RestoreBlocked);
  w.db.exec('DROP TRIGGER keep');
  assert.equal((await purgeExpiredTrash(w.env)).purged, 1);
  assert.deepEqual([w.n('SELECT COUNT(*) AS n FROM data_room_files WHERE id = 1'), await cleanupOwed(w.env)], [0, []]);
  // The control: a file only in Trash is restored.
  await trashFile(w.env, { project: SEVEN, userId: 1, fileId: 2 });
  assert.equal((await restoreFile(w.env, { project: SEVEN, userId: 1, uid: 'f-secret' }))?.uid, 'f-secret');
});

test('ordinary files are not quarantined: a CSV as Windows declares and encodes it, a PDF after a byte-order mark', () => {
  const pdf = enc.encode('%PDF-1.7 x');
  assert.deepEqual(verifyFile(enc.encode('a,b\r\n1,2'), 'application/vnd.ms-excel'), { ok: true, type: 'text' });
  assert.deepEqual(verifyFile(new Uint8Array([0x63, 0x61, 0x66, 0xe9, 0x2c, 0x31]), 'text/csv'), { ok: true, type: 'text' });
  assert.deepEqual(verifyFile(new Uint8Array([0xef, 0xbb, 0xbf, ...pdf]), 'application/pdf'), { ok: true, type: 'pdf' });
  assert.equal(verifyFile(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), 'application/vnd.ms-excel').ok, false, 'an old .xls is still not read');
  assert.equal(verifyFile(new Uint8Array([0x61, 0x00, 0x62]), 'text/csv').ok, false);
});

// ── 4 ────────────────────────────────────────────────────────────────────────

test('no text, name, uid or question lands outside the passages: not in the model log, the console or any other table', async () => {
  // Mutation checked: the converter given the member's file name again → the name reaches the model binding.
  const w = world();
  const sent = models(w.env);
  const out: string[] = []; const real = [console.log, console.warn, console.error];
  console.log = console.warn = console.error = (...a: any[]) => { out.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); };
  let answer: any;
  try {
    for (const id of [1, 2]) assert.equal((await indexFile(w.env, defaultDeps(w.env, 1, 7), 7, w.file(id))).available, true);
    answer = await call(w.env, 'POST', '/p-seven/search', 1, { q: 'marmoset question 77' });
  } finally { [console.log, console.warn, console.error] = real; }
  assert.deepEqual(hits(answer.body).length > 0, true, 'the control: the founder’s search answers');
  assert.ok(sent.some((s) => s.includes(SECRET)) && w.n('SELECT COUNT(*) AS n FROM ai_usage_logs') >= 3, 'the runs were real and logged');
  assert.doesNotMatch(sent.join('\n'), /Zanzibar|f-secret|p-seven/);
  assert.doesNotMatch(out.join('\n'), /quetzal|marmoset|Zanzibar|f-secret/);
  const holds = (w.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as any[])
    .map((t) => t.name).filter((t) => /quetzal|marmoset/.test(JSON.stringify(w.db.prepare(`SELECT * FROM "${t}"`).all())));
  assert.deepEqual(holds, ['data_room_passages'], 'agent memory notes and every other table included');
  assert.doesNotMatch(JSON.stringify(w.db.prepare('SELECT * FROM ai_usage_logs').all()), /Zanzibar|f-secret/);
});
