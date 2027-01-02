/**
 * D7837 part 1 (#7837): a competitor run records the saved competitive context it used.
 *
 * Held here, on the migrated schema with synthetic records, a stubbed model and a stubbed web: the copy an analysis
 * keeps, what a context fills and what typed input keeps, every refusal (another member's, an old version, a malformed
 * one, a failed read) with nothing run or stored, the rerun reading the copy, the read and both exports of the current
 * and an earlier version, the record a context names under the Companies rule, and a run with no context as before.
 *
 *   node --experimental-strip-types --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/competitor_grounding_7837.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { withGuard } from './_guard_stub.mjs';
import competitors from '../src/routes/competitors.ts';
import { __setPublicResolverForTest } from '../src/services/webFetch.ts';

const SECRET = 'unit-test-jwt-secret-d7837-0123456789';
const ME = 78371, OTHER = 78372, INVESTOR = 78373;
__setPublicResolverForTest(async () => ['93.184.216.34']);
let prompts: string[] = [];
let failSql = '';

const FIELDS = {
  name: 'Clinic scheduling', product: null, directory_record_uid: 'co-subject', buyer: 'Practice manager', customer_segment: 'Small clinics',
  customer_problem: 'No-shows leave gaps', use_case: 'Rebook a\ncancelled slot', customer_countries: ['PT', 'DE'], business_model: 'Subscription',
  delivery_model: null, purpose: 'Enter Germany', market_slug: 'clinic-software', criteria: ['pricing_model', 'product'],
};

function world() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.exec('PRAGMA foreign_keys = ON; DELETE FROM research_company_directory;');
  const u = db.prepare('INSERT INTO users (id, email, name, role) VALUES (?, ?, ?, ?)');
  u.run(ME, 'me@example.test', 'Mia Member', 'founder');
  u.run(OTHER, 'other@example.test', 'Oda Other', 'founder');
  u.run(INVESTOR, 'investor@example.test', 'Ivo Investor', 'investor');
  for (const id of [ME, INVESTOR]) db.prepare('INSERT INTO ai_topup_accounts (user_id, balance_microusd) VALUES (?, 5000000)').run(id);
  const co = db.prepare("INSERT INTO research_company_directory (uid, name, website, source_name, source_url, as_of) VALUES (?, ?, ?, 'Fixture', 'https://source.example', '2026-12-01')");
  co.run('co-subject', 'Halden Grid', 'https://halden.example');
  co.run('co-other', 'Quillon', 'https://quillon.example');
  db.exec(`INSERT INTO research_market_directory (slug, name, company_count, source_name, source_boundary, as_of)
    VALUES ('clinic-software', 'Clinic software', 3, 'Fixture', 'Synthetic', '2026-12-01')`);
  prompts = []; failSql = '';
  return db;
}
function context(db: DatabaseSync, uid: string, owner = ME, over: Record<string, unknown> = {}, version = 3) {
  const f: any = { ...FIELDS, ...over };
  db.prepare(`INSERT INTO research_competitive_contexts (uid, owner_user_id, name, product, directory_record_uid, buyer, customer_segment, customer_problem,
    use_case, customer_countries_json, business_model, delivery_model, purpose, market_slug, criteria_json, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(uid, owner, f.name, f.product, f.directory_record_uid, f.buyer, f.customer_segment, f.customer_problem, f.use_case,
      JSON.stringify(f.customer_countries), f.business_model, f.delivery_model, f.purpose, f.market_slug, JSON.stringify(f.criteria), version);
}
const n = (db: DatabaseSync) => Number((db.prepare('SELECT COUNT(*) AS n FROM competitor_analyses').get() as any).n);
const app = new Hono<any>().route('/api/competitors', competitors);

async function call(db: DatabaseSync, method: string, path: string, body?: unknown, who = ME, headers: Record<string, string> = {}) {
  const token = await new SignJWT({ user_id: who, role: who === INVESTOR ? 'investor' : 'founder' }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
  const AI: any = withGuard({
    run: async (_m: string, input: any) => {
      prompts.push(JSON.stringify(input?.messages ?? ''));
      const sys = String(input?.messages?.[0]?.content || '');
      if (sys.includes('competitive-intelligence analyst')) return { response: '[{"name":"Halden Grid","category":"direct"},{"name":"Quillon","category":"direct"}]' };
      if (sys.includes('positioning/messaging')) return { response: '{"positioning":"Scheduling."}' };
      return { response: '{"market_summary":"A crowded market."}' };
    },
  });
  const d1: any = d1Over(db);
  const DB = new Proxy(d1, {
    get: (t, k) => (k !== 'prepare' ? (typeof t[k] === 'function' ? t[k].bind(t) : t[k])
      : (sql: string) => t.prepare(failSql && sql.includes(failSql) ? 'INSERT INTO no_such_table_7837 SELECT ?1, ?20' : sql)),
  });
  const web = globalThis.fetch, saved = [console.warn, console.error];
  console.warn = () => {}; console.error = () => {};
  globalThis.fetch = (async () => new Response('<html><head><title>Page</title></head><body><p>Scheduling for clinics.</p></body></html>', { status: 200, headers: { 'content-type': 'text/html' } })) as typeof fetch;
  try {
    const res = await app.fetch(new Request(`http://t/api/competitors${path}`, {
      method, headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
    }), { JWT_SECRET: SECRET, ENVIRONMENT: 'development', DB, AI } as any, { waitUntil() {}, passThroughOnException() {} } as any);
    const text = await res.text();
    let json: any = text;
    try { json = JSON.parse(text); } catch { /* Markdown */ }
    return { status: res.status, body: json, text };
  } finally { globalThis.fetch = web; [console.warn, console.error] = saved; }
}
const head = (md: string) => md.slice(0, md.indexOf('\n## '));

