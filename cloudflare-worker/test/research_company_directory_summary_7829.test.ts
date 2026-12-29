/**
 * D7829 (#7829): the company directory's stored summary. It equals a fresh recount; it moves when a review, a mapping
 * recompute or an applied migration moves its markers, and a direct batch reaches it through the admin recompute; two
 * concurrent stale reads recompute it once; a database with no stored summary answers on its first read; held records
 * are counted apart; a store the database does not keep is `not_recorded`, never 0; the exported read is the route's
 * answer; the breakdown answers each account as the directory list does, and only an admin may recompute.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/research_company_directory_summary_7829.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import research from '../src/routes/research.ts';
import summaryRoutes from '../src/routes/research_company_summary.ts';
import { listCompanies, parseCompanyQuery } from '../src/services/researchCompanyDirectory.ts';
import {
  CATALOGUE_BASIS, computeCompanySummary, loadCompanySummary, readCompanySummary, recomputeCompanySummary,
} from '../src/services/researchCompanySummary.ts';
import { COMPANY_MAPPING_RULES_VERSION, readCompanyClassification, recomputeCompanyClassifications, writeCompanySectorOverride } from '../src/services/researchCompanyClassification.ts';

const SECRET = 'unit-company-summary-7829-0123456789abcdef';
const ACCOUNTS: Record<string, { id: number; role: string }> = {
  Founder: { id: 951, role: 'founder' }, Investor: { id: 952, role: 'investor' }, admin: { id: 953, role: 'admin' },
};

/** Six sample records: three served (two countries, two publishers and one with none), one held, one withdrawn, one excluded. */
function fixture() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  for (const t of ['research_company_directory', 'research_company_reviews', 'research_company_review_history', 'research_company_mapping',
    'company_financials', 'company_employment_history', 'company_sources', 'company_funding_rounds', 'research_taxonomy_overrides']) db.exec(`DELETE FROM ${t}`);
  db.exec("UPDATE research_company_directory_summary SET body = NULL, review_marker = NULL, mapping_marker = NULL, migration_marker = NULL, computed_at = NULL, computing_since = NULL WHERE id = 1");
  const user = db.prepare('INSERT INTO users (id, email, name, role) VALUES (?, ?, ?, ?)');
  for (const [who, a] of Object.entries(ACCOUNTS)) user.run(a.id, `s${a.id}@example.test`, `Sample ${who}`, a.role);
  const add = db.prepare(`INSERT INTO research_company_directory (id, uid, name, website, country, sector, founded_year, funding_total, funding_currency,
    source_name, source_url, as_of) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'https://example.test/source', ?)`);
  add.run(1, 'co-a1', 'Alpha Pay', 'https://a1.example', 'Germany', 'financial services', 2019, 5_000_000, 'USD', 'Wikidata', '2026-10-01');
  add.run(2, 'co-a2', 'Beta Robots', '', 'Germany', 'robotics', null, null, null, 'Companies House', '2026-10-03');
  add.run(3, 'co-a3', 'Gamma Robots', 'https://a3.example', 'Finland', 'robotics', 2015, null, null, 'Synthetic Registry', '2026-09-01');
  add.run(4, 'co-h1', 'Held Co', 'https://h1.example', 'France', 'robotics', 2010, 1, 'USD', 'Wikidata', '2026-11-30');
  add.run(5, 'co-w1', 'Withdrawn Co', 'https://w1.example', 'France', 'robotics', 2010, null, null, 'Wikidata', '2026-11-30');
  add.run(6, 'co-e1', 'Excluded Co', 'https://e1.example', 'Spain', 'robotics', 2010, null, null, 'Wikidata', '2026-11-30');
  const review = db.prepare(`INSERT INTO research_company_reviews (uid, status, reason_code, reviewer, reviewed_on) VALUES (?, ?, ?, 953, ?)`);
  review.run('co-h1', 'held', 'quality_hold', '2026-12-01 09:00:00');
  review.run('co-w1', 'withdrawn', 'source_withdrawn', '2026-12-01 09:00:00');
  review.run('co-e1', 'excluded', 'out_of_scope', '2026-12-02 09:00:00');
  db.exec(`INSERT INTO company_sources (company_id, field_name, source_name, source_type, source_url) VALUES
    (1, 'funding_total', 'Sample', 'registry', 'https://example.test/1'), (1, 'website', 'Sample', 'registry', 'https://example.test/2'),
    (4, 'funding_total', 'Sample', 'registry', 'https://example.test/3')`);
  return { db, env: { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any };
}

