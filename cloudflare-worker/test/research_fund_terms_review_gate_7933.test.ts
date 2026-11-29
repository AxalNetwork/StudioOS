/**
 * D7933 (#7933) — a fund list with no terms review row is withheld, like a list whose verdict is
 * `not allowed`, in every shared catalogue read (#7740 Q4 A). Reviewed lists that permit serving
 * (`republish allowed`, `cite only`) keep every field they had.
 *
 * Offline: the fully migrated SQLite schema (`_storage_schema.ts`), the real routes and services, and
 * synthetic rows only. No production content is read. Four invented lists:
 *   PERMIT  cite only           served
 *   OPEN    republish allowed   served
 *   DOWN    not allowed         withheld, 410 as before (D597)
 *   UNREV   no review row       withheld (was served by D597's fallback)
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/research_fund_terms_review_gate_7933.test.ts
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import research from '../src/routes/research.ts';
import shortlist from '../src/routes/research_fund_shortlist.ts';
import { SERVED_FUNDS, getFund, listDirectory, parseDirectoryQuery } from '../src/services/researchFundDirectory.ts';
import { loadVehicleFacts, withheldSourceOf } from '../src/services/researchFundProfile.ts';
import { readFundStatements } from '../src/services/researchFundObservations.ts';
import { publicRecordFor } from '../src/services/researchMyFunds.ts';
import { readFundAggregates } from '../src/routes/research_overview.ts';
import { SOURCE_WITHHELD_NOT_REVIEWED, isServingVerdict, servedSource } from '../src/services/researchFundTermsGate.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';
import { d1Over } from './_d1_sqlite.mjs';

after(removeMigratedDatabases);

const SECRET = 'synthetic-7933-only-not-a-real-secret'.repeat(2);
const PERMIT = 'Synthetic Ledger of Cited Funds';
const OPEN = 'Synthetic Open Fund Notes';
const DOWN = 'Synthetic Withdrawn Fund Sheet';
const UNREV = 'Synthetic Unreviewed Fund Table';
const SENTINEL = 'UNREVIEWED_VALUE_MUST_NOT_ESCAPE';

const app = new Hono<any>().route('/api/research/fund-shortlist', shortlist).route('/api/research', research);
app.onError((error, c) => c.json({ detail: error.message }, (AUTH_ERROR_STATUSES[error.message] || 500) as any));

function fixture() {
  const db = migratedDatabase();
  db.exec("INSERT INTO users(id,name,email,role) VALUES (1,'Synthetic Owner','owner@example.invalid','founder')");
  db.exec(`INSERT INTO research_fund_sources(source_name,title,published_url,terms_status,terms_quote,evidence_url,evidence,verdict,verdict_reason,reviewed_on) VALUES
    ('${PERMIT}','Cited','https://cited.example.invalid','not found',NULL,NULL,'synthetic','cite only','Cite only','2026-11-28'),
    ('${OPEN}','Open','https://open.example.invalid','found','Reuse is welcome.','https://open.example.invalid/terms','synthetic','republish allowed','Allowed','2026-11-28'),
    ('${DOWN}','Withdrawn','https://down.example.invalid','found','No reuse.','https://down.example.invalid/terms','synthetic','not allowed','Withdrawn for its terms','2026-11-28')`);
  const ins = db.prepare(`INSERT INTO research_fund_directory(uid,name,hq,sector_focus,fund_year,fund_size_cents,fund_size_currency,source_name,source_url,as_of,record_kind)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
  ins.run('permit-1', 'Cited Fund One', 'Berlin', 'Fintech', 2021, 30_000_000_00, 'EUR', PERMIT, 'https://row.example.invalid/p1', '2026-11-20', 'vehicle');
  ins.run('permit-2', 'Cited Fund Two', 'Paris', 'Climate', 2022, null, null, PERMIT, 'https://row.example.invalid/p2', '2026-11-20', 'vehicle');
  ins.run('open-1', 'Open Fund One', 'London', 'Health', 2020, 60_000_000_00, 'EUR', OPEN, 'https://row.example.invalid/o1', '2026-11-20', 'manager');
  ins.run('down-1', `${SENTINEL} down`, 'Madrid', 'Fintech', 2019, 70_000_000_00, 'EUR', DOWN, 'https://row.example.invalid/d1', '2026-11-20', 'vehicle');
  ins.run('unrev-1', `${SENTINEL} one`, `${SENTINEL} HQ`, 'Fintech', 2021, 40_000_000_00, 'EUR', UNREV, 'https://row.example.invalid/u1', '2026-11-20', 'vehicle');
  ins.run('unrev-2', `${SENTINEL} two`, 'Rome', 'Fintech', 2023, 80_000_000_00, 'EUR', UNREV, 'https://row.example.invalid/u2', '2026-11-20', 'vehicle');
  // A statement an unreviewed list makes about a served row is withheld too: no bypass through the statement store.
  db.exec(`INSERT INTO research_fund_vehicle_facts(fund_uid,field,value_text,source_name,source_url,reported_on,imported_on) VALUES
    ('permit-1','manager_name','${SENTINEL} manager','${UNREV}','https://row.example.invalid/u-fact','2026-11-01','2026-11-20'),
    ('open-1','manager_name','Open Manager Partners','${OPEN}','https://row.example.invalid/o-fact','2026-11-01','2026-11-20')`);
  // An old uid that moved to a withheld row must not open it.
  db.exec("INSERT INTO research_fund_directory_uid_moves(old_uid,new_uid,moved_on) VALUES ('retired-unrev','unrev-1','2026-11-20')");
  return { db, env: { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any };
}

async function call(env: any, method: string, path: string, body?: unknown) {
  const token = await new SignJWT({ user_id: 1, role: 'founder' }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
  const res = await app.request(path, {
    method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, env);
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) as any };
}

test('the gate: only a review row with a permitting verdict serves a list; every other state withholds it', () => {
  assert.equal(isServingVerdict('republish allowed'), true);
  assert.equal(isServingVerdict('cite only'), true);
  assert.equal(isServingVerdict('not allowed'), false);
  assert.equal(isServingVerdict(undefined), false);
  assert.equal(isServingVerdict(null), false);
  assert.match(SERVED_FUNDS, /\bEXISTS \(SELECT 1 FROM research_fund_sources/);
  assert.doesNotMatch(SERVED_FUNDS, /NOT EXISTS/);
});

test('SERVED_FUNDS itself: reviewed lists served, a missing review row and not allowed withheld', () => {
  const f = fixture();
  try {
    const uids = f.db.prepare(`SELECT uid FROM ${SERVED_FUNDS} AS f ORDER BY uid`).all().map((r: any) => r.uid);
    assert.deepEqual(uids, ['open-1', 'permit-1', 'permit-2']);
    // A sources table that cannot be read fails the read; it never serves every list.
    f.db.exec('DROP TABLE research_fund_sources');
    assert.throws(() => f.db.prepare(`SELECT uid FROM ${SERVED_FUNDS} AS f`).all());
  } finally { f.db.close(); }
});

test('directory list: rows, total, facets and coverage count only the reviewed lists; the withheld are counted, never named', async () => {
  const f = fixture();
  try {
    const r = await call(f.env, 'GET', '/api/research/fund-directory?limit=100');
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.body.items.map((i: any) => i.uid).sort(), ['open-1', 'permit-1', 'permit-2']);
    assert.equal(r.body.total, 3);
    assert.equal(r.body.coverage.total, 3);
    assert.deepEqual(r.body.sources.map((s: any) => s.name).sort(), [OPEN, PERMIT].sort());
    assert.equal(r.body.facets.vintage.reduce((t: number, v: any) => t + v.count, 0), 3);
    assert.equal(r.body.facets.size_band.reduce((t: number, v: any) => t + v.count, 0) + r.body.facets.size_not_comparable, 3);
    assert.equal(r.body.facets.kind.reduce((t: number, v: any) => t + v.count, 0), 3);
    assert.deepEqual(r.body.unreviewed_withheld, { lists: 1, funds: 2, reason: SOURCE_WITHHELD_NOT_REVIEWED });
    assert.deepEqual(r.body.removed_sources.map((s: any) => [s.name, s.funds_withheld]), [[DOWN, 1]]);
    assert.doesNotMatch(r.text, new RegExp(SENTINEL));
    assert.doesNotMatch(r.text, new RegExp(UNREV));
    // Reviewed rows keep their fields and cite their list.
    const p1 = r.body.items.find((i: any) => i.uid === 'permit-1');
    assert.equal(p1.fund_size_cents, 30_000_000_00);
    assert.equal(p1.source.verdict, 'cite only');
    assert.equal(r.body.items.find((i: any) => i.uid === 'open-1').source.verdict, 'republish allowed');
  } finally { f.db.close(); }
});

test('directory: no bypass through a filter, the search, the statement store or the size facet', async () => {
  const f = fixture();
  try {
    for (const qs of [`?q=${encodeURIComponent(SENTINEL)}`, '?focus=none', '?vintage=2023', '?size_band=50-100', '?kind=vehicle', '?hq_country=none']) {
      const r = await call(f.env, 'GET', `/api/research/fund-directory${qs}`);
      assert.equal(r.status, 200, `${qs}: ${r.text}`);
      assert.ok(!r.body.items.some((i: any) => String(i.uid).startsWith('unrev') || i.uid === 'down-1'), qs);
      assert.doesNotMatch(r.text, new RegExp(SENTINEL), qs);
    }
    // The unreviewed list's manager statement about a served row never matches the search or counts as coverage.
    const q = await call(f.env, 'GET', `/api/research/fund-directory?q=${encodeURIComponent(`${SENTINEL} manager`)}`);
    assert.equal(q.body.total, 0);
    const all = await call(f.env, 'GET', '/api/research/fund-directory');
    assert.equal(all.body.coverage.mandate.manager, 1, 'only the open list\'s manager statement');
    // The service read used by Capital relationships' match read is the same.
    const dir = await listDirectory(f.env, parseDirectoryQuery(() => undefined));
    assert.equal(dir.total, 3);
  } finally { f.db.close(); }
});

test('profile: a fund of an unreviewed list answers 410 withheld with no field of its own; not allowed keeps its 410', async () => {
  const f = fixture();
  try {
    const u = await call(f.env, 'GET', '/api/research/fund-directory/unrev-1');
    assert.equal(u.status, 410, u.text);
    assert.equal(u.body.error, 'source_withdrawn');
    assert.equal(u.body.removed.withheld, 'not_reviewed');
    assert.equal(u.body.removed.verdict, null);
    assert.equal(u.body.reason, SOURCE_WITHHELD_NOT_REVIEWED);
    assert.doesNotMatch(u.text, new RegExp(SENTINEL));
    // A moved uid that lands on a withheld row is withheld too.
    const moved = await call(f.env, 'GET', '/api/research/fund-directory/retired-unrev');
    assert.equal(moved.status, 410);
    assert.doesNotMatch(moved.text, new RegExp(SENTINEL));

    const d = await call(f.env, 'GET', '/api/research/fund-directory/down-1');
    assert.equal(d.status, 410);
    assert.equal(d.body.error, 'source_withdrawn');
    assert.equal(d.body.removed.verdict, 'not allowed');
    assert.equal(d.body.removed.withheld, undefined, 'the not-allowed answer is unchanged');
    assert.match(d.body.reason, /^This fund's list was taken down\. Withdrawn for its terms$/);

    const p = await call(f.env, 'GET', '/api/research/fund-directory/permit-1');
    assert.equal(p.status, 200, p.text);
    assert.equal(p.body.item.name, 'Cited Fund One');
    // The unreviewed list's statement about this served row is not one of its proposed facts.
    assert.equal(p.body.item.proposed.manager_name.status, 'not_recorded');
    assert.doesNotMatch(p.text, new RegExp(SENTINEL));
    assert.equal((await call(f.env, 'GET', '/api/research/fund-directory/nobody')).status, 404);
  } finally { f.db.close(); }
});

test('statement stores: vehicle facts and statements of an unreviewed list are not read', async () => {
  const f = fixture();
  try {
    const facts = await loadVehicleFacts(f.env, ['permit-1', 'open-1']);
    assert.equal(facts.get('permit-1'), undefined);
    assert.equal(facts.get('open-1')?.get('manager_name')?.value_text, 'Open Manager Partners');
    const st = await readFundStatements(f.env, ['permit-1', 'open-1']);
    assert.equal(st.get('permit-1'), undefined);
    assert.equal(st.get('open-1')?.current.length, 1);
  } finally { f.db.close(); }
});

test('Overview: the fund totals and list counts are the reviewed lists only', async () => {
  const f = fixture();
  try {
    const agg = await readFundAggregates(f.env);
    assert.equal(agg.total, 3);
    assert.deepEqual(agg.lists.map((l) => l.name).sort(), [OPEN, PERMIT].sort());
    assert.equal(agg.vintages.reduce((t, v) => t + v.funds, 0), 3);
  } finally { f.db.close(); }
});

test('saved references: a saved link reads withheld, a shortlist save and an add are refused, nothing is written', async () => {
  const f = fixture();
  try {
    const rec = await publicRecordFor(f.env, 'unrev-1');
    assert.equal(rec.state, 'withdrawn');
    assert.match((rec as any).reason, /no terms review/);
    assert.equal(rec.record, null);
    assert.equal((await publicRecordFor(f.env, 'permit-1')).state, 'ok');
    assert.equal((await publicRecordFor(f.env, 'down-1')).state, 'withdrawn');

    assert.deepEqual(await withheldSourceOf(f.env, 'unrev-1'), { source_name: UNREV, review: null });
    assert.equal((await withheldSourceOf(f.env, 'down-1'))?.review?.verdict, 'not allowed');
    assert.equal(await withheldSourceOf(f.env, 'permit-1'), null);

    const save = await call(f.env, 'POST', '/api/research/fund-shortlist', { catalogue_ids: ['permit-1', 'unrev-2'], request_id: 'request-7933-a' });
    assert.equal(save.status, 410, save.text);
    assert.equal(save.body.error ?? save.body.code, 'source_withdrawn');
    assert.equal(save.body.withdrawals[0].removed.withheld, 'not_reviewed');
    assert.doesNotMatch(save.text, new RegExp(SENTINEL));
    const ok = await call(f.env, 'POST', '/api/research/fund-shortlist', { catalogue_ids: ['permit-1'], request_id: 'request-7933-b' });
    assert.equal(ok.status, 201, ok.text);

    const add = await call(f.env, 'POST', '/api/research/funds', { name: 'My note on it', catalogue_uid: 'unrev-1' });
    assert.equal(add.status, 410, add.text);
    assert.equal(add.body.removed.withheld, 'not_reviewed');
    const downAdd = await call(f.env, 'POST', '/api/research/funds', { name: 'My note on it', catalogue_uid: 'down-1' });
    assert.equal(downAdd.status, 410);
    assert.equal(downAdd.body.removed.verdict, 'not allowed');
    const n = Number((f.db.prepare("SELECT COUNT(*) AS n FROM research_funds WHERE catalogue_uid IN ('unrev-1','unrev-2','down-1')").get() as any).n);
    assert.equal(n, 0);
  } finally { f.db.close(); }
});

test('getFund, the read the profile, saved links and record identity share, withholds every unserved row', async () => {
  const f = fixture();
  try {
    for (const uid of ['unrev-1', 'unrev-2', 'retired-unrev', 'down-1']) {
      const a = await getFund(f.env, uid);
      assert.ok(a?.removed && !a.item, uid);
    }
    assert.ok((await getFund(f.env, 'open-1'))?.item);
  } finally { f.db.close(); }
});

// Every consumer the issue names reads fund rows only through SERVED_FUNDS or the gate itself, so none has
// a query of its own that could serve an unreviewed list. The behaviour above runs the shared reads; this
// pins that Sectors, Markets, Raise, Capital relationships, comparison and organisations use them.
const SRC = new URL('../src/', import.meta.url).pathname;
const read = (p: string) => readFileSync(join(SRC, p), 'utf8');
const CONSUMERS: Array<[string, RegExp]> = [
  ['routes/research_sectors.ts', /FROM \$\{SERVED_FUNDS\}/],
  ['routes/research_markets.ts', /FROM \$\{SERVED_FUNDS\}/],
  ['routes/research_overview.ts', /FROM \$\{SERVED_FUNDS\}/],
  ['services/raiseWriters.ts', /FROM \$\{SERVED_FUNDS\}/],
  ['services/records/raise.ts', /FROM \$\{SERVED_FUNDS\}/],
  ['services/raiseCycle.ts', /FROM \$\{SERVED_FUNDS\}/],
  ['services/capRelReads.ts', /listDirectory\(env, q\)/],
  ['services/researchOrganizations.ts', /FROM \$\{SERVED_FUNDS\}/],
  ['services/researchMyFunds.ts', /\$\{SERVED_FUNDS\}/],
  ['routes/research_project_comparisons.ts', /servedSource\('d\.source_name'\)/],
];

test('every named consumer reads through the shared gate', () => {
  for (const [file, pattern] of CONSUMERS) assert.match(read(file), pattern, file);
});

test('no Worker file keeps a serving gate of its own that only refuses not allowed', () => {
  const files: string[] = [];
  const walk = (d: string) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (p.endsWith('.ts')) files.push(p); } };
  walk(SRC);
  // The D597 fallback: NOT EXISTS (… research_fund_sources … verdict = 'not allowed') serves a list with no review row.
  const fallback = /NOT EXISTS\s*\(\s*SELECT 1 FROM research_fund_sources[^)]*verdict = 'not allowed'/;
  assert.deepEqual(files.filter((p) => fallback.test(readFileSync(p, 'utf8'))).map((p) => p.slice(SRC.length)), []);
  assert.match(servedSource('x.source_name'), /tg\.source_name = x\.source_name AND tg\.verdict IN \('republish allowed', 'cite only'\)/);
});
