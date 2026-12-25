/**
 * D10614 part 4 (#10614): a member asks a reviewer to look at one source of their own Ask answer, a Super Admin reads
 * the list and marks it reviewed, and nobody is messaged. Real schema and routes, synthetic people and files.
 *
 *   citation 1 'room-doc'  the founder replaced the file, so its version moved
 *   citation 2 'own-doc'   an own upload, which never changes
 *   citation 3 'lost-doc'  its data room no longer gives it
 *   citation 4 'old-doc'   read again since, and the answer recorded no version
 *   citation 5 'room-doc'  retrieved, never cited
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/research_review_requests_10614.test.ts
 */
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import research from '../src/routes/research.ts';
import requests, { REVIEW_REFUSALS } from '../src/routes/research_review_requests.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over, onStatements } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-d10614-review-requests-0123456789';
const SUPER = 1, HOLDER = 3, OTHER = 4, ADMIN = 5;
const NOW = '2026-12-02T00:00:00.000Z';
const ANSWER = 'SECRET-ANSWER Paid out 4 [1]. Quick rounds [2]. Team history [3]. Sizes [4]. Both hold [1][2].';
const BASE = '/api/research-review-requests';

const app = new Hono<any>();
app.onError((err, c) => (err instanceof Response ? err as any : c.json({ detail: err.message }, (AUTH_ERROR_STATUSES[err.message] || 500) as any)));
app.route('/api/research', research);
app.route(BASE, requests);

