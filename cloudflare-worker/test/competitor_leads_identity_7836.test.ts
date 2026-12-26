/**
 * D7836 (#7836) — a competitor run builds no site from a name, stores the directory record a name settles on, and keeps
 * every other name as a lead.
 *
 * Held here, on the migrated schema with synthetic companies, a stubbed model and a stubbed web:
 *   - `resolveNames`: what settles a name (identifier, reviewed domain, match key, name) and what does not (two records,
 *     a record no longer served, a typed site that is another company's);
 *   - a run: leads, candidates, the subject, the site it reads, and no site built or fetched from a suggestion;
 *   - the read, the exports and the rerun proposal: stored identity checked now, older rows matched on read, leads apart;
 *   - a lead resolved by a picked record or a typed site, its refusals, and all-or-nothing writes;
 *   - an account the Companies rule does not admit: no directory id, name or fact anywhere;
 *   - an older row's site is not read until the member confirms it, and its stored sources still refresh;
 *   - source scans: no domain built from a name, and one fetch path.
 *
 * Run with:
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/competitor_leads_identity_7836.test.ts
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { withGuard } from './_guard_stub.mjs';
import { classifyReply } from './_classify_stub.mjs';
import competitors from '../src/routes/competitors.ts';
import { resolveNames } from '../src/services/competitorDirectoryLink.ts';
import { insertManualCandidate } from '../src/routes/_competitor_writes.ts';
import { __setPublicResolverForTest } from '../src/services/webFetch.ts';

const SECRET = 'unit-test-jwt-secret-d7836-0123456789';
const ME = 7836, OTHER = 7837, INVESTOR = 7838;
__setPublicResolverForTest(async () => ['93.184.216.34']);

const model = { discovery: [] as Array<Record<string, unknown>>, failSql: '' };
/** Every address the stubbed web was asked for. */
let asked: string[] = [];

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
  co.run('co-ledger', 'Ledgerline', 'https://ledgerline.example');
  co.run('co-down', 'Downco', 'https://down.example');
  co.run('co-nosite', 'Quietco', '');
  co.run('co-twin1', 'Twin', 'https://twin-one.example');
  co.run('co-twin2', 'twin', 'https://twin-two.example');
  co.run('co-subject', 'Halden Grid', 'https://halden.example');
  co.run('co-monday', 'Monday Works', 'https://monday.example');
  model.discovery = [];
  model.failSql = '';
  asked = [];
  return db;
}
const review = (db: DatabaseSync, uid: string, host: string, state = 'reviewed') => db.prepare(
  "INSERT INTO research_record_domains (record_kind, record_uid, host, review_state, reviewed_on, reviewer, proof_url) VALUES ('company', ?, ?, ?, '2026-12-01', 1, 'https://proof.example/x')").run(uid, host, state);
const nameRow = (db: DatabaseSync, uid: string, type: string, name: string) => db.prepare(
  "INSERT INTO research_record_names (record_kind, record_uid, name_type, name, source_name) VALUES ('company', ?, ?, ?, 'Fixture')").run(uid, type, name);
const idRow = (db: DatabaseSync, uid: string, scheme: string, value: string) => db.prepare(
  "INSERT INTO research_record_identifiers (record_kind, record_uid, scheme, value, source_name) VALUES ('company', ?, ?, ?, 'Fixture')").run(uid, scheme, value);
/** The review ledger's withdrawal: the row stays in the directory and is no longer served. */
const withdraw = (db: DatabaseSync, uid: string) => db.prepare(
  "INSERT INTO research_company_reviews (uid, status, reason_code, reviewer, reviewed_on) VALUES (?, 'withdrawn', 'source_withdrawn', 1, '2026-12-02 09:00:00')").run(uid);
const all = (db: DatabaseSync, sql: string, ...b: any[]) => db.prepare(sql).all(...b) as any[];
const count = (db: DatabaseSync, sql: string, ...b: any[]) => Number((db.prepare(sql).get(...b) as any).n);

