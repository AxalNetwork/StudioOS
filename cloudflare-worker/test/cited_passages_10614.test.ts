/**
 * D10614 part 1 (#10614): a cited passage is served only while its source can still be read, on every read of an Ask
 * answer and of a project's findings. Real schema, real routes, synthetic people and files.
 *
 *   HOLDER   an investor with a grant on venture 7's room, and an NDA with its founder
 *   'room-doc' HOLDER's live reference to a room file; 'own-doc' HOLDER's own upload
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/cited_passages_10614.test.ts
 */
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import research, { citationOf, eligiblePassages } from '../src/routes/research.ts';
import findings from '../src/routes/research_project_findings.ts';
import { WITHHELD_REASONS, citedSources, servable, withheldReason } from '../src/services/citedPassages.ts';
import { d1Over, onStatements } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-d10614-cited-passages-0123456789';
const FOUNDER = 1, HOLDER = 3, PEER = 4;
const ROOM_WORDS = 'Month six retention was ninety one percent.';
const OWN_WORDS = 'The median seed round closed in eleven weeks.';

const app = new Hono<any>();
app.route('/api/research/projects', findings);
app.route('/api/research', research);

function world(t: TestContext) {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  loadSchema(db);
  t.after(() => db.close());
  t.mock.method(console, 'error', () => {}); t.mock.method(console, 'warn', () => {}); t.mock.method(console, 'log', () => {});
  const u = db.prepare("INSERT INTO users (id, role, founder_id, name, email, is_active, investor_tier, investor_subscription_status) VALUES (?, ?, ?, ?, ?, 1, 'professional', 'active')");
  u.run(FOUNDER, 'founder', 100, 'Founder', 'founder@co.example');
  u.run(HOLDER, 'investor', null, 'Holder', 'holder@vc.example');
  u.run(PEER, 'investor', null, 'Peer', 'peer@vc.example');
  const cite = (n: number, uid: string | undefined, passage: string, data_room?: boolean) => ({ n, title: `Source ${n}`, ...(uid ? { document_uid: uid } : {}), chunk: 0, page: 2, score: 0.8, passage, passage_truncated: false, ...(data_room === undefined ? {} : { data_room }) });
  const citations = JSON.stringify([cite(1, 'room-doc', ROOM_WORDS, true), cite(2, 'own-doc', OWN_WORDS, false)]);
  db.exec(`
    INSERT INTO projects (id, uid, name, founder_id) VALUES (7, 'p-room', 'Fixture venture', 100);
    INSERT INTO data_room_grants (id, uid, project_id, investor_user_id, granted_by_user_id, status) VALUES (1, 'g', 7, ${HOLDER}, ${FOUNDER}, 'active');
    INSERT INTO pairwise_ndas (party_a_user_id, party_b_user_id, status) VALUES (${FOUNDER}, ${HOLDER}, 'active');
    INSERT INTO data_room_files (id, uid, project_id, name, visibility, r2_key, content_type, size_bytes) VALUES (11, 'f', 7, 'Cohorts.csv', 'nda', 'room/f', 'text/csv', 10);
    INSERT INTO data_room_library_settings (project_id, allow_library, updated_at) VALUES (7, 1, '2026-12-01');
    INSERT INTO research_documents (id, uid, owner_user_id, title, kind, index_state, chunk_count, r2_key, indexed_at) VALUES
      (900, 'own-doc', ${HOLDER}, 'Own upload.pdf', 'report', 'indexed', 1, 'research/own', '2026-12-01'),
      (901, 'room-doc', ${HOLDER}, 'Cohorts.csv', 'diligence', 'indexed', 1, 'room/f', '2026-12-01');
    INSERT INTO research_room_refs (id, document_id, owner_user_id, project_id, file_id, grant_id, added_at) VALUES (1, 901, ${HOLDER}, 7, 11, 1, '2026-12-01');
    INSERT INTO research_ask_sessions (id, uid, owner_user_id) VALUES (1, 'ses', ${HOLDER});
    INSERT INTO research_projects (id, uid, owner_user_id, created_by, title, question) VALUES (1, 'proj', ${HOLDER}, ${HOLDER}, 'Fixture project', 'Does it hold?');
    INSERT INTO research_project_sessions (project_id, session_id, created_by) VALUES (1, 1, ${HOLDER});
    INSERT INTO research_project_documents (project_id, document_id, created_by) VALUES (1, 900, ${HOLDER}), (1, 901, ${HOLDER});
  `);
  const answer = db.prepare("INSERT INTO research_ask_answers (id, uid, session_id, owner_user_id, question, answer, reason, citations, saved) VALUES (?, ?, 1, ?, 'Does it hold?', ?, 'answered', ?, 1)");
  answer.run(1, 'ans', HOLDER, 'Retention held [1] and rounds were quick [2].', citations);
  const env: any = { JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db) };
  const call = async (method: string, path: string, body?: unknown, over: Record<string, unknown> = {}, userId = HOLDER) => {
    const token = await new SignJWT({ user_id: userId, role: 'investor' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
    const res = await app.fetch(new Request(`http://t/api/research${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }), { ...env, ...over });
    const text = await res.text();
    return { status: res.status, text, body: JSON.parse(text) as any };
  };
  const history = async (over = {}) => (await call('GET', '/ask/sessions?scope=all', undefined, over));
  return { db, env, call, history, answer, cite, stored: () => (db.prepare('SELECT citations FROM research_ask_answers WHERE id = 1').get() as any).citations };
}
const shown = (r: any) => r.body.items[0].citations.map((c: any) => [c.passage, c.withheld?.reason ?? null]);
const revoke = (db: DatabaseSync) => db.exec("UPDATE data_room_grants SET status = 'revoked'");

test('while the grant reaches the file both passages are served, and nothing is marked withheld', async (t) => {
  const w = world(t);
  assert.deepEqual(shown(await w.history()), [[ROOM_WORDS, null], [OWN_WORDS, null]]);
});

test('each way a data room stops reaching the file withholds its passage at the next read, and only its passage', async (t) => {
  const cases: [string, string][] = [
    ['revoked', "UPDATE data_room_grants SET status = 'revoked'"],
    ['expired', "UPDATE data_room_grants SET expires_at = '2020-01-01T00:00:00Z'"],
    ['nda_lapsed', "UPDATE pairwise_ndas SET status = 'expired'"],
    ['removed', 'DELETE FROM data_room_files'],
    ['library_off', 'UPDATE data_room_library_settings SET allow_library = 0'],
    ['moved', "UPDATE research_room_refs SET lost_at = '2026-12-02', lost_reason = 'moved'"],
  ];
  for (const [reason, sql] of cases) {
    const w = world(t);
    const before = w.stored();
    w.db.exec(sql);
    const read = await w.history();
    assert.deepEqual(shown(read), [[null, reason], [OWN_WORDS, null]], reason);
    assert.ok(!read.text.includes(ROOM_WORDS), 'the words are nowhere in the answer the browser gets');
    const [item] = read.body.items;
    assert.equal(item.answer, 'Retention held [1] and rounds were quick [2].', 'the answer is kept as given');
    assert.deepEqual([item.citations[0].title, item.citations[0].page, item.citations[0].cited, item.reference_check.status], ['Source 1', 2, true, 'resolved']);
    assert.equal(w.stored(), before, 'the stored row is not rewritten');
  }
});

test('every read of an answer follows the rule: saved, one session, and the reply to a change', async (t) => {
  const w = world(t);
  revoke(w.db);
  for (const path of ['/ask/sessions?scope=saved', '/ask/sessions?session=ses']) {
    const read = await w.call('GET', path);
    assert.equal(read.body.items.length, 1, path);
    assert.ok(!read.text.includes(ROOM_WORDS), path);
  }
  const changed = await w.call('PATCH', '/ask/answers/ans', { use_note: 'Read again' });
  assert.equal(changed.status, 200);
  assert.deepEqual([changed.body.item.use_note, changed.body.item.citations[0].withheld], ['Read again', { reason: 'revoked' }]);
  assert.ok(!changed.text.includes(ROOM_WORDS));
});

test('taking the file out of the Library does not bring its passage back; a removed own upload keeps its passage', async (t) => {
  const w = world(t);
  revoke(w.db);
  w.db.exec('DELETE FROM research_room_refs; DELETE FROM research_documents');
  assert.deepEqual(shown(await w.history()), [[null, 'removed_from_library'], [OWN_WORDS, null]]);
  // An answer from before citations recorded where a document came from cannot say, so it is withheld.
  w.db.prepare('UPDATE research_ask_answers SET citations = ? WHERE id = 1').run(JSON.stringify([w.cite(1, 'room-doc', ROOM_WORDS), w.cite(2, undefined, OWN_WORDS)]));
  assert.deepEqual(shown(await w.history()), [[null, 'source_unconfirmed'], [OWN_WORDS, null]], 'one that never named a document is older than data-room files');
});

test('a source that cannot be checked is withheld as unreadable, never served', async (t) => {
  const w = world(t);
  const failing = (pattern: RegExp) => ({ DB: onStatements(w.env.DB, (sql: string, st: any) => { if (pattern.test(sql)) st.all = st.first = async () => { throw new Error('storage down'); }; }) });
  assert.deepEqual(shown(await w.history(failing(/LEFT JOIN research_room_refs/))), [[null, 'unreadable'], [null, 'unreadable']]);
  assert.deepEqual(shown(await w.history(failing(/FROM data_room_grants/))), [[null, 'unreadable'], [OWN_WORDS, null]], 'only the source that could not be checked');
});

test('a project’s findings: its copies, its proposals and the passages it offers all follow the rule', async (t) => {
  const w = world(t);
  const made = await w.call('POST', '/projects/proj/findings', { kind: 'source_fact', text: 'Retention held.', citations: [{ answer_uid: 'ans', n: 1 }, { answer_uid: 'ans', n: 2 }] });
  assert.equal(made.status, 201, made.text);
  const read = () => w.call('GET', '/projects/proj/findings');
  const before = await read();
  assert.deepEqual(before.body.items[0].citations.map((c: any) => [c.passage, c.withheld ?? null]), [[ROOM_WORDS, null], [OWN_WORDS, null]]);
  assert.equal(before.body.passages.length, 2);
  assert.ok(!before.text.includes('answer_citations') && !('data_room' in before.body.items[0].citations[0]));

  revoke(w.db);
  const after = await read();
  assert.ok(!after.text.includes(ROOM_WORDS), after.text);
  assert.deepEqual(after.body.items[0].citations.map((c: any) => [c.passage, c.withheld?.reason ?? null, c.title]), [[null, 'revoked', 'Source 1'], [OWN_WORDS, null, 'Source 2']]);
  assert.deepEqual(after.body.proposals[0].citations.map((c: any) => c.withheld?.reason ?? null), ['revoked', null]);
  assert.deepEqual(after.body.passages.map((p: any) => p.passage), [OWN_WORDS], 'a withheld passage is not offered for a new finding');

  w.db.exec('DELETE FROM research_room_refs; DELETE FROM research_documents; UPDATE research_project_finding_citations SET document_id = NULL');
  assert.deepEqual((await read()).body.items[0].citations.map((c: any) => [c.passage, c.withheld?.reason ?? null]), [[null, 'removed_from_library'], [OWN_WORDS, null]]);
  // With the answer gone too, nothing says where either document came from.
  w.db.exec('DELETE FROM research_ask_answers');
  assert.deepEqual((await read()).body.items[0].citations.map((c: any) => [c.passage, c.withheld?.reason ?? null]), [[null, 'source_unconfirmed'], [null, 'source_unconfirmed']]);
});

test('a withheld passage is never copied into a new finding, and an unchecked one saves nothing', async (t) => {
  const w = world(t);
  const down = { DB: onStatements(w.env.DB, (sql: string, st: any) => { if (/LEFT JOIN research_room_refs/.test(sql)) st.all = async () => { throw new Error('storage down'); }; }) };
  const fact = { kind: 'source_fact', text: 'Retention held.', citations: [{ answer_uid: 'ans', n: 1 }] };
  const count = () => (w.db.prepare('SELECT COUNT(*) AS n FROM research_project_findings').get() as any).n;
  for (const [path, body] of [['/projects/proj/findings', fact], ['/projects/proj/interpretations/ans', { decision: 'accept' }]] as const) {
    const r = await w.call('POST', path, body, down);
    assert.deepEqual([r.status, r.body.detail], [503, 'source_unreadable'], path);
  }
  assert.equal(count(), 0);
  revoke(w.db);
  assert.deepEqual([(await w.call('POST', '/projects/proj/findings', fact)).body.detail, count()], ['passage_required', 0]);
  assert.equal((await w.call('POST', '/projects/proj/interpretations/ans', { decision: 'accept' })).status, 200);
  assert.deepEqual((w.db.prepare('SELECT passage FROM research_project_finding_citations ORDER BY n').all() as any[]).map((r) => r.passage), [null, OWN_WORDS]);

  const conclusion = await w.call('POST', '/projects/proj/findings', { kind: 'conclusion', text: 'It holds.' });
  const edit = await w.call('PATCH', `/projects/proj/findings/${conclusion.body.item.uid}`, { text: 'It holds well.', citations: fact.citations }, down);
  assert.deepEqual([edit.status, edit.body.detail], [503, 'source_unreadable']);
  assert.equal((w.db.prepare("SELECT text FROM research_project_findings WHERE kind = 'conclusion'").get() as any).text, 'It holds.');
});

test('a new citation records whether its document was a data-room file', async (t) => {
  const w = world(t);
  const hit = (entity_id: number) => ({ entity_id, title: 'T', snippet: 's', score: 0.9, revision: '2026-12-01', passage: 'words' }) as any;
  const passages = await eligiblePassages(w.env, HOLDER, [hit(900), hit(901)]);
  assert.deepEqual(passages.map((p) => citationOf(p, p.document_uid).data_room), [false, true]);
});

test('the check is the owner’s: another member’s document of the same name is not in this Library', async (t) => {
  const w = world(t);
  const cited = [{ document_uid: 'own-doc', passage: OWN_WORDS }];
  assert.equal(withheldReason(cited[0], await citedSources(w.env, HOLDER, cited)), null);
  assert.equal(withheldReason(cited[0], await citedSources(w.env, PEER, cited)), 'source_unconfirmed');
  assert.ok(WITHHELD_REASONS.includes('source_unconfirmed'));
  assert.deepEqual(servable([{ document_uid: 'gone' }], new Map()), [{ document_uid: 'gone' }], 'a citation with no passage has nothing to withhold');
});
