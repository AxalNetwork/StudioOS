/**
 * D9835 (#9835) — the Eadwyn rail's Worker contract for the active space: the member's pin per page, the
 * availability read, and a ✦ page control's quote and run, which files one proposal and never writes the record.
 *
 * On the migrated schema with invented members, companies and projects (`.invalid` addresses). The model runner
 * and the quoter are stubs: no model is called. Two fixture controls stand in for the surfaces that will register
 * their own in `PAGE_CONTROLS`: one on a project's customer segment, one on a company's profile line.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/rail_contract_9835.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { railRunRoutes, CONTROL_SENTENCES } from '../src/routes/rail_run.ts';
import aiRoutes, { AVAILABILITY_SENTENCES, RAIL_PIN_TASK, allowanceLeft } from '../src/routes/ai.ts';
import proposalRoutes from '../src/routes/ai_rail_proposals.ts';
import { PAGE_CONTROLS, controlFor, type PageControl } from '../src/services/ai/pageControls.ts';

const SECRET = 'synthetic-rail-contract-9835-'.repeat(3);
test.after(() => removeMigratedDatabases());

const SEGMENT_PAGE = 'Founder · Validate · Ideal customer profile';
const STUDIO_PAGE = 'Founder · Studio';
const MODEL = '@cf/meta/llama-3.1-8b-instruct';

/** A project control: drafts who a customer segment is, from its name. Reads only the space's own segment. */
const SEGMENT_CONTROL: PageControl = {
  page: SEGMENT_PAGE, key: 'draft:segment_who', label: 'Draft who they are', task: 'rail_write', scopes: ['project'],
  async read(env, space, id) {
    if (!id) return null;
    const row = await env.DB.prepare('SELECT id, name, who_they_are FROM customer_segments WHERE id = ? AND project_id = ?')
      .bind(id, space.projectId).first<Record<string, unknown>>();
    return row ? { type: 'customer_segments', id: Number(row.id), row } : null;
  },
  messages: (record) => ({ messages: [{ role: 'system', content: 'Draft who this segment is.' }, { role: 'user', content: String(record.row.name) }], guardText: String(record.row.name) }),
  parse: (out) => (out.trim() ? { column: 'who_they_are', value: out.trim() } : null),
};

/** A company control: drafts the company's one-line description. Reads only the space's own company. */
const COMPANY_CONTROL: PageControl = {
  page: STUDIO_PAGE, key: 'draft:company_line', label: 'Draft the company line', task: 'rail_write', scopes: ['company'],
  async read(env, space) {
    const row = await env.DB.prepare('SELECT id, company_name, description FROM company_profiles WHERE id = ?')
      .bind(space.companyId).first<Record<string, unknown>>();
    return row ? { type: 'company_profiles', id: Number(row.id), row } : null;
  },
  messages: (record) => ({ messages: [{ role: 'user', content: String(record.row.company_name) }], guardText: String(record.row.company_name) }),
  parse: (out) => (out.trim() ? { column: 'description', value: out.trim() } : null),
};

type Stub = { ok: boolean; refusal?: string; error?: string };