/** The D1 binding, recording every statement a call prepares. */
function counting(db: InstanceType<typeof DatabaseSync>) {
  const inner = d1Over(db);
  const seen: string[] = [];
  return { seen, env: { DB: { ...inner, prepare: (sql: string) => { seen.push(sql.replace(/\s+/g, ' ').trim()); return inner.prepare(sql); } } } as any };
}
const computes = (seen: string[]) => seen.filter((s) => s.includes('MAX(as_of) AS latest_as_of')).length;
const query = (qs: string) => { const p = new URLSearchParams(qs); return parseCompanyQuery((k) => p.get(k) ?? undefined); };

const app = new Hono<any>().route('/api/research/company-summary', summaryRoutes).route('/api/research', research);
// index.ts maps requireAuth's and requireAdmin's refusals to 401 and 403; the mount here does the same.
app.onError((error, c) => c.json({ detail: error.message }, ((AUTH_ERROR_STATUSES as any)[error.message] || 500) as any));
async function call(env: any, method: string, path: string, who: string | null) {
  const headers: Record<string, string> = {};
  if (who) {
    const a = ACCOUNTS[who];
    headers.Authorization = `Bearer ${await new SignJWT({ user_id: a.id, role: a.role }).setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET))}`;
  }
  const res = await app.fetch(new Request(`http://t${path}`, { method, headers }), env, { waitUntil() {}, passThroughOnException() {} } as any);
  return { status: res.status, body: await res.json() as any };
}

test('case 3, counts: the stored summary equals a fresh recount, with held records counted apart', async () => {
  const { env } = fixture();
  const first = await loadCompanySummary(env);
  assert.equal(first.status, 'computed', 'a database with no stored summary computes it on the first read');
  assert.deepEqual(first.summary, await computeCompanySummary(env), 'stored = a fresh recount');
  const again = await loadCompanySummary(env);
  assert.equal(again.status, 'current');
  assert.deepEqual(again.summary, first.summary);
  assert.equal(first.summary.counted, 3, 'served and unheld only');
  assert.equal(first.summary.held.total, 1, 'the held record, apart');
  assert.equal(first.summary.held.fields.funding, 1);
  assert.deepEqual(first.summary.countries.map((c) => [c.country, c.count]), [['Finland', 1], ['Germany', 2]], 'no held, withdrawn or excluded country');
  assert.equal(first.summary.latest_as_of, '2026-10-03', 'the latest as-of date among the served rows, not the held one');
  assert.equal(first.summary.latest_review_on, '2026-12-02 09:00:00');
});

test('the list: page fields unchanged in name and meaning, read from the summary', async () => {
  const { db, env } = fixture();
  const r: any = await listCompanies(env, query(''));
  assert.equal(r.total, 3);
  assert.deepEqual(r.coverage, { of: 3, fields: { website: 2, country: 3, founded_year: 2, sector: 3, funding: 1, last_round: 0, revenue: 0, headcount: 0 } });
  assert.deepEqual(r.facets, {
    sector_labels: [{ label: 'robotics', count: 2 }, { label: 'financial services', count: 1 }],
    sector_none: 0,
    countries: [{ country: 'Finland', code: 'FI', count: 1 }, { country: 'Germany', code: 'DE', count: 2 }],
    has: { funding: 1, revenue: 0, headcount: 0 },
  });
  assert.equal(r.summary.basis, CATALOGUE_BASIS);
  assert.equal((await listCompanies(env, query('country_code=DE'))).total, 2, 'the country code is looked up in the summary');
  // A taxonomy override changes a code at read time, with no recompute.
  db.exec(`INSERT INTO research_taxonomy_overrides (kind, raw_value, target, method, note, author) VALUES ('company_country', 'Finland', 'SE', 'manual', 'sample', 953)`);
  const overridden: any = await listCompanies(env, query(''));
  assert.equal(overridden.summary.status, 'current');
  assert.equal(overridden.facets.countries.find((c: any) => c.country === 'Finland').code, 'SE');
});