test('a run with a context keeps its id, version and fields, and fills what was not typed', async () => {
  const db = world();
  context(db, 'context-one');
  const r = await call(db, 'POST', '/analyze', { context_id: 'context-one', context_version: 3, problem: 'Typed problem' });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.context, { uid: 'context-one', version: 3, market_name: 'Clinic software', fields: FIELDS });
  const i = r.body.inputs;
  assert.deepEqual([i.market, i.target_customer, i.geography, i.problem], ['Clinic software', 'Practice manager; Small clinics', 'PT, DE', 'Typed problem']);
  assert.match(prompts.join(' '), /Practice manager/);
  // The record it names is the run's subject, so it is not among its own competitors.
  assert.equal(r.body.subject_uid, 'co-subject');
  assert.deepEqual(r.body.candidates.map((x: any) => x.name), ['Quillon']);
  assert.deepEqual((await call(db, 'GET', `/${r.body.id}`)).body.context, r.body.context);
});

test('a typed subject stands over the context\'s; a product fills the market when the context has none', async () => {
  const db = world();
  context(db, 'context-one');
  context(db, 'context-two', ME, { directory_record_uid: null, product: 'Clinic diary', market_slug: null });
  assert.equal((await call(db, 'POST', '/analyze', { context_id: 'context-one', subject_uid: 'co-other' })).body.subject_uid, 'co-other');
  const p = await call(db, 'POST', '/analyze', { context_id: 'context-two' });
  assert.deepEqual([p.body.inputs.market, p.body.subject_uid, p.body.context.market_name], ['Clinic diary', null, null]);
});

