/**
 * D10208 (#10208) — the source-mapping decision vocabulary and report additions: the Companies-plan reason code, a
 * person's `defer` with an unresolved reason, a per-source decision tally beside the five outcomes, and the count of
 * standing links that rest on a shared website alone. Same invented package and route harness as
 * research_source_mapping_7746.test.ts (copied, so neither file reaches into the other).
 *
 * Invented records only, on reserved example domains. No production data, no network.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/research_source_mapping_10208.test.ts
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import router, { mount, REFUSAL_SENTENCES } from '../src/routes/research_source_mappings.ts';
import importRouter, { mount as importMount } from '../src/routes/research_source_imports.ts';
import {
  DECISIONS, REASON_CODES, REASON_DECISIONS, UNRESOLVED_REASON_CODES, markPromoted,
} from '../src/services/researchSourceMapping.ts';
import { membershipDigest, openRun, sealRun, writeChunk, type SourceRecordInput } from '../src/services/researchSourceRecords.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over, patchStatement } from './_d1_sqlite.mjs';
import { grantWriteBar } from './_write_bar_session.mjs';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';

const scratch = mkdtempSync(join(tmpdir(), 'research-source-mapping-10208-'));
const seedPath = join(scratch, 'schema.sqlite');
const seed = new DatabaseSync(seedPath, SCHEMA_OPTIONS);
loadSchema(seed); seed.close();
after(() => rmSync(scratch, { recursive: true, force: true }));

const JWT_SECRET = 'synthetic-10208-only-not-a-real-credential'.repeat(2);
const SUPER = 1; const ADMIN = 2; const MEMBER = 3;
const BASE = '/api/research-source-imports';
const MARK = 'QXMARK7746';
const NOTE = `checked by phone ${MARK}`;
const NOW = new Date('2026-11-27T10:40:00Z');
const CATALOGUE_TABLES = ['research_fund_directory', 'research_fund_directory_uid_moves', 'research_fund_sources',
  'research_fund_directory_reports', 'research_company_directory'];

/* ----------------------------------------------------------- invented package: two sources, roles name and website */

type Row = { id: string; name: string; web: string | null };
const SOURCES = {
  invented_list_a: { columns: ['name', 'website', 'notes', 'email'], name: 'name', web: 'website' },
  invented_list_b: { columns: ['title', 'site', 'summary'], name: 'title', web: 'site' },
} as const;
const A: Row[] = [
  { id: 'a-shared', name: 'Example Shared One', web: 'https://shared.example.org/a' },
  { id: 'a-gamma', name: 'Example Gamma Partners', web: 'https://gamma.example.org' },
  { id: 'a-delta-m', name: 'Example Delta Ventures', web: 'https://delta.example.org' },
  { id: 'a-delta-v', name: 'Example Delta Ventures II', web: 'https://fund2.delta-ventures.example.org/about' },
  { id: 'a-co', name: 'Example Widget Co', web: 'https://widget.example.com' },
  { id: 'a-round', name: 'Example Widget Seed Round', web: null },
  { id: 'a-person', name: 'Example Person', web: null },
  { id: 'a-old', name: 'Example Old Capital', web: 'https://old.example.org' },
  { id: 'a-lone', name: 'Example Lone Fund', web: 'https://lone.example.org' },
  { id: 'a-eps', name: 'Example Epsilon Labs', web: 'https://epsilon.example.org' },
];
const B: Row[] = [
  { id: 'b-shared', name: 'Example Shared Two', web: 'http://www.shared.example.org/b' },
  { id: 'b-gamma', name: 'Example Gamma Partners', web: 'https://gamma-partners.example.net' },
  { id: 'b-plat', name: 'Example Platform Fund', web: 'https://www.linkedin.com/company/example-platform' },
  { id: 'b-zeta', name: 'Example Zeta Seed', web: 'https://zeta.example.net' },
];

function recordOf(source: keyof typeof SOURCES, r: Row): SourceRecordInput {
  const s = SOURCES[source];
  const cells: Array<[string, any]> = [[s.name, r.name], [s.web, r.web ?? '']];
  cells.push([s.columns[2], `Long prose about ${r.id} ${MARK}`]);
  if (source === 'invented_list_a') cells.push(['email', `desk-${r.id}-${MARK}@example.com`]);
  return { source_key: source, provider_record_id: r.id, stated_row_hash: `h-${r.id}`, captured_at: '2026-11-20', cells };
}
const classes = {
  invented_list_a: { name: { class: 'fact', role: 'name' }, website: { class: 'fact', role: 'website' }, notes: { class: 'prose' }, email: { class: 'contact' } },
  invented_list_b: { title: { class: 'fact', role: 'name' }, site: { class: 'fact', role: 'website' }, summary: { class: 'prose' } },
};

