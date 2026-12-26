/**
 * D7751 (#7751) — Research imports: promoting reviewed records into the shared Funds catalogue, undoing one, and
 * withdrawing a list, through the mounted routes over the migrated schema, with the member reads that must follow.
 *
 * Invented records only, on reserved example domains. Records are staged through #7742's store, decided through #7746's
 * service and flagged through #7747's, so a change in any of those contracts fails here.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/research_source_promotion_7751.test.ts
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import router, { mount, REFUSAL_SENTENCES } from '../src/routes/research_source_promotions.ts';
import research from '../src/routes/research.ts';
import comparisons, { mount as comparisonsMount } from '../src/routes/research_project_comparisons.ts';
import {
  AUDIT_ACTIONS, PROMOTION_LIMITS, PROMOTION_VOCABULARY, SAVED_UID, WITHDRAW_REASONS, catalogueUid, cellText, personProfile, recordRef,
} from '../src/services/researchSourcePromotion.ts';
import { recomputeFlags, setPublication } from '../src/services/researchSourceRules.ts';
import { decideOne } from '../src/services/researchSourceMapping.ts';
import { readFundStatements } from '../src/services/researchFundObservations.ts';
import { membershipDigest, openRun, sealRun, writeChunk, type SourceRecordInput } from '../src/services/researchSourceRecords.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { grantWriteBar } from './_write_bar_session.mjs';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';

const scratch = mkdtempSync(join(tmpdir(), 'research-source-promotion-7751-'));
const seedPath = join(scratch, 'schema.sqlite');
const seed = new DatabaseSync(seedPath, SCHEMA_OPTIONS);
loadSchema(seed);
// The real catalogue is thousands of rows; these tests need only their own.
for (const t of ['research_fund_observation_terms', 'research_fund_observations', 'research_fund_vehicle_facts', 'research_fund_directory_uid_moves',
  'research_fund_directory_reports', 'research_fund_directory', 'research_record_names', 'research_record_identifiers', 'research_record_domains',
  'research_organization_relationships', 'research_organization_record_links', 'research_organization_roles', 'research_organizations']) seed.exec(`DELETE FROM ${t}`);
seed.exec('VACUUM');
seed.close();
after(() => rmSync(scratch, { recursive: true, force: true }));

const JWT_SECRET = 'synthetic-7751-only-not-a-real-credential'.repeat(2);
const SUPER = 1; const ADMIN = 2; const MEMBER = 3;
const BASE = '/api/research-source-imports';
const NOW = new Date('2026-12-21T09:00:00Z');
const SRC = 'invented_promo'; const LIST = 'Invented promotion list 7751'; const OTHER = 'Invented standing list 7751';
const LIST_URL = 'https://list.example.org/funds';

type Rule = [role: string | null, destination: string, cls?: string, serve?: number];
const COLUMNS: Record<string, Rule> = {
  name: ['name', 'directory:name'], website: ['website', 'directory:website'], page: [null, 'directory:linkedin_page'], hq: [null, 'directory:hq'],
  focus: [null, 'directory:sector_focus'], size: ['money', 'directory:fund_size'], cheque: ['money', 'fact:initial_cheque'],
  capital: ['money', 'fact:stated_fund_capital'], aum: ['money', 'fact:manager_aum'], revenue: ['money', 'fact:revenue_threshold'],
  stages: [null, 'fact:investment_stage'], lead: [null, 'fact:lead_preference', 'fact', 0], summary: [null, 'fact:description', 'prose'],
  memo: [null, 'none', 'fact', 0], email: [null, 'none', 'contact', 0],
};
type Rec = Record<string, unknown> & { id: string };
const rec = (id: string, extra: Record<string, unknown> = {}): Rec => ({ id, name: `Invented ${id} Capital`, website: `https://${id}.example.org`, ...extra });
const inputOf = (r: Rec, tag = ''): SourceRecordInput => ({ source_key: SRC, provider_record_id: r.id, stated_row_hash: `h-${r.id}${tag}`,
  captured_at: '2026-12-01T08:00:00Z', cells: Object.entries(r).filter(([k]) => k !== 'id') as any });

let n = 0;
async function stage(f: { DB: any; env: any }, rows: Rec[], tag = '', at = NOW) {
  const records = rows.map((r) => inputOf(r, tag));
  const columns = Object.keys(COLUMNS);
  const manifest = { sources: [{ source_key: SRC, columns, expected_records: records.length, expected_cells: records.length * columns.length, digest: await membershipDigest(records) }] };
  const columnClasses = { [SRC]: Object.fromEntries(Object.entries(COLUMNS).map(([k, [role, , cls]]) => [k, { class: cls ?? 'fact', ...(role ? { role } : {}) }])) };
  const run = await openRun(f.DB, { idempotencyKey: `synthetic-7751-${n}-${tag || 'first'}`, actorUserId: SUPER, payloadSha256: 'a'.repeat(64), hashRecipeId: null,
    manifest: manifest as any, columnClasses: columnClasses as any, now: at });
  const chunk = await writeChunk(f.DB, f.env, { runUid: run.run_uid, chunkIndex: 0, records, now: at } as any);
  assert.equal(chunk.refused.length, 0, JSON.stringify(chunk.refused));
  await sealRun(f.DB, run.run_uid, at);
  await recomputeFlags(f.env, SUPER, { source_key: SRC }, at);
  return run.run_uid;
}

async function fixture(rows: Rec[], opts: { verdict?: string; listed?: boolean; kinds?: string[] } = {}) {
  const file = join(scratch, `case-${++n}.sqlite`);
  copyFileSync(seedPath, file);
  const db = new DatabaseSync(file, SCHEMA_OPTIONS);
  db.exec('PRAGMA foreign_keys = ON');
  const user = db.prepare('INSERT INTO users(id, email, name, role) VALUES (?, ?, ?, ?)');
  user.run(SUPER, 'super@synthetic.invalid', 'Sam Super', 'admin');
  user.run(ADMIN, 'plain@synthetic.invalid', 'Pat Plain', 'admin');
  user.run(MEMBER, 'member@synthetic.invalid', 'Mo Member', 'founder');
  db.exec(`DELETE FROM super_admins; INSERT INTO super_admins(user_id) VALUES (${SUPER})`);
  const jti = grantWriteBar(db, SUPER);
  const terms = db.prepare(`INSERT INTO research_fund_sources (source_name, title, publisher, published_url, terms_status, terms_quote, evidence_url, evidence, verdict, verdict_reason, reviewed_on)
    VALUES (?, ?, 'Invented publisher', ?, 'found', 'invented quote', 'https://terms.example.org', 'invented', ?, 'invented review', '2026-12-01')`);
  terms.run(LIST, 'Invented promotion list', LIST_URL, opts.verdict ?? 'republish allowed');
  terms.run(OTHER, 'Invented standing list', 'https://other.example.org', 'cite only');
  db.prepare(`INSERT INTO research_fund_directory (uid, name, website, source_name, source_url, as_of, record_kind)
    VALUES ('standing-one', 'Standing One Partners', 'https://standing.example.org', ?, 'https://other.example.org', '2026-11-01', 'manager')`).run(OTHER);
  const DB = d1Over(db) as any;
  const env = { DB, JWT_SECRET, ENVIRONMENT: 'development' } as any;
  const run = await stage({ DB, env }, rows);
  if (opts.listed !== false) db.prepare(`INSERT INTO research_source_publication (source_key, source_name, allowed_kinds_json, set_by_user_id, set_at) VALUES (?, ?, ?, ?, 't')`)
    .run(SRC, LIST, JSON.stringify(opts.kinds ?? ['manager', 'vehicle']), SUPER);
  const rule = db.prepare('UPDATE research_source_column_rules SET destination = ?, serve = ? WHERE source_key = ? AND column_name = ?');
  for (const [k, [, destination, cls, serve]] of Object.entries(COLUMNS)) rule.run(destination, serve ?? (cls === 'prose' && opts.verdict === 'cite only' ? 0 : 1), SRC, k);
  await recomputeFlags(env, SUPER, { source_key: SRC }, NOW);
  const app = new Hono<any>();
  app.route(mount.path, router); app.route(comparisonsMount.path, comparisons); app.route('/api/research', research);
  app.onError((err, c) => c.json({ detail: err.message }, (AUTH_ERROR_STATUSES[err.message] || 500) as any));
  return { db, DB, env, app, jti, run, responses: [] as string[] };
}
type F = Awaited<ReturnType<typeof fixture>>;

const token = (claims: Record<string, unknown>) => new SignJWT(claims).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
async function call(f: F, who: number | null | 'support', method: string, path: string, body?: unknown, bar = true) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (who === 'support') headers.Authorization = `Bearer ${await token({ user_id: MEMBER, impersonated_by: SUPER })}`;
  else if (who !== null) headers.Authorization = `Bearer ${await token({ user_id: who, ...(who === MEMBER ? { role: 'founder' } : {}), ...(bar && who === SUPER ? { jti: f.jti } : {}) })}`;
  const res = await f.app.request(path.startsWith('/api') ? path : `${BASE}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, f.env);
  const text = await res.text(); f.responses.push(text);
  let json: any; try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, body: json };
}
const su = (f: F, method: string, path: string, body?: unknown) => call(f, SUPER, method, path, body);
const preview = async (f: F, offset = 0) => { const r = await su(f, 'GET', `/promotions/preview?source=${SRC}&offset=${offset}`); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
let key = 0;
const promote = (f: F, ids: string[], idempotency_key = `synthetic-key-${++key}`) => su(f, 'POST', '/promotions', { source_key: SRC, provider_record_ids: ids, idempotency_key });
const undo = (f: F, id: string) => su(f, 'POST', '/promotions/undo', { source_key: SRC, provider_record_id: id });
const withdraw = (f: F, reason_code = 'terms_changed') => su(f, 'POST', '/promotions/withdraw', { source_key: SRC, reason_code });
const member = (f: F, path: string, method = 'GET', body?: unknown) => call(f, MEMBER, method, path, body);
const decide = (f: F, id: string, kind: string, decision = 'create', extra: Record<string, unknown> = {}) =>
  decideOne(f.DB, f.env, SUPER, { source_key: SRC, provider_record_id: id, kind, decision, ...extra } as any, NOW);
const linkTo = (f: F, id: string, uid = 'standing-one', kind = 'manager') => decide(f, id, kind, 'link', { target: { type: 'catalogue_fund', id: uid }, ground: 'operator_verified', reason: 'verified_by_operator' });
const all = (f: F, sql: string, ...a: any[]) => f.db.prepare(sql).all(...a) as any[];
const one = (f: F, sql: string, ...a: any[]) => f.db.prepare(sql).get(...a) as any;
const row = (f: F, uid: string) => one(f, 'SELECT * FROM research_fund_directory WHERE uid = ?', uid);
const refusalOf = (body: any, id: string) => body.records.find((r: any) => r.provider_record_id === id)?.refusal;
const WRITTEN = ['research_fund_directory', 'research_fund_observations', 'research_fund_observation_terms', 'research_source_promotion_origins',
  'research_source_promotion_events', 'research_source_record_links', 'research_source_link_history', 'research_fund_sources', 'admin_audit_log'];
const dump = (f: F, tables = WRITTEN) => JSON.stringify(tables.map((t) => all(f, `SELECT * FROM ${t} ORDER BY rowid`)));
const audits = (f: F, action: string) => all(f, 'SELECT admin_user_id, filters_json FROM admin_audit_log WHERE action = ? ORDER BY id', action).map((r) => ({ actor: r.admin_user_id, ...JSON.parse(r.filters_json) }));
/** Run `fn` between the plan and the batch, as another request landing in that window would. */
function beforeBatch(f: F, fn: () => void) {
  const real = f.DB.batch.bind(f.DB); let done = false;
  f.DB.batch = (s: any) => { if (!done) { done = true; fn(); } return real(s); };
}