function fixture(opts: { ai?: boolean; quote?: Stub; run?: Stub & { output?: string }; duringRun?: (db: any) => void } = {}) {
  const db = migratedDatabase();
  db.exec(`
    INSERT INTO founders(id,name,email) VALUES (101,'Synthetic Ada','ada@example.invalid'),(102,'Synthetic Bo','bo@example.invalid');
    INSERT INTO users(id,name,email,role,founder_id,is_active) VALUES
      (11,'Synthetic Ada','ada@example.invalid','founder',101,1),(12,'Synthetic Bo','bo@example.invalid','founder',102,1);
    INSERT INTO company_profiles(id,uid,company_name,description) VALUES
      (901,'co-901','Synthetic Harbor Co','Before.'),(902,'co-902','Synthetic Kestrel Ltd','Theirs.');
    INSERT INTO user_company_links(uid,company_id,user_id) VALUES ('l-1',901,11),('l-2',902,12);
    INSERT INTO projects(id,name,founder_id,company_id) VALUES
      (41,'Synthetic Tidewell',101,901),(42,'Synthetic Lanternfish',101,901),(43,'Synthetic Quarry',102,902);
    INSERT INTO customer_segments(id,project_id,name,name_norm,who_they_are) VALUES
      (501,41,'Coastal clinics','coastal clinics','Before.'),(502,42,'Night-shift nurses','night-shift nurses',NULL),
      (503,43,'Quarry crews','quarry crews',NULL);
  `);
  const calls = { run: [] as any[], quote: [] as any[] };
  const quote = async (_env: any, input: any) => { calls.quote.push(input); return opts.quote ?? { ok: true, model: MODEL, hold_microusd: 1200 }; };
  const run = async (_env: any, input: any) => {
    calls.run.push(input);
    opts.duringRun?.(db);
    const r = opts.run ?? { ok: true, output: 'Synthetic owners of small coastal clinics.' };
    return r.ok ? { ok: true, output: (r as any).output, usageLogId: null, usage: { model: MODEL } } : { ok: false, refusal: r.refusal, error: r.error };
  };
  const env: any = { JWT_SECRET: SECRET, ENVIRONMENT: 'development', DB: d1Over(db), ...(opts.ai === false ? {} : { AI: { run: async () => { throw new Error('no model call in tests'); } } }) };
  const app = new Hono<any>();
  app.onError((e: any, c: any) => c.json({ detail: e.message }, 500));
  app.route('/api/ai/rail/proposals', proposalRoutes);
  app.route('/api/ai/rail', railRunRoutes({ run: run as any, quote: quote as any, controls: [SEGMENT_CONTROL, COMPANY_CONTROL] }));
  app.route('/api/ai', aiRoutes);
  const call = async (who: number, method: string, path: string, body?: unknown, support = false) => {
    const jwt = await new SignJWT({ user_id: who, role: 'founder', ...(support ? { impersonated_by: 12 } : {}) })
      .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const r = await app.request(path, { method, headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }, env);
    const text = await r.text();
    const events = (r.headers.get('content-type') || '').startsWith('text/event-stream')
      ? text.trim().split('\n\n').map((b) => ({ event: /^event: (.+)$/m.exec(b)![1], data: JSON.parse(/^data: (.+)$/m.exec(b)![1]) }))
      : [];
    return { status: r.status, text, body: (() => { try { return JSON.parse(text); } catch { return null; } })(), done: events.find((e) => e.event === 'done')?.data, meta: events.find((e) => e.event === 'meta')?.data };
  };
  const records = () => JSON.stringify([
    db.prepare('SELECT id, who_they_are FROM customer_segments ORDER BY id').all(),
    db.prepare('SELECT id, description FROM company_profiles ORDER BY id').all(),
  ]);
  const proposals = () => db.prepare('SELECT user_id, rail_page, rail_option, record_ref, status, payload_json FROM ai_rail_proposals ORDER BY id').all() as any[];
  const quotes = () => db.prepare('SELECT * FROM ai_rail_quotes ORDER BY id').all() as any[];
  const fund = (user: number, micro = 5_000_000) => db.prepare('INSERT INTO ai_topup_accounts(user_id,balance_microusd) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET balance_microusd = excluded.balance_microusd').run(user, micro);
  return { db, call, calls, records, proposals, quotes, fund };
}

const P41 = { scope: 'project', id: 41 };
const P42 = { scope: 'project', id: 42 };
const C901 = { scope: 'company', id: 901 };
const quoteSegment = (f: any, space: any, record: number, who = 11) => f.call(who, 'POST', '/api/ai/rail/quote', { page: SEGMENT_PAGE, control: 'draft:segment_who', space, record });
const runSegment = (f: any, quote: string | undefined, space: any, who = 11) => f.call(who, 'POST', '/api/ai/rail/run', { page: SEGMENT_PAGE, option: 'control:draft:segment_who', ...(quote ? { quote } : {}), space });

// ================================================================ pins

