/**
 * D7747 (#7747) — Research imports: column rules, a source's list name and allowed kinds, and computed quality
 * flags, through the routes at /api/research-source-imports/rules over the migrated schema.
 *
 * Invented records only, on reserved example domains. MARK is planted in every stored value; no response, flag detail
 * or audit row may carry it. Records are staged through #7742's own store functions.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/research_source_rules_7747.test.ts
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import router, { mount, REFUSAL_SENTENCES } from '../src/routes/research_source_rules.ts';
import mappingRouter, { mount as mappingMount } from '../src/routes/research_source_mappings.ts';
import {
  AUDIT_ACTIONS, COMPUTED_FLAGS, DESTINATIONS, HELD_PRIVATELY, NOT_SERVABLE_FLAG, PROMOTABLE_KINDS, RULE_VERSION, checked, contactShaped, periodMonths, repeatsTag,
} from '../src/services/researchSourceRules.ts';
import { membershipDigest, openRun, sealRun, writeChunk, type SourceRecordInput } from '../src/services/researchSourceRecords.ts';
import { KINDS } from '../src/services/researchSourceMapping.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { grantWriteBar } from './_write_bar_session.mjs';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';

const scratch = mkdtempSync(join(tmpdir(), 'research-source-rules-7747-'));
const seedPath = join(scratch, 'schema.sqlite');
const seed = new DatabaseSync(seedPath, SCHEMA_OPTIONS);
loadSchema(seed); seed.close();
after(() => rmSync(scratch, { recursive: true, force: true }));

const JWT_SECRET = 'synthetic-7747-only-not-a-real-credential'.repeat(2);
const SUPER = 1; const ADMIN = 2; const MEMBER = 3;
const BASE = '/api/research-source-imports';
const MARK = 'QXMARK7747';
const NOW = new Date('2026-12-08T11:30:00Z');
const LA = 'invented_rules_a'; const LB = 'invented_rules_b';
const CATALOGUE_TABLES = ['research_fund_directory', 'research_fund_directory_uid_moves', 'research_fund_sources',
  'research_fund_directory_reports', 'research_fund_statements'];

/* ----------------------------------------------------------- the invented package */

const COLUMNS_A = ['name', 'website', 'period', 'month', 'leads', 'no_lead', 'stages', 'Cheque (USD)', 'summary', 'email'];
const classes = {
  [LA]: {
    name: { class: 'fact', role: 'name' }, website: { class: 'fact', role: 'website' },
    period: { class: 'fact', role: 'period' }, month: { class: 'fact', role: 'month' },
    leads: { class: 'fact', role: 'checkbox_yes' }, no_lead: { class: 'fact', role: 'checkbox_no' },
    stages: { class: 'fact', role: 'ordered_tags' }, 'Cheque (USD)': { class: 'fact', role: 'money' },
    summary: { class: 'prose' }, email: { class: 'contact' },
  },
  [LB]: { title: { class: 'fact', role: 'name' }, site: { class: 'fact', role: 'website' } },
};
// r1 trips every per-record rule; r2 is clean; r3 is a quarter that holds its month and a phone in prose; r4 two units.
const A: Array<Record<string, unknown>> = [
  { id: 'r1', name: `Example One ${MARK}`, website: 'https://shared.example.org/one', period: '2026-03', month: 'April', leads: 'yes', no_lead: 'x',
    stages: `Seed, Series A, seed`, 'Cheque (USD)': '€2M', summary: `Reach desk-${MARK}@example.com for more` },
  { id: 'r2', name: `Example Two ${MARK}`, website: 'https://two.example.org', period: '2026-04', month: '4', leads: 'yes', no_lead: '',
    stages: 'Seed, Series A', 'Cheque (USD)': `$5M`, summary: `Plain prose ${MARK}` },
  { id: 'r3', name: `Example Three ${MARK}`, website: 'https://three.example.org', period: 'Q2 2026', month: 'May', leads: 'no', no_lead: 'yes',
    stages: 'Growth', 'Cheque (USD)': '1M USD?', summary: `Call 555 010 0199 ${MARK}` },
  { id: 'r4', name: `Example Four ${MARK}`, website: 'https://four.example.org', period: 'later', month: 'April', leads: '', no_lead: '',
    stages: '', 'Cheque (USD)': '$5 million bn', summary: `Prose ${MARK}` },
];
const B = [{ id: 'b1', title: `Example Shared ${MARK}`, site: 'http://www.shared.example.org/b' }];

function recordOf(source: string, row: Record<string, unknown>): SourceRecordInput {
  const cells = Object.entries(row).filter(([k]) => k !== 'id') as Array<[string, any]>;
  if (source === LA) cells.push(['email', `person-${MARK}@example.com`]);
  return { source_key: source, provider_record_id: String(row.id), stated_row_hash: `h-${row.id}`, captured_at: '2026-12-01', cells };
}

let n = 0;
async function fixture() {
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
  const terms = db.prepare(`INSERT INTO research_fund_sources (source_name, title, terms_status, terms_quote, evidence_url, evidence, verdict, verdict_reason, reviewed_on)
    VALUES (?, ?, ?, ?, ?, 'invented', ?, 'invented review', '2026-12-01')`);
  terms.run('Invented cite 7747', 'Invented cite list', 'not found', null, null, 'cite only');
  terms.run('Invented open 7747', 'Invented open list', 'found', 'invented quote', 'https://terms.example.org', 'republish allowed');
  terms.run('Invented closed 7747', 'Invented closed list', 'not found', null, null, 'not allowed');

  const DB = d1Over(db) as any;
  const records = [...A.map((r) => recordOf(LA, r)), ...B.map((r) => recordOf(LB, r))];
  const manifest = { sources: await Promise.all([LA, LB].map(async (k) => {
    const mine = records.filter((r) => r.source_key === k);
    const columns = k === LA ? COLUMNS_A : ['title', 'site'];
    return { source_key: k, columns, expected_records: mine.length, expected_cells: mine.length * columns.length, digest: await membershipDigest(mine) };
  })) };
  const run = await openRun(DB, { idempotencyKey: `synthetic-7747-${n}`, actorUserId: SUPER, payloadSha256: 'b'.repeat(64), hashRecipeId: null,
    manifest: manifest as any, columnClasses: classes as any, now: NOW });
  const chunk = await writeChunk(DB, { JWT_SECRET, ENVIRONMENT: 'test' } as any, { runUid: run.run_uid, chunkIndex: 0, records, now: NOW } as any);
  assert.equal(chunk.refused.length, 0, JSON.stringify(chunk.refused));
  assert.equal((await sealRun(DB, run.run_uid, NOW)).status, 'complete');

  const app = new Hono<any>();
  app.route(mount.path, router);
  app.route(mappingMount.path, mappingRouter);
  app.onError((err, c) => c.json({ detail: err.message }, (AUTH_ERROR_STATUSES[err.message] || 500) as any));
  return { db, DB, app, jti, responses: [] as string[], env: { DB, JWT_SECRET, ENVIRONMENT: 'development' } as any };
}
type F = Awaited<ReturnType<typeof fixture>>;