function world(t: TestContext) {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  loadSchema(db);
  t.after(() => db.close());
  t.mock.method(console, 'error', () => {}); t.mock.method(console, 'warn', () => {}); t.mock.method(console, 'log', () => {});
  const u = db.prepare("INSERT INTO users (id, role, founder_id, name, email, is_active, investor_tier, investor_subscription_status) VALUES (?, ?, ?, ?, ?, 1, 'professional', 'active')");
  u.run(SUPER, 'admin', null, 'Reviewer', 'reviewer@hq.example');
  u.run(2, 'founder', 100, 'Founder', 'founder@co.example');
  u.run(HOLDER, 'investor', null, 'Holder', 'holder@vc.example');
  u.run(OTHER, 'investor', null, 'Other', 'other@vc.example');
  u.run(ADMIN, 'admin', null, 'Admin', 'admin@hq.example');
  const sha = (c: string) => c.repeat(64);
  db.exec(`
    DELETE FROM super_admins; INSERT INTO super_admins (user_id) VALUES (${SUPER});
    INSERT INTO projects (id, uid, name, founder_id) VALUES (7, 'p-room', 'Fixture venture', 100);
    INSERT INTO data_room_grants (id, uid, project_id, investor_user_id, granted_by_user_id, status) VALUES (1, 'g', 7, ${HOLDER}, 2, 'active');
    INSERT INTO data_room_files (id, uid, project_id, name, visibility, r2_key, content_type, size_bytes) VALUES
      (11, 'f1', 7, 'Report.md', 'open', 'room/v2', 'text/markdown', 10), (12, 'f2', 7, 'Old.md', 'open', 'room/old', 'text/markdown', 10);
    INSERT INTO data_room_library_settings (project_id, allow_library, updated_at) VALUES (7, 1, '2026-12-01');
    INSERT INTO research_documents (id, uid, owner_user_id, title, kind, r2_key, content_type, index_state, indexed_at) VALUES
      (900, 'own-doc', ${HOLDER}, 'SECRET-TITLE own', 'report', 'research/own', 'text/markdown', 'indexed', '${NOW}'),
      (901, 'room-doc', ${HOLDER}, 'SECRET-TITLE room', 'diligence', 'room/v2', 'text/markdown', 'indexed', '${NOW}'),
      (902, 'lost-doc', ${HOLDER}, 'SECRET-TITLE lost', 'diligence', 'room/lost', 'text/markdown', 'indexed', '${NOW}'),
      (903, 'old-doc', ${HOLDER}, 'SECRET-TITLE old', 'diligence', 'room/old', 'text/markdown', 'indexed', '${NOW}');
    INSERT INTO research_room_refs (id, document_id, owner_user_id, project_id, file_id, grant_id, added_at, lost_at, lost_reason) VALUES
      (1, 901, ${HOLDER}, 7, 11, 1, '2026-12-01', NULL, NULL), (2, 902, ${HOLDER}, 7, 13, 1, '2026-12-01', '2026-12-02', 'revoked'),
      (3, 903, ${HOLDER}, 7, 12, 1, '2026-12-01', NULL, NULL);
    INSERT INTO research_document_versions (document_id, version_no, content_sha256, read_at) VALUES
      (901, 1, '${sha('a')}', '2026-12-01'), (901, 2, '${sha('b')}', '${NOW}'), (903, 1, '${sha('c')}', '${NOW}');
    INSERT INTO research_ask_sessions (id, uid, owner_user_id) VALUES (1, 'ses', ${HOLDER}), (2, 'ses2', ${OTHER});
  `);
  const cite = (n: number, uid: string, over = {}) => ({ n, title: `SECRET-TITLE ${uid}`, document_uid: uid, data_room: uid !== 'own-doc', chunk: 0, passage: 'SECRET-PASSAGE', score: 0.9, ...over });
  const cites = [cite(1, 'room-doc', { version: 1 }), cite(2, 'own-doc'), cite(3, 'lost-doc', { version: 1 }), cite(4, 'old-doc', { revision: '2026-11-01' }), cite(5, 'room-doc', { version: 1 })];
  const a = db.prepare("INSERT INTO research_ask_answers (id, uid, session_id, owner_user_id, question, answer, reason, citations) VALUES (?, ?, ?, ?, 'SECRET-QUESTION?', ?, 'answered', ?)");
  a.run(1, 'ans', 1, HOLDER, ANSWER, JSON.stringify(cites));
  a.run(2, 'ans-other', 2, OTHER, 'Mine [1].', '[]');
  const env: any = { JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db) };
  const call = async (method: string, path: string, { as = HOLDER as number | null, body, support = false, over = {} }: any = {}) => {
    const token = as && await new SignJWT({ user_id: as, role: as === SUPER || as === ADMIN ? 'admin' : 'investor', ...(support ? { impersonated_by: SUPER } : {}) })
      .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
    const res = await app.fetch(new Request(`http://t${path}`, {
      method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    }), { ...env, ...over });
    const text = await res.text();
    return { status: res.status, text, json: JSON.parse(text) };
  };
  const send = (n: unknown, over: any = {}) => call('POST', BASE, { body: { answer_uid: 'ans', n, note: 'Please look', ...over.body }, ...over.call });
  const reviews = async (over = {}) => (await call('GET', '/api/research/ask/sessions?scope=all', { over })).json.items.find((i: any) => i.uid === 'ans').reviews;
  const list = (state = 'open', over: any = {}) => call('GET', `${BASE}?state=${state}`, { as: SUPER, ...over });
  const rows = () => db.prepare('SELECT * FROM research_review_requests ORDER BY id').all() as any[];
  return { db, env, call, send, reviews, list, rows };
}

test('an answer offers a review only for a cited source that changed, was withdrawn or has no version to compare', async (t) => {
  const w = world(t);
  assert.deepEqual(await w.reviews(), {
    state: 'ready', items: [],
    offered: [{ n: 1, subject: 'correction' }, { n: 3, subject: 'withdrawal' }, { n: 4, subject: 'no_version' }],
  });
});

test('a request is stored about the source as it stands, and its author sees it waiting under the answer', async (t) => {
  const w = world(t);
  const sent = await w.send(1, { body: { note: '  Please look  ', subject: 'withdrawal', document_uid: 'forged' } });
  assert.equal(sent.status, 201);
  const [row] = w.rows();
  assert.deepEqual([row.requested_by_user_id, row.answer_id, row.citation_n, row.document_uid, row.subject, row.withheld_reason, row.cited_version, row.current_version, row.dependent, row.independent, row.note],
    [HOLDER, 1, 1, 'room-doc', 'correction', null, 1, 2, 1, 1, 'Please look']);
  assert.deepEqual(sent.json.reviews, await w.reviews(), 'the reply is what the answer reads now');
  const { offered, items } = sent.json.reviews;
  assert.deepEqual(offered.map((o: any) => o.n), [3, 4], 'the open one is no longer offered');
  assert.deepEqual(items.map((i: any) => [i.n, i.subject, i.note, i.reviewed_at]), [[1, 'correction', 'Please look', null]]);

  assert.equal((await w.send(3, { body: { note: '' } })).status, 201);
  assert.equal((await w.send(4)).status, 201);
  assert.deepEqual(w.rows().slice(1).map((r) => [r.subject, r.withheld_reason, r.dependent, r.independent, r.note]),
    [['withdrawal', 'revoked', 1, 0, null], ['no_version', null, null, null, 'Please look']], 'nothing compared is null, never 0');
  const logged = w.db.prepare("SELECT details FROM activity_logs WHERE action = 'research_review_requested'").all() as any[];
  assert.equal(logged.length, 3);
  assert.doesNotMatch(JSON.stringify(logged), /Please look|SECRET/);
});

