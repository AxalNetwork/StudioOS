/**
 * D7512 (#7512, boards RAC16, RAC20, RAC20C) — Calls follow-through's three ✦ page controls through the real rail
 * routes: what the model is told (never who), who may ask, answers held to the rows and figures given, and that no
 * quote, run, refusal, Keep or Discard changes the call.
 *
 * On the migrated schema with invented members and calls (`.invalid` addresses). The model runner is a stub; one
 * test prices with the real quoter. No model is called.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/call_page_controls_7512.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { railRunRoutes } from '../src/routes/rail_run.ts';
import proposalRoutes from '../src/routes/ai_rail_proposals.ts';
import { CALLS_PAGE, MAX_CALL_ROWS } from '../src/services/callPageControls.ts';
import { MAX_PAYLOAD_CHARS } from '../src/services/railProposals.ts';

const SECRET = 'synthetic-call-controls-7512-'.repeat(3);
test.before(() => test.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-24T12:00:00Z') }));
test.after(() => { test.mock.timers.reset(); removeMigratedDatabases(); });
const REMIND = 'propose:reminders'; const TERMS = 'draft:call_terms'; const LEAVE = 'propose:leave_out';

/**
 * 11 owns venture 41; 12 is its accepted co-founder; 13 owns venture 43; 14 is an admin.
 * Call 1 (41, open): r1 opened; r2 not opened; r3 a match, not opened; r4 answered; r5 reminded twice; r6 reminded yesterday.
 * Call 2 (41, closed): r21 and r22 never opened; r23 opened; r24 not delivered; r25 never opened, account paused.
 * Call 3 (41, a draft started from call 2). Call 9 (43, open). Call 10 (44, open), a second venture 11 owns.
 */