/** The binding, with a statement naming `model.failSql` failing when it runs, alone or in a batch. */
function bound(db: DatabaseSync) {
  const d1: any = d1Over(db);
  return new Proxy(d1, {
    get(target, key) {
      if (key !== 'prepare') return typeof target[key] === 'function' ? target[key].bind(target) : target[key];
      return (sql: string) => target.prepare(model.failSql && sql.includes(model.failSql) ? 'INSERT INTO no_such_table_7836 SELECT ?1, ?20' : sql);
    },
  });
}
const app = new Hono<any>().route('/api/competitors', competitors);
async function call(db: DatabaseSync, method: string, path: string, body?: unknown, who = ME, headers: Record<string, string> = {}) {
  const token = await new SignJWT({ user_id: who, role: who === INVESTOR ? 'investor' : 'founder' }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
  const AI: any = withGuard({
    run: async (_m: string, input: any) => {
      const sys = String(input?.messages?.[0]?.content || '');
      const classed = classifyReply(input);
      if (classed) return classed;
      if (sys.includes('competitive-intelligence analyst')) return { response: JSON.stringify(model.discovery) };
      if (sys.includes('positioning/messaging')) return { response: '{"positioning":"Freight invoices."}' };
      return { response: '{"market_summary":"A crowded market."}' };
    },
  });
  const web = globalThis.fetch, saved = [console.warn, console.error];
  console.warn = () => {}; console.error = () => {};
  globalThis.fetch = (async (input: any) => {
    const url = String(input?.url ?? input);
    asked.push(url);
    if (url.includes('down.example')) return new Response('no', { status: 503, headers: { 'content-type': 'text/html' } });
    return new Response('<html><head><title>Page</title></head><body><h1>Freight</h1><p>Plans from $99 a month.</p></body></html>', { status: 200, headers: { 'content-type': 'text/html' } });
  }) as typeof fetch;
  try {
    const res = await app.fetch(new Request(`http://t/api/competitors${path}`, {
      method, headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
    }), { JWT_SECRET: SECRET, ENVIRONMENT: 'development', DB: bound(db), AI } as any, { waitUntil() {}, passThroughOnException() {} } as any);
    const text = await res.text();
    let json: any = text;
    try { json = JSON.parse(text); } catch { /* Markdown */ }
    return { status: res.status, body: json, text };
  } finally { globalThis.fetch = web; [console.warn, console.error] = saved; }
}
const run = async (db: DatabaseSync, names: Array<Record<string, unknown> | string>, who = ME, extra: Record<string, unknown> = {}) => {
  model.discovery = names.map((n) => (typeof n === 'string' ? { name: n, category: 'direct' } : n));
  const r = await call(db, 'POST', '/analyze', { market: 'Freight invoices', ...extra }, who);
  assert.equal(r.status, 200, r.text);
  return r.body;
};
const by = (rows: any[], name: string) => rows.find((r) => r.name === name);
/** The hosts the web was asked for, without the run's own repeated pages. */
const hosts = () => [...new Set(asked.map((u) => new URL(u).hostname))].sort();

test('a name settles by identifier, reviewed domain, match key or name; two records, or none served, settle nothing', async () => {
  const db = world();
  idRow(db, 'co-ledger', 'gb_companies_house', 'SC123456');
  nameRow(db, 'co-ledger', 'match_key', 'ledger line ltd');
  nameRow(db, 'co-ledger', 'former', 'Oldline');
  review(db, 'co-monday', 'monday.example');
  const settle = async (name: string, site?: string) => {
    const [r] = await resolveNames(d1Over(db) as any, [{ name, site }]);
    return r.state === 'resolved' ? [r.how, r.record.uid] : r.state;
  };
  assert.deepEqual(await settle('sc123456'), ['identifier', 'co-ledger']);
  assert.deepEqual(await settle('co-twin1'), ['identifier', 'co-twin1'], 'the uid itself');
  assert.deepEqual(await settle('Anything', 'https://www.monday.example/pricing'), ['reviewed_domain', 'co-monday'], 'a typed site');
  assert.deepEqual(await settle('Monday.example'), ['reviewed_domain', 'co-monday'], 'a name that is a host');
  assert.deepEqual(await settle('ledger line ltd'), ['match_key', 'co-ledger']);
  assert.deepEqual(await settle('OLDLINE'), ['name', 'co-ledger']);
  assert.deepEqual(await settle(' ledgerline '), ['name', 'co-ledger']);
  assert.equal(await settle('Twin'), 'ambiguous');
  assert.equal(await settle('Nobody Knows'), 'none');
  review(db, 'co-down', 'shared.example');
  review(db, 'co-nosite', 'shared.example');
  assert.equal(await settle('Quietco', 'https://shared.example'), 'ambiguous', 'one host reviewed for two records settles nothing');
  // A host the directory records but nobody reviewed is no evidence, and a record with another site is another company.
  assert.equal(await settle('Other', 'https://ledgerline.example'), 'none');
  assert.equal(await settle('Ledgerline', 'https://another.example'), 'none');
  assert.deepEqual(await settle('Ledgerline', 'https://ledgerline.example'), ['name', 'co-ledger']);
  // A key on one record and the same name on another is two records.
  nameRow(db, 'co-down', 'match_key', 'ledgerline');
  assert.equal(await settle('Ledgerline'), 'ambiguous');
  // A record the ledger withdrew does not count, so the other twin is the only one.
  withdraw(db, 'co-twin2');
  assert.deepEqual(await settle('Twin'), ['name', 'co-twin1']);
});

test('a run: an unknown name with a suggested domain is a lead, nothing is fetched for it and no candidate is written', async () => {
  const db = world();
  const a = await run(db, [{ name: 'Nobody Knows', domain: 'https://nobody.example/x', category: 'adjacent' }]);
  assert.deepEqual(a.candidates, []);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM competitor_candidates'), 0);
  assert.deepEqual(asked, [], 'the suggestion is never read, and no site is built from the name');
  const [l] = a.leads;
  assert.deepEqual([l.name, l.state, l.needs, l.suggested_domain, l.directory_uid, l.category], ['Nobody Knows', 'unresolved', 'record_or_site', 'nobody.example', null, null]);
  assert.ok(l.needs_text);
  assert.equal('summary' in l || 'relevance_score' in l, false, 'a lead states no finding and no score');
  assert.equal(a.evidence.status, 'insufficient');
  assert.equal((await call(db, 'GET', '')).body.analyses[0].evidence.status, 'insufficient', 'the list says the same');
});

test('a run: a resolved company with a page read is a candidate; one with nothing read, or no site, is a lead that names its record', async () => {
  const db = world();
  const a = await run(db, ['Ledgerline', 'Downco', 'Quietco', 'Twin']);
  assert.deepEqual(a.candidates.map((c: any) => [c.name, c.directory_uid, c.directory_state, c.directory_resolution, c.url, c.site_origin, c.site_state]),
    [['Ledgerline', 'co-ledger', 'linked', 'name', 'https://ledgerline.example/', 'record', 'not_verified']]);
  const line = (n: string) => { const l = by(a.leads, n); return [l.state, l.needs, l.directory_uid]; };
  assert.deepEqual(line('Downco'), ['nothing_read', 'readable_page', 'co-down']);
  assert.deepEqual(line('Quietco'), ['nothing_read', 'site', 'co-nosite']);
  assert.deepEqual(line('Twin'), ['unresolved', 'one_record', null], 'an ambiguous name carries no record');
  assert.deepEqual(hosts(), ['down.example', 'ledgerline.example'], 'only recorded sites are read');
  assert.ok(a.sources.some((s: any) => s.candidate_id === by(a.leads, 'Downco').id && s.status === 503), 'the failed read is kept under the lead');
  assert.deepEqual(a.candidates[0].details.pricing.length > 0, true, 'pricing strings are written as before');
  assert.deepEqual([...new Set(a.signals.map((g: any) => g.signal_type))].sort(), ['pricing', 'web']);
});

test('a run: the reviewed domain is the site, and a rejected one never is', async () => {
  const db = world();
  review(db, 'co-ledger', 'ledger-reviewed.example');
  review(db, 'co-monday', 'monday.example', 'rejected');
  const a = await run(db, ['Ledgerline', 'Monday Works']);
  const c = by(a.candidates, 'Ledgerline');
  assert.deepEqual([c.domain, c.site_origin, c.site_state], ['ledger-reviewed.example', 'reviewed_domain', 'verified']);
  assert.deepEqual(hosts(), ['ledger-reviewed.example']);
  assert.equal(by(a.leads, 'Monday Works').needs, 'site');
});

test('a run: with several reviewed domains, the recorded website is the site when it is one of them', async () => {
  const db = world();
  review(db, 'co-ledger', 'aaa-first.example');
  review(db, 'co-ledger', 'ledgerline.example');
  const c = (await run(db, ['Ledgerline'])).candidates[0];
  assert.deepEqual([c.url, c.site_origin, c.site_state], ['https://ledgerline.example/', 'reviewed_domain', 'verified']);
});

test('a rerun: the subject is known by its record, after its name and site changed in the directory', async () => {
  const db = world();
  const a = await run(db, [], ME, { subject_uid: 'co-subject' });
  db.prepare("UPDATE research_company_directory SET name = 'Halden Renamed', website = 'https://renamed.example' WHERE uid = 'co-subject'").run();
  model.discovery = [{ name: 'Halden Renamed' }];
  const p = (await call(db, 'POST', `/${a.id}/rerun`, {})).body;
  // D7837: its own site is read to compare with, at the address the directory has each time; it is still no candidate and no lead.
  assert.deepEqual([p.candidates.add, p.leads.add, hosts()], [[], [], ['halden.example', 'renamed.example']]);
});

test('a run: a name that settles on the subject is excluded, and two names of one record are one company', async () => {
  const db = world();
  nameRow(db, 'co-subject', 'brand', 'HG Power');
  nameRow(db, 'co-ledger', 'alias', 'LL Freight');
  const a = await run(db, ['HG Power', 'Ledgerline', 'LL Freight'], ME, { subject_uid: 'co-subject' });
  assert.deepEqual(a.candidates.map((c: any) => c.name), ['Ledgerline']);
  assert.deepEqual(a.leads, []);
  assert.equal(a.output.run_steps[1].companies, 1);
});

test('the read: a record no longer served shows none of its data, and an older row is matched on read', async () => {
  const db = world();
  const a = await run(db, ['Ledgerline']);
  db.prepare("INSERT INTO competitor_candidates (id, analysis_id, name, domain, url, position) VALUES ('old-1', ?, 'Monday Works', 'mondayworks.com', 'https://mondayworks.com', 5)").run(a.id);
  const before = (await call(db, 'GET', `/${a.id}`)).body;
  const old = by(before.candidates, 'Monday Works');
  assert.deepEqual([old.directory_uid, old.directory_state, old.site_origin, old.site_state], ['co-monday', 'matched_on_read', null, 'not_verified']);
  withdraw(db, 'co-ledger');
  const after = by((await call(db, 'GET', `/${a.id}`)).body.candidates, 'Ledgerline');
  assert.deepEqual([after.directory_uid, after.directory_state, after.domain, after.url], [null, 'no_longer_available', null, null]);
  assert.equal(count(db, "SELECT COUNT(*) AS n FROM competitor_candidates WHERE directory_uid = 'co-ledger'"), 1, 'the uid stays on the row');
  const md = (await call(db, 'GET', `/${a.id}/export?format=md`)).text;
  assert.match(md, /Company record: no longer available/);
  assert.doesNotMatch(md, /co-ledger/);
  // Its site is not read either.
  asked = [];
  const crawl = await call(db, 'POST', `/${a.id}/candidates/${after.id}/crawl`, {});
  assert.deepEqual([crawl.status, crawl.body.error, asked], [409, 'record_not_available', []]);
});

test('a saved version checks its company records against the rows served now', async () => {
  const db = world();
  const a = await run(db, ['Ledgerline', 'Nobody Knows']);
  assert.equal((await call(db, 'PATCH', `/${a.id}`, { title: 'Two' }, ME, { 'If-Match': '1' })).status, 200);
  const v1 = async () => (await call(db, 'GET', `/${a.id}/export?version=1`)).body;
  assert.equal((await v1()).candidates[0].directory_state, 'linked');
  assert.equal((await v1()).leads[0].name, 'Nobody Knows');
  withdraw(db, 'co-ledger');
  const c = (await v1()).candidates[0];
  assert.deepEqual([c.directory_uid, c.directory_state, c.url], [null, 'no_longer_available', null]);
});

test('the exports carry leads apart from the competitors', async () => {
  const db = world();
  const a = await run(db, ['Ledgerline', { name: 'Nobody Knows', domain: 'nobody.example' }]);
  const json = (await call(db, 'GET', `/${a.id}/export`)).body;
  assert.deepEqual([json.candidates.map((c: any) => c.name), json.leads.map((l: any) => l.name)], [['Ledgerline'], ['Nobody Knows']]);
  const md = (await call(db, 'GET', `/${a.id}/export?format=md`)).text;
  const [head, tail] = md.split('## Leads (not competitors)');
  assert.match(head, /### Ledgerline[^\n]*\n- URL: https:\/\/ledgerline\.example\/ \(site not verified\)\n- Company record: co-ledger \(matched by name\)/);
  assert.doesNotMatch(head, /Nobody Knows/);
  assert.match(tail, /^\n- Nobody Knows: No directory company has this name\..* Suggested site, not read: nobody\.example/);
});

test('a lead is resolved by a picked record: same id, the record’s site, and it is no longer a lead', async () => {
  const db = world();
  const a = await run(db, [{ name: 'Twin', category: 'adjacent' }]);
  const lead = a.leads[0];
  const r = await call(db, 'POST', `/${a.id}/candidates`, { lead_id: lead.id, directory_uid: 'co-twin2', category: 'adjacent' });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.leads, []);
  const c = r.body.candidates[0];
  assert.deepEqual([c.id, c.name, c.category, c.origin, c.directory_uid, c.directory_resolution, c.url, c.site_origin],
    [lead.id, 'Twin', 'adjacent', 'manual', 'co-twin2', 'member', 'https://twin-two.example/', 'record']);
  const again = await call(db, 'POST', `/${a.id}/candidates`, { lead_id: lead.id, directory_uid: 'co-twin1', category: 'direct' });
  assert.deepEqual([again.status, again.body.error], [404, 'lead_not_found']);
});

test('a lead is resolved by a typed site, stored as the member’s and not verified', async () => {
  const db = world();
  const a = await run(db, ['Nobody Knows']);
  const r = await call(db, 'POST', `/${a.id}/candidates`, { lead_id: a.leads[0].id, url: 'nobody-real.example', category: 'direct' });
  assert.equal(r.status, 200, r.text);
  const c = r.body.candidates[0];
  assert.deepEqual([c.id, c.domain, c.site_origin, c.site_state, c.directory_state], [a.leads[0].id, 'nobody-real.example', 'member', 'not_verified', 'none']);
  assert.deepEqual(r.body.leads, []);
});

test('refusals leave the lead a lead', async () => {
  const db = world();
  const a = await run(db, ['Twin'], ME, { subject_uid: 'co-subject' });
  const lead_id = a.leads[0].id;
  const send = async (body: any, who = ME) => { const r = await call(db, 'POST', `/${a.id}/candidates`, body, who); return [r.status, r.body.error]; };
  assert.deepEqual(await send({ lead_id }), [400, 'lead_needs_record_or_site']);
  assert.deepEqual(await send({ lead_id, directory_uid: 'co-twin1', url: 'x.example' }), [400, 'lead_record_or_site']);
  assert.deepEqual(await send({ lead_id, url: 'not a site' }), [400, 'site_invalid']);
  assert.deepEqual(await send({ lead_id, directory_uid: 'co-absent' }), [404, 'company_not_found']);
  withdraw(db, 'co-twin1');
  assert.deepEqual(await send({ lead_id, directory_uid: 'co-twin1' }), [404, 'company_not_found'], 'a record that is no longer served');
  assert.deepEqual(await send({ lead_id, directory_uid: 'co-subject' }), [400, 'subject_not_candidate']);
  assert.deepEqual(await send({ lead_id, url: 'https://halden.example' }), [400, 'subject_not_candidate']);
  assert.deepEqual(await send({ lead_id: 'nope', url: 'x.example' }), [404, 'lead_not_found']);
  assert.deepEqual(await send({ name: 'Twin', directory_uid: 'co-twin1' }), [400, 'lead_required']);
  assert.deepEqual(await send({ lead_id, directory_uid: 'co-twin1' }, OTHER), [404, 'not_found']);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM competitor_candidates'), 0);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM competitor_leads WHERE id = ?', lead_id), 1);
});

