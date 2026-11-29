/**
 * D9285 (#9285) — every Studio interview answer writes into the open company or project, never the most recently
 * updated one, and never into a placeholder.
 *
 * Real SQLite (the full schema), the real `/api/advisor` router, a stubbed guard that answers "safe", made-up data.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/advisor_answer_space_9285.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import advisor from '../src/routes/advisor.ts';
import { hardDeleteProject } from '../src/services/projectTrash.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { withGuard } from './_guard_stub.mjs';
import { loadSchema } from './_schema_once.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-d9285-advisor-space-0123456789';
const FOUNDER = 1;   // owns projects 11 (older) and 12 (newer), and company 50's project 13
const COFOUNDER = 2; // accepted co-founder on project 11
const ADMIN = 3;
const QID = 'founder.project.pitch';
const PITCH = 'Synthetic pitch: invoices that reconcile themselves';

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  loadSchema(db);
  db.exec(`
    INSERT INTO founders (id, name, email) VALUES (10, 'Founder A', 'fa@example.test'), (30, 'Founder C', 'fc@example.test');
    INSERT INTO users (id, email, name, role, founder_id) VALUES
      (${FOUNDER}, 'founder@example.test', 'Fay Founder', 'founder', 10),
      (${COFOUNDER}, 'cofounder@example.test', 'Cal Cofounder', 'founder', NULL),
      (${ADMIN}, 'admin@example.test', 'Ada Admin', 'admin', NULL);
    INSERT INTO company_profiles (id, uid, company_name) VALUES (50, 'co-50', 'Synthetic Holdings');
    INSERT INTO user_company_links (uid, user_id, company_id) VALUES ('l-1', ${FOUNDER}, 50), ('l-3', ${ADMIN}, 50);
    INSERT INTO projects (id, name, founder_id, company_id, status, created_at, updated_at) VALUES
      (11, 'Older venture', 10, NULL, 'active', '2026-01-01 09:00:00', '2026-01-01 09:00:00'),
      (12, 'Newer venture', 10, NULL, 'active', '2026-11-01 09:00:00', '2026-11-01 09:00:00'),
      (13, 'Holdings venture', 10, 50, 'active', '2026-06-01 09:00:00', '2026-06-01 09:00:00'),
      (14, 'A colleague''s venture', 30, 50, 'active', '2026-06-02 09:00:00', '2026-06-02 09:00:00');
    INSERT INTO ai_topup_accounts (user_id, balance_microusd) VALUES (${FOUNDER}, 5000000), (${COFOUNDER}, 5000000), (${ADMIN}, 5000000);`);
  return db;
}

function memberOf(db: any, projectId: number, userId: number) {
  db.prepare(`INSERT INTO project_members (project_id, user_id, role, status) VALUES (?, ?, 'cofounder', 'accepted')`).run(projectId, userId);
}

async function call(db: any, userId: number, role: string, path: string, body: unknown) {
  const AI = withGuard({ run: async () => ({ response: 'unused' }) });
  const app = new Hono<any>();
  app.route('/api/advisor', advisor);
  const token = await new SignJWT({ user_id: userId, role }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const res = await app.fetch(new Request(`http://t/api/advisor${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }), { JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db), AI } as any, { waitUntil() {}, passThroughOnException() {} } as any);
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* SSE or empty */ }
  return { status: res.status, text, json };
}

async function start(db: any, userId: number, role: string) {
  const r = await call(db, userId, role, '/start', {});
  assert.equal(r.status, 200, r.text);
  return r.json.conversation_id as string;
}

const pitchOf = (db: any, id: number) => (db.prepare('SELECT description FROM projects WHERE id = ?').get(id) as any)?.description ?? null;
const projectCount = (db: any) => Number((db.prepare('SELECT COUNT(*) AS n FROM projects').get() as any).n);
const answerRow = (db: any, qid: string) => db.prepare('SELECT saved_status, saved_to_id FROM advisor_answers WHERE question_id = ?').get(qid) as any;
const convSpace = (db: any, uid: string) => ({ ...(db.prepare('SELECT scope_kind, company_id, project_id FROM advisor_conversations WHERE uid = ?').get(uid) as any) });

