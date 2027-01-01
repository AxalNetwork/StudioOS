/**
 * D10614 part 5 (#10614): a data room withdraws a file from a member's Library, and its text leaves the search index. A
 * removal that fails is owed and tried again, one that was only accepted is not confirmed, and two of three confirmed
 * is incomplete. Real schema, the real reconcile, sweep, indexer and routes, synthetic people and files.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/library_removals_10614.test.ts
 */
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import research from '../src/routes/research.ts';
import removals, { REMOVAL_REFUSALS } from '../src/routes/research_library_removals.ts';
import { REMOVAL_SWEEP_LIMIT, sweepRemovals } from '../src/services/libraryRemovals.ts';
import { sweepResearchIndex } from '../src/services/researchIndexSweep.ts';
import { lapseRoom, reconcileRoomRefs } from '../src/services/roomLibrary.ts';
import { embedAndUpsertById } from '../src/services/vectorize.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over, onStatements } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-d10614-library-removals-0123456789';
const SUPER = 1, HOLDER = 3, ADMIN = 5;
const BASE = '/api/research-library-removals';
const EVIDENCE = 'SECRET-NOTE The recipient confirmed deletion in writing.';

const app = new Hono<any>();
app.onError((err, c) => c.json({ detail: err.message }, (AUTH_ERROR_STATUSES[err.message] || 500) as any));
app.route('/api/research', research);
app.route(BASE, removals);