test('a pin is the member\'s own, per page: set, read with the page, never another member\'s or another page\'s, cleared', async () => {
  const f = fixture();
  const set = await f.call(11, 'PUT', '/api/ai/rail/pin', { page: 'Super Admin · Security', pinned: true });
  assert.deepEqual([set.status, set.body], [200, { ok: true, page: 'Super Admin · Security', pinned: true }]);
  assert.equal((await f.call(11, 'GET', `/api/ai/rail?page=${encodeURIComponent('Super Admin · Security')}`)).body.pinned, true);
  assert.equal((await f.call(11, 'GET', `/api/ai/rail?page=${encodeURIComponent('Super Admin · Revenue')}`)).body.pinned, false, 'another page');
  assert.equal((await f.call(12, 'GET', `/api/ai/rail?page=${encodeURIComponent('Super Admin · Security')}`)).body.pinned, false, 'another member');
  const row = f.db.prepare('SELECT user_id, section, task, model, mode FROM ai_rail_preferences').all().map((x: any) => ({ ...x }));
  assert.deepEqual(row, [{ user_id: 11, section: 'super admin · security', task: RAIL_PIN_TASK, model: null, mode: null }]);
  // A pin is not a pick and not the switch.
  assert.deepEqual((await f.call(11, 'GET', '/api/ai/rail-preferences')).body, { ok: true, modes: {}, models: {} });
  const off = await f.call(11, 'PUT', '/api/ai/rail/pin', { page: 'Super Admin · Security', pinned: false });
  assert.equal(off.body.pinned, false);
  assert.equal((await f.call(11, 'GET', `/api/ai/rail?page=${encodeURIComponent('Super Admin · Security')}`)).body.pinned, false);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM ai_rail_preferences').get().n, 0);
  assert.equal((await f.call(11, 'PUT', '/api/ai/rail/pin', { page: 'Nowhere', pinned: true })).status, 404);
  assert.equal((await f.call(11, 'PUT', '/api/ai/rail/pin', { page: 'Super Admin · Security', pinned: 'yes' })).body.error, 'invalid_pin');
});

// ================================================================ availability

test('availability: available with a model, the page on and allowance left; each failing check is named', async () => {
  const f = fixture();
  f.fund(11);
  const page = encodeURIComponent(SEGMENT_PAGE);
  const ok = await f.call(11, 'GET', `/api/ai/rail/availability?page=${page}`);
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual([ok.body.available, ok.body.state, ok.body.code], [true, 'available', null]);
  assert.equal(ok.body.checks.provider.ok, true);
  assert.equal(ok.body.checks.allowance.left_microusd > 0, true);

  await f.call(11, 'PUT', '/api/ai/rail/mode', { page: SEGMENT_PAGE, mode: 'manual' });
  const off = await f.call(11, 'GET', `/api/ai/rail/availability?page=${page}`);
  assert.deepEqual([off.body.available, off.body.state, off.body.code, off.body.message], [false, 'off', 'assist_off', AVAILABILITY_SENTENCES.assist_off]);
  // The switch is the member's own: another member on the same page is not off.
  f.fund(12);
  assert.equal((await f.call(12, 'GET', `/api/ai/rail/availability?page=${page}`)).body.state, 'available');
});

test('availability: no provider configured reads unavailable, in words; never available', async () => {
  const f = fixture({ ai: false });
  f.fund(11);
  const r = await f.call(11, 'GET', `/api/ai/rail/availability?page=${encodeURIComponent(SEGMENT_PAGE)}`);
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.available, r.body.state, r.body.code], [false, 'unavailable', 'provider_unavailable']);
  assert.equal(r.body.message, 'No model for this page is switched on right now. Everything on this page still works.');
  assert.equal(r.body.checks.page.ok, true, 'the other checks are still said');
});

test('availability: an allowance with nothing left is named', async () => {
  const f = fixture();
  f.fund(11, 0);
  const r = await f.call(11, 'GET', `/api/ai/rail/availability?page=${encodeURIComponent(SEGMENT_PAGE)}`);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.body.available, r.body.state, r.body.code], [false, 'unavailable', 'allowance_spent']);
  assert.deepEqual(r.body.checks.allowance, { ok: false, code: 'allowance_spent', message: AVAILABILITY_SENTENCES.allowance_spent, left_microusd: 0 });
  assert.deepEqual([r.body.checks.provider.ok, r.body.checks.page.ok], [true, true]);
  assert.equal(allowanceLeft({ monthly_microusd: 100, month_spend_microusd: 60, month_reserved_microusd: 40, balance_microusd: 30, topup_reserved_microusd: 10 }), 20, 'paid balance still counts');
  assert.equal(allowanceLeft({ monthly_microusd: 100, daily_capped: true, daily_microusd: 10, day_spend_microusd: 4 }), 6, 'a daily cap bounds the included part');
});