test('the subject is refused by the uid stored on the analysis, when its inputs do not carry it', async () => {
  const db = world();
  const a = await run(db, ['Twin'], ME, { subject_uid: 'co-subject' });
  db.prepare("UPDATE competitor_analyses SET inputs_json = json_remove(inputs_json, '$.subject') WHERE id = ?").run(a.id);
  const r = await call(db, 'POST', `/${a.id}/candidates`, { lead_id: a.leads[0].id, directory_uid: 'co-subject', category: 'direct' });
  assert.deepEqual([r.status, r.body.error], [400, 'subject_not_candidate']);
});

test('a rerun does not propose a name that is already a lead, or one that stays a competitor', async () => {
  const db = world();
  const a = await run(db, ['Nobody Knows']);
  await call(db, 'POST', `/${a.id}/candidates`, { name: 'Hand Made' });
  model.discovery = [{ name: 'nobody knows' }, { name: 'Hand Made' }, { name: 'New Name' }];
  const p = (await call(db, 'POST', `/${a.id}/rerun`, {})).body;
  assert.deepEqual(p.leads.add.map((l: any) => l.name), ['New Name']);
});

test('a hand-add of a name alone stores no site; one that settles on the subject is refused', async () => {
  const db = world();
  nameRow(db, 'co-subject', 'brand', 'HG Power');
  const a = await run(db, [], ME, { subject_uid: 'co-subject' });
  const r = await call(db, 'POST', `/${a.id}/candidates`, { name: 'Ledgerline' });
  const c = r.body.candidates[0];
  assert.deepEqual([c.domain, c.url, c.site_origin, c.site_state, c.directory_uid, c.directory_resolution], [null, null, null, null, 'co-ledger', 'name']);
  const s = await call(db, 'POST', `/${a.id}/candidates`, { name: 'HG Power' });
  assert.deepEqual([s.status, s.body.error], [400, 'subject_not_candidate']);
  // The Validate and fill writers call the same insert, with no lead and no record.
  const w = await insertManualCandidate({ DB: d1Over(db) } as any, ME, a.id, { market: 'x' }, { name: 'Haulr' });
  assert.deepEqual([w.domain, w.url], [null, null]);
  assert.deepEqual(all(db, 'SELECT domain, url, directory_resolution FROM competitor_candidates WHERE id = ?', w.id).map((x) => ({ ...x })), [{ domain: null, url: null, directory_resolution: 'unresolved' }]);
});