test('an unusable context is refused before anything is run or stored', async () => {
  const db = world();
  context(db, 'context-one');
  context(db, 'context-theirs', OTHER);
  const cases: Array<[Record<string, unknown>, number, string]> = [
    [{ context_id: 'context-theirs' }, 404, 'context_not_found'], [{ context_id: 'context-none' }, 404, 'context_not_found'], [{ context_id: 7 }, 404, 'context_not_found'],
    [{ context_id: 'context-one', context_version: 2 }, 409, 'context_changed'], [{ context_id: 'context-one', context_version: '3' }, 400, 'invalid_context_version'],
    [{ context_id: 'context-one', context_version: 0 }, 400, 'invalid_context_version'], [{ context_version: 3 }, 400, 'context_id_required'],
  ];
  const answers = [];
  for (const [body, status, code] of cases) {
    const r = await call(db, 'POST', '/analyze', { market: 'Clinics', ...body });
    assert.deepEqual([r.status, r.body.error], [status, code], r.text);
    answers.push(r);
  }
  assert.deepEqual(answers[0].body, answers[1].body, "another member's context can be told from none");
  assert.equal(answers[3].body.current_version, 3);
  failSql = 'FROM research_competitive_contexts';
  const down = await call(db, 'POST', '/analyze', { market: 'Clinics', context_id: 'context-one' });
  assert.deepEqual([down.status, down.body.error], [503, 'context_unavailable']);
  assert.doesNotMatch(down.text, /no_such_table/);
  assert.deepEqual([n(db), prompts.length], [0, 0]);
});

test('without a version the run records the one it read; an edit or a delete afterwards changes nothing', async () => {
  const db = world();
  context(db, 'context-one');
  const { body: a } = await call(db, 'POST', '/analyze', { context_id: 'context-one' });
  assert.equal(a.context.version, 3);
  db.exec("UPDATE research_competitive_contexts SET version = 4, buyer = 'Someone else', market_slug = NULL");
  prompts = [];
  // A rerun that sends only one field fills the others from the copy.
  const again = await call(db, 'POST', `/${a.id}/rerun`, { inputs: { problem: 'New problem' } });
  assert.equal(again.status, 200, again.text);
  assert.match(prompts.join(' '), /Practice manager/);
  assert.match(prompts.join(' '), /New problem/);
  assert.doesNotMatch(prompts.join(' '), /Someone else/);
  const kept = JSON.parse((db.prepare('SELECT inputs_json FROM competitor_rerun_proposals').get() as any).inputs_json);
  assert.equal(kept.market, 'Clinic software');
  db.exec('DELETE FROM research_competitive_context_versions; DELETE FROM research_competitive_contexts');
  assert.deepEqual((await call(db, 'GET', `/${a.id}`)).body.context, a.context);
});

test('the read and both exports name the context, for the current version and an earlier one', async () => {
  const db = world();
  context(db, 'context-one');
  const { body: a } = await call(db, 'POST', '/analyze', { context_id: 'context-one' });
  const saved = await call(db, 'PATCH', `/${a.id}`, { title: 'Second title' }, ME, { 'If-Match': '1' });
  assert.equal(saved.body.version, 2);
  // A copy kept before contexts were recorded has no key; the analysis still names its context.
  db.exec("UPDATE competitor_analysis_versions SET snapshot_json = json_remove(snapshot_json, '$.context')");
  for (const v of ['', '&version=1']) {
    assert.deepEqual((await call(db, 'GET', `/${a.id}/export?format=json${v}`)).body.context, a.context);
    const md = head((await call(db, 'GET', `/${a.id}/export?format=md${v}`)).text);
    assert.ok(md.includes(['Context: Clinic scheduling (context-one) · version 3', '- Company record: Halden Grid (co-subject) · halden.example · website not verified',
      '- Buyer: Practice manager', '- Customer segment: Small clinics', '- Customer problem: No-shows leave gaps', '- Use case: Rebook a cancelled slot',
      '- Customer countries: PT, DE', '- Business model: Subscription', '- Purpose: Enter Germany', '- Market: Clinic software', '- Criteria: Pricing model, Product'].join('\n')), md);
  }
  // The record is read again at export, and is not the subject's when they differ.
  const { body: b } = await call(db, 'POST', '/analyze', { context_id: 'context-one', subject_uid: 'co-other' });
  db.exec("INSERT INTO research_company_reviews (uid, status, reason_code, reviewer, reviewed_on) VALUES ('co-subject', 'withdrawn', 'source_withdrawn', 1, '2026-12-02 09:00:00')");
  const md = head((await call(db, 'GET', `/${b.id}/export?format=md`)).text);
  assert.match(md, /Subject: Quillon/);
  assert.match(md, /- Company record: co-subject · the company record has been withdrawn/);
  assert.doesNotMatch(md, /Halden Grid/);
});

