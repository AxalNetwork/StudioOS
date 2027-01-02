/**
 * D10958 (#10958, board INC19E) — "Tell me where my case is" through the real rail routes: what the model is told, that
 * HQ-only values reach neither the prompt, the answer nor the stored read-out, who may ask, answers held to the record,
 * and that no press changes the case.
 *
 * On the migrated schema with invented members and cases (`.invalid` addresses). The model runner is a stub; one test
 * uses the real runner with a failing model. No model is called.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/formation_page_controls_10958.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { railRunRoutes } from '../src/routes/rail_run.ts';
import { withGuard } from './_guard_stub.mjs';
import { __resetForTest } from '../src/services/aiRouter.ts';
import proposalRoutes from '../src/routes/ai_rail_proposals.ts';
import formationCases from '../src/routes/formation_cases.ts';
import { FORMATION_PAGE, MAX_READOUT_CHARS, MAX_REQUESTS } from '../src/services/formationPageControls.ts';

const SECRET = 'synthetic-case-readout-10958-'.repeat(3);
const KEY = 'read:formation_case';
const GOOD = 'Your case is at Being prepared since 3 Nov 2026, with your formation partner. 1 request is open: Proof of address, asked by your formation partner on 12 Nov 2026, due Fri 20 Nov 2026.';
test.after(() => removeMigratedDatabases());

type Opts = { stage?: string; waiting?: string; set?: string; output?: string; refuse?: boolean; duringRun?: (db: any) => void; realRun?: boolean; answers?: boolean; branch?: boolean };
/** 11 owns venture 41 (case 1); 12 is its accepted co-founder; 13 owns venture 43 (case 2); 14 is an admin; 11 edits company 61 (case 3). */
function fixture(o: Opts = {}) {
  __resetForTest();
  const db = migratedDatabase();
  db.exec(`
    INSERT INTO founders(id,name,email) VALUES (101,'Ada','ada@example.invalid'),(102,'Bo','bo@example.invalid'),(103,'Cy','cy@example.invalid');
    INSERT INTO users(id,name,email,role,founder_id,is_active,kyc_status) VALUES
      (11,'Ada','ada@example.invalid','founder',101,1,'approved'),(12,'Bo','bo@example.invalid','founder',102,1,'approved'),
      (13,'Cy','cy@example.invalid','founder',103,1,'approved'),(14,'Dee','dee@example.invalid','admin',NULL,1,'approved');
    INSERT INTO projects(id,uid,name,founder_id) VALUES (41,'tidewell','Tidewell',101),(43,'quarry','Quarry',103),(44,'second','Second',101);
    INSERT INTO company_profiles(id,uid,company_name) VALUES (61,'company-61','Tidewell Co');
    INSERT INTO user_company_links(uid,company_id,user_id,role_in_company,is_primary_admin) VALUES ('l1',61,11,'Owner',1),('l2',61,12,'Admin',0),('l3',61,13,'Member',0);
    INSERT INTO project_members(project_id,user_id,role,status) VALUES (41,12,'cofounder','accepted');`);
  const kase = db.prepare(`INSERT INTO formation_cases(id,uid,user_id,intent,project_id,track,stage,partner_id,waiting_on) VALUES (?,?,?,'convert_project',?,'v2',?,8877,?)`);
  kase.run(1, 'case-1', 11, 41, o.stage ?? 'preparing', o.waiting ?? 'partner');
  kase.run(2, 'case-2', 13, 43, 'preparing', 'partner');
  db.exec("INSERT INTO formation_cases(id,uid,user_id,intent,company_id,track,stage,waiting_on) VALUES (3,'case-3',11,'incorporate_company',61,'v2','preparing','partner')");
  const ev = db.prepare('INSERT INTO formation_case_events(case_id,at,party,kind,to_stage,visibility,detail_json) VALUES (?,?,?,?,?,?,?)');
  ev.run(1, '2026-11-01 09:00:00', 'hq', 'note', 'preparing', 'hq_only', '{"text":"SECRETNOTE hq"}');
  ev.run(1, '2026-11-02 12:00:00', 'system', 'stage', 'paid', 'all', '{}');
  ev.run(1, '2026-11-03 12:00:00', 'hq', 'stage', 'preparing', 'all', '{}');
  ev.run(1, '2026-11-04 09:00:00', 'partner', 'note', null, 'hq_partner', '{"text":"SECRETNOTE partner"}');
  ask(db, { uid: 'r1', kind: 'document', title: 'Proof of address', body: 'SECRETBODY', due_on: '2026-11-20', created_at: '2026-11-12 09:00:00', partner_reference: 'SECRETREF' });
  ask(db, { uid: 'rh', asked_of_party: 'hq', asked_of_user_id: 14, title: 'SECRETASK for HQ', created_at: '2026-11-05 09:00:00' });
  if (o.set) db.exec(o.set);
  const calls = { run: [] as any[], quote: [] as any[], model: [] as string[] };
  const quote = async (_e: any, input: any) => { calls.quote.push(input); return { ok: true, model: 'synthetic', hold_microusd: 1200 }; };
  const run = async (_e: any, input: any) => {
    calls.run.push(input); o.duringRun?.(db);
    return o.refuse ? { ok: false, refusal: 'model_unavailable', error: 'synthetic' } : { ok: true, output: o.output ?? GOOD, usageLogId: null, usage: { model: 'synthetic' } };
  };
  const env: any = { JWT_SECRET: SECRET, ENVIRONMENT: 'development', DB: d1Over(db), AI: withGuard({ run: async (model: string) => { calls.model.push(model); if (o.answers) return { response: GOOD, usage: { prompt_tokens: 100, completion_tokens: 50 } }; throw new Error('synthetic provider failure'); } }), ...(o.branch ? { BRANCH_CODE: 'br' } : {}) };
  const app = new Hono<any>();
  app.onError((e: any, c: any) => c.json({ detail: e.message }, e.status ?? 500));
  app.route('/api/ai/rail/proposals', proposalRoutes);
  app.route('/api/ai/rail', railRunRoutes(o.realRun ? {} : { run: run as any, quote: quote as any }));
  app.route('/api/formation/cases', formationCases);
  const send = async (who: number, path: string, body?: unknown, extra: object = {}) => {
    const jwt = await new SignJWT({ user_id: who, role: who === 14 ? 'admin' : 'founder', ...extra }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const r = await app.request(path, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }, env);
    const text = await r.text();
    const done = /event: done\ndata: (.+)/.exec(text)?.[1];
    return { status: r.status, text, body: (() => { try { return JSON.parse(text); } catch { return null; } })(), done: done ? JSON.parse(done) : null };
  };
  const P41 = { scope: 'project', id: 41 };
  const quoteFor = (record: unknown = 1, who = 11, space: object = P41, extra: object = {}) => send(who, '/api/ai/rail/quote', { page: FORMATION_PAGE, control: KEY, space, ...(record === undefined ? {} : { record }) }, extra);
  const press = async (record = 1, who = 11, space: object = P41) => {
    const q = await quoteFor(record, who, space);
    assert.equal(q.status, 200, q.text);
    return send(who, '/api/ai/rail/run', { page: FORMATION_PAGE, option: `control:${KEY}`, quote: q.body.quote.uid, space });
  };
  const cases = () => JSON.stringify(['formation_cases', 'formation_case_requests', 'formation_case_events', 'formation_filings', 'formation_case_stages', 'notifications_inbox']
    .map((t) => db.prepare(`SELECT * FROM ${t} ORDER BY id`).all()));
  const proposals = () => db.prepare('SELECT * FROM ai_rail_proposals ORDER BY id').all() as any[];
  return { db, send, calls, quoteFor, press, cases, proposals };
}
function ask(db: any, o: Record<string, unknown>) {
  const r: Record<string, any> = { case_id: 1, asked_by_party: 'partner', asked_by_user_id: 9901, asked_of_party: 'founder', asked_of_user_id: 11, kind: 'document', state: 'open', prior_waiting_on: 'partner', prior_case_revision: 1, ...o };
  const k = Object.keys(r);
  db.prepare(`INSERT INTO formation_case_requests(${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`).run(...Object.values(r));
}
const told = (input: any) => input.messages.map((m: any) => m.content).join('\n');
const facts = (input: any) => input.messages.at(-1).content;
/** The facts of case 1 in `o`'s state, as the model would be told them. */
const factsOf = async (o: Opts = {}) => { const f = fixture({ ...o, output: 'x' }); await f.press(); return facts(f.calls.run[0]); };