/* ------------------------------------------------------------------ the gate */

test('every route refuses signed out, a member, a plain admin and a support session; writes need the write bar', async () => {
  const f = await fixture([rec('r1')]); await decide(f, 'r1', 'manager');
  const before = dump(f);
  const routes: Array<[string, string, unknown?]> = [['GET', '/promotions/vocabulary'], ['GET', `/promotions/preview?source=${SRC}`], ['GET', `/promotions/history?source=${SRC}`],
    ['POST', '/promotions', { source_key: SRC, provider_record_ids: ['r1'], idempotency_key: 'synthetic-gate' }],
    ['POST', '/promotions/undo', { source_key: SRC, provider_record_id: 'r1' }], ['POST', '/promotions/withdraw', { source_key: SRC, reason_code: 'terms_changed' }]];
  for (const [method, path, body] of routes) {
    assert.equal((await call(f, null, method, path, body)).status, 401, path);
    for (const who of [MEMBER, ADMIN]) assert.equal((await call(f, who, method, path, body)).status, 403, `${path} ${who}`);
    const support = await call(f, 'support', method, path, body);
    assert.deepEqual([support.status, support.body.error], [403, 'support_session_refused'], path);
    if (method === 'POST') assert.equal((await call(f, SUPER, method, path, body, false)).status, 403, `${path} without the write bar`);
  }
  assert.equal(dump(f), before);
  const v = (await su(f, 'GET', '/promotions/vocabulary')).body;
  assert.deepEqual(v, JSON.parse(JSON.stringify(PROMOTION_VOCABULARY)));
  for (const code of [...v.source_refusals, ...v.record_refusals]) assert.ok(REFUSAL_SENTENCES[code], `a sentence for ${code}`);
});

/* ------------------------------------------------------------------ what is written */

test('a created manager is served with its kind, list and verdict; its statements keep wording, qualifier and source', async () => {
  const f = await fixture([rec('r1', { page: 'https://www.linkedin.com/company/invented-r1', hq: 'Lisbon, Portugal', focus: 'Climate tools',
    size: '€50M', cheque: 'avg first cheque €250k', aum: '120M EUR', revenue: '$1M ARR', stages: 'Seed to Series A', summary: 'Backs invented teams.', memo: 'PRIVATE-MEMO', lead: 'Leads rounds' })]);
  await decide(f, 'r1', 'manager');
  const before = dump(f);
  const seen = await preview(f);
  assert.deepEqual([seen.writes, seen.counts, dump(f)], ['none', { create: 1, link: 0, refused: 0, already_promoted: 0 }, before]);
  const res = await promote(f, ['r1']);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const uid = res.body.records[0].uid;
  assert.deepEqual([res.body.written, res.body.replayed, res.body.read_back], [1, false, { origins: 1, rows: 1, statements: 7, expected: 7, complete: true }]);
  assert.deepEqual(res.body.records[0], seen.records[0], 'the preview said exactly this');
  assert.deepEqual(res.body.records[0].skipped, { column_not_served: ['lead'] });

  // The uid.
  assert.match(uid, SAVED_UID); assert.match(uid, /^invented-promo-[0-9a-f]{16}$/);
  assert.ok(!/capital|r1/.test(uid)); assert.equal(uid, await catalogueUid(SRC, 'r1'));
  assert.notEqual(uid, await catalogueUid(SRC, 'r2'));
  // The row: no size from a manager, no LPs, the capture date of the run.
  assert.deepEqual({ ...row(f, uid) }, { uid, name: 'Invented r1 Capital', website: 'https://r1.example.org', linkedin: 'https://www.linkedin.com/company/invented-r1', hq: 'Lisbon, Portugal',
    fund_number: null, fund_size_cents: null, fund_date: null, quarter: null, fund_year: null, sector_focus: 'Climate tools', notable_lps: null, eif_flag: 0, eifo_flag: 0,
    source_name: LIST, source_url: LIST_URL, as_of: '2026-12-01', fund_size_currency: null, record_kind: 'manager' });

  const page = await member(f, '/api/research/fund-directory?q=Invented');
  assert.equal(page.status, 200, JSON.stringify(page.body));
  const item = page.body.items.find((x: any) => x.uid === uid);
  assert.equal(item.record_kind ?? item.kind, 'manager');
  assert.ok(JSON.stringify(item).includes(LIST) && JSON.stringify(item).includes('republish allowed'));
  assert.equal((await member(f, `/api/research/fund-directory/${uid}`)).status, 200);

  const said = (await readFundStatements(f.env, [uid])).get(uid)!.current;
  const by = Object.fromEntries(said.map((s) => [s.fact, s]));
  assert.deepEqual(said.map((s) => s.fact).sort(), ['description', 'initial_cheque', 'investment_stage', 'manager_aum', 'revenue_threshold', 'sector_focus', 'stated_fund_capital']);
  assert.ok(said.every((s) => s.source_name === LIST && s.source_url === LIST_URL && s.imported_on === '2026-12-01'));
  // An average stays an average, with no bounds; a symbol is not a code.
  assert.deepEqual([by.initial_cheque.wording, by.initial_cheque.qualifier, by.initial_cheque.point_cents, by.initial_cheque.min_cents, by.initial_cheque.max_cents, by.initial_cheque.currency, by.initial_cheque.currency_basis],
    ['avg first cheque €250k', 'average_first', 25_000_000, null, null, null, 'symbol_only']);
  assert.deepEqual([by.stated_fund_capital.wording, by.stated_fund_capital.currency], ['€50M', null]);
  assert.deepEqual([by.manager_aum.point_cents, by.manager_aum.currency], [12_000_000_000, 'EUR']);
  assert.deepEqual(by.investment_stage.terms.map((t) => t.term).sort(), ['seed', 'series_a']);
  // The origin, the mark and the audit row.
  const origin = one(f, 'SELECT * FROM research_source_promotion_origins');
  assert.deepEqual([origin.catalogue_uid, origin.mode, origin.row_hash, origin.run_uid, origin.actor_user_id], [uid, 'created', 'h-r1', f.run, SUPER]);
  assert.equal(one(f, 'SELECT promoted_uid FROM research_source_record_links').promoted_uid, uid);
  assert.deepEqual(audits(f, AUDIT_ACTIONS.promoted), [{ actor: SUPER, source: SRC, runs: [f.run], record_ids: ['r1'], created: 1, linked: 0, statements: 7 }]);
  assert.equal(one(f, 'SELECT COUNT(*) AS n FROM research_fund_vehicle_facts').n, 0);
});

