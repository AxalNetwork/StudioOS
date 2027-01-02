/**
 * D7514 (#7514, boards HC3B and ERL-25) — the Help Center's two ✦ page controls through the real routes: what a search
 * may carry to be stored, whose search a run reads, that answers cite only guides this member can read, and that no
 * quote, run, refusal or decision creates a ticket.
 *
 * On the migrated schema with invented members (`.invalid` addresses). The model runner is a stub; one test prices with
 * the real quoter. No model is called.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/help_page_controls_7514.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';
import { d1Over } from './_d1_sqlite.mjs';
import help from '../src/routes/help_center.ts';
import { railRunRoutes } from '../src/routes/rail_run.ts';
import proposalRoutes from '../src/routes/ai_rail_proposals.ts';
import { ASKS_PER_DAY, ASK_GUIDES_MAX, cameFromKey, guidesFor } from '../src/services/helpAsks.ts';
import { HELP_CONTROLS, HELP_PROFILES, MAX_GUIDE_CHARS, guideText, helpPage, parseAnswer, parseTicket } from '../src/services/helpPageControls.ts';
import { controlFor, PAGE_CONTROLS } from '../src/services/ai/pageControls.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { pageKeyFor } from '../../frontend/src/lib/railPages.js';

const SECRET = 'synthetic-help-controls-7514-'.repeat(3);
test.after(removeMigratedDatabases);
const ANSWER = 'answer:help_search'; const TICKET = 'draft:help_ticket';
const PAGE = helpPage('Founder');
const CAPITAL = 'capital/fundraise';
const ADMIN_GUIDE = [...guidesFor('admin').keys()].find((a) => !guidesFor('founder').has(a))!;
const answered = JSON.stringify({ answer: 'Open Capital from the sidebar, then create a round.', guides: ['G1'] });
const drafted = JSON.stringify({ title: 'Cannot change my payout account', description: 'I want to change the payout account on my profile. I expected [what you expected to happen].' });

/** 11 is a founder in company 901; 12 a founder in 902; 14 an admin in 901; 15 has neither company nor project. */
function fixture(opts: { output?: string; refuse?: boolean; realQuote?: boolean; duringRun?: (db: any) => void } = {}) {
  const db = migratedDatabase();
  db.exec(`
    INSERT INTO founders(id,name,email) VALUES (101,'Ada','ada@example.invalid'),(102,'Bo','bo@example.invalid');
    INSERT INTO users(id,name,email,role,founder_id,is_active) VALUES (11,'Ada','ada@example.invalid','founder',101,1),(12,'Bo','bo@example.invalid','founder',102,1),
      (14,'Dee','dee@example.invalid','admin',NULL,1),(15,'Eve','eve@example.invalid','investor',NULL,1);
    INSERT INTO company_profiles(id,uid,company_name) VALUES (901,'co-901','Synthetic Harbor'),(902,'co-902','Synthetic Kestrel');
    INSERT INTO user_company_links(uid,company_id,user_id) VALUES ('l-1',901,11),('l-2',902,12),('l-3',901,14);`);
  const calls = { run: [] as any[], quote: [] as any[] };
  const quote = async (_e: any, input: any) => { calls.quote.push(input); return { ok: true, model: 'synthetic', hold_microusd: 1200 }; };
  const run = async (_e: any, input: any) => {
    calls.run.push(input); opts.duringRun?.(db);
    return opts.refuse ? { ok: false, refusal: 'model_unavailable', error: 'synthetic' } : { ok: true, output: opts.output ?? drafted, usageLogId: null, usage: { model: 'synthetic' } };
  };
  const env: any = { JWT_SECRET: SECRET, ENVIRONMENT: 'development', DB: d1Over(db), AI: { run: async () => { throw new Error('no model call in tests'); } } };
  const app = new Hono<any>();
  app.onError((e: any, c: any) => c.json({ detail: e.message }, AUTH_ERROR_STATUSES[e.message] ?? 500));
  app.route('/api/help', help as any);
  app.route('/api/ai/rail/proposals', proposalRoutes);
  app.route('/api/ai/rail', railRunRoutes({ run: run as any, ...(opts.realQuote ? {} : { quote: quote as any }) }));
  const roles: Record<number, string> = { 14: 'admin', 15: 'investor' };
  const send = async (who: number | null, path: string, body?: unknown) => {
    const jwt = who == null ? null : await new SignJWT({ user_id: who, role: roles[who] ?? 'founder' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const r = await app.request(path, { method: body ? 'POST' : 'GET', headers: { ...(jwt ? { Authorization: `Bearer ${jwt}` } : {}), 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }, env);
    const text = await r.text();
    const done = /event: done\ndata: (.+)/.exec(text)?.[1];
    return { status: r.status, text, body: (() => { try { return JSON.parse(text); } catch { return null; } })(), done: done ? JSON.parse(done) : null };
  };
  const ask = async (body: unknown, who = 11) => send(who, '/api/help/asks', body);
  const quoteFor = (control: string, record: number, who = 11, company = 901, page = PAGE) => send(who, '/api/ai/rail/quote', { page, control, space: { scope: 'company', id: company }, record });
  const press = async (control: string, record: number) => {
    const q = await quoteFor(control, record);
    assert.equal(q.status, 200, q.text);
    return send(11, '/api/ai/rail/run', { page: PAGE, option: `control:${control}`, quote: q.body.quote.uid, space: { scope: 'company', id: 901 } });
  };
  const count = (t: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as any).n;
  /** Everything a ticket, or a message about one, would write. */
  const sent = () => ['tickets', 'ticket_sync_events', 'security_reports', 'notifications_inbox', 'help_search_misses'].map(count);
  const rows = () => db.prepare('SELECT * FROM help_asks ORDER BY id').all() as any[];
  const proposals = () => db.prepare('SELECT * FROM ai_rail_proposals ORDER BY id').all() as any[];
  return { db, send, ask, quoteFor, press, sent, rows, proposals, calls };
}
const told = (input: any) => input.messages.map((m: any) => m.content).join('\n');

test('a drafted ticket is a proposal: what the model was told, what it says, and nothing sent', async () => {
  const f = fixture(); const before = f.sent();
  const a = await f.ask({ query: '  change my   payout account ', came_from: 'founder · raise · capital relationships', guides: [CAPITAL] });
  assert.deepEqual(a.body, { id: 1, came_from: 'Raise · Capital relationships', guides: [CAPITAL] });
  const r = await f.press(TICKET, 1);
  assert.match(told(f.calls.run[0]), /Search: "change my payout account"\nPage the member came from: Raise · Capital relationships\nGuides the search found: Capital \(fundraise\)$/);
  assert.equal(f.calls.run[0].guardText, 'change my payout account');
  const p = r.done.proposals[0];
  assert.deepEqual([p.record, p.title, p.ticket_title], ['help_asks:1', 'Support ticket', 'Cannot change my payout account']);
  assert.match(p.value, /to happen\]\.\n\nSearched Help for: “change my payout account”\nCame from: Raise · Capital relationships$/);
  for (const decision of ['accept', 'discard']) await f.send(11, `/api/ai/rail/proposals/${p.uid}/decide`, { decision });
  assert.equal(f.proposals()[0].status, 'accepted');
  assert.deepEqual(f.sent(), before);
});

test('direct entry, an outside page and an address are all "not recorded", and never stored', async () => {
  const f = fixture();
  const refused = [undefined, null, 7, '', 'https://elsewhere.invalid/?token=abc', '/raise/pitch?token=abc#x', 'Founder · Raise · Capital relationships?x=1', 'Founder · Not a page', 'x'.repeat(5000)];
  for (const came_from of refused) assert.equal((await f.ask({ query: 'payout account', came_from })).body.came_from, null, String(came_from).slice(0, 40));
  assert.deepEqual(f.rows().map((r) => r.came_from), refused.map(() => null));
  await f.press(TICKET, 1);
  assert.doesNotMatch(told(f.calls.run[0]), /came from:/);
  assert.doesNotMatch(f.proposals()[0].payload_json, /Came from/);
  // The key the page sends is the rail's own page map's, from a path; its query and fragment never reach the key.
  assert.equal(cameFromKey(pageKeyFor('/raise/capital-relationships/calls/7', 'founder', { search: '?token=abc', hash: '#x' })), 'Founder · Raise · Capital relationships');
});

test('a search that looks like an address or an account number is neither stored nor run', async () => {
  const f = fixture();
  for (const query of ['why is ada@example.invalid locked', 'account 1234 5678 90', 'IBAN 12-34-56']) {
    const r = await f.ask({ query });
    assert.deepEqual([r.status, r.body.error], [400, 'query_private'], query);
    assert.doesNotMatch(r.text, /ada@|1234/);
  }
  for (const [query, code] of [['x', 'invalid_query'], [9, 'invalid_query'], ['x'.repeat(201), 'query_too_long']] as const) assert.equal((await f.ask({ query })).body.error, code);
  assert.equal(f.rows().length, 0);
});

test('an ask belongs to who made it; signed out there is none', async () => {
  const f = fixture();
  await f.ask({ query: 'payout account', guides: [CAPITAL] });
  assert.equal((await f.send(null, '/api/help/asks', { query: 'payout account' })).status, 401);
  assert.equal((await f.quoteFor(TICKET, 1, 12, 902)).status, 404);
  assert.equal((await f.quoteFor(TICKET, 1, 14)).status, 404);
  assert.equal((await f.quoteFor(TICKET, 99)).status, 404);
  // A company the member is not in prices nothing.
  assert.equal((await f.quoteFor(TICKET, 1, 11, 902)).status, 403);
  assert.deepEqual([f.calls.quote.length, f.calls.run.length], [0, 0]);
});

test('an answer comes from the Worker\'s copy of guides this member can read, and names them', async () => {
  const f = fixture({ output: answered }); const before = f.sent();
  assert.ok(ADMIN_GUIDE, 'there is a guide only an admin reads');
  const a = await f.ask({ query: 'How do I open a round?', guides: [ADMIN_GUIDE, 'not/a-guide', CAPITAL, CAPITAL, 7] });
  assert.deepEqual(a.body.guides, [CAPITAL]);
  const r = await f.press(ANSWER, 1);
  const facts = told(f.calls.run[0]);
  assert.match(facts, /G1: Capital \(fundraise\)\nCapital is the founder-side fundraise hub\./);
  assert.doesNotMatch(facts, /G2:/);
  assert.deepEqual([r.done.proposals[0].value, r.done.proposals[0].guides], ['Open Capital from the sidebar, then create a round.', [{ anchor: CAPITAL, title: 'Capital (fundraise)' }]]);
  assert.deepEqual(f.sent(), before);
  // A row that names an admin guide gives a founder nothing, even when it was stored.
  f.db.prepare('INSERT INTO help_asks(user_id,query,guides) VALUES (11,?,?)').run('admin things', JSON.stringify([ADMIN_GUIDE]));
  const short = await f.quoteFor(ANSWER, 2);
  assert.deepEqual([short.status, short.body.error], [409, 'evidence_short']);
  assert.match(short.body.message, /found no guide.*Nothing ran; nothing was charged\./);
  // At most three guides reach a run.
  const many = await f.ask({ query: 'everything', guides: [...guidesFor('founder').keys()] });
  assert.equal(many.body.guides.length, ASK_GUIDES_MAX);
});

const record = { type: 'help_asks', id: 1, row: { query: 'open a round in 14 days', came_from: null, guides: [{ anchor: 'a/b', title: 'A', text: 'Do it in 3 steps.' }, { anchor: 'c/d', title: 'C', text: 'Second.' }] } };
test('an answer that cites nothing, something else, or says what no guide says is not kept', () => {
  const ok = { answer: 'Do it in 3 steps.', guides: ['G2', 'G1', 'G1'] };
  assert.deepEqual((parseAnswer(`Sure: ${JSON.stringify(ok)}`, record) as any).guides.map((g: any) => g.anchor), ['a/b', 'c/d']);
  assert.deepEqual((parseAnswer(JSON.stringify({ ...ok, guides: ['G2'] }), record) as any).guides, [{ anchor: 'c/d', title: 'C' }], 'only what it cited');
  for (const bad of [{ guides: [] }, { guides: ['G3'] }, { guides: ['G0'] }, { guides: 'G1' }, { guides: ['Capital'] }, { answer: '' }, { answer: null }, { answer: 'It takes 9 days.' }, { answer: 'See G1.' },
    { answer: 'Go to https://elsewhere.invalid' }, { answer: 'x'.repeat(901) }]) assert.equal(parseAnswer(JSON.stringify({ ...ok, ...bad }), record), null, JSON.stringify(bad).slice(0, 60));
  for (const text of ['Do it.', '{"answer":', '[]', 'null']) assert.equal(parseAnswer(text, record), null);
});

test('a drafted ticket with an invented figure, an address, a link or no body is not kept', () => {
  const ok = { title: 'Round', description: 'I need to open a round in 14 days.' };
  assert.equal((parseTicket(JSON.stringify(ok), record) as any).ticket_title, 'Round');
  for (const bad of [{ title: '' }, { description: ' ' }, { title: 'x'.repeat(201) }, { description: 'x'.repeat(1501) }, { description: 'It failed 3 times.' }, { title: 'Error 500' },
    { description: 'Write to ada@example.invalid.' }, { description: 'See www.elsewhere.invalid' }, { title: 7 }]) assert.equal(parseTicket(JSON.stringify({ ...ok, ...bad }), record), null, JSON.stringify(bad).slice(0, 60));
});

test('a refused run, an unusable answer and a search that changed under the run propose nothing', async () => {
  const cases: Array<[any, (d: any) => unknown, unknown]> = [
    [{ refuse: true }, (d) => d.refusal.code, 'model_unavailable'],
    [{ output: 'I sent it for you.' }, (d) => d.dropped[0].why, 'unreadable_answer'],
    [{ duringRun: (db: any) => db.exec("UPDATE help_asks SET query = 'something else'") }, (d) => d.dropped[0].why, 'record_changed'],
    [{ duringRun: (db: any) => db.exec('DELETE FROM help_asks') }, (d) => d.dropped[0].why, 'record_changed'],
  ];
  for (const [opts, read, want] of cases) {
    const f = fixture(opts); const before = f.sent();
    await f.ask({ query: 'payout account' });
    const r = await f.press(TICKET, 1);
    assert.deepEqual([read(r.done), r.done.proposals, f.proposals().length, f.sent()], [want, [], 0, before]);
  }
});

test('asks are kept two days and held to a daily limit; the limit still leaves the ticket to the member', async () => {
  const f = fixture();
  f.db.prepare("INSERT INTO help_asks(user_id,query,created_at) VALUES (12,'old one',datetime('now','-3 days')),(12,'yesterday',datetime('now','-30 hours'))").run();
  for (let i = 0; i < ASKS_PER_DAY; i += 1) assert.equal((await f.ask({ query: `question ${i}` })).status, 200);
  const over = await f.ask({ query: 'one more' });
  assert.deepEqual([over.status, over.body.error], [429, 'asks_limit']);
  assert.match(over.body.message, /open a ticket yourself/);
  assert.deepEqual(f.rows().filter((r) => r.user_id === 12).map((r) => r.query), ['yesterday']);
  assert.equal((await f.ask({ query: 'mine' }, 12)).status, 200);
});

test('every profile\'s Help has the two controls, on the key its rail reads; both price for real', async () => {
  const roles = ['founder', 'investor', 'advisor', 'partner', 'admin', 'super_admin'];
  assert.deepEqual(roles.map((r) => pageKeyFor('/help', r)), HELP_PROFILES.map(helpPage));
  for (const r of roles) for (const k of [ANSWER, TICKET]) assert.ok(controlFor(PAGE_CONTROLS, pageKeyFor('/help', r), k), `${r} ${k}`);
  assert.equal(HELP_CONTROLS.length, 12);
  const f = fixture({ realQuote: true });
  f.db.exec('INSERT INTO ai_topup_accounts(user_id,balance_microusd) VALUES (11,5000000)');
  await f.ask({ query: 'open a round', guides: [CAPITAL] });
  for (const k of [ANSWER, TICKET]) {
    const q = await f.quoteFor(k, 1);
    assert.equal(q.status, 200, q.text);
    assert.ok(q.body.quote.model && q.body.quote.hold_microusd > 0);
  }
});

test('no guide is longer than what a run is told of it', () => {
  for (const [anchor, g] of guidesFor('admin')) assert.ok(guideText(g).length < MAX_GUIDE_CHARS, anchor);
});