let n = 0;
async function fixture(env: Record<string, unknown> = {}) {
  const file = join(scratch, `case-${++n}.sqlite`);
  copyFileSync(seedPath, file);
  const db = new DatabaseSync(file, SCHEMA_OPTIONS);
  db.exec('PRAGMA foreign_keys = ON');
  const user = db.prepare('INSERT INTO users(id, email, name, role) VALUES (?, ?, ?, ?)');
  user.run(SUPER, 'super@synthetic.invalid', 'Sam Super', 'admin');
  user.run(ADMIN, 'plain@synthetic.invalid', 'Pat Plain', 'admin');
  user.run(MEMBER, 'member@synthetic.invalid', 'Mo Member', 'founder');
  db.prepare('DELETE FROM super_admins').run();
  db.prepare('INSERT INTO super_admins(user_id) VALUES (?)').run(SUPER);
  const jti = grantWriteBar(db, SUPER);
  // The invented catalogue: a served vehicle, the row a promotion of the gamma record would have written, a retired
  // uid and where it moved, and a row of a list whose terms say 'not allowed'.
  const fund = db.prepare(`INSERT INTO research_fund_directory (uid, name, website, fund_number, source_name, source_url, as_of)
    VALUES (?, ?, ?, ?, ?, 'https://catalogue.example.org/list', '2026-11-20')`);
  fund.run('example-delta-ventures-ii', 'Example Delta Ventures II', 'https://fund2.delta-ventures.example.org', 'II', 'Invented catalogue 7746');
  fund.run('example-gamma-promoted', 'Example Gamma Partners Holdings', 'https://holdings.example.org', null, 'Invented catalogue 7746');
  fund.run('example-new-capital-i', 'Example New Capital I', 'https://new-capital.example.org', 'I', 'Invented catalogue 7746');
  fund.run('example-zeta-seed', 'Example Zeta Seed', 'https://zeta-other.example.org', null, 'Invented catalogue 7746');
  fund.run('example-withheld-fund', 'Example Withheld Fund', 'https://withheld.example.org', null, 'Invented withheld 7746');
  // D7933 (#9432): a list is served only with a review row that permits it, so the invented catalogue has one.
  db.prepare(`INSERT INTO research_fund_sources (source_name, title, terms_status, evidence, verdict, verdict_reason, reviewed_on)
    VALUES ('Invented catalogue 7746', 'Invented catalogue', 'not found', 'invented', 'cite only', 'invented review', '2026-11-20')`).run();
  db.prepare(`INSERT INTO research_fund_sources (source_name, title, terms_status, evidence, verdict, verdict_reason, reviewed_on)
    VALUES ('Invented withheld 7746', 'Invented withheld list', 'not found', 'invented', 'not allowed', 'invented', '2026-11-20')`).run();
  db.prepare(`INSERT INTO research_fund_directory_uid_moves (old_uid, new_uid, moved_on) VALUES ('exampleoldcapital', 'example-new-capital-i', '2026-11-20')`).run();

  const DB = d1Over(db) as any;
  const prepare = DB.prepare.bind(DB);
  DB.prepare = (sql: string) => { return patchStatement(prepare(sql), (st: any) => { st.__sql = sql; }); };
  const batch = DB.batch.bind(DB);
  const faults = { beforeBatch: null as null | (() => void) };
  DB.batch = async (stmts: any[]) => {
    if (faults.beforeBatch) { const hook = faults.beforeBatch; faults.beforeBatch = null; hook(); }
    return batch(stmts);
  };
  // Stage both sources through the store's own functions, sealed Complete.
  const records = [...A.map((r) => recordOf('invented_list_a', r)), ...B.map((r) => recordOf('invented_list_b', r))];
  const manifest = { sources: await Promise.all((Object.keys(SOURCES) as Array<keyof typeof SOURCES>).map(async (k) => {
    const mine = records.filter((r) => r.source_key === k);
    return { source_key: k, columns: [...SOURCES[k].columns], expected_records: mine.length, expected_cells: mine.length * SOURCES[k].columns.length, digest: await membershipDigest(mine) };
  })) };
  const storeEnv = { JWT_SECRET, ENVIRONMENT: 'test' } as any;
  const run = await openRun(DB, { idempotencyKey: `synthetic-10208-${n}`, actorUserId: SUPER, payloadSha256: 'a'.repeat(64), hashRecipeId: null,
    manifest: manifest as any, columnClasses: classes as any, now: NOW });
  await writeChunk(DB, storeEnv, { runUid: run.run_uid, chunkIndex: 0, records, now: NOW } as any);
  const sealed = await sealRun(DB, run.run_uid, NOW);
  assert.equal(sealed.status, 'complete');

  const app = new Hono<any>();
  app.route(mount.path, router);
  app.route(importMount.path, importRouter);
  app.onError((err, c) => c.json({ detail: err.message }, (AUTH_ERROR_STATUSES[err.message] || 500) as any));
  const f = { db, DB, app, faults, jti, responses: [] as string[], env: { DB, JWT_SECRET, ENVIRONMENT: 'development', ...env } as any };
  return f;
}
type F = Awaited<ReturnType<typeof fixture>>;