test('a size reaches the row only on a vehicle, only when exact, and only in a code the source states', async () => {
  const f = await fixture([rec('exact', { size: 'EUR 50M' }), rec('symbol', { size: '€50M' }), rec('range', { size: 'EUR 10M - 20M' }), rec('asked', { size: 'EUR 5M?' }), rec('manager', { size: 'EUR 50M' }), rec('fact', { capital: 'EUR 70M' }), rec('typical', { size: 'typically EUR 50M' })]);
  for (const id of ['exact', 'symbol', 'range', 'asked', 'fact', 'typical']) await decide(f, id, 'vehicle');
  await decide(f, 'manager', 'manager');
  const res = await promote(f, ['exact', 'symbol', 'range', 'asked', 'manager', 'fact', 'typical']);
  assert.equal(res.body.written, 7, JSON.stringify(res.body));
  const size = Object.fromEntries(res.body.records.map((r: any) => [r.provider_record_id, [row(f, r.uid).fund_size_cents, row(f, r.uid).fund_size_currency, r.fund_size_cents_written]]));
  assert.deepEqual(size, { exact: [5_000_000_000, 'EUR', true], symbol: [null, null, false], range: [null, null, false], asked: [null, null, false], manager: [null, null, false], fact: [null, null, false], typical: [null, null, false] });
  assert.equal(one(f, `SELECT COUNT(*) AS n FROM research_fund_observations WHERE fact = 'stated_fund_capital'`).n, 7, 'each keeps its statement');
  assert.equal(one(f, `SELECT qualifier FROM research_fund_observations WHERE wording = 'EUR 5M?'`).qualifier, 'as_stated');
});

test('a link adds statements beside the standing row and leaves the row byte for byte the same', async () => {
  const f = await fixture([rec('l1', { cheque: '$1M - $2M', hq: 'Elsewhere', size: 'USD 9M' })]);
  await linkTo(f, 'l1');
  const before = JSON.stringify(row(f, 'standing-one'));
  const res = await promote(f, ['l1']);
  assert.deepEqual([res.body.written, res.body.records[0].action, res.body.records[0].uid, res.body.records[0].row_fields], [1, 'link', 'standing-one', []]);
  assert.equal(JSON.stringify(row(f, 'standing-one')), before);
  const said = (await readFundStatements(f.env, ['standing-one'])).get('standing-one')!.current;
  assert.deepEqual(said.map((s) => [s.fact, s.qualifier, s.source_name]).sort(), [['initial_cheque', 'range', LIST], ['stated_fund_capital', 'exact', LIST]]);
  assert.equal(one(f, 'SELECT source_record_ref AS r FROM research_fund_observations').r, recordRef(SRC, 'l1'));
  assert.equal(one(f, 'SELECT mode FROM research_source_promotion_origins').mode, 'linked');
});

test('a link to another staged record waits for that record, then adds to its entry', async () => {
  const f = await fixture([rec('a'), rec('b', { cheque: '$1M' })]);
  await decide(f, 'a', 'manager');
  await decide(f, 'b', 'manager', 'link', { target: { type: 'staged_record', source_key: SRC, id: 'a' }, ground: 'operator_verified', reason: 'verified_by_operator' });
  assert.equal(refusalOf(await preview(f), 'b'), 'target_not_served');
  const uid = (await promote(f, ['a'])).body.records[0].uid;
  assert.deepEqual((await promote(f, ['b'])).body.records.map((r: any) => [r.action, r.uid]), [['link', uid]]);
  // The created row cannot go while the other record links to it.
  const held = await undo(f, 'a');
  assert.deepEqual([held.status, held.body.error, held.body.names.counts], [409, 'still_referenced', { other_statements: 1, linked_records: 1, other_origins: 1 }]);
});

/* ------------------------------------------------------------------ refusals */

test('nothing is written for a record that is undecided, deferred, kept privately, rejected or not staged', async () => {
  const f = await fixture(['none', 'defer', 'keep', 'reject'].map((id) => rec(id)));
  await decide(f, 'defer', 'manager', 'defer', { reason: 'candidates_ambiguous' });
  await decide(f, 'keep', 'manager', 'retain_private', { reason: 'out_of_scope' });
  await decide(f, 'reject', 'manager', 'reject', { reason: 'not_an_investor' });
  const before = dump(f);
  const res = await promote(f, ['none', 'defer', 'keep', 'reject', 'ghost']);
  assert.equal(res.status, 200);
  assert.deepEqual([res.body.written, res.body.refusals], [0, { unresolved: 2, retained_private: 1, rejected: 1, not_staged: 1 }]);
  assert.equal(dump(f), before);
});

test('a company, a round or a person is never a Funds entry, whatever its link row says; a kind the source may not promote is refused', async () => {
  const f = await fixture([rec('co'), rec('round', { cheque: '$3M', size: 'USD 3M' }), rec('person'), rec('acc')]);
  for (const [id, kind] of [['co', 'company'], ['round', 'funding_round'], ['person', 'individual']]) {
    f.db.prepare(`INSERT INTO research_source_record_links (source_key, provider_record_id, kind, decision, decided_at) VALUES (?, ?, ?, 'create', 't')`).run(SRC, id, kind);
  }
  await decide(f, 'acc', 'accelerator');
  const res = await promote(f, ['co', 'round', 'person', 'acc']);
  assert.deepEqual([res.body.written, res.body.refusals], [0, { kind_not_catalogue: 3, kind_not_allowed: 1 }]);
  assert.equal(one(f, 'SELECT COUNT(*) AS n FROM research_fund_directory').n, 1);
  assert.equal(one(f, 'SELECT COUNT(*) AS n FROM research_fund_observations').n, 0);
  f.db.prepare(`UPDATE research_source_publication SET allowed_kinds_json = '["accelerator"]'`).run();
  assert.equal((await promote(f, ['acc'])).body.written, 1);
});

test('a source with no list, no review, a forbidding review, no published address or unread flags promotes nothing', async () => {
  const ask = async (change: (f: F) => void, opts = {}) => {
    const f = await fixture([rec('r1')], opts); await decide(f, 'r1', 'manager'); change(f);
    const before = dump(f);
    const [p, w] = [await su(f, 'GET', `/promotions/preview?source=${SRC}`), await promote(f, ['r1'])];
    assert.equal(p.body.error, w.body.error); assert.equal(dump(f), before);
    assert.equal(w.body.message, REFUSAL_SENTENCES[w.body.error]);
    return [w.status, w.body.error];
  };
  const terms = (set: string) => (f: F) => { f.db.prepare(`UPDATE research_fund_sources SET ${set} WHERE source_name = ?`).run(LIST); };
  assert.deepEqual(await ask(() => {}, { listed: false }), [422, 'no_list_name']);
  assert.deepEqual(await ask((f) => { f.db.prepare('DELETE FROM research_fund_sources WHERE source_name = ?').run(LIST); }), [422, 'no_review']);
  assert.deepEqual(await ask(terms(`verdict = 'not allowed'`)), [422, 'verdict_not_allowed']);
  assert.deepEqual(await ask(terms('published_url = NULL')), [422, 'no_published_address']);
  assert.deepEqual(await ask((f) => { f.db.exec('DELETE FROM research_source_flag_checks'); }), [409, 'flags_stale']);
});

test('a column not served, a prose column under cite only and a contact column write nothing; a record with no served name is refused', async () => {
  const f = await fixture([rec('r1', { summary: 'Prose kept back.', hq: 'Porto' }), rec('blank', { name: '  ' })], { verdict: 'cite only' });
  await decide(f, 'r1', 'manager'); await decide(f, 'blank', 'manager');
  f.db.exec(`UPDATE research_source_column_rules SET serve = 0 WHERE column_name = 'hq'`);
  // A stored serve on prose does not help under cite only: only serve_now counts.
  f.db.exec(`UPDATE research_source_column_rules SET serve = 1 WHERE column_name = 'summary'`);
  const res = await promote(f, ['r1', 'blank']);
  assert.deepEqual([refusalOf(res.body, 'blank'), res.body.written], ['name_not_served', 1]);
  const r1 = res.body.records.find((r: any) => r.provider_record_id === 'r1');
  assert.deepEqual([...r1.skipped.column_not_served].sort(), ['hq', 'summary']);
  assert.deepEqual([row(f, r1.uid).hq, one(f, 'SELECT COUNT(*) AS n FROM research_fund_observations').n], [null, 0]);
  f.db.exec(`UPDATE research_source_column_rules SET serve = 0 WHERE column_name = 'name'`);
  await undo(f, 'r1');
  assert.equal(refusalOf(await preview(f), 'r1'), 'name_not_served');
});