test('D9285: a founder with two projects answers in the older one, and the write lands there', async () => {
  const db = fixture();
  try {
    const conv = await start(db, FOUNDER, 'founder');
    const r = await call(db, FOUNDER, 'founder', '/answer', { conversation_id: conv, question_id: QID, value: PITCH, space: { scope: 'project', id: 11 } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.status, 'saved');
    assert.equal(pitchOf(db, 11), PITCH, 'the open (older) project holds the answer');
    assert.equal(pitchOf(db, 12), null, 'the most recently updated project is untouched');
    assert.deepEqual(r.json.project, { id: 11, name: 'Older venture' }, 'the receipt names the project written to');
    assert.deepEqual(r.json.space, { scope: 'project', id: 11, name: 'Older venture' });
    assert.deepEqual(convSpace(db, conv), { scope_kind: 'project', company_id: null, project_id: 11 }, 'the conversation records its space');
    assert.equal(answerRow(db, QID).saved_to_id, '11');
    // Nothing open now: `space: null` is not the recorded project, so a project-level answer is refused.
    const none = await call(db, FOUNDER, 'founder', '/answer', { conversation_id: conv, question_id: QID, value: 'Second pitch', space: null });
    assert.equal(none.status, 409, none.text);
    assert.equal(none.json.error, 'space_required');
    assert.equal(pitchOf(db, 11), PITCH);
  } finally { db.close(); }
});

test('D9285: a company space asks Choose project and writes nothing until one is chosen', async () => {
  const db = fixture();
  try {
    const conv = await start(db, FOUNDER, 'founder');
    const r = await call(db, FOUNDER, 'founder', '/answer', { conversation_id: conv, question_id: QID, value: PITCH, space: { scope: 'company', id: 50 } });
    assert.equal(r.status, 409, r.text);
    assert.equal(r.json.status, 'needs_project');
    assert.equal(r.json.error, 'choose_project');
    assert.match(r.json.message, /^Choose project:/);
    assert.deepEqual(r.json.projects, [{ id: 13, name: 'Holdings venture' }], 'only the company\'s own projects the member may edit are offered');
    assert.equal(r.json.next_question?.id, QID, 'the same question stays pending');
    for (const id of [11, 12, 13, 14]) assert.equal(pitchOf(db, id), null, `project ${id} untouched`);
    assert.equal(answerRow(db, QID), undefined, 'the answer is not recorded as answered');

    const chosen = await call(db, FOUNDER, 'founder', '/answer', { conversation_id: conv, question_id: QID, value: PITCH, space: { scope: 'project', id: 13 } });
    assert.equal(chosen.status, 200, chosen.text);
    assert.equal(pitchOf(db, 13), PITCH);
    assert.deepEqual(chosen.json.project, { id: 13, name: 'Holdings venture' });
  } finally { db.close(); }
});

test('D9285: access lost between question and answer writes nothing', async () => {
  const db = fixture();
  try {
    memberOf(db, 11, COFOUNDER);
    const conv = await start(db, COFOUNDER, 'founder');
    // The first answer records the space; the next question is asked in it.
    const first = await call(db, COFOUNDER, 'founder', '/answer', { conversation_id: conv, question_id: 'founder.project.name', value: 'Renamed venture', space: { scope: 'project', id: 11 } });
    assert.equal(first.status, 200, first.text);
    assert.equal(convSpace(db, conv).project_id, 11);
    db.prepare('DELETE FROM project_members WHERE project_id = 11 AND user_id = ?').run(COFOUNDER);
    const before = Number((db.prepare('SELECT COUNT(*) AS n FROM advisor_messages').get() as any).n);

    // Without a space in the body, the conversation's recorded space is re-checked and refused.
    const lost = await call(db, COFOUNDER, 'founder', '/answer', { conversation_id: conv, question_id: QID, value: PITCH });
    assert.equal(lost.status, 403, lost.text);
    assert.equal(lost.json.error, 'space_access_lost');
    // Naming the space again is refused the same way.
    const named = await call(db, COFOUNDER, 'founder', '/answer', { conversation_id: conv, question_id: QID, value: PITCH, space: { scope: 'project', id: 11 } });
    assert.equal(named.status, 403, named.text);
    assert.equal(named.json.error, 'space_access_lost');
    // A malformed claim.
    const bad = await call(db, COFOUNDER, 'founder', '/answer', { conversation_id: conv, question_id: QID, value: PITCH, space: { scope: 'team', id: 11 } });
    assert.equal(bad.status, 400, bad.text);
    assert.equal(bad.json.error, 'space_invalid');
    // A space the member was never in.
    const other = await call(db, COFOUNDER, 'founder', '/answer', { conversation_id: conv, question_id: QID, value: PITCH, space: { scope: 'project', id: 12 } });
    assert.equal(other.status, 403, other.text);
    assert.equal(other.json.error, 'space_not_member');

    assert.equal(pitchOf(db, 11), null, 'nothing was written to the project');
    assert.equal(pitchOf(db, 12), null);
    assert.equal(answerRow(db, QID), undefined);
    assert.equal(Number((db.prepare('SELECT COUNT(*) AS n FROM advisor_messages').get() as any).n), before, 'nothing was recorded');
  } finally { db.close(); }
});

test('D9285: no placeholder project is created from an answer', async () => {
  const db = fixture();
  try {
    db.exec(`INSERT INTO founders (id, name, email) VALUES (20, 'Founder B', 'fb@example.test');
      INSERT INTO users (id, email, name, role, founder_id) VALUES (4, 'new@example.test', 'Neo New', 'founder', 20);
      INSERT INTO ai_topup_accounts (user_id, balance_microusd) VALUES (4, 5000000);`);
    const conv = await start(db, 4, 'founder');
    const n = projectCount(db);
    const r = await call(db, 4, 'founder', '/answer', { conversation_id: conv, question_id: QID, value: PITCH, space: null });
    assert.equal(r.status, 409, r.text);
    assert.equal(r.json.status, 'needs_project');
    assert.equal(r.json.error, 'space_required');
    assert.deepEqual(r.json.projects, []);
    assert.equal(projectCount(db), n, 'no project was created');
    assert.equal(Number((db.prepare(`SELECT COUNT(*) AS n FROM projects WHERE name = '(unnamed project)'`).get() as any).n), 0);
    // A project the member may not edit (another founder's) is not a way in either.
    const theirs = await call(db, 4, 'founder', '/answer', { conversation_id: conv, question_id: QID, value: PITCH, space: { scope: 'project', id: 11 } });
    assert.equal(theirs.status, 403, theirs.text);
    assert.equal(projectCount(db), n);
    assert.equal(pitchOf(db, 11), null);
    // An advisor seat reads the project but may not edit it: nothing is written.
    db.prepare(`INSERT INTO project_members (project_id, user_id, role, status) VALUES (11, 4, 'advisor', 'accepted')`).run();
    const seat = await call(db, 4, 'founder', '/answer', { conversation_id: conv, question_id: QID, value: PITCH, space: { scope: 'project', id: 11 } });
    assert.equal(seat.status, 409, seat.text);
    assert.equal(seat.json.error, 'project_not_writable');
    assert.equal(pitchOf(db, 11), null);
    assert.equal(projectCount(db), n);
  } finally { db.close(); }
});

test('D9285: a personal-preference answer stays on the member, in a project or a company space', async () => {
  const db = fixture();
  try {
    const conv = await start(db, ADMIN, 'admin');
    const before = db.prepare('SELECT id, updated_at, advisor_extras_json FROM projects ORDER BY id').all().map((r) => ({ ...r }));
    for (const space of [{ scope: 'company', id: 50 }, { scope: 'project', id: 13 }]) {
      const r = await call(db, ADMIN, 'admin', '/answer', { conversation_id: conv, question_id: 'admin.preferences.digest_freq', value: 'Weekly', space });
      assert.equal(r.status, 200, r.text);
      assert.equal(r.json.status, 'saved');
      assert.equal(r.json.saved_to?.table, 'user_settings');
      assert.equal(r.json.saved_to?.id, ADMIN);
      assert.equal(r.json.project, null, 'no project on the receipt');
    }
    const row = db.prepare('SELECT user_id, digest_frequency FROM user_settings').all().map((r) => ({ ...r }));
    assert.deepEqual(row, [{ user_id: ADMIN, digest_frequency: 'Weekly' }]);
    assert.deepEqual(db.prepare('SELECT id, updated_at, advisor_extras_json FROM projects ORDER BY id').all().map((r) => ({ ...r })), before, 'no project changed');
  } finally { db.close(); }
});

test('D9285: a hard-deleted venture keeps the member\'s interview and clears its space', async () => {
  const db = fixture();
  try {
    const conv = await start(db, FOUNDER, 'founder');
    const r = await call(db, FOUNDER, 'founder', '/answer', { conversation_id: conv, question_id: QID, value: PITCH, space: { scope: 'project', id: 12 } });
    assert.equal(r.status, 200, r.text);
    const messages = Number((db.prepare('SELECT COUNT(*) AS n FROM advisor_messages').get() as any).n);
    await hardDeleteProject({ DB: d1Over(db), ENVIRONMENT: 'development' } as any, 12);
    assert.equal(db.prepare('SELECT id FROM projects WHERE id = 12').get(), undefined, 'the venture is gone');
    assert.deepEqual(convSpace(db, conv), { scope_kind: null, company_id: null, project_id: null }, 'the interview is kept with no space');
    assert.equal(Number((db.prepare('SELECT COUNT(*) AS n FROM advisor_messages').get() as any).n), messages, 'its history is kept');
    // Its next answer asks for a project rather than naming the gone one.
    const next = await call(db, FOUNDER, 'founder', '/answer', { conversation_id: conv, question_id: QID, value: 'After the delete' });
    assert.equal(next.status, 409, next.text);
    assert.equal(next.json.error, 'space_required');
  } finally { db.close(); }
});