test('the read-out: the founder\u2019s recorded step, holder and requests, and one stored note', async () => {
  const f = fixture(); const before = f.cases();
  const r = await f.press();
  assert.equal(facts(f.calls.run[0]), 'Step: Being prepared (step 5 of 8), since 3 Nov 2026\nWho has the case: With your formation partner\nOpen requests: 1, 1 waiting for you\nRequest 1: "Proof of address", asked by your formation partner on 12 Nov 2026, due Fri 20 Nov 2026');
  const p = r.done.proposals[0];
  assert.deepEqual([p.record, p.title, p.value], ['formation_cases:1', 'Where your case is', GOOD]);
  assert.equal(f.proposals().length, 1);
  assert.equal((await f.send(11, `/api/ai/rail/proposals/${p.uid}/decide`, { decision: 'accept' })).status, 200);
  assert.equal(f.cases(), before, 'neither the run nor Keep changes the case');
});

test('HQ-only values reach neither the prompt, the guard text, the stream nor the stored read-out', async () => {
  const planted = `UPDATE formation_cases SET hold_reason = 'SECRETHOLD sanctions match' WHERE id = 1;
    INSERT INTO formation_filings(id,uid,case_id,kind,state,authority_name,reference,submitted_on,attempt,recorded_after_the_fact) VALUES (1,'f1',1,'incorporation','submitted','SECRETREGISTRY','SECRETFILE','2026-11-14',1,1);`;
  for (const [set, output] of [['', GOOD], [planted, 'We are checking your details. The step is Being prepared, since 3 Nov 2026.']] as const) {
    const f = fixture({ set, output });
    const r = await f.press();
    assert.equal(r.done.proposals.length, 1, r.text);
    const row = f.proposals()[0];
    for (const text of [told(f.calls.run[0]), f.calls.run[0].guardText, r.text, row.payload_json, JSON.stringify(f.calls.quote)]) {
      assert.doesNotMatch(text, /SECRET|sanctions|8877|9901|partner_id|hold_reason/);
      assert.doesNotMatch(text, /1 Nov 2026/, 'an HQ-only event does not date the step');
    }
  }
  // An answer that repeats a planted hold is not kept.
  const f = fixture({ set: planted, output: 'Your case at Being prepared is on hold.' });
  assert.equal((await f.press()).done.dropped[0].why, 'unreadable_answer');
});