test('availability refuses on a storage failure: 503 with available false, for the switch and for the allowance', async () => {
  const broken: Record<string, string> = {
    page: 'ALTER TABLE ai_rail_preferences RENAME COLUMN mode TO mode_gone',
    allowance: 'ALTER TABLE ai_topup_accounts RENAME TO ai_topup_accounts_gone',
  };
  for (const [check, sql] of Object.entries(broken)) {
    const f = fixture();
    f.fund(11);
    f.db.exec(sql);
    const r = await f.call(11, 'GET', `/api/ai/rail/availability?page=${encodeURIComponent(SEGMENT_PAGE)}`);
    assert.equal(r.status, 503, `${check}: ${r.text}`);
    assert.deepEqual([r.body.error, r.body.available, r.body.state, r.body.unreadable], ['availability_unreadable', false, 'unavailable', check]);
    assert.equal(r.body.message, AVAILABILITY_SENTENCES.availability_unreadable);
  }
});

// ================================================================ quote and run

test('a quote prices the run in the selected space and changes nothing; the run files exactly one proposal there', async () => {
  const f = fixture();
  const before = f.records();
  const q = await quoteSegment(f, P41, 501);
  assert.equal(q.status, 200, q.text);
  assert.deepEqual({ ...q.body.quote, uid: 'x', expires_at: 'x' }, {
    uid: 'x', page: SEGMENT_PAGE, control: 'draft:segment_who', label: 'Draft who they are',
    space: { scope: 'project', id: 41, name: 'Synthetic Tidewell' }, record: { type: 'customer_segments', id: 501 },
    model: MODEL, hold_microusd: 1200, expires_at: 'x',
  });
  assert.equal(f.records(), before, 'a quote writes no record');
  assert.equal(f.proposals().length, 0, 'and no proposal');
  assert.equal(f.calls.run.length, 0, 'and runs nothing');
  assert.deepEqual(f.calls.quote[0].rail, { page: SEGMENT_PAGE, option: 'control:draft:segment_who', record: 'customer_segments:501' });

  const r = await runSegment(f, q.body.quote.uid, P41);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.meta, { model: MODEL, hold_microusd: 1200, quote: q.body.quote.uid, space: { scope: 'project', id: 41, name: 'Synthetic Tidewell' } });
  assert.equal(f.calls.run[0].model, MODEL, 'the run is pinned to the quoted model');
  assert.equal(f.calls.run[0].idempotencyKey, `rail-quote:${q.body.quote.uid}`);
  assert.deepEqual(r.done.space, { scope: 'project', id: 41, name: 'Synthetic Tidewell' });
  assert.equal(r.done.proposals.length, 1);
  const rows = f.proposals();
  assert.equal(rows.length, 1, 'exactly one proposal row');
  assert.deepEqual([rows[0].user_id, rows[0].rail_page, rows[0].rail_option, rows[0].record_ref, rows[0].status], [11, SEGMENT_PAGE, 'control:draft:segment_who', 'customer_segments:501', 'proposed']);
  const payload = JSON.parse(rows[0].payload_json);
  assert.deepEqual([payload.space, payload.value, payload.quote], [{ scope: 'project', id: 41 }, 'Synthetic owners of small coastal clinics.', q.body.quote.uid]);
  assert.equal(f.records(), before, 'the run writes no record');
});

test('no run without a fresh quote: none, an unknown one, a used one, an expired one, another member\'s', async () => {
  const f = fixture();
  assert.deepEqual([(await runSegment(f, undefined, P41)).status, (await runSegment(f, undefined, P41)).body.error], [409, 'quote_required']);
  assert.equal((await runSegment(f, 'not-a-quote', P41)).body.error, 'quote_stale');
  const q = await quoteSegment(f, P41, 501);
  assert.equal((await runSegment(f, q.body.quote.uid, P41, 12)).body.error, 'quote_stale', 'another member cannot use it');
  assert.equal((await runSegment(f, q.body.quote.uid, P41)).status, 200);
  const again = await runSegment(f, q.body.quote.uid, P41);
  assert.deepEqual([again.status, again.body.error, again.body.message], [409, 'quote_stale', CONTROL_SENTENCES.quote_stale]);
  const old = await quoteSegment(f, P41, 501);
  f.db.prepare("UPDATE ai_rail_quotes SET expires_at = datetime('now', '-1 minute') WHERE uid = ?").run(old.body.quote.uid);
  assert.equal((await runSegment(f, old.body.quote.uid, P41)).body.error, 'quote_stale', 'expired');
  assert.equal(f.calls.run.length, 1, 'one run in all');
  assert.equal(f.proposals().length, 1);
});

