/**
 * D9290 (#9290) — the per-page Eadwyn chat under a reload, a failed source and a long history.
 *
 * What the issue's "Done when" asks the tests to cover, each reproduced against `main` first (see D9290.md):
 *   - a reply that fails to store after the model ran is recovered on replay without a second run;
 *   - a failing reader is listed as unavailable, apart from a reader that found no matching records;
 *   - a 500-message thread loads in pages.
 * Plus the turn-first order (stored before the model runs; unstored, nothing runs), the replay's other outcomes
 * (in flight, lost, refunded, another question), the file read for one message only, and the D9277 space check
 * still made on a replay.
 *
 * Real SQLite: the AI budget fixture with its hold key (525), the tables 444 creates, D9277's space columns and this
 * issue's migration, each read from its file. Every name, figure and id here is synthetic.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/eadwyn_turn_lifecycle_d9290.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { aiBudgetFixture } from './_ai_budget_fixture.mjs';
import { patchStatement } from './_d1_sqlite.mjs';
import { createJWT } from '../src/auth.ts';
import { registerProvider } from '../src/integrations/registry.ts';
import eadwyn, * as route from '../src/routes/eadwyn.ts';

// Read through the module, so this file also runs against the route before D9290 (each test then fails on its own).
const { readForRun } = route;
const LOST_REPLY = (route as any).LOST_REPLY as string;
const turnContent = (route as any).turnContent as ((q: string, f: string) => string) | undefined;

const sql = (f: string) => readFileSync(new URL(`../sql/migrations/${f}`, import.meta.url), 'utf8');
const SCHEMA = ['444_eadwyn_conversations.sql', '202611281314_9277_eadwyn_space.sql', '202611290048_9290_eadwyn_turn_run.sql', '525_ai_reservation_idempotency.sql']
  .map(sql).join('\n');

const JWT_SECRET = 'unit-test-jwt-secret-9290-turns-abcdef';
const ME = 2, COMPANY = 41, OWN = 5, FOUNDER = 9;
const RUN = '0123456789abcdef0123456789abcdef';

registerProvider({
  key: 'hubspot',
  connect: async () => ({ credentials: {} as any }),
  push: async () => ({ summary: 'never called here', http_status: 200 }),
  preview: async (env: any, _row: unknown, payload: any) => {
    const p = await env.DB.prepare('SELECT name FROM projects WHERE id = ?').bind(payload.project_id).first();
    if (!p) throw new Error('project_not_found');
    return { target: `HubSpot company "${p.name}"`, fields: [{ name: 'name', value: p.name }] };
  },
} as any);

/** Makes the statements whose SQL matches `re` throw, `times` times; a batch holding one throws as a whole. */
function faults(DB: any) {
  const rules: { re: RegExp; times: number }[] = [];
  const hit = (s: string) => {
    const r = rules.find((x) => x.times > 0 && x.re.test(s));
    if (!r) return;
    r.times -= 1;
    throw new Error(`fixture fault: ${s.slice(0, 60)}`);
  };
  const prepare = DB.prepare.bind(DB);
  const batch = DB.batch.bind(DB);
  DB.prepare = (s: string) => patchStatement(prepare(s), (api: any) => {
    for (const k of ['run', 'all', 'first'] as const) {
      const real = api[k];
      api[k] = async (...a: unknown[]) => { hit(s); return real(...a); };
    }
    api.__sql = s;
  });
  DB.batch = async (stmts: any[]) => { for (const st of stmts) hit(st.__sql ?? ''); return batch(stmts); };
  return (re: RegExp, times = 1) => { rules.push({ re, times }); };
}