test('a hand-add and a lead are stored whole or not at all', async () => {
  const db = world();
  const a = await run(db, ['Nobody Knows']);
  const lead_id = a.leads[0].id;
  for (const failSql of ['INSERT INTO competitor_sources', 'DELETE FROM competitor_leads WHERE id', 'UPDATE competitor_analyses SET edited = 1']) {
    for (const body of [{ lead_id, url: 'https://real.example', crawl: true, category: 'direct' }, { name: 'Haulr', url: 'https://haulr.example', crawl: true }]) {
      model.failSql = failSql;
      const r = await call(db, 'POST', `/${a.id}/candidates`, body);
      model.failSql = '';
      assert.deepEqual([r.status, r.body.error], [503, 'save_failed'], failSql);
      assert.equal(count(db, 'SELECT COUNT(*) AS n FROM competitor_candidates'), 0, `${failSql}: no candidate`);
      assert.equal(count(db, 'SELECT COUNT(*) AS n FROM competitor_sources'), 0, `${failSql}: no source`);
      assert.equal(count(db, 'SELECT COUNT(*) AS n FROM competitor_leads'), 1, `${failSql}: still a lead`);
    }
  }
});

test('a lead removed while it is being resolved stores nothing', async () => {
  const db = world();
  const a = await run(db, ['Nobody Knows']);
  const lead = a.leads[0];
  db.prepare('DELETE FROM competitor_leads WHERE id = ?').run(lead.id);
  await assert.rejects(insertManualCandidate({ DB: d1Over(db) } as any, ME, a.id, { market: 'x' }, { name: lead.name, url: 'https://real.example', leadId: lead.id }), /lead_gone/);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM competitor_candidates'), 0);
});