const token = (claims: Record<string, unknown>) => new SignJWT(claims).setProtectedHeader({ alg: 'HS256' }).setIssuedAt()
  .setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
type Who = number | null | 'support';
async function call(f: F, who: Who, method: string, path: string, body?: unknown, opts: { bar?: boolean } = {}) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (who === 'support') headers.Authorization = `Bearer ${await token({ user_id: MEMBER, impersonated_by: SUPER })}`;
  else if (who !== null) headers.Authorization = `Bearer ${await token({ user_id: who, ...(opts.bar !== false && who === SUPER ? { jti: f.jti } : {}) })}`;
  const res = await f.app.request(`${BASE}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, f.env);
  const text = await res.text();
  f.responses.push(text);
  let json: any; try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, body: json };
}
const su = (f: F, method: string, path: string, body?: unknown) => call(f, SUPER, method, path, body);
const column = (f: F, body: Record<string, unknown>) => su(f, 'POST', '/rules/column', body);
const source = (f: F, body: Record<string, unknown>) => su(f, 'POST', '/rules/source', body);
const read = async (f: F, key = LA) => { const r = await su(f, 'GET', `/rules?source=${key}`); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const ruleOf = (f: F, key: string, col: string) => f.db.prepare('SELECT role, destination, serve, class FROM research_source_column_rules WHERE source_key = ? AND column_name = ?').get(key, col) as any;
const audits = (f: F, action: string) => (f.db.prepare('SELECT filters_json FROM admin_audit_log WHERE action = ? ORDER BY id').all(action) as any[]).map((r) => JSON.parse(r.filters_json));
const dump = (f: F, tables: string[]) => JSON.stringify(tables.map((t) => { try { return f.db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all(); } catch { return null; } }));
const STORE = ['research_source_records', 'research_source_runs', 'research_source_run_records', 'research_source_private_fields'];
const flagsOf = (f: F) => f.db.prepare(`SELECT r.provider_record_id AS rec, f.column_name AS col, f.flag_code AS code, f.detail, f.rule_version
  FROM research_source_flags f JOIN research_source_records r ON r.id = f.record_id ORDER BY rec, code, col`).all() as any[];

/* ----------------------------------------------------------- tests */

test('every route refuses signed out, a member, a plain admin and a support session; writes need the write bar', async () => {
  const f = await fixture();
  const routes: Array<[string, string, unknown?]> = [
    ['GET', '/rules/vocabulary'], ['GET', `/rules?source=${LA}`],
    ['POST', '/rules/column', { source_key: LA, column: 'name', destination: 'directory:name' }],
    ['POST', '/rules/source', { source_key: LA, source_name: 'Invented cite 7747' }],
    ['POST', '/rules/flags/recompute', {}],
  ];
  for (const [method, path, body] of routes) {
    assert.equal((await call(f, null, method, path, body)).status, 401, `${method} ${path} signed out`);
    assert.equal((await call(f, MEMBER, method, path, body)).status, 403, `${method} ${path} member`);
    assert.equal((await call(f, ADMIN, method, path, body)).status, 403, `${method} ${path} plain admin`);
    const support = await call(f, 'support', method, path, body);
    assert.deepEqual([support.status, support.body.error], [403, 'support_session_refused'], `${method} ${path} support`);
    if (method === 'POST') assert.equal((await call(f, SUPER, method, path, body, { bar: false })).status, 403, `${method} ${path} without the write bar`);
  }
  assert.equal(ruleOf(f, LA, 'name').destination, 'none', 'no refused call wrote');
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM research_source_publication').get().n, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM research_source_flags').get().n, 0);
});

test('a contact column is never served and feeds nothing; a class is never changed here; a destination outside the list is refused', async () => {
  const f = await fixture();
  await source(f, { source_key: LA, source_name: 'Invented open 7747' });
  const contact = await column(f, { source_key: LA, column: 'email', serve: true });
  assert.deepEqual([contact.status, contact.body.error], [422, 'serve_contact_refused']);
  assert.equal(contact.body.message, REFUSAL_SENTENCES.serve_contact_refused);
  assert.equal((await column(f, { source_key: LA, column: 'email', destination: 'directory:name' })).body.error, 'destination_not_for_contact');
  const cls = await column(f, { source_key: LA, column: 'summary', class: 'fact', destination: 'fact:description' });
  assert.deepEqual([cls.status, cls.body.error], [422, 'class_fixed']);
  assert.equal(ruleOf(f, LA, 'summary').class, 'prose');
  for (const bad of ['fact:cheque', 'directory:email', 'hq', '']) {
    assert.equal((await column(f, { source_key: LA, column: 'name', destination: bad })).body.error, 'destination_invalid', bad);
  }
  assert.equal((await column(f, { source_key: LA, column: 'name', role: 'favourite' })).body.error, 'role_invalid');
  assert.equal((await column(f, { source_key: LA, column: 'nope', destination: 'directory:name' })).status, 404);
  assert.equal((await column(f, { source_key: 'unknown_list', column: 'name', destination: 'directory:name' })).body.error, 'unknown_source');
  // The four money facts are four destinations.
  for (const d of ['fact:initial_cheque', 'fact:stated_fund_capital', 'fact:manager_aum', 'fact:revenue_threshold']) assert.ok(DESTINATIONS.includes(d), d);
  const ok = await column(f, { source_key: LA, column: 'Cheque (USD)', destination: 'fact:initial_cheque' });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ruleOf(f, LA, 'Cheque (USD)').destination, 'fact:initial_cheque');
  // The table's own CHECK holds behind the service.
  assert.throws(() => f.db.prepare(`UPDATE research_source_column_rules SET serve = 1 WHERE source_key = ? AND column_name = 'email'`).run(LA));
});

test('a fact column is served only under a list name with a cite-only or republish review; prose only under republish', async () => {
  const f = await fixture();
  const serveName = () => column(f, { source_key: LA, column: 'name', destination: 'directory:name', serve: true });
  const reason = async (r: Promise<any>) => { const x = await r; return [x.status, x.body.error, x.body.names?.reason]; };
  assert.deepEqual(await reason(serveName()), [422, 'serve_not_permitted', 'no_list_name']);
  // A list name whose review row has gone: no review row means no serve.
  f.db.prepare(`INSERT INTO research_source_publication (source_key, source_name, set_at) VALUES (?, 'Unreviewed 7747', 't')`).run(LA);
  assert.deepEqual(await reason(serveName()), [422, 'serve_not_permitted', 'no_review']);
  assert.equal((await source(f, { source_key: LA, source_name: 'No such list' })).body.error, 'source_name_unknown');
  assert.equal((await source(f, { source_key: LA, source_name: 'Invented closed 7747' })).status, 200);
  assert.deepEqual(await reason(serveName()), [422, 'serve_not_permitted', 'verdict_not_allowed']);
  assert.equal((await source(f, { source_key: LA, source_name: 'Invented cite 7747' })).status, 200);
  const served = await serveName();
  assert.equal(served.status, 200, JSON.stringify(served.body));
  assert.equal(ruleOf(f, LA, 'name').serve, 1);
  // Prose under cite only: refused; held privately: refused.
  const prose = () => column(f, { source_key: LA, column: 'summary', destination: 'fact:description', serve: true });
  assert.deepEqual(await reason(prose()), [422, 'serve_not_permitted', 'verdict_not_allowed']);
  assert.equal((await column(f, { source_key: LA, column: 'period', serve: true })).body.error, 'serve_needs_destination');
  // A list change that would strip a served column's permission is refused, naming it.
  const strip = await source(f, { source_key: LA, source_name: 'Invented closed 7747' });
  assert.deepEqual([strip.status, strip.body.error, strip.body.names.columns], [409, 'served_columns_not_permitted', ['name']]);
  assert.equal((await source(f, { source_key: LA, source_name: 'Invented open 7747' })).status, 200);
  assert.equal((await prose()).status, 200);
  assert.equal(ruleOf(f, LA, 'summary').serve, 1);
  const rows = audits(f, AUDIT_ACTIONS.column);
  assert.deepEqual(rows.at(-1), { source: LA, column: 'summary', role: null, destination: 'fact:description', serve: true });
  // The same change again writes nothing and no audit row.
  const again = await prose();
  assert.deepEqual([again.status, again.body.changed], [200, false]);
  assert.equal(audits(f, AUDIT_ACTIONS.column).length, rows.length);
});

test('allowed kinds default to manager and vehicle; widening cites #7740; a kind outside the list is reported as not promotable', async () => {
  const f = await fixture();
  assert.deepEqual((await read(f)).publication.allowed_kinds, ['manager', 'vehicle']);
  for (const [id, kind] of [['r1', 'manager'], ['r2', 'company'], ['r3', 'accelerator']] as const) {
    const d = await su(f, 'POST', '/mappings/decide', { source_key: LA, provider_record_id: id, kind, decision: kind === 'company' ? 'retain_private' : 'create', ...(kind === 'company' ? { reason: 'out_of_scope' } : {}) });
    assert.equal(d.status, 200, JSON.stringify(d.body));
  }
  assert.deepEqual((await read(f)).not_promotable, { accelerator: 1 }, 'a retained company is not a promotion; the accelerator is');
  assert.equal((await source(f, { source_key: LA, allowed_kinds: ['manager', 'galaxy'] })).body.error, 'kinds_invalid');
  assert.equal((await source(f, { source_key: LA, allowed_kinds: [] })).body.error, 'kinds_invalid');
  assert.equal((await source(f, { source_key: LA, allowed_kinds: ['accelerator', 'manager', 'vehicle'] })).status, 200);
  assert.deepEqual((await read(f)).not_promotable, {});
  const rows = audits(f, AUDIT_ACTIONS.publication);
  assert.deepEqual(rows.at(-1), { source: LA, source_name: null, allowed_kinds: ['manager', 'vehicle', 'accelerator'], cites: '#7740' });
  assert.equal((await source(f, { source_key: LA, allowed_kinds: ['manager', 'vehicle'] })).status, 200);
  assert.equal(audits(f, AUDIT_ACTIONS.publication).at(-1).cites, undefined, 'only a widening cites #7740');
});

test('each flag rule finds its invented case under the computed: prefix; details name ids and columns, never a value', async () => {
  const f = await fixture();
  const before = dump(f, [...STORE, ...CATALOGUE_TABLES]);
  const res = await su(f, 'POST', '/rules/flags/recompute', {});
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const flags = flagsOf(f);
  const got = flags.map((x) => `${x.rec}|${x.col}|${x.code}`);
  assert.deepEqual(got.sort(), [
    `b1|site|${COMPUTED_FLAGS.sharedWebsite}`,
    `r1|Cheque (USD)|${COMPUTED_FLAGS.symbolHeading}`,
    `r1|leads|${COMPUTED_FLAGS.checkbox}`,
    `r1|period|${COMPUTED_FLAGS.periodMonth}`,
    `r1|stages|${COMPUTED_FLAGS.repeatedTag}`,
    `r1|summary|${COMPUTED_FLAGS.contactShaped}`,
    `r1|website|${COMPUTED_FLAGS.sharedWebsite}`,
    `r3|Cheque (USD)|${COMPUTED_FLAGS.trailingQuestion}`,
    `r3|summary|${COMPUTED_FLAGS.contactShaped}`,
    `r4|Cheque (USD)|${COMPUTED_FLAGS.twoUnits}`,
  ].sort());
  assert.ok(flags.every((x) => x.rule_version === RULE_VERSION && x.code.startsWith('computed:')));
  for (const x of flags) {
    assert.doesNotMatch(x.detail, new RegExp(`${MARK}|example\\.(org|com)|@|€|\\$|April|Seed`, 'i'), x.detail);
    assert.match(x.detail, /^record \d+; column /);
  }
  assert.equal(dump(f, [...STORE, ...CATALOGUE_TABLES]), before, 'no stored record, catalogue or statement row changed');
  const audit = audits(f, AUDIT_ACTIONS.flags);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].inserted, 10);
  assert.doesNotMatch(JSON.stringify(audit), new RegExp(MARK));
});

test('recomputing with the same rule version writes nothing; supplied and computed flags coexist; computed: is reserved', async () => {
  const f = await fixture();
  // A supplied flag with the same name, without the prefix, as the package might send it.
  const r1 = (f.db.prepare(`SELECT id FROM research_source_records WHERE provider_record_id = 'r1'`).get() as any).id;
  f.db.prepare(`INSERT INTO research_source_flags (record_id, column_name, flag_code, detail, rule_version) VALUES (?, 'stages', 'repeated_tag', 'supplied', 'pkg-1')`).run(r1);
  assert.equal((await su(f, 'POST', '/rules/flags/recompute', { source_key: LA })).body.inserted, 9, 'one source: the b1 half of the shared pair is not written');
  const once = dump(f, ['research_source_flags', 'admin_audit_log', ...STORE]);
  const again = await su(f, 'POST', '/rules/flags/recompute', { source_key: LA });
  assert.deepEqual([again.status, again.body.inserted, again.body.found], [200, 0, 9]);
  assert.equal(dump(f, ['research_source_flags', 'admin_audit_log', ...STORE]), once, 'a second run writes nothing, audit included');
  const body = await read(f);
  assert.deepEqual(body.flags.supplied, { repeated_tag: 1 });
  assert.equal(body.flags.computed[COMPUTED_FLAGS.repeatedTag], 1);
  assert.equal(body.flags.rule_version, RULE_VERSION);
  // The import refuses a supplied flag that claims the reserved prefix, and keeps one that does not.
  const next = [
    { ...recordOf(LB, { id: 'b2', title: `Example Next ${MARK}`, site: 'https://next.example.org' }), flags: [{ column: 'site', code: 'computed:shared_website', rule_version: 'pkg-2' }] },
    { ...recordOf(LB, { id: 'b3', title: `Example Other ${MARK}`, site: 'https://other.example.org' }), flags: [{ column: 'site', code: 'shared_website', rule_version: 'pkg-2' }] },
  ];
  const manifest = { sources: [{ source_key: LB, columns: ['title', 'site'], expected_records: 2, expected_cells: 4, digest: await membershipDigest(next) }] };
  const run = await openRun(f.DB, { idempotencyKey: `synthetic-7747-next-${n}`, actorUserId: SUPER, payloadSha256: 'c'.repeat(64), hashRecipeId: null,
    manifest: manifest as any, columnClasses: { [LB]: classes[LB] } as any, now: NOW });
  const chunk = await writeChunk(f.DB, { JWT_SECRET, ENVIRONMENT: 'test' } as any, { runUid: run.run_uid, chunkIndex: 0, records: next, now: NOW } as any);
  assert.deepEqual(chunk.refused.map((x: any) => [x.provider_record_id, x.code]), [['b2', 'reserved_flag_code']]);
  assert.deepEqual(flagsOf(f).filter((x) => x.rec === 'b3').map((x) => x.code), ['shared_website']);
});

test('a cell shaped like an email address or phone number is not eligible to serve; the read holds counts and column names only', async () => {
  const f = await fixture();
  await su(f, 'POST', '/rules/flags/recompute', {});
  await source(f, { source_key: LA, source_name: 'Invented open 7747' });
  await column(f, { source_key: LA, column: 'summary', destination: 'fact:description', serve: true });
  const body = await read(f);
  const summary = body.columns.find((c: any) => c.column === 'summary');
  assert.deepEqual([summary.serve, summary.cells_not_eligible_to_serve], [true, 2]);
  assert.equal(NOT_SERVABLE_FLAG, COMPUTED_FLAGS.contactShaped);
  const email = body.columns.find((c: any) => c.column === 'email');
  assert.deepEqual([email.class, email.treatment, email.serve, email.serve_blocked_by], ['contact', 'withheld', false, 'contact_column']);
  assert.ok(body.held_privately.includes('email') && body.held_privately.includes('period'));
  assert.ok(!body.held_privately.includes('summary'));
  assert.equal(body.publication.verdict, 'republish allowed');
  assert.doesNotMatch(JSON.stringify(body), new RegExp(`${MARK}|example\\.(org|com)|€|April`));
  for (const text of f.responses) assert.doesNotMatch(text, new RegExp(MARK));
});

test('the pure rules: periods, checkboxes, tag lists and contact shapes', () => {
  assert.deepEqual(periodMonths('2026-03'), [3]);
  assert.deepEqual(periodMonths('Q2 2026'), [4, 5, 6]);
  assert.deepEqual(periodMonths('Sept 2026'), [9]);
  assert.deepEqual(periodMonths('03/2026'), [3]);
  assert.equal(periodMonths('2026-13'), null);
  assert.equal(periodMonths('later'), null);
  assert.deepEqual([checked('X'), checked(''), checked('maybe'), checked(true)], [true, false, null, true]);
  assert.deepEqual([repeatsTag('Seed, seed '), repeatsTag(['A', 'B']), repeatsTag('A;B;a')], [true, false, true]);
  assert.deepEqual([contactShaped('mail a@example.com'), contactShaped('+44 20 7946 0000'), contactShaped('555-010-0199'),
    contactShaped('$1,000,000'), contactShaped('2019 2020 2021'), contactShaped('Series A')], [true, true, true, false, false, false]);
});

/* ----------------------------------------------------------- S07's handoff findings (issuecomment-7551825013) */

/** Stage a new version of some of LA's records through #7742's own store, as a later import would. */
async function stageVersions(f: F, rows: Array<Record<string, unknown>>, tag: string) {
  const records = rows.map((r) => ({ ...recordOf(LA, r), stated_row_hash: `h-${r.id}-${tag}` }));
  const manifest = { sources: [{ source_key: LA, columns: COLUMNS_A, expected_records: records.length,
    expected_cells: records.length * COLUMNS_A.length, digest: await membershipDigest(records) }] };
  const run = await openRun(f.DB, { idempotencyKey: `synthetic-7747-${tag}-${n}`, actorUserId: SUPER, payloadSha256: 'd'.repeat(64), hashRecipeId: null,
    manifest: manifest as any, columnClasses: { [LA]: classes[LA] } as any, now: NOW });
  const chunk = await writeChunk(f.DB, { JWT_SECRET, ENVIRONMENT: 'test' } as any, { runUid: run.run_uid, chunkIndex: 0, records, now: NOW } as any);
  assert.equal(chunk.refused.length, 0, JSON.stringify(chunk.refused));
  await sealRun(f.DB, run.run_uid, NOW);
}
const colOf = (body: any, name: string) => body.columns.find((c: any) => c.column === name);

test('finding 1: a served column whose list is withdrawn reads serve_now false with the reason; the stored serve is unchanged', async () => {
  const f = await fixture();
  await source(f, { source_key: LA, source_name: 'Invented open 7747' });
  assert.equal((await column(f, { source_key: LA, column: 'summary', destination: 'fact:initial_cheque', serve: true })).status, 200);
  let summary = colOf(await read(f), 'summary');
  assert.deepEqual([summary.serve, summary.serve_now, summary.serve_blocked_by], [true, true, null]);
  // The list is re-reviewed to not allowed after serve was set (#7751's withdraw does the same).
  f.db.prepare(`UPDATE research_fund_sources SET verdict = 'not allowed' WHERE source_name = 'Invented open 7747'`).run();
  const body = await read(f);
  summary = colOf(body, 'summary');
  assert.deepEqual([summary.serve, summary.serve_now, summary.serve_blocked_by], [true, false, 'verdict_not_allowed']);
  assert.deepEqual([colOf(body, 'name').serve_now, colOf(body, 'name').serve_blocked_by], [false, 'verdict_not_allowed']);
  assert.deepEqual([colOf(body, 'email').serve_now, colOf(body, 'email').serve_blocked_by], [false, 'contact_column']);
  assert.equal(ruleOf(f, LA, 'summary').serve, 1, 'the read changes nothing');
  // A review back to cite only still withholds prose.
  f.db.prepare(`UPDATE research_fund_sources SET verdict = 'cite only' WHERE source_name = 'Invented open 7747'`).run();
  assert.deepEqual([colOf(await read(f), 'summary').serve_now, colOf(await read(f), 'name').serve_now], [false, false]);
});

test('findings 2 and 3: counts read current versions only; a version staged after the last pass reads as stale until recomputed', async () => {
  const f = await fixture();
  assert.equal((await read(f)).flags.stale_records, 4, 'before any pass every current LA record is unchecked');
  await su(f, 'POST', '/rules/flags/recompute', {});
  let body = await read(f);
  assert.deepEqual([colOf(body, 'summary').cells_not_eligible_to_serve, body.flags.stale_records], [2, 0]);
  assert.equal(body.flags.computed[COMPUTED_FLAGS.repeatedTag], 1);
  // r1's v2 is clean; r2's v2 now carries an email in prose.
  await stageVersions(f, [
    { ...A[0], stages: 'Seed, Series A', summary: `Clean prose ${MARK}`, period: '2026-04' },
    { ...A[1], summary: `Write to desk-${MARK}@example.com` },
  ], 'v2');
  body = await read(f);
  assert.equal(colOf(body, 'summary').cells_not_eligible_to_serve, 1, "r1's superseded email no longer counts; r2's v2 is not flagged yet");
  assert.equal(body.flags.computed[COMPUTED_FLAGS.repeatedTag], undefined, "r1's superseded repeated tag no longer counts");
  assert.equal(body.flags.stale_records, 2, 'two current versions no pass has read');
  await su(f, 'POST', '/rules/flags/recompute', { source_key: LA });
  body = await read(f);
  assert.deepEqual([colOf(body, 'summary').cells_not_eligible_to_serve, body.flags.stale_records], [2, 0], 'r2 v2 and r3');
  assert.equal(body.flags.checked_records, 4, 'every current LA version has been read by a pass');
  // Checks under another rule version leave every current version stale.
  f.db.prepare(`UPDATE research_source_flag_checks SET rule_version = 'computed-older'`).run();
  assert.deepEqual([(await read(f)).flags.stale_records, (await read(f)).flags.checked_records], [4, 0]);
});

test('finding 4: a column sent to directory:fund_size is read as stated fund capital money text', async () => {
  const f = await fixture();
  assert.equal((await column(f, { source_key: LA, column: 'Cheque (USD)', role: null, destination: 'directory:name' })).status, 200);
  await su(f, 'POST', '/rules/flags/recompute', {});
  assert.deepEqual(flagsOf(f).filter((x) => x.col === 'Cheque (USD)'), [], 'a name field is not money');
  assert.equal((await column(f, { source_key: LA, column: 'Cheque (USD)', destination: 'directory:fund_size' })).status, 200);
  await su(f, 'POST', '/rules/flags/recompute', {});
  const money = flagsOf(f).filter((x) => x.col === 'Cheque (USD)').map((x) => `${x.rec}|${x.code}`);
  assert.ok(money.includes(`r4|${COMPUTED_FLAGS.twoUnits}`), money.join(','));
  assert.ok(money.includes(`r3|${COMPUTED_FLAGS.trailingQuestion}`), money.join(','));
});

test('finding 5: allowed kinds refuse a kind that can never be created or linked, naming it', async () => {
  const f = await fixture();
  for (const never of ['company', 'funding_round', 'individual']) {
    const r = await source(f, { source_key: LA, allowed_kinds: ['manager', never] });
    assert.deepEqual([r.status, r.body.error, r.body.names?.kinds], [400, 'kinds_invalid', [never]], never);
  }
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM research_source_publication').get().n, 0, 'nothing written');
  assert.equal(audits(f, AUDIT_ACTIONS.publication).length, 0);
  const vocab = await su(f, 'GET', '/rules/vocabulary');
  assert.deepEqual(vocab.body.kinds, ['manager', 'vehicle', 'accelerator', 'resource']);
  assert.equal((await source(f, { source_key: LA, allowed_kinds: ['resource', 'manager'] })).status, 200);
  assert.deepEqual((await read(f)).publication.allowed_kinds, ['manager', 'resource']);
});

/* Paused publication and retry (S07/S08 review of #10143). The same cases, with #10122's sealed-run refusal, were
 * run on main + #10143 + #10122 in a scratch tree; the refusal itself is #10122's to test. */
const LATER = new Date('2026-12-10T02:00:00Z');

test('retry: a recompute retried after it ran writes nothing and keeps its pass; a re-sent identical record adds no version and nothing goes stale', async () => {
  const f = await fixture();
  const first = await su(f, 'POST', '/rules/flags/recompute', {});
  const pass = () => f.db.prepare('SELECT record_id, rule_version, checked_at FROM research_source_flag_checks ORDER BY record_id, rule_version').all();
  const before = JSON.stringify([pass(), flagsOf(f), audits(f, AUDIT_ACTIONS.flags)]);
  const again = await su(f, 'POST', '/rules/flags/recompute', {});
  assert.deepEqual([again.status, again.body.inserted, again.body.found], [200, 0, first.body.found]);
  assert.equal(JSON.stringify([pass(), flagsOf(f), audits(f, AUDIT_ACTIONS.flags)]), before, 'retry: no flag, no pass move, no audit row');
  // The same rows sent again under a new run, same stated hashes: `unchanged`, no new version.
  const versions = () => (f.db.prepare('SELECT COUNT(*) AS n FROM research_source_records WHERE source_key = ?').get(LA) as any).n;
  const n0 = versions();
  const records = A.map((r) => recordOf(LA, r));
  const manifest = { sources: [{ source_key: LA, columns: COLUMNS_A, expected_records: records.length, expected_cells: records.length * COLUMNS_A.length, digest: await membershipDigest(records) }] };
  const run = await openRun(f.DB, { idempotencyKey: `synthetic-7747-resend-${n}`, actorUserId: SUPER, payloadSha256: 'f'.repeat(64), hashRecipeId: null, manifest: manifest as any, columnClasses: { [LA]: classes[LA] } as any, now: LATER });
  const chunk = await writeChunk(f.DB, { JWT_SECRET, ENVIRONMENT: 'test' } as any, { runUid: run.run_uid, chunkIndex: 0, records, now: LATER } as any);
  assert.equal(chunk.refused.length, 0);
  assert.equal(versions(), n0, 'no new version');
  assert.equal((await sealRun(f.DB, run.run_uid, LATER)).status, 'complete');
  assert.equal((await read(f)).flags.stale_records, 0, 'an unchanged record is not a new version, so nothing reads stale');
});

test('paused publication: removing the list name is refused while a column is served; once unserved, every column reads no_list_name, and resuming does not re-serve by itself', async () => {
  const f = await fixture();
  await source(f, { source_key: LA, source_name: 'Invented open 7747' });
  assert.equal((await column(f, { source_key: LA, column: 'name', destination: 'directory:name', serve: true })).status, 200);
  assert.equal((await column(f, { source_key: LA, column: 'summary', destination: 'fact:description', serve: true })).status, 200);
  const pause = await source(f, { source_key: LA, source_name: null });
  assert.deepEqual([pause.status, pause.body.error, pause.body.names.columns], [409, 'served_columns_not_permitted', ['name', 'summary']]);
  assert.equal(f.db.prepare('SELECT source_name FROM research_source_publication WHERE source_key = ?').get(LA).source_name, 'Invented open 7747', 'nothing changed');
  for (const col of ['name', 'summary']) assert.equal((await column(f, { source_key: LA, column: col, serve: false })).status, 200);
  assert.equal((await source(f, { source_key: LA, source_name: null })).status, 200);
  let body = await read(f);
  assert.deepEqual(body.columns.map((c: any) => [c.column, c.serve, c.serve_now, c.serve_blocked_by]).filter(([c]: any) => ['name', 'summary', 'email'].includes(c)),
    [['name', false, false, 'no_list_name'], ['summary', false, false, 'no_list_name'], ['email', false, false, 'contact_column']]);
  assert.equal((await column(f, { source_key: LA, column: 'name', serve: true })).body.names.reason, 'no_list_name', 'paused: serve is refused');
  // Resume: the list comes back; nothing is served until a person serves it again.
  assert.equal((await source(f, { source_key: LA, source_name: 'Invented open 7747' })).status, 200);
  body = await read(f);
  assert.deepEqual([colOf(body, 'name').serve, colOf(body, 'name').serve_now, colOf(body, 'name').serve_blocked_by], [false, false, null]);
  assert.equal((await column(f, { source_key: LA, column: 'name', serve: true })).status, 200);
  assert.equal(colOf(await read(f), 'name').serve_now, true);
});

test('paused by review: a verdict paused to not allowed and restored flips serve_now back with no rule write', async () => {
  const f = await fixture();
  await source(f, { source_key: LA, source_name: 'Invented open 7747' });
  await column(f, { source_key: LA, column: 'summary', destination: 'fact:description', serve: true });
  const rules = () => JSON.stringify(f.db.prepare('SELECT * FROM research_source_column_rules WHERE source_key = ? ORDER BY column_order').all(LA));
  const auditN = () => audits(f, AUDIT_ACTIONS.column).length + audits(f, AUDIT_ACTIONS.publication).length;
  const r0 = rules(); const a0 = auditN();
  f.db.prepare(`UPDATE research_fund_sources SET verdict = 'not allowed' WHERE source_name = 'Invented open 7747'`).run();
  assert.deepEqual([colOf(await read(f), 'summary').serve_now, colOf(await read(f), 'summary').serve_blocked_by], [false, 'verdict_not_allowed']);
  f.db.prepare(`UPDATE research_fund_sources SET verdict = 'republish allowed' WHERE source_name = 'Invented open 7747'`).run();
  assert.deepEqual([colOf(await read(f), 'summary').serve_now, colOf(await read(f), 'summary').serve_blocked_by], [true, null]);
  assert.equal(rules(), r0); assert.equal(auditN(), a0, 'the read writes nothing, pause and resume included');
});

/* S08's finding on #10143: a source that states an earlier version again. The store keeps one row per stated hash, so
 * the restated version is the older row; "current" follows what the source stated last, not the newest id. */

/** State one LA row again under a stated hash it already has (or a new one), in a fresh run. */
async function restate(f: F, row: Record<string, unknown>, hash: string, key: string) {
  const records = [{ ...recordOf(LA, row), stated_row_hash: hash }];
  const manifest = { sources: [{ source_key: LA, columns: COLUMNS_A, expected_records: 1, expected_cells: COLUMNS_A.length, digest: await membershipDigest(records) }] };
  const run = await openRun(f.DB, { idempotencyKey: `synthetic-7747-restate-${key}-${n}`, actorUserId: SUPER, payloadSha256: 'c'.repeat(64), hashRecipeId: null,
    manifest: manifest as any, columnClasses: { [LA]: classes[LA] } as any, now: LATER });
  const chunk = await writeChunk(f.DB, { JWT_SECRET, ENVIRONMENT: 'test' } as any, { runUid: run.run_uid, chunkIndex: 0, records, now: LATER } as any);
  assert.equal(chunk.refused.length, 0, JSON.stringify(chunk.refused));
  assert.equal((await sealRun(f.DB, run.run_uid, LATER)).status, 'complete');
}

test('S08: a source that states an earlier version again reads that version, its flags and its check, not the newer row', async () => {
  const f = await fixture();
  const X = { ...A[1], summary: `Write to desk-${MARK}@example.com` };
  const Y = { ...A[1], summary: `Clean prose ${MARK}` };
  const recompute = () => su(f, 'POST', '/rules/flags/recompute', { source_key: LA });
  await recompute();
  await restate(f, X, 'h-r2-x', 'x1'); await recompute();
  assert.equal(colOf(await read(f), 'summary').cells_not_eligible_to_serve, 3, 'X carries an email');
  await restate(f, Y, 'h-r2-y', 'y1'); await recompute();
  assert.equal(colOf(await read(f), 'summary').cells_not_eligible_to_serve, 2, 'Y is clean');
  const versions = () => (f.db.prepare('SELECT COUNT(*) AS n FROM research_source_records WHERE source_key = ? AND provider_record_id = ?').get(LA, 'r2') as any).n;
  const before = versions();
  await restate(f, X, 'h-r2-x', 'x2');
  assert.equal(versions(), before, 'X again is no new row: the store keeps the older one');
  const body = await read(f);
  assert.deepEqual([colOf(body, 'summary').cells_not_eligible_to_serve, body.flags.stale_records], [3, 0],
    'the source states X: X is current, its flags count, and a pass has read it');
});

test('S08: a restated version no pass ever read is stale, and its flags count only once a pass reads it', async () => {
  const f = await fixture();
  const P = { ...A[1], summary: `Write to desk-${MARK}@example.com` };
  const Q = { ...A[1], summary: `Clean prose ${MARK}` };
  await su(f, 'POST', '/rules/flags/recompute', { source_key: LA });
  await restate(f, P, 'h-r2-p', 'p1');
  await restate(f, Q, 'h-r2-q', 'q1');
  await su(f, 'POST', '/rules/flags/recompute', { source_key: LA });
  let body = await read(f);
  assert.deepEqual([colOf(body, 'summary').cells_not_eligible_to_serve, body.flags.stale_records], [2, 0], 'Q read, P never was');
  await restate(f, P, 'h-r2-p', 'p2');
  body = await read(f);
  assert.deepEqual([colOf(body, 'summary').cells_not_eligible_to_serve, body.flags.stale_records, body.flags.checked_records], [2, 1, 3],
    'P is current again but unread: the counts are behind and the read says so');
  await su(f, 'POST', '/rules/flags/recompute', { source_key: LA });
  body = await read(f);
  assert.deepEqual([colOf(body, 'summary').cells_not_eligible_to_serve, body.flags.stale_records], [3, 0]);
});

test('S08: a run that refuses a restated earlier version does not make it current', async () => {
  const f = await fixture();
  const X = { ...A[1], summary: `Write to desk-${MARK}@example.com` };
  const Y = { ...A[1], summary: `Clean prose ${MARK}` };
  await restate(f, X, 'h-r2-x', 'rx1');
  await restate(f, Y, 'h-r2-y', 'ry1');
  await su(f, 'POST', '/rules/flags/recompute', { source_key: LA });
  assert.equal(colOf(await read(f), 'summary').cells_not_eligible_to_serve, 2, 'Y is current and clean');
  // A later run states X but the row is refused: the store records the statement with outcome 'refused', the newest
  // run_records row for X. A refused statement is not the source stating X, so Y stays current.
  const last = f.db.prepare(`SELECT * FROM research_source_runs ORDER BY rowid DESC LIMIT 1`).get() as any;
  const copy = { ...last, uid: 'run-refused-x', idempotency_key: 'synthetic-7747-refused-x' };
  const cols = Object.keys(copy);
  f.db.prepare(`INSERT INTO research_source_runs (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map((k) => copy[k]));
  f.db.prepare(`INSERT INTO research_source_run_records (run_uid, source_key, provider_record_id, stated_row_hash, outcome, refusal_code, chunk_index)
    VALUES ('run-refused-x', ?, 'r2', 'h-r2-x', 'refused', 'synthetic_refusal', 0)`).run(LA);
  const body = await read(f);
  assert.deepEqual([colOf(body, 'summary').cells_not_eligible_to_serve, body.flags.stale_records], [2, 0],
    'a refused restatement leaves Y current, checked and clean');
});