test('a create whose name key or website now matches an entry is held for a person, never created and never linked', async () => {
  const f = await fixture([rec('name', { name: 'STANDING-ONE (Partners)' }), rec('host', { website: 'http://www.standing.example.org/about' }), rec('twin1', { name: 'Twin Fund' }), rec('twin2', { name: 'twin fund' }),
    rec('social', { website: 'https://sites.google.com/view/social' }), rec('hidden', { name: 'Hidden Example' })]);
  for (const id of ['name', 'host', 'twin1', 'twin2', 'social', 'hidden']) await decide(f, id, 'manager');
  // A withheld row counts too, and a site builder's host identifies nobody.
  f.db.prepare(`INSERT INTO research_fund_directory (uid, name, website, source_name, source_url, as_of) VALUES ('w1', 'Hidden Example', 'https://sites.google.com/view/other', 'Unreviewed 7751', 'https://x.example.org', '2026-01-01')`).run();
  const res = await promote(f, ['name', 'host', 'twin1', 'twin2', 'social', 'hidden']);
  assert.deepEqual(Object.fromEntries(res.body.records.map((r: any) => [r.provider_record_id, r.refusal ?? r.action])),
    { name: 'held_for_review', host: 'held_for_review', hidden: 'held_for_review', twin1: 'create', twin2: 'held_for_review', social: 'create' });
  assert.equal(one(f, 'SELECT COUNT(*) AS n FROM research_source_promotion_origins').n, 2);
  assert.equal(one(f, `SELECT COUNT(*) AS n FROM research_fund_observations WHERE fund_uid = 'standing-one'`).n, 0);
});

test('an unserved website still stops a duplicate', async () => {
  const f = await fixture([rec('host', { website: 'https://standing.example.org' })]);
  await decide(f, 'host', 'manager');
  f.db.exec(`UPDATE research_source_column_rules SET serve = 0 WHERE column_name = 'website'`);
  assert.equal(refusalOf(await preview(f), 'host'), 'held_for_review');
});

test('a uid that is taken, retired or reserved is refused; two columns on one fact are refused', async () => {
  const f = await fixture([rec('taken'), rec('retired'), rec('twice', { size: 'EUR 5M', capital: 'EUR 6M' })]);
  for (const id of ['taken', 'retired', 'twice']) await decide(f, id, 'vehicle');
  f.db.prepare(`INSERT INTO research_fund_directory (uid, name, source_name, source_url, as_of) VALUES (?, 'Unrelated', ?, 'https://other.example.org', '2026-01-01')`).run(await catalogueUid(SRC, 'taken'), OTHER);
  f.db.prepare(`INSERT INTO research_fund_directory_uid_moves VALUES (?, 'standing-one', '2026-01-01')`).run(await catalogueUid(SRC, 'retired'));
  assert.deepEqual((await promote(f, ['taken', 'retired', 'twice'])).body.refusals, { uid_taken: 1, uid_retired: 1, fact_twice: 1 });
  assert.match(await catalogueUid('axal_list', 'x'), /^axal-/, 'and planRecord refuses that prefix');
  assert.match(await catalogueUid('x'.repeat(100), 'r'), SAVED_UID);
});

test('a source whose key would give a reserved prefix is refused', async () => {
  for (const k of ['axal_invented', 'global.invented']) {
    const f = await fixture([rec('r1')]); await decide(f, 'r1', 'manager');
    f.db.exec('PRAGMA foreign_keys = OFF; DROP TRIGGER research_source_records_no_update');
    for (const t of ['research_source_records', 'research_source_run_records', 'research_source_column_rules', 'research_source_publication', 'research_source_record_links']) f.db.prepare(`UPDATE ${t} SET source_key = ?`).run(k);
    const r = await su(f, 'POST', '/promotions', { source_key: k, provider_record_ids: ['r1'], idempotency_key: 'synthetic-reserved' });
    assert.deepEqual(r.body.refusals, { uid_reserved: 1 }, JSON.stringify(r.body));
  }
});

test('a link to a withheld or retired entry, or resting only on a shared website, is refused', async () => {
  const f = await fixture([rec('gone'), rec('moved'), rec('shared', { website: 'https://standing.example.org' }), rec('late')]);
  const add = f.db.prepare(`INSERT INTO research_fund_directory (uid, name, website, source_name, source_url, as_of) VALUES (?, ?, ?, ?, 'https://other.example.org', '2026-01-01')`);
  add.run('t-gone', 'Tgone', null, OTHER); add.run('t-moved', 'Tmoved', null, OTHER);
  await linkTo(f, 'gone', 't-gone'); await linkTo(f, 'moved', 't-moved');
  await decide(f, 'shared', 'manager', 'link', { target: { type: 'catalogue_fund', id: 'standing-one' }, ground: 'website_host' });
  f.db.exec(`UPDATE research_fund_directory SET source_name = 'Unreviewed 7751' WHERE uid = 't-gone'; DELETE FROM research_fund_directory WHERE uid = 't-moved';
    INSERT INTO research_fund_directory_uid_moves VALUES ('t-moved', 'standing-one', '2026-12-02')`);
  add.run('t-share', 'Other tenant', 'https://standing.example.org', OTHER);
  assert.deepEqual((await promote(f, ['gone', 'moved', 'shared'])).body.refusals, { target_not_served: 1, target_retired: 1, link_shared_website: 1 });
  assert.equal(one(f, 'SELECT COUNT(*) AS n FROM research_fund_observations').n, 0);
});

test('an email address, a phone number, a contact value and a personal profile reach no table outside the private store, no audit row and no response', async () => {
  const planted = ['desk@planted.example.org', '+351 912 345 678', '555 010 0199', 'linkedin.com/in/planted-person', 'crunchbase.com/person/planted'];
  const f = await fixture([
    rec('mail', { focus: 'Write to desk@planted.example.org', summary: 'Call +351 912 345 678 today' }),
    rec('phone', { hq: 'Lisbon 555 010 0199', stages: ['Seed', 'desk@planted.example.org'] }),
    rec('prose', { summary: 'See https://www.linkedin.com/in/planted-person for more', page: 'https://www.linkedin.com/feed' }),
    rec('person', { page: 'https://www.linkedin.com/in/planted-person' }), rec('person2', { website: 'https://crunchbase.com/person/planted' }),
  ]);
  for (const id of ['mail', 'phone', 'prose', 'person', 'person2']) await decide(f, id, 'manager');
  // The stored flag is not relied on: with every flag gone, the cell is read again.
  f.db.exec('DELETE FROM research_source_flags');
  await preview(f);
  const res = await promote(f, ['mail', 'phone', 'prose', 'person', 'person2']);
  assert.deepEqual([res.body.written, res.body.refusals], [3, { person_profile_link: 2 }]);
  const skipped = Object.fromEntries(res.body.records.map((r: any) => [r.provider_record_id, r.skipped]));
  assert.deepEqual(skipped.mail, { contact_shaped: ['focus', 'summary'] });
  assert.deepEqual(skipped.phone, { contact_shaped: ['hq', 'stages'] });
  assert.deepEqual(skipped.prose, { not_organisation_page: ['page'], person_profile_link: ['summary'] });
  await undo(f, 'mail'); await su(f, 'GET', `/promotions/history?source=${SRC}`); await withdraw(f);
  const tables = all(f, `SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'research_source_records'`).map((t) => t.name);
  const everything = tables.map((t) => JSON.stringify(all(f, `SELECT * FROM "${t}"`))).join('\n') + f.responses.join('\n');
  for (const p of planted) assert.ok(!everything.includes(p), p);
  assert.ok(personProfile('https://medium.com/@someone') && !personProfile('https://www.linkedin.com/company/x'));
});

test('a cell flagged as contact-shaped is left out even when its text no longer reads that way', async () => {
  const f = await fixture([rec('r1', { hq: 'Porto' })]); await decide(f, 'r1', 'manager');
  f.db.exec(`INSERT INTO research_source_flags (record_id, column_name, flag_code, rule_version) SELECT id, 'hq', 'computed:contact_shaped', 'computed-7747.1' FROM research_source_records`);
  assert.deepEqual((await preview(f)).records[0].skipped, { contact_shaped: ['hq'] });
});

test('a list, a number and an unreadable cell: the source’s own text, or nothing', async () => {
  assert.deepEqual([cellText(['Seed', 'Series A']), cellText(7), cellText('as is '), cellText(true), cellText([['x']])], ['Seed, Series A', '7', 'as is ', null, null]);
  const f = await fixture([rec('r1', { stages: ['Seed', 'Series A'], hq: true, focus: 'x'.repeat(4001) })]); await decide(f, 'r1', 'manager');
  const r = (await promote(f, ['r1'])).body.records[0];
  assert.deepEqual(r.skipped, { not_text: ['hq'], too_long: ['focus'] });
  assert.equal(one(f, 'SELECT wording FROM research_fund_observations').wording, 'Seed, Series A');
});

/* ------------------------------------------------------------------ versions */