test('a lead is removed with its failed reads; a competitor’s id, another member and a second press get 404', async () => {
  const db = world();
  const a = await run(db, ['Ledgerline', 'Downco']);
  const lead = a.leads[0], cand = a.candidates[0];
  const del = async (id: string, who = ME) => (await call(db, 'DELETE', `/${a.id}/leads/${id}`, undefined, who));
  assert.equal((await del(lead.id, OTHER)).status, 404);
  assert.equal((await del(cand.id)).status, 404);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM competitor_leads'), 1);
  assert.ok(count(db, 'SELECT COUNT(*) AS n FROM competitor_sources WHERE candidate_id = ?', cand.id) > 0, 'a competitor’s sources stay');
  const r = await del(lead.id);
  assert.deepEqual([r.status, r.body.leads], [200, []]);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM competitor_sources WHERE candidate_id = ?', lead.id), 0);
  assert.equal((await del(lead.id)).status, 404);
});

test('a rerun proposes leads apart; a lead that is found keeps its id, and one is added only when ticked', async () => {
  const db = world();
  const a = await run(db, ['Ledgerline', 'Downco', 'Monday Works']);
  const down = by(a.leads, 'Downco');
  db.prepare("UPDATE research_company_directory SET website = 'https://up.example' WHERE uid = 'co-down'").run();
  model.discovery = [{ name: 'Downco' }, { name: 'Ledgerline' }, { name: 'New Name', domain: 'new.example' }, { name: 'Monday Works' }];
  db.prepare("DELETE FROM research_company_directory WHERE uid = 'co-monday'").run();
  const p = (await call(db, 'POST', `/${a.id}/rerun`, {})).body;
  assert.deepEqual(p.candidates.add.map((c: any) => [c.name, c.directory_uid, c.site_state]), [['Downco', 'co-down', 'not_verified']]);
  assert.deepEqual(p.candidates.remove.map((c: any) => [c.name, c.lead_now]), [['Monday Works', true]]);
  assert.deepEqual(p.leads.add.map((l: any) => l.name).sort(), ['Monday Works', 'New Name']);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM competitor_leads'), 1, 'a proposal writes nothing');
  const lead = (n: string) => by(p.leads.add, n).id;
  // Monday Works is ticked as a lead but not removed, so it stays a competitor and nothing else.
  const r = await call(db, 'POST', `/${a.id}/rerun/apply`, { proposal_id: p.proposal_id, add: [p.candidates.add[0].id], add_leads: [lead('New Name'), lead('Monday Works')] }, ME, { 'If-Match': String(p.base_version) });
  assert.equal(r.status, 200, r.text);
  assert.equal(by(r.body.candidates, 'Downco').id, down.id, 'the lead’s id');
  assert.deepEqual(r.body.leads.map((l: any) => l.name), ['New Name']);
  assert.equal(r.body.applied.leads_added, 1);
  assert.ok(r.body.sources.filter((s: any) => s.candidate_id === down.id).every((s: any) => s.status === 200), 'the read that failed is replaced');
  const names = [...r.body.candidates, ...r.body.leads].map((x: any) => x.name);
  assert.equal(new Set(names).size, names.length, 'nothing is both');
});