test('markers: a review change, a mapping recompute and an applied migration each move the summary', async () => {
  const { db, env } = fixture();
  await loadCompanySummary(env);
  db.exec(`INSERT INTO research_company_reviews (uid, status, reason_code, reviewer, reviewed_on) VALUES ('co-a3', 'held', 'identity_uncertain', 953, '2026-12-03 09:00:00')`);
  const reviewed = await loadCompanySummary(env);
  assert.equal(reviewed.status, 'computed', 'the review history moved');
  assert.equal(reviewed.summary.counted, 2);
  assert.equal(reviewed.summary.held.total, 2);

  assert.equal(reviewed.summary.mapping?.states.no_mapping_row, 2, 'no mapping stored yet');
  await recomputeCompanyClassifications(env, '', 100);
  const mapped = await loadCompanySummary(env);
  assert.equal(mapped.status, 'computed', 'a mapping recompute moved the mapping marker');
  assert.equal(mapped.summary.mapping?.states.no_mapping_row ?? 0, 0);
  await recomputeCompanyClassifications(env, '', 100);
  assert.equal((await loadCompanySummary(env)).status, 'current', 'a recompute that changes no mapping moves nothing');

  // A migration inserting rows: the runner records it in the ledger, which moves the migration marker.
  db.exec(`INSERT INTO research_company_directory (id, uid, name, website, country, source_name, source_url, as_of)
    VALUES (7, 'co-m1', 'Migrated Co', '', 'Norway', 'Wikidata', 'https://example.test/source', '2026-12-05')`);
  assert.equal((await loadCompanySummary(env)).summary.counted, 2, 'not yet: the ledger has not moved');
  db.exec(`INSERT INTO schema_migrations (filename, checksum) VALUES ('209912312359_7829_sample_import.sql', 'sample')`);
  const migrated = await loadCompanySummary(env);
  assert.equal(migrated.status, 'computed');
  assert.equal(migrated.summary.counted, 3);
  assert.equal(migrated.summary.latest_as_of, '2026-12-05');
});

test('a direct batch moves no marker: its rows are in the summary after the admin recompute', async () => {
  const { db, env } = fixture();
  await loadCompanySummary(env);
  db.exec(`INSERT INTO research_company_directory (id, uid, name, website, country, source_name, source_url, as_of)
    VALUES (8, 'co-b1', 'Batched Co', '', 'Estonia', 'Wikidata', 'https://example.test/source', '2026-12-06')`);
  const before = await loadCompanySummary(env);
  assert.equal(before.status, 'current');
  assert.equal(before.summary.counted, 3, 'the batch is not in the summary');
  const done = await recomputeCompanySummary(env);
  assert.equal(done?.status, 'recomputed');
  const after = await loadCompanySummary(env);
  assert.equal(after.status, 'current');
  assert.equal(after.summary.counted, 4);
});

test('two concurrent stale reads recompute once; the other answers from what is stored and says so', async () => {
  const { db, env } = fixture();
  await loadCompanySummary(env);
  db.exec(`INSERT INTO research_company_reviews (uid, status, reason_code, reviewer, reviewed_on) VALUES ('co-a2', 'admitted', 'verified', 953, '2026-12-04 09:00:00')`);
  const { seen, env: counted } = counting(db);
  const [a, b] = await Promise.all([loadCompanySummary(counted), loadCompanySummary(counted)]);
  assert.equal(computes(seen), 1, `one recompute:\n${seen.join('\n')}`);
  assert.deepEqual([a.status, b.status].sort(), ['computed', 'recomputing']);
  // The admin recompute is refused while another holds the lease.
  db.exec(`UPDATE research_company_directory_summary SET computing_since = datetime('now') WHERE id = 1`);
  assert.equal(await recomputeCompanySummary(env), null);
  // A lease older than two minutes is taken over: a failed recompute never pins the summary.
  db.exec(`UPDATE research_company_directory_summary SET computing_since = datetime('now', '-3 minutes') WHERE id = 1`);
  assert.equal((await recomputeCompanySummary(env))?.status, 'recomputed');
});

