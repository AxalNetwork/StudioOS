/**
 * D10622 part 1 (#10622) — Research imports: field readings, their states and reasons, the four rights and raw-value
 * access, through the mounted routes over the migrated schema.
 *
 * Invented records only. Records are staged through #7742's store and columns set through #7747's service, so a change in
 * either contract fails here. MARK is planted in captured cells; the access test shows no read, refusal, preview or
 * audit row gives it to a reader without rights.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/research_source_fields_10622.test.ts
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import router, { mount, REFUSAL_SENTENCES } from '../src/routes/research_source_fields.ts';
import importsRouter from '../src/routes/research_source_imports.ts';
import mappingsRouter from '../src/routes/research_source_mappings.ts';
import promotionsRouter from '../src/routes/research_source_promotions.ts';
import { FIELD_LIMITS, SQL } from '../src/services/researchSourceFields.ts';
import { DEFAULT_RULE, EXCLUDED_REASONS, HOLD_REASONS, readMoney, readRecordFields } from '../src/services/researchSourceFieldReading.ts';
import { setColumn, setPublication } from '../src/services/researchSourceRules.ts';
import { membershipDigest, openRun, sealRun, writeChunk, type SourceRecordInput } from '../src/services/researchSourceRecords.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over, patchStatement } from './_d1_sqlite.mjs';
import { grantWriteBar } from './_write_bar_session.mjs';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';

const scratch = mkdtempSync(join(tmpdir(), 'research-source-fields-10622-'));
const seedPath = join(scratch, 'schema.sqlite');
const seed = new DatabaseSync(seedPath, SCHEMA_OPTIONS);
loadSchema(seed); seed.close();
after(() => rmSync(scratch, { recursive: true, force: true }));

const JWT_SECRET = 'synthetic-10622-only-not-a-real-credential'.repeat(2);
const SUPER = 1; const ADMIN = 2; const MEMBER = 3; const SECOND = 4;
const BASE = mount.path as string;
const SRC = 'invented_fields'; const LIST = 'Invented field list 10622'; const BARRED = 'Invented barred list 10622';
const MARK = 'QXMARK10622';
const NOW = new Date('2026-12-20T09:00:00Z');

/** column → [role, destination, class]. Six columns a record: cheque, size and stage are read, name and notes are text, email is withheld. */
const COLUMNS: Record<string, [string | null, string, string]> = {
  name: ['name', 'directory:name', 'fact'], cheque: ['money', 'fact:initial_cheque', 'fact'], size: ['money', 'directory:fund_size', 'fact'],
  stage: [null, 'fact:investment_stage', 'fact'], notes: [null, 'none', 'prose'], email: [null, 'none', 'contact'],
};
type Rec = Record<string, unknown> & { id: string };
const rec = (id: string, cells: Record<string, unknown> = {}): Rec => ({ id, name: `Invented ${id} ${MARK}`, cheque: 'EUR 500k', size: 'EUR 20m', stage: 'Seed, Series A', notes: `prose ${MARK}`, ...cells });
const inputOf = (r: Rec, tag: string): SourceRecordInput => ({ source_key: SRC, provider_record_id: r.id, stated_row_hash: `h-${r.id}${tag}`,
  captured_at: '2026-12-01T08:00:00Z', cells: Object.entries(r).filter(([k]) => k !== 'id') as any });

let n = 0;
type F = Awaited<ReturnType<typeof fixture>>;
async function stage(f: { DB: any; env: any }, rows: Rec[], tag = '') {
  const records = rows.map((r) => inputOf(r, tag));
  const columns = Object.keys(COLUMNS);
  const manifest = { sources: [{ source_key: SRC, columns, expected_records: records.length, expected_cells: records.length * columns.length, digest: await membershipDigest(records) }] };
  const columnClasses = { [SRC]: Object.fromEntries(Object.entries(COLUMNS).map(([k, [role, , cls]]) => [k, { class: cls, ...(role ? { role } : {}) }])) };
  const run = await openRun(f.DB, { idempotencyKey: `synthetic-10622-${++n}`, actorUserId: SUPER, payloadSha256: 'a'.repeat(64), hashRecipeId: null,
    manifest: manifest as any, columnClasses: columnClasses as any, now: NOW });
  for (let i = 0; i * 100 < records.length; i++) await writeChunk(f.DB, f.env, { runUid: run.run_uid, chunkIndex: i, records: records.slice(i * 100, i * 100 + 100), now: NOW } as any);
  assert.equal((await sealRun(f.DB, run.run_uid, NOW)).status, 'complete');
  return run.run_uid;
}

async function fixture(rows: Rec[], opts: { store?: boolean } = {}) {
  const file = join(scratch, `case-${++n}.sqlite`);
  copyFileSync(seedPath, file);
  const db = new DatabaseSync(file, SCHEMA_OPTIONS);
  db.exec('PRAGMA foreign_keys = ON');
  const user = db.prepare('INSERT INTO users(id, email, name, role) VALUES (?, ?, ?, ?)');
  user.run(SUPER, 'super@synthetic.invalid', 'Sam Super', 'admin');
  user.run(ADMIN, 'plain@synthetic.invalid', 'Pat Plain', 'admin');
  user.run(MEMBER, 'member@synthetic.invalid', 'Mo Member', 'founder');
  user.run(SECOND, 'second@synthetic.invalid', 'Alex Second', 'admin');
  db.exec(`DELETE FROM super_admins; INSERT INTO super_admins(user_id) VALUES (${SUPER}), (${SECOND})`);
  const jtis: Record<number, string> = { [SUPER]: grantWriteBar(db, SUPER), [SECOND]: grantWriteBar(db, SECOND) };
  const terms = db.prepare(`INSERT INTO research_fund_sources (source_name, title, publisher, published_url, terms_status, terms_quote, evidence_url, evidence, verdict, verdict_reason, reviewed_on)
    VALUES (?, ?, 'Invented publisher', 'https://list.example.org', 'found', 'invented quote', 'https://terms.example.org', 'invented', ?, 'invented review', '2026-12-01')`);
  terms.run(LIST, 'Invented field list', 'cite only'); terms.run(BARRED, 'Invented barred list', 'not allowed');

  const DB = d1Over(db) as any;
  const faults = { sql: [] as string[], binds: [] as unknown[][], beforeBatch: null as null | (() => void), dropBatch: false };
  const prepare = DB.prepare.bind(DB);
  DB.prepare = (sql: string) => {
    faults.sql.push(sql);
    return patchStatement(prepare(sql), (st: any) => { const bind = st.bind.bind(st); st.bind = (...a: unknown[]) => { faults.binds.push(a); return bind(...a); }; });
  };
  const batch = DB.batch.bind(DB);
  DB.batch = async (stmts: any[]) => {
    if (faults.beforeBatch) { const hook = faults.beforeBatch; faults.beforeBatch = null; hook(); }
    if (faults.dropBatch) { faults.dropBatch = false; throw new Error(`network lost ${MARK}`); }
    return batch(stmts);
  };
  const env = { DB, JWT_SECRET, ENVIRONMENT: 'development' } as any;
  const run = await stage({ DB, env }, rows);
  for (const [column, [, destination]] of Object.entries(COLUMNS)) if (destination !== 'none') await setColumn(env, SUPER, { source_key: SRC, column, destination });
  await setPublication(env, SUPER, { source_key: SRC, source_name: LIST }, NOW);
  const app = new Hono<any>();
  for (const x of [router, importsRouter, mappingsRouter, promotionsRouter]) app.route(BASE, x);
  app.onError((err, c) => c.json({ detail: err.message }, (AUTH_ERROR_STATUSES[err.message] || 500) as any));
  const f = { db, DB, env, app, jtis, run, faults };
  if (opts.store !== false) await ok(f as F, 'POST', '/fields/rights', { source_key: SRC, destination: 'store', allowed: true, terms_date: '2026-12-01' });
  return f;
}