test('an account the Companies rule does not admit: no directory id, name or fact in a run, a read, a proposal or an export', async () => {
  const db = world();
  review(db, 'co-ledger', 'ledgerline.example');
  const DIRECTORY = /co-(ledger|twin|down|subject)|ledgerline\.example|matched by|nothing_read|one_record/;
  const a = await run(db, ['Suggested'], INVESTOR, { known_competitors: 'Ledgerline, Twin, Nobody Knows' });
  assert.deepEqual(a.candidates, []);
  assert.deepEqual(a.leads.map((l: any) => [l.state, l.needs]), Array(3).fill(['unresolved', 'site']), 'a listed name and an unlisted one read the same');
  assert.deepEqual(asked, []);
  // Rows it stored while it was admitted.
  db.prepare("INSERT INTO competitor_candidates (id, analysis_id, name, domain, url, directory_uid, directory_resolution, site_origin) VALUES ('was', ?, 'Ledgerline Was', 'ledgerline.example', 'https://ledgerline.example/', 'co-ledger', 'name', 'reviewed_domain')").run(a.id);
  db.prepare("UPDATE competitor_leads SET state = 'nothing_read', needs = 'readable_page', directory_uid = 'co-twin1', directory_resolution = 'name' WHERE name = 'Twin'").run();
  db.prepare("UPDATE competitor_analyses SET subject_uid = 'co-subject', inputs_json = json_set(inputs_json, '$.subject', json('{\"uid\":\"co-subject\",\"name\":\"Halden Grid\",\"domain\":\"halden.example\"}')) WHERE id = ?").run(a.id);
  db.prepare("UPDATE competitor_analysis_outputs SET output_json = json_set(output_json, '$.excluded', json('[{\"name\":\"Halden Grid\",\"uid\":\"co-subject\",\"domain\":\"halden.example\",\"reason\":\"subject\"}]'))").run();
  for (const [label, r] of [
    ['read', await call(db, 'GET', `/${a.id}`, undefined, INVESTOR)],
    ['json', await call(db, 'GET', `/${a.id}/export`, undefined, INVESTOR)],
    ['markdown', await call(db, 'GET', `/${a.id}/export?format=md`, undefined, INVESTOR)],
    ['proposal', await call(db, 'POST', `/${a.id}/rerun`, {}, INVESTOR)],
    ['hand-add', await call(db, 'POST', `/${a.id}/candidates`, { name: 'Downco' }, INVESTOR)],
  ] as const) {
    assert.equal(r.status, 200, `${label}: ${r.text}`);
    assert.doesNotMatch(r.text, DIRECTORY, label);
    assert.doesNotMatch(r.text, /halden\.example/, label);
  }
  const read = (await call(db, 'GET', `/${a.id}`, undefined, INVESTOR)).body;
  assert.equal(by(read.candidates, 'Ledgerline Was').site_origin, 'withheld');
  assert.equal(read.inputs.subject.name, 'Halden Grid', 'the name it saved stays');
  // One refusal, whether or not the record exists, and the lead stays.
  const lead_id = read.leads[0].id;
  for (const directory_uid of ['co-twin1', 'co-absent', 'co-subject']) {
    const r = await call(db, 'POST', `/${a.id}/candidates`, { lead_id, directory_uid }, INVESTOR);
    assert.deepEqual([r.status, r.body.error], [403, 'companies_licence_required'], directory_uid);
  }
  assert.equal((await call(db, 'POST', `/${a.id}/candidates/was/crawl`, {}, INVESTOR)).status, 403);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM competitor_leads'), 3);
});