test('switching between two projects: the quote and its proposal stay in the project they were made in', async () => {
  const f = fixture();
  const q41 = await quoteSegment(f, P41, 501);
  const moved = await runSegment(f, q41.body.quote.uid, P42);
  assert.deepEqual([moved.status, moved.body.error, moved.body.message], [409, 'space_changed', CONTROL_SENTENCES.space_changed]);
  assert.equal(f.calls.run.length, 0, 'nothing ran');
  // Project 42's space never reads project 41's segment.
  const across = await quoteSegment(f, P42, 501);
  assert.deepEqual([across.status, across.body.error, across.body.message], [404, 'record_not_found', CONTROL_SENTENCES.record_not_found]);
  assert.equal(CONTROL_SENTENCES.record_not_found, 'That record is not in this company or project.');
  const q42 = await quoteSegment(f, P42, 502);
  assert.deepEqual(q42.body.quote.space, { scope: 'project', id: 42, name: 'Synthetic Lanternfish' });
  const r = await runSegment(f, q42.body.quote.uid, P42);
  assert.equal(r.status, 200, r.text);
  const rows = f.proposals();
  assert.deepEqual(rows.map((p) => [p.record_ref, JSON.parse(p.payload_json).space]), [['customer_segments:502', { scope: 'project', id: 42 }]]);
  // Another member's project is refused before any read.
  assert.deepEqual([(await quoteSegment(f, { scope: 'project', id: 43 }, 503)).status], [403]);
});

test('switching between a project and its company: each control stays in its own kind of space', async () => {
  const f = fixture();
  const wrong = await quoteSegment(f, C901, 501);
  assert.deepEqual([wrong.status, wrong.body.error], [400, 'space_not_offered']);
  const qc = await f.call(11, 'POST', '/api/ai/rail/quote', { page: STUDIO_PAGE, control: 'draft:company_line', space: C901 });
  assert.equal(qc.status, 200, qc.text);
  assert.deepEqual([qc.body.quote.space, qc.body.quote.record], [{ scope: 'company', id: 901, name: 'Synthetic Harbor Co' }, { type: 'company_profiles', id: 901 }]);
  const inProject = await f.call(11, 'POST', '/api/ai/rail/run', { page: STUDIO_PAGE, option: 'control:draft:company_line', quote: qc.body.quote.uid, space: P41 });
  assert.deepEqual([inProject.status, inProject.body.error], [409, 'space_changed'], 'a company price is not a project price');
  const qc2 = await f.call(11, 'POST', '/api/ai/rail/quote', { page: STUDIO_PAGE, control: 'draft:company_line', space: C901 });
  const r = await f.call(11, 'POST', '/api/ai/rail/run', { page: STUDIO_PAGE, option: 'control:draft:company_line', quote: qc2.body.quote.uid, space: C901 });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(f.proposals().map((p) => [p.record_ref, JSON.parse(p.payload_json).space]), [['company_profiles:901', { scope: 'company', id: 901 }]]);
  const other = await f.call(11, 'POST', '/api/ai/rail/quote', { page: STUDIO_PAGE, control: 'draft:company_line', space: { scope: 'company', id: 902 } });
  assert.deepEqual([other.status, other.body.error], [403, 'space_not_member']);
});

test('a space lost after the quote is refused at the run, and nothing runs', async () => {
  const f = fixture();
  const q = await f.call(11, 'POST', '/api/ai/rail/quote', { page: STUDIO_PAGE, control: 'draft:company_line', space: C901 });
  f.db.prepare('DELETE FROM user_company_links WHERE user_id = 11').run();
  const r = await f.call(11, 'POST', '/api/ai/rail/run', { page: STUDIO_PAGE, option: 'control:draft:company_line', quote: q.body.quote.uid, space: C901 });
  assert.deepEqual([r.status, r.body.error], [403, 'space_access_lost']);
  assert.equal(f.calls.run.length, 0);
});