test('the version promoted is the one the source stated last, not the newest stored; a later statement shows as restated', async () => {
  const f = await fixture([rec('r1', { hq: 'First' })]); await decide(f, 'r1', 'manager');
  await stage(f, [rec('r1', { hq: 'Second' })], '-2');
  // The first version is stated again: no new row, and it is current again.
  const again = [inputOf(rec('r1', { hq: 'First' }))];
  const columns = Object.keys(COLUMNS);
  const columnClasses = { [SRC]: Object.fromEntries(Object.entries(COLUMNS).map(([k, [role, , cls]]) => [k, { class: cls ?? 'fact', ...(role ? { role } : {}) }])) };
  const run = await openRun(f.DB, { idempotencyKey: `synthetic-7751-${n}-again`, actorUserId: SUPER, payloadSha256: 'e'.repeat(64), hashRecipeId: null, columnClasses: columnClasses as any, now: NOW,
    manifest: { sources: [{ source_key: SRC, columns, expected_records: 1, expected_cells: columns.length, digest: await membershipDigest(again) }] } as any });
  await writeChunk(f.DB, f.env, { runUid: run.run_uid, chunkIndex: 0, records: again, now: NOW } as any); await sealRun(f.DB, run.run_uid, NOW);
  await recomputeFlags(f.env, SUPER, { source_key: SRC }, NOW);
  const uid = (await promote(f, ['r1'])).body.records[0].uid;
  assert.deepEqual([row(f, uid).hq, one(f, 'SELECT run_uid, row_hash FROM research_source_promotion_origins').run_uid], ['First', run.run_uid]);
  assert.deepEqual((await preview(f)).restated_since_promotion, []);
  await stage(f, [rec('r1', { hq: 'Third' })], '-3');
  const p = await preview(f);
  assert.deepEqual([p.restated_since_promotion, p.records[0].action, row(f, uid).hq], [[{ provider_record_id: 'r1', uid }], 'already_promoted', 'First']);
});

test('a link decided differently after its statements were written is listed for a person', async () => {
  const f = await fixture([rec('l1', { cheque: '$1M' })]); await linkTo(f, 'l1'); await promote(f, ['l1']);
  assert.deepEqual((await preview(f)).redecided_since_promotion, []);
  await decide(f, 'l1', 'manager', 'reject', { reason: 'out_of_scope' });
  assert.deepEqual((await preview(f)).redecided_since_promotion, [{ provider_record_id: 'l1', uid: 'standing-one' }]);
  assert.equal((await undo(f, 'l1')).status, 200);
  assert.equal(one(f, 'SELECT COUNT(*) AS n FROM research_fund_observations').n, 0);
});

test('a record the source changed after it was decided is flagged in the preview, still promoted at its new values, and cleared by a decision made since', async () => {
  const later = (h: number) => new Date(NOW.getTime() + h * 3_600_000);
  const f = await fixture([rec('c1', { hq: 'First' }), rec('l1', { cheque: '$1M' }), rec('same'), rec('undecided'), rec('no')]);
  await decide(f, 'c1', 'manager'); await linkTo(f, 'l1'); await decide(f, 'same', 'manager'); await decide(f, 'no', 'manager', 'reject', { reason: 'out_of_scope' });
  assert.deepEqual((await preview(f)).changed_since_review, []);
  // The same day, an hour on: every record but one is stated differently.
  await stage(f, [rec('c1', { hq: 'Second' }), rec('l1', { cheque: '$2M' }), rec('undecided', { hq: 'x' }), rec('no', { hq: 'x' })], '-2', later(1));
  const before = dump(f); const p = await preview(f);
  assert.deepEqual(p.changed_since_review, [{ provider_record_id: 'c1', action: 'create' }, { provider_record_id: 'l1', action: 'link' }]);
  assert.equal(dump(f), before);
  assert.ok(!JSON.stringify(p).includes('Second'));
  // The same decision again changes nothing, so it does not clear the flag. One with a new note does.
  const again = (note?: string) => decideOne(f.DB, f.env, SUPER, { source_key: SRC, provider_record_id: 'c1', kind: 'manager', decision: 'create', ...(note ? { note } : {}) } as any, later(2));
  await again(); assert.equal((await preview(f)).changed_since_review.length, 2);
  await again('Read again after the change.');
  assert.deepEqual((await preview(f)).changed_since_review, [{ provider_record_id: 'l1', action: 'link' }]);
  // Flagged, not refused; once promoted it is no longer waiting on a review.
  const r = await promote(f, ['c1', 'l1']);
  assert.deepEqual([r.body.counts.create, r.body.counts.link, row(f, r.body.records.find((x: any) => x.provider_record_id === 'c1').uid).hq], [1, 1, 'Second']);
  assert.deepEqual((await preview(f)).changed_since_review, []);
});

test('a record that went back to the version it was decided on is not flagged; one decided while its import was still running is', async () => {
  const later = (h: number) => new Date(NOW.getTime() + h * 3_600_000);
  const f = await fixture([rec('r1', { hq: 'First' })]); await decide(f, 'r1', 'manager');
  await stage(f, [rec('r1', { hq: 'Second' })], '-2', later(1));
  assert.equal((await preview(f)).changed_since_review.length, 1);
  // Stated as at first again. The run has its own key; the record's hash is the first one.
  f.db.prepare(`INSERT INTO research_source_runs (uid, idempotency_key, payload_sha256, manifest_json, status, started_at, verified_at)
    VALUES ('run-back', 'synthetic-run-back', ?, '{}', 'complete', ?, ?)`).run('b'.repeat(64), later(3).toISOString(), later(5).toISOString());
  f.db.prepare(`INSERT INTO research_source_run_records (run_uid, source_key, provider_record_id, stated_row_hash, outcome, chunk_index) VALUES ('run-back', ?, 'r1', 'h-r1', 'unchanged', 0)`).run(SRC);
  assert.deepEqual((await preview(f)).changed_since_review, []);
  // Decided at hour 4, between that run's start and its end: what the person saw was the version before it.
  await decideOne(f.DB, f.env, SUPER, { source_key: SRC, provider_record_id: 'r1', kind: 'manager', decision: 'create', note: 'Read mid-run.' } as any, later(4));
  assert.deepEqual((await preview(f)).changed_since_review, [{ provider_record_id: 'r1', action: 'create' }]);
  // A run whose outcome was never verified has no end, so its start counts. A row it refused was never a version.
  f.db.exec("UPDATE research_source_runs SET status = 'uncertain', verified_at = NULL WHERE uid = 'run-back'");
  assert.deepEqual((await preview(f)).changed_since_review, []);
  f.db.exec(`INSERT INTO research_source_runs (uid, idempotency_key, payload_sha256, manifest_json, status, started_at)
      SELECT 'run-refused', 'synthetic-run-refused', payload_sha256, '{}', 'uncertain', started_at FROM research_source_runs WHERE uid = 'run-back';
    INSERT INTO research_source_run_records (run_uid, source_key, provider_record_id, stated_row_hash, outcome, refusal_code, chunk_index)
      SELECT 'run-refused', source_key, provider_record_id, 'h-refused', 'refused', 'invented', 0 FROM research_source_run_records WHERE run_uid = 'run-back'`);
  assert.deepEqual((await preview(f)).changed_since_review, []);
});

/* ------------------------------------------------------------------ once, whole, or not at all */

test('the same request again writes nothing, audit row included; the same records under another key are already promoted; a key is not reused', async () => {
  const f = await fixture([rec('a', { cheque: '$1M' }), rec('b')]); await decide(f, 'a', 'manager'); await decide(f, 'b', 'manager');
  const first = await promote(f, ['a'], 'synthetic-same-key');
  const before = dump(f);
  const again = await promote(f, ['a'], 'synthetic-same-key');
  assert.deepEqual([again.status, again.body.written, again.body.replayed, again.body.records[0].uid, again.body.read_back.complete], [200, 0, true, first.body.records[0].uid, true]);
  const other = await promote(f, ['a'], 'synthetic-new-key');
  assert.deepEqual([other.body.written, other.body.replayed, other.body.counts.already_promoted], [0, false, 1]);
  assert.deepEqual([(await promote(f, ['b'], 'synthetic-same-key')).body.error, dump(f)], ['idempotency_key_reused', before]);
  // An undone record is not brought back by a late repeat of the old request.
  await undo(f, 'a');
  const late = await promote(f, ['a'], 'synthetic-same-key');
  assert.deepEqual([late.body.replayed, late.body.read_back.complete, one(f, 'SELECT COUNT(*) AS n FROM research_source_promotion_origins').n], [true, false, 0]);
  assert.equal((await promote(f, ['a'])).body.written, 1, 'a new request does');
});

test('a repeated request names the records its key did not write, and a new key can still promote them', async () => {
  const f = await fixture([rec('a'), rec('b')]); await decide(f, 'a', 'manager');
  const first = await promote(f, ['a', 'b'], 'synthetic-partial-key');
  assert.deepEqual([first.body.written, first.body.counts.refused], [1, 1]);
  await decide(f, 'b', 'manager');
  const again = await promote(f, ['a', 'b'], 'synthetic-partial-key');
  assert.deepEqual([again.body.written, again.body.replayed, again.body.records.map((x: any) => x.provider_record_id), again.body.not_in_this_write], [0, true, ['a'], ['b']]);
  assert.deepEqual((await promote(f, ['a'], 'synthetic-partial-key')).body.not_in_this_write, []);
  assert.equal((await promote(f, ['b'], 'synthetic-second-key')).body.written, 1);
});