const token = (claims: Record<string, unknown>) => new SignJWT(claims).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
type Who = number | null | 'support';
async function call(f: F, who: Who, method: string, path: string, body?: unknown, bar = true) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (who === 'support') headers.Authorization = `Bearer ${await token({ user_id: MEMBER, impersonated_by: SUPER })}`;
  else if (who !== null) headers.Authorization = `Bearer ${await token({ user_id: who, ...(bar && f.jtis[who] ? { jti: f.jtis[who] } : {}) })}`;
  const res = await f.app.request(`${BASE}${path}`, { method, headers, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) }, f.env);
  const text = await res.text();
  let json: any; try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, body: json, text };
}
const revision = (f: F) => Number((f.db.prepare('SELECT revision FROM research_source_field_revisions WHERE source_key = ?').get(SRC) as any)?.revision ?? 0);
/** A call that must succeed, at the current revision unless the body names one. */
async function ok(f: F, method: string, path: string, body?: Record<string, unknown>, who: Who = SUPER) {
  const r = await call(f, who, method, path, body && { revision: revision(f), ...body });
  assert.equal(r.status, 200, `${method} ${path} ${r.text}`);
  return r.body;
}
async function refusedWith(f: F, status: number, code: string, path: string, body: Record<string, unknown>, who: Who = SUPER) {
  const before = stateOf(f);
  const r = await call(f, who, 'POST', path, { revision: revision(f), ...body });
  assert.deepEqual([r.status, r.body.error], [status, code], r.text);
  assert.equal(r.body.message, REFUSAL_SENTENCES[code], `${code} has its own sentence`);
  assert.equal(stateOf(f), before, `${code} writes nothing`);
  return r.body;
}
const list = (f: F, q = '', run = f.run, who: Who = SUPER) => ok(f, 'GET', `/fields?run=${run}${q}`, undefined, who);
async function parseAll(f: F, run = f.run) {
  for (let i = 0; i < 50; i++) if ((await ok(f, 'POST', '/fields/parse', { run_uid: run, source_key: SRC })).remaining_records === 0) return;
  assert.fail('parse did not finish');
}
const idOf = (f: F, id: string, tag = '') => Number((f.db.prepare('SELECT id FROM research_source_records WHERE provider_record_id = ? AND stated_row_hash = ?').get(id, `h-${id}${tag}`) as any).id);
const fieldRow = (f: F, id: string, column: string, tag = '') => f.db.prepare('SELECT * FROM research_source_field_rows WHERE record_id = ? AND column_name = ?').get(idOf(f, id, tag), column) as any;
const one = async (f: F, id: string, column: string, who: Who = SUPER) => (await ok(f, 'POST', '/fields/record', { record_id: idOf(f, id), column }, who)).field;
const decide = (f: F, decision: string, ...fields: Array<[string, string]>) => ok(f, 'POST', '/fields/decide', { source_key: SRC, decision, fields: fields.map(([id, column]) => ({ record_id: idOf(f, id), column })) });
const NEW_TABLES = ['research_source_field_rows', 'research_source_column_rule_versions', 'research_source_rights', 'research_source_restrictions', 'research_source_raw_readers', 'research_source_field_revisions'];
const stateOf = (f: F) => JSON.stringify([...NEW_TABLES, 'research_source_records', 'admin_audit_log'].map((t) => f.db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()));
const audits = (f: F, action: string) => (f.db.prepare('SELECT filters_json FROM admin_audit_log WHERE action = ? ORDER BY id').all(`research_source.${action}`) as any[]).map((r) => JSON.parse(r.filters_json));
const sum = (c: any) => c.accepted + c.held + c.excluded + c.not_reviewed + c.not_parsed + c.removed;

/* ------------------------------------------------------------------ reading a cell */

test('money: a second currency, a sheet error or prose in either bound is held, with no amounts', () => {
  const read = (v: unknown, heading = 'cheque', rule: any = DEFAULT_RULE) => readMoney('initial_cheque', v, heading, rule);
  const cases: Array<[unknown, string]> = [
    ['EUR 1m – USD 3m', 'currency_mismatch'], ['€1m – $3m', 'currency_mismatch'], ['eur 1m - usd 3m', 'currency_mismatch'], ['€1m – USD 3m', 'currency_mismatch'],
    ['#VALUE!', 'error_value'], ['#REF!', 'error_value'], ['#N/A', 'error_value'], ['#DIV/0!', 'error_value'], ['#NAME?', 'error_value'], ['Err:502', 'error_value'], ['#####', 'error_value'],
    ['#REF! – USD 3m', 'error_value'], ['USD 1m – #VALUE!', 'error_value'],
    ['flexible – USD 3m', 'prose_in_bound'], ['USD 1m – flexible', 'prose_in_bound'], ['Typically early, flexible', 'prose_in_bound'], ['TBD', 'prose_in_bound'],
    // "REF" and "VCT" are three capitals beside a number, and no currency.
    ['REF 1m', 'prose_in_bound'], ['1m VCT', 'prose_in_bound'],
    ['250', 'unit_unclear'], [250, 'unit_unclear'], ['EUR 250', 'unit_unclear'], ['EUR 1234,56', 'unit_unclear'], ['5 m bn', 'unit_unclear'],
    ['1m', 'currency_unclear'], ['$500k', 'currency_unclear'], [500000, 'currency_unclear'],
    ['EUR 3m – 1m', 'unreadable_amount'], ['EUR 1m?', 'unreadable_amount'], [true, 'unreadable_amount'], [['EUR 1m'], 'unreadable_amount'],
  ];
  for (const [v, reason] of cases) assert.deepEqual([v, read(v).reason, read(v).value], [v, reason, null]);
  assert.equal(read('USD 1m', 'Cheque EUR').reason, 'currency_mismatch', 'a cell that contradicts its heading');
  assert.equal(read('EUR 1m', 'MIN').reason, null, 'a heading that names no currency contradicts nothing');

  assert.deepEqual([read('EUR 1m – 3m').value, read('EUR 1m – 3m').currency], [{ qualifier: 'range', min_cents: 1e8, max_cents: 3e8, point_cents: null }, 'EUR']);
  assert.equal(read('up to USD 500k').value!.max_cents, 5e7);
  assert.equal((read('EUR 10,000').value as any).point_cents, 1e6, 'written in full from 10,000');
  assert.equal(read('EUR 9,999').reason, 'unit_unclear');
});