function world(t: TestContext, chunks: number | null = 45) {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  loadSchema(db);
  t.after(() => db.close());
  t.mock.method(console, 'error', () => {}); t.mock.method(console, 'warn', () => {}); t.mock.method(console, 'log', () => {});
  const u = db.prepare("INSERT INTO users (id, role, founder_id, name, email, is_active, investor_tier, investor_subscription_status) VALUES (?, ?, ?, ?, ?, 1, 'professional', 'active')");
  u.run(SUPER, 'admin', null, 'Reviewer', 'reviewer@hq.example');
  u.run(2, 'founder', 100, 'Founder', 'founder@co.example');
  u.run(HOLDER, 'investor', null, 'SECRET-HOLDER', 'holder@vc.example');
  u.run(ADMIN, 'admin', null, 'Admin', 'admin@hq.example');
  db.exec(`
    DELETE FROM super_admins; INSERT INTO super_admins (user_id) VALUES (${SUPER});
    INSERT INTO projects (id, uid, name, founder_id) VALUES (7, 'p-room', 'SECRET-VENTURE', 100);
    INSERT INTO data_room_grants (id, uid, project_id, investor_user_id, granted_by_user_id, status) VALUES (1, 'g', 7, ${HOLDER}, 2, 'active');
    INSERT INTO data_room_files (id, uid, project_id, name, visibility, r2_key, content_type, size_bytes) VALUES (11, 'f', 7, 'Report.md', 'open', 'room/v1', 'text/markdown', 10);
    INSERT INTO data_room_library_settings (project_id, allow_library, updated_at) VALUES (7, 1, '2026-12-01');
    INSERT INTO research_documents (id, uid, owner_user_id, title, kind, r2_key, content_type, index_state, indexed_at, chunk_count) VALUES
      (901, 'room-doc', ${HOLDER}, 'SECRET-TITLE', 'diligence', 'room/v1', 'text/markdown', 'indexed', '2026-12-01', ${chunks});
    INSERT INTO research_room_refs (id, document_id, owner_user_id, project_id, file_id, grant_id, added_at) VALUES (1, 901, ${HOLDER}, 7, 11, 1, '2026-12-01');
    INSERT INTO research_ask_sessions (id, uid, owner_user_id) VALUES (1, 'ses', ${HOLDER});
    INSERT INTO research_ask_answers (id, uid, session_id, owner_user_id, question, answer, reason, citations)
      VALUES (1, 'ans', 1, ${HOLDER}, 'Q?', 'Paid [1].', 'answered', '[{"n":1,"title":"T","document_uid":"room-doc","data_room":true,"passage":"SECRET-PASSAGE"}]');
  `);
  /** `mode`: the index answers, refuses, or accepts a delete it has not applied yet. */
  const index = { ids: new Set(Array.from({ length: chunks ?? 0 }, (_, n) => `research_doc:901:${n}`)), mode: 'ok' as 'ok' | 'down' | 'late', deletes: 0 };
  const env: any = {
    JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db),
    RATE_LIMITS: { get: async (key: string) => (key.includes('legacy-cursor') ? 'done' : null), put: async () => {} },
    FILES: { get: async () => ({ arrayBuffer: async () => new TextEncoder().encode('# Period\n\nDistributions in the period were 4.1 million.').buffer }) },
    AI: { run: async () => ({ data: [Array.from({ length: 768 }, () => 0.02)] }) },
    VECTORIZE: {
      upsert: async (items: any[]) => { for (const i of items) index.ids.add(String(i.id)); },
      deleteByIds: async (ids: string[]) => {
        index.deletes += 1;
        if (index.mode === 'down') throw new Error('index down');
        assert.ok(ids.length <= 100, 'Vectorize takes 100 ids at a time');
        if (index.mode === 'ok') ids.forEach((id) => index.ids.delete(id));
      },
      getByIds: async (ids: string[]) => { assert.ok(ids.length <= 20, 'Vectorize reads 20 ids at a time'); return ids.filter((id) => index.ids.has(id)).map((id) => ({ id })); },
      query: async () => ({ matches: [] }),
    },
  };
  const withdraw = async (over = {}) => { db.exec("UPDATE data_room_grants SET status = 'revoked'"); return reconcileRoomRefs({ ...env, ...over }, HOLDER); };
  const row = () => db.prepare('SELECT * FROM research_library_removals').get() as any;
  const call = async (method: string, path: string, { as = SUPER as number | null, body, over = {} }: any = {}) => {
    const token = as && await new SignJWT({ user_id: as, role: as === HOLDER ? 'investor' : 'admin' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
    const res = await app.fetch(new Request(`http://t${path}`, {
      method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), { ...env, ...over });
    const text = await res.text();
    return { status: res.status, text, json: JSON.parse(text) };
  };
  const state = (item: any) => [item.confirmed, item.complete, item.targets.map((x: any) => [x.key, !!x.confirmed_at])];
  return { db, env, index, withdraw, row, call, state };
}

test('a withdrawal removes every index entry, and is still incomplete until the outside copies are shown to be gone', async (t) => {
  const w = world(t, 145);
  assert.equal(await w.withdraw(), 1);
  assert.equal(w.index.ids.size, 0);
  const r = w.row();
  assert.deepEqual([r.document_uid, r.reason, r.chunk_count, r.attempts, !!r.index_confirmed_at], ['room-doc', 'revoked', 145, 1, true]);
  const { json, text } = await w.call('GET', BASE);
  assert.deepEqual([json.incomplete, json.index_owed, json.items.length], [1, 0, 1]);
  assert.deepEqual(w.state(json.items[0]), [2, false, [['index', true], ['link', true], ['outside', false]]]);
  assert.doesNotMatch(text, /SECRET|holder@/, 'a reference only: no title, passage, venture or member');
});

test('a removal that fails is owed, the text is refused meanwhile, and the sweep finishes it', async (t) => {
  const w = world(t);
  w.index.mode = 'down';
  assert.equal(await w.withdraw(), 1, 'the withdrawal stands');
  assert.equal((w.db.prepare('SELECT index_state FROM research_documents').get() as any).index_state, 'source_lost');
  assert.deepEqual([w.row().chunk_count, w.row().attempts, w.row().index_confirmed_at, w.index.ids.size], [45, 1, null, 45]);
  assert.deepEqual((await w.call('GET', BASE)).json.index_owed, 1);

  // The member deletes the row meanwhile: its entries are still owed.
  w.db.exec('DELETE FROM research_documents WHERE id = 901');
  w.index.mode = 'ok';
  const swept = await sweepResearchIndex(w.env);
  assert.deepEqual([swept.removals_tried, swept.removals_confirmed, w.index.ids.size], [1, 1, 0]);
  const { deletes } = w.index;
  assert.deepEqual(await sweepRemovals(w.env), { tried: 0, confirmed: 0 });
  assert.equal(w.index.deletes, deletes, 'a confirmed removal is not repeated');
});

test('a delete the index accepted but has not applied is not confirmed', async (t) => {
  const w = world(t);
  w.index.mode = 'late';
  await w.withdraw();
  assert.equal(w.row().index_confirmed_at, null);
  // The last batch alone is still there.
  w.index.ids = new Set(['research_doc:901:44']);
  assert.deepEqual(await sweepRemovals(w.env), { tried: 1, confirmed: 0 });
  w.index.ids.clear();
  assert.deepEqual(await sweepRemovals(w.env), { tried: 1, confirmed: 1 });
  assert.equal(w.row().attempts, 3);
});

test('no index to ask confirms nothing, and a document that was never indexed owes nothing', async (t) => {
  const none = world(t);
  await none.withdraw({ VECTORIZE: undefined });
  assert.equal(none.row().index_confirmed_at, null);
  const never = world(t, null);
  await never.withdraw({ VECTORIZE: undefined });
  assert.deepEqual([never.row().chunk_count, !!never.row().index_confirmed_at, never.index.deletes], [0, true, 0]);
});

test('an index run that finishes after the withdrawal leaves nothing behind, and what it wrote is owed if that fails', async (t) => {
  for (const mode of ['ok', 'down'] as const) {
    const w = world(t, null);
    const read = w.env.FILES.get;
    w.env.FILES.get = async (key: string) => {
      await w.withdraw();
      assert.ok(w.row().index_confirmed_at);
      w.index.mode = mode;
      return read(key);
    };
    assert.equal(await embedAndUpsertById(w.env, 'research_doc' as any, 901), false);
    assert.ok(w.row().chunk_count > 0);
    assert.deepEqual([w.index.ids.size > 0, w.row().index_confirmed_at === null], [mode === 'down', mode === 'down'], mode);
  }
});

test('a file that was replaced while the index refused the delete still owes every old entry when it is withdrawn', async (t) => {
  const w = world(t);
  w.index.mode = 'down';
  w.db.exec("UPDATE data_room_files SET r2_key = 'room/v2'");
  assert.equal(await reconcileRoomRefs(w.env, HOLDER), 0);
  assert.equal(await embedAndUpsertById(w.env, 'research_doc' as any, 901), true);
  assert.equal(w.index.ids.size, 45, 'the new file is one passage, and 44 of the old ones are still there');
  w.index.mode = 'ok';
  await w.withdraw();
  assert.deepEqual([w.row().chunk_count, !!w.row().index_confirmed_at, w.index.ids.size], [45, true, 0]);
});

test('a file indexed while the room is being closed is owed by its own count, not the one read before', async (t) => {
  const w = world(t, null);
  w.index.mode = 'late';
  let done = false;
  const DB = onStatements(w.env.DB, (sql: string) => {
    if (done || !/INSERT INTO research_library_removals/.test(sql)) return;
    done = true;
    w.db.exec("UPDATE research_documents SET index_state = 'indexed', chunk_count = 3 WHERE id = 901");
    for (let n = 0; n < 3; n++) w.index.ids.add(`research_doc:901:${n}`);
  });
  assert.equal(await lapseRoom({ ...w.env, DB }, 7, 'library_off'), 1);
  assert.deepEqual([done, w.row().chunk_count, w.row().index_confirmed_at], [true, 3, null]);
  w.index.mode = 'ok';
  assert.deepEqual([await sweepRemovals(w.env), w.index.ids.size], [{ tried: 1, confirmed: 1 }, 0]);
});

test('a file withdrawn before these records existed gets one when an index run finishes after it', async (t) => {
  for (const mode of ['ok', 'down'] as const) {
    const w = world(t, null);
    const read = w.env.FILES.get;
    w.env.FILES.get = async (key: string) => {
      await w.withdraw();
      w.db.exec('DELETE FROM research_library_removals');
      w.index.mode = mode;
      return read(key);
    };
    assert.equal(await embedAndUpsertById(w.env, 'research_doc' as any, 901), false);
    const { lost_at } = w.db.prepare('SELECT lost_at FROM research_room_refs').get() as any;
    assert.deepEqual([w.row().reason, w.row().withdrawn_at, w.row().chunk_count > 0, w.index.ids.size > 0, w.row().index_confirmed_at === null], ['revoked', lost_at, true, mode === 'down', mode === 'down'], mode);
  }
});

test('the sweep is bounded and takes the longest waiting first', async (t) => {
  const w = world(t);
  const add = w.db.prepare("INSERT INTO research_library_removals (uid, document_id, document_uid, reason, withdrawn_at, chunk_count, attempted_at) VALUES (?, ?, ?, 'revoked', '2026-12-01', 1, ?)");
  for (let i = 0; i < REMOVAL_SWEEP_LIMIT; i++) add.run(`new${i}`, 1000 + i, `d${i}`, '2026-12-02 00:00:00');
  add.run('old', 2000, 'old', '2026-12-01 00:00:00');
  assert.equal((await sweepRemovals(w.env)).tried, REMOVAL_SWEEP_LIMIT);
  const owed = w.db.prepare('SELECT uid FROM research_library_removals WHERE index_confirmed_at IS NULL').all() as any[];
  assert.deepEqual(owed.map((x) => x.uid), [`new${REMOVAL_SWEEP_LIMIT - 1}`]);
});

test('a reviewer retries safely, records evidence once, and only then is the withdrawal complete', async (t) => {
  const w = world(t);
  w.index.mode = 'down';
  await w.withdraw();
  const { uid } = w.row();
  assert.deepEqual(w.state((await w.call('POST', `${BASE}/${uid}/retry`)).json.item)[0], 1);
  const evidence = (body: unknown, over = {}) => w.call('POST', `${BASE}/${uid}/evidence`, { body, ...over });
  for (const bad of [{}, { evidence: 5 }, { evidence: '   short   ' }, { evidence: 'x'.repeat(1001) }]) {
    const got = await evidence(bad);
    assert.deepEqual([got.status, got.json.error, got.json.message], [400, 'evidence_invalid', REMOVAL_REFUSALS.evidence_invalid]);
  }
  const given = await evidence({ evidence: `  ${EVIDENCE}  ` });
  assert.deepEqual([given.status, w.state(given.json.item).slice(0, 2)], [200, [2, false]], 'two of three is incomplete');
  assert.deepEqual([given.json.item.targets[2].evidence, given.json.item.targets[2].confirmed_by], [EVIDENCE, { id: SUPER, name: 'Reviewer' }]);
  const again = await evidence({ evidence: 'Another account of it.' });
  assert.deepEqual([again.status, again.json.error, w.row().outside_evidence], [409, 'evidence_recorded', EVIDENCE]);

  w.index.mode = 'ok';
  assert.deepEqual(w.state((await w.call('POST', `${BASE}/${uid}/retry`)).json.item).slice(0, 2), [3, true]);
  const { deletes } = w.index;
  assert.equal((await w.call('POST', `${BASE}/${uid}/retry`)).status, 200);
  assert.equal(w.index.deletes, deletes);
  assert.deepEqual([(await w.call('GET', BASE)).json.items.length, (await w.call('GET', `${BASE}?state=complete`)).json.items.length, (await w.call('GET', BASE)).json.incomplete], [0, 1, 0]);
  const logged = w.db.prepare("SELECT action, details FROM activity_logs WHERE action LIKE 'research_removal_%' ORDER BY id").all() as any[];
  assert.deepEqual(logged.map((l) => l.action), ['research_removal_retried', 'research_removal_evidence_recorded', 'research_removal_retried']);
  assert.doesNotMatch(JSON.stringify(logged), /SECRET/);
  for (const path of ['retry', 'evidence']) assert.equal((await w.call('POST', `${BASE}/none/${path}`, { body: { evidence: EVIDENCE } })).json.error, 'removal_not_found');
});

test('only a Super Admin on HQ reads or changes a removal; a bad address and a failed read are refused', async (t) => {
  const w = world(t);
  await w.withdraw();
  const paths: Array<[string, string]> = [['GET', BASE], ['POST', `${BASE}/${w.row().uid}/retry`], ['POST', `${BASE}/${w.row().uid}/evidence`]];
  for (const [method, path] of paths) {
    const body = method === 'POST' ? { evidence: EVIDENCE } : undefined;
    assert.deepEqual([(await w.call(method, path, { as: null, body })).status, (await w.call(method, path, { as: HOLDER, body })).status, (await w.call(method, path, { as: ADMIN, body })).status], [401, 403, 403]);
    assert.equal((await w.call(method, path, { body, over: { BRANCH_CODE: 'eu1' } })).status, 403);
    const DB = onStatements(w.env.DB, (sql: string) => { if (/research_library_removals/.test(sql)) throw new Error('SECRET down'); });
    const down = await w.call(method, path, { body, over: { DB } });
    assert.deepEqual([down.status, down.json.error, /SECRET/.test(down.text)], [503, 'storage_unavailable', false]);
  }
  assert.equal(w.row().outside_evidence, null);
  for (const q of ['?state=all', '?cursor=%21']) assert.equal((await w.call('GET', BASE + q)).json.error, 'list_invalid');
});

test('the list pages without losing or repeating a withdrawal', async (t) => {
  const w = world(t);
  const add = w.db.prepare("INSERT INTO research_library_removals (uid, document_id, document_uid, reason, withdrawn_at, chunk_count) VALUES (?, ?, 'd', 'revoked', '2026-12-01', 1)");
  for (let i = 1; i <= 51; i++) add.run(`r${i}`, i);
  const one = (await w.call('GET', BASE)).json;
  const two = (await w.call('GET', `${BASE}?cursor=${encodeURIComponent(one.next_cursor)}`)).json;
  assert.deepEqual([one.items.length, two.items.map((i: any) => i.uid), two.next_cursor, one.incomplete, one.index_owed], [50, ['r1'], null, 51, 51]);
});

test('the member keeps a receipt with the date of the withdrawal, and none of the passage', async (t) => {
  const w = world(t);
  await w.withdraw();
  const { json, text } = await w.call('GET', '/api/research/ask/sessions?scope=all', { as: HOLDER });
  const { lost_at } = w.db.prepare('SELECT lost_at FROM research_room_refs').get() as any;
  assert.deepEqual(json.items[0].citations[0].withheld, { reason: 'revoked', withdrawn_at: lost_at });
  assert.doesNotMatch(text, /SECRET-PASSAGE/);
});