test('two concurrent first reads of an empty store compute and store once', async () => {
  const { db } = fixture();
  const { seen, env } = counting(db);
  const [a, b] = await Promise.all([loadCompanySummary(env), loadCompanySummary(env)]);
  assert.deepEqual([a.status, b.status].sort(), ['computed', 'computed_unstored'], 'the loser has nothing stored, so it recounts without storing');
  assert.equal(computes(seen), 2);
  assert.deepEqual(a.summary, b.summary);
});

test('case 4, missing counts: a store the database does not keep is not_recorded, never 0', async () => {
  const db = new DatabaseSync(':memory:');
  const migration = (f: string) => readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), `../sql/migrations/${f}`), 'utf8');
  db.exec(migration('228_research_company_directory.sql'));
  db.exec(migration('375_research_company_directory_columns.sql'));
  db.exec(migration('202611200052_7819_research_company_review_ledger.sql'));
  db.exec('ALTER TABLE research_company_directory ADD COLUMN sic_codes TEXT');
  db.exec('ALTER TABLE research_company_directory ADD COLUMN website_verified_at TEXT');
  db.exec(migration('376_research_taxonomy.sql'));
  db.exec('DELETE FROM research_company_directory'); // 228 seeds sample rows
  db.exec(`INSERT INTO research_company_directory (uid, name, website, country, source_name, source_url, as_of) VALUES ('co-x', 'X', '', 'Germany', 'Wikidata', 'https://example.test/x', '2026-10-01')`);
  const s: any = await readCompanySummary({ DB: d1Over(db) } as any);
  assert.equal(s.status, 'computed_unstored', 'no summary table: a fresh recount, not stored');
  assert.equal(s.counted, 1);
  assert.deepEqual(s.publishers, { status: 'not_recorded', reason: 'This database keeps no publisher references.' });
  assert.deepEqual(s.mapping, { status: 'not_recorded', reason: 'This database keeps no stored mapping.' });
  assert.equal(s.information_types.tracked_market_state.status, 'not_recorded');
  assert.equal(s.information_types.evidence.status, 'not_recorded');
  assert.equal(s.latest_review_on.status, 'not_recorded', 'no review recorded is not a date');
  const empty: any = await readCompanySummary({ DB: d1Over(new DatabaseSync(':memory:')) } as any).catch((e) => e);
  assert.ok(empty instanceof Error, 'a database without the directory is a failed read, never an empty summary');
});

test('the breakdown: coverage by country, publisher and information type, the largest countries, mapping shares and dates', async () => {
  const { env } = fixture();
  await recomputeCompanyClassifications(env, '', 100);
  const s: any = await readCompanySummary(env);
  assert.equal(s.basis, CATALOGUE_BASIS);
  assert.equal(s.latest_data_on, '2026-10-03');
  assert.deepEqual(s.countries.map((c: any) => [c.code, c.count, c.fields.website]), [['FI', 1, 1], ['DE', 2, 1]]);
  assert.deepEqual(s.largest_countries, {
    countries: [{ country: 'Germany', code: 'DE', count: 2, share: 2 / 3 }, { country: 'Finland', code: 'FI', count: 1, share: 1 / 3 }], share: 1,
  });
  assert.deepEqual(s.publishers.rows, [
    { source_name: 'Companies House', publisher: 'Companies House', count: 1, share: 1 / 3 },
    { source_name: 'Synthetic Registry', publisher: null, count: 1, share: 1 / 3 },
    { source_name: 'Wikidata', publisher: 'Wikidata', count: 1, share: 1 / 3 },
  ], 'a source with no publisher reference says so');
  assert.deepEqual(s.information_types, {
    website: 2, founded_year: 2, sector_label: 3, headline_metric: 1, tracked_market_state: 3,
    evidence: { status: 'ok', companies_with_rows: { financials: 0, employment: 0, sources: 1, funding_rounds: 0 } },
  }, 'the held record’s evidence is not counted');
  assert.equal(Object.values(s.mapping.states).reduce((n: number, v: any) => n + v, 0), 3);
  for (const k of ['mapped', 'outside_tracked_markets', 'not_yet_considered']) assert.equal(typeof s.mapping.shares[k], 'number', k);
  assert.equal(s.held.total, 1);
});