test('each recorded state is told in the tracker\u2019s own words', async () => {
  const cases: [string, Opts, RegExp, RegExp?][] = [
    ['partner', {}, /Who has the case: With your formation partner/],
    ['registry', { stage: 'submitted', waiting: 'registry' }, /Step: With the registry \(step 7 of 8\), since not recorded\nWho has the case: With the registry/],
    ['you', { waiting: 'founder' }, /Who has the case: Waiting for you/],
    ['desk', { waiting: 'hq' }, /Who has the case: With the formation desk/],
    ['held', { set: "UPDATE formation_cases SET hold_reason = 'x' WHERE id = 1" }, /State: We are checking your details\nOpen requests: 1, 1 waiting for you\n/, /Who has/],
    ['cancelled', { set: "UPDATE formation_cases SET closed_at = '2026-11-15 10:00:00', close_reason = 'cancelled' WHERE id = 1" }, /State: Cancelled, recorded on 15 Nov 2026$/, /Who has|request/i],
    ['registered', { stage: 'registered', waiting: 'nobody' }, /^Step: Registered \(step 8 of 8\), since not recorded$/, /Who has|request/i],
    ['nothing asked', { set: "UPDATE formation_case_requests SET state = 'answered' WHERE uid = 'r1'" }, /Open requests: none\. Nothing needed from you\.$/],
    ['waiting for you with nothing asked', { waiting: 'founder', set: "UPDATE formation_case_requests SET state = 'answered' WHERE uid = 'r1'" }, /Who has the case: Waiting for you\nOpen requests: none$/],
    ['no dates', { set: "UPDATE formation_case_requests SET due_on = NULL WHERE uid = 'r1'" }, /due not recorded$/],
    ['sent back', { set: "UPDATE formation_case_requests SET state = 'returned', return_reason = 'x' WHERE uid = 'r1'" }, /due Fri 20 Nov 2026, sent back to you$/],
    ['identity', { set: "UPDATE formation_case_requests SET kind = 'identity' WHERE uid = 'r1'" }, /Open requests: 1\. Nothing needed from you\.\nRequest 1: "Proof of address", an identity check that is pending with your formation partner; nothing to send here$/],
  ];
  for (const [name, o, has, hasNot] of cases) {
    const text = await factsOf(o);
    assert.match(text, has, name);
    if (hasNot) assert.doesNotMatch(text, hasNot, name);
  }
});