test('requests are bounded and shaped: 20 records, once each, a key, and a batch under the statement ceiling', async () => {
  const f = await fixture([rec('r1')]);
  const post = async (b: Record<string, unknown>) => { const r = await su(f, 'POST', '/promotions', { source_key: SRC, idempotency_key: 'synthetic-shape', ...b }); return [r.status, r.body.error]; };
  assert.deepEqual(await post({ provider_record_ids: Array.from({ length: PROMOTION_LIMITS.MAX_RECORDS + 1 }, (_, i) => `x${i}`) }), [413, 'too_many_records']);
  assert.deepEqual(await post({ provider_record_ids: ['a', 'a'] }), [400, 'records_required']);
  assert.deepEqual(await post({ provider_record_ids: [] }), [400, 'records_required']);
  assert.deepEqual(await post({ provider_record_ids: ['r1'], idempotency_key: 'short' }), [400, 'idempotency_key_required']);
  assert.deepEqual(await post({ provider_record_ids: ['r1'], source_key: 'nobody' }), [404, 'unknown_source']);
  assert.deepEqual(await post({ provider_record_ids: ['r1'], pad: 'x'.repeat(PROMOTION_LIMITS.MAX_BODY_BYTES) }), [413, 'body_too_large']);
});

test('a full request of 20 records with every fact is one batch inside the bound, and complete on read-back', async () => {
  const ids = Array.from({ length: 20 }, (_, i) => `f${String(i).padStart(2, '0')}`);
  const f = await fixture(ids.map((id) => rec(id, { focus: 'Climate', size: 'EUR 5M', cheque: '$1M', aum: '$9M', revenue: '$1M', stages: 'Pre-seed to growth', summary: 'Prose.' })));
  for (const id of ids) await decide(f, id, 'vehicle');
  const sizes: number[] = []; const real = f.DB.batch.bind(f.DB); f.DB.batch = (s: any[]) => { sizes.push(s.length); return real(s); };
  const res = await promote(f, ids);
  assert.deepEqual([res.body.written, res.body.read_back.complete, sizes.length], [20, true, 1]);
  assert.ok(sizes[0] <= PROMOTION_LIMITS.MAX_STATEMENTS, String(sizes[0]));
});

test('a batch over the statement ceiling is refused before anything is sent', async () => {
  const ids = Array.from({ length: 20 }, (_, i) => `g${String(i).padStart(2, '0')}`);
  const f = await fixture(ids.map((id) => rec(id, { geo: null, focus: 'Portugal, Spain, France, Germany, Italy, Poland, Sweden, Norway, Finland, Denmark, Austria, Belgium, Ireland, Greece, Hungary, Romania, Bulgaria, Croatia, Estonia, Latvia, Lithuania, Malta, Cyprus, Slovenia, Slovakia, Japan, India, Brazil, Chile, Mexico, Peru, Kenya, Ghana, Nigeria, Egypt, Israel, Turkey, Canada, Australia, Singapore' }))
    .map(({ geo: _g, ...r }) => r as Rec));
  f.db.exec(`UPDATE research_source_column_rules SET destination = 'fact:investment_geography' WHERE column_name = 'focus'`);
  for (const id of ids) await decide(f, id, 'manager');
  const before = dump(f);
  const res = await promote(f, ids);
  assert.deepEqual([res.status, res.body.error, res.body.names.max_statements], [413, 'too_many_records', PROMOTION_LIMITS.MAX_STATEMENTS]);
  assert.equal(dump(f), before);
  assert.equal((await promote(f, ids.slice(0, 5))).body.written, 5, 'fewer go through');
});

test('a batch that fails part way leaves no row, statement, origin, mark or event', async () => {
  const f = await fixture([rec('a', { cheque: '$1M' }), rec('b', { cheque: '$2M' })]); await decide(f, 'a', 'manager'); await decide(f, 'b', 'manager');
  f.db.exec(`CREATE TRIGGER synthetic_fail BEFORE INSERT ON research_fund_observations WHEN NEW.wording = '$2M' BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END`);
  const before = dump(f);
  const res = await promote(f, ['a', 'b']);
  assert.ok(res.status >= 409, JSON.stringify(res.body)); assert.equal(dump(f), before);
});

test('anything that moves between the plan and the write leaves nothing written', async () => {
  const moves: Record<string, (f: F) => void> = {
    'the decision': (f) => f.db.exec(`UPDATE research_source_record_links SET revision = revision + 1 WHERE provider_record_id = 'c'`),
    'the verdict': (f) => f.db.prepare(`UPDATE research_fund_sources SET verdict = 'not allowed' WHERE source_name = ?`).run(LIST),
    'the allowed kinds': (f) => f.db.exec(`UPDATE research_source_publication SET allowed_kinds_json = '["vehicle"]'`),
    'a column rule': (f) => f.db.exec(`UPDATE research_source_column_rules SET serve = 0 WHERE column_name = 'hq'`),
    'the catalogue': (f) => f.db.exec(`INSERT INTO research_fund_directory (uid, name, source_name, source_url, as_of) VALUES ('new', 'Invented c Capital', 'x', 'x', 'x')`),
    'a uid move': (f) => f.db.exec(`INSERT INTO research_fund_directory_uid_moves VALUES ('standing-one', 'else', 'x')`),
    'the target list': (f) => f.db.prepare(`UPDATE research_fund_sources SET verdict = 'not allowed' WHERE source_name = ?`).run(OTHER),
    'the record version': (f) => f.db.exec(`INSERT INTO research_source_records (source_key, provider_record_id, stated_row_hash, body_sha256, columns_json, body_json, first_run_uid)
      SELECT source_key, provider_record_id, 'h-newer', body_sha256, columns_json, body_json, first_run_uid FROM research_source_records WHERE provider_record_id = 'c';
      INSERT INTO research_source_runs (uid, idempotency_key, payload_sha256, manifest_json, started_at) VALUES ('later', 'synthetic-later', '${'f'.repeat(64)}', '{}', 't');
      INSERT INTO research_source_run_records (run_uid, source_key, provider_record_id, stated_row_hash, outcome, chunk_index) VALUES ('later', '${SRC}', 'c', 'h-newer', 'new_version', 0)`),
  };
  for (const [what, move] of Object.entries(moves)) {
    const f = await fixture([rec('c', { hq: 'Porto' }), rec('l', { cheque: '$1M' })]); await decide(f, 'c', 'manager'); await linkTo(f, 'l');
    beforeBatch(f, () => move(f));
    const res = await promote(f, ['c', 'l']);
    assert.deepEqual([res.status, res.body.error], [409, 'state_changed'], what);
    for (const t of ['research_source_promotion_origins', 'research_source_promotion_events', 'research_fund_observations']) assert.equal(one(f, `SELECT COUNT(*) AS n FROM ${t}`).n, 0, `${what}: ${t}`);
    assert.equal(one(f, 'SELECT COUNT(*) AS n FROM research_fund_directory WHERE source_name = ?', LIST).n, 0, what);
    assert.equal(audits(f, AUDIT_ACTIONS.promoted).length, 0, what);
  }
});

test('an answer lost after the write is found by its key; one that never landed says the outcome is unknown', async () => {
  const f = await fixture([rec('a')]); await decide(f, 'a', 'manager');
  const real = f.DB.batch.bind(f.DB);
  f.DB.batch = async () => { throw new Error('synthetic network failure'); };
  const lost = await promote(f, ['a'], 'synthetic-lost-key');
  assert.deepEqual([lost.status, lost.body.error], [503, 'outcome_unknown']);
  f.DB.batch = async (s: any) => { await real(s); throw new Error('synthetic network failure'); };
  const landed = await promote(f, ['a'], 'synthetic-lost-key');
  assert.deepEqual([landed.status, landed.body.written, landed.body.read_back.complete], [200, 1, true]);
  f.DB.batch = real;
  assert.equal((await promote(f, ['a'], 'synthetic-lost-key')).body.replayed, true);
});

/* ------------------------------------------------------------------ undo */

