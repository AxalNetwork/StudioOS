/** D547 — real SQLite over the declared directory and MI migrations. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { stripForeignKeys } from './_baseline.mjs';
import { d1Over } from './_d1_sqlite.mjs';

import researchSectors, { sectorPeriods } from '../src/routes/research_sectors.ts';
import { EUR_SOURCE } from '../src/services/researchFundDirectory.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const MIGRATIONS = resolve(ROOT, 'cloudflare-worker/sql/migrations');
const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';

function migration(prefix: string): string {
  const file = readdirSync(MIGRATIONS).find((f) => f.startsWith(`${prefix}_`)) as string;
  return readFileSync(resolve(MIGRATIONS, file), 'utf8');
}
function tableFrom(prefix: string, table: string): string {
  const file = readdirSync(MIGRATIONS).find((f) => f.startsWith(`${prefix}_`)
    && readFileSync(resolve(MIGRATIONS, f), 'utf8').includes(`CREATE TABLE IF NOT EXISTS ${table}`)) as string;
  assert.ok(file, `no migration ${prefix} declares ${table}`);
  const sql = readFileSync(resolve(MIGRATIONS, file), 'utf8');
  const start = sql.indexOf(`CREATE TABLE IF NOT EXISTS ${table}`);
  assert.ok(start >= 0, `migration ${prefix} no longer declares ${table}`);
  // The statement ends at the first ");" that closes a line, not one inside a
  // quoted default ('CC0 (Wikidata data); ...').
  const end = sql.slice(start).search(/\);\s*(\n|$)/);
  return stripForeignKeys(sql.slice(start, start + end + 2));
}

function freshDb() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, role TEXT NOT NULL, founder_id INTEGER,
    is_active INTEGER NOT NULL DEFAULT 1, jwt_min_iat INTEGER, name TEXT, email TEXT);`);
  db.prepare('INSERT INTO users (id, role) VALUES (1, ?)').run('founder');
  db.exec(tableFrom('228', 'research_company_directory'));
  db.exec(migration('375'));
  // D7834: the served rows read the review ledger (D7819) and two columns later migrations add (405, D7175).
  db.exec('ALTER TABLE research_company_directory ADD COLUMN sic_codes TEXT; ALTER TABLE research_company_directory ADD COLUMN website_verified_at TEXT;');
  db.exec(migration('202611200052_7819'));
  db.exec(tableFrom('229', 'research_market_directory'));
  db.exec(tableFrom('365', 'research_fund_directory'));
  // D7744: each row's own size currency and record kind (migration 202611270508_7744), stamped for the listed lists.
  db.exec(`CREATE TABLE IF NOT EXISTS research_fund_directory_reports (fund_uid TEXT NOT NULL, period TEXT NOT NULL, report_date TEXT, fund_size_cents INTEGER, source_url TEXT NOT NULL, PRIMARY KEY (fund_uid, period));`);
  db.exec(readFileSync(new URL('../sql/migrations/202611270508_7744_research_fund_size_currency_and_kind.sql', import.meta.url), 'utf8'));
  db.exec(migration('406')); // D597: fund rows are read only through the terms review
  // D7933: a list is served only with a permitting terms review; the synthetic 'EuroTech' list is given one.
  db.exec(`INSERT INTO research_fund_sources (source_name, title, terms_status, evidence, verdict, verdict_reason, reviewed_on)
    VALUES ('EuroTech', 'EuroTech', 'not found', 'synthetic', 'cite only', 'synthetic review', '2026-09-29')`);
  db.exec(tableFrom('136', 'signals'));
  db.exec(migration('376'));
  db.exec(tableFrom('037', 'market_intel_rows'));
  db.exec(tableFrom('037', 'market_intel_indexes'));
  db.exec(migration('379'));
  // D7707 (what a row measures) and D7708 (the window and mix an index point stores).
  db.exec(migration('202611191833_7707'));
  db.exec(migration('202611220337_7708'));

  const m = db.prepare(`INSERT INTO research_market_directory (slug, name, company_count, source_name, source_boundary, as_of)
                        VALUES (?, ?, ?, 'Axal', 'supplied', '2026-09-30')`);
  m.run('fintech', 'FinTech', 900);
  m.run('autotech', 'AutoTech', 300);
  m.run('fashion', 'Fashion', 50);
  m.run('payments', 'Payments', 10);

  const c = db.prepare(`INSERT INTO research_company_directory (uid, name, website, country, sector, source_url, as_of)
                        VALUES (?, ?, 'https://x.example', ?, ?, 'https://wikidata.example', '2026-09-30')`);
  c.run('c1', 'Alpha Bank', 'United Kingdom', 'bank');
  c.run('c2', 'Beta Pay', 'United States', 'financial services');
  c.run('c3', 'Gamma Motors', 'Japan', 'automotive industry');
  c.run('c4', 'Delta Group', 'United Kingdom', 'conglomerate');
  c.run('c5', 'Epsilon Fin', 'Not recorded', 'fintech');

  const f = db.prepare(`INSERT INTO research_fund_directory (uid, name, hq, sector_focus, fund_size_cents, source_name, source_url, as_of)
                        VALUES (?, ?, ?, ?, ?, 'EuroTech', 'https://sheet.example', '2026-09-29')`);
  f.run('f1', 'Small Fin Fund', 'UK', 'Fintech · B2B', 1_000);
  f.run('f2', 'Big Fin Fund', 'Bay Area, Israel', 'Insurtech, Fintech', 9_000);
  f.run('f3', 'Generalist Fund', 'Germany', 'Generalist', 5_000);
  f.run('f4', 'Nowhere Fund', 'Global', 'Mobility', null);

  const s = db.prepare(`INSERT INTO signals (id, type, title, thesis, region, country, sector, niche, market_cap_band, tags, status, advisor_note, rank_score)
                        VALUES (?, 'x', ?, 't', 'r', ?, 'Financial Services', 'n', 'mid', ?, ?, 'SECRET ADVISOR NOTE', ?)`);
  s.run('s1', 'Payments rails', 'United Kingdom', '["payments","fintech"]', 'active', 2);
  s.run('s2', 'Archived fintech', 'United Kingdom', '["fintech"]', 'archived', 3);
  s.run('s3', 'Ops software', 'United States', '["vertical-saas"]', 'active', 1);
  // D7744: a row moved onto the euro list by hand carries the currency that list stamps on insert.
  db.prepare(`UPDATE research_fund_directory SET source_name = ?, fund_size_currency = 'EUR' WHERE uid = ?`).run(EUR_SOURCE, 'f1');
  db.prepare('UPDATE signals SET build_opportunity = ?, why_now = ?, confidence_score = ? WHERE id = ?').run('{"headline":"Payment reconciliation","wedge":"Reconcile","icp":"Treasurers","risks":"Integration"}', 'New rails', 82, 's1');
  return db;
}


const app = new Hono();
app.route('/api/research', researchSectors as any);
app.onError((err: any, c) => c.json({ error: err.message }, (AUTH_ERROR_STATUSES[err.message] || 500) as any));
async function get(db: DatabaseSync, path: string, signedIn = true, wrap?: (binding: any) => any) {
  const headers: Record<string, string> = {};
  if (signedIn) headers.Authorization = `Bearer ${await new SignJWT({ user_id: 1 }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET))}`;
  const binding = d1Over(db);
  const res = await app.fetch(new Request(`http://test/api/research${path}`, { headers }),
    { JWT_SECRET, ENVIRONMENT: 'development', DB: wrap ? wrap(binding) : binding } as any);
  return { status: res.status, body: await res.json() as any };
}
function seedIndex(db: DatabaseSync) {
  const periods = sectorPeriods();
  const insert = db.prepare(`INSERT INTO market_intel_indexes
    (sector, period_key, dimension, value, delta_pct, source_count, computed_at, basis) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  insert.run('Fintech / DeFi', periods.at(-1), 'research', 62, 4, 2, '2026-10-05T09:00:00Z', 'live');
  // D7708 — the newest point stores its window and the mix the score used; the older points were written before D7708.
  db.prepare(`UPDATE market_intel_indexes SET window_start = ?, window_end = ?, source_mix_json = ?
    WHERE sector = 'Fintech / DeFi' AND period_key = ? AND dimension = 'research'`).run(
    '2026-09-05T09:00:00.000Z', '2026-10-05T09:00:00.000Z', JSON.stringify({
      window_start: '2026-09-05T09:00:00.000Z', window_end: '2026-10-05T09:00:00.000Z', context_only: false,
      entries: [
        { source_key: 'openalex', share: 0.75, observations: 3, scope: 'sector', coverage_area: null, period_from: '2026-09-01/2026-10-01', period_to: '2026-09-05/2026-10-05' },
        { source_key: 'crossref', share: 0.25, observations: 1, scope: 'sector', coverage_area: null, period_from: null, period_to: null },
      ],
    }), periods.at(-1));
  insert.run('Fintech / DeFi', periods.at(-3), 'research', 50, null, 1, '2026-08-31T09:00:00Z', 'live');
  insert.run('Fintech / DeFi', periods.at(-2), 'research', 99, 20, 2, '2026-09-30T09:00:00Z', 'stub');
  insert.run('Fintech / DeFi', periods.at(-1), 'capital', 99, null, 2, '2026-10-05T09:00:00Z', null);
  insert.run('Fintech / DeFi', periods.at(-1), 'supply', 88, null, 0, '2026-10-05T09:00:00Z', 'live');
  insert.run('Cybersecurity', periods.at(-1), 'research', 91, null, 2, '2026-10-05T09:00:00Z', 'live');
  const row = db.prepare(`INSERT INTO market_intel_rows (sector, source_key, metric_key, metric_value, ts, citation_url)
    VALUES ('Fintech / DeFi', ?, 'research', 0.5, ?, ?)`);
  row.run('openalex', `${periods.at(-1)}-02T09:00:00Z`, 'https://api.openalex.org/works');
  row.run('openalex', `${periods.at(-1)}-03T09:00:00Z`, 'https://api.openalex.org/works');
  row.run('crossref', `${periods.at(-1)}-04T09:00:00Z`, 'https://api.crossref.org/works');
  row.run('openalex', `${periods.at(-1)}-05T09:00:00Z`, 'https://axal.vc/market-intel/sources/openalex');
  row.run('arxiv', `${periods.at(-1)}-05T09:00:00Z`, '');
  return periods;
}

test('both sector routes require sign-in before touching directory data', async () => {
  const db = freshDb();
  for (const path of ['/sectors', '/sectors/fintech-defi']) assert.equal((await get(db, path, false)).status, 401);
});
test('the index returns all twelve sectors and counts through the crosswalk, without double-counting funds', async () => {
  const r = await get(freshDb(), '/sectors');
  assert.equal(r.status, 200);
  assert.equal(r.body.total, 12);
  const fin = r.body.items.find((s: any) => s.slug === 'fintech-defi');
  assert.equal(fin.name, 'Fintech / DeFi');
  assert.equal(fin.company_count, 3);
  assert.equal(fin.fund_count, 2);
  assert.deepEqual(Object.keys(fin.dimensions), ['demand', 'supply', 'capital', 'talent', 'research', 'sentiment']);
});
test('live series keep twelve months and their gaps; missing and stub indexes are null, never fifty or zero', async () => {
  const db = freshDb(); const periods = seedIndex(db);
  assert.equal(periods.length, 12);
  const r = await get(db, '/sectors/fintech-defi');
  const d = r.body.dimensions.research;
  assert.equal(d.value, 62); assert.equal(d.change, 4); assert.equal(d.basis, 'live');
  // D7708 — the change names the point it compares with; that month's point is not live here, so its window is not recorded.
  assert.deepEqual(d.change_against, { period: periods.at(-2), window_start: null, window_end: null, window_reason: 'Window not recorded' });
  assert.equal(d.computed_at, '2026-10-05T09:00:00Z');
  assert.deepEqual(d.points.map((p: any) => p.period), periods);
  assert.deepEqual(d.points.slice(-3).map((p: any) => p.value), [50, null, 62]);
  // D7708 — the newest point is overwritten by each refresh; each point names its window, or says it is not recorded.
  assert.equal(d.points.at(-1).latest_point, true);
  assert.equal(d.points.at(-1).window_start, '2026-09-05T09:00:00.000Z');
  assert.equal(d.points.at(-1).window_end, '2026-10-05T09:00:00.000Z');
  assert.equal(d.window_end, '2026-10-05T09:00:00.000Z');
  assert.equal(d.points.at(-3).window_start, null, 'a point written before D7708 never gets a derived date');
  assert.equal(d.points.at(-3).window_reason, 'Window not recorded');
  assert.match(d.points.at(-2).reason, /No live source/);
  assert.equal(r.body.dimensions.capital.value, null);
  assert.equal(r.body.dimensions.supply.value, null);
});
test('source mix is the one stored beside the point: share of weight and distinct observations, with recorded names (D7708)', async () => {
  const db = freshDb(); seedIndex(db);
  const body = (await get(db, '/sectors/fintech-defi')).body;
  const points = body.dimensions.research.points;
  const mix = points.at(-1).source_mix;
  // Read back as stored, never recomputed from row counts by calendar month.
  assert.deepEqual(mix.map((s: any) => [s.source_key, s.share, s.observations, s.scope]), [['openalex', 0.75, 3, 'sector'], ['crossref', 0.25, 1, 'sector']]);
  assert.equal(mix[0].name, 'OpenAlex research velocity');
  assert.equal(points.at(-1).context_only, false);
  // A point written before D7708 has no stored mix, so none is invented for it.
  assert.deepEqual(points.at(-3).source_mix, []);
  assert.equal(points.at(-3).context_only, null);
  assert.match(body.source_mix_basis, /share of the weight the score used/);
  assert.doesNotMatch(body.source_mix_basis, /calendar month/);
});
test('sub-markets, countries and signals use mappings, not the raw broad-sector label', async () => {
  const r = await get(freshDb(), '/sectors/fintech-defi');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.companies.map((c: any) => c.uid), ['c1', 'c2', 'c5']);
  assert.deepEqual(r.body.companies_by_country.map((c: any) => [c.code, c.count]).sort(), [[null, 1], ['GB', 1], ['US', 1]].sort());
  assert.equal(r.body.companies_by_country.find((c: any) => c.code === 'GB').name, 'United Kingdom');
  assert.equal(r.body.sub_markets.find((m: any) => m.slug === 'fintech').company_count, 3);
  assert.deepEqual(r.body.signals.map((s: any) => s.id), ['s1']);
  assert.equal(r.body.signals[0].why_now, 'New rails');
  assert.equal(r.body.signals[0].confidence_score, 82);
  assert.match(r.body.signals[0].build_opportunity, /Payment reconciliation/);
});
test('fund sizes only total and sort where currency is known', async () => {
  const r = await get(freshDb(), '/sectors/fintech-defi');
  assert.deepEqual(r.body.funds.map((f: any) => f.uid), ['f1', 'f2']);
  assert.equal(r.body.funds[0].size_currency, 'EUR');
  assert.equal(r.body.funds[1].fund_size_cents, null);
  assert.match(r.body.funds[1].size_reason, /known currency/);
  assert.deepEqual(r.body.fund_sizes, { currency: 'EUR', comparable_count: 1, total_cents: 1000, reason: null });
  const empty = await get(freshDb(), '/sectors/quantum-infrastructure');
  assert.equal(empty.body.fund_sizes.total_cents, null);
  assert.match(empty.body.fund_sizes.reason, /No fund size/);
  assert.equal(empty.body.company_count, 0, 'zero here is a successful directory count');
});
test('no advisor note is read or returned; SQL binds sector values and rejects a slug injection', async () => {
  const queries: { sql: string; binds: unknown[] }[] = [];
  const r = await get(freshDb(), '/sectors/fintech-defi', true, (binding) => ({ ...binding,
    prepare(sql: string) {
      const stmt = binding.prepare(sql);
      return { ...stmt, bind(...binds: unknown[]) { queries.push({ sql, binds }); return stmt.bind(...binds); } };
    },
  }));
  assert.equal(r.status, 200);
  assert.ok(!JSON.stringify(r.body).includes('SECRET ADVISOR NOTE'));
  assert.ok(!('advisor_note' in r.body.signals[0]));
  // D7708 — one read: the mix is stored beside each point, so no second read of market_intel_rows.
  const selection = queries.filter((q) => q.sql.includes('market_intel_'));
  assert.equal(selection.length, 1);
  assert.ok(selection.every((q) => !q.sql.includes('Fintech / DeFi') && q.binds.includes('Fintech / DeFi')));
  const bad = await get(freshDb(), `/sectors/${encodeURIComponent("fintech-defi' OR 1=1 --")}`);
  assert.equal(bad.status, 404);
});
test('every failed sector read is 503 Unreadable rather than a successful empty or zero answer', async () => {
  for (const table of ['research_market_directory', 'research_market_sectors', 'research_taxonomy_overrides',
    'research_company_directory', 'research_fund_directory', 'research_countries', 'market_intel_indexes', 'signals']) {
    const wrap = (binding: any) => ({ ...binding, prepare(sql: string) {
      if (sql.includes(`FROM ${table}`)) throw new Error('simulated read failure');
      return binding.prepare(sql);
    } });
    for (const path of table === 'signals' ? ['/sectors/fintech-defi'] : ['/sectors', '/sectors/fintech-defi']) {
      const r = await get(freshDb(), path, true, wrap);
      assert.equal(r.status, 503, `${table}: ${path}`);
      assert.equal(r.body.error, 'sector_unreadable');
      assert.equal(r.body.message, 'Unreadable');
    }
  }
});
test('D597: a fund from a list taken down for its terms is never in a sector, nor counted', async () => {
  const db = freshDb();
  const removed = 'A list whose terms forbid republishing';
  db.prepare(`INSERT INTO research_fund_directory (uid, name, hq, sector_focus, source_name, source_url, as_of)
              VALUES ('f9', 'Removed Fin Fund', 'UK', 'Fintech', ?, 'https://sheet.example', '2026-09-29')`).run(removed);
  // D7933: served only while its list has a permitting review.
  db.prepare(`INSERT INTO research_fund_sources (source_name, title, terms_status, evidence, verdict, verdict_reason, reviewed_on)
              VALUES (?, ?, 'not found', 'e', 'cite only', 'synthetic review', '2026-10-06')`).run(removed, removed);
  const served = await get(db, '/sectors/fintech-defi');
  assert.equal(served.body.fund_count, 3, 'served while its list stands');
  db.prepare(`UPDATE research_fund_sources SET verdict = 'not allowed', verdict_reason = 'Its terms forbid republishing.' WHERE source_name = ?`).run(removed);
  const one = await get(db, '/sectors/fintech-defi');
  assert.equal(one.body.fund_count, 2);
  assert.ok(!JSON.stringify(one.body).includes('Removed Fin Fund'));
  const list = await get(db, '/sectors');
  assert.equal(list.body.items.find((s: any) => s.slug === 'fintech-defi').fund_count, 2);
});