test('a written 0 is 0 without a unit or a currency; a blank is missing, never 0', () => {
  for (const v of ['0', 0, '€0', 'EUR 0', '0.00', '0k']) assert.equal((readMoney('initial_cheque', v, 'cheque', DEFAULT_RULE).value as any)?.point_cents, 0, String(v));
  assert.equal((readMoney('initial_cheque', '0 – EUR 3m', 'cheque', DEFAULT_RULE).value as any).min_cents, 0);
  const columns = [{ column_name: 'cheque', class: 'fact', role: 'money', destination: 'fact:initial_cheque' }];
  for (const v of ['', '   ', null, [], ['', null]]) {
    const r = readRecordFields(new Map([['cheque', v]]), columns, new Map(), 'allowed').get('cheque')!;
    assert.deepEqual([r.state, r.value, r.missing], ['not_reviewed', null, 'blank_in_source'], JSON.stringify(v));
  }
  assert.equal(readRecordFields(new Map(), columns, new Map(), 'allowed').get('cheque')!.missing, 'column_absent');
});

test('a column rule fills only what the source leaves out, and never overrides it', () => {
  const read = (v: unknown, currency: string | null, unit: any, heading = 'cheque') => readMoney('initial_cheque', v, heading, { currency, unit });
  assert.deepEqual([(read('250', 'EUR', 'thousand').value as any).point_cents, read('250', 'EUR', 'thousand').currency], [25_000_000, 'EUR']);
  assert.equal((read('250', 'EUR', 'one').value as any).point_cents, 25_000);
  assert.equal((read('250k', 'EUR', 'million').value as any).point_cents, 25_000_000, 'the source\'s own unit stands');
  assert.deepEqual([(read('100k – 3', 'EUR', 'million').value as any).min_cents, (read('100k – 3', 'EUR', 'million').value as any).max_cents], [1e7, 3e8], 'in each bound');
  assert.equal((read('1 – 3', 'EUR', 'million').value as any).max_cents, 3e8);
  assert.deepEqual([read('USD 1m', 'EUR', null).currency, read('USD 1m', 'EUR', null).dependent], ['USD', false]);
  assert.equal(read('$1m', 'EUR', null).reason, 'currency_mismatch');
  assert.equal(read('$1m', 'USD', null).currency, 'USD');
  assert.equal(read('1m', 'USD', null, 'Cheque EUR').reason, 'currency_mismatch');
  assert.equal(read('250', null, 'thousand').reason, 'currency_unclear');
  assert.deepEqual([read('250,000 EUR', null, null).dependent, read('1m', 'USD', null).dependent, read('0', null, null).dependent], [true, true, false]);
});

test('two columns of one record that feed the same fact in different currencies are both held, and only they', () => {
  const col = (column_name: string, destination: string, role: string | null = 'money') => ({ column_name, class: 'fact', role, destination });
  const columns = [col('low', 'fact:initial_cheque'), col('high', 'fact:initial_cheque'), col('size', 'directory:fund_size'), col('stage', 'fact:investment_stage', null)];
  const read = (low: string, high: string) => Object.fromEntries([...readRecordFields(new Map([['low', low], ['high', high], ['size', 'USD 20m'], ['stage', 'Seed']]), columns, new Map(), 'allowed')]
    .map(([k, r]) => [k, r.reason]));
  assert.deepEqual(read('EUR 1m', 'USD 3m'), { low: 'currency_mismatch', high: 'currency_mismatch', size: null, stage: null });
  assert.deepEqual(read('EUR 1m', 'EUR 3m'), { low: null, high: null, size: null, stage: null });
  assert.deepEqual(read('EUR 1m', '#REF!'), { low: null, high: 'error_value', size: null, stage: null });
  assert.deepEqual(read('EUR 1m', 'USD 3'), { low: 'currency_mismatch', high: 'unit_unclear', size: null, stage: null }, 'a held bound still names its currency');
});

/* ------------------------------------------------------------------ gates */

const WRITES: Array<[string, Record<string, unknown>]> = [
  ['/fields/parse', {}], ['/fields/decide', {}], ['/fields/column/apply', {}], ['/fields/recheck', {}], ['/fields/rights', {}], ['/fields/readers', {}], ['/fields/restrict', {}],
];
test('support sessions, non-Super-Admins and a lapsed step-up are refused before the body is read', async () => {
  const f = await fixture([rec('one')]);
  await parseAll(f);
  const before = stateOf(f);
  const reads: Array<[string, string]> = [['GET', '/fields/vocabulary'], ['GET', `/fields?run=${f.run}`], ['GET', `/fields/rights?source=${SRC}`], ['POST', '/fields/record'], ['POST', '/fields/column/preview']];
  const all: Array<[string, string]> = [...reads, ...WRITES.map(([p]): [string, string] => ['POST', p])];
  // Every route the router mounts is on the list.
  assert.deepEqual([...new Set((router as any).routes.map((r: any) => `${r.method} ${r.path}`))].sort(), all.map(([m, p]) => `${m} ${p.split('?')[0]}`).sort());
  // The body is not JSON: a route that read it first would answer invalid_json.
  for (const [method, path] of all) for (const who of ['support', ADMIN, MEMBER, null] as Who[]) {
    const r = await call(f, who, method, path, method === 'POST' ? '{not json' : undefined);
    assert.equal(r.status, who === null ? 401 : 403, `${who} ${path} ${r.text}`);
    if (who === 'support') assert.equal(r.body.error, 'support_session_refused');
  }
  for (const [path] of WRITES) {
    const r = await call(f, SUPER, 'POST', path, '{not json', false);
    assert.equal(r.status, 403, `${path} without a step-up`);
  }
  assert.equal(stateOf(f), before);
  assert.equal((await call(f, SUPER, 'POST', '/fields/decide', '{not json')).body.error, 'invalid_json');
  assert.equal((await call(f, SUPER, 'POST', '/fields/decide', JSON.stringify({ x: 'y'.repeat(FIELD_LIMITS.MAX_BODY_BYTES) }))).status, 413);
});

/* ------------------------------------------------------------------ one batch */