function fixture(opts: { output?: string; refuse?: boolean; realQuote?: boolean; on?: boolean; duringRun?: (db: any) => void } = {}) {
  const db = migratedDatabase();
  db.exec(`
    INSERT INTO founders(id,name,email) VALUES (101,'Ada','ada@example.invalid'),(102,'Bo','bo@example.invalid'),(103,'Cy','cy@example.invalid');
    INSERT INTO users(id,name,email,role,founder_id,is_active,kyc_status) VALUES
      (11,'Ada','ada@example.invalid','founder',101,1,'approved'),(12,'Bo','bo@example.invalid','founder',102,1,'approved'),
      (13,'Cy','cy@example.invalid','founder',103,1,'approved'),(14,'Dee','dee@example.invalid','admin',NULL,1,'approved');
    INSERT INTO projects(id,uid,name,founder_id) VALUES (41,'tidewell','Tidewell',101),(43,'quarry','Quarry',103),(44,'second','Second',101);
    INSERT INTO project_members(project_id,user_id,role,status) VALUES (41,12,'cofounder','accepted');`);
  const investor = db.prepare("INSERT INTO users(id,name,email,role,is_active,kyc_status) VALUES (?,?,?,'investor',?,'approved')");
  for (let i = 201; i <= 225; i += 1) investor.run(i, `Secretname${i}`, `inv${i}@example.invalid`, i === 225 ? 0 : 1);
  const call = db.prepare(`INSERT INTO round_calls(id,uid,project_id,name,amount_cents,instrument,terms,minimum_cheque_cents,target_close,stage,sector,state,terms_hash,created_by,sent_at,closed_at,valuation_cap_cents,source_call_id)
    VALUES (?,?,?,?,50000000,'safe',?,2500000,?,'seed','climate',?,'h',11,?,?,800000000,?)`);
  call.run(1, 'open', 41, 'Bridge', 'Plain terms.', '2027-01-15', 'sent', '2026-12-10', null, null);
  call.run(2, 'closed', 41, 'Seed extension', 'A SAFE at an $8,000,000 cap with a $25,000 minimum, closing 12 October 2026.', '2026-10-12', 'closed', '2026-10-01', '2026-10-12', null);
  call.run(3, 'draft', 41, 'Next', 'Plain terms.', '2027-02-15', 'draft', null, null, 2);
  call.run(9, 'theirs', 43, 'Theirs', 'Plain terms.', '2027-01-15', 'sent', '2026-12-10', null, null);
  call.run(10, 'second', 44, 'Second', 'Plain terms.', '2027-01-15', 'sent', '2026-12-10', null, null);
  const rec = db.prepare("INSERT INTO round_call_recipients(id,call_id,investor_user_id,origin,match_reasons_json,opened_at,responded_at,delivery_state,last_reminded_at,reminder_count) VALUES (?,?,?,?,?,?,?,?,?,?)");
  rec.run(1, 1, 201, 'chosen', '[]', '2026-12-11', null, 'notified', null, 0);
  rec.run(2, 1, 202, 'chosen', '[]', null, null, 'notified', '2026-12-15T00:00:00.000Z', 1);
  rec.run(3, 1, 203, 'match', '["Secretsector"]', null, null, 'notified', null, 0);
  rec.run(4, 1, 204, 'chosen', '[]', '2026-12-11', '2026-12-12', 'notified', null, 0);
  rec.run(5, 1, 205, 'chosen', '[]', null, null, 'notified', '2026-12-15T00:00:00.000Z', 2);
  rec.run(6, 1, 206, 'chosen', '[]', null, null, 'notified', '2026-12-23T12:00:00.000Z', 1);
  rec.run(21, 2, 221, 'chosen', '[]', null, null, 'notified', null, 0);
  rec.run(22, 2, 222, 'chosen', '[]', null, null, 'notified', '2026-10-05T00:00:00.000Z', 1);
  rec.run(23, 2, 223, 'chosen', '[]', '2026-10-02', null, 'notified', null, 0);
  rec.run(24, 2, 224, 'chosen', '[]', null, null, 'not_delivered', null, 0);
  rec.run(25, 2, 225, 'chosen', '[]', null, null, 'notified', null, 0);
  rec.run(92, 10, 211, 'chosen', '[]', '2026-12-11', null, 'notified', null, 0);
  rec.run(91, 9, 210, 'chosen', '[]', '2026-12-11', null, 'notified', null, 0);
  const prospect = db.prepare("INSERT INTO raise_prospects(id,uid,project_id,name,email,stage) VALUES (?,?,41,?,?,'contacted')");
  for (let i = 221; i <= 225; i += 1) prospect.run(i + 300, `p${i}`, `Secretname${i}`, `inv${i}@example.invalid`);
  const calls = { run: [] as any[], quote: [] as any[] };
  const quote = async (_env: any, input: any) => { calls.quote.push(input); return { ok: true, model: 'synthetic', hold_microusd: 1200 }; };
  const run = async (_env: any, input: any) => {
    calls.run.push(input); opts.duringRun?.(db);
    return opts.refuse ? { ok: false, refusal: 'model_unavailable', error: 'synthetic' } : { ok: true, output: opts.output ?? '{"pick":["R1"],"why":"Opened some days ago."}', usageLogId: null, usage: { model: 'synthetic' } };
  };
  const env: any = { JWT_SECRET: SECRET, ENVIRONMENT: 'development', DB: d1Over(db), ROUND_CALLS_ENABLED: opts.on === false ? 'false' : 'true', AI: { run: async () => { throw new Error('no model call in tests'); } } };
  const app = new Hono<any>();
  app.onError((e: any, c: any) => c.json({ detail: e.message }, e.status ?? 500));
  app.route('/api/ai/rail/proposals', proposalRoutes);
  app.route('/api/ai/rail', railRunRoutes({ run: run as any, ...(opts.realQuote ? {} : { quote: quote as any }) }));
  const roles: Record<number, string> = { 14: 'admin' };
  const send = async (who: number, path: string, body?: unknown) => {
    const jwt = await new SignJWT({ user_id: who, role: roles[who] ?? 'founder' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const r = await app.request(path, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }, env);
    const text = await r.text();
    const done = /event: done\ndata: (.+)/.exec(text)?.[1];
    return { status: r.status, text, body: (() => { try { return JSON.parse(text); } catch { return null; } })(), done: done ? JSON.parse(done) : null };
  };
  const quoteFor = (control: string, record: number, who = 11, project = 41) => send(who, '/api/ai/rail/quote', { page: CALLS_PAGE, control, space: { scope: 'project', id: project }, record });
  const press = async (control: string, record: number, who = 11) => {
    const q = await quoteFor(control, record, who);
    assert.equal(q.status, 200, q.text);
    return send(who, '/api/ai/rail/run', { page: CALLS_PAGE, option: `control:${control}`, quote: q.body.quote.uid, space: { scope: 'project', id: 41 } });
  };
  /** Everything a reminder, a draft, an audience or a commitment would change. */
  const board = () => JSON.stringify(['round_calls', 'round_call_recipients', 'raise_prospects', 'round_call_exports', 'notifications_inbox']
    .map((t) => db.prepare(`SELECT * FROM ${t} ORDER BY id`).all()));
  const proposals = () => db.prepare('SELECT * FROM ai_rail_proposals ORDER BY id').all() as any[];
  return { db, send, calls, quoteFor, press, board, proposals };
}
const told = (input: any) => input.messages.map((m: any) => m.content).join('\n');
const nobody = (text: string) => assert.doesNotMatch(text, /Secretname|Secretsector|example\.invalid|\b2[02]\d\b(?!-)/);

test('who to remind: the model sees dates by row, never who; the proposal names the rows it came from', async () => {
  const f = fixture({ output: 'Here you go: {"pick":["R1","R3"],"why":"One opened it and has not answered."}' });
  const before = f.board();
  const r = await f.press(REMIND, 1);
  const facts = told(f.calls.run[0]);
  assert.match(facts, /R1: opened on 2026-12-11, not answered; never reminded\nR2: not opened; reminded 1 time, last on 2026-12-15\nR3: not opened; never reminded$/);
  assert.match(facts, /Today: 2026-12-24\. The call was sent on 2026-12-10 and closes on 2027-01-15\./);
  nobody(facts); nobody(f.calls.run[0].guardText);
  const p = r.done.proposals[0];
  assert.deepEqual([p.record, p.title, p.picks, p.why], ['round_calls:1', 'Who to remind', [1, 3], 'One opened it and has not answered.']);
  assert.deepEqual(p.rows.map((x: any) => [x.recipient_id, x.group, x.opened_at]), [[1, 'opened_unanswered', '2026-12-11'], [3, 'not_opened', null]]);
  assert.equal(p.value, 'Tick 2 of the 3 who can be reminded: 1 opened and not answered, 1 not opened or not delivered.');
  nobody(f.proposals()[0].payload_json);
  // Keep and Discard decide the proposal; the call, its reminders and its notices stay as they were.
  assert.equal((await f.send(11, `/api/ai/rail/proposals/${p.uid}/decide`, { decision: 'accept' })).status, 200);
  assert.equal(f.board(), before);
});

test('an answer naming a row it was not given, or none, proposes nothing', async () => {
  for (const output of ['{"pick":["R1","R4"],"why":"x"}', '{"pick":["R0"]}', '{"pick":[]}', '{"pick":[1]}', '{"pick":["Secretname201"]}', 'Remind everyone.', '{"pick":']) {
    const f = fixture({ output }); const before = f.board();
    const r = await f.press(REMIND, 1);
    assert.deepEqual([r.done.proposals, r.done.dropped[0].why, f.proposals().length], [[], 'unreadable_answer', 0], output);
    assert.equal(f.board(), before);
  }
});

test('a reason the founder cannot check is left out; the rows stay', async () => {
  for (const why of ['R1 opened it.', 'They opened it 9 times.', 'x'.repeat(301), 7]) {
    const r = await fixture({ output: JSON.stringify({ pick: ['R1', 'R1'], why }) }).press(REMIND, 1);
    assert.deepEqual([r.done.proposals[0].why, r.done.proposals[0].picks], [null, [1]], String(why).slice(0, 20));
  }
});

test('only the owner is offered reminders and the audience; a co-founder may draft terms; anyone else finds no call', async () => {
  const f = fixture();
  assert.equal((await f.quoteFor(TERMS, 2, 12)).status, 200, 'an accepted co-founder may start a new call');
  const priced = f.calls.quote.length;
  assert.deepEqual([(await f.quoteFor(REMIND, 1, 12)).body.error, (await f.quoteFor(LEAVE, 3, 12)).body.error], ['record_not_found', 'record_not_found']);
  assert.equal((await f.quoteFor(REMIND, 1, 13)).status, 403, 'another founder is not in the venture');
  for (const c of [[REMIND, 1], [TERMS, 2], [LEAVE, 3]] as const) assert.ok([403, 404].includes((await f.quoteFor(c[0], c[1], 14)).status), 'an admin is not the founder');
  assert.equal((await f.quoteFor(REMIND, 9)).body.error, 'record_not_found', 'another venture\'s call');
  assert.equal((await f.quoteFor(REMIND, 10)).body.error, 'record_not_found', 'their own other venture\'s call, from this one');
  assert.equal((await f.send(11, '/api/ai/rail/quote', { page: CALLS_PAGE, control: REMIND, space: { scope: 'project', id: 41 } })).body.error, 'record_not_found', 'no call named');
  assert.equal(f.calls.quote.length, priced, 'nothing refused was priced');
  assert.equal((await f.quoteFor(REMIND, 10, 11, 44)).status, 200);
  assert.equal((await fixture({ on: false }).quoteFor(REMIND, 1)).body.error, 'record_not_found', 'calls switched off');
});

test('an owner who loses the venture between the price and the run gets no run', async () => {
  const f = fixture();
  const q = await f.quoteFor(REMIND, 1, 11);
  f.db.exec('UPDATE projects SET founder_id = 103 WHERE id = 41');
  const r = await f.send(11, '/api/ai/rail/run', { page: CALLS_PAGE, option: `control:${REMIND}`, quote: q.body.quote.uid, space: { scope: 'project', id: 41 } });
  assert.deepEqual([r.status, f.calls.run.length, f.proposals().length], [403, 0, 0]);
});

test('nothing to propose is answered in words and never priced', async () => {
  const f = fixture();
  f.db.exec("UPDATE round_call_recipients SET reminder_count = 2 WHERE call_id = 1 AND responded_at IS NULL");
  const limit = await f.quoteFor(REMIND, 1);
  assert.deepEqual([limit.status, limit.body.error], [409, 'evidence_short']);
  assert.match(limit.body.message, /^Nobody can be reminded today: 5 recipients have not answered/);
  f.db.exec("UPDATE round_call_recipients SET responded_at = '2026-12-20' WHERE call_id = 1");
  assert.match((await f.quoteFor(REMIND, 1)).body.message, /^Everyone you asked has answered\./);
  assert.match((await f.quoteFor(REMIND, 2)).body.message, /^This call is closed\. Nobody can be reminded\./);
  f.db.exec("UPDATE round_calls SET target_close = '2026-12-23' WHERE id = 1");
  assert.match((await f.quoteFor(REMIND, 1)).body.message, /close date has passed/);
  f.db.exec("UPDATE round_call_recipients SET opened_at = '2026-10-03' WHERE call_id = 2");
  assert.match((await f.quoteFor(LEAVE, 3)).body.message, /^Every chosen investor who was told/);
  assert.match((await f.quoteFor(TERMS, 1)).body.message, /^Only a closed call/);
  f.db.exec("UPDATE round_calls SET terms = '  ' WHERE id = 2");
  assert.match((await f.quoteFor(TERMS, 2)).body.message, /no plain terms recorded/);
  assert.deepEqual([f.calls.quote.length, f.calls.run.length, f.proposals().length], [0, 0, 0]);
});

test('a refused run, and rows that changed while it ran, leave no proposal and the board as it was', async () => {
  const f = fixture({ refuse: true }); const before = f.board();
  const r = await f.press(REMIND, 1);
  assert.deepEqual([r.done.refusal.code, r.done.proposals, f.proposals().length, f.board() === before], ['model_unavailable', [], 0, true]);
  const g = fixture({ duringRun: (db) => db.exec("UPDATE round_call_recipients SET responded_at = '2026-12-24' WHERE id = 1") });
  assert.deepEqual([(await g.press(REMIND, 1)).done.dropped[0].why, g.proposals().length], ['record_changed', 0]);
});

test('who to leave out: told, never opened and still askable; not the undelivered, the paused or those who opened', async () => {
  const f = fixture({ output: '{"pick":["R2"],"why":"Reminded once and never opened it."}' }); const before = f.board();
  const r = await f.press(LEAVE, 3);
  const facts = told(f.calls.run[0]);
  assert.match(facts, /5 investors were chosen for it\.\nR1: not opened; never reminded\nR2: not opened; reminded 1 time, last on 2026-10-05$/);
  nobody(facts);
  const p = r.done.proposals[0];
  // The picks are the draft audience's own ids: pipeline lines, not recipients of the closed call.
  assert.deepEqual([p.picks, p.rows.map((x: any) => x.recipient_id), p.value], [[522], [22], 'Leave out 1 of the 2 who never opened the closed call.']);
  assert.equal(f.board(), before);
  assert.equal((await f.quoteFor(LEAVE, 1)).body.error, 'record_not_found', 'a call that was not started from another');
});

test('plain terms: only the call\'s own figures, and no date carried into the new call', async () => {
  const good = 'A SAFE at an $8,000,000 cap. The minimum is $25,000.';
  const f = fixture({ output: ` ${good}\n` }); const before = f.board();
  const r = await f.press(TERMS, 2);
  assert.match(told(f.calls.run[0]), /Minimum cheque: \$25,000\.00[\s\S]*Discount: not recorded/);
  assert.deepEqual([r.done.proposals[0].title, r.done.proposals[0].value], ['Plain terms', good]);
  assert.equal(f.board(), before);
  for (const output of ['A SAFE at a $9,000,000 cap.', 'A SAFE closing 12 October 2026.', 'Closes 2026-10-12.', 'Closes on Oct 12.', ' ', `A SAFE. ${'word '.repeat(400)}`]) {
    assert.equal((await fixture({ output }).press(TERMS, 2)).done.dropped[0]?.why, 'unreadable_answer', output.slice(0, 40));
  }
});

test('a call with many recipients: the first rows only, said so, and the proposal still fits its store', async () => {
  const all = JSON.stringify({ pick: Array.from({ length: MAX_CALL_ROWS }, (_, i) => `R${i + 1}`), why: 'x'.repeat(300) });
  const f = fixture({ output: all });
  for (let i = 0; i < 80; i += 1) {
    f.db.prepare("INSERT INTO users(id,name,email,role,is_active,kyc_status) VALUES (?,'Many',?,'investor',1,'approved')").run(1000 + i, `m${i}@example.invalid`);
    f.db.prepare("INSERT INTO round_call_recipients(id,call_id,investor_user_id,origin,match_reasons_json,opened_at,delivery_state,last_reminded_at,reminder_count) VALUES (?,1,?,'chosen','[]','2026-12-11','notified','2026-12-15',1)").run(100000 + i, 1000 + i);
  }
  const r = await f.press(REMIND, 1);
  assert.match(told(f.calls.run[0]), /These are the first 40 of 83\.$/);
  assert.equal(r.done.proposals[0].picks.length, MAX_CALL_ROWS);
  assert.ok(f.proposals()[0].payload_json.length < MAX_PAYLOAD_CHARS, String(f.proposals()[0].payload_json.length));
});

test('the real quoter prices all three controls on this page', async () => {
  const f = fixture({ realQuote: true });
  f.db.exec('INSERT INTO ai_topup_accounts(user_id,balance_microusd) VALUES (11,5000000)');
  for (const [control, record] of [[REMIND, 1], [TERMS, 2], [LEAVE, 3]] as const) {
    const q = await f.quoteFor(control, record);
    assert.equal(q.status, 200, `${control}: ${q.text}`);
    assert.ok(q.body.quote.model && q.body.quote.hold_microusd > 0, control);
  }
});