test('mapping shares: a counted company with no mapping row is not yet considered (the #7834 grouped read agrees)', async () => {
  const { env } = fixture();
  const before: any = await readCompanySummary(env);
  assert.deepEqual(before.mapping.states, { no_mapping_row: 3 }, 'nothing mapped yet: every counted company lacks a row');
  assert.deepEqual(before.mapping.shares, { mapped: 0, outside_tracked_markets: 0, not_yet_considered: 1, no_label: 0, pinned_unmapped_by_hand: 0 });
  assert.equal(before.information_types.tracked_market_state, 0, 'a company with no row has no tracked-market state');
  await recomputeCompanyClassifications(env, '', 100);
  const after: any = await readCompanySummary(env);
  const st = after.mapping.states;
  assert.equal(st.no_mapping_row ?? 0, 0);
  assert.deepEqual(after.mapping.shares, {
    mapped: (st.mapped ?? 0) / 3,
    outside_tracked_markets: (st.outside_tracked_markets ?? 0) / 3,
    not_yet_considered: ((st.not_yet_considered ?? 0) + (st.no_mapping_row ?? 0)) / 3,
    no_label: (st.no_label ?? 0) / 3,
    pinned_unmapped_by_hand: (st.pinned_unmapped_by_hand ?? 0) / 3,
  });
});

test('mapping states: a row stored under older rules is counted as having no current mapping, as the read function reads it', async () => {
  const { db, env } = fixture();
  await recomputeCompanyClassifications(env, '', 100);
  const before: any = await readCompanySummary(env);
  assert.equal(before.mapping.states.no_mapping_row ?? 0, 0);
  assert.ok(before.mapping.markets.length > 0, 'the fixture has a mapped company');
  db.exec("INSERT OR IGNORE INTO research_market_directory (slug, name, company_count, source_name, source_boundary, as_of) VALUES ('synthetic-market', 'Synthetic', 0, 'Synthetic', 'Synthetic', '2026-12-03')");
  assert.equal(await writeCompanySectorOverride(env, 953, 'financial services', 'synthetic-market', 'Synthetic reason'), true);
  const stale: any = await readCompanySummary(env);
  assert.deepEqual(stale.mapping.states, { no_mapping_row: stale.counted });
  assert.deepEqual(stale.mapping.markets, [], 'no market is counted from rules that no longer hold');
  assert.equal(stale.information_types.tracked_market_state, 0);
  for (const uid of ['co-a1', 'co-a2', 'co-a3']) assert.equal((await readCompanyClassification(env, uid)).state, 'needs_recompute', uid);
  await recomputeCompanyClassifications(env, '', 100);
  const after: any = await readCompanySummary(env);
  assert.equal(after.mapping.states.no_mapping_row ?? 0, 0);
  assert.equal(after.mapping.markets.find((m: any) => m.slug === 'synthetic-market')?.count, 1);
});

