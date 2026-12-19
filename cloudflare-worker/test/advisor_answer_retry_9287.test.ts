/**
 * D9287 (#9287) — a Retry of a Studio interview answer never writes twice, and a write whose bookkeeping failed is
 * still reported as saved.
 *
 * Real SQLite (the full schema), the real `/api/advisor` router, a stubbed guard that answers "safe", made-up data.
 * The D1 binding is wrapped to count the routed write (`UPDATE projects`) and, where a test says so, to fail the
 * bookkeeping after it.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/advisor_answer_retry_9287.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import advisor from '../src/routes/advisor.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { withGuard } from './_guard_stub.mjs';
import { loadSchema } from './_schema_once.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-d9287-advisor-retry-0123456789';
const FOUNDER = 1;
const QID = 'founder.project.pitch';
const PITCH = 'Synthetic pitch: invoices that reconcile themselves';
const SPACE = { scope: 'project', id: 11 };
const KEY = 'key-9287-aaaaaaaa';

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  loadSchema(db);
  db.exec(`
    INSERT INTO founders (id, name, email) VALUES (10, 'Founder A', 'fa@example.test');
    INSERT INTO users (id, email, name, role, founder_id) VALUES (${FOUNDER}, 'founder@example.test', 'Fay Founder', 'founder', 10);
    INSERT INTO projects (id, name, founder_id, company_id, status, created_at, updated_at) VALUES
      (11, 'Synthetic venture', 10, NULL, 'active', '2026-01-01 09:00:00', '2026-01-01 09:00:00'),
      (12, 'Second synthetic venture', 10, NULL, 'active', '2026-01-01 09:00:00', '2026-01-01 09:00:00');
    INSERT INTO ai_topup_accounts (user_id, balance_microusd) VALUES (${FOUNDER}, 5000000);`);
  return db;
}

// batch: the bookkeeping batch after the write; counts: the read of the answered counts; write: the routed write's
// UPDATE (twice: the column write and its chat-note fallback); settle: recording the write's result under the key
// (both of its attempts).
type Faults = { batch?: boolean; counts?: boolean; write?: boolean; settle?: boolean };

/** d1Over(db), counting the routed write and failing what `faults` names (each fault fires for one request). */
function binding(db: any, faults: Faults = {}) {
  const inner = d1Over(db);
  const stats = { writes: 0 };
  const f = { ...faults };
  let fails = 0;
  return {
    stats,
    DB: {
      ...inner,
      prepare(sql: string) {
        const st = inner.prepare(sql);
        const routed = /UPDATE\s+projects\b/i.test(sql);
        const counts = /SELECT answered_count, skipped_count FROM advisor_conversations/.test(sql);
        const settle = /UPDATE advisor_answer_keys SET result_status/.test(sql);
        const wrap = (fn: (...a: any[]) => Promise<any>) => async (...a: any[]) => {
          if (routed && f.write && fails < 2) { fails += 1; throw new Error('synthetic routed write failure'); }
          if (settle && f.settle) throw new Error('synthetic settlement failure');
          if (counts && f.counts) { f.counts = false; throw new Error('synthetic bookkeeping failure'); }
          const out = await fn(...a);
          if (routed) stats.writes += 1;
          return out;
        };
        const make = (st: any): any => { const api: any = {
          sql,
          bind(...a: any[]) { return make(st.bind(...a)); },
          all: wrap(() => st.all()),
          first: wrap((col?: string) => st.first(col)),
          run: wrap(() => st.run()),
          runSync: () => st.runSync(),
        };
        return api; }; return make(st);
      },
      async batch(stmts: any[]) {
        if (f.batch && /INSERT INTO advisor_answers/.test(stmts[0]?.sql || '')) { f.batch = false; throw new Error('synthetic batch failure'); }
        return inner.batch(stmts);
      },
    },
  };
}

