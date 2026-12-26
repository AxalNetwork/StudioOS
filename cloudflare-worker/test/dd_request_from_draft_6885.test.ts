// D6885 (#6885): a request sent from one of Eadwyn's drafts is written once, with the draft marked decided in the same
// batch, whichever tab sends it. Real route, real schema; every person and case is synthetic.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';
import worker from '../src/index.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const SECRET = ['d6885', 'draft', 'fixture', 'only', 'key'].join('-'); // A fixture key; never a service credential.
const HQ = 1, OWNER = 2;
after(() => removeMigratedDatabases());

function world() {
  const db: any = migratedDatabase(); db.exec('PRAGMA foreign_keys = OFF');
  const user = db.prepare('INSERT INTO users (id, uid, name, email, role, is_active, email_verified) VALUES (?, ?, ?, ?, ?, 1, 1)');
  user.run(HQ, 'u-1', 'Hq', 'hq@example.test', 'admin'); user.run(OWNER, 'u-2', 'Owner', 'owner@example.test', 'partner');
  for (const [id, uid] of [[40, 'case-a'], [41, 'case-b']]) db.prepare("INSERT INTO dd_cases (id, uid, subject_type, subject_id, subject_label, owner_user_id) VALUES (?, ?, 'project', 7, 'Roomco', ?)").run(id, uid, OWNER);
  const draft = db.prepare("INSERT INTO ai_rail_proposals (uid, user_id, rail_page, rail_option, record_ref, kind, payload_json, status) VALUES (?, ?, 'Due diligence', ?, ?, 'proposal', ?, ?)");
  const words = JSON.stringify({ text: 'Please share the statements.', citations: [{ source: 'item:21' }] });
  draft.run('d-open', OWNER, 'dd:request_drafts', 'dd_case:case-a', words, 'proposed');
  draft.run('d-gone', OWNER, 'dd:request_drafts', 'dd_case:case-a', words, 'discarded');
  draft.run('d-other-case', OWNER, 'dd:request_drafts', 'dd_case:case-b', words, 'proposed');
  draft.run('d-other-kind', OWNER, 'dd:memo_draft', 'dd_case:case-a', words, 'proposed');
  draft.run('d-hq', HQ, 'dd:request_drafts', 'dd_case:case-a', words, 'proposed');
  const env: any = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', TOKENS: memKV(), RATE_LIMITS: memKV(), APP_URL: 'https://axal.vc' };
  const send = async (body: Record<string, unknown>) => {
    db.prepare("INSERT OR IGNORE INTO user_sessions (user_id, jti, factor, created_at, last_step_up_at) VALUES (?, 'j', 'totp', datetime('now'), datetime('now'))").run(OWNER);
    const token = await new SignJWT({ user_id: OWNER, jti: 'j' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const res = await worker.fetch(new Request('https://unit.test/api/dd/cases/case-a/requests', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Bank statements', details: 'Please share the statements.', ...body }) }), env, { waitUntil() {}, passThroughOnException() {} } as any);
    return { status: res.status, body: await res.json() as any };
  };
  const requests = () => db.prepare('SELECT case_id, title, details, created_by_user_id AS by FROM dd_requests ORDER BY id').all().map((r: any) => ({ ...r }));
  const draftRow = (uid: string) => ({ ...db.prepare('SELECT status, decided_payload_json AS kept, decided_by_user_id AS by FROM ai_rail_proposals WHERE uid = ?').get(uid) });
  return { db, send, requests, draftRow };
}
const ONE = { case_id: 40, title: 'Bank statements', details: 'Please share the statements.', by: OWNER };

test('one draft is one request: the second send of it, together or later, writes nothing', async () => {
  const w = world();
  try {
    const both = await Promise.all([w.send({ draft_uid: 'd-open' }), w.send({ draft_uid: 'd-open' })]);
    assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
    const again = await w.send({ draft_uid: 'd-open' });
    assert.deepEqual([again.status, again.body.code], [409, 'not_open']);
    assert.deepEqual(w.requests(), [ONE]);
    assert.deepEqual(w.draftRow('d-open'), { status: 'accepted', kept: null, by: OWNER });
    assert.equal(w.db.prepare("SELECT COUNT(*) AS n FROM dd_audit_log WHERE action = 'request_created'").get().n, 1);
  } finally { w.db.close(); }
});

test('changed words are sent, and kept on the draft as edited', async () => {
  const w = world();
  try {
    assert.equal((await w.send({ draft_uid: 'd-open', details: 'My words.' })).status, 201);
    assert.deepEqual(w.requests(), [{ ...ONE, details: 'My words.' }]);
    const row = w.draftRow('d-open');
    assert.equal(row.status, 'edited');
    assert.deepEqual(JSON.parse(row.kept), { text: 'My words.', citations: [{ source: 'item:21' }] });
  } finally { w.db.close(); }
});

test('a draft that is discarded, another case’s, another kind, someone else’s or unknown sends nothing and stays as it was', async () => {
  const w = world();
  try {
    for (const uid of ['d-gone', 'd-other-case', 'd-other-kind', 'd-hq', 'd-none', '']) {
      const before = w.db.prepare('SELECT uid, status FROM ai_rail_proposals ORDER BY id').all();
      assert.deepEqual([(await w.send({ draft_uid: uid })).status, w.requests()], [409, []], uid);
      assert.deepEqual(w.db.prepare('SELECT uid, status FROM ai_rail_proposals ORDER BY id').all(), before, uid);
    }
    // A request written by hand names no draft and is sent as before.
    assert.equal((await w.send({})).status, 201);
    assert.deepEqual([w.requests(), w.draftRow('d-open').status], [[ONE], 'proposed']);
  } finally { w.db.close(); }
});