const BATCH = [
  rec('mixed', { cheque: 'EUR 1m – USD 3m' }), rec('sheet', { cheque: '#VALUE!' }), rec('prose', { cheque: `flexible ${MARK}` }),
  rec('blank', { cheque: '', size: null }), rec('zero', { cheque: 0 }), rec('plain'),
];
test('a held bound holds that field only; the counts reconcile to every cell, blank and withheld ones included', async () => {
  const f = await fixture(BATCH);
  const fresh = await list(f);
  assert.deepEqual([fresh.counts, fresh.reconciled, fresh.items], [{ input: 36, accepted: 0, held: 0, excluded: 0, not_reviewed: 0, not_parsed: 36, removed: 0 }, true, []]);
  const parsed = await ok(f, 'POST', '/fields/parse', { run_uid: f.run, source_key: SRC });
  assert.deepEqual([parsed.records, parsed.fields, parsed.remaining_records], [6, 36, 0]);

  let page = await list(f);
  assert.deepEqual(page.counts, { input: 36, accepted: 0, held: 3, excluded: 6, not_reviewed: 27, not_parsed: 0, removed: 0 });
  assert.deepEqual([page.held_by_reason, page.excluded_by_reason], [{ currency_mismatch: 1, error_value: 1, prose_in_bound: 1 }, { contact_withheld: 6 }]);
  assert.deepEqual([page.reconciled, page.unaccounted, page.manifest], [true, 0, { cells: 36, not_written: 0 }]);

  for (const id of ['mixed', 'sheet', 'prose']) {
    assert.equal((await one(f, id, 'cheque')).state, 'held');
    await decide(f, 'accept', [id, 'stage'], [id, 'size']);
    assert.deepEqual([(await one(f, id, 'stage')).state, (await one(f, id, 'stage')).value], ['accepted', { terms: ['seed', 'series_a'], unmatched: 0 }]);
  }
  const blank = await one(f, 'blank', 'cheque'); const zero = await one(f, 'zero', 'cheque');
  assert.deepEqual([blank.value, blank.missing_reason, blank.state, blank.raw], [null, 'blank_in_source', 'not_reviewed', '']);
  assert.deepEqual([zero.value.point_cents, zero.missing_reason, zero.raw], [0, null, 0]);
  await decide(f, 'accept', ['blank', 'cheque'], ['zero', 'cheque']);
  assert.deepEqual([(await one(f, 'blank', 'cheque')).value, (await one(f, 'zero', 'cheque')).value.point_cents], [null, 0], 'acceptance changes neither');

  const mixed = await one(f, 'mixed', 'cheque');
  assert.deepEqual([mixed.reason, mixed.value, mixed.currency, mixed.raw], ['currency_mismatch', null, null, 'EUR 1m – USD 3m'], 'the wording is kept, with no amounts');
  assert.deepEqual(mixed.locator, { run_uid: f.run, record_id: idOf(f, 'mixed'), column: 'cheque' });
  assert.deepEqual([mixed.observed_on, mixed.reviewed_at, mixed.unit], ['2026-12-01', null, null]);
  const size = await one(f, 'mixed', 'size');
  assert.deepEqual([size.unit, size.currency, size.value.point_cents, size.reviewed_by_user_id, typeof size.reviewed_at], ['hundredths', 'EUR', 2e9, SUPER, 'string']);

  await decide(f, 'exclude', ['prose', 'cheque']);
  page = await list(f);
  assert.deepEqual(page.counts, { input: 36, accepted: 8, held: 2, excluded: 7, not_reviewed: 19, not_parsed: 0, removed: 0 });
  assert.equal(page.reconciled, true);
  // A field row that goes missing is not hidden by the arithmetic.
  f.db.prepare('DELETE FROM research_source_field_rows WHERE record_id = ? AND column_name = ?').run(idOf(f, 'plain'), 'size');
  page = await list(f);
  assert.deepEqual([page.reconciled, page.unaccounted], [false, 1]);
});

test('filters and pages cover each field once; a stated filter that is not a code is refused', async () => {
  const f = await fixture(Array.from({ length: 30 }, (_, i) => rec(`r${String(i).padStart(2, '0')}`, i % 3 ? {} : { cheque: '#REF!' })));
  const first = await ok(f, 'POST', '/fields/parse', { run_uid: f.run, source_key: SRC });
  assert.deepEqual([first.records, first.remaining_records], [FIELD_LIMITS.PARSE_RECORDS, 5], 'a bounded page');
  assert.deepEqual([(await list(f)).counts.not_parsed, (await list(f)).reconciled], [30, true]);
  await parseAll(f);
  const a = await list(f); const b = await list(f, `&offset=${a.next_offset}`);
  assert.deepEqual([a.items.length, a.next_offset, b.items.length, b.next_offset], [100, 100, 80, null]);
  assert.equal(new Set([...a.items, ...b.items].map((i: any) => `${i.record_id}/${i.column}`)).size, 180);
  const held = await list(f, `&source=${SRC}&state=held&reason=error_value&column=cheque`);
  assert.deepEqual([held.items.length, new Set(held.items.map((i: any) => i.column)).size, held.counts.input], [10, 1, 180]);
  for (const q of ['state=open', 'reason=Nope', 'column=nope', 'offset=-1']) assert.equal((await call(f, SUPER, 'GET', `/fields?run=${f.run}&${q}`)).body.error, 'filter_invalid', q);
  assert.equal((await call(f, SUPER, 'GET', `/fields?run=${crypto.randomUUID()}`)).body.error, 'run_not_found');
  assert.equal((await call(f, SUPER, 'GET', '/fields')).body.error, 'run_required');
  assert.equal((await call(f, SUPER, 'GET', `/fields?run=${f.run}&source=other`)).body.error, 'unknown_source');
  assert.ok(f.faults.binds.every((x) => x.length <= 100), 'no statement binds more than D1 allows');
});

test('every read and write reaches its rows through keys', async () => {
  const f = await fixture([rec('one')]);
  for (const name of ['counts', 'list', 'one', 'versions', 'bodies', 'unparsed', 'unparsedCount', 'due', 'dueCount', 'named', 'columnFields', 'columnExcluded', 'accept', 'exclude', 'reopen', 'columnDue', 'columnReset', 'storeOff', 'storeOn'] as const) {
    const plan = (f.db.prepare(`EXPLAIN QUERY PLAN ${SQL[name]}`).all() as any[]).map((r) => r.detail as string);
    assert.deepEqual(plan.filter((d) => /^SCAN (?!json_each|je|CONSTANT|LIST|SUBQUERY)/.test(d)), [], `${name}: ${plan.join(' | ')}`);
  }
});

/* ------------------------------------------------------------------ identity and versions */

test('the same import again adds nothing; an amended source adds a dated version its earlier acceptance does not reach', async () => {
  const f = await fixture([rec('one'), rec('two')]);
  await parseAll(f);
  await decide(f, 'accept', ['one', 'cheque'], ['one', 'stage'], ['two', 'cheque']);
  const rows = () => JSON.stringify(f.db.prepare('SELECT * FROM research_source_field_rows ORDER BY rowid').all());
  const before = rows();

  const again = await stage(f, [rec('one'), rec('two')]);
  const nothing = await ok(f, 'POST', '/fields/parse', { run_uid: again, source_key: SRC });
  assert.deepEqual([nothing.records, nothing.fields, nothing.revision, rows()], [0, 0, revision(f), before]);
  assert.deepEqual((await list(f, '', again)).counts, (await list(f)).counts, 'the second run reads the same fields');

  const amended = await stage(f, [rec('one', { cheque: 'EUR 900k' }), rec('two')], '-v2');
  assert.equal(fieldRow(f, 'one', 'cheque').state, 'accepted', 'the earlier version keeps its own state');
  await refusedWith(f, 409, 'field_superseded', '/fields/decide', { source_key: SRC, decision: 'exclude', fields: [{ record_id: idOf(f, 'one'), column: 'cheque' }] });
  await parseAll(f, amended);
  const read = await ok(f, 'POST', '/fields/record', { record_id: idOf(f, 'one', '-v2'), column: 'cheque' });
  assert.deepEqual([read.field.state, read.field.reviewed_at, read.field.value.point_cents, read.field.current], ['not_reviewed', null, 9e7, true]);
  assert.deepEqual(read.versions.map((v: any) => [v.record_id, v.state, v.value.point_cents, v.current, v.observed_on]),
    [[idOf(f, 'one', '-v2'), 'not_reviewed', 9e7, true, '2026-12-01'], [idOf(f, 'one'), 'accepted', 5e7, false, '2026-12-01']]);
  assert.equal((await list(f, '&column=cheque')).items[0].current, false, 'the first run shows its version as replaced');
});

/* ------------------------------------------------------------------ decisions */