test('sending twice stores one request; once it is reviewed the member may ask again', async (t) => {
  const w = world(t);
  await w.send(1);
  const again = await w.send(1);
  assert.deepEqual([again.status, again.json.error], [409, 'already_requested']);
  assert.equal(w.rows().length, 1);
  await w.call('POST', `${BASE}/${w.rows()[0].uid}/reviewed`, { as: SUPER });
  assert.deepEqual((await w.reviews()).offered.map((o: any) => o.n), [1, 3, 4]);
  assert.equal((await w.send(1)).status, 201);
  assert.equal(w.rows().length, 2);
});

test('nothing is stored for a source with nothing to review, another member’s answer, or a malformed request', async (t) => {
  const w = world(t);
  const refusals: Array<[Promise<any>, number, string]> = [
    [w.send(2), 409, 'nothing_to_review'], [w.send(5), 409, 'nothing_to_review'], [w.send(9), 404, 'citation_not_found'],
    [w.send(1, { body: { answer_uid: 'ans-other' } }), 404, 'answer_not_found'],
    [w.send(1, { call: { as: OTHER } }), 404, 'answer_not_found'],
    [w.send('1'), 400, 'request_invalid'], [w.send(0), 400, 'request_invalid'], [w.send(1, { body: { answer_uid: '' } }), 400, 'request_invalid'],
    [w.send(1, { body: { note: 5 } }), 400, 'request_invalid'],
    [w.send(1, { body: { note: 'x'.repeat(1001) } }), 400, 'note_too_long'],
    [w.send(1, { call: { support: true } }), 403, 'support_read_only'],
    [w.send(1, { call: { over: { BRANCH_CODE: 'eu1' } } }), 409, 'reviews_not_offered'],
  ];
  for (const [answer, status, code] of refusals) {
    const got = await answer;
    assert.deepEqual([got.status, got.json.error, got.json.message], [status, code, (REVIEW_REFUSALS as any)[code]]);
  }
  assert.equal((await w.call('POST', BASE, { body: '{' })).status, 400);
  assert.equal((await w.send(1, { call: { as: null } })).status, 401);
  assert.equal(w.rows().length, 0);
  assert.equal((await w.send(1, { body: { note: 'x'.repeat(1000) } })).status, 201);
});

test('the reviewer reads the reference and the note, and never the title, the passage, the question or the answer', async (t) => {
  const w = world(t);
  await w.send(1); await w.send(3);
  const read = await w.list();
  assert.equal(read.status, 200);
  assert.doesNotMatch(read.text, /SECRET/);
  assert.doesNotMatch(read.text, /holder@vc/);
  assert.equal(read.json.open, 2);
  assert.deepEqual(read.json.items.map((i: any) => [i.n, i.source, i.withheld_reason]), [[3, 'lost-doc', 'revoked'], [1, 'room-doc', null]], 'newest first');
  const [, first] = read.json.items;
  assert.deepEqual({ ...first, uid: null, requested_at: null }, {
    uid: null, n: 1, subject: 'correction', source: 'room-doc', withheld_reason: null, cited_version: 1, current_version: 2, dependent: 1, independent: 1,
    note: 'Please look', requested_at: null, requested_by: { id: HOLDER, name: 'Holder' }, reviewed_at: null, reviewed_by: null,
  });
});