function world(opts: { reply?: string; onModel?: () => Promise<void> } = {}) {
  const { DB, db } = aiBudgetFixture();
  db.exec(`
    ALTER TABLE users ADD COLUMN founder_id INTEGER;
    UPDATE users SET subscription_tier = 'studio', founder_id = ${FOUNDER} WHERE id = ${ME};
    CREATE TABLE user_sessions (jti TEXT, user_id INTEGER, revoked_at TEXT, step_up_due_at TEXT, last_seen_at TEXT);
    INSERT INTO user_sessions (jti, user_id) VALUES ('jti-${ME}', ${ME});
    CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT, founder_id INTEGER, company_id INTEGER, sector TEXT, deleted_at TEXT);
    INSERT INTO projects (id, name, founder_id, company_id) VALUES (${OWN}, 'Synthetic Own', ${FOUNDER}, ${COMPANY});
    CREATE TABLE deals (id INTEGER PRIMARY KEY, project_id INTEGER, status TEXT, amount REAL, hubspot_deal_id TEXT, sf_opportunity_id TEXT, updated_at TEXT);
    CREATE TABLE project_metrics (
      id INTEGER PRIMARY KEY, project_id INTEGER, snapshot_date TEXT, mrr REAL, arr REAL,
      monthly_churn_pct REAL, active_users INTEGER, source TEXT
    );
    INSERT INTO project_metrics (project_id, snapshot_date, mrr, arr, source) VALUES (${OWN}, '2026-11-01', 1111, 13332, 'stripe');
    CREATE TABLE connector_fed_items (id INTEGER PRIMARY KEY, integration_id INTEGER, project_id INTEGER, module TEXT, kind TEXT, last_seen_at TEXT);
    CREATE TABLE integrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT, uid TEXT, user_id INTEGER, provider_key TEXT, display_name TEXT,
      status TEXT, auth_type TEXT, credentials_enc TEXT, config_json TEXT, capabilities_json TEXT, scopes_json TEXT,
      external_account_id TEXT, external_account_name TEXT, webhook_secret_enc TEXT,
      last_synced_at TEXT, last_error TEXT, last_error_at TEXT, created_at TEXT, updated_at TEXT
    );
    INSERT INTO integrations (id, uid, user_id, provider_key, status, last_synced_at) VALUES
      (1, 'i1', ${ME}, 'github', 'active', '2026-11-01 10:00:00'),
      (2, 'i2', ${ME}, 'stripe', 'active', '2026-11-01 11:00:00'),
      (3, 'i3', ${ME}, 'hubspot', 'active', '2026-11-01 12:00:00');
    CREATE TABLE integration_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, integration_id INTEGER, user_id INTEGER, provider_key TEXT, direction TEXT, event_type TEXT, status TEXT, http_status INTEGER, request_summary TEXT, response_summary TEXT, external_id TEXT, payload_json TEXT, created_at TEXT);
    CREATE TABLE integration_waitlist (id INTEGER PRIMARY KEY);
    CREATE TABLE project_members (id INTEGER PRIMARY KEY, project_id INTEGER, user_id INTEGER, role TEXT, status TEXT);
    CREATE TABLE user_company_links (user_id INTEGER, company_id INTEGER);
    CREATE TABLE company_profiles (id INTEGER PRIMARY KEY, company_name TEXT, archived_at TEXT);
    INSERT INTO company_profiles (id, company_name) VALUES (${COMPANY}, 'Synthetic Holdings');
    INSERT INTO user_company_links VALUES (${ME}, ${COMPANY});
    CREATE TABLE integration_companies (integration_id INTEGER, company_id INTEGER, enabled INTEGER);
    INSERT INTO integration_companies VALUES (1, ${COMPANY}, 1), (2, ${COMPANY}, 1), (3, ${COMPANY}, 1);
  `);
  db.exec(SCHEMA);
  const fault = faults(DB);
  const modelCalls: any[] = [];
  /** At each model call: how many member turns were already stored. */
  const turnsAtCall: number[] = [];
  const env: any = {
    JWT_SECRET,
    DB,
    AI: {
      run: async (model: string, input: any) => {
        if (/guard/.test(model)) return { response: 'safe' };
        modelCalls.push(input);
        turnsAtCall.push((db.prepare("SELECT COUNT(*) AS n FROM eadwyn_messages WHERE role = 'user'").get() as any).n);
        if (opts.onModel) await opts.onModel();
        return { response: opts.reply ?? '{"answer":"MRR is 1,111.","send":null}' };
      },
    },
  };
  return { env, db, fault, modelCalls, turnsAtCall };
}