async function token(claims: Record<string, unknown>) {
  return new SignJWT(claims).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
}
type Who = number | null | 'support';
async function call(f: F, who: Who, method: string, path: string, body?: unknown, opts: { bar?: boolean; raw?: string } = {}) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (who === 'support') headers.Authorization = `Bearer ${await token({ user_id: MEMBER, impersonated_by: SUPER })}`;
  else if (who !== null) headers.Authorization = `Bearer ${await token({ user_id: who, ...(opts.bar !== false && who === SUPER ? { jti: f.jti } : {}) })}`;
  const payload = opts.raw ?? (body === undefined ? undefined : JSON.stringify(body));
  const res = await f.app.request(`${BASE}${path}`, { method, headers, ...(payload === undefined ? {} : { body: payload }) }, f.env);
  const text = await res.text();
  f.responses.push(text);
  let json: any; try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, body: json };
}
const su = (f: F, method: string, path: string, body?: unknown, opts: { bar?: boolean } = {}) => call(f, SUPER, method, path, body, opts);

const ref = (source: string, id: string) => ({ source_key: source, provider_record_id: id });
const LA = 'invented_list_a'; const LB = 'invented_list_b';
const decide = (f: F, d: Record<string, unknown>) => su(f, 'POST', '/mappings/decide', d);
const create = (f: F, source: string, id: string, kind = 'manager') => decide(f, { ...ref(source, id), kind, decision: 'create' });
const linkTo = (f: F, source: string, id: string, target: Record<string, unknown>, ground: string, kind = 'manager', extra: Record<string, unknown> = {}) =>
  decide(f, { ...ref(source, id), kind, decision: 'link', target, ground, ...extra });
const staged = (source: string, id: string) => ({ type: 'staged_record', source_key: source, id });
const catalogue = (uid: string) => ({ type: 'catalogue_fund', id: uid });

const count = (f: F, t: string) => Number((f.db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as any).n);
const mappingState = (f: F) => JSON.stringify(['research_source_record_links', 'research_source_link_history'].map((t) => f.db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()));
const catalogueState = (f: F) => JSON.stringify(CATALOGUE_TABLES.map((t) => { try { return f.db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all(); } catch { return null; } }));
async function rowOf(f: F, source: string, id: string) {
  const list = await su(f, 'GET', `/mappings?source=${source}`);
  assert.equal(list.status, 200, JSON.stringify(list.body));
  return list.body.records.find((r: any) => r.provider_record_id === id);
}

/* ----------------------------------------------------------- D10208 helpers */