test('#10218: a recompute retried after a restated earlier version writes no flag and no check row, and a further restatement keeps it checked', async () => {
  const f = await fixture();
  const P = { ...A[1], summary: `Write to desk-${MARK}@example.com` };
  const Q = { ...A[1], summary: `Clean prose ${MARK}` };
  const recompute = () => su(f, 'POST', '/rules/flags/recompute', { source_key: LA });
  const checks = () => JSON.stringify(f.db.prepare('SELECT record_id, rule_version, checked_at FROM research_source_flag_checks ORDER BY record_id, rule_version').all());
  await recompute();
  await restate(f, P, 'h-r2-p', 'rp1');
  await restate(f, Q, 'h-r2-q', 'rq1');
  await recompute();
  await restate(f, P, 'h-r2-p', 'rp2');
  assert.equal((await read(f)).flags.stale_records, 1, 'P is current again and no pass under this rule version has read it');
  const first = await recompute();
  assert.equal(first.status, 200);
  let body = await read(f);
  assert.deepEqual([colOf(body, 'summary').cells_not_eligible_to_serve, body.flags.stale_records], [3, 0], 'the recheck reads P');
  const before = JSON.stringify([checks(), flagsOf(f), audits(f, AUDIT_ACTIONS.flags)]);
  const again = await recompute();
  assert.deepEqual([again.status, again.body.inserted, again.body.found], [200, 0, first.body.found]);
  assert.equal(JSON.stringify([checks(), flagsOf(f), audits(f, AUDIT_ACTIONS.flags)]), before, 'the retry writes no flag, no check row, no audit row');
  await restate(f, P, 'h-r2-p', 'rp3');
  body = await read(f);
  assert.deepEqual([colOf(body, 'summary').cells_not_eligible_to_serve, body.flags.stale_records, checks()], [3, 0, JSON.parse(before)[0]],
    'P stated a third time is the same version, already checked');
});

