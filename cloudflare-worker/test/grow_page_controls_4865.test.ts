/**
 * D4865 (#4865, ERL-19, ERL-20) — Grow Overview's two ✦ page controls through the real rail routes: what each reads,
 * what it is told, short evidence answered without a price or a run, figures checked against the records, the venture
 * boundary, and the rail's off switch.
 *
 * On the migrated schema with invented members, ventures and records (`.invalid` addresses). The model runner is a
 * stub; one test prices with the real quoter. No model is called.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/grow_page_controls_4865.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { withGuard } from './_guard_stub.mjs';
import { railRunRoutes } from '../src/routes/rail_run.ts';
import proposalRoutes from '../src/routes/ai_rail_proposals.ts';
import { GROW_PAGE, figuresIn, figuresKnown } from '../src/services/growPageControls.ts';

const SECRET = 'synthetic-grow-controls-4865-'.repeat(3);
const MONTH = '2026-12';
const TODAY = '2026-12-23';
// The month and the 90 days are read from the Worker's clock, pinned here; the quotes' expiry is SQLite's own.
test.before(() => test.mock.timers.enable({ apis: ['Date'], now: Date.parse(`${TODAY}T12:00:00Z`) }));
test.after(() => { test.mock.timers.reset(); removeMigratedDatabases(); });
const CHANNELS = 'summarise:channels';
const PRICING = 'draft:pricing_test';

function fixture(opts: { output?: string; realQuote?: boolean; model?: (model: string) => any; guardUsage?: any; duringRun?: (db: any) => void } = {}) {
  const db = migratedDatabase();
  db.exec(`
    INSERT INTO founders(id,name,email) VALUES (101,'Synthetic Ada','ada@example.invalid'),(102,'Synthetic Bo','bo@example.invalid');
    INSERT INTO users(id,name,email,role,founder_id,is_active) VALUES
      (11,'Synthetic Ada','ada@example.invalid','founder',101,1),(12,'Synthetic Bo','bo@example.invalid','founder',102,1);
    INSERT INTO projects(id,name,founder_id) VALUES (41,'Synthetic Tidewell',101),(42,'Synthetic Lanternfish',101),(43,'Synthetic Quarry',102);
  `);
  const calls = { run: [] as any[], quote: [] as any[] };
  const quote = async (_env: any, input: any) => { calls.quote.push(input); return { ok: true, model: '@cf/meta/llama-3.1-8b-instruct-fp8', hold_microusd: 1200 }; };
  const run = async (_env: any, input: any) => { calls.run.push(input); opts.duringRun?.(db); return { ok: true, output: opts.output ?? 'Synthetic answer.', usageLogId: null, usage: { model: 'synthetic' } }; };
  const env: any = { JWT_SECRET: SECRET, ENVIRONMENT: 'development', DB: d1Over(db), AI: withGuard({ run: opts.model ?? (async () => { throw new Error('no model call in tests'); }) }, undefined, opts.guardUsage) };
  const app = new Hono<any>();
  app.onError((e: any, c: any) => c.json({ detail: e.message }, e.status ?? 500));
  app.route('/api/ai/rail/proposals', proposalRoutes);
  app.route('/api/ai/rail', railRunRoutes({ ...(opts.model ? {} : { run: run as any }), ...(opts.realQuote ? {} : { quote: quote as any }) }));
  const call = async (who: number, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const jwt = await new SignJWT({ user_id: who, role: 'founder' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const r = await app.request(path, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json', ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) }, env);
    const text = await r.text();
    const done = /event: done\ndata: (.+)/.exec(text)?.[1];
    return { status: r.status, text, body: (() => { try { return JSON.parse(text); } catch { return null; } })(), done: done ? JSON.parse(done) : null };
  };
  const quoteFor = (control: string, id = 41, who = 11, headers = {}, record?: number) =>
    call(who, '/api/ai/rail/quote', { page: GROW_PAGE, control, space: { scope: 'project', id }, ...(record ? { record } : {}) }, headers);
  const runFor = (control: string, uid: string, id = 41, headers = {}) =>
    call(11, '/api/ai/rail/run', { page: GROW_PAGE, option: `control:${control}`, quote: uid, space: { scope: 'project', id } }, headers);
  const channel = (id: number, project: number, name: string, spend: number | null, customers = 0) => {
    const source = `src-${id}`;
    db.prepare('INSERT INTO growth_channels(id,uid,project_id,name,utm_source) VALUES (?,?,?,?,?)').run(id, `ch-${id}`, project, name, source);
    if (spend != null) db.prepare('INSERT INTO channel_spend(channel_id,month,spend_cents) VALUES (?,?,?)').run(id, MONTH, spend);
    for (let i = 0; i < customers; i += 1) {
      db.prepare("INSERT INTO contacts(uid,project_id,audience,name,email,utm_json,created_at) VALUES (?,?,'customer','Synthetic Person',?,?,?)")
        .run(`ct-${id}-${i}`, project, `p${id}-${i}@example.invalid`, JSON.stringify({ utm_source: source }), `${TODAY} 00:00:00`);
    }
  };
  const note = (uid: string, project: number, theme: string | null, source = 'customer', at = `${TODAY} 00:00:00`) =>
    db.prepare("INSERT INTO product_feedback(uid,project_id,body,source,theme,from_name,from_email,created_at) VALUES (?,?,'Private words.',?,?,'Synthetic Person','person@example.invalid',?)").run(uid, project, source, theme, at);
  const proposals = () => db.prepare('SELECT * FROM ai_rail_proposals ORDER BY id').all() as any[];
  const quotes = () => Number((db.prepare('SELECT COUNT(*) AS n FROM ai_rail_quotes').get() as any).n);
  return { env, db, call, calls, quoteFor, runFor, channel, note, proposals, quotes };
}
const material = (input: any) => input.messages.map((m: any) => m.content).join('\n');

test('channel results: two measured channels are priced and summarised from this venture\'s own month, and filed as one proposal', async () => {
  const f = fixture({ output: 'Newsletter brought 2 customers for $120.00. Podcast spend was $1,500.50 with no customer attributed.' });
  f.channel(1, 41, 'Newsletter', 12000, 2);
  f.channel(2, 41, 'Podcast', 150050);
  f.channel(3, 41, 'Events', null);
  f.channel(4, 41, 'Referrals', null, 1);
  f.channel(9, 42, 'Other venture channel', 99900, 1);
  const q = await f.quoteFor(CHANNELS);
  assert.equal(q.status, 200, q.text);
  assert.deepEqual([q.body.quote.record, q.body.quote.space.id, q.body.quote.label], [{ type: 'projects', id: 41 }, 41, 'Summarise channel results']);
  const told = material(f.calls.quote[0]);
  assert.match(told, /"Newsletter" \(active\): spend \$120\.00; 2 customers attributed; spend per customer \$60\.00/);
  assert.match(told, /"Podcast" \(active\): spend \$1,500\.50; 0 customers attributed; spend per customer not recorded/);
  assert.match(told, /Channels recorded: 4\. With results this month: 3\./);
  assert.match(told, /"Referrals" \(active\): spend not recorded; 1 customer attributed; spend per customer not recorded/);
  assert.doesNotMatch(told, /Events|Other venture|example\.invalid|Synthetic Person/);
  const r = await f.runFor(CHANNELS, q.body.quote.uid);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.done.proposals.length, 1);
  const rows = f.proposals();
  assert.deepEqual([rows.length, rows[0].rail_option, rows[0].record_ref, rows[0].status], [1, `control:${CHANNELS}`, 'projects:41', 'proposed']);
  const payload = JSON.parse(rows[0].payload_json);
  assert.deepEqual([payload.title, payload.space], ['Channel results', { scope: 'project', id: 41 }]);
});

test('short evidence is answered in words: no price, no stored quote, no run', async () => {
  const f = fixture();
  const none = await f.quoteFor(CHANNELS);
  assert.deepEqual([none.status, none.body.error], [409, 'evidence_short']);
  assert.match(none.body.message, /^No channel is recorded yet/);
  f.channel(1, 41, 'Newsletter', 0);
  f.channel(2, 41, 'Podcast', null);
  // A spend of zero someone typed is a result; a spend nobody typed is not.
  const one = await f.quoteFor(CHANNELS);
  assert.equal(one.body.message, '1 of 2 channels have a spend or an attributed customer this month (Newsletter). Comparing needs two. Nothing ran; nothing was charged.');
  f.note('n1', 41, 'Setup takes too long'); f.note('n2', 41, 'Pricing unclear'); f.note('n3', 41, null);
  f.note('old', 41, 'Pricing unclear', 'customer', '2020-01-01 00:00:00');
  f.note('other', 42, 'Pricing unclear');
  const themes = await f.quoteFor(PRICING);
  assert.deepEqual([themes.status, themes.body.error, themes.body.message], [409, 'evidence_short', '2 notes have a theme in the last 90 days, and no theme is shared by two. Nothing ran; nothing was charged.']);
  assert.deepEqual([f.calls.quote.length, f.calls.run.length, f.quotes(), f.proposals().length], [0, 0, 0, 0]);
});

test('evidence that went short after the price is not run', async () => {
  const f = fixture();
  f.channel(1, 41, 'Newsletter', 12000); f.channel(2, 41, 'Podcast', 500);
  const q = await f.quoteFor(CHANNELS);
  f.db.exec('DELETE FROM channel_spend WHERE channel_id = 2');
  const r = await f.runFor(CHANNELS, q.body.quote.uid);
  assert.deepEqual([r.status, r.body.error, f.calls.run.length], [409, 'evidence_short', 0]);
});

test('a pricing test reads themes and counts only: no name, address or words of a customer', async () => {
  const f = fixture({ output: 'No theme is about price, so ask first. Show [your price] to 2 people who said "Setup takes too long".' });
  f.note('n1', 41, 'Setup takes too long'); f.note('n2', 41, 'Setup takes too long', 'team'); f.note('n3', 41, 'Wants exports');
  const q = await f.quoteFor(PRICING);
  assert.equal(q.status, 200, q.text);
  const told = material(f.calls.quote[0]);
  assert.match(told, /"Setup takes too long": 2 notes, 1 from customers/);
  assert.match(told, /Waitlist sign-ups recorded: 0\./);
  assert.doesNotMatch(told, /Private words|Synthetic Person|example\.invalid/);
  const r = await f.runFor(PRICING, q.body.quote.uid);
  assert.equal(r.done.proposals[0].title, 'Pricing test');
});

test('an answer with a figure the records do not hold is never proposed', async () => {
  for (const output of ['Newsletter brought 2 customers, up 40%.', 'Total spend was $125.00.', '   ']) {
    const f = fixture({ output });
    f.channel(1, 41, 'Newsletter', 12000, 2); f.channel(2, 41, 'Podcast', 500);
    const q = await f.quoteFor(CHANNELS);
    const r = await f.runFor(CHANNELS, q.body.quote.uid);
    assert.deepEqual([r.done.proposals, r.done.dropped, f.proposals().length], [[], [{ field: '', why: 'unreadable_answer' }], 0], output);
  }
  assert.deepEqual(figuresIn('$1,200.50 and 1200.50, 3 of 12'), ['1200.5', '1200.5', '3', '12']);
  assert.equal(figuresKnown('1. Ask 3 people\n2) Show it', '3 notes'), true, 'list markers are not figures');
  assert.equal(figuresKnown('Ask 4 people', '3 notes'), false);
});

test('a venture\'s controls never read another venture, for another member or through the record id', async () => {
  const f = fixture();
  f.channel(1, 41, 'Newsletter', 1); f.channel(2, 41, 'Podcast', 1);
  f.channel(3, 43, 'Theirs', 1); f.channel(4, 43, 'Theirs too', 1);
  assert.equal((await f.quoteFor(CHANNELS, 43)).status, 403, 'another member\'s venture');
  assert.equal((await f.quoteFor(CHANNELS, 41, 12)).status, 403);
  assert.deepEqual([(await f.quoteFor(CHANNELS, 41, 11, {}, 43)).body.error, (await f.quoteFor(CHANNELS, 41, 11, {}, 42)).body.error], ['record_not_found', 'record_not_found']);
  const q = await f.quoteFor(CHANNELS);
  assert.equal((await f.runFor(CHANNELS, q.body.quote.uid, 42)).body.error, 'space_changed');
  assert.equal(f.calls.run.length, 0);
});

test('a failed read is an error, never "not enough recorded"; records changed during the run propose nothing', async () => {
  const f = fixture();
  f.db.exec('ALTER TABLE channel_spend RENAME TO channel_spend_gone');
  const r = await f.quoteFor(CHANNELS);
  assert.equal(r.status, 500);
  assert.notEqual(r.body.error, 'evidence_short');
  const g = fixture({ output: 'Newsletter and Podcast both have spend.', duringRun: (db) => db.exec('UPDATE channel_spend SET spend_cents = 7 WHERE channel_id = 1') });
  g.channel(1, 41, 'Newsletter', 1); g.channel(2, 41, 'Podcast', 1);
  const q = await g.quoteFor(CHANNELS);
  const run = await g.runFor(CHANNELS, q.body.quote.uid);
  assert.deepEqual([run.done.proposals, run.done.dropped[0].why], [[], 'record_changed']);
});

test('the rail\'s switch, stored under its workspace, stops the price and the run; another member\'s switch does not', async () => {
  const f = fixture();
  f.channel(1, 41, 'Newsletter', 1); f.channel(2, 41, 'Podcast', 1);
  const rail = { 'X-Rail-Page': 'grow' };
  const off = (user: number) => f.db.prepare("INSERT INTO ai_rail_preferences(uid,user_id,section,task,mode) VALUES (?,?,'grow','','manual')").run(`pref-${user}`, user);
  off(12);
  const q = await f.quoteFor(CHANNELS, 41, 11, rail);
  assert.equal(q.status, 200, q.text);
  off(11);
  assert.deepEqual([(await f.quoteFor(CHANNELS, 41, 11, rail)).status, (await f.quoteFor(CHANNELS, 41, 11, rail)).body.error], [403, 'assist_off']);
  const run = await f.runFor(CHANNELS, q.body.quote.uid, 41, rail);
  assert.deepEqual([run.status, run.body.error, f.calls.run.length], [403, 'assist_off', 0]);
});

test('the real quoter prices both controls on the Grow page', async () => {
  const f = fixture({ realQuote: true });
  f.db.exec('INSERT INTO ai_topup_accounts(user_id,balance_microusd) VALUES (11,5000000)');
  f.channel(1, 41, 'Newsletter', 1); f.channel(2, 41, 'Podcast', 1);
  f.note('n1', 41, 'Pricing unclear'); f.note('n2', 41, 'Pricing unclear');
  for (const control of [CHANNELS, PRICING]) {
    const q = await f.quoteFor(control);
    assert.equal(q.status, 200, `${control}: ${q.text}`);
    assert.ok(q.body.quote.model && q.body.quote.hold_microusd > 0, control);
  }
});

test('a month, a day, a size word or a percentage does not make an invented figure one of the records\'', async () => {
  const f = fixture({ output: 'Newsletter brought 12 customers.' });
  f.channel(1, 41, 'Newsletter', 12000, 2); f.channel(2, 41, 'Podcast', 500);
  const q = await f.quoteFor(CHANNELS);
  const r = await f.runFor(CHANNELS, q.body.quote.uid);
  assert.deepEqual([r.done.proposals, r.done.dropped[0]?.why], [[], 'unreadable_answer'], 'December is not twelve customers');
  const facts = 'Month: 2026-12\nR7: opened on 2026-12-11\nCustomers: 2. Discount: 20%. Cap: $8,000,000.00. Terms: "closing 12 October 2026"';
  for (const bad of ['12 customers', '11 opened it', '7 of them', '$2 million', '$12m', '2% of spend', 'a 20 customer list', 'on 12 November']) assert.equal(figuresKnown(bad, facts), false, bad);
  for (const good of ['2 customers in December 2026', 'on 2026-12-11', 'on 11 December', 'Dec. 11, 2026', '20 percent off', 'an $8 million cap', 'an $8M cap', 'by October 12']) assert.equal(figuresKnown(good, facts), true, good);
});

test('the run holds no more than the price shown, and says all it charged: its own and its safety checks\'', async () => {
  const f = fixture({ realQuote: true, guardUsage: { prompt_tokens: 40, completion_tokens: 2 }, model: async () => ({ response: 'Newsletter brought 2 customers.', usage: { prompt_tokens: 300, completion_tokens: 20 } }) });
  f.db.exec('INSERT INTO ai_topup_accounts(user_id,balance_microusd) VALUES (11,5000000)');
  f.channel(1, 41, 'Newsletter', 12000, 2); f.channel(2, 41, 'Podcast', 500);
  const q = await f.quoteFor(CHANNELS);
  for (let i = 3; i < 20; i += 1) f.channel(i, 41, `Channel ${i} ${'long '.repeat(14)}`, 100);
  const r = await f.runFor(CHANNELS, q.body.quote.uid);
  assert.equal(r.done.proposals.length, 1, r.text);
  const held = f.db.prepare('SELECT included_microusd + topup_microusd AS held, actual_included_microusd + actual_topup_microusd AS charged FROM ai_budget_reservations').get() as any;
  assert.ok(held.held <= q.body.quote.hold_microusd, `held ${held.held}, shown ${q.body.quote.hold_microusd}`);
  const own = (f.db.prepare('SELECT charged_microusd AS c FROM ai_usage_logs WHERE guard_for IS NULL').get() as any).c;
  assert.ok(held.charged > own, 'the safety checks cost something here');
  assert.equal(r.done.charged_microusd, held.charged);
});