test('a long list of requests is cut, and says so', async () => {
  const f = fixture({ output: 'x' });
  for (let i = 2; i <= MAX_REQUESTS + 3; i += 1) ask(f.db, { uid: `q${String(i).padStart(2, '0')}`, title: `Paper ${i}`, created_at: '2026-11-13 09:00:00' });
  await f.press();
  const text = facts(f.calls.run[0]);
  assert.match(text, new RegExp(`Open requests: ${MAX_REQUESTS + 3}, ${MAX_REQUESTS + 3} waiting for you\n`));
  assert.match(text, new RegExp(`These are the first ${MAX_REQUESTS} of ${MAX_REQUESTS + 3}\\.$`));
  assert.equal(text.match(/^Request \d+:/gm)!.length, MAX_REQUESTS);
});

test('an answer that adds anything to the record is not kept', async () => {
  const bad = [
    '', '   ', 'x'.repeat(MAX_READOUT_CHARS + 1), 'Being prepared. '.repeat(50), 'Your case is going well.',
    'Being prepared since 4 Nov 2026.', 'Being prepared since 20 Nov 2026 was agreed on 12 December.', 'Being prepared, due 2026-11-20.', 'Being prepared, done by Friday.', 'Being prepared until November 3.',
    'Being prepared; this usually takes a while.', 'Being prepared; it takes two weeks.', 'Being prepared and will be done soon.', 'Being prepared; you are overdue.',
    'Being prepared, with the registry.', 'Being prepared, with counsel.', 'Being prepared; nothing is needed from you.', 
    'Being prepared; 3 requests are open.', 'Being prepared; two requests are open.',
    'Being prepared by four people.', 'Being prepared; it was rejected.', 'Being prepared; it was approved.', 'Being prepared; a refund follows.',
    'Being prepared. You should send it now.', 'Being prepared. You must answer.', 'Being prepared. We recommend a tax lawyer.', 'Being prepared under company law.', 'Being prepared. See https://example.invalid.',
  ];
  for (const output of bad) {
    const f = fixture({ output }); const before = f.cases();
    const r = await f.press();
    assert.deepEqual([r.done.proposals, r.done.dropped[0]?.why, f.proposals().length], [[], 'unreadable_answer', 0], output);
    assert.equal(f.cases(), before);
  }
  for (const output of ['It is at Being prepared, with your formation partner. One request is open, due Fri 20 Nov 2026.', 'Being prepared. It is waiting for you on 1 request.', 'BEING PREPARED. Asked on 12 Nov.']) {
    assert.equal((await fixture({ output }).press()).done.proposals.length, 1, output);
  }
});