/* The whole contract, table-driven (S22's 100-task list 011, 012 and 015): every destination, every kind, and money
 * text against a control that is not money. */

test('every destination: a fact column serves under a cite-only list, prose is refused, contact goes only to held privately', async () => {
  const f = await fixture();
  await source(f, { source_key: LA, source_name: 'Invented cite 7747' });
  for (const d of DESTINATIONS) {
    const fact = await column(f, { source_key: LA, column: 'website', destination: d, serve: true });
    const prose = await column(f, { source_key: LA, column: 'summary', destination: d, serve: true });
    const contact = await column(f, { source_key: LA, column: 'email', destination: d, serve: false });
    if (d === HELD_PRIVATELY) {
      assert.deepEqual([fact.status, fact.body.error, prose.status, prose.body.error, contact.status], [422, 'serve_needs_destination', 422, 'serve_needs_destination', 200], d);
      continue;
    }
    assert.deepEqual([fact.status, colOf(await read(f), 'website').serve_now], [200, true], `${d}: a fact serves under cite only`);
    assert.deepEqual([prose.status, prose.body.error], [422, 'serve_not_permitted'], `${d}: prose needs republish`);
    assert.deepEqual([contact.status, contact.body.error], [422, 'destination_not_for_contact'], `${d}: contact is never placed`);
    assert.equal((await column(f, { source_key: LA, column: 'website', serve: false })).status, 200);
  }
  assert.equal(ruleOf(f, LA, 'email').destination, HELD_PRIVATELY, 'the contact column never left held privately');
});