test('an account the Companies rule does not admit runs on the context without its record', async () => {
  const db = world();
  context(db, 'context-inv', INVESTOR);
  const r = await call(db, 'POST', '/analyze', { context_id: 'context-inv' }, INVESTOR);
  assert.equal(r.status, 200, r.text);
  assert.equal((db.prepare('SELECT subject_uid FROM competitor_analyses').get() as any).subject_uid, null);
  assert.deepEqual([r.body.context.fields.directory_record_uid, r.body.context.directory_record, r.body.context.fields.buyer], [null, 'withheld', 'Practice manager']);
  for (const f of ['json', 'md']) {
    const out = await call(db, 'GET', `/${r.body.id}/export?format=${f}`, undefined, INVESTOR);
    assert.doesNotMatch(out.text, /co-subject|halden\.example/);
    if (f === 'md') assert.match(out.text, /- Company record: withheld/);
  }
});

test('a run with no context works as before and prints no context line', async () => {
  const db = world();
  const r = await call(db, 'POST', '/analyze', { market: 'Clinics' });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.context, null);
  assert.equal((db.prepare('SELECT context_json FROM competitor_analyses').get() as any).context_json, null);
  assert.doesNotMatch((await call(db, 'GET', `/${r.body.id}/export?format=md`)).text, /Context:|Company record: withheld/);
  assert.equal((await call(db, 'POST', '/analyze', {})).body.error, 'market_required');
});

test('a rerun keeps a field cleared on purpose blank, and never goes without a market', async () => {
  const db = world();
  context(db, 'context-one');
  const { body: a } = await call(db, 'POST', '/analyze', { context_id: 'context-one' });
  const again = await call(db, 'POST', `/${a.id}/rerun`, { inputs: { market: '', target_customer: ' ', geography: '', problem: '' } });
  assert.equal(again.status, 200, again.text);
  const kept = JSON.parse((db.prepare('SELECT inputs_json FROM competitor_rerun_proposals').get() as any).inputs_json);
  assert.deepEqual([kept.market, kept.target_customer, kept.geography, kept.problem], ['Clinic software', '', '', '']);
});

test('the export says where the run used something other than the context', async () => {
  const db = world();
  context(db, 'context-one');
  const { body: a } = await call(db, 'POST', '/analyze', { context_id: 'context-one', target_customer: 'Hospital\ngroups' });
  const md = head((await call(db, 'GET', `/${a.id}/export?format=md`)).text);
  assert.match(md, /- Buyer: Practice manager/);
  assert.deepEqual(md.split('\n').filter((l) => l.includes('the run used')), ['- Target customer the run used: Hospital groups']);
  // A context that says nothing about a field cannot be departed from.
  context(db, 'context-bare', ME, { directory_record_uid: null, buyer: null, customer_segment: null });
  const { body: b } = await call(db, 'POST', '/analyze', { context_id: 'context-bare', target_customer: 'Hospitals' });
  assert.doesNotMatch((await call(db, 'GET', `/${b.id}/export?format=md`)).text, /the run used/);
  db.prepare("UPDATE competitor_analyses SET inputs_json = json_set(inputs_json, '$.geography', '') WHERE id = ?").run(a.id);
  assert.match((await call(db, 'GET', `/${a.id}/export?format=md`)).text, /- Geography the run used: left blank/);
});

test('a context with no market and no product is refused in its own words, unless a market is typed', async () => {
  const db = world();
  context(db, 'context-record', ME, { market_slug: null, product: null });
  const r = await call(db, 'POST', '/analyze', { context_id: 'context-record' });
  assert.deepEqual([r.status, r.body.error, n(db), prompts.length], [400, 'context_without_market', 0, 0]);
  assert.equal((await call(db, 'POST', '/analyze', { context_id: 'context-record', market: 'Clinics' })).status, 200);
});