test('the record changes only after Accept: not on quote, run or Accept itself, and never over a record changed during the run', async () => {
  const f = fixture();
  const before = f.records();
  const q = await quoteSegment(f, P41, 501);
  const r = await runSegment(f, q.body.quote.uid, P41);
  const uid = r.done.proposals[0].uid;
  assert.equal(f.records(), before);
  const kept = await f.call(11, 'POST', `/api/ai/rail/proposals/${uid}/decide`, { decision: 'accept' });
  assert.equal(kept.status, 200, kept.text);
  assert.equal(kept.body.proposal.status, 'accepted');
  assert.equal(f.records(), before, 'Accept keeps the value; the record\'s own Save writes it (D780)');
  // The member's Save, through the record's writer, with the kept value: only now does the record change.
  const value = kept.body.proposal.payload.value;
  f.db.prepare('UPDATE customer_segments SET who_they_are = ? WHERE id = 501 AND project_id = 41').run(value);
  assert.notEqual(f.records(), before);
  assert.equal(f.db.prepare('SELECT who_they_are FROM customer_segments WHERE id = 501').get().who_they_are, value);

  // A record someone changes while the run reads it: nothing is proposed over the new value.
  const g = fixture({ duringRun: (db) => db.prepare("UPDATE customer_segments SET who_they_are = 'Someone else wrote this.' WHERE id = 501").run() });
  const gq = await quoteSegment(g, P41, 501);
  const gr = await runSegment(g, gq.body.quote.uid, P41);
  assert.deepEqual([gr.done.proposals, gr.done.dropped], [[], [{ field: '', why: 'record_changed' }]]);
  assert.equal(g.proposals().length, 0);
});

test('budget and refusal paths match rail_run: a refused quote stores nothing; a refused run proposes nothing', async () => {
  const f = fixture({ quote: { ok: false, refusal: 'assist_off' } });
  const q = await quoteSegment(f, P41, 501);
  assert.deepEqual([q.status, q.body.error, q.body.message], [403, 'assist_off', 'AI assistance is off on this page.']);
  assert.equal(f.quotes().length, 0);

  const g = fixture({ run: { ok: false, refusal: 'budget_user_month' } });
  const before = g.records();
  const gq = await quoteSegment(g, P41, 501);
  const r = await runSegment(g, gq.body.quote.uid, P41);
  assert.equal(r.status, 200);
  assert.deepEqual([r.done.refusal.status, r.done.refusal.code, r.done.proposals], [402, 'budget_user_month', []]);
  assert.equal(g.proposals().length, 0);
  assert.equal(g.records(), before);
  assert.equal((await runSegment(g, gq.body.quote.uid, P41)).body.error, 'quote_stale', 'a refused run used its quote: press again for a new price');
});

test('refused before any read: an unknown control, a support session, a bad space; the registry ships empty', async () => {
  const f = fixture();
  assert.equal((await f.call(11, 'POST', '/api/ai/rail/quote', { page: SEGMENT_PAGE, control: 'draft:nothing', space: P41, record: 501 })).body.error, 'unknown_control');
  // #9184: a body that is not a JSON object is 400, not a quote and not a 500.
  for (const bad of [null, [SEGMENT_PAGE]]) {
    const r = await f.call(11, 'POST', '/api/ai/rail/quote', bad);
    assert.deepEqual([r.status, r.body.error], [400, 'body_not_object']);
  }
  assert.equal(f.quotes().length, 0);
  const support = await f.call(11, 'POST', '/api/ai/rail/quote', { page: SEGMENT_PAGE, control: 'draft:segment_who', space: P41, record: 501 }, true);
  assert.deepEqual([support.status, support.body.error, support.body.message], [403, 'support_session_refused', CONTROL_SENTENCES.support_session_refused]);
  assert.equal((await f.call(11, 'POST', '/api/ai/rail/quote', { page: SEGMENT_PAGE, control: 'draft:segment_who', space: { scope: 'team', id: 1 }, record: 501 })).body.error, 'space_invalid');
  assert.equal((await runSegment(f, 'x', { scope: 'project' })).body.error, 'space_invalid');
  assert.equal(f.calls.quote.length + f.calls.run.length, 0);
  assert.deepEqual(PAGE_CONTROLS.filter((x) => x.page === 'Founder · Grow').map((x) => `${x.page} ${x.key}`), ['Founder · Grow summarise:channels', 'Founder · Grow draft:pricing_test'], 'each surface registers its own controls (D4865)');
  assert.equal(controlFor([SEGMENT_CONTROL], SEGMENT_PAGE.toUpperCase(), 'draft:segment_who'), SEGMENT_CONTROL);
  assert.equal(controlFor([SEGMENT_CONTROL], SEGMENT_PAGE, 'Draft:Segment'), null);
});