test('Q1 A: a site an earlier run stored is not read until the member confirms it; its stored sources still refresh', async () => {
  const db = world();
  const a = await run(db, []);
  const old = (id: string, name: string) => db.prepare('INSERT INTO competitor_candidates (id, analysis_id, name, domain, url) VALUES (?, ?, ?, ?, ?)').run(id, a.id, name, `${name}.example`, `https://${name}.example`);
  old('o1', 'oldone'); old('o2', 'oldtwo');
  db.prepare("INSERT INTO competitor_sources (id, analysis_id, candidate_id, url, kind, title, status, fetched_at) VALUES ('s1', ?, 'o1', 'https://oldone.example/', 'homepage', 'Old', 200, '2026-01-01')").run(a.id);
  asked = [];
  const r = await call(db, 'POST', `/${a.id}/candidates/o1/crawl`, {});
  assert.deepEqual([r.status, r.body.error, asked], [409, 'site_not_confirmed', []]);
  const refreshed = await call(db, 'POST', `/${a.id}/refresh`, {});
  assert.deepEqual([refreshed.body.refresh.fetched, hosts()], [1, ['oldone.example']]);
  const ok = await call(db, 'POST', `/${a.id}/candidates/o1/crawl?confirm_site=1`, {});
  assert.equal(ok.status, 200, ok.text);
  assert.equal(by(ok.body.candidates, 'oldone').site_origin, 'member');
  // A page of another site confirms nothing; a page of this one does.
  await call(db, 'POST', `/${a.id}/candidates/o2/sources`, { url: 'https://press.example/story' });
  assert.equal((await call(db, 'POST', `/${a.id}/candidates/o2/crawl`, {})).status, 409);
  await call(db, 'POST', `/${a.id}/candidates/o2/sources`, { url: 'https://www.oldtwo.example/about' });
  assert.equal((await call(db, 'POST', `/${a.id}/candidates/o2/crawl`, {})).status, 200);
});