test('undo removes exactly what one promotion wrote, clears the mark and records both; the record can be promoted again', async () => {
  const f = await fixture([rec('a', { stages: 'Seed', cheque: '$1M' }), rec('b', { stages: 'Growth' })]); await decide(f, 'a', 'manager'); await decide(f, 'b', 'manager');
  await promote(f, ['b']);
  const tables = ['research_fund_directory', 'research_fund_observations', 'research_fund_observation_terms', 'research_source_promotion_origins'];
  const before = dump(f, tables);
  const uid = (await promote(f, ['a'])).body.records[0].uid;
  const res = await undo(f, 'a');
  assert.deepEqual([res.status, res.body], [200, { source_key: SRC, provider_record_id: 'a', uid, mode: 'created', removed: { origin: 1, statements: 2, row: 1 } }]);
  assert.equal(dump(f, tables), before);
  const link = one(f, `SELECT decision, promoted_uid, promoted_at, revision FROM research_source_record_links WHERE provider_record_id = 'a'`);
  assert.deepEqual({ ...link }, { decision: 'create', promoted_uid: null, promoted_at: null, revision: 3 });
  assert.deepEqual(all(f, `SELECT event, revision FROM research_source_link_history WHERE provider_record_id = 'a' ORDER BY id`).map((h) => [h.event, h.revision]), [['decided', 1], ['promoted', 2], ['decided', 3]]);
  assert.deepEqual(audits(f, AUDIT_ACTIONS.undone), [{ actor: SUPER, source: SRC, run: f.run, record_ids: ['a'], uid, mode: 'created', statements: 2 }]);
  assert.deepEqual([(await undo(f, 'a')).status, (await undo(f, 'a')).body.error], [404, 'not_promoted']);
  assert.equal((await member(f, `/api/research/fund-directory/${uid}`)).status, 404);
  assert.equal((await promote(f, ['a'])).body.records[0].uid, uid);
  const trail = (await su(f, 'GET', `/promotions/history?source=${SRC}&record=a`)).body.events;
  assert.deepEqual(trail.map((e: any) => [e.event, e.catalogue_uid, e.actor_user_id]), [['promoted', uid, SUPER], ['undone', uid, SUPER], ['promoted', uid, SUPER]]);
  assert.throws(() => f.db.exec('DELETE FROM research_source_promotion_events'), /append-only/);
  assert.throws(() => f.db.exec(`UPDATE research_source_promotion_events SET at = 'x'`), /append-only/);
});

test('undo of a created entry is refused, with counts, while anything else names it', async () => {
  const f = await fixture([rec('a', { cheque: '$1M' })]); await decide(f, 'a', 'manager');
  const uid = (await promote(f, ['a'])).body.records[0].uid;
  f.db.exec(`INSERT INTO projects (id, name, founder_id) SELECT 71, 'Invented project', NULL WHERE NOT EXISTS (SELECT 1 FROM projects WHERE id = 71)`);
  f.db.exec(`INSERT INTO research_projects (id, uid, owner_user_id, title, question, created_by) VALUES (1, 'p', ${MEMBER}, 'T', 'Q', ${MEMBER});
    INSERT INTO research_organizations (id, uid, name) VALUES (1, 'org-x', 'Invented org')`);
  const cases: Array<[string, string, string]> = [
    ['saved_funds', `INSERT INTO research_funds (uid, owner_user_id, name, catalogue_uid, created_at, updated_at) VALUES ('s1', ${MEMBER}, 'x', '${uid}', 't', 't')`, 'DELETE FROM research_funds'],
    ['raise_prospects', `INSERT INTO raise_prospects (uid, project_id, name, firm, stage, research_fund_uid) VALUES ('rp', 71, 'x', 'x', 'meeting', '${uid}')`, 'DELETE FROM raise_prospects'],
    ['project_subjects', `INSERT INTO research_project_subjects (project_id, owner_user_id, kind, directory_uid, name, created_by) VALUES (1, ${MEMBER}, 'fund', '${uid}', 'x', ${MEMBER})`, 'DELETE FROM research_project_subjects'],
    ['report_rows', `INSERT INTO research_fund_directory_reports (fund_uid, period, source_url) VALUES ('${uid}', '2026-01', 'x')`, 'DELETE FROM research_fund_directory_reports'],
    ['vehicle_facts', `INSERT INTO research_fund_vehicle_facts (fund_uid, field, value_text, source_name, imported_on) VALUES ('${uid}', 'manager_name', 'x', '${OTHER}', '2026-11-02')`, 'DELETE FROM research_fund_vehicle_facts'],
    ['other_statements', `INSERT INTO research_fund_observations (fund_uid, fact, wording, source_name, source_record_ref, imported_on, method) VALUES ('${uid}', 'interests', 'x', '${OTHER}', 'x', '2026-11-02', 'manual')`, `DELETE FROM research_fund_observations WHERE source_record_ref = 'x'`],
    ['uid_moves', `INSERT INTO research_fund_directory_uid_moves VALUES ('older', '${uid}', '2026-01-01')`, 'DELETE FROM research_fund_directory_uid_moves'],
    ['identity_records', `INSERT INTO research_record_names (record_kind, record_uid, name_type, name, source_name) VALUES ('fund', '${uid}', (SELECT 'match_key'), 'x', 'x')`, 'DELETE FROM research_record_names'],
    ['organization_links', `INSERT INTO research_organization_record_links (organization_id, record_type, record_uid, origin, state) VALUES (1, 'fund', '${uid}', 'reviewed', 'proposed')`, 'DELETE FROM research_organization_record_links'],
    ['network_links', `PRAGMA foreign_keys = OFF; INSERT INTO network_directory_research_links (uid, organization_uid, fund_directory_uid, target_kind, source_record_uid, reviewed_by_user_id, reviewed_at, evidence_url)
      VALUES ('nl', 'o', '${uid}', 'fund_manager', 's', ${SUPER}, 't', 'https://x.example.org'); PRAGMA foreign_keys = ON`, 'DELETE FROM network_directory_research_links'],
  ];
  for (const [name, add, clear] of cases) {
    f.db.exec(add);
    const before = dump(f);
    const res = await undo(f, 'a');
    assert.deepEqual([res.status, res.body.error, res.body.names.counts], [409, 'still_referenced', { [name]: 1 }], name);
    assert.equal(dump(f), before, name);
    f.db.exec(clear);
  }
  // A member saves it between the check and the write.
  beforeBatch(f, () => f.db.exec(cases[0][1]));
  const raced = await undo(f, 'a');
  assert.deepEqual([raced.status, raced.body.error, raced.body.names.counts], [409, 'still_referenced', { saved_funds: 1 }]);
  assert.ok(row(f, uid)); assert.equal(one(f, 'SELECT COUNT(*) AS n FROM research_fund_observations').n, 1);
  f.db.exec(cases[0][2]);
  assert.equal((await undo(f, 'a')).status, 200);
});

/* ------------------------------------------------------------------ withdraw */

test('withdrawing deletes nothing and hides the list’s rows and its statements everywhere; a saved reference answers 410', async () => {
  const f = await fixture([rec('a', { cheque: '$1M' }), rec('l', { cheque: 'up to $5M' })]); await decide(f, 'a', 'manager'); await linkTo(f, 'l');
  const uid = (await promote(f, ['a', 'l'])).body.records.find((r: any) => r.action === 'create').uid;
  f.db.exec(`INSERT INTO research_projects (id, uid, owner_user_id, title, question, created_by) VALUES (1, 'p', ${MEMBER}, 'T', 'Q', ${MEMBER})`);
  const P = '/api/research/projects/p';
  const added = await member(f, `${P}/subjects`, 'POST', { kind: 'fund', directory_uids: [uid, 'standing-one'], uids: [uid, 'standing-one'] });
  assert.ok(added.status < 300, JSON.stringify(added.body));
  const made = await member(f, `${P}/comparisons`, 'POST', { kind: 'fund', title: 'Two', directory_uids: [uid, 'standing-one'], uids: [uid, 'standing-one'] });
  assert.ok(made.status < 300, JSON.stringify(made.body));
  const shown = async () => JSON.stringify((await member(f, `${P}/comparisons`)).body);
  assert.ok((await shown()).includes('up to $5M') || (await shown()).includes('500000000'), 'the comparison shows the statement before');

  const kept = dump(f, ['research_fund_directory', 'research_fund_observations', 'research_source_promotion_origins']);
  const res = await withdraw(f, 'publisher_request');
  assert.deepEqual([res.status, res.body], [200, { withdrawn: true, written: true, source_key: SRC, source_name: LIST }]);
  assert.equal(dump(f, ['research_fund_directory', 'research_fund_observations', 'research_source_promotion_origins']), kept, 'nothing deleted');
  const terms = one(f, 'SELECT verdict, verdict_reason, reviewed_on FROM research_fund_sources WHERE source_name = ?', LIST);
  assert.deepEqual([terms.verdict, terms.verdict_reason], ['not allowed', WITHDRAW_REASONS.publisher_request]);
  assert.match(terms.reviewed_on, /^\d{4}-\d\d-\d\d$/);

  const list = await member(f, '/api/research/fund-directory');
  assert.deepEqual(list.body.items.map((x: any) => x.uid), ['standing-one']);
  const gone = await member(f, `/api/research/fund-directory/${uid}`);
  assert.deepEqual([gone.status, gone.body.error], [410, 'source_withdrawn']);
  const saved = await member(f, '/api/research/funds', 'POST', { name: 'x', catalogue_uid: uid });
  assert.deepEqual([saved.status, saved.body.error], [410, 'source_withdrawn']);
  const again = await member(f, `${P}/subjects`, 'POST', { kind: 'fund', directory_uids: [uid], uids: [uid] });
  assert.equal(again.status, 410, JSON.stringify(again.body));
  // Its statement on another list's row goes too, from the profile, the statement read and the comparison.
  const profile = await member(f, '/api/research/fund-directory/standing-one');
  assert.ok(profile.status === 200 && !JSON.stringify(profile.body).includes('up to $5M'));
  assert.equal((await readFundStatements(f.env, ['standing-one'])).size, 0);
  const after = await shown();
  assert.ok(!after.includes('up to $5M') && !after.includes('500000000') && after.includes('Standing One Partners'));

  // Again: nothing new. A promotion after it: refused.
  const before = dump(f);
  assert.deepEqual([(await withdraw(f)).body.written, dump(f)], [false, before]);
  assert.equal((await promote(f, ['a'])).body.error, 'verdict_not_allowed');
  assert.deepEqual(audits(f, AUDIT_ACTIONS.withdrawn), [{ actor: SUPER, source: SRC, source_name: LIST, reason_code: 'publisher_request' }]);
  const [event] = (await su(f, 'GET', `/promotions/history?source=${SRC}`)).body.events;
  assert.deepEqual([event.event, event.reason_code, event.provider_record_id], ['withdrawn', 'publisher_request', null]);
});