test('decisions are all or none, held fields cannot be accepted, and a stale revision writes nothing', async () => {
  const f = await fixture([rec('one', { cheque: 'EUR 1m – USD 3m' }), rec('two')]);
  await parseAll(f);
  const at = (id: string, column: string) => ({ record_id: idOf(f, id), column });
  const body = (decision: string, ...fields: unknown[]) => ({ source_key: SRC, decision, fields });
  const held = await refusedWith(f, 422, 'field_held_needs_column', '/fields/decide', body('accept', at('two', 'cheque'), at('one', 'cheque')));
  assert.deepEqual(held.names, { record_id: idOf(f, 'one'), column: 'cheque', reason: 'currency_mismatch' });
  await refusedWith(f, 422, 'right_not_granted', '/fields/decide', body('accept', at('one', 'email')));
  await refusedWith(f, 422, 'field_not_excluded', '/fields/decide', body('reopen', at('two', 'cheque')));
  await refusedWith(f, 404, 'unknown_field', '/fields/decide', body('accept', at('two', 'cheque'), at('two', 'nope')));
  await refusedWith(f, 400, 'duplicate_field', '/fields/decide', body('accept', at('two', 'cheque'), at('two', 'cheque')));
  await refusedWith(f, 413, 'too_many_fields', '/fields/decide', body('accept', ...Array.from({ length: 101 }, (_, i) => ({ record_id: i + 1, column: 'cheque' }))));
  await refusedWith(f, 400, 'decision_invalid', '/fields/decide', body('approve', at('two', 'cheque')));
  await refusedWith(f, 400, 'revision_required', '/fields/decide', { ...body('accept', at('two', 'cheque')), revision: null });

  const stale = revision(f);
  await decide(f, 'accept', ['two', 'stage']);
  for (const [path, extra] of [['/fields/decide', body('accept', at('two', 'cheque'))], ['/fields/parse', { run_uid: f.run, source_key: SRC }], ['/fields/recheck', { run_uid: f.run, source_key: SRC }],
    ['/fields/column/apply', { source_key: SRC, column: 'cheque', rule: { currency: 'EUR' }, preview_digest: 'a'.repeat(64) }], ['/fields/rights', { source_key: SRC, destination: 'export', allowed: false }],
    ['/fields/readers', { source_key: SRC, action: 'grant', reader_id: SECOND }], ['/fields/restrict', { source_key: SRC }]] as Array<[string, Record<string, unknown>]>) {
    const r = await refusedWith(f, 409, 'field_revision_stale', path, { ...extra, revision: stale });
    assert.equal(r.names.revision, stale + 1);
  }
  // Another write lands between this one's checks and its batch: the fence refuses the whole batch.
  f.faults.beforeBatch = () => { f.db.prepare('UPDATE research_source_field_revisions SET revision = revision + 1').run(); };
  const raced = await call(f, SUPER, 'POST', '/fields/decide', { ...body('accept', at('two', 'cheque')), revision: revision(f) });
  assert.deepEqual([raced.status, raced.body.error, fieldRow(f, 'two', 'cheque').state], [409, 'field_revision_stale', 'not_reviewed']);

  // The same decision again changes nothing; a failure with no answer never claims nothing was written.
  await decide(f, 'accept', ['two', 'cheque']);
  const again = await decide(f, 'accept', ['two', 'cheque']);
  assert.deepEqual([again.changed, again.unchanged, again.revision], [0, 1, revision(f)]);
  f.faults.dropBatch = true;
  const lost = await call(f, SUPER, 'POST', '/fields/decide', { ...body('exclude', at('two', 'cheque')), revision: revision(f) });
  assert.deepEqual([lost.status, lost.body.error, lost.text.includes(MARK)], [503, 'outcome_unknown', false]);

  await decide(f, 'exclude', ['two', 'cheque']);
  assert.deepEqual([fieldRow(f, 'two', 'cheque').value_json, fieldRow(f, 'two', 'cheque').currency], [null, null], 'an excluded field keeps no reading');
  await refusedWith(f, 422, 'field_excluded', '/fields/decide', body('accept', at('two', 'cheque')));
  await decide(f, 'reopen', ['two', 'cheque']);
  await ok(f, 'POST', '/fields/recheck', { run_uid: f.run, source_key: SRC });
  assert.deepEqual([(await one(f, 'two', 'cheque')).state, (await one(f, 'two', 'cheque')).value.point_cents], ['not_reviewed', 5e7]);
});

/* ------------------------------------------------------------------ correcting a column */

test('a preview writes nothing; the apply needs its digest, adds a version, and a recheck reads held fields only', async () => {
  const f = await fixture([rec('bare', { cheque: '250' }), rec('mixed', { cheque: 'EUR 1m – USD 3m' }), rec('plain'), rec('whole', { cheque: 'EUR 500,000' })]);
  await parseAll(f);
  await decide(f, 'accept', ['plain', 'cheque'], ['whole', 'cheque'], ['bare', 'stage']);
  const ask = { source_key: SRC, column: 'cheque', rule: { currency: 'EUR', unit: 'thousand' } };
  const before = stateOf(f);
  const p = await ok(f, 'POST', '/fields/column/preview', ask);
  assert.equal(stateOf(f), before, 'nothing written, the audit log included');
  assert.deepEqual([p.writes, p.current, p.proposed.version], ['none', { version: 1, rule: { currency: null, unit: null } }, 2]);
  assert.deepEqual([p.before, p.after], [{ not_reviewed: 0, accepted: 2, held: 2, excluded: 0 }, { not_reviewed: 2, accepted: 1, held: 1, excluded: 0 }]);
  assert.deepEqual(p.changes, { released: 1, still_held: 1, newly_held: 0, needs_review_again: 1 });
  assert.deepEqual(p.sample.map((s: any) => [s.record_id, s.from, s.to, s.to_reason, s.value?.point_cents ?? null]),
    [[idOf(f, 'bare'), 'held', 'not_reviewed', null, 25_000_000], [idOf(f, 'mixed'), 'held', 'held', 'currency_mismatch', null], [idOf(f, 'whole'), 'accepted', 'not_reviewed', null, 5e10]]);

  await refusedWith(f, 400, 'preview_digest_required', '/fields/column/apply', ask);
  await refusedWith(f, 409, 'preview_stale', '/fields/column/apply', { ...ask, rule: { currency: 'USD', unit: 'thousand' }, preview_digest: p.preview_digest });
  await refusedWith(f, 422, 'column_not_money', '/fields/column/preview', { ...ask, column: 'stage' });
  await refusedWith(f, 422, 'rule_unchanged', '/fields/column/preview', { ...ask, rule: {} });
  for (const rule of [{ currency: 'ABC' }, { unit: 'billion' }, { heading: 'x' }, null]) await refusedWith(f, 400, 'rule_invalid', '/fields/column/preview', { ...ask, rule });
  // A decision after the preview makes it stale even when the caller names the new revision.
  await decide(f, 'accept', ['mixed', 'stage']);
  await refusedWith(f, 409, 'preview_stale', '/fields/column/apply', { ...ask, preview_digest: p.preview_digest });

  const fresh = await ok(f, 'POST', '/fields/column/preview', ask);
  const applied = await ok(f, 'POST', '/fields/column/apply', { ...ask, preview_digest: fresh.preview_digest });
  assert.deepEqual([applied.version, applied.recheck_needed], [2, true]);
  assert.deepEqual([fieldRow(f, 'plain', 'cheque').state, fieldRow(f, 'whole', 'cheque').state, fieldRow(f, 'whole', 'cheque').value_json], ['accepted', 'held', null],
    'an acceptance that rested on the missing unit does not survive the rule');
  assert.throws(() => f.db.prepare("UPDATE research_source_column_rule_versions SET currency = 'USD'").run(), /append-only/);
  assert.throws(() => f.db.prepare('DELETE FROM research_source_column_rule_versions').run(), /append-only/);

  const accepted = JSON.stringify(fieldRow(f, 'plain', 'cheque'));
  const done = await ok(f, 'POST', '/fields/recheck', { run_uid: f.run, source_key: SRC });
  assert.deepEqual([done.rechecked, done.released, done.still_held, done.remaining], [3, 2, 1, 0]);
  const bare = await one(f, 'bare', 'cheque');
  assert.deepEqual([bare.state, bare.value.point_cents, bare.currency, bare.rule_version], ['not_reviewed', 25_000_000, 'EUR', 2], 'released for review, not accepted');
  assert.equal(JSON.stringify(fieldRow(f, 'plain', 'cheque')), accepted);
  const none = await ok(f, 'POST', '/fields/recheck', { run_uid: f.run, source_key: SRC });
  assert.deepEqual([none.rechecked, none.revision], [0, done.revision], 'nothing due reads and writes nothing');
  const cheque = (await ok(f, 'GET', `/fields/rights?source=${SRC}`)).columns.find((c: any) => c.column === 'cheque');
  assert.deepEqual([cheque.version, cheque.rule, cheque.history.length, cheque.history[0].set_by_user_id], [2, { currency: 'EUR', unit: 'thousand' }, 1, SUPER]);
});

