/** A stored diligence draft follows the reader's access to the case. Real routes on canonical SQLite; synthetic data. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { ddRailRunRoutes } from '../src/routes/dd_rail_run.ts';
import proposals from '../src/routes/ai_rail_proposals.ts';
import { proposeRail } from '../src/services/railProposals.ts';

const secret = crypto.randomUUID();
const CANARY = 'CASE-EVIDENCE-CANARY';
async function world() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS); loadSchema(db);
  for (const [id, role] of [[1, 'admin'], [2, 'partner'], [3, 'partner'], [4, 'partner'], [5, 'advisor'], [7, 'founder'], [8, 'founder']] as const)
    db.prepare('INSERT INTO users(id,email,name,role,is_active) VALUES(?,?,?,?,1)').run(id, `synthetic${id}@example.test`, `Synthetic ${id}`, role);
  db.exec(`INSERT INTO founders(id,name,email) VALUES(1,'F1','synthetic7@example.test'),(2,'F2','synthetic8@example.test');
    UPDATE users SET founder_id=1 WHERE id=7; UPDATE users SET founder_id=2 WHERE id=8;
    INSERT INTO projects(id,uid,name,founder_id) VALUES(10,'own-project','Own venture',1);
    INSERT INTO dd_cases(id,uid,subject_type,subject_id,subject_label,owner_user_id,lead_user_id,status) VALUES(1,'own-case','project',10,'Synthetic Venture',3,2,'in_review');
    INSERT INTO dd_sections(id,case_id,section_key,title,status,blocking) VALUES(1,1,'corporate_legal','Legal','in_review',1),(2,1,'market','Market','pending',0);
    INSERT INTO dd_checklist_items(id,case_id,section_id,item_key,title,status) VALUES(1,1,1,'corporate_legal.ip','Own item','flag');
    INSERT INTO dd_reviewers(case_id,section_id,user_id,role) VALUES(1,1,4,'reviewer'),(1,1,5,'observer');`);
  const env: any = { DB: d1Over(db), JWT_SECRET: secret, ENVIRONMENT: 'development' };
  const app = new Hono<any>();
  app.route('/run', ddRailRunRoutes({ quote: async () => ({ ok: true, model: 'm', hold_microusd: 1 }), run: async () => ({ ok: true, usage: { model: 'm' },
    output: JSON.stringify({ drafts: [{ text: `${CANARY}.`, sources: ['item:1'] }] }) }) } as any));
  app.route('/p', proposals);
  const call = async (who: number, path: string, body?: unknown) => {
    const token = await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(secret));
    const res = await app.request(path, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }, env);
    return { status: res.status, text: await res.text() };
  };
  const list = async (who: number) => (await call(who, '/p?page=Due%20diligence')).text;
  const put = (userId: number, option: string, payload: Record<string, unknown> = {}) =>
    proposeRail(env, { userId, page: 'Due diligence', option, record: 'dd_case:own-case', kind: 'proposal', payload: { text: CANARY, ...payload } });
  const kept = () => (db.prepare("SELECT count(*) n FROM ai_rail_proposals WHERE status='proposed'").get() as any).n;
  return { db, env, call, list, put, kept };
}

test('a reviewer reads and keeps their section drafts, then loses both with the assignment; the refusal carries no text', async () => {
  const w = await world();
  for (const option of ['dd:summary', 'dd:section_summary']) assert.match((await w.call(4, '/run/run', { page: 'Due diligence', option, case_uid: 'own-case', section_id: 1 })).text, new RegExp('event: done'));
  const before = JSON.parse(await w.list(4)).proposals;
  assert.equal(before.length, 2);
  assert.ok(before.every((p: any) => p.payload.section_id === 1), 'both drafts name their section');
  assert.equal((await w.call(4, `/p/${before[0].uid}/decide`, { decision: 'accept' })).status, 200);
  w.db.exec('DELETE FROM dd_reviewers WHERE user_id = 4');
  assert.equal(await w.list(4), '{"proposals":[]}');
  for (const body of [{ decision: 'accept' }, { decision: 'discard' }, { decision: 'edit', payload: { text: 'x' } }]) {
    const r = await w.call(4, `/p/${before[1].uid}/decide`, body);
    assert.equal(r.status, 409); assert.doesNotMatch(r.text, /CANARY/);
  }
  assert.equal(w.kept(), 1, 'nothing was decided');
  w.db.exec("INSERT INTO dd_reviewers(case_id,section_id,user_id,role) VALUES(1,2,4,'reviewer')");
  assert.equal(await w.list(4), '{"proposals":[]}', 'another section of the case does not bring them back');
});

test('a replaced lead loses the memo and the whole-case drafts, also as a reviewer of one section', async () => {
  const w = await world();
  await w.put(2, 'dd:memo_draft', { section_id: 1 }); await w.put(2, 'dd:request_drafts', { section_id: 1 }); await w.put(2, 'dd:summary');
  assert.equal(JSON.parse(await w.list(2)).proposals.length, 3);
  w.db.exec("UPDATE dd_cases SET lead_user_id = 3; INSERT INTO dd_reviewers(case_id,section_id,user_id,role) VALUES(1,1,2,'reviewer')");
  assert.equal(await w.list(2), '{"proposals":[]}');
});

test('a reviewer made an observer keeps a summary and loses a section draft', async () => {
  const w = await world();
  await w.put(4, 'dd:summary', { section_id: 1 }); await w.put(4, 'dd:section_summary', { section_id: 1 });
  w.db.exec("UPDATE dd_reviewers SET role = 'observer' WHERE user_id = 4");
  assert.deepEqual(JSON.parse(await w.list(4)).proposals.map((p: any) => p.rail_option), ['dd:summary']);
});

test('a founder who no longer owns the venture loses the answers drafted from its data room', async () => {
  const w = await world();
  await w.put(7, 'dd:answer_from_room', { request_id: 1 });
  assert.equal(JSON.parse(await w.list(7)).proposals.length, 1);
  w.db.exec('UPDATE projects SET founder_id = 2 WHERE id = 10');
  assert.equal(await w.list(7), '{"proposals":[]}');
});

test('a deleted case shows nothing, and other pages are untouched', async () => {
  const w = await world();
  await w.put(2, 'dd:summary');
  await proposeRail(w.env, { userId: 2, page: 'Help', option: 'draft:publication-summary', kind: 'draft', payload: { text: 'kept' } });
  w.db.exec("PRAGMA foreign_keys = OFF; DELETE FROM dd_cases");
  assert.equal(await w.list(2), '{"proposals":[]}');
  assert.match((await w.call(2, '/p?option=draft:publication-summary')).text, /kept/);
});