test('a date, an outcome and a link are each held to the whole recorded one', async () => {
  const kept = async (output: string, title = 'Your ID', due = '2026-11-20') => {
    const f = fixture({ output, set: `UPDATE formation_case_requests SET title = '${title}', due_on = '${due}' WHERE uid = 'r1'` });
    return (await f.press()).done.proposals.length;
  };
  // The case records 20 Nov 2026 and 12 Nov 2026.
  assert.equal(await kept('Being prepared, due 20 Nov 2026.'), 1);
  for (const d of ['0 Nov 2026', '2 Nov 2026', 'Nov 20']) assert.equal(await kept(`Being prepared, due ${d}.`), 0, d);
  // Request 1 is due 21 Nov 2026: its number is a known figure, and "1 Nov 2026" is still not a recorded day.
  assert.equal(await kept('Being prepared, due 21 Nov 2026.', 'Your ID', '2026-11-21'), 1);
  assert.equal(await kept('Being prepared, due 1 Nov 2026.', 'Your ID', '2026-11-21'), 0);
  // A title that holds "21 Nov 2026" comes before the day itself, 1 Nov 2026, which is still found.
  assert.equal(await kept('Being prepared, due 1 Nov 2026.', 'Your ID from 21 Nov 2026', '2026-11-01'), 1);
  for (const o of ['was refused', 'was declined', 'was denied', 'was withdrawn', 'has stopped', 'was terminated', 'has failed', 'is closed']) assert.equal(await kept(`Being prepared. The case ${o}.`), 0, o);
  const title = 'See https://example.invalid/form, then reply';
  assert.equal(await kept('Being prepared. Open https://example.invalid/form.', title), 1);
  for (const l of ['https://example.invalid/pay', 'https://example.invalid', 'https://example.invalid/form/2', 'http://example.invalid/form', 'www.example.invalid'])
    assert.equal(await kept(`Being prepared. Open ${l}.`, title), 0, l);
});

test('\u201cwaiting for you\u201d is kept only when something is', async () => {
  const set = "UPDATE formation_case_requests SET kind = 'identity' WHERE uid = 'r1'";
  assert.equal((await fixture({ set, output: 'Being prepared, waiting for you.' }).press()).done.proposals.length, 0);
  assert.equal((await fixture({ set, output: 'Being prepared. Nothing needed from you.' }).press()).done.proposals.length, 1);
});

test('nothing runs without a price the member pressed for, and a price runs once', async () => {
  const f = fixture();
  const go = (quote?: string) => f.send(11, '/api/ai/rail/run', { page: FORMATION_PAGE, option: `control:${KEY}`, space: { scope: 'project', id: 41 }, ...(quote ? { quote } : {}) });
  assert.equal((await go()).body.error, 'quote_required');
  assert.equal(f.calls.run.length, 0);
  const q = (await f.quoteFor()).body.quote.uid;
  assert.equal(f.calls.run.length, 0, 'a price is not a run');
  assert.equal((await go(q)).status, 200);
  assert.equal((await go(q)).body.error, 'quote_stale');
  assert.equal(f.calls.run.length, 1);
});

test('a failed run charges nothing, stores nothing and leaves the case as it was', async () => {
  const f = fixture({ refuse: true }); const before = f.cases();
  const r = await f.press();
  assert.equal(r.done.refusal.code, 'model_unavailable');
  assert.deepEqual([r.done.proposals, f.proposals().length, f.cases() === before], [[], 0, true]);
});

test('with the real runner, an answer is charged and a model that fails is not, with its hold given back', async () => {
  const pay = "INSERT INTO ai_licence_caps(licence_key,daily_microusd,monthly_microusd,recorded_by) VALUES('founder:free',0,0,1); INSERT INTO ai_topup_accounts(user_id,balance_microusd) VALUES(11,5000000);";
  for (const answers of [true, false]) {
    const f = fixture({ realRun: true, set: pay, answers }); const before = f.cases();
    const r = await f.press();
    const charged = f.db.prepare("SELECT COALESCE(SUM(charged_microusd), 0) AS n FROM ai_usage_logs WHERE task <> 'safety'").get().n;
    const balance = f.db.prepare('SELECT balance_microusd AS n FROM ai_topup_accounts WHERE user_id = 11').get().n;
    const holds = f.db.prepare('SELECT status FROM ai_budget_reservations').all().map((x: any) => x.status);
    assert.ok(f.calls.model.length > 0, 'the model was reached');
    assert.equal(r.done.proposals.length, answers ? 1 : 0, r.text);
    assert.equal(charged > 0, answers);
    assert.equal(balance < 5_000_000, answers);
    assert.ok(holds.length > 0 && !holds.includes('pending'), holds.join());
    assert.equal(f.cases(), before);
  }
});

