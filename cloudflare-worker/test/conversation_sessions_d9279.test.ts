/**
 * D9279 (#9279) — record a session from the chat box: a conversation (a team meeting, founder notes or a call) that
 * is not a customer interview, structured into proposals for the open project.
 *
 * What the issue's "Done when" asks the tests to cover:
 *   - a conversation session opens without an interviewee and creates no customer interview: its
 *     `discovery_interviews` row is marked `kind = 'conversation'` (the owner's answer A) and Customer research
 *     leaves it out;
 *   - the cap follows decision 1: a conversation has its own allowance, and does not count toward the interview cap;
 *   - no consent means nothing is written (decision 2: the recorder confirms that everyone agreed);
 *   - placements stay pending until accepted.
 * Plus the thread a session is started from, and the open answer's review path.
 *
 * A fresh schema (the baseline and every migration, as a new database is provisioned). Every name and id is
 * synthetic.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/conversation_sessions_d9279.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { d1Over } from './_d1_sqlite.mjs';
import { freshSchema } from './_schema_once.mjs';
import { withGuard } from './_guard_stub.mjs';
import { __resetForTest } from '../src/services/aiRouter.ts';
import sessions from '../src/routes/founder_validate_sessions.ts';
import structure, { storePlacements } from '../src/routes/founder_validate_structure.ts';
import { parsePlacements } from '../src/services/interviewStructuring.ts';
import progress from '../src/routes/progress.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { FREE_TIER_LIMITS, conversationCapRefusal, interviewCapRefusal } from '../src/middleware/requireTier.ts';
import { sessionKindOf } from '../src/services/interviewSessions.ts';

const JWT_SECRET = 'd9279-fixture-only-signing-secret-0123456789';
const FOUNDER = 2, OUTSIDER = 3, PROJECT = 10;

const QUOTE = 'We lose a day a week to invoicing.';

function world() {
  __resetForTest();
  const db = freshSchema();
  db.exec(`INSERT INTO founders (id, name, email) VALUES (100, 'Founder One', 'founder.one@example.test'), (300, 'Founder Two', 'founder.two@example.test');
    INSERT INTO users (id, email, name, role, founder_id) VALUES
      (${FOUNDER}, 'founder.one@example.test', 'Founder One', 'founder', 100),
      (${OUTSIDER}, 'founder.two@example.test', 'Founder Two', 'founder', 300);
    INSERT INTO projects (id, name, founder_id) VALUES (${PROJECT}, 'Synthetic Venture', 100);`);
  db.prepare('INSERT INTO ai_topup_accounts (user_id, balance_microusd) VALUES (?, ?)').run(FOUNDER, 50_000_000);
  const AI = withGuard({
    async run(model: string) {
      if (/whisper|nova|flux/.test(model)) return { text: QUOTE, transcription_info: { language: 'en' }, segments: [{ start: 0, end: 2.5, text: QUOTE }] };
      // Structuring proposes one cited pain: it must stay a pending proposal.
      // A pain severity too, which a conversation never stores (the owner's answer A, 2026-11-29).
      return { response: JSON.stringify({ placements: [
        { kind: 'pain_severity', payload: { phrase: 'Invoicing takes a day', severity: 'severe' }, cite: { from: 0, to: 2500 }, quote: QUOTE },
        { kind: 'demand_signal', payload: { signal: 'need_to_have', detail: 'A day a week on invoicing' }, cite: { from: 0, to: 2500 }, quote: QUOTE },
      ] }) };
    },
  });
  const env = { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development', AI, FILES: { async put() {}, async get() { return null; }, async delete() {} } } as any;
  return { db, env };
}

const app = (() => {
  const a = new Hono();
  a.route('/api/founder/validate', sessions as any);
  a.route('/api/founder/validate', structure as any);
  a.route('/api/progress', progress as any);
  a.onError((err: any, c) => {
    const st = AUTH_ERROR_STATUSES[err?.message ?? ''];
    if (st) return c.json({ detail: err.message }, st);
    console.error(err);
    return c.json({ detail: 'Internal server error' }, 500);
  });
  return a;
})();

async function call(env: any, user: number, method: string, path: string, body?: unknown) {
  const tok = await new SignJWT({ user_id: user, role: 'founder' }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const h: Record<string, string> = { Authorization: `Bearer ${tok}` };
  if (body !== undefined) h['content-type'] = 'application/json';
  const res = await app.fetch(new Request(`http://x${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) }), env);
  return { status: res.status, body: await res.json().catch(() => null) as any };
}

const GIVEN = { status: 'given', method: 'verbal' };
const conversation = (extra: Record<string, unknown> = {}) => ({
  project_id: PROJECT, kind: 'conversation', title: 'Weekly team sync', purpose: 'team_meeting',
  channel: 'in_person', live_model: null, consent: GIVEN, ...extra,
});
const open = (w: any, extra: Record<string, unknown> = {}, user = FOUNDER) =>
  call(w.env, user, 'POST', '/api/founder/validate/sessions', conversation(extra));
const counts = (db: any) => ({
  interviews: (db.prepare('SELECT COUNT(*) AS n FROM discovery_interviews').get() as any).n,
  sessions: (db.prepare('SELECT COUNT(*) AS n FROM interview_sessions').get() as any).n,
});

// ── opening ────────────────────────────────────────────────────────────────

test('a conversation opens without an interviewee, is marked a conversation, and returns its review path', async () => {
  const w = world();
  const r = await open(w);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const s = r.body.session;
  assert.equal(s.kind, 'conversation');
  assert.equal(s.conversation_title, 'Weekly team sync');
  assert.equal(s.conversation_purpose, 'team_meeting');
  assert.equal(s.consent_status, 'given');
  assert.equal(r.body.review_path, `/validate/session/${s.id}`);
  assert.equal(r.body.thread, null);
  const row = w.db.prepare('SELECT kind, interviewee_name, project_id FROM discovery_interviews WHERE id = ?').get(s.interview_id) as any;
  assert.deepEqual({ ...row }, { kind: 'conversation', interviewee_name: 'Weekly team sync', project_id: PROJECT });
  assert.equal(sessionKindOf(s), 'conversation');
  assert.equal(sessionKindOf({ kind: null }), 'interview', 'a row from before D9279 is an interview');
});

test('Customer research leaves a conversation out: the interview list and the interview count do not see it', async () => {
  const w = world();
  w.db.prepare("INSERT INTO discovery_interviews (project_id, interviewee_name) VALUES (?, 'Synthetic Customer')").run(PROJECT);
  assert.equal((await open(w)).status, 201);
  const list = await call(w.env, FOUNDER, 'GET', `/api/progress/discovery/${PROJECT}`);
  assert.equal(list.status, 200, JSON.stringify(list.body));
  const names = (list.body.interviews ?? list.body.items ?? list.body).map((i: any) => i.interviewee_name);
  assert.deepEqual(names, ['Synthetic Customer'], 'a conversation is listed as a customer interview');
});

test('a conversation names no interviewee, needs a title, a purpose and a recorded channel', async () => {
  const w = world();
  const before = counts(w.db);
  for (const [extra, detail] of [
    [{ interviewee: { name: 'Someone' } }, 'conversation_takes_no_interviewee'],
    [{ interview_id: 1 }, 'conversation_takes_no_interviewee'],
    [{ title: '  ' }, 'title_required'],
    [{ title: 'x'.repeat(121) }, 'title_too_long'],
    [{ purpose: 'party' }, 'invalid_purpose'],
    [{ channel: 'text', consent: undefined }, 'conversation_needs_audio'],
    [{ kind: 'gossip' }, 'invalid_kind'],
  ] as const) {
    const r = await open(w, extra as any);
    assert.equal(r.status, 400, `${JSON.stringify(extra)} → ${r.status}`);
    assert.equal(r.body.detail, detail);
  }
  assert.deepEqual(counts(w.db), before, 'a refused open wrote something');
});

// ── consent ────────────────────────────────────────────────────────────────

test('no consent means nothing is written: not recorded, declined, or given without a method', async () => {
  const w = world();
  const before = counts(w.db);
  for (const consent of [undefined, { status: 'not_recorded' }, { status: 'declined' }, { status: 'given' }]) {
    const r = await open(w, { consent });
    assert.equal(r.status, 400, `${JSON.stringify(consent)} → ${r.status}`);
  }
  const r = await open(w, { consent: { status: 'declined' } });
  assert.equal(r.body.detail, 'consent_required');
  assert.match(r.body.message, /everyone recorded agreed/);
  assert.deepEqual(counts(w.db), before, 'a conversation without consent wrote a row');
});

// ── the allowance ──────────────────────────────────────────────────────────

test('the cap follows decision 1: a conversation has its own allowance and is not an interview', async () => {
  const w = world();
  // The interview cap is full: a conversation still opens.
  for (let i = 0; i < FREE_TIER_LIMITS.discoveryInterviews; i++) {
    w.db.prepare("INSERT INTO discovery_interviews (project_id, interviewee_name) VALUES (?, ?)").run(PROJECT, `Customer ${i}`);
  }
  assert.ok(await interviewCapRefusal(w.env, FOUNDER, PROJECT), 'the fixture did not fill the interview cap');
  assert.equal((await open(w, { client_key: 'c-0' })).status, 201);
  // Conversations up to their own allowance, then 402.
  for (let i = 1; i < FREE_TIER_LIMITS.conversationRecordings; i++) {
    w.db.prepare("UPDATE interview_sessions SET status = 'stopped'").run();
    const r = await open(w, { client_key: `c-${i}` });
    assert.equal(r.status, 201, `conversation ${i + 1}: ${JSON.stringify(r.body)}`);
  }
  w.db.prepare("UPDATE interview_sessions SET status = 'stopped'").run();
  const over = await open(w, { client_key: 'c-over' });
  assert.equal(over.status, 402);
  assert.equal(over.body.error, 'tier_required');

  // And the other way: conversations never fill the interview cap.
  const v = world();
  for (let i = 0; i < FREE_TIER_LIMITS.conversationRecordings; i++) {
    v.db.prepare("INSERT INTO discovery_interviews (project_id, interviewee_name, kind) VALUES (?, ?, 'conversation')").run(PROJECT, `Sync ${i}`);
  }
  assert.equal(await interviewCapRefusal(v.env, FOUNDER, PROJECT), null, 'conversations counted toward the interview cap');
  assert.ok(await conversationCapRefusal(v.env, FOUNDER, PROJECT));
  v.db.prepare("UPDATE users SET subscription_tier = 'growth' WHERE id = ?").run(FOUNDER);
  assert.equal(await conversationCapRefusal(v.env, FOUNDER, PROJECT), null, 'Growth has no conversation allowance');

  // The allowance is per UTC calendar month (the owner's answer of 2026-11-29): last month's do not count.
  // Mutation checked: the start-of-month predicate dropped → the earlier month's ten refuse.
  const m = world();
  for (let i = 0; i < FREE_TIER_LIMITS.conversationRecordings; i++) {
    m.db.prepare("INSERT INTO discovery_interviews (project_id, interviewee_name, kind, created_at) VALUES (?, ?, 'conversation', datetime('now', 'start of month', '-1 day'))").run(PROJECT, `Old sync ${i}`);
  }
  assert.equal(await conversationCapRefusal(m.env, FOUNDER, PROJECT), null, 'an earlier month spent this month');
  m.db.prepare("INSERT INTO discovery_interviews (project_id, interviewee_name, kind) VALUES (?, 'This month', 'conversation')").run(PROJECT);
  assert.equal(await conversationCapRefusal(m.env, FOUNDER, PROJECT), null, 'one this month is within the allowance');
});

// ── the thread ─────────────────────────────────────────────────────────────

test('the thread it was started from is the caller\'s own Eadwyn conversation, kept and returned', async () => {
  const w = world();
  // D9279: the caller's own thread, in this venture's project space (D9277).
  w.db.prepare('INSERT INTO projects (id, name, founder_id) VALUES (11, ?, 100)').run('Second Synthetic Venture');
  w.db.prepare(`INSERT INTO eadwyn_conversations (uid, user_id, workspace, scope_kind, project_id) VALUES
    ('thread-mine', ?, 'Build', 'project', ${PROJECT}), ('thread-theirs', ?, 'Build', 'project', ${PROJECT}),
    ('thread-other-venture', ?, 'Build', 'project', 11), ('thread-unscoped', ?, 'Build', NULL, NULL)`).run(FOUNDER, OUTSIDER, FOUNDER, FOUNDER);
  const mine = await open(w, { thread_uid: 'thread-mine' });
  assert.equal(mine.status, 201, JSON.stringify(mine.body));
  assert.equal(mine.body.thread, 'thread-mine');
  assert.equal(mine.body.session.origin_thread_uid, 'thread-mine');
  const before = counts(w.db);
  // Mutation checked: the project predicate dropped → thread-other-venture and thread-unscoped open (201).
  for (const thread_uid of ['thread-theirs', 'thread-other-venture', 'thread-unscoped', 'no-such-thread', '../x']) {
    assert.equal((await open(w, { thread_uid, client_key: `t-${thread_uid}` })).status, 404, thread_uid);
  }
  assert.deepEqual(counts(w.db), before);
});

// ── placements ─────────────────────────────────────────────────────────────

test('structuring a conversation proposes placements that stay pending until accepted; no module row is written', async () => {
  const w = world();
  const r = await open(w);
  const s = r.body.session;
  // The recording is in and transcribed (the same pipeline an interview uses).
  w.db.prepare("UPDATE interview_sessions SET status = 'transcribed', stopped_at = datetime('now') WHERE id = ?").run(s.id);
  w.db.prepare(`INSERT INTO interview_transcript_segments (session_id, source, start_ms, end_ms, speaker_label, text, model)
                VALUES (?, 'final', 0, 2500, 'Speaker 1', ?, 'whisper')`).run(s.id, QUOTE);
  const run = await call(w.env, FOUNDER, 'POST', `/api/founder/validate/sessions/${s.id}/structure`);
  assert.equal(run.status, 201, JSON.stringify(run.body));
  const proposals = w.db.prepare('SELECT kind, status FROM validate_proposals WHERE session_id = ?').all(s.id) as any[];
  assert.deepEqual(proposals.map((p) => [p.kind, p.status]), [['demand_signal', 'pending']], 'only a module placement, pending; no pain severity');
  assert.equal((w.db.prepare('SELECT COUNT(*) AS n FROM interview_pain_severities').get() as any).n, 0, 'a placement landed without an accept');
  assert.equal((w.db.prepare('SELECT COUNT(*) AS n FROM demand_signals').get() as any).n, 0, 'a placement landed without an accept');
});

test('answer A: pain severity, ICP fit and segment are never proposed from, or accepted onto, a conversation; a customer interview keeps them', async () => {
  // Ported from #9422 d20713b944 onto this implementation's kinds ('interview' / 'conversation').
  // Mutations checked: placementAllowedFor always true → the conversation stores all four and the accept answers 200;
  // the storePlacements filter dropped → four stored; the acceptPlacement check dropped → 200.
  const w = world();
  const segments = [
    { start: 0, end: 4000, speaker: 'Me', text: 'How painful is reporting for your team?' },
    { start: 4000, end: 9000, speaker: '[Partner]', text: 'Reporting takes us two days a month and we hate it.' },
  ];
  const cite = { from: 4000, to: 9000 }, quote = 'Reporting takes us two days a month and we hate it.';
  const parsed = parsePlacements(JSON.stringify({ placements: [
    { kind: 'pain_severity', payload: { phrase: 'Monthly reporting', severity: 'real' }, cite, quote },
    { kind: 'icp_fit', payload: { fit: 'strong', reason: 'An operations team that reports monthly.' }, cite, quote },
    { kind: 'segment', payload: { name: 'Operations teams' }, cite, quote },
    { kind: 'demand_signal', payload: { signal: 'need_to_have', detail: 'Two days a month' }, cite, quote },
  ] }), segments as any, { hypotheses: [], painGroups: [] } as any);
  assert.equal(parsed.placements.length, 4);

  const conv = (await open(w)).body.session;
  await storePlacements(w.env, { projectId: PROJECT, sessionId: conv.id, interviewId: conv.interview_id, runId: 'run-a', userId: FOUNDER, model: 'test-model', placements: parsed.placements });
  const kinds = (sid: number) => (w.db.prepare('SELECT kind FROM validate_proposals WHERE session_id = ? ORDER BY kind').all(sid) as any[]).map((r) => r.kind);
  assert.deepEqual(kinds(conv.id), ['demand_signal'], 'a conversation was offered a placement that writes onto a customer interview');

  // One that reached the table some other way is refused at accept and stays pending.
  for (const kind of ['pain_severity', 'icp_fit', 'segment']) {
    const payload = parsed.placements.find((p: any) => p.kind === kind)!.payload;
    const { lastInsertRowid } = w.db.prepare(`INSERT INTO validate_proposals (project_id, kind, payload_json, model, task, created_by, surface, fill_class, target_ref, session_id, run_id, cite_from, cite_to)
      VALUES (?, ?, ?, 'test-model', 'structure_interview', ?, 'validate/interview', 'restatement', ?, ?, 'run-x', 4000, 9000)`)
      .run(PROJECT, kind, JSON.stringify(payload), FOUNDER, `interview:${conv.interview_id}`, conv.id);
    const res = await call(w.env, FOUNDER, 'POST', `/api/founder/validate/placements/${Number(lastInsertRowid)}/accept`);
    assert.equal(res.status, 409, `${kind}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.error, 'customer_interview_only');
    assert.equal((w.db.prepare('SELECT status FROM validate_proposals WHERE id = ?').get(Number(lastInsertRowid)) as any).status, 'pending', `${kind} was decided`);
  }

  // A customer interview (kind 'interview') is offered all four, as before.
  const { lastInsertRowid: custId } = w.db.prepare("INSERT INTO discovery_interviews (project_id, interviewee_name) VALUES (?, 'A customer')").run(PROJECT);
  assert.equal((w.db.prepare('SELECT kind FROM discovery_interviews WHERE id = ?').get(Number(custId)) as any).kind, 'interview');
  await storePlacements(w.env, { projectId: PROJECT, sessionId: null as any, interviewId: Number(custId), runId: 'run-b', userId: FOUNDER, model: 'test-model', placements: parsed.placements });
  const custKinds = (w.db.prepare("SELECT kind FROM validate_proposals WHERE run_id = 'run-b' ORDER BY kind").all() as any[]).map((r) => r.kind);
  assert.deepEqual(custKinds, ['demand_signal', 'icp_fit', 'pain_severity', 'segment']);
});