async function call(db: any, path: string, body: unknown, faults: Faults = {}) {
  const AI = withGuard({ run: async () => ({ response: 'unused' }) });
  const app = new Hono<any>();
  app.route('/api/advisor', advisor);
  const token = await new SignJWT({ user_id: FOUNDER, role: 'founder' }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const b = binding(db, faults);
  const res = await app.fetch(new Request(`http://t/api/advisor${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }), { JWT_SECRET, ENVIRONMENT: 'development', DB: b.DB, AI } as any, { waitUntil() {}, passThroughOnException() {} } as any);
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* empty */ }
  return { status: res.status, text, json, writes: b.stats.writes };
}

async function start(db: any) {
  const r = await call(db, '/start', {});
  assert.equal(r.status, 200, r.text);
  return r.json.conversation_id as string;
}

const pitchOf = (db: any) => (db.prepare('SELECT description FROM projects WHERE id = 11').get() as any)?.description ?? null;
const userLines = (db: any) => Number((db.prepare(`SELECT COUNT(*) AS n FROM advisor_messages WHERE role = 'user' AND question_id = ?`).get(QID) as any).n);
const fills = (db: any) => Number((db.prepare(`SELECT COUNT(*) AS n FROM activity_logs WHERE action = 'advisor_field_filled'`).get() as any).n);
const answer = (conv: string, extra: Record<string, unknown> = {}) => ({ conversation_id: conv, question_id: QID, value: PITCH, space: SPACE, client_key: KEY, ...extra });

test('D9287: a Retry with the same key answers duplicate and writes once', async () => {
  const db = fixture();
  try {
    const conv = await start(db);
    const first = await call(db, '/answer', answer(conv));
    assert.equal(first.status, 200, first.text);
    assert.equal(first.json.status, 'saved');
    assert.equal(first.writes, 1, 'the first send writes');
    assert.equal(pitchOf(db), PITCH);

    const retry = await call(db, '/answer', answer(conv));
    assert.equal(retry.status, 200, retry.text);
    assert.equal(retry.json.status, 'duplicate');
    assert.equal(retry.json.saved_status, 'saved');
    assert.equal(retry.json.next_unknown, false, 'the first answer was kept');
    assert.equal(retry.json.next_question?.id ?? null, first.json.next_question?.id ?? null, 'the same next question');
    assert.deepEqual(retry.json.project, { id: 11, name: 'Synthetic venture' });
    assert.equal(retry.writes, 0, 'the Retry wrote nothing');
    assert.equal(userLines(db), 1, 'one user line in the transcript');
    assert.equal(fills(db), 1, 'one field-filled log');

    // The same key on another question is refused, and writes nothing.
    const reused = await call(db, '/answer', answer(conv, { question_id: 'founder.project.name', value: 'Renamed' }));
    assert.equal(reused.status, 409, reused.text);
    assert.equal(reused.json.error, 'client_key_reused');
    assert.equal(reused.writes, 0);
  } finally { db.close(); }
});

test('D9287: the bookkeeping fails after the write; the answer reads saved and a Retry finds the write', async () => {
  const db = fixture();
  try {
    const conv = await start(db);
    const first = await call(db, '/answer', answer(conv), { batch: true, counts: true });
    assert.equal(first.status, 200, first.text);
    assert.equal(first.json.status, 'saved', 'the write happened, so the answer says saved');
    assert.equal(first.json.bookkeeping, 'incomplete');
    assert.equal(first.json.next_unknown, true, 'the composer asks for the next question');
    assert.equal(first.writes, 1);
    assert.equal(pitchOf(db), PITCH);

    const retry = await call(db, '/answer', answer(conv));
    assert.equal(retry.status, 200, retry.text);
    assert.equal(retry.json.status, 'duplicate');
    assert.equal(retry.json.saved_status, 'saved');
    assert.equal(retry.json.next_unknown, true);
    assert.deepEqual(retry.json.project, { id: 11, name: 'Synthetic venture' });
    assert.equal(retry.writes, 0, 'the Retry found the saved write instead of repeating it');
    assert.equal(userLines(db), 1);
  } finally { db.close(); }
});

test('D9287: a write that failed frees the key, so the Retry writes', async () => {
  const db = fixture();
  try {
    const conv = await start(db);
    const first = await call(db, '/answer', answer(conv), { write: true });
    assert.equal(first.status, 200, first.text);
    assert.equal(first.json.status, 'failed');
    assert.equal(first.writes, 0);
    assert.equal(pitchOf(db), null);
    const retry = await call(db, '/answer', answer(conv));
    assert.equal(retry.status, 200, retry.text);
    assert.equal(retry.json.status, 'saved');
    assert.equal(retry.writes, 1);
    assert.equal(pitchOf(db), PITCH);
  } finally { db.close(); }
});

test('D9287: a claim still in flight refuses; one older than five minutes stays refused as unknown; a malformed key is refused', async () => {
  const db = fixture();
  try {
    const conv = await start(db);
    const convId = Number((db.prepare('SELECT id FROM advisor_conversations WHERE uid = ?').get(conv) as any).id);
    db.prepare(`INSERT INTO advisor_answer_keys (user_id, client_key, conversation_id, question_id, space_ref, created_at) VALUES (?, ?, ?, ?, ?, datetime('now', '-1 minutes'))`)
      .run(FOUNDER, KEY, convId, QID, 'project:11');
    const held = await call(db, '/answer', answer(conv));
    assert.equal(held.status, 409, held.text);
    assert.equal(held.json.error, 'answer_in_progress');
    assert.equal(held.writes, 0);

    // #9397 review A: past five minutes the claim's outcome is unknown (its write may have run), so it never reopens.
    db.prepare(`UPDATE advisor_answer_keys SET created_at = datetime('now', '-6 minutes') WHERE client_key = ?`).run(KEY);
    const stale = await call(db, '/answer', answer(conv));
    assert.equal(stale.status, 409, stale.text);
    assert.equal(stale.json.error, 'answer_outcome_unknown');
    assert.match(stale.json.message, /may already be saved/);
    assert.equal(stale.writes, 0);
    assert.equal(Number((db.prepare('SELECT COUNT(*) AS n FROM advisor_answer_keys WHERE client_key = ?').get(KEY) as any).n), 1, 'the claim is kept');

    const bad = await call(db, '/answer', answer(conv, { client_key: 'short' }));
    assert.equal(bad.status, 400, bad.text);
    assert.equal(bad.json.error, 'client_key_invalid');
    assert.equal(bad.writes, 0);

    // Without a key the answer is handled as before: it writes again.
    const keyless = await call(db, '/answer', answer(conv, { client_key: undefined }));
    assert.equal(keyless.status, 200, keyless.text);
    assert.equal(keyless.writes, 1);
  } finally { db.close(); }
});

test('#9397 review A: a saved write whose settlement failed, a lost response and a Retry past five minutes write once', async () => {
  // Mutations checked: the stale claim deleted and reclaimed again (writes 2); the settlement tried once only is
  // equivalent here (both attempts fail); the stale claim answered in_progress (still no write, but no unknown).
  const db = fixture();
  try {
    const conv = await start(db);
    // The write runs, then recording its result under the key fails both times. The response is lost: the browser
    // never reads it.
    const first = await call(db, '/answer', answer(conv), { settle: true });
    assert.equal(first.status, 200, first.text);
    assert.equal(first.json.status, 'saved');
    assert.equal(first.writes, 1, 'the business write ran');
    assert.equal(pitchOf(db), PITCH);
    const row = db.prepare('SELECT result_status FROM advisor_answer_keys WHERE client_key = ?').get(KEY) as any;
    assert.equal(row.result_status, null, 'the settlement failed: the claim has no result');

    // A Retry within five minutes is told the answer is still being saved.
    const soon = await call(db, '/answer', answer(conv));
    assert.equal(soon.status, 409, soon.text);
    assert.equal(soon.json.error, 'answer_in_progress');
    assert.equal(soon.writes, 0);

    // A Retry after the stale threshold: the outcome is unknown, and the answer is not written again.
    db.prepare(`UPDATE advisor_answer_keys SET created_at = datetime('now', '-6 minutes') WHERE client_key = ?`).run(KEY);
    const late = await call(db, '/answer', answer(conv));
    assert.equal(late.status, 409, late.text);
    assert.equal(late.json.error, 'answer_outcome_unknown');
    assert.equal(late.writes, 0, 'no second write');
    assert.equal(userLines(db), 1, 'one user line in the transcript');
    assert.equal(fills(db), 1, 'one field-filled log');
  } finally { db.close(); }
});

test('#9397 review C: the same key sent into another space is refused and writes nothing', async () => {
  // Mutation checked: space_ref left out of the comparison → the second send answers duplicate for project 12.
  const db = fixture();
  try {
    const conv = await start(db);
    const first = await call(db, '/answer', answer(conv));
    assert.equal(first.status, 200, first.text);
    assert.equal(first.writes, 1);
    const moved = await call(db, '/answer', answer(conv, { space: { scope: 'project', id: 12 } }));
    assert.equal(moved.status, 409, moved.text);
    assert.equal(moved.json.error, 'client_key_reused');
    assert.equal(moved.writes, 0);
    // The key still answers duplicate in the space it was sent into.
    const same = await call(db, '/answer', answer(conv));
    assert.equal(same.json.status, 'duplicate');
    assert.equal(same.writes, 0);
  } finally { db.close(); }
});