test('a case that moves during the run gets no read-out', async () => {
  for (const change of ["UPDATE formation_cases SET stage = 'ready_to_file' WHERE id = 1", "UPDATE formation_cases SET hold_reason = 'x' WHERE id = 1", "UPDATE formation_case_requests SET state = 'answered' WHERE uid = 'r1'"]) {
    const f = fixture({ duringRun: (db) => db.exec(change) });
    assert.equal((await f.press()).done.dropped[0].why, 'record_changed', change);
    assert.equal(f.proposals().length, 0);
  }
});

test('only an owner of the case may ask, in its own space, at HQ', async () => {
  const f = fixture();
  const code = async (...a: Parameters<typeof f.quoteFor>) => { const r = await f.quoteFor(...a); return r.status === 200 ? 'ok' : r.body.error; };
  assert.equal(await code(2), 'record_not_found', 'another venture\u2019s case');
  assert.equal(await code(null), 'record_not_found', 'no case named');
  assert.equal(await code(1, 11, { scope: 'project', id: 44 }), 'record_not_found', 'asked from another venture they own');
  assert.equal(await code(3), 'record_not_found', 'a company\u2019s case, asked from a venture');
  assert.equal(await code(3, 13, { scope: 'company', id: 61 }), 'record_not_found', 'a member who may not edit the company');
  assert.equal(await code(99), 'record_not_found');
  assert.equal(await code(1, 13), 'space_not_member');
  assert.equal(await code(1, 13, { scope: 'project', id: 43 }), 'record_not_found', 'their own venture, someone else\u2019s case');
  assert.notEqual(await code(1, 14), 'ok', 'an admin is not the founder');
  assert.equal(await code(1, 11, { scope: 'project', id: 41 }, { impersonated_by: 14 }), 'support_session_refused');
  assert.equal(f.calls.quote.length, 0);
  assert.equal(await (async () => { const b = fixture({ branch: true }); const r = await b.quoteFor(); return r.body?.error; })(), 'record_not_found', 'formation cases are HQ only');
  f.db.exec("UPDATE formation_cases SET track = 'legacy_v1' WHERE id = 1");
  assert.equal(await code(), 'record_not_found', 'an older case has no tracker');
});

test('another owner of the company is never told there are no requests when they cannot see them', async () => {
  const f = fixture({ output: 'Being prepared, with your formation partner.' });
  ask(f.db, { uid: 'r3', case_id: 3, title: 'Proof of address', created_at: '2026-11-12 09:00:00' });
  const C61 = { scope: 'company', id: 61 };
  await f.press(3, 11, C61);
  assert.match(facts(f.calls.run[0]), /Request 1: "Proof of address"/);
  await f.press(3, 12, C61);
  assert.match(facts(f.calls.run[1]), /Open requests: asked of the member who opened the case, so not shown to this reader\.$/);
  assert.doesNotMatch(facts(f.calls.run[1]), /Proof of address|Nothing needed|none/);
  assert.equal(await f.quoteFor(1, 12).then((r) => r.body.error), 'record_not_found', 'a co-founder does not own the venture\u2019s case');
});

test('an unpaid case and one closed without a founder-read state have no read-out, and no price', async () => {
  for (const [o, says] of [[{ stage: 'quoted' }, /no recorded payment yet/], [{ set: "UPDATE formation_cases SET closed_at = '2026-11-15', close_reason = 'refunded' WHERE id = 1" }, /no current step/]] as [Opts, RegExp][]) {
    const f = fixture(o); const r = await f.quoteFor();
    assert.deepEqual([r.status, r.body.error, f.calls.quote.length], [409, 'evidence_short', 0]);
    assert.match(r.body.message, says);
    assert.match(r.body.message, /Nothing ran; nothing was charged\.$/);
    assert.doesNotMatch(r.text, /refund/);
  }
});

test('the case read gives the page the id the control needs, to its owner only', async () => {
  const f = fixture();
  assert.equal((await f.send(11, '/api/formation/cases/case-1')).body.case.id, 1);
  assert.notEqual((await f.send(13, '/api/formation/cases/case-1')).status, 200);
});