test('a recheck stopped part way continues with the fields not yet read, and writes no other', async () => {
  const f = await fixture([...Array.from({ length: 130 }, (_, i) => rec(`h${String(i).padStart(3, '0')}`, { cheque: i % 2 ? '250' : '#REF!' })), rec('plain')]);
  await parseAll(f);
  await decide(f, 'accept', ['plain', 'cheque']); await decide(f, 'exclude', ['plain', 'size']);
  const ask = { source_key: SRC, column: 'cheque', rule: { currency: 'EUR', unit: 'thousand' } };
  const p = await ok(f, 'POST', '/fields/column/preview', ask);
  await ok(f, 'POST', '/fields/column/apply', { ...ask, preview_digest: p.preview_digest });
  const others = () => JSON.stringify(f.db.prepare("SELECT * FROM research_source_field_rows WHERE column_name <> 'cheque' OR state IN ('accepted', 'excluded') ORDER BY rowid").all().filter((r: any) => r.state !== 'not_reviewed' || r.column_name !== 'cheque'));
  const before = others();
  const go = () => ok(f, 'POST', '/fields/recheck', { run_uid: f.run, source_key: SRC });
  const first = await go();
  assert.deepEqual([first.rechecked, first.remaining], [100, 30]);
  // The next page is lost before it is written: nothing of it is kept, and the page is still due.
  f.faults.dropBatch = true;
  assert.equal((await call(f, SUPER, 'POST', '/fields/recheck', { run_uid: f.run, source_key: SRC, revision: revision(f) })).body.error, 'outcome_unknown');
  const second = await go();
  assert.deepEqual([second.rechecked, second.remaining, first.released + second.released, first.still_held + second.still_held], [30, 0, 65, 65]);
  assert.equal(others(), before);
});

test('changing what a column feeds holds its readings until they are read again', async () => {
  const f = await fixture([rec('one', { notes: 'EUR 1m' })]);
  await parseAll(f);
  await decide(f, 'accept', ['one', 'notes'], ['one', 'cheque'], ['one', 'stage']);
  const was = revision(f);
  await setColumn(f.env, SUPER, { source_key: SRC, column: 'notes', role: null, destination: 'none' });
  assert.deepEqual([revision(f), fieldRow(f, 'one', 'notes').state], [was, 'accepted'], 'no change, nothing held');
  await setColumn(f.env, SUPER, { source_key: SRC, column: 'notes', destination: 'fact:initial_cheque' });
  assert.deepEqual(['notes', 'cheque', 'stage'].map((c) => [fieldRow(f, 'one', c).state, fieldRow(f, 'one', c).reason_code]),
    [['held', 'awaiting_recheck'], ['held', 'awaiting_recheck'], ['accepted', null]], 'the column, and the one it now shares a fact with');
  assert.equal(revision(f), was + 1);
  await ok(f, 'POST', '/fields/recheck', { run_uid: f.run, source_key: SRC });
  assert.deepEqual([fieldRow(f, 'one', 'notes').kind, (await one(f, 'one', 'notes')).value.point_cents], ['amount', 1e8]);
  await decide(f, 'accept', ['one', 'notes'], ['one', 'cheque']);
  await setColumn(f.env, SUPER, { source_key: SRC, column: 'notes', destination: 'fact:initial_cheque', serve: false });
  assert.deepEqual([fieldRow(f, 'one', 'notes').state, fieldRow(f, 'one', 'cheque').state], ['accepted', 'accepted'], 'the same use again resets neither');
});

/* ------------------------------------------------------------------ rights */

test('the four rights are separate, closed until recorded, and none is inferred', async () => {
  const f = await fixture([rec('one')], { store: false });
  await parseAll(f);
  assert.deepEqual((await list(f)).held_by_reason, { store_right_not_recorded: 5 }, 'no store right: nothing is read');
  assert.equal(fieldRow(f, 'one', 'cheque').value_json, null);
  await refusedWith(f, 422, 'right_not_granted', '/fields/decide', { source_key: SRC, decision: 'accept', fields: [{ record_id: idOf(f, 'one'), column: 'cheque' }] });
  const right = (destination: string, allowed: boolean, terms_date: unknown = '2026-12-01') => ({ source_key: SRC, destination, allowed, terms_date });
  for (const day of [undefined, '2026-02-30', '2999-01-01', 'yesterday']) await refusedWith(f, 400, 'terms_date_required', '/fields/rights', { ...right('store', true), terms_date: day });
  await refusedWith(f, 400, 'destination_invalid', '/fields/rights', right('profile', true));
  await refusedWith(f, 400, 'allowed_invalid', '/fields/rights', { ...right('store', true), allowed: 'yes' });

  assert.equal((await ok(f, 'POST', '/fields/rights', right('store', true))).recheck_needed, true);
  await ok(f, 'POST', '/fields/recheck', { run_uid: f.run, source_key: SRC });
  const rights = async (column = 'cheque') => (await one(f, 'one', column)).rights;
  await ok(f, 'POST', '/fields/rights', right('display', true));
  assert.deepEqual(await rights(), { store: 'yes', display: 'not_reviewed', model_use: 'no', export: 'no' });
  await decide(f, 'accept', ['one', 'cheque'], ['one', 'notes']);
  assert.deepEqual(await rights(), { store: 'yes', display: 'yes', model_use: 'no', export: 'no' }, 'display alone opens neither model use nor export');
  assert.equal((await rights('notes')).display, 'no', 'the verdict allows facts to be cited, not prose to be shown');
  assert.deepEqual(await rights('email'), { store: 'no', display: 'no', model_use: 'no', export: 'no' });
  await ok(f, 'POST', '/fields/rights', right('model_use', true));
  assert.deepEqual(await rights(), { store: 'yes', display: 'yes', model_use: 'yes', export: 'no' });
  await ok(f, 'POST', '/fields/rights', right('model_use', false));
  assert.equal((await rights()).model_use, 'no');

  const shown = (await ok(f, 'GET', `/fields/rights?source=${SRC}`)).rights;
  assert.deepEqual([shown.export.recorded, shown.export.closed_by, shown.model_use.recorded, shown.model_use.closed_by, shown.display.effective, shown.display.closed_by_for_prose],
    [false, 'right_not_recorded', true, 'right_not_allowed', true, 'verdict_not_allowed']);

  // Store off removes the readings; on again, they wait for a recheck and a new review.
  await ok(f, 'POST', '/fields/rights', right('store', false));
  assert.deepEqual([(await list(f)).excluded_by_reason, (await list(f)).reconciled], [{ contact_withheld: 1, store_not_allowed: 5 }, true]);
  assert.equal(Number((f.db.prepare('SELECT COUNT(*) AS n FROM research_source_field_rows WHERE value_json IS NOT NULL OR currency IS NOT NULL').get() as any).n), 0);
  await ok(f, 'POST', '/fields/rights', right('store', true));
  await ok(f, 'POST', '/fields/recheck', { run_uid: f.run, source_key: SRC });
  assert.deepEqual([fieldRow(f, 'one', 'cheque').state, fieldRow(f, 'one', 'email').reason_code], ['not_reviewed', 'contact_withheld']);

  // Leaving the list closes display even though its right stays recorded.
  await decide(f, 'accept', ['one', 'cheque']);
  await setPublication(f.env, SUPER, { source_key: SRC, source_name: null }, NOW);
  assert.equal((await rights()).display, 'no');
  await refusedWith(f, 422, 'right_not_in_terms', '/fields/rights', right('display', true));
});