async function call(env: any, method: string, path: string, body?: unknown) {
  const token = await createJWT(env, ME, `u${ME}@example.test`, 'founder', undefined, `jti-${ME}`);
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-company-id': String(COMPANY) };
  const res = await eadwyn.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, env);
  return { status: res.status, json: (await res.json().catch(() => null)) as any };
}

async function start(env: any, keys: string[] = []) {
  const r = await call(env, 'POST', '/conversations', { scope: 'project', id: OWN, workspace: 'Build' });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  const uid = r.json.conversation.uid as string;
  if (keys.length) assert.equal((await call(env, 'PUT', `/conversations/${uid}/connectors`, { keys })).status, 200);
  return uid;
}

const holds = (db: any) => (db.prepare('SELECT COUNT(*) AS n FROM ai_budget_reservations').get() as any).n as number;
const rows = (db: any) => db.prepare('SELECT role, content, run_id, reply_json FROM eadwyn_messages ORDER BY id').all() as any[];

// ── the turn is stored first ────────────────────────────────────────────────

test('the member\'s turn is stored under its run id before the model runs, and the reply under the same id', async () => {
  const w = world();
  const uid = await start(w.env);
  const r = await call(w.env, 'POST', `/conversations/${uid}/ask`, { question: 'What is my MRR?', run_id: RUN });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.run_id, RUN);
  assert.deepEqual(w.turnsAtCall, [1], 'the model ran before the member\'s turn was stored');
  // Stored first, the turn is still sent once: as the question, never again as history.
  assert.equal(JSON.stringify(w.modelCalls[0].messages).split('What is my MRR?').length - 1, 1, 'the stored turn was sent twice');
  assert.deepEqual(rows(w.db).map((m) => [m.role, m.run_id, m.reply_json]), [['user', RUN, null], ['assistant', RUN, null]],
    'the turn and its reply do not share the run id, or the parked answer was not cleared');
  assert.equal(holds(w.db), 1);
  // The hold is keyed to the run id, so a replay finds it.
  assert.equal((w.db.prepare('SELECT idempotency_key FROM ai_budget_reservations').get() as any).idempotency_key, `eadwyn:${uid}:${RUN}`);
  // An ask without a run id gets one from the Worker.
  const own = await call(w.env, 'POST', `/conversations/${uid}/ask`, { question: 'And ARR?' });
  assert.equal(own.status, 200);
  assert.match(own.json.run_id, /^[0-9a-f]{32}$/);
  assert.notEqual(own.json.run_id, RUN);
});

test('a turn that cannot be stored runs nothing, holds nothing and says so', async () => {
  const w = world();
  const uid = await start(w.env);
  w.fault(/INSERT OR IGNORE INTO eadwyn_messages \(conversation_id, role, content, run_id\)/);
  const r = await call(w.env, 'POST', `/conversations/${uid}/ask`, { question: 'What is my MRR?', run_id: RUN });
  assert.equal(r.status, 503);
  assert.equal(r.json.error, 'turn_not_stored');
  assert.doesNotMatch(JSON.stringify(r.json), /fixture fault/, 'the raw error reached the member');
  assert.equal(w.modelCalls.length, 0, 'the model ran on a turn that was not stored');
  assert.equal(holds(w.db), 0, 'a hold was taken for a turn that was not stored');
});

test('a run that is refused takes its turn back out, so the thread shows no unanswered question', async () => {
  const w = world();
  w.env.AI.run = async (model: string) => {
    if (/guard/.test(model)) return { response: 'safe' };
    throw new Error('model down');
  };
  const uid = await start(w.env);
  const r = await call(w.env, 'POST', `/conversations/${uid}/ask`, { question: 'What is my MRR?', run_id: RUN });
  assert.equal(r.status, 503, JSON.stringify(r.json));
  assert.equal(r.json.ok, false);
  assert.deepEqual(rows(w.db), [], 'the refused run left its turn in the thread');
});

// ── replay ──────────────────────────────────────────────────────────────────

