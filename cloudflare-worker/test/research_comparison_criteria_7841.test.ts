/**
 * #7841 (D7841) part 1: a comparison's chosen rows and their order, and the table builder. Real routers on the migrated
 * schema, with synthetic companies, facts and funds. A comparison with no chosen rows is held deep-equal to the
 * comparisons read, so today's answer cannot drift.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/research_comparison_criteria_7841.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import criteria, { mount } from '../src/routes/research_project_comparison_criteria.ts';
import comparisons, { ATTRIBUTES } from '../src/routes/research_project_comparisons.ts';
import projects from '../src/routes/research_projects.ts';
import studies from '../src/routes/research_studies.ts';
import { COMPANY_FACT_ATTRIBUTES } from '../src/services/researchCompanyFacts.ts';
import { observationStatements } from '../src/services/researchFundObservations.ts';
import { CRITERIA_LIMIT, offeredCriteria } from '../src/services/researchComparisonCriteria.ts';

const SECRET = ['synthetic', 'comparison', 'criteria', '7841', 'seed'].join('-'), OWNER = 1, OTHER = 2, INVESTOR = 3;
const FINANCIAL = ['employees', 'last_round', 'funding_total', 'revenue'];

function fixture() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  for (const t of ['research_company_facts', 'research_company_directory', 'users']) db.exec(`DELETE FROM ${t}`);
  db.exec(`INSERT INTO users(id,email,name,role,is_active) VALUES (1,'o@example.invalid','Synthetic owner','founder',1),(2,'x@example.invalid','Synthetic other','founder',1),(3,'i@example.invalid','Synthetic investor','investor',1);
    INSERT INTO research_projects(id,uid,owner_user_id,title,question,created_by) VALUES (1,'p1',1,'Synthetic project','Which?',1),(2,'p2',2,'Other project','Which?',2),(3,'p3',3,'Investor project','Which?',3);
    INSERT INTO research_company_reviews(uid,status,reason_code,reviewer,reviewed_on) VALUES ('co-held','held','source_withdrawn',1,'2026-11-01'),('co-out','withdrawn','source_withdrawn',1,'2026-11-01');
    INSERT INTO research_fund_sources(source_name,title,terms_status,terms_quote,evidence_url,evidence,verdict,verdict_reason,reviewed_on) VALUES ('Synthetic List','Synthetic List','found','Terms.','https://example.test/t','Terms.','republish allowed','Sample.','2026-10-01');
    INSERT INTO research_fund_directory(uid,name,hq,fund_size_cents,fund_year,sector_focus,source_name,source_url,as_of) VALUES ('fund-a','Synthetic Fund','Berlin',5000000000,2021,'Robotics','Synthetic List','https://example.test/f','2026-10-04')`);
  const co = db.prepare(`INSERT INTO research_company_directory(uid,name,website,country,sector,founded_year,source_name,source_url,as_of) VALUES (?,?,?,'Germany','robotics',2019,'Synthetic Registry','https://example.test/s','2026-09-30')`);
  for (const [uid, name] of [['co-a', 'Alpha'], ['co-b', 'Beta'], ['co-held', 'Held now'], ['co-out', 'Out now'], ['co-gone', 'Gone now']]) co.run(uid, name, `https://${uid}.example.test`);
  const cmp = db.prepare('INSERT INTO research_project_comparisons(id,uid,project_id,owner_user_id,kind,title,created_by) VALUES (?,?,?,?,?,?,?)');
  cmp.run(1, 'k1', 1, 1, 'company', 'Companies', 1); cmp.run(2, 'k2', 1, 1, 'fund', 'Funds', 1); cmp.run(3, 'k3', 2, 2, 'company', 'Theirs', 2); cmp.run(4, 'k4', 3, 3, 'company', 'Saved', 3);
  const sub = db.prepare('INSERT INTO research_project_subjects(id,project_id,owner_user_id,kind,directory_uid,name,created_by) VALUES (?,?,?,?,?,?,?)');
  const mem = db.prepare('INSERT INTO research_project_comparison_members(comparison_id,subject_id,kind,position,created_by) VALUES (?,?,?,?,?)');
  ['co-a', 'co-b', 'co-held', 'co-out', 'co-gone'].forEach((uid, i) => { sub.run(i + 1, 1, 1, 'company', uid, `${uid} (saved)`, 1); mem.run(1, i + 1, 'company', i + 1, 1); });
  sub.run(10, 1, 1, 'fund', 'fund-a', 'fund-a (saved)', 1); mem.run(2, 10, 'fund', 1, 1);
  sub.run(11, 3, 3, 'company', 'co-a', 'co-a (saved)', 3); mem.run(4, 11, 'company', 1, 3);
  db.exec("DELETE FROM research_company_directory WHERE uid = 'co-gone'");
  db.exec('PRAGMA foreign_keys = ON');
  const fact = (uid: string, key: string, attribute: string, o: Record<string, any> = {}) => db
    .prepare(`INSERT INTO research_company_facts(company_uid,fact_key,attribute,value,statement_type,source_url,publisher,passage,published_at,retrieved_at,reviewed_at,reviewed_by,state,conflicts_with_key,manifest_name)
      VALUES (?,?,?,?,?,?,?,?,?,?,'2026-11-20','PRIVATE-REVIEWER',?,?,'PRIVATE-MANIFEST')`)
    .run(uid, key, attribute, (o.state ?? 'found') === 'found' || o.state === 'outdated' ? o.value ?? `Synthetic ${key}` : null, o.type ?? 'company_statement', `https://example.test/${key}`, `Publisher ${key}`,
      (o.state ?? 'found') === 'found' || o.state === 'outdated' ? 'As written.' : null, o.published ?? null, o.at ?? '2026-11-16', o.state ?? 'found', o.conflicts ?? null);
  const app = new Hono<any>();
  for (const r of [criteria, comparisons, studies, projects]) app.route('/api/research/projects', r as any);
  app.onError((e, c) => c.json({ detail: e.message }, e.message === 'Unauthorized' ? 401 : 500));
  const env: any = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development' };
  const call = async (method: string, path: string, body?: unknown, who: number | null = OWNER) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (who) headers.Authorization = `Bearer ${await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET))}`;
    const r = await app.request(`/api/research/projects${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, env);
    return { status: r.status, body: await r.json() as any };
  };
  const at = (k = 'k1', p = 'p1') => `/${p}/comparisons/${k}`;
  const choose = async (keys: string[], k = 'k1') => { const r = await call('PUT', `${at(k)}/criteria`, { criteria: keys }); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
  const table = async (k = 'k1', p = 'p1', who = OWNER) => { const r = await call('GET', `${at(k, p)}/table`, undefined, who); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
  const today = async (k = 'k1') => (await call('GET', '/p1/comparisons')).body.comparisons.find((x: any) => x.uid === k);
  const kept = () => db.prepare('SELECT comparison_id AS k, criterion, position FROM research_project_comparison_criteria ORDER BY 1, 3').all().map((r: any) => `${r.k}:${r.position}:${r.criterion}`);
  return { db, env, call, at, choose, table, today, kept, fact };
}
const withF = (fn: (f: ReturnType<typeof fixture>) => Promise<void>) => async () => { const f = fixture(); try { await fn(f); } finally { f.db.close(); } };
const cellOf = (t: any, uid: string, key: string) => t.members.find((m: any) => m.uid === uid).values[key];

test('the rows on offer: the twelve recorded attributes once each, grouped, then the four optional ones; funds as they are', () => {
  const company = offeredCriteria('company');
  assert.deepEqual(company.filter((o) => o.evidence).map((o) => o.key).sort(), [...COMPANY_FACT_ATTRIBUTES].sort(), 'exactly the vocabulary');
  assert.deepEqual(company.filter((o) => o.optional).map((o) => o.key), FINANCIAL);
  assert.deepEqual([...new Set(company.map((o) => o.group))], ['Customer', 'Product', 'Commercial model', 'Market', 'Financial and headcount']);
  assert.equal(company.length, 16); assert.equal(CRITERIA_LIMIT, 16);
  assert.deepEqual(offeredCriteria('fund').map(({ key, label }) => ({ key, label })), ATTRIBUTES.fund);
});

test('with no chosen rows the table is the comparisons read: same rows, same cells, both kinds', withF(async (f) => {
  f.fact('co-a', 'f1', 'buyer');
  for (const [k, kind] of [['k1', 'company'], ['k2', 'fund']] as const) {
    const [t, now] = [await f.table(k), await f.today(k)];
    assert.equal(t.chosen, false);
    assert.deepEqual(t.rows.map(({ key, label }: any) => ({ key, label })), ATTRIBUTES[kind]);
    assert.deepEqual(t.members.map((m: any) => [m.uid, m.name, m.state, m.values]), now.members.map((m: any) => [m.uid, m.name, m.state, m.values]));
    assert.ok(t.members[0].values, 'the first member has cells');
  }
}));

test('a choice changes nothing in the comparisons read', withF(async (f) => {
  const strip = (x: any) => ({ ...x, updated_at: null });
  const before = strip(await f.today()); await f.choose(['buyer', 'revenue']);
  assert.deepEqual(strip(await f.today()), before);
}));

test('chosen rows come back in the chosen order with their groups, one cell for each listed company', withF(async (f) => {
  f.fact('co-a', 'f1', 'buyer', { value: 'Regional utilities', published: '2026-09-02' });
  const saved = await f.choose(['revenue', 'pricing_model', 'buyer']);
  assert.deepEqual([saved.changed, saved.chosen], [true, ['revenue', 'pricing_model', 'buyer']]);
  assert.deepEqual((await f.call('GET', `${f.at()}/criteria`)).body.chosen, ['revenue', 'pricing_model', 'buyer']);
  const t = await f.table();
  assert.deepEqual(t.rows.map((r: any) => [r.key, r.group, r.optional]), [['revenue', 'Financial and headcount', true], ['pricing_model', 'Commercial model', false], ['buyer', 'Customer', false]]);
  for (const uid of ['co-a', 'co-b']) assert.deepEqual(Object.keys(t.members.find((m: any) => m.uid === uid).values), ['revenue', 'pricing_model', 'buyer']);
  const c = cellOf(t, 'co-a', 'buyer');
  assert.deepEqual([c.status, c.conflict, c.statements.length, c.checked], ['recorded', false, 1, []]);
  const s = c.statements[0];
  assert.deepEqual([s.value, s.statement_type_label, s.source.publisher, s.source.url, s.published_at, s.retrieved_at, s.reviewed_at], ['Regional utilities', 'Company statement', 'Publisher f1', 'https://example.test/f1', '2026-09-02', '2026-11-16', '2026-11-20']);
  // The optional row is the fixed table's own cell, and a chosen one is not hidden when it holds nothing.
  assert.deepEqual(cellOf(t, 'co-a', 'revenue'), (await f.today()).members[0].values.revenue); assert.equal(cellOf(t, 'co-a', 'revenue').status, 'not_recorded');
  assert.doesNotMatch(JSON.stringify(t), /PRIVATE|unsupported|"(score|rank|total|relevance)"/);
}));

test('each absence is its own state with its own words; none is blank, zero or "unsupported"', withF(async (f) => {
  f.fact('co-a', 'n1', 'buyer', { state: 'not_found' }); f.fact('co-a', 'n2', 'product', { state: 'not_offered' }); f.fact('co-a', 'n3', 'capability', { state: 'source_unavailable' });
  f.fact('co-a', 'old', 'use_case', { state: 'outdated', published: '2024-01-10' });
  // Two checks: the later one answers, and both are listed.
  f.fact('co-a', 'c2', 'markets_served', { state: 'not_offered', at: '2026-11-18' }); f.fact('co-a', 'c1', 'markets_served', { state: 'not_found', at: '2026-11-10' });
  const keys = ['buyer', 'product', 'capability', 'use_case', 'markets_served', 'contact_path'];
  await f.choose(keys); const t = await f.table();
  assert.deepEqual(keys.map((k) => cellOf(t, 'co-a', k).status), ['not_found', 'not_offered', 'source_unavailable', 'outdated', 'not_offered', 'not_recorded']);
  assert.deepEqual(keys.map((k) => cellOf(t, 'co-a', k).reason), ['Not found at the source checked', 'Not offered, per the source checked', 'Source unavailable when checked', 'Only outdated facts are recorded', 'Not offered, per the source checked', 'Not recorded: Needs research']);
  assert.equal(cellOf(t, 'co-a', 'buyer').checked[0].source.publisher, 'Publisher n1');
  assert.deepEqual(cellOf(t, 'co-a', 'markets_served').checked.map((x: any) => x.state).sort(), ['not_found', 'not_offered']);
  assert.equal(cellOf(t, 'co-a', 'use_case').statements[0].published_at, '2024-01-10');
}));

test('two sources that disagree are both returned with the flag; two different products are not a disagreement', withF(async (f) => {
  f.fact('co-a', 's1', 'customer_segment', { value: 'Municipal' }); f.fact('co-a', 's2', 'customer_segment', { value: 'Industrial', type: 'third_party_observation', conflicts: 's1' });
  f.fact('co-a', 'p1', 'product', { value: 'Battery' }); f.fact('co-a', 'p2', 'product', { value: 'Inverter' });
  f.fact('co-a', 'i1', 'integration_listing'); f.fact('co-a', 'i2', 'integration_listing', { state: 'not_found', conflicts: 'i1' });
  f.fact('co-a', 'b0', 'buyer', { state: 'outdated' }); f.fact('co-a', 'b1', 'buyer', { conflicts: 'b0', type: 'analyst_interpretation' });
  f.fact('co-a', 'm1', 'markets_served', { state: 'not_found' }); f.fact('co-a', 'm2', 'markets_served', { state: 'not_offered', conflicts: 'm1' });
  await f.choose(['customer_segment', 'product', 'integration_listing', 'buyer', 'markets_served']); const t = await f.table();
  const at = (k: string) => { const c = cellOf(t, 'co-a', k); return [c.conflict, c.statements.map((s: any) => s.key), c.checked.map((s: any) => s.key)]; };
  assert.deepEqual(at('customer_segment'), [true, ['s1', 's2'], []]);
  assert.deepEqual(at('product'), [false, ['p1', 'p2'], []]);
  assert.deepEqual(at('integration_listing'), [true, ['i1'], ['i2']], 'a value against a check that found none');
  assert.deepEqual(at('buyer'), [false, ['b1'], []], 'a disagreement with a superseded fact is over');
  const m = cellOf(t, 'co-a', 'markets_served'); assert.deepEqual([m.conflict, m.checked.length], [true, 2], 'two checks that disagree, with no value found');
  assert.equal(cellOf(t, 'co-a', 'buyer').statements[0].statement_type_label, 'Analyst interpretation');
  assert.equal('value' in cellOf(t, 'co-a', 'customer_segment'), false, 'none is picked');
}));

test('a commercial-model cell is a quotation with its source and dates: never a price, an amount or a number', withF(async (f) => {
  f.fact('co-a', 'q', 'pricing_model', { value: 'Per seat, 400 a month', published: '2026-10-01' }); f.fact('co-a', 'm', 'business_model', { state: 'outdated' }); f.fact('co-a', 'b', 'buyer');
  await f.choose(['pricing_model', 'business_model', 'buyer']); const t = await f.table(), c = cellOf(t, 'co-a', 'pricing_model');
  assert.deepEqual([c.quotation, c.statements[0].value, c.statements[0].published_at], [true, 'Per seat, 400 a month', '2026-10-01']);
  assert.equal(cellOf(t, 'co-a', 'business_model').quotation, true); assert.equal('quotation' in cellOf(t, 'co-a', 'buyer'), false);
  assert.doesNotMatch(JSON.stringify(c), /"(price|amount|currency|amount_cents)"/); assert.doesNotMatch(JSON.stringify(c), /:\s*\d/, 'no value is a number');
}));

test('a held, withdrawn or removed company keeps its column and its saved name, and shows no values', withF(async (f) => {
  for (const uid of ['co-held', 'co-out', 'co-gone']) f.fact(uid, `x-${uid}`, 'buyer', { value: 'MUST-NOT-SHOW' });
  await f.choose(['buyer']); const t = await f.table();
  assert.deepEqual(t.members.slice(2).map((m: any) => [m.uid, m.name, m.state, m.review_status, m.values]), [
    ['co-held', 'co-held (saved)', 'held', 'held', null], ['co-out', 'co-out (saved)', 'withdrawn', null, null], ['co-gone', 'co-gone (saved)', 'removed', null, null]]);
  assert.deepEqual([t.members[0].name, t.members[0].state, t.members[0].review_status], ['Alpha', 'listed', 'not_recorded']);
  assert.doesNotMatch(JSON.stringify(t), /MUST-NOT-SHOW/);
}));

test('a failed read is unreadable, apart from every absence', withF(async (f) => {
  f.fact('co-a', 'f1', 'buyer'); await f.choose(['buyer', 'employees']);
  f.db.exec('ALTER TABLE research_company_facts RENAME TO gone_facts');
  const t = await f.table();
  assert.deepEqual([cellOf(t, 'co-a', 'buyer').status, cellOf(t, 'co-a', 'employees').status], ['unreadable', 'not_recorded']);
  f.db.exec('PRAGMA foreign_keys = OFF; ALTER TABLE research_company_directory RENAME TO gone_dir');
  const u = await f.table();
  assert.equal(u.directory, 'unreadable'); assert.deepEqual([...new Set(u.members.map((m: any) => `${m.state}:${m.values}`))], ['unreadable:null']);
}));

test('a fund comparison chooses among its own rows, and each cell is the comparisons read’s cell', withF(async (f) => {
  await f.env.DB.batch(observationStatements(f.env.DB, [['EUR 250k', 'r1'], ['EUR 1m', 'r2']].map(([wording, ref]) => ({
    fund_uid: 'fund-a', source_name: 'Synthetic List', source_url: 'https://example.test/f', source_record_ref: ref, imported_on: '2026-11-19', method: 'rule', fact: 'initial_cheque', wording,
  })) as any).statements);
  const now = (await f.today('k2')).members[0].values;
  assert.equal(now.cheque.status, 'recorded'); assert.equal(now.cheque.statements.length, 2, 'both statements stay');
  await f.choose(['cheque', 'size', 'manager'], 'k2'); const t = await f.table('k2');
  assert.deepEqual(t.rows.map((r: any) => [r.key, r.group]), [['cheque', null], ['size', null], ['manager', null]]);
  assert.deepEqual(t.members[0].values, { cheque: now.cheque, size: now.size, manager: now.manager }); assert.equal(t.members[0].review_status, null);
  // The fixed read leaves out a cell whose statements could not be read. A chosen row says so.
  f.db.exec('ALTER TABLE research_fund_vehicle_facts RENAME TO gone_vehicle');
  const u = await f.table('k2');
  assert.deepEqual([u.members[0].values.manager.status, u.members[0].values.size], ['unreadable', now.size]);
}));

test('a refused list changes nothing: unknown keys, another kind’s keys, a repeat, too many, not a list', withF(async (f) => {
  await f.choose(['buyer', 'product']); const before = f.kept();
  const all = offeredCriteria('company').map((o) => o.key);
  for (const [body, code, k, unknown] of [
    [{ criteria: ['buyer', 'commercial_model', 'differentiation'] }, 'unknown_criterion', 'k1', ['commercial_model', 'differentiation']],
    [{ criteria: ['country'] }, 'unknown_criterion', 'k1', ['country']], [{ criteria: ['buyer'] }, 'unknown_criterion', 'k2', ['buyer']],
    [{ criteria: ['buyer', 'buyer'] }, 'duplicate_criterion', 'k1', undefined], [{ criteria: [...all, 'buyer'] }, 'too_many_criteria', 'k1', undefined],
    [{ criteria: 'buyer' }, 'criteria_required', 'k1', undefined], [{ criteria: [1] }, 'criteria_required', 'k1', undefined], [{}, 'criteria_required', 'k1', undefined],
  ] as const) {
    const r = await f.call('PUT', `${f.at(k)}/criteria`, body);
    assert.deepEqual([r.status, r.body.error, r.body.unknown], [400, code, unknown], JSON.stringify(body)); assert.ok(r.body.message);
  }
  assert.equal((await f.call('PUT', `${f.at()}/criteria`, [])).status, 400);
  assert.deepEqual(f.kept(), before);
  assert.equal((await f.choose(all)).chosen.length, 16, 'every row on offer fits');
}));

test('the choice is replaced whole; a repeat writes nothing; an empty list goes back to the fixed rows', withF(async (f) => {
  const receipts = () => (f.db.prepare("SELECT COUNT(*) AS n FROM activity_logs WHERE action = 'research_comparison_criteria_chosen'").get() as any).n;
  await f.choose(['buyer', 'product', 'revenue']); await f.choose(['revenue', 'buyer']);
  assert.deepEqual(f.kept(), ['1:1:revenue', '1:2:buyer']); assert.equal(receipts(), 2);
  assert.equal((await f.choose(['revenue', 'buyer'])).changed, false); assert.equal(receipts(), 2);
  assert.deepEqual((await f.choose([])).chosen, []); assert.deepEqual(f.kept(), []); assert.equal((await f.table()).chosen, false);
  // A write that fails part-way keeps the whole earlier choice.
  await f.choose(['buyer', 'product']);
  f.db.exec("CREATE TRIGGER fail_mid BEFORE INSERT ON research_project_comparison_criteria WHEN NEW.criterion = 'use_case' BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END");
  assert.equal((await f.call('PUT', `${f.at()}/criteria`, { criteria: ['revenue', 'use_case'] })).status, 500);
  assert.deepEqual(f.kept(), ['1:1:buyer', '1:2:product']);
}));

test('an archived project refuses the write, also when it is archived or deleted during it; reads stay open', withF(async (f) => {
  await f.choose(['buyer']); f.db.exec("UPDATE research_projects SET status = 'archived', archived_at = '2026-12-01' WHERE id = 1");
  const r = await f.call('PUT', `${f.at()}/criteria`, { criteria: ['product'] });
  assert.deepEqual([r.status, r.body.error], [409, 'project_archived']); assert.deepEqual(f.kept(), ['1:1:buyer']);
  assert.equal((await f.call('PUT', `${f.at()}/criteria`, { criteria: ['buyer'] })).status, 409, 'the same list again is refused too');
  assert.deepEqual((await f.table()).rows.map((x: any) => x.key), ['buyer']);
  const batch = f.env.DB.batch.bind(f.env.DB);
  for (const [sql, status] of [["UPDATE research_projects SET status = 'archived', archived_at = '2026-12-01' WHERE id = 1", 409], ['DELETE FROM research_project_comparisons WHERE id = 1', 404]] as const) {
    f.db.exec("UPDATE research_projects SET status = 'in_progress', archived_at = NULL WHERE id = 1");
    let done = false;
    f.env.DB.batch = async (s: any) => { if (!done) { done = true; f.db.exec(sql); } return batch(s); };
    assert.equal((await f.call('PUT', `${f.at()}/criteria`, { criteria: ['product'] })).status, status, sql);
    assert.deepEqual(f.kept(), status === 409 ? ['1:1:buyer'] : [], 'deleting the comparison removes its choice');
  }
}));

test('a key that is no longer offered is named, and never dropped in silence', withF(async (f) => {
  await f.choose(['buyer']); f.db.exec("INSERT INTO research_project_comparison_criteria(comparison_id,kind,criterion,position,created_by) VALUES (1,'company','retired_key',2,1)");
  const t = await f.table(); assert.deepEqual([t.chosen, t.rows.map((r: any) => r.key), t.retired], [true, ['buyer'], ['retired_key']]);
  assert.deepEqual((await f.call('GET', `${f.at()}/criteria`)).body.retired, ['retired_key']);
}));

test('another member’s project or comparison is not found on every route, like one that does not exist', withF(async (f) => {
  for (const [method, part, body] of [['GET', 'criteria'], ['PUT', 'criteria', { criteria: ['buyer'] }], ['GET', 'table']] as const) {
    const none = await f.call(method, `${f.at('k-none', 'p-none')}/${part}`, body); assert.equal(none.status, 404);
    for (const [k, p] of [['k3', 'p2'], ['k3', 'p1'], ['k1', 'p2'], ['k-none', 'p1']]) assert.deepEqual(await f.call(method, `${f.at(k, p)}/${part}`, body), none, `${method} ${p}/${k}/${part}`);
    assert.equal((await f.call(method, `${f.at()}/${part}`, body, null)).status, 401);
    assert.equal((await f.call(method, `${f.at()}/${part}`, body, OTHER)).status, 404);
  }
  assert.deepEqual(f.kept(), []);
}));

test('an account the Companies rule does not admit reads its saved names and no value', withF(async (f) => {
  f.fact('co-a', 'f1', 'buyer', { value: 'MUST-NOT-SHOW' });
  assert.equal((await f.call('PUT', `${f.at('k4', 'p3')}/criteria`, { criteria: ['buyer'] }, INVESTOR)).status, 200);
  const t = await f.table('k4', 'p3', INVESTOR);
  assert.deepEqual([t.directory, t.members], ['withheld', [{ kind: 'company', uid: 'co-a', name: 'co-a (saved)', state: 'withheld', withheld: ['values', 'review_status'] }]]);
}));

test('every path starts /:uid/comparisons/, with no `before`, and the static paths keep their own routers', withF(async (f) => {
  assert.equal(mount.path, '/api/research/projects'); assert.equal((mount as any).before, undefined);
  assert.deepEqual([...new Set(criteria.routes.map((r) => `${r.method} ${r.path}`))].sort(), ['GET /:uid/comparisons/:comparisonUid/criteria', 'GET /:uid/comparisons/:comparisonUid/table', 'PUT /:uid/comparisons/:comparisonUid/criteria']);
  assert.equal((await f.call('GET', '/comparison-saves/00000000-0000-4000-8000-000000000000')).body.state, 'not_found');
  assert.equal((await f.call('POST', '/with-comparison', {})).status, 400);
  assert.notEqual((await f.call('POST', '/with-study', {})).status, 404);
}));