test('only a Super Admin on HQ reads the list or marks a request reviewed', async (t) => {
  const w = world(t);
  await w.send(1);
  const uid = w.rows()[0].uid;
  for (const as of [HOLDER, ADMIN]) {
    assert.equal((await w.list('open', { as })).status, 403);
    assert.equal((await w.call('POST', `${BASE}/${uid}/reviewed`, { as })).status, 403);
  }
  assert.equal((await w.list('open', { as: null })).status, 401);
  assert.equal((await w.list('open', { over: { BRANCH_CODE: 'eu1' } })).status, 403);
  assert.equal(w.rows()[0].reviewed_at, null);
});

test('marking a request reviewed tells its author under the answer, once, and messages nobody', async (t) => {
  const w = world(t);
  await w.send(1);
  const uid = w.rows()[0].uid;
  const count = (table: string) => (w.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as any).n;
  const before = count('notifications');
  const done = await w.call('POST', `${BASE}/${uid}/reviewed`, { as: SUPER });
  assert.deepEqual([done.status, done.json.item.reviewed_by], [200, { id: SUPER, name: 'Reviewer' }]);
  w.db.exec(`UPDATE research_review_requests SET reviewed_at = '2026-12-03 00:00:00'`);
  w.db.exec(`INSERT INTO super_admins (user_id) SELECT ${ADMIN} WHERE NOT EXISTS (SELECT 1 FROM super_admins WHERE user_id = ${ADMIN})`);
  const twice = await w.call('POST', `${BASE}/${uid}/reviewed`, { as: ADMIN });
  assert.deepEqual([twice.status, twice.json.item.reviewed_at, twice.json.item.reviewed_by.id], [200, '2026-12-03 00:00:00', SUPER], 'the first reviewer stands');
  assert.equal((w.db.prepare("SELECT COUNT(*) AS n FROM activity_logs WHERE action = 'research_review_marked'").get() as any).n, 1);
  assert.equal((await w.reviews()).items[0].reviewed_at, '2026-12-03 00:00:00');
  assert.equal(count('notifications'), before);
  await w.send(3);
  const listed = async (state: string) => { const { json } = await w.list(state); return [json.open, json.items.map((i: any) => i.n)]; };
  assert.deepEqual([await listed('open'), await listed('reviewed')], [[1, [3]], [1, [1]]]);
  const missing = await w.call('POST', `${BASE}/none/reviewed`, { as: SUPER });
  assert.deepEqual([missing.status, missing.json.error], [404, 'request_not_found']);
});

test('the list pages without losing or repeating a request, and refuses an address it does not know', async (t) => {
  const w = world(t);
  const add = w.db.prepare("INSERT INTO research_review_requests (uid, requested_by_user_id, answer_id, citation_n, subject) VALUES (?, ?, 1, ?, 'withdrawal')");
  for (let i = 1; i <= 51; i++) add.run(`r${i}`, HOLDER, i);
  const one = (await w.list()).json;
  const two = (await w.list(`open&cursor=${encodeURIComponent(one.next_cursor)}`)).json;
  assert.deepEqual([one.open, one.items.length, two.items.map((i: any) => i.uid), two.next_cursor], [51, 50, ['r1'], null]);
  assert.equal(new Set([...one.items, ...two.items].map((i: any) => i.uid)).size, 51);
  for (const bad of ['closed', 'open&cursor=%21']) assert.deepEqual([(await w.list(bad)).status, (await w.list(bad)).json.error], [400, 'list_invalid']);
});

test('a failed read of the requests is said, never shown as none, and a branch offers no review', async (t) => {
  const w = world(t);
  await w.send(1);
  const DB = onStatements(w.env.DB, (sql: string) => { if (/research_review_requests/.test(sql)) throw new Error('D1 down SECRET'); });
  assert.deepEqual(await w.reviews({ DB }), { state: 'unreadable', offered: [], items: [] });
  const noSources = onStatements(w.env.DB, (sql: string) => { if (/FROM research_documents d/.test(sql)) throw new Error('down'); });
  assert.deepEqual((await w.reviews({ DB: noSources })).offered, [], 'a source that could not be checked is not a withdrawal');
  assert.deepEqual(await w.reviews({ BRANCH_CODE: 'eu1' }), { state: 'not_offered', offered: [], items: [] });
  for (const got of [await w.list('open', { over: { DB } }), await w.send(3, { call: { over: { DB } } })]) {
    assert.deepEqual([got.status, got.json.error], [503, 'storage_unavailable']);
    assert.doesNotMatch(got.text, /SECRET/);
  }
});