/* ------------------------------------------------------------------ raw values */

test('a restricted source: no raw value from any read, refusal, preview or audit row without a grant by someone else', async () => {
  const f = await fixture([rec('one', { cheque: `flexible ${MARK}` }), rec('two', { cheque: '250' })]);
  await parseAll(f);
  f.db.prepare("INSERT INTO research_source_flags (record_id, column_name, flag_code, detail, rule_version) VALUES (?, 'notes', 'supplied_note', ?, 'v')").run(idOf(f, 'one'), `detail ${MARK}`);
  assert.equal((await one(f, 'one', 'cheque')).raw, `flexible ${MARK}`, 'an unrestricted source stays readable by every Super Admin (#7739 Q2 A)');
  assert.equal((await ok(f, 'POST', '/fields/restrict', { source_key: SRC })).restricted, true);
  assert.equal((await ok(f, 'POST', '/fields/restrict', { source_key: SRC })).changed, false);

  const ids = { source_key: SRC, provider_record_id: 'one' };
  const reads: Array<[string, string, Record<string, unknown>?]> = [
    ['GET', `/fields?run=${f.run}`], ['GET', `/fields?run=${f.run}&state=held`], ['POST', '/fields/record', { record_id: idOf(f, 'one'), column: 'cheque' }], ['POST', '/fields/record', { record_id: idOf(f, 'one'), column: 'name' }],
    ['GET', `/fields/rights?source=${SRC}`], ['POST', '/fields/column/preview', { source_key: SRC, column: 'cheque', rule: { currency: 'EUR', unit: 'thousand' } }],
    ['POST', '/fields/decide', { source_key: SRC, decision: 'accept', fields: [{ record_id: idOf(f, 'one'), column: 'cheque' }] }],
    ['GET', '/mappings'], ['GET', '/mappings/report'], ['POST', '/mappings/record', ids], ['POST', '/mappings/decide', { ...ids, kind: 'manager', decision: 'create' }],
    ['GET', `/promotions/preview?source=${SRC}`], ['GET', '/runs'], ['GET', `/runs/${f.run}`],
  ];
  const seen = async (who: number) => {
    f.faults.sql = [];
    const out: string[] = [];
    for (const [method, path, body] of reads) {
      const r = await call(f, who, method, path, body && { revision: revision(f), ...body });
      assert.ok(r.status < 500, `${path} ${r.text}`);
      if (r.text.includes(MARK)) out.push(`${method} ${path}`);
    }
    return out;
  };
  const audited = () => (f.db.prepare('SELECT filters_json FROM admin_audit_log').all() as any[]).some((r) => String(r.filters_json).includes(MARK));
  for (const who of [SUPER, SECOND]) assert.deepEqual(await seen(who), [], `user ${who}`);
  const field = await one(f, 'one', 'name');
  assert.deepEqual([field.raw_withheld, 'raw' in field, field.value], ['no_source_rights', false, null]);
  f.faults.sql = [];
  const mapped = await ok(f, 'POST', '/mappings/record', ids);
  assert.deepEqual([mapped.cells, mapped.raw_withheld, mapped.record.label, mapped.record.label_withheld], [null, 'no_source_rights', null, 'no_source_rights']);
  assert.equal(f.faults.sql.some((q) => /SELECT body_json FROM/.test(q)), false, 'the body is not read');
  await one(f, 'one', 'cheque');
  assert.equal(f.faults.sql.includes(SQL.bodies), false, 'nor here');

  await refusedWith(f, 403, 'self_grant_refused', '/fields/readers', { source_key: SRC, action: 'grant', reader_id: SUPER });
  assert.throws(() => f.db.prepare("INSERT INTO research_source_raw_readers (source_key, user_id, granted_by_user_id, granted_at) VALUES ('x', 1, 1, 't')").run(), /CHECK/);
  await refusedWith(f, 422, 'reader_not_super_admin', '/fields/readers', { source_key: SRC, action: 'grant', reader_id: ADMIN });
  assert.deepEqual((await ok(f, 'GET', `/fields/rights?source=${SRC}`)).grantable, [{ user_id: SECOND, name: 'Alex Second' }]);
  await ok(f, 'POST', '/fields/readers', { source_key: SRC, action: 'grant', reader_id: SECOND });
  assert.equal((await ok(f, 'POST', '/fields/readers', { source_key: SRC, action: 'grant', reader_id: SECOND })).changed, false);

  assert.deepEqual(await seen(SUPER), [], 'granting does not let the granter read');
  assert.deepEqual((await seen(SECOND)).sort(), ['GET /mappings', `GET /fields?run=${f.run}`, `GET /fields?run=${f.run}&state=held`, 'POST /fields/record', 'POST /fields/record', 'POST /mappings/decide', 'POST /mappings/record'].sort());
  const reader = await ok(f, 'GET', `/fields/rights?source=${SRC}`, undefined, SECOND);
  assert.deepEqual([reader.you_may_read_raw, reader.readers.map((r: any) => [r.user_id, r.granted_by_user_id])], [true, [[SECOND, SUPER]]]);
  assert.equal(audited(), false);
  const before = audits(f, 'fields_read').length;
  await one(f, 'one', 'name', SECOND); await one(f, 'one', 'name');
  assert.deepEqual(audits(f, 'fields_read').slice(before), [{ source: SRC, record_id: idOf(f, 'one'), column: 'name', fields: 1 }], 'one audit row for the read that returned a value');

  await ok(f, 'POST', '/fields/readers', { source_key: SRC, action: 'revoke', reader_id: SECOND });
  assert.deepEqual(await seen(SECOND), []);
});

/* ------------------------------------------------------------------ removal and withdrawal */