test('a directory that cannot be read: a run’s names are leads to rerun, and a hand-add stays matched on read', async () => {
  const db = world();
  model.failSql = 'FROM research_record_identifiers';
  const a = await run(db, ['Ledgerline']);
  assert.deepEqual([a.candidates.length, a.leads[0].needs], [0, 'run_again']);
  const r = await call(db, 'POST', `/${a.id}/candidates`, { name: 'Downco' });
  model.failSql = '';
  assert.equal(r.status, 200, r.text);
  assert.equal(by((await call(db, 'GET', `/${a.id}`)).body.candidates, 'Downco').directory_state, 'matched_on_read');
});

test('no code builds a domain from a name, and a run, a rerun and a refresh read through fetchPage alone', () => {
  const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
  for (const p of ['services/competitorAnalysis.ts', 'services/competitorDirectoryLink.ts', 'routes/_competitor_writes.ts', 'routes/competitors.ts']) {
    const code = src(p);
    assert.doesNotMatch(code, /guessDomain|\}\.(com|io|ai|co|net|org|app)\b/, `${p}: a domain built from text`);
    assert.doesNotMatch(code, /(?<![\w.])fetch\(|globalThis\.fetch|\bcrawlSite\(|\bfetchGuarded\(/, `${p}: a read outside fetchPage`);
  }
  assert.match(src('services/competitorAnalysis.ts'), /await fetchPage\(env, url, \{ userId \}\)/);
});