test('DONE WHEN: a reply that fails to store after the model ran is recovered on replay without a second run', async () => {
  const w = world();
  const uid = await start(w.env);
  // The reply's own batch fails once, after the model ran and the answer was parked.
  w.fault(/INSERT OR IGNORE INTO eadwyn_messages \(conversation_id, role, content, sources_json, action_uid, run_id\)/);
  const first = await call(w.env, 'POST', `/conversations/${uid}/ask`, { question: 'What is my MRR?', run_id: RUN });
  assert.equal(first.status, 503, JSON.stringify(first.json));
  assert.equal(first.json.error, 'reply_not_stored');
  assert.equal(w.modelCalls.length, 1);
  // A reload: the turn is there, waiting, with the answer parked on it.
  const mid = await call(w.env, 'GET', `/conversations/${uid}`);
  assert.deepEqual(mid.json.messages.map((m: any) => [m.role, m.run_id, m.pending ?? false]), [['user', RUN, true]]);

  const again = await call(w.env, 'POST', `/conversations/${uid}/ask`, { question: 'What is my MRR?', run_id: RUN });
  assert.equal(again.status, 200, JSON.stringify(again.json));
  assert.equal(again.json.answer, 'MRR is 1,111.', 'the replay did not return the answer the model gave');
  assert.equal(again.json.replayed, true);
  assert.equal(again.json.usage.est_cost_usd, 0);
  assert.equal(w.modelCalls.length, 1, 'the replay ran the model a second time');
  assert.equal(holds(w.db), 1, 'the replay took a second hold');
  const after = await call(w.env, 'GET', `/conversations/${uid}`);
  assert.deepEqual(after.json.messages.map((m: any) => [m.role, m.content, m.pending ?? false]),
    [['user', 'What is my MRR?', false], ['assistant', 'MRR is 1,111.', false]]);
  assert.equal(rows(w.db)[0].reply_json, null, 'the parked answer was left on the turn');

  // Replayed again: the stored reply, as stored, still without a run.
  const third = await call(w.env, 'POST', `/conversations/${uid}/ask`, { question: 'What is my MRR?', run_id: RUN });
  assert.equal(third.status, 200);
  assert.equal(third.json.answer, 'MRR is 1,111.');
  assert.equal(w.modelCalls.length, 1);
  assert.equal(rows(w.db).length, 2, 'a replay stored a second reply');
});

test('a proposed card is stored once, even when its reply is finished on replay', async () => {
  const w = world({ reply: JSON.stringify({ answer: 'I can send that.', send: { connector: 'hubspot', payload: { project_id: OWN }, summary: 'Company' } }) });
  const uid = await start(w.env, ['hubspot']);
  // The card is stored, then the reply's batch fails.
  w.fault(/UPDATE eadwyn_messages SET reply_json = NULL/);
  const first = await call(w.env, 'POST', `/conversations/${uid}/ask`, { question: 'Send it', run_id: RUN });
  assert.equal(first.status, 503, JSON.stringify(first.json));
  const cards = () => w.db.prepare('SELECT uid FROM eadwyn_pending_actions').all() as any[];
  assert.equal(cards().length, 1, 'the card was not stored before the reply');
  const again = await call(w.env, 'POST', `/conversations/${uid}/ask`, { question: 'Send it', run_id: RUN });
  assert.equal(again.status, 200, JSON.stringify(again.json));
  assert.equal(cards().length, 1, 'the replay stored a second card');
  assert.equal(again.json.action?.uid, cards()[0].uid, 'the replayed reply does not carry the card');
  assert.equal(rows(w.db).filter((m) => m.role === 'assistant').length, 1);
  assert.equal((w.db.prepare("SELECT action_uid FROM eadwyn_messages WHERE role = 'assistant'").get() as any).action_uid, cards()[0].uid);
  // Replayed once more: the stored reply, card and all.
  const third = await call(w.env, 'POST', `/conversations/${uid}/ask`, { question: 'Send it', run_id: RUN });
  assert.equal(third.json.action?.uid, cards()[0].uid, 'a replay of a stored reply lost its card');
  assert.equal(w.modelCalls.length, 1);
});