test('removing a record or a source leaves no field row; the counts still reconcile and the audit holds ids and counts', async () => {
  const f = await fixture([rec('one'), rec('two')]);
  await parseAll(f);
  await decide(f, 'accept', ['one', 'cheque']);
  const gone = idOf(f, 'one');
  const remove = (body: Record<string, unknown>) => call(f, SUPER, 'POST', '/removals', body);
  assert.equal((await remove({ scope: 'record', source_key: SRC, provider_record_id: 'one' })).status, 201);
  assert.equal(Number((f.db.prepare('SELECT COUNT(*) AS n FROM research_source_field_rows WHERE record_id = ?').get(gone) as any).n), 0);
  let page = await list(f);
  assert.deepEqual([page.counts.removed, page.counts.input, page.reconciled], [6, 12, true]);
  assert.equal((await call(f, SUPER, 'POST', '/fields/record', { record_id: gone, column: 'cheque' })).body.error, 'unknown_field');
  assert.equal((await remove({ scope: 'source', source_key: SRC })).status, 201);
  assert.equal(Number((f.db.prepare('SELECT COUNT(*) AS n FROM research_source_field_rows').get() as any).n), 0);
  page = await list(f);
  assert.deepEqual([page.counts.removed, page.reconciled, page.items], [12, true, []]);
  assert.deepEqual((f.db.prepare("SELECT json_extract(filters_json, '$.scope') AS scope FROM admin_audit_log WHERE action = 'research_source_import_removal' ORDER BY id").all() as any[]).map((a) => a.scope), ['record', 'source']);
  assert.equal(JSON.stringify(f.db.prepare('SELECT * FROM admin_audit_log').all()).includes(MARK), false);
});

test('withdrawing a list clears its readings and ends raw access; a new list name does not reopen it', async () => {
  const f = await fixture([rec('one'), rec('two')]);
  await parseAll(f);
  await ok(f, 'POST', '/fields/rights', { source_key: SRC, destination: 'display', allowed: true, terms_date: '2026-12-01' });
  await ok(f, 'POST', '/fields/restrict', { source_key: SRC });
  await ok(f, 'POST', '/fields/readers', { source_key: SRC, action: 'grant', reader_id: SECOND });
  await decide(f, 'accept', ['one', 'cheque']); await decide(f, 'exclude', ['two', 'stage']);
  const seen = revision(f);
  const out = await call(f, SUPER, 'POST', '/promotions/withdraw', { source_key: SRC, reason_code: 'terms_changed' });
  assert.equal(out.status, 200, out.text);
  assert.deepEqual(f.db.prepare('SELECT DISTINCT state, reason_code, value_json, unit, currency, missing_reason, reviewed_at FROM research_source_field_rows WHERE reason_code NOT IN (\'contact_withheld\', \'excluded_by_reviewer\')').all().map((r) => ({ ...r as object })),
    [{ state: 'excluded', reason_code: 'terms_not_allowed', value_json: null, unit: null, currency: null, missing_reason: null, reviewed_at: null }]);
  assert.equal(fieldRow(f, 'two', 'stage').reason_code, 'excluded_by_reviewer');
  assert.equal(revision(f), seen + 1, 'an open view is stale');
  const page = await list(f, '', f.run, SECOND);
  assert.equal(page.reconciled, true);
  for (const i of page.items) assert.deepEqual([i.value, 'raw' in i, Object.values(i.rights)], [null, false, ['no', 'no', 'no', 'no']]);
  await refusedWith(f, 422, 'right_not_in_terms', '/fields/rights', { source_key: SRC, destination: 'store', allowed: true, terms_date: '2026-12-01' });
  await refusedWith(f, 422, 'right_not_in_terms', '/fields/readers', { source_key: SRC, action: 'grant', reader_id: SECOND });

  // Records staged later are excluded unread, and moving to a permitted list does not lift the restriction.
  await parseAll(f, await stage(f, [rec('three')]));
  assert.deepEqual([fieldRow(f, 'three', 'cheque').reason_code, fieldRow(f, 'three', 'cheque').value_json], ['terms_not_allowed', null]);
  f.db.prepare("INSERT INTO research_fund_sources (source_name, title, terms_status, evidence, verdict, verdict_reason, reviewed_on) VALUES ('Invented second list 10622', 't', 'not found', 'invented', 'cite only', 'invented', '2026-12-01')").run();
  await setPublication(f.env, SUPER, { source_key: SRC, source_name: 'Invented second list 10622' }, NOW);
  assert.equal((await one(f, 'one', 'cheque', SECOND)).raw_withheld, 'no_source_rights');
  assert.equal(fieldRow(f, 'one', 'cheque').state, 'excluded');
});

test('a source moved onto a barred list is cleared and stays restricted after it leaves', async () => {
  const f = await fixture([rec('one')]);
  await parseAll(f);
  await decide(f, 'accept', ['one', 'cheque']);
  await setPublication(f.env, SUPER, { source_key: SRC, source_name: BARRED }, NOW);
  assert.deepEqual([fieldRow(f, 'one', 'cheque').reason_code, fieldRow(f, 'one', 'cheque').value_json], ['terms_not_allowed', null]);
  await setPublication(f.env, SUPER, { source_key: SRC, source_name: LIST }, NOW);
  const rights = await ok(f, 'GET', `/fields/rights?source=${SRC}`);
  assert.deepEqual([rights.restricted, rights.restricted_basis, rights.you_may_read_raw], [true, 'terms', false]);
  // A list already barred before this change shipped: leaving it restricts too.
  f.db.exec('DELETE FROM research_source_restrictions');
  f.db.prepare('UPDATE research_source_publication SET source_name = ?').run(BARRED);
  assert.equal((await ok(f, 'GET', `/fields/rights?source=${SRC}`)).you_may_read_raw, false, 'the verdict alone withholds raw values');
  await setPublication(f.env, SUPER, { source_key: SRC, source_name: LIST }, NOW);
  assert.equal((await ok(f, 'GET', `/fields/rights?source=${SRC}`)).restricted, true);
});

test('a contact-shaped cell is held, and the vocabulary lists every reason', async () => {
  const f = await fixture([rec('one', { notes: `write to desk@${MARK.toLowerCase()}.example.org` })]);
  await parseAll(f);
  assert.equal(fieldRow(f, 'one', 'notes').reason_code, 'contact_shaped');
  assert.ok([...HOLD_REASONS, ...EXCLUDED_REASONS].every((r) => r.length <= 40));
  const vocabulary = await ok(f, 'GET', '/fields/vocabulary');
  assert.deepEqual([vocabulary.hold_reasons, vocabulary.excluded_reasons], [[...HOLD_REASONS], [...EXCLUDED_REASONS]]);
});

test('every code this feature sends has its own sentence, and each client method is a mounted route', () => {
  const root = resolve(import.meta.dirname, '../..');
  const service = readFileSync(join(root, 'cloudflare-worker/src/services/researchSourceFields.ts'), 'utf8');
  const codes = [...new Set([...service.matchAll(/new FieldRefusal\(\d+, '([a-z_]+)'/g)].map((m) => m[1]))];
  assert.ok(codes.length > 30);
  assert.deepEqual(codes.filter((c) => !REFUSAL_SENTENCES[c]), []);
  const client = readFileSync(join(root, 'frontend/src/lib/api/researchSourceFields.js'), 'utf8');
  const called = [...client.matchAll(/request\([`'](\/research-source-imports[^`'$?]*)[^)]*?(?:method: '(POST)')?[^)]*\)/g)].map((m) => `${/method: 'POST'/.test(m[0]) ? 'POST' : 'GET'} ${m[1].replace('/research-source-imports', '')}`);
  assert.deepEqual(called.sort(), [...new Set((router as any).routes.map((r: any) => `${r.method} ${r.path}`))].sort());
});