test('every kind: the four that can be created or linked are accepted alone; the three that cannot are refused by name', async () => {
  const f = await fixture();
  for (const k of KINDS) {
    const r = await source(f, { source_key: LA, allowed_kinds: [k] });
    if ((PROMOTABLE_KINDS as readonly string[]).includes(k)) assert.deepEqual([r.status, r.body.allowed_kinds], [200, [k]], k);
    else assert.deepEqual([r.status, r.body.error, r.body.names.kinds], [400, 'kinds_invalid', [k]], k);
  }
  assert.deepEqual([...PROMOTABLE_KINDS].sort(), ['accelerator', 'manager', 'resource', 'vehicle']);
});

test('money text: a symbol against its heading is flagged; plain words in a money column and an amount in prose are not', async () => {
  const f = await fixture();
  await stageVersions(f, [{ ...A[1], 'Cheque (USD)': 'Undisclosed', summary: `Raised $5M last year ${MARK}` }], 'money');
  await su(f, 'POST', '/rules/flags/recompute', { source_key: LA });
  const money = new Set(Object.values(COMPUTED_FLAGS).filter((c) => [COMPUTED_FLAGS.twoUnits, COMPUTED_FLAGS.symbolHeading, COMPUTED_FLAGS.trailingQuestion].includes(c as any)));
  const byRec = (rec: string) => flagsOf(f).filter((x) => x.rec === rec && money.has(x.code)).map((x) => [x.col, x.code]);
  assert.deepEqual(byRec('r1'), [['Cheque (USD)', COMPUTED_FLAGS.symbolHeading]], '€2M under a USD heading');
  assert.deepEqual(byRec('r2'), [], 'plain words in the money column and $5M in prose: no money flag on either r2 version');
});