test('a run that was charged but whose answer was never parked is closed as lost on replay, without a second run', async () => {
  const w = world();
  const uid = await start(w.env);
  w.fault(/SET reply_json = \? WHERE/);
  w.fault(/INSERT OR IGNORE INTO eadwyn_messages \(conversation_id, role, content, sources_json, action_uid, run_id\)/);
  const first = await call(w.env, 'POST', `/conversations/${uid}/ask`, { question: 'What is my MRR?', run_id: RUN });
  assert.equal(first.status, 503);
  const again = await call(w.env, 'POST', `/conversations/${uid}/ask`, { question: 'What is my MRR?', run_id: RUN });
  assert.equal(again.status, 200, JSON.stringify(again.json));
  assert.equal(again.json.lost, true);
  assert.equal(again.json.answer, LOST_REPLY);
  assert.equal(w.modelCalls.length, 1, 'a lost reply was run again');
  assert.equal(holds(w.db), 1);
  const later = await call(w.env, 'POST', `/conversations/${uid}/ask`, { question: 'What is my MRR?', run_id: RUN });
  assert.equal(later.json.lost, true, 'a later replay forgot the reply was lost');
  const thread = await call(w.env, 'GET', `/conversations/${uid}`);
  assert.deepEqual(thread.json.messages.map((m: any) => [m.role, m.pending ?? false]), [['user', false], ['assistant', false]]);
});

test('a replay while the run is still going answers run_in_flight and stores nothing', async () => {
  let replay: any = null;
  const w = world({
    onModel: async () => {
      if (!replay) replay = await call(w.env, 'POST', `/conversations/${uid}/ask`, { question: 'What is my MRR?', run_id: RUN });
    },
  });
  const uid = await start(w.env);
  const r = await call(w.env, 'POST', `/conversations/${uid}/ask`, { question: 'What is my MRR?', run_id: RUN });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(replay.status, 409, JSON.stringify(replay.json));
  assert.equal(replay.json.error, 'run_in_flight');
  assert.equal(w.modelCalls.length, 1);
  assert.equal(rows(w.db).length, 2);
});

test('a turn stored by a request that stopped before its run took a hold runs once on replay, and is sent once', async () => {
  const w = world();
  const uid = await start(w.env);
  const conv = (w.db.prepare('SELECT id FROM eadwyn_conversations WHERE uid = ?').get(uid) as any).id;
  // What a Worker that died between storing the turn and taking the hold leaves behind.
  w.db.prepare("INSERT INTO eadwyn_messages (conversation_id, role, content, run_id) VALUES (?, 'user', 'What is my MRR?', ?)").run(conv, RUN);
  const r = await call(w.env, 'POST', `/conversations/${uid}/ask`, { question: 'What is my MRR?', run_id: RUN });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.answer, 'MRR is 1,111.');
  assert.equal(w.modelCalls.length, 1);
  assert.equal(JSON.stringify(w.modelCalls[0].messages).split('What is my MRR?').length - 1, 1, 'the stored turn was sent as history and as the question');
  assert.deepEqual(rows(w.db).map((m) => m.role), ['user', 'assistant'], 'the replay stored a second member turn');
});

test('a run id is one question: another question with it, or an unreadable id, is refused before anything runs', async () => {
  const w = world();
  const uid = await start(w.env);
  assert.equal((await call(w.env, 'POST', `/conversations/${uid}/ask`, { question: 'What is my MRR?', run_id: RUN })).status, 200);
  const other = await call(w.env, 'POST', `/conversations/${uid}/ask`, { question: 'Something else', run_id: RUN });
  assert.equal(other.status, 409);
  assert.equal(other.json.error, 'run_id_reused');
  for (const bad of ['short', 'x'.repeat(65), 'has space in it 12345', 42]) {
    const r = await call(w.env, 'POST', `/conversations/${uid}/ask`, { question: 'Hi', run_id: bad });
    assert.equal(r.status, 400, `accepted ${String(bad)}`);
    assert.equal(r.json.error, 'run_id_invalid');
  }
  assert.equal(w.modelCalls.length, 1);
});