const retain = (f: F, source: string, id: string, kind: string, reason: string) => decide(f, { ...ref(source, id), kind, decision: 'retain_private', reason });
const defer = (f: F, source: string, id: string, reason: unknown, kind = 'manager') => decide(f, { ...ref(source, id), kind, decision: 'defer', ...(reason === undefined ? {} : { reason }) });
const report = async (f: F) => { const r = await su(f, 'GET', '/mappings/report'); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const sourceOf = (rep: any, key: string) => rep.summary.sources.find((s: any) => s.source_key === key);
const lineOf = (rep: any, source: string, id: string) => rep.lines.find((l: any) => l.source_key === source && l.provider_record_id === id);
const zeroDecisions = { create: 0, link: 0, retain_private: 0, reject: 0, defer: 0, none: 0, by_reason: { retain_private: {}, reject: {}, defer: {} } };
const ok = (r: { status: number; body: any }) => { assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
/** A decision row written past the service, as one written before D10208 would read: no reason on a create. */
const legacyLink = (f: F, source: string, id: string, cols: Record<string, unknown>) => {
  const row = { kind: 'manager', decided_at: '2026-11-20T00:00:00.000Z', revision: 1, ...cols, source_key: source, provider_record_id: id };
  const keys = Object.keys(row);
  f.db.prepare(`INSERT INTO research_source_record_links (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...Object.values(row) as any[]);
};

/**
 * The worked package: every decision on list A, two links on list B, nothing on B's shared and platform records.
 *   A (10): create a-gamma, a-lone · link a-delta-v → served row (name key) · retain a-delta-m (out_of_scope),
 *           a-co and a-round (companies_plan), a-person (about_a_person) · reject a-old (not_an_investor) ·
 *           defer a-eps (candidates_ambiguous), a-shared (only_shared_website_ground)
 *   B (4):  link b-gamma → staged a-gamma (name key), b-zeta → served row (name key) · b-shared, b-plat undecided
 */
async function decideAll(f: F) {
  ok(await create(f, LA, 'a-gamma'));
  ok(await create(f, LA, 'a-lone'));
  ok(await linkTo(f, LA, 'a-delta-v', catalogue('example-delta-ventures-ii'), 'name_key', 'vehicle'));
  ok(await retain(f, LA, 'a-delta-m', 'manager', 'out_of_scope'));
  ok(await retain(f, LA, 'a-co', 'company', 'companies_plan'));
  ok(await retain(f, LA, 'a-round', 'funding_round', 'companies_plan'));
  ok(await retain(f, LA, 'a-person', 'individual', 'about_a_person'));
  ok(await decide(f, { ...ref(LA, 'a-old'), kind: 'manager', decision: 'reject', reason: 'not_an_investor' }));
  ok(await defer(f, LA, 'a-eps', 'candidates_ambiguous'));
  ok(await defer(f, LA, 'a-shared', 'only_shared_website_ground'));
  ok(await linkTo(f, LB, 'b-gamma', staged(LA, 'a-gamma'), 'name_key'));
  ok(await linkTo(f, LB, 'b-zeta', catalogue('example-zeta-seed'), 'name_key'));
}

/* ----------------------------------------------------------- 1. the vocabulary (tasks 04, 06, 07, 09) */

test('1. the Companies-plan code and the unresolved reasons join one list; each code says which decisions it goes with', () => {
  // Mutations checked: companies_plan allowed with reject → the reject below reads 200; `defer` added to the company
  // kind → the company defer reads 200; an old code narrowed to retain_private → its reject reads 400.
  assert.deepEqual([...DECISIONS], ['create', 'link', 'retain_private', 'reject', 'defer']);
  assert.deepEqual([...REASON_CODES].slice(0, 8), ['not_an_investor', 'duplicate_in_source', 'out_of_scope', 'insufficient_evidence',
    'about_a_person', 'closed_or_defunct', 'verified_by_operator', 'other'], 'the codes before D10208 keep their places');
  assert.deepEqual([...REASON_DECISIONS.companies_plan], ['retain_private']);
  for (const code of UNRESOLVED_REASON_CODES) {
    assert.ok((REASON_CODES as readonly string[]).includes(code), `${code} is on the one list`);
    assert.ok(REASON_DECISIONS[code].includes('defer'));
  }
  for (const code of REASON_CODES.slice(0, 7)) {
    assert.deepEqual([...REASON_DECISIONS[code]], ['create', 'link', 'retain_private', 'reject'], `${code} keeps the reach it had`);
  }
  assert.deepEqual([...REASON_DECISIONS.other], [...DECISIONS]);
});

test('2. a Companies-plan retention round-trips through the decision, the list and the report; old codes keep their meaning', async () => {
  const f = await fixture();
  const co = ok(await retain(f, LA, 'a-co', 'company', 'companies_plan'));
  assert.deepEqual([co.record.decision, co.record.reason, co.record.outcome, co.record.unresolved], ['retain_private', 'companies_plan', 'retained_private', null]);
  ok(await retain(f, LA, 'a-round', 'funding_round', 'companies_plan'));
  ok(await retain(f, LA, 'a-person', 'individual', 'about_a_person'));
  ok(await decide(f, { ...ref(LA, 'a-old'), kind: 'manager', decision: 'reject', reason: 'about_a_person' }));
  assert.equal((await rowOf(f, LA, 'a-co')).reason, 'companies_plan');
  assert.equal((await rowOf(f, LA, 'a-person')).reason, 'about_a_person');
  const rep = await report(f);
  assert.equal(lineOf(rep, LA, 'a-round').reason, 'companies_plan');
  const a = sourceOf(rep, LA).decisions;
  assert.deepEqual(a.by_reason.retain_private, { about_a_person: 1, companies_plan: 2 });
  assert.deepEqual(a.by_reason.reject, { about_a_person: 1 }, 'an old code still goes with a reject');
  assert.equal(a.retain_private, 3);
  // The stored row holds the code as sent.
  assert.equal((f.db.prepare(`SELECT reason_code FROM research_source_record_links WHERE provider_record_id = 'a-co'`).get() as any).reason_code, 'companies_plan');
});

test('3. a reason sent with a decision it does not go with is refused as reason_invalid, and nothing is written', async () => {
  const f = await fixture();
  const before = mappingState(f);
  const cases: Array<[Record<string, unknown>, number, string]> = [
    [{ ...ref(LA, 'a-co'), kind: 'company', decision: 'reject', reason: 'companies_plan' }, 400, 'reason_invalid'],
    [{ ...ref(LA, 'a-delta-v'), kind: 'vehicle', decision: 'link', target: catalogue('example-delta-ventures-ii'), ground: 'operator_verified', reason: 'companies_plan' }, 400, 'reason_invalid'],
    [{ ...ref(LA, 'a-eps'), kind: 'manager', decision: 'retain_private', reason: 'candidates_ambiguous' }, 400, 'reason_invalid'],
    [{ ...ref(LA, 'a-eps'), kind: 'manager', decision: 'defer', reason: 'not_an_investor' }, 400, 'reason_invalid'],
    [{ ...ref(LA, 'a-eps'), kind: 'manager', decision: 'defer', reason: 'made_up_reason' }, 400, 'reason_invalid'],
    [{ ...ref(LA, 'a-eps'), kind: 'manager', decision: 'defer' }, 400, 'reason_required'],
    [{ ...ref(LA, 'a-co'), kind: 'company', decision: 'defer', reason: 'candidates_ambiguous' }, 422, 'decision_not_allowed_for_kind'],
    [{ ...ref(LA, 'a-eps'), kind: 'manager', decision: 'defer', reason: 'candidates_ambiguous', target: catalogue('example-zeta-seed'), ground: 'name_key' }, 400, 'target_not_allowed'],
  ];
  for (const [body, status, code] of cases) {
    const r = await decide(f, body);
    assert.deepEqual([r.status, r.body.error], [status, code], JSON.stringify(body));
    assert.equal(r.body.detail, REFUSAL_SENTENCES[code], 'the established refusal sentence');
  }
  assert.equal(mappingState(f), before);
});

/* ----------------------------------------------------------- 2. defer and the unresolved split (tasks 08, 10, 11, 13–17) */

test('4. each unresolved reason is accepted and returned unchanged; the record stays unresolved · no decision', async () => {
  const f = await fixture();
  const ids = ['a-eps', 'a-lone', 'a-shared', 'a-gamma'];
  for (const [i, code] of UNRESOLVED_REASON_CODES.entries()) {
    const out = ok(await defer(f, LA, ids[i], code));
    assert.deepEqual([out.record.decision, out.record.reason, out.record.outcome, out.record.unresolved], ['defer', code, 'unresolved', 'no_decision']);
    const row = await rowOf(f, LA, ids[i]);
    assert.equal(row.reason, code);
  }
  const hist = f.db.prepare(`SELECT reason_code FROM research_source_link_history WHERE decision = 'defer' ORDER BY id`).all() as any[];
  assert.deepEqual(hist.map((h) => h.reason_code), [...UNRESOLVED_REASON_CODES], 'the history keeps each code as sent');
});

test('5. a record with no decision, and rows written before D10208, keep their outcomes', async () => {
  const f = await fixture();
  // No decision at all: no row, no reason.
  const blank = await rowOf(f, LB, 'b-plat');
  assert.deepEqual([blank.decision, blank.reason, blank.outcome, blank.unresolved], [null, null, 'unresolved', 'no_decision']);
  // Rows as an earlier service wrote them, with no reason where none was needed.
  legacyLink(f, LA, 'a-lone', { decision: 'create' });
  legacyLink(f, LA, 'a-gamma', { decision: 'create', promoted_uid: 'example-gamma-promoted', promoted_at: '2026-11-21T00:00:00.000Z' });
  legacyLink(f, LA, 'a-old', { decision: 'reject', reason_code: 'not_an_investor' });
  legacyLink(f, LA, 'a-delta-v', { kind: 'vehicle', decision: 'link', ground_code: 'name_key', target_type: 'catalogue_fund', target_id: 'example-delta-ventures-ii' });
  const want: Record<string, [string, string | null]> = {
    'a-lone': ['unresolved', 'awaiting_promotion'], 'a-gamma': ['created', null], 'a-old': ['rejected', null], 'a-delta-v': ['linked', null],
  };
  for (const [id, [outcome, unresolved]] of Object.entries(want)) {
    const row = await rowOf(f, LA, id);
    assert.deepEqual([row.outcome, row.unresolved], [outcome, unresolved], id);
  }
  assert.equal((await rowOf(f, LA, 'a-lone')).reason, null);
});

test('6. no decision, defer and an unpromoted create read apart; a promotion and a revision move the counts', async () => {
  // Mutations checked: `defer` read as awaiting_promotion (the default branch) → a-eps reads awaiting_promotion and
  // A's no_decision reads 0; the by-reason count keyed on the history instead of the standing link → the revised code stays.
  const f = await fixture();
  await decideAll(f);
  let rep = await report(f);
  let a = sourceOf(rep, LA);
  assert.deepEqual([a.records.unresolved, a.records.no_decision, a.records.awaiting_promotion], [4, 2, 2]);
  assert.deepEqual([lineOf(rep, LA, 'a-eps').unresolved, lineOf(rep, LA, 'a-lone').unresolved], ['no_decision', 'awaiting_promotion'],
    'a person who could not decide is not a create waiting for promotion');
  assert.deepEqual(sourceOf(rep, LB).records.awaiting_promotion, 1, 'b-gamma waits on the a-gamma create');
  assert.equal(a.decisions.create, 2, 'a create counts as a decision whether or not it was promoted');
  assert.equal(a.records.created, 0);

  // A promotion of the create the B link points at: two records leave the pending count, one per source.
  const promoted = await markPromoted(f.DB, { sourceKey: LA, providerRecordId: 'a-gamma', uid: 'example-gamma-promoted', actorUserId: SUPER, now: NOW });
  assert.equal(promoted.written, true);
  rep = await report(f);
  a = sourceOf(rep, LA);
  assert.deepEqual([a.records.created, a.records.awaiting_promotion], [1, 1]);
  assert.deepEqual([sourceOf(rep, LB).records.linked, sourceOf(rep, LB).records.awaiting_promotion], [2, 0]);
  assert.equal(a.decisions.create, 2, 'the decision count does not move on promotion');

  // A revised decision: the old reason leaves the tally, the new one is counted once.
  ok(await retain(f, LA, 'a-eps', 'manager', 'insufficient_evidence'));
  rep = await report(f);
  a = sourceOf(rep, LA).decisions;
  assert.deepEqual(a.by_reason.defer, { only_shared_website_ground: 1 });
  assert.deepEqual(a.by_reason.retain_private, { companies_plan: 2, about_a_person: 1, insufficient_evidence: 1, out_of_scope: 1 });
  assert.deepEqual([a.defer, a.retain_private], [1, 5]);

  // The same decision saved again writes nothing and counts once.
  const history = count(f, 'research_source_link_history');
  const again = ok(await retain(f, LA, 'a-eps', 'manager', 'insufficient_evidence'));
  assert.deepEqual([again.written, again.unchanged], [0, true]);
  assert.equal(count(f, 'research_source_link_history'), history);
  assert.deepEqual((await report(f)).summary.sources.find((s: any) => s.source_key === LA).decisions, a);
});

test('7. unresolved reasons stay with their own source; an undecided source and an empty store read zeros', async () => {
  const f = await fixture();
  let rep = await report(f);
  assert.deepEqual(sourceOf(rep, LB).decisions, { ...zeroDecisions, none: 4 });
  assert.deepEqual(sourceOf(rep, LA).decisions, { ...zeroDecisions, none: 10 });
  assert.deepEqual(rep.summary.totals, { decisions: { ...zeroDecisions, none: 14 }, links_on_shared_website_only: 0 });
  ok(await defer(f, LA, 'a-eps', 'awaiting_owner_answer'));
  rep = await report(f);
  assert.deepEqual(sourceOf(rep, LA).decisions.by_reason.defer, { awaiting_owner_answer: 1 });
  assert.deepEqual(sourceOf(rep, LB).decisions.by_reason.defer, {}, 'list B has no deferral');
  assert.deepEqual(rep.summary.totals.decisions.by_reason.defer, { awaiting_owner_answer: 1 });

  // An empty store: no source, every total zero.
  const empty = await fixture();
  empty.db.exec('DELETE FROM research_source_flags; DELETE FROM research_source_records');
  rep = await report(empty);
  assert.deepEqual(rep.summary.totals, { decisions: zeroDecisions, links_on_shared_website_only: 0 });
  for (const s of rep.summary.sources) {
    assert.deepEqual(s.decisions, zeroDecisions, `${s.source_key} (manifest only) reads zeros`);
    assert.equal(s.links_on_shared_website_only, 0);
  }
});

/* ----------------------------------------------------------- 3. tallies against the list filters (tasks 21–26) */

test('8. per source, the decision tally equals the list filtered by decision, sums to the staged total, and sits beside the five outcomes', async () => {
  // Mutation checked: a promoted create counted as `none` → the create tally falls below the decision=create filter.
  const f = await fixture();
  await decideAll(f);
  await markPromoted(f.DB, { sourceKey: LA, providerRecordId: 'a-gamma', uid: 'example-gamma-promoted', actorUserId: SUPER, now: NOW });
  const rep = await report(f);
  const want = {
    [LA]: { create: 2, link: 1, retain_private: 4, reject: 1, defer: 2, none: 0 },
    [LB]: { create: 0, link: 2, retain_private: 0, reject: 0, defer: 0, none: 2 },
  };
  for (const source of [LA, LB]) {
    const s = sourceOf(rep, source);
    for (const d of [...DECISIONS, 'none']) {
      const filtered = await su(f, 'GET', `/mappings?source=${source}&decision=${d}`);
      assert.equal(filtered.body.total, s.decisions[d], `${source} ${d}`);
      assert.equal(s.decisions[d], (want as any)[source][d], `${source} ${d} as worked`);
    }
    const sum = [...DECISIONS, 'none'].reduce((n, d) => n + s.decisions[d], 0);
    assert.equal(sum, s.records.staged, 'each record in exactly one decision');
    const r = s.records;
    assert.equal(r.created + r.linked + r.retained_private + r.rejected + r.unresolved, r.staged, 'the five outcomes still partition');
    assert.equal(r.no_decision + r.awaiting_promotion, r.unresolved);
    assert.ok(s.decisions.create >= r.created, 'creates are counted apart from created outcomes');
  }
  // The link to an existing served row counts as a link decision and a linked outcome.
  assert.deepEqual([lineOf(rep, LA, 'a-delta-v').decision, lineOf(rep, LA, 'a-delta-v').outcome, lineOf(rep, LA, 'a-delta-v').resolved_uid],
    ['link', 'linked', 'example-delta-ventures-ii']);
  // A rejected record is never unresolved.
  assert.deepEqual([lineOf(rep, LA, 'a-old').outcome, lineOf(rep, LA, 'a-old').unresolved], ['rejected', null]);
  // The private retention tally holds the Companies code beside the others.
  assert.deepEqual(sourceOf(rep, LA).decisions.by_reason.retain_private, { about_a_person: 1, companies_plan: 2, out_of_scope: 1 });
  assert.deepEqual(sourceOf(rep, LA).decisions.by_reason.reject, { not_an_investor: 1 });
  // Totals over both sources.
  assert.deepEqual(Object.fromEntries([...DECISIONS, 'none'].map((d) => [d, rep.summary.totals.decisions[d]])),
    { create: 2, link: 3, retain_private: 4, reject: 1, defer: 2, none: 2 });
  // The five outcomes, as worked: the same counts the service gave before D10208 for these decisions.
  assert.deepEqual(sourceOf(rep, LA).records, { staged: 10, created: 1, linked: 1, retained_private: 4, rejected: 1, unresolved: 3, no_decision: 2, awaiting_promotion: 1 });
  assert.deepEqual(sourceOf(rep, LB).records, { staged: 4, created: 0, linked: 2, retained_private: 0, rejected: 0, unresolved: 2, no_decision: 2, awaiting_promotion: 0 });
});

test('9. one firm listed by two sources is one create and one link, never two creates', async () => {
  const f = await fixture();
  ok(await create(f, LA, 'a-gamma'));
  ok(await linkTo(f, LB, 'b-gamma', staged(LA, 'a-gamma'), 'name_key'));
  const rep = await report(f);
  assert.deepEqual([rep.summary.totals.decisions.create, rep.summary.totals.decisions.link], [1, 1]);
  // The create others link to cannot be deferred away from under its link.
  const second = await decide(f, { ...ref(LA, 'a-gamma'), kind: 'manager', decision: 'defer', reason: 'candidates_ambiguous' });
  assert.deepEqual([second.status, second.body.error], [409, 'record_is_link_target'], 'a linked-to create cannot be deferred away');
});

/* ----------------------------------------------------------- 4. the shared-website invariant (tasks 27–30) */

test('10. the shared-website count is zero, refusals leave the report unchanged, and a standing link that became shared is counted', async () => {
  // Mutations checked: the report counting every website_host link → the unshared legacy link reads 1;
  // restsOnSharedWebsite ignoring the target side → the a-lone link to a shared target reads 0.
  const f = await fixture();
  await decideAll(f);
  const rep = await report(f);
  assert.equal(sourceOf(rep, LA).links_on_shared_website_only, 0);
  assert.equal(rep.summary.totals.links_on_shared_website_only, 0);
  const before = JSON.stringify(rep);

  const one = await linkTo(f, LB, 'b-shared', staged(LA, 'a-gamma'), 'website_host');
  assert.deepEqual([one.status, one.body.error], [422, 'shared_website_ground']);
  const list = { entries: [{ ...ref(LB, 'b-plat'), kind: 'manager', decision: 'defer', reason: 'only_shared_website_ground' }] };
  const preview = await su(f, 'POST', '/mappings/bulk/preview', list);
  assert.deepEqual([preview.status, preview.body.error], [422, 'shared_website_in_list']);
  const apply = await su(f, 'POST', '/mappings/bulk/apply', { ...list, preview_digest: 'a'.repeat(64) });
  assert.deepEqual([apply.status, apply.body.error], [422, 'shared_website_in_list']);
  assert.equal(JSON.stringify(await report(f)), before, 'a refused write moves no count');

  // A link written before its host became shared: the write rule could not stop it, the report counts it.
  legacyLink(f, LB, 'b-shared', { decision: 'link', ground_code: 'website_host', target_type: 'staged_record', target_source_key: LA, target_id: 'a-lone' });
  const after = await report(f);
  assert.equal(sourceOf(after, LB).links_on_shared_website_only, 1);
  assert.equal(after.summary.totals.links_on_shared_website_only, 1);
  assert.equal(sourceOf(after, LA).links_on_shared_website_only, 0, 'counted on the linking record\'s source only');
  // The target's side: an unshared record whose link names a record on a shared host.
  f.db.prepare(`DELETE FROM research_source_record_links WHERE provider_record_id IN ('a-lone', 'a-shared')`).run();
  legacyLink(f, LA, 'a-shared', { decision: 'create' });
  legacyLink(f, LA, 'a-lone', { decision: 'link', ground_code: 'website_host', target_type: 'staged_record', target_source_key: LA, target_id: 'a-shared' });
  assert.equal(sourceOf(await report(f), LA).links_on_shared_website_only, 1, 'a shared host on the target side counts too');
  // A website_host link on an unshared host is a normal link.
  const plain = await fixture();
  legacyLink(plain, LA, 'a-delta-v', { kind: 'vehicle', decision: 'link', ground_code: 'website_host', target_type: 'catalogue_fund', target_id: 'example-delta-ventures-ii' });
  const p = await report(plain);
  assert.equal(p.summary.totals.links_on_shared_website_only, 0);
  assert.equal(lineOf(p, LA, 'a-delta-v').outcome, 'linked');
});

test('11. a link on an independent ground counts normally, even when the record\'s website is shared', async () => {
  const f = await fixture();
  ok(await create(f, LA, 'a-gamma'));
  // a-shared's host is shared; a person's verified link from it rests on that check, not on the host.
  const r = await linkTo(f, LA, 'a-shared', staged(LA, 'a-gamma'), 'operator_verified', 'manager', { reason: 'verified_by_operator' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const rep = await report(f);
  assert.equal(sourceOf(rep, LA).decisions.link, 1);
  assert.equal(rep.summary.totals.links_on_shared_website_only, 0);
  assert.equal(lineOf(rep, LA, 'a-shared').unresolved, 'awaiting_promotion', 'it waits on the a-gamma create like any link');
});

/* ----------------------------------------------------------- 5. kinds apart from decisions (tasks 33–35) */

test('12. kinds are counted apart from decisions, and an entry with no kind yet is found by the list and the report', async () => {
  // Mutation checked: a record with no decision given the kind `manager` in the report → kinds.unclassified disappears.
  const f = await fixture();
  await decideAll(f);
  const rep = await report(f);
  const a = sourceOf(rep, LA); const b = sourceOf(rep, LB);
  // Each kind has its own five outcomes; the kinds sum to the source's records.
  const sumKinds = (s: any) => Object.values(s.kinds).reduce((n: number, t: any) => n + t.staged, 0);
  assert.equal(sumKinds(a), a.records.staged);
  assert.equal(sumKinds(b), b.records.staged);
  assert.deepEqual(Object.keys(a.kinds), ['company', 'funding_round', 'individual', 'manager', 'vehicle']);
  assert.deepEqual([a.kinds.company.retained_private, a.kinds.funding_round.retained_private, a.kinds.individual.retained_private], [1, 1, 1],
    'company, round and individual on their own lines');
  // A manager can be any decision: the kind says what it is, the decision what happens to it.
  assert.deepEqual([a.kinds.manager.staged, a.kinds.manager.rejected, a.kinds.manager.unresolved], [6, 1, 4]);
  // No kind recorded yet: B's two undecided records read as `unclassified`, in the report and the list filter alike.
  assert.equal(b.kinds.unclassified.staged, 2);
  const unclassified = await su(f, 'GET', `/mappings?source=${LB}&kind=unclassified`);
  assert.deepEqual(unclassified.body.records.map((r: any) => r.provider_record_id).sort(), ['b-plat', 'b-shared']);
  assert.equal(b.decisions.none, b.kinds.unclassified.staged, 'with no decision there is no kind either');
  assert.equal(rep.summary.totals.decisions.none, 2, 'the operator\'s "every entry has a kind" check reads 0 here only once B is decided');
});
