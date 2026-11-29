/**
 * D9279 (#9279) — a conversation recorded from Eadwyn: a team meeting,
 * founder notes or a call, kept on a `discovery_interviews` row of kind
 * 'conversation' (way A on #9279) so the recording pipeline is reused and no
 * customer interview is created. Full schema; every person, project and line
 * is invented.
 *
 * What the issue asks the tests to prove:
 *   · a conversation session opens without an interviewee and creates no customer interview;
 *   · the allowance follows decision 1: its own 10 a month, never the interview cap;
 *   · no consent means nothing is written;
 *   · placements stay pending until accepted.
 * Plus: Customer research and Validate's readers never list or count a
 * conversation row, and the open answer carries the review link and the
 * Eadwyn thread it was started from.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/conversation_sessions_d9279.test.ts
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';
import sessionsRouter from '../src/routes/founder_validate_sessions.ts';
import structure, { storePlacements } from '../src/routes/founder_validate_structure.ts';
import { parsePlacements } from '../src/services/interviewStructuring.ts';
import { FREE_TIER_LIMITS, conversationAllowanceRefusal, interviewCapRefusal } from '../src/middleware/requireTier.ts';
import { indexCountsOf } from '../src/services/validateFocus.ts';
import { loadInterviews } from '../src/services/cycleValidate.ts';
import { getPainGroupsView } from '../src/services/painGroups.ts';

const realFetch = globalThis.fetch;
globalThis.fetch = async () => { throw new Error('Network disabled in D9279 fixtures'); };
after(() => { globalThis.fetch = realFetch; });

const secret = 'synthetic-d9279-only-'.repeat(3);
const ddl = (() => {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  loadSchema(db);
  const sql = (db.prepare("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END").all() as any[]).map((r) => r.sql).join(';\n');
  db.close();
  return sql;
})();

// 1 the venture's founder (free plan), 2 another founder.
const ROLES: Record<number, string> = { 1: 'founder', 2: 'founder' };
const P = 10;

function fixture() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  db.exec(ddl);
  db.exec(`INSERT INTO users(id,email,name,role,founder_id,is_active) VALUES
      (1,'f@example.test','Synthetic Founder','founder',20,1),(2,'o@example.test','Other Founder','founder',30,1);
    INSERT INTO projects(id,name,founder_id,status,stage,lifecycle_stage) VALUES (${P},'Project Atlas',20,'spinout','seed','build'),(12,'Other venture',30,'spinout','seed','build');
    INSERT INTO eadwyn_conversations(uid,user_id,workspace,scope_kind,project_id) VALUES
      ('t-atlas',1,'project:${P}','project',${P}),('t-elsewhere',1,'project:12','project',12),('t-theirs',2,'project:${P}','project',${P});`);
  const stored: string[] = [];
  const env: any = { DB: d1Over(db), JWT_SECRET: secret, ENVIRONMENT: 'development', FILES: { put: async (k: string) => { stored.push(k); } } };
  const app = new Hono().route('/v', sessionsRouter as any).route('/v', structure as any);
  const call = async (who: number, method: string, path: string, body?: unknown) => {
    const tok = await new SignJWT({ user_id: who, role: ROLES[who] }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
      .sign(new TextEncoder().encode(secret));
    const res = await app.request(path, {
      method, headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}),
    }, env).catch((e) => { if (e instanceof Response) return e; throw e; });
    return { status: res.status, body: await res.json().catch(() => null) as any };
  };
  const count = (sql: string) => Number((db.prepare(sql).get() as any).n);
  return { db, env, call, count, stored };
}

const conversation = (over: Record<string, unknown> = {}) => ({
  project_id: P, kind: 'conversation', title: 'Weekly team meeting', purpose: 'team_meeting', channel: 'in_person',
  live_model: null, consent: { status: 'given', method: 'verbal' }, ...over,
});
const customer = (name: string) => ({
  project_id: P, channel: 'in_person', live_model: null, interviewee: { name }, consent: { status: 'given', method: 'verbal' },
});
const seedCustomers = (db: DatabaseSync, n: number) => {
  for (let i = 0; i < n; i++) db.prepare("INSERT INTO discovery_interviews(project_id, interviewee_name) VALUES (?, ?)").run(P, `[Person ${i}]`);
};

test('a conversation opens with a project, a title and a purpose, and creates no customer interview', async () => {
  const { db, call, count } = fixture();
  const r = await call(1, 'POST', '/v/sessions', conversation({ thread_uid: 't-atlas' }));
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.kind, 'conversation');
  assert.equal(r.body.review_path, `/validate/session/${r.body.session.id}`);
  assert.deepEqual(r.body.conversation, { title: 'Weekly team meeting', purpose: 'team_meeting', thread_uid: 't-atlas' });
  const row = db.prepare('SELECT kind, interviewee_name, conversation_purpose, origin_thread_uid, project_id FROM discovery_interviews WHERE id = ?')
    .get(r.body.session.interview_id) as any;
  assert.deepEqual({ ...row }, { kind: 'conversation', interviewee_name: 'Weekly team meeting', conversation_purpose: 'team_meeting', origin_thread_uid: 't-atlas', project_id: P });
  assert.equal(count("SELECT COUNT(*) AS n FROM discovery_interviews WHERE kind = 'customer'"), 0, 'a conversation created a customer interview');
  assert.equal(r.body.session.consent_status, 'given');
  // Without a thread it still opens; its thread is null.
  const bare = await call(1, 'POST', '/v/sessions', conversation({ title: 'Founder notes', purpose: 'founder_notes', client_key: 'k-bare' }));
  assert.equal(bare.status, 201);
  assert.equal(bare.body.conversation.thread_uid, null);
  // A customer session answers its kind too, with no conversation block.
  const cust = await call(1, 'POST', '/v/sessions', customer('[Person A]'));
  assert.equal(cust.status, 201);
  assert.equal(cust.body.kind, 'customer');
  assert.equal(cust.body.conversation, null);
});

test('a conversation refuses an interviewee, a missing title or purpose, a text channel and a thread outside its space, writing nothing', async () => {
  const { call, count } = fixture();
  const cases: Array<[Record<string, unknown>, number, string]> = [
    [{ interviewee: { name: '[Person A]' } }, 400, 'conversation_takes_no_interviewee'],
    [{ interview_id: 1 }, 400, 'conversation_takes_no_interviewee'],
    [{ title: '' }, 400, 'title_required'],
    [{ title: 'x'.repeat(121) }, 400, 'title_too_long'],
    [{ purpose: 'interview' }, 400, 'invalid_purpose'],
    [{ purpose: undefined }, 400, 'invalid_purpose'],
    [{ channel: 'text', consent: undefined }, 400, 'conversation_needs_audio_channel'],
    [{ kind: 'webinar' }, 400, 'invalid_kind'],
    [{ thread_uid: 't-elsewhere' }, 404, 'Conversation thread not found'],
    [{ thread_uid: 't-theirs' }, 404, 'Conversation thread not found'],
    [{ thread_uid: 'no-such-thread' }, 404, 'Conversation thread not found'],
  ];
  for (const [over, status, detail] of cases) {
    const r = await call(1, 'POST', '/v/sessions', conversation(over));
    assert.equal(r.status, status, `${JSON.stringify(over)} → ${JSON.stringify(r.body)}`);
    assert.equal(r.body.detail, detail, JSON.stringify(over));
  }
  assert.equal(count('SELECT COUNT(*) AS n FROM discovery_interviews'), 0, 'a refused conversation wrote an interview row');
  assert.equal(count('SELECT COUNT(*) AS n FROM interview_sessions'), 0, 'a refused conversation wrote a session');
  // Another founder cannot open one on this venture.
  assert.equal((await call(2, 'POST', '/v/sessions', conversation())).status, 404);
});

test('no consent means nothing is written: the recorder must confirm that everyone agreed', async () => {
  const { db, call, count, stored } = fixture();
  for (const consent of [undefined, { status: 'not_recorded' }, { status: 'declined' }]) {
    const r = await call(1, 'POST', '/v/sessions', conversation({ consent }));
    assert.equal(r.status, 400, JSON.stringify(consent));
    assert.equal(r.body.detail, 'consent_required');
    assert.match(r.body.message, /everyone in this conversation agreed/);
  }
  // A method is required with the confirmation, as D656 asks of every recording.
  assert.equal((await call(1, 'POST', '/v/sessions', conversation({ consent: { status: 'given' } }))).body.detail, 'consent_method_required');
  assert.equal(count('SELECT COUNT(*) AS n FROM discovery_interviews'), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM interview_sessions'), 0);
  assert.equal(count("SELECT COUNT(*) AS n FROM activity_logs WHERE action = 'interview_session_created'"), 0);

  // A later session on the same conversation needs the confirmation too.
  const opened = await call(1, 'POST', '/v/sessions', conversation());
  assert.equal(opened.status, 201);
  const interviewId = opened.body.session.interview_id;
  const again = await call(1, 'POST', `/v/interviews/${interviewId}/sessions`, { channel: 'in_person', live_model: null, consent: { status: 'not_recorded' } });
  assert.equal(again.status, 400);
  assert.equal(again.body.detail, 'consent_required');
  assert.equal(count('SELECT COUNT(*) AS n FROM interview_sessions'), 1, 'the refused second session was written');
  // A customer interview keeps today's rule: it may open before consent is recorded.
  const cust = await call(1, 'POST', '/v/sessions', { ...customer('[Person B]'), consent: { status: 'not_recorded' } });
  assert.equal(cust.status, 201);
  assert.equal(cust.body.session.consent_status, 'not_recorded');
  // Withdrawn after opening, the recording takes no audio (the existing D656 gate).
  db.prepare("UPDATE interview_sessions SET consent_status = 'declined', status = 'recording' WHERE id = ?").run(opened.body.session.id);
  const chunk = await call(1, 'PUT', `/v/sessions/${opened.body.session.id}/chunks/0`);
  assert.equal(chunk.status, 409);
  assert.equal(chunk.body.error, 'consent_not_recorded');
  assert.deepEqual(stored, [], 'audio was stored without consent');
});

test('decision 1: a conversation has its own allowance of 10 a month and never spends the interview cap', async () => {
  const { db, env, call, count } = fixture();
  assert.equal(FREE_TIER_LIMITS.conversationRecordingsPerMonth, 10);
  // The venture is at the free interview cap: a customer interview is refused, a conversation is not.
  seedCustomers(db, FREE_TIER_LIMITS.discoveryInterviews);
  const capped = await call(1, 'POST', '/v/sessions', customer('[Person over cap]'));
  assert.equal(capped.status, 402);
  assert.equal(capped.body.error, 'tier_required');
  for (let i = 0; i < 10; i++) {
    const r = await call(1, 'POST', '/v/sessions', conversation({ title: `Meeting ${i}`, client_key: `k-${i}` }));
    assert.equal(r.status, 201, `conversation ${i}: ${JSON.stringify(r.body)}`);
  }
  const eleventh = await call(1, 'POST', '/v/sessions', conversation({ title: 'Meeting 11', client_key: 'k-11' }));
  assert.equal(eleventh.status, 402);
  assert.equal(eleventh.body.error, 'conversation_allowance_reached');
  assert.equal(eleventh.body.limit, 10);
  assert.equal(count("SELECT COUNT(*) AS n FROM discovery_interviews WHERE kind = 'conversation'"), 10, 'the refused conversation was written');
  // Last month's conversations are not this month's.
  db.prepare("UPDATE discovery_interviews SET created_at = datetime('now', 'start of month', '-1 day') WHERE kind = 'conversation'").run();
  assert.equal(await conversationAllowanceRefusal(env, 1, P), null);
  // Ten conversations leave the interview cap where the customers put it.
  db.prepare("DELETE FROM discovery_interviews WHERE kind = 'customer' AND id = (SELECT MIN(id) FROM discovery_interviews WHERE kind = 'customer')").run();
  assert.equal(await interviewCapRefusal(env, 1, P), null, 'conversations counted toward the interview cap');
  // A paid founder has no allowance to reach.
  db.prepare("UPDATE users SET subscription_tier = 'growth', subscription_status = 'active' WHERE id = 1").run();
  db.prepare("UPDATE discovery_interviews SET created_at = datetime('now') WHERE kind = 'conversation'").run();
  assert.equal(await conversationAllowanceRefusal(env, 1, P), null);
});

test('Customer research and Validate read customer interviews only, never a conversation row', async () => {
  const { db, env, call } = fixture();
  seedCustomers(db, 2);
  db.prepare(`UPDATE discovery_interviews SET pains_json = '["reconcile by hand"]', stage = 'done' WHERE project_id = ?`).run(P);
  const opened = await call(1, 'POST', '/v/sessions', conversation());
  assert.equal(opened.status, 201);
  // Even with every field an interview reader looks at, the conversation row stays out.
  db.prepare(`UPDATE discovery_interviews SET pains_json = '["only said in the team meeting"]', stage = 'done', quote_consent = 1, icp_fit = 'strong'
               WHERE kind = 'conversation'`).run();
  assert.deepEqual(await indexCountsOf(env, P), { interviews_total: 2, booked: 0 });
  const listed = await loadInterviews({ env, projectId: P, today: '2026-11-29' } as any);
  assert.deepEqual(listed.map((r: any) => r.interviewee_name).sort(), ['[Person 0]', '[Person 1]']);
  const pains = JSON.stringify(await getPainGroupsView(env, P));
  assert.doesNotMatch(pains, /only said in the team meeting/, 'a conversation pain reached the pain map');
  assert.match(pains, /reconcile by hand/);
  // Picked as an interview on the setup call, a conversation is not one.
  const picked = await call(1, 'POST', '/v/sessions', { ...customer('x'), interviewee: undefined, interview_id: opened.body.session.interview_id });
  assert.equal(picked.status, 404);
});

test('a conversation\'s placements are proposals: nothing reaches a module until the founder accepts one', async () => {
  const { db, env, call, count } = fixture();
  const opened = await call(1, 'POST', '/v/sessions', conversation({ purpose: 'call', title: 'Call with a design partner' }));
  assert.equal(opened.status, 201);
  const session = opened.body.session;
  const segments = [
    { start: 0, end: 4000, speaker: 'Me', text: 'Would this be worth paying for?' },
    { start: 4000, end: 9000, speaker: '[Partner]', text: 'If it worked I would pay for it tomorrow.' },
  ];
  const parsed = parsePlacements(JSON.stringify({ placements: [
    { kind: 'demand_signal', payload: { signal: 'would_pay', detail: 'Would pay tomorrow' }, cite: { from: 4000, to: 9000 }, quote: 'If it worked I would pay for it tomorrow.' },
  ] }), segments as any, { hypotheses: [], painGroups: [] } as any);
  assert.equal(parsed.placements.length, 1);
  await storePlacements(env, { projectId: P, sessionId: session.id, interviewId: session.interview_id, runId: 'run-c', userId: 1, model: 'test-model', placements: parsed.placements });
  const proposal = db.prepare('SELECT id, status, kind FROM validate_proposals WHERE session_id = ?').get(session.id) as any;
  assert.equal(proposal.status, 'pending');
  assert.equal(count('SELECT COUNT(*) AS n FROM demand_signals'), 0, 'a proposal was placed before it was accepted');
  const accepted = await call(1, 'POST', `/v/placements/${proposal.id}/accept`);
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  assert.equal((db.prepare('SELECT status FROM validate_proposals WHERE id = ?').get(proposal.id) as any).status, 'accepted');
  assert.equal(count('SELECT COUNT(*) AS n FROM demand_signals'), 1, 'the accepted proposal did not reach its module');
});

test('answer A: pain severity, ICP fit and segment are never proposed from, or accepted onto, a conversation; a customer interview keeps them', async () => {
  const { db, env, call } = fixture();
  const segments = [
    { start: 0, end: 4000, speaker: 'Me', text: 'How painful is reporting for your team?' },
    { start: 4000, end: 9000, speaker: '[Partner]', text: 'Reporting takes us two days a month and we hate it.' },
  ];
  const cite = { from: 4000, to: 9000 }, quote = 'Reporting takes us two days a month and we hate it.';
  const raw = JSON.stringify({ placements: [
    { kind: 'pain_severity', payload: { phrase: 'Monthly reporting', severity: 'real' }, cite, quote },
    { kind: 'icp_fit', payload: { fit: 'strong', reason: 'An operations team that reports monthly.' }, cite, quote },
    { kind: 'segment', payload: { name: 'Operations teams' }, cite, quote },
    { kind: 'demand_signal', payload: { signal: 'need_to_have', detail: 'Two days a month' }, cite, quote },
  ] });
  const parsed = parsePlacements(raw, segments as any, { hypotheses: [], painGroups: [] } as any);
  assert.equal(parsed.placements.length, 4);

  // A conversation's run stores only the kinds that land in their own modules.
  const conv = (await call(1, 'POST', '/v/sessions', conversation({ purpose: 'call', title: 'Call with a design partner' }))).body.session;
  await storePlacements(env, { projectId: P, sessionId: conv.id, interviewId: conv.interview_id, runId: 'run-a', userId: 1, model: 'test-model', placements: parsed.placements });
  const convKinds = (db.prepare('SELECT kind FROM validate_proposals WHERE session_id = ? ORDER BY kind').all(conv.id) as any[]).map((r) => r.kind);
  assert.deepEqual(convKinds, ['demand_signal'], 'a conversation was offered a placement that writes onto a customer interview');

  // One that reached the table some other way is refused at accept and stays pending.
  for (const kind of ['pain_severity', 'icp_fit', 'segment']) {
    const payload = parsed.placements.find((p) => p.kind === kind)!.payload;
    const { lastInsertRowid } = db.prepare(`INSERT INTO validate_proposals (project_id, kind, payload_json, model, task, created_by, surface, fill_class, target_ref, session_id, run_id, cite_from, cite_to)
      VALUES (?, ?, ?, 'test-model', 'structure_interview', 1, 'validate/interview', 'restatement', ?, ?, 'run-x', 4000, 9000)`)
      .run(P, kind, JSON.stringify(payload), `interview:${conv.interview_id}`, conv.id);
    const before = db.prepare('SELECT interviewee_company, interviewee_role FROM discovery_interviews WHERE id = ?').get(conv.interview_id);
    const res = await call(1, 'POST', `/v/placements/${Number(lastInsertRowid)}/accept`);
    assert.equal(res.status, 409, `${kind}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, 'customer_interview_only');
    assert.equal((db.prepare('SELECT status FROM validate_proposals WHERE id = ?').get(Number(lastInsertRowid)) as any).status, 'pending', `${kind} was decided`);
    assert.deepEqual(db.prepare('SELECT interviewee_company, interviewee_role FROM discovery_interviews WHERE id = ?').get(conv.interview_id), before);
  }

  // A customer interview is offered all four, as before.
  const cust = (await call(1, 'POST', '/v/sessions', customer('[Customer]'))).body.session;
  await storePlacements(env, { projectId: P, sessionId: cust.id, interviewId: cust.interview_id, runId: 'run-b', userId: 1, model: 'test-model', placements: parsed.placements });
  const custKinds = (db.prepare('SELECT kind FROM validate_proposals WHERE session_id = ? ORDER BY kind').all(cust.id) as any[]).map((r) => r.kind);
  assert.deepEqual(custKinds, ['demand_signal', 'icp_fit', 'pain_severity', 'segment']);
  const icp = db.prepare("SELECT id FROM validate_proposals WHERE session_id = ? AND kind = 'icp_fit'").get(cust.id) as any;
  const ok = await call(1, 'POST', `/v/placements/${icp.id}/accept`);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
});