test('withdraw is refused for a list holding a row, statement or fact from elsewhere, a bad reason or no list; one landing mid-way stops it', async () => {
  const f = await fixture([rec('a', { cheque: '$1M' })]); await decide(f, 'a', 'manager'); await promote(f, ['a']);
  assert.deepEqual([(await withdraw(f, 'because')).status, (await withdraw(f, 'because')).body.error], [400, 'reason_invalid']);
  assert.equal((await withdraw(f, 'constructor')).body.error, 'reason_invalid');
  const strays: Array<[string, string, { rows: number; statements: number }]> = [
    [`INSERT INTO research_fund_directory (uid, name, source_name, source_url, as_of) VALUES ('stray', 'Stray', '${LIST}', 'x', 'x')`, `DELETE FROM research_fund_directory WHERE uid = 'stray'`, { rows: 1, statements: 0 }],
    [`INSERT INTO research_fund_observations (fund_uid, fact, wording, source_name, source_record_ref, imported_on, method) VALUES ('standing-one', 'interests', 'x', '${LIST}', 'stray', '2026-11-02', 'manual')`, `DELETE FROM research_fund_observations WHERE source_record_ref = 'stray'`, { rows: 0, statements: 1 }],
    [`INSERT INTO research_fund_vehicle_facts (fund_uid, field, value_text, source_name, imported_on) VALUES ('standing-one', 'manager_name', 'x', '${LIST}', '2026-11-02')`, 'DELETE FROM research_fund_vehicle_facts', { rows: 0, statements: 1 }],
  ];
  for (const [add, clear, want] of strays) {
    f.db.exec(add);
    const before = dump(f); const res = await withdraw(f);
    assert.deepEqual([res.status, res.body.error, res.body.names], [409, 'rows_outside_promotion', { source: SRC, ...want }]);
    assert.equal(dump(f), before); f.db.exec(clear);
  }
  beforeBatch(f, () => f.db.exec(strays[0][0]));
  assert.equal((await withdraw(f)).body.error, 'rows_outside_promotion');
  assert.equal(one(f, 'SELECT verdict FROM research_fund_sources WHERE source_name = ?', LIST).verdict, 'republish allowed');
  f.db.exec(strays[0][1]);
  // Another withdrawal wins the race: this one answers withdrawn and writes nothing.
  beforeBatch(f, () => f.db.prepare(`UPDATE research_fund_sources SET verdict = 'not allowed' WHERE source_name = ?`).run(LIST));
  const raced = await withdraw(f);
  assert.deepEqual([raced.body.withdrawn, raced.body.written, audits(f, AUDIT_ACTIONS.withdrawn).length], [true, false, 0]);
  f.db.exec('UPDATE research_source_publication SET source_name = NULL; DELETE FROM research_source_promotion_origins');
  assert.equal((await withdraw(f)).body.error, 'no_list_name');
});

const nextList = (f: F) => f.db.prepare(`INSERT INTO research_fund_sources (source_name, title, publisher, published_url, terms_status, terms_quote, evidence_url, evidence, verdict, verdict_reason, reviewed_on)
  VALUES ('Invented next list', 'Next', 'Invented publisher', 'https://list.example.org/next', 'found', 'q', 'https://terms.example.org', 'e', 'republish allowed', 'r', '2026-12-01')`).run();

test('withdrawing a source whose list name changed hides what was promoted under the old name too', async () => {
  const f = await fixture([rec('a', { cheque: '$1M' }), rec('b')]); await decide(f, 'a', 'manager'); await decide(f, 'b', 'manager');
  const a = (await promote(f, ['a'])).body.records[0].uid;
  nextList(f);
  await setPublication(f.env, SUPER, { source_key: SRC, source_name: 'Invented next list' }, NOW);
  const b = (await promote(f, ['b'])).body.records[0].uid;
  const res = await withdraw(f, 'publisher_request');
  assert.deepEqual([res.status, res.body], [200, { withdrawn: true, written: true, source_key: SRC, source_name: 'Invented next list', other_lists: [LIST] }]);
  for (const uid of [a, b]) assert.equal((await member(f, `/api/research/fund-directory/${uid}`)).status, 410);
  assert.deepEqual(audits(f, AUDIT_ACTIONS.withdrawn).map((x) => x.source_name), ['Invented next list', LIST]);
  assert.equal((await withdraw(f)).body.written, false);
});

test('withdrawing still works when the list name was cleared, and is refused whole when the old list holds rows from elsewhere', async () => {
  const f = await fixture([rec('a')]); await decide(f, 'a', 'manager');
  const uid = (await promote(f, ['a'])).body.records[0].uid;
  f.db.prepare('UPDATE research_source_publication SET source_name = NULL').run();
  f.db.prepare(`INSERT INTO research_fund_directory (uid, name, source_name, source_url, as_of) VALUES ('stray', 'Stray', ?, 'x', 'x')`).run(LIST);
  const before = dump(f);
  assert.deepEqual([(await withdraw(f)).body.error, dump(f)], ['rows_outside_promotion', before]);
  f.db.exec(`DELETE FROM research_fund_directory WHERE uid = 'stray'`);
  assert.deepEqual([(await withdraw(f)).body.written, (await member(f, `/api/research/fund-directory/${uid}`)).status], [true, 410]);
});

test('an undo and a promotion together between the plan and the write are seen, though the row count and last rowid are the same', async () => {
  const f = await fixture([rec('a'), rec('b'), rec('c', { name: 'Invented b Capital', website: null })]);
  for (const id of ['a', 'b', 'c']) await decide(f, id, 'manager');
  await promote(f, ['a']);
  // Another tab undoes the newest entry and promotes the twin of the record this request is writing.
  const real = f.DB.batch; let armed = true;
  f.DB.batch = async (s: any[]) => {
    if (armed) { armed = false; f.DB.batch = real; assert.equal((await undo(f, 'a')).status, 200); assert.equal((await promote(f, ['b'])).body.written, 1); }
    return real.call(f.DB, s);
  };
  const res = await promote(f, ['c']);
  assert.deepEqual([res.status, res.body.error], [409, 'state_changed']);
  assert.equal(one(f, `SELECT COUNT(*) AS n FROM research_fund_directory WHERE name = 'Invented b Capital'`).n, 1);
});

test('the other shapes of a LinkedIn person page and a bracketed phone number are caught too', async () => {
  const pages = ['https://www.linkedin.com/profile/view?id=12345', 'https://www.linkedin.com/mwlite/in/invented-person', 'https://www.linkedin.com//in/invented-person'];
  const f = await fixture([...pages.map((website, i) => rec(`p${i}`, { website })), rec('ph', { hq: 'Call (555)010-4567' })]);
  for (const id of ['p0', 'p1', 'p2', 'ph']) await decide(f, id, 'manager');
  const res = await promote(f, ['p0', 'p1', 'p2', 'ph']);
  for (const id of ['p0', 'p1', 'p2']) assert.equal(refusalOf(res.body, id), 'person_profile_link');
  assert.deepEqual(res.body.records.find((x: any) => x.provider_record_id === 'ph').skipped.contact_shaped, ['hq']);
  assert.equal(one(f, `SELECT COUNT(*) AS n FROM research_fund_directory WHERE hq LIKE '%555%' OR website LIKE '%linkedin%'`).n, 0);
  assert.equal(personProfile('https://www.linkedin.com/company/profile-partners'), false);
});

test('preview pages hold 100 records and the counts cover them all', async () => {
  const ids = Array.from({ length: 41 }, (_, i) => `p${String(i).padStart(3, '0')}`);
  const f = await fixture(ids.slice(0, 41).map((id) => rec(id)));
  for (const tag of ['b', 'c']) await stage(f, ids.map((id) => rec(`${id}${tag}`)), tag);
  const [a, b] = [await preview(f), await preview(f, 100)];
  assert.deepEqual([a.total, a.records.length, a.next_offset, b.records.length, b.next_offset, a.counts.refused], [123, 100, 100, 23, null, 123]);
  assert.equal((await su(f, 'GET', `/promotions/preview?source=${SRC}&offset=-1`)).body.error, 'filter_invalid');
});
