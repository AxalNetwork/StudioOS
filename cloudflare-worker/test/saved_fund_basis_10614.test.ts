/**
 * D10614 part 7 (#10614): what a saved fund relied on, and which of its facts moved, through the mounted My funds and
 * shortlist routes over the migrated schema. Every fund, list and figure is invented.
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import shortlist from '../src/routes/research_fund_shortlist.ts';
import research from '../src/routes/research.ts';
import { observationStatements, type ObservationInput } from '../src/services/researchFundObservations.ts';
import { savedBasisStatements } from '../src/services/savedFundBasis.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';
import { d1Over } from './_d1_sqlite.mjs';

after(removeMigratedDatabases);
const SECRET = 'synthetic-10614-only-not-a-real-secret'.repeat(2);
const app = new Hono<any>().route('/api/research/fund-shortlist', shortlist).route('/api/research', research);
app.onError((error, c) => c.json({ detail: error.message }, (AUTH_ERROR_STATUSES[error.message] || 500) as any));
const A = 'Invented list A', B = 'Invented list B';
const SECRET_WORDS = 'INVENTED_DESCRIPTION_WORDS';

const statement = (fact: ObservationInput['fact'], wording: string, more: Partial<ObservationInput> = {}): ObservationInput => ({
  fund_uid: 'fund-one', fact, wording, source_name: A, source_record_ref: 'invented_a/rec-1', reported_on: '2026-11-01', imported_on: '2026-11-02', method: 'rule', ...more });
async function fixture() {
  const db = migratedDatabase();
  db.exec('PRAGMA foreign_keys = ON');
  db.exec("INSERT INTO users(id,name,email,role) VALUES (1,'Synthetic Owner','owner@example.invalid','founder'),(2,'Synthetic Other','other@example.invalid','founder')");
  const list = db.prepare(`INSERT INTO research_fund_sources(source_name,title,published_url,terms_status,terms_quote,evidence_url,evidence,verdict,verdict_reason,reviewed_on)
    VALUES (?,?,'https://list.example.invalid','found','q','https://list.example.invalid/terms','synthetic','republish allowed','Allowed','2026-11-20')`);
  list.run(A, A); list.run(B, B);
  const fund = db.prepare('INSERT INTO research_fund_directory(uid,name,hq,fund_size_cents,fund_size_currency,source_name,source_url,as_of) VALUES (?,?,?,?,?,?,?,?)');
  fund.run('fund-one', 'Invented One', 'Invented City', 5_000_000_00, 'EUR', A, 'https://row.example.invalid', '2026-11-01');
  fund.run('fund-two', 'Invented Two', 'Other City', null, null, A, 'https://row.example.invalid', '2026-11-01');
  const env = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any;
  const f = { db, env };
  await state(f, [
    statement('initial_cheque', 'EUR 1m to EUR 2m'), statement('investment_stage', 'Seed'), statement('description', SECRET_WORDS),
    statement('manager_aum', 'EUR 40m', { source_record_ref: 'invented_a/rec-0', period_start: '2024-01-01', period_end: '2024-12-31' }),
    statement('initial_cheque', 'EUR 1m to EUR 2m', { source_name: B, source_record_ref: 'invented_b/rec-9' }),
  ]);
  db.exec(`INSERT INTO research_source_promotion_origins(source_key,provider_record_id,catalogue_uid,mode,source_name,row_hash,link_revision,statements,run_uid,request_key,promoted_at)
    VALUES ('invented_a','rec-1','fund-one','linked','${A}','hash-one',1,3,'run-1','request-key-1','2026-11-02')`);
  return f;
}
type F = { db: ReturnType<typeof migratedDatabase>; env: any };
const state = (f: F, inputs: ObservationInput[]) => f.env.DB.batch(observationStatements(f.env.DB, inputs).statements);
async function call(f: F, method: string, path: string, body?: unknown, owner = 1) {
  const token = await new SignJWT({ user_id: owner, role: 'founder' }).setProtectedHeader({ alg: 'HS256' }).setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
  const r = await app.request(`/api/research${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body) }, f.env);
  return { status: r.status, body: await r.json() as any };
}
async function saved(f: F, ids = ['fund-one']) {
  const r = await call(f, 'POST', '/fund-shortlist', { catalogue_ids: ids, request_id: 'request-0001' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return r.body.saved.map((s: any) => s.uid) as string[];
}
const basisOf = async (f: F, uid: string) => { const r = await call(f, 'GET', `/funds/${uid}`); assert.equal(r.status, 200); return r.body.saved_basis; };
const moved = (b: any) => b.facts.filter((x: any) => x.state !== 'same').map((x: any) => `${x.fact}/${x.source}:${x.state}`);
const pick = (b: any, fact: string, source = A) => b.facts.find((x: any) => x.fact === fact && x.source === source);
const count = (f: F, t: string) => Number(f.db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get()!.n);

test('a shortlist save records each served fact with its exact source version, and no value', async () => {
  const f = await fixture();
  const [uid] = await saved(f, ['fund-one', 'fund-two']);
  const rows = f.db.prepare(`SELECT s.* FROM research_fund_saved_facts s JOIN research_funds r ON r.id = s.fund_id WHERE r.uid = ? ORDER BY fact, source_name`).all(uid) as any[];
  assert.deepEqual(rows.map((r) => `${r.origin}:${r.fact}`), ['statement:description', 'row:fund_size', 'row:hq', 'statement:initial_cheque', 'statement:initial_cheque',
    'statement:investment_stage', 'statement:manager_aum', 'row:name']);
  assert.equal(rows.find((r) => r.fact === 'investment_stage').source_version, 'hash-one');
  assert.equal(rows.find((r) => r.fact === 'manager_aum').source_version, null);
  assert.doesNotMatch(JSON.stringify(rows), new RegExp(`${SECRET_WORDS}|Invented City|Seed|500000000|EUR`));
  const basis = await basisOf(f, uid);
  assert.equal(basis.state, 'ok');
  assert.equal(basis.facts.length, 8);
  assert.deepEqual(moved(basis), []);
  assert.doesNotMatch(JSON.stringify(basis), /hash-one|rec-1|sha256|[0-9a-f]{64}/);
});

test('the catalogue row takes its version from the record that created it, under the same list name', async () => {
  const f = await fixture();
  const origin = (key: string, mode: string, list: string, hash: string) => f.db.prepare(`INSERT INTO research_source_promotion_origins(source_key,provider_record_id,catalogue_uid,
    mode,source_name,row_hash,link_revision,statements,run_uid,request_key,promoted_at) VALUES (?,?,'fund-two',?,?,?,1,0,'run-2','request-key-2','2026-11-02')`).run(key, `rec-${hash}`, mode, list, hash);
  origin('invented_a', 'linked', A, 'hash-linked');
  origin('invented_b', 'created', B, 'hash-other-list');
  const [one, two] = await saved(f, ['fund-one', 'fund-two']);
  const versions = (uid: string) => (f.db.prepare(`SELECT DISTINCT s.source_version AS v FROM research_fund_saved_facts s JOIN research_funds r ON r.id = s.fund_id
    WHERE r.uid = ? AND s.origin = 'row'`).all(uid) as any[]).map((r) => r.v);
  assert.deepEqual([versions(one), versions(two)], [[null], [null]]);
  const g = await fixture();
  g.db.exec(`INSERT INTO research_source_promotion_origins(source_key,provider_record_id,catalogue_uid,mode,source_name,row_hash,link_revision,statements,run_uid,request_key,promoted_at)
    VALUES ('invented_a','rec-7','fund-two','created','${A}','hash-created',1,0,'run-2','request-key-2','2026-11-02')`);
  await saved(g, ['fund-two']);
  assert.deepEqual(g.db.prepare("SELECT DISTINCT source_version AS v FROM research_fund_saved_facts WHERE origin = 'row'").all().map((r: any) => r.v), ['hash-created']);
});

test('a correction marks only the fact it changed, and another list that still says the same keeps it standing', async () => {
  const f = await fixture(); const [uid] = await saved(f);
  await state(f, [statement('initial_cheque', 'EUR 3m to EUR 4m', { reported_on: '2026-12-01' })]);
  const b = await basisOf(f, uid);
  assert.deepEqual(moved(b), [`initial_cheque/${A}:changed`]);
  const c = pick(b, 'initial_cheque');
  assert.deepEqual([c.changes, c.independent, c.stated_then, c.stated_now, c.earlier_period], [['amount'], true, '2026-11-01', '2026-12-01', false]);
  await state(f, [statement('investment_stage', 'Series A')]);
  const s = pick(await basisOf(f, uid), 'investment_stage');
  assert.deepEqual([s.state, s.changes, s.independent], ['changed', ['wording'], false]);
});

test('another list that changed as well is not evidence that the fact stands', async () => {
  const f = await fixture(); const [uid] = await saved(f);
  await state(f, [statement('initial_cheque', 'EUR 3m to EUR 4m'),
    statement('initial_cheque', 'EUR 3m to EUR 4m', { source_name: B, source_record_ref: 'invented_b/rec-9' })]);
  const b = await basisOf(f, uid);
  assert.deepEqual([A, B].map((s) => [pick(b, 'initial_cheque', s).state, pick(b, 'initial_cheque', s).independent]), [['changed', false], ['changed', false]]);
});

test('two records of one list are not independent evidence', async () => {
  const f = await fixture();
  await state(f, [statement('investment_stage', 'Seed', { source_record_ref: 'invented_a/rec-2' })]);
  const [uid] = await saved(f);
  await state(f, [statement('investment_stage', 'Series B')]);
  const facts = (await basisOf(f, uid)).facts.filter((x: any) => x.fact === 'investment_stage');
  assert.deepEqual(facts.map((x: any) => [x.state, x.independent]).sort(), [['changed', false], ['same', false]]);
});

test('a currency change is named as one, on a statement and on the catalogue row', async () => {
  const f = await fixture(); const [uid] = await saved(f);
  await state(f, [statement('initial_cheque', 'USD 1m to USD 2m')]);
  f.db.exec("UPDATE research_fund_directory SET fund_size_currency = 'USD' WHERE uid = 'fund-one'");
  const b = await basisOf(f, uid);
  assert.deepEqual(moved(b).sort(), [`fund_size/${A}:changed`, `initial_cheque/${A}:changed`]);
  assert.deepEqual([pick(b, 'initial_cheque').changes, pick(b, 'fund_size').changes], [['currency'], ['currency']]);
});

test('an amended earlier period is marked as one, and moved dates are a change of period', async () => {
  const f = await fixture(); const [uid] = await saved(f);
  const past = { source_record_ref: 'invented_a/rec-0', period_start: '2024-01-01', period_end: '2024-12-31' };
  await state(f, [statement('manager_aum', 'EUR 45m', past)]);
  let c = pick(await basisOf(f, uid), 'manager_aum');
  assert.deepEqual([c.state, c.changes, c.earlier_period], ['changed', ['amount'], true]);
  await state(f, [statement('manager_aum', 'EUR 40m', { ...past, period_end: '2024-06-30' })]);
  c = pick(await basisOf(f, uid), 'manager_aum');
  assert.deepEqual([c.state, c.changes], ['changed', ['period']]);
});

test('an earlier period does not stand in for a current figure', async () => {
  const f = await fixture();
  await state(f, [statement('manager_aum', 'EUR 60m', { source_name: B, source_record_ref: 'invented_b/rec-9' })]);
  const [uid] = await saved(f);
  await state(f, [statement('manager_aum', 'EUR 70m', { source_name: B, source_record_ref: 'invented_b/rec-9' })]);
  assert.equal(pick(await basisOf(f, uid), 'manager_aum', B).independent, false);
});

test('a new file with the same content, or the same content captured again, is not a change', async () => {
  const f = await fixture(); const [uid] = await saved(f);
  f.db.exec("UPDATE research_source_promotion_origins SET row_hash = 'hash-two'");
  await state(f, [statement('initial_cheque', 'EUR 1m to EUR 2m', { reported_on: '2026-12-20', imported_on: '2026-12-21' })]);
  f.db.exec("UPDATE research_fund_directory SET as_of = '2026-12-20' WHERE uid = 'fund-one'");
  assert.deepEqual(moved(await basisOf(f, uid)), []);
});

test('narrowed terms withhold the description alone, naming both verdicts and none of its words', async () => {
  const f = await fixture(); const [uid] = await saved(f);
  f.db.prepare("UPDATE research_fund_sources SET verdict = 'cite only' WHERE source_name = ?").run(A);
  const r = await call(f, 'GET', `/funds/${uid}`);
  assert.deepEqual(moved(r.body.saved_basis), [`description/${A}:withheld`]);
  assert.deepEqual(pick(r.body.saved_basis, 'description').terms, { then: 'republish allowed', now: 'cite only' });
  assert.doesNotMatch(JSON.stringify(r.body), new RegExp(SECRET_WORDS));
});

test('a withdrawn list withholds its own facts and leaves another list\'s fact standing', async () => {
  const f = await fixture(); const [uid] = await saved(f);
  f.db.prepare("UPDATE research_fund_sources SET verdict = 'not allowed' WHERE source_name = ?").run(A);
  const r = await call(f, 'GET', `/funds/${uid}`); const b = r.body.saved_basis;
  assert.equal(b.facts.filter((x: any) => x.source === A).every((x: any) => x.state === 'withheld' && x.stated_now === null), true);
  assert.equal(pick(b, 'initial_cheque', B).state, 'same');
  assert.equal(pick(b, 'initial_cheque').independent, true);
  assert.equal(pick(b, 'hq').independent, false);
  assert.doesNotMatch(JSON.stringify(b), new RegExp(`${SECRET_WORDS}|Invented City|Seed`));
});

test('a statement the source no longer makes is removed, and a fact added since the save is not listed', async () => {
  const f = await fixture(); const [uid] = await saved(f);
  f.db.exec("DELETE FROM research_fund_observations WHERE fact = 'investment_stage'");
  await state(f, [statement('lead_preference', 'Leads')]);
  const b = await basisOf(f, uid);
  assert.deepEqual(moved(b), [`investment_stage/${A}:removed`]);
  assert.equal(pick(b, 'lead_preference'), undefined);
});

test('a row fact is not recorded twice when the same list states it in its own words', async () => {
  const f = await fixture();
  await state(f, [statement('stated_fund_capital', 'EUR 5m'), statement('sector_focus', 'Robots')]);
  f.db.exec("UPDATE research_fund_directory SET sector_focus = 'Robots' WHERE uid = 'fund-one'");
  const [uid] = await saved(f);
  const facts = (await basisOf(f, uid)).facts.map((x: any) => x.fact);
  assert.equal(facts.includes('fund_size'), false);
  assert.equal(facts.filter((x: string) => x === 'sector_focus').length, 1);
});

test('a statement stored under a retired identifier still belongs to the fund', async () => {
  const f = await fixture();
  f.db.exec("INSERT INTO research_fund_directory_uid_moves(old_uid,new_uid,moved_on) VALUES ('fund-old','fund-one','2026-11-20')");
  await state(f, [statement('traction_requirement', 'Revenue', { fund_uid: 'fund-old' })]);
  const [uid] = await saved(f);
  assert.equal(pick(await basisOf(f, uid), 'traction_requirement').state, 'same');
});

test('a vehicle fact is recorded and compared like any other', async () => {
  const f = await fixture();
  f.db.prepare("INSERT INTO research_fund_vehicle_facts(fund_uid,field,min_cents,max_cents,currency,source_name,source_url,imported_on) VALUES ('fund-two','initial_cheque',100,200,'EUR',?,'https://v.example.invalid','2026-11-02')").run(A);
  const [uid] = await saved(f, ['fund-two']);
  assert.equal(pick(await basisOf(f, uid), 'initial_cheque').state, 'same');
  f.db.exec("UPDATE research_fund_vehicle_facts SET max_cents = 300 WHERE fund_uid = 'fund-two'");
  assert.deepEqual(pick(await basisOf(f, uid), 'initial_cheque').changes, ['amount']);
});

test('a single save and a later link each record what the fund carried then; a hand-written fund has nothing to compare', async () => {
  const f = await fixture();
  const one = await call(f, 'POST', '/funds', { name: 'Invented One', catalogue_uid: 'fund-one' });
  assert.equal(one.status, 201);
  assert.equal((await basisOf(f, one.body.uid)).facts.length, 8);
  const own = await call(f, 'POST', '/funds', { name: 'My own' });
  assert.deepEqual(await basisOf(f, own.body.uid), { state: 'not_linked' });
  assert.equal((await call(f, 'PATCH', `/funds/${own.body.uid}`, { catalogue_uid: 'fund-two' })).status, 200);
  assert.deepEqual((await basisOf(f, own.body.uid)).facts.map((x: any) => x.fact), ['hq', 'name']);
  f.db.exec("UPDATE research_fund_directory SET hq = 'New City' WHERE uid = 'fund-two'");
  assert.equal((await call(f, 'PATCH', `/funds/${own.body.uid}`, { note: 'x' })).status, 200);
  assert.deepEqual(moved(await basisOf(f, own.body.uid)), [`hq/${A}:changed`]);
});

test('saving again never moves the record of the first save', async () => {
  const f = await fixture(); const [uid] = await saved(f);
  await state(f, [statement('investment_stage', 'Series A')]);
  await call(f, 'POST', '/fund-shortlist', { catalogue_ids: ['fund-one'], request_id: 'request-0002' });
  await call(f, 'POST', '/funds', { name: 'Again', catalogue_uid: 'fund-one' });
  assert.equal(count(f, 'research_fund_saved_bases'), 1);
  assert.deepEqual(moved(await basisOf(f, uid)), [`investment_stage/${A}:changed`]);
});

test('a second record of the same save, taken after a change, adds nothing to the first', async () => {
  const f = await fixture(); const [uid] = await saved(f);
  f.db.exec("UPDATE research_fund_saved_bases SET taken_at = '2026-11-05T00:00:00.000Z'");
  await state(f, [statement('lead_preference', 'Leads')]);
  await f.env.DB.batch(await savedBasisStatements(f.env, [{ fundUid: uid, catalogueUid: 'fund-one' }]));
  const b = await basisOf(f, uid);
  assert.deepEqual([b.state, b.taken_at, b.facts.length], ['ok', '2026-11-05T00:00:00.000Z', 8]);
});

test('a fund saved before this says no version was recorded', async () => {
  const f = await fixture();
  f.db.exec("INSERT INTO research_funds(uid,owner_user_id,name,catalogue_uid) VALUES ('older',1,'Older','fund-one')");
  assert.deepEqual(await basisOf(f, 'older'), { state: 'not_recorded' });
});

test('lost or unreadable evidence is Unreadable, never "nothing changed", and never hides the dossier', async () => {
  const f = await fixture(); const [uid] = await saved(f);
  f.db.exec("DELETE FROM research_fund_saved_facts WHERE fact = 'hq'");
  assert.deepEqual(await basisOf(f, uid), { state: 'unreadable' });
  f.db.exec('ALTER TABLE research_fund_vehicle_facts RENAME TO gone_vehicle_facts');
  const r = await call(f, 'GET', `/funds/${uid}`);
  assert.equal(r.status, 200); assert.equal(r.body.uid, uid); assert.deepEqual(r.body.saved_basis, { state: 'unreadable' });
});

test('facts that cannot be read when saving do not stop the save', async () => {
  const f = await fixture();
  f.db.exec('ALTER TABLE research_fund_vehicle_facts RENAME TO gone_vehicle_facts');
  const [uid] = await saved(f);
  assert.equal(count(f, 'research_fund_saved_bases'), 0);
  f.db.exec('ALTER TABLE gone_vehicle_facts RENAME TO research_fund_vehicle_facts');
  assert.deepEqual(await basisOf(f, uid), { state: 'not_recorded' });
});

test('a rolled-back save leaves no record, another member cannot read one, and deleting the fund deletes it', async () => {
  const f = await fixture(); const base = f.env.DB;
  f.env.DB = { ...base, batch: async (s: any[]) => base.batch([...s, base.prepare('INSERT INTO research_funds(uid,owner_user_id,name) VALUES (NULL,1,?)').bind('fault')]) };
  assert.equal((await call(f, 'POST', '/fund-shortlist', { catalogue_ids: ['fund-one'], request_id: 'request-0001' })).status, 503);
  assert.equal(count(f, 'research_fund_saved_bases') + count(f, 'research_fund_saved_facts'), 0);
  f.env.DB = base;
  const [uid] = await saved(f);
  assert.equal((await call(f, 'GET', `/funds/${uid}`, undefined, 2)).status, 404);
  assert.equal((await call(f, 'DELETE', `/funds/${uid}`)).status, 200);
  assert.equal(count(f, 'research_fund_saved_bases') + count(f, 'research_fund_saved_facts'), 0);
});
