/**
 * D9280 (#9280) — `GET /api/founder/validate/sessions/conversations`: the caller's own chat recordings in one
 * venture, which the Eadwyn chat draws as cards and recovers after a reload, and the month's allowance.
 *
 *   - newest first, conversations only: a customer interview's session is never listed, nor a draft never started;
 *     one the notetaker is joining is;
 *   - the caller's own: another founder's venture answers 404, and another writer's recording is not listed;
 *   - ten at a time (part 2): `more` says older ones wait, and `before` reads them without a gap or a repeat;
 *   - the allowance is the count the cap refuses on, with no limit for a member the cap does not apply to.
 *
 * Every name and id is synthetic.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/conversation_list_9280.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { d1Over } from './_d1_sqlite.mjs';
import { freshSchema } from './_schema_once.mjs';
import sessions from '../src/routes/founder_validate_sessions.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { FREE_TIER_LIMITS, conversationAllowance, conversationCapRefusal } from '../src/middleware/requireTier.ts';

const JWT_SECRET = 'd9280-fixture-only-signing-secret-0123456789';
const FOUNDER = 2, OUTSIDER = 3, ADMIN = 4, PROJECT = 10;

function world() {
  const db = freshSchema();
  db.exec(`INSERT INTO founders (id, name, email) VALUES (100, 'Founder One', 'founder.one@example.test'), (300, 'Founder Two', 'founder.two@example.test');
    INSERT INTO users (id, email, name, role, founder_id) VALUES
      (${FOUNDER}, 'founder.one@example.test', 'Founder One', 'founder', 100),
      (${OUTSIDER}, 'founder.two@example.test', 'Founder Two', 'founder', 300),
      (${ADMIN}, 'admin@example.test', 'Admin One', 'admin', NULL);
    INSERT INTO projects (id, name, founder_id) VALUES (${PROJECT}, 'Synthetic Venture', 100);`);
  const env = { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development', FILES: { async put() {}, async get() { return null; }, async delete() {} } } as any;
  return { db, env };
}
const app = new Hono();
app.route('/api/founder/validate', sessions as any);
app.onError((err: any, c) => {
  const st = AUTH_ERROR_STATUSES[err?.message ?? ''];
  if (st) return c.json({ detail: err.message }, st);
  throw err;
});
async function call(env: any, user: number, method: string, path: string, body?: unknown) {
  const tok = await new SignJWT({ user_id: user, role: user === ADMIN ? 'admin' : 'founder' }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const res = await app.fetch(new Request(`http://x/api/founder/validate${path}`, {
    method, headers: { Authorization: `Bearer ${tok}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  }), env);
  return { status: res.status, body: await res.json().catch(() => null) as any };
}
const open = (w: any, title: string, extra: Record<string, unknown> = {}) => call(w.env, FOUNDER, 'POST', '/sessions', {
  project_id: PROJECT, kind: 'conversation', title, purpose: 'team_meeting', channel: 'in_person', live_model: null,
  consent: { status: 'given', method: 'pre_agreed' }, client_key: title.replace(/\W/g, ''), ...extra,
});
const list = (w: any, user = FOUNDER, q = `?project_id=${PROJECT}`) => call(w.env, user, 'GET', `/sessions/conversations${q}`);
const titles = (r: any) => r.body.items.map((i: any) => i.session.conversation_title);

test('lists the caller\'s conversations newest first, never an interview or a draft; one the notetaker is joining is listed', async () => {
  const w = world();
  for (const t of ['First sync', 'Second sync', 'Joining', 'Never started']) assert.equal((await open(w, t)).status, 201, t);
  assert.equal((await open(w, 'x', { kind: 'interview', title: undefined, purpose: undefined, interviewee: { name: 'Synthetic Customer' } })).status, 201);
  w.db.exec("UPDATE interview_sessions SET status = 'transcribed', processing_stage = 'done' WHERE COALESCE(conversation_title, '') NOT IN ('Joining', 'Never started')");
  w.db.exec("UPDATE interview_sessions SET submitted_via = 'meeting_bot' WHERE conversation_title = 'Joining'");
  const r = await list(w);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(titles(r), ['Joining', 'Second sync', 'First sync']);
  assert.equal(r.body.items[1].processing.stage, 'done');
});

test('another founder is answered 404, another writer of the venture is listed nobody else\'s recording, and a project is needed', async () => {
  const w = world();
  await open(w, 'Private notes');
  w.db.exec("UPDATE interview_sessions SET status = 'transcribed'");
  assert.equal((await list(w, OUTSIDER)).status, 404);
  const admin = await list(w, ADMIN);
  assert.equal(admin.status, 200, JSON.stringify(admin.body));
  assert.deepEqual(admin.body.items, []);
  assert.deepEqual(titles(await list(w)), ['Private notes']);
  for (const q of ['', '?project_id=0', '?project_id=x']) assert.equal((await list(w, FOUNDER, q)).status, 400, q);
});

test('ten at a time: the older page starts after the last one shown, and the last page says no more', async () => {
  const w = world();
  await open(w, 'S1');
  const cols = (w.db.prepare("SELECT name FROM pragma_table_info('interview_sessions')").all() as any[]).map((c) => c.name).filter((c) => !['id', 'uid', 'client_key', 'conversation_title'].includes(c));
  const has = (w.db.prepare("SELECT name FROM pragma_table_info('interview_sessions') WHERE name = 'uid'").all() as any[]).length > 0;
  for (let i = 2; i <= 21; i += 1) {
    w.db.exec(`INSERT INTO interview_sessions (${has ? 'uid, ' : ''}client_key, conversation_title, ${cols.join(', ')}) SELECT ${has ? `'u${i}', ` : ''}'k${i}', 'S${i}', ${cols.join(', ')} FROM interview_sessions WHERE conversation_title = 'S1'`);
  }
  w.db.exec("UPDATE interview_sessions SET status = 'transcribed'");
  const seen: string[] = []; const more: boolean[] = [];
  let q = `?project_id=${PROJECT}`;
  for (let page = 0; page < 3; page += 1) {
    const r = await list(w, FOUNDER, q);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    seen.push(...titles(r)); more.push(r.body.more);
    q = `?project_id=${PROJECT}&before=${r.body.items.at(-1).session.id}`;
  }
  assert.deepEqual(seen, Array.from({ length: 21 }, (_, i) => `S${21 - i}`));
  assert.deepEqual(more, [true, true, false]);
  w.db.exec("DELETE FROM interview_sessions WHERE conversation_title = 'S1'");
  const second = await list(w, FOUNDER, `?project_id=${PROJECT}&before=${(await list(w)).body.items.at(-1).session.id}`);
  assert.deepEqual([second.body.items.length, second.body.more], [10, false], 'exactly ten left is the last page');
  for (const b of ['0', '-1', 'x', '1.5', '']) assert.equal((await list(w, FOUNDER, `?project_id=${PROJECT}&before=${b}`)).status, 400, b);
});

test('the allowance is the count the cap refuses on, and a member it does not cover has no limit', async () => {
  const w = world();
  await open(w, 'Only one');
  assert.deepEqual((await list(w)).body.allowance, { used: 1, limit: FREE_TIER_LIMITS.conversationRecordings });
  for (let i = 1; i < FREE_TIER_LIMITS.conversationRecordings; i += 1) {
    assert.equal(await conversationCapRefusal(w.env, FOUNDER, PROJECT), null);
    w.db.prepare("INSERT INTO discovery_interviews (project_id, interviewee_name, kind) VALUES (?, 'n', 'conversation')").run(PROJECT);
  }
  assert.equal((await conversationAllowance(w.env, FOUNDER, PROJECT)).used, FREE_TIER_LIMITS.conversationRecordings);
  assert.ok(await conversationCapRefusal(w.env, FOUNDER, PROJECT), 'at the limit the cap refuses');
  assert.equal((await conversationAllowance(w.env, ADMIN, PROJECT)).limit, null);
  assert.equal(await conversationCapRefusal(w.env, ADMIN, PROJECT), null);
});