test('a summary stored by code with other mapping rules is computed again: the rules version is part of its marker', async () => {
  const { db, env } = fixture();
  await recomputeCompanyClassifications(env, '', 100);
  assert.equal((await loadCompanySummary(env)).status, 'computed');
  assert.equal((await loadCompanySummary(env)).status, 'current');
  // As a deploy whose code maps by a new version finds it: no row moved, and the stored marker names the old version.
  db.exec(`UPDATE research_company_directory_summary SET mapping_marker = replace(mapping_marker, '${COMPANY_MAPPING_RULES_VERSION}', 'D7821.0')`);
  assert.equal((await loadCompanySummary(env)).status, 'computed');
  assert.equal((await loadCompanySummary(env)).status, 'current');
});

test('mapping shares cover every counted company: a company with no label or code has its own share (D7821 no_label)', async () => {
  const { env, db } = fixture();
  db.exec(`INSERT INTO research_company_directory (uid, name, website, country, as_of, source_name, source_url)
           VALUES ('co-unlabelled', 'Synthetic Unlabelled GmbH', '', 'Germany', '2026-10-01', 'Synthetic Registry', 'https://example.invalid/u')`);
  await recomputeCompanyClassifications(env, '', 100);
  const s: any = await readCompanySummary(env);
  assert.equal(s.mapping.states.no_label, 1, 'the fixture holds one counted company with no label or code');
  assert.equal(s.mapping.shares.no_label, 1 / s.counted);
  const total = Object.values(s.mapping.shares as Record<string, number>).reduce((n, v) => n + v, 0);
  assert.ok(Math.abs(total - 1) < 1e-9, `the shares cover every counted company (sum ${total})`);
});

test('freshness: the list and the breakdown give the same computed date, data date and status, recorded or not', async () => {
  const { env, db } = fixture();
  const list = await listCompanies(env, query(''));
  const breakdown: any = await readCompanySummary(env);
  assert.equal(list.summary.computed_at, breakdown.computed_at);
  assert.equal(list.summary.status, 'computed');
  assert.equal(breakdown.status, 'current', 'the second read finds what the first one stored');
  assert.deepEqual(list.summary.latest_data_on, breakdown.latest_data_on);
  assert.equal(breakdown.latest_data_on, '2026-10-03');
  // No record carries an as-of date: both paths say not recorded, never a null or an empty string.
  db.exec("UPDATE research_company_directory SET as_of = ''");
  await recomputeCompanySummary(env);
  const bare = await listCompanies(env, query(''));
  const bareBreakdown: any = await readCompanySummary(env);
  assert.equal(bareBreakdown.latest_data_on.status, 'not_recorded');
  assert.deepEqual(bare.summary.latest_data_on, bareBreakdown.latest_data_on, 'the list says what the breakdown says');
});

test('case 5, export parity: the exported read is the route’s answer, field for field', async () => {
  const { env } = fixture();
  await readCompanySummary(env);
  const route = await call(env, 'GET', '/api/research/company-summary', 'Founder');
  assert.equal(route.status, 200);
  assert.deepEqual(route.body, JSON.parse(JSON.stringify(await readCompanySummary(env))));
  assert.equal(route.body.status, 'current');
});

test('cases 1 and 2, access: the list’s rule and refusal for the breakdown; the recompute is admin only', async () => {
  const { env } = fixture();
  const listRefusal = await call(env, 'GET', '/api/research/company-directory', 'Investor');
  const refused = await call(env, 'GET', '/api/research/company-summary', 'Investor');
  assert.equal(refused.status, 403, JSON.stringify(refused.body));
  assert.deepEqual(refused.body, listRefusal.body, 'the list’s own refusal');
  assert.equal((await call(env, 'GET', '/api/research/company-summary', null)).status, 401);
  assert.equal((await call(env, 'GET', '/api/research/company-summary', 'admin')).status, 200);
  for (const who of ['Founder', 'Investor']) assert.equal((await call(env, 'POST', '/api/research/company-summary/recompute', who)).status, 403, who);
  const done = await call(env, 'POST', '/api/research/company-summary/recompute', 'admin');
  assert.equal(done.status, 200);
  assert.equal(done.body.status, 'recomputed');
  assert.deepEqual(Object.keys(done.body).sort(), ['computed_at', 'computed_from', 'status'], 'the recompute answers no company record');
});