test('D9277 holds on a replay: a member who left the space gets space_access_lost, not the stored reply', async () => {
  const w = world();
  const uid = await start(w.env);
  assert.equal((await call(w.env, 'POST', `/conversations/${uid}/ask`, { question: 'What is my MRR?', run_id: RUN })).status, 200);
  w.db.exec(`UPDATE projects SET founder_id = 77 WHERE id = ${OWN}`);
  const r = await call(w.env, 'POST', `/conversations/${uid}/ask`, { question: 'What is my MRR?', run_id: RUN });
  assert.equal(r.status, 403);
  assert.equal(r.json.error, 'space_access_lost');
});

// ── sources ─────────────────────────────────────────────────────────────────

test('DONE WHEN: a failing reader is listed as unavailable, apart from one that found no matching records', async () => {
  const user: any = { id: ME, role: 'founder' };
  const conns: any[] = [
    { id: 1, provider_key: 'github', status: 'active', last_synced_at: '2026-11-01 10:00:00' },
    { id: 2, provider_key: 'stripe', status: 'active', last_synced_at: '2026-11-01 11:00:00' },
    { id: 3, provider_key: 'hubspot', status: 'active', last_synced_at: null },
  ];
  const readers: any = {
    github: async () => ({ facts: ['Nothing from this GitHub connection has landed.'], as_of: '2026-11-01 10:00:00', records: 0 }),
    stripe: async () => { throw new Error('D1 unavailable'); },
    hubspot: async () => { throw new Error('D1 unavailable'); },
  };
  const space: any = { scope: 'project', id: OWN, name: null, companyId: COMPANY, projectId: OWN };
  const { reads } = await readForRun({} as any, user, ['github', 'stripe', 'hubspot'], conns, space, readers);
  assert.deepEqual(reads.map((r) => [r.key, r.source.status, r.source.as_of]), [
    ['github', 'no_records', '2026-11-01 10:00:00'],
    ['stripe', 'unavailable', '2026-11-01 11:00:00'],
    ['hubspot', 'unavailable', null],
  ], 'a failed reader was left out, or read as having no records');
  assert.deepEqual(reads[1].facts, []);
  assert.deepEqual(reads[1].source.space, { scope: 'project', id: OWN });

  // Through the route: Stripe's table is gone, so its reader throws; GitHub reads and finds nothing.
  const w = world();
  w.db.exec('DROP TABLE project_metrics');
  const uid = await start(w.env, ['github', 'stripe']);
  const r = await call(w.env, 'POST', `/conversations/${uid}/ask`, { question: 'What is my MRR?' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const by = Object.fromEntries(r.json.sources.map((s: any) => [s.key, s]));
  assert.equal(by.stripe?.status, 'unavailable', 'the failed Stripe reader was not listed as unavailable');
  assert.equal(by.stripe.as_of, '2026-11-01 11:00:00', 'the unavailable source lost its freshness');
  assert.equal(by.github?.status, 'no_records');
  assert.deepEqual(r.json.usage.connectors_unavailable, ['stripe']);
  assert.deepEqual(r.json.usage.connectors_read, ['github'], 'an unavailable connector was counted as read');
  const last = String(w.modelCalls[0].messages.at(-1).content);
  assert.match(last, /Unavailable connectors[^\n]*never treat them as having no records\):\n- Stripe/, 'the model was not told Stripe could not be read');
  assert.doesNotMatch(last.split('Unavailable connectors')[0], /\[Stripe\]/, 'the failed reader was framed as data');
  // The stored reply keeps the status, so a reload says the same.
  const thread = await call(w.env, 'GET', `/conversations/${uid}`);
  assert.equal(thread.json.messages[1].sources.find((s: any) => s.key === 'stripe').status, 'unavailable');
});

// ── the attached file ───────────────────────────────────────────────────────

test('an attached file is read for this message only: its text is never stored, and the stored turn says so', async () => {
  const w = world();
  const uid = await start(w.env);
  const r = await call(w.env, 'POST', `/conversations/${uid}/ask`, { question: 'Read this', file: { name: 'notes.txt', text: 'SYNTHETIC-FILE-BODY' } });
  assert.equal(r.status, 200);
  assert.match(String(w.modelCalls[0].messages.at(-1).content), /SYNTHETIC-FILE-BODY/, 'the file did not reach this message');
  const stored = rows(w.db);
  assert.equal(stored[0].content, turnContent?.('Read this', 'notes.txt'));
  assert.match(stored[0].content, /\[Attached: notes\.txt\. Read for this message only; not kept for later turns\.\]$/);
  assert.ok(!JSON.stringify(stored).includes('SYNTHETIC-FILE-BODY'), 'the file text was stored');
  await call(w.env, 'POST', `/conversations/${uid}/ask`, { question: 'What did it say?' });
  assert.ok(!JSON.stringify(w.modelCalls[1].messages).includes('SYNTHETIC-FILE-BODY'), 'a later turn was given the file text');
  assert.match(JSON.stringify(w.modelCalls[1].messages), /Read for this message only/, 'a later turn was not told the file is not kept');
});

// ── paging ──────────────────────────────────────────────────────────────────

test('DONE WHEN: a 500-message thread loads in pages with before=, every message once, oldest first in each page', async () => {
  const w = world();
  const uid = await start(w.env);
  const conv = (w.db.prepare('SELECT id FROM eadwyn_conversations WHERE uid = ?').get(uid) as any).id;
  const ins = w.db.prepare('INSERT INTO eadwyn_messages (conversation_id, role, content, action_uid) VALUES (?, ?, ?, ?)');
  for (let i = 1; i <= 500; i++) ins.run(conv, i % 2 ? 'user' : 'assistant', `m${i}`, i === 2 ? 'a'.repeat(32) : i === 500 ? 'b'.repeat(32) : null);
  w.db.prepare(`INSERT INTO eadwyn_pending_actions (uid, conversation_id, user_id, scope_kind, project_id, integration_id, provider_key, target_label, payload_json, payload_hash)
    VALUES (?, ?, ?, 'project', ?, 1, 'hubspot', 't', '{}', 'h')`).run('a'.repeat(32), conv, ME, OWN);
  w.db.prepare(`INSERT INTO eadwyn_pending_actions (uid, conversation_id, user_id, scope_kind, project_id, integration_id, provider_key, target_label, payload_json, payload_hash)
    VALUES (?, ?, ?, 'project', ?, 1, 'hubspot', 't', '{}', 'h')`).run('b'.repeat(32), conv, ME, OWN);

  const seen: string[] = [];
  let before: number | null = null;
  let pages = 0;
  for (;;) {
    const r = await call(w.env, 'GET', `/conversations/${uid}${before ? `?before=${before}` : ''}`);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    pages += 1;
    assert.ok(r.json.messages.length <= 50, `a page held ${r.json.messages.length} messages`);
    seen.unshift(...r.json.messages.map((m: any) => m.content));
    // Only the actions this page's replies proposed.
    const want = [r.json.messages.some((m: any) => m.content === 'm2') ? 'a'.repeat(32) : '', r.json.messages.some((m: any) => m.content === 'm500') ? 'b'.repeat(32) : ''].filter(Boolean);
    assert.deepEqual(r.json.actions.map((a: any) => a.uid), want, 'a page carried an action another page proposed');
    if (!r.json.page.has_more) { assert.equal(r.json.page.before, null); break; }
    before = r.json.page.before;
    assert.equal(before, r.json.messages[0].id, 'page.before is not the oldest message of the page');
    assert.ok(pages < 20, 'paging did not end');
  }
  assert.equal(pages, 10);
  assert.deepEqual(seen, Array.from({ length: 500 }, (_, i) => `m${i + 1}`), 'a message was skipped, repeated or out of order');

  const big = await call(w.env, 'GET', `/conversations/${uid}?limit=1000`);
  assert.equal(big.json.messages.length, 100, 'a limit above the cap was honoured');
  assert.equal(big.json.messages.at(-1).content, 'm500', 'the first page is not the newest');
  for (const q of ['before=abc', 'before=0', 'limit=0', 'limit=2.5', 'before=-4']) {
    const r = await call(w.env, 'GET', `/conversations/${uid}?${q}`);
    assert.equal(r.status, 400, q);
    assert.equal(r.json.error, 'page_invalid');
  }
});
