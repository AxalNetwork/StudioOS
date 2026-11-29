/**
 * D7750 (#7750) — the fund directory says how old and how uneven its records
 * are: a reported-date sort and `reported_from` filter, a `reported` block on
 * each row, and coverage by HQ region, kind and reported year.
 *
 * Real SQLite through the real route: the directory (365, with 7744's
 * columns), 406's sources, 376's crosswalk and countries, 229's markets,
 * 7166's uid moves, 7167's vehicle facts and 7743's store. Statements are
 * written with D7743's own writer. Every fund, list, place and date is invented.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/research_fund_record_age_7750.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import research from '../src/routes/research.ts';
import { observationStatements, type ObservationInput } from '../src/services/researchFundObservations.ts';
import { d1Over } from './_d1_sqlite.mjs';

const SECRET = 'test'.repeat(16);
const USER = 11;
const sql = (name: string) => readFileSync(new URL(`../sql/migrations/${name}`, import.meta.url), 'utf8');
const ddl = (name: string) => sql(name).split(/;\s*\n/).map((s) => s.replace(/^\s*--.*$/gm, '').trim())
  .filter((s) => /^CREATE\s+(TABLE|INDEX)/i.test(s)).map((s) => `${s};`).join('\n');

const CITE = 'Copperfield Fund Ledger';
const OPEN = 'Willowmere Investor Notes';
const DOWN = 'Granite Hollow Fund Sheet';

type Row = { uid: string; name: string; hq?: string; date?: string; kind?: string; list?: string };
const ROWS: Row[] = [
  // Dated by fund_date alone.
  { uid: 'alder', name: 'Alder Fund I', hq: 'Berlin', date: '2024-05-10', kind: 'vehicle' },
  // fund_date older than a served current statement: the statement's date wins.
  { uid: 'birch', name: 'Birch Ventures II', hq: 'Paris', date: '2019-03-01', kind: 'vehicle' },
  // Only as_of (every row has one): undated.
  { uid: 'cedar', name: 'Cedar Capital', hq: 'New York', kind: 'manager' },
  // A non-ISO fund_date and an impossible ISO-shaped one: undated.
  { uid: 'dogwood', name: 'Dogwood Fund III', hq: 'Germany, USA', date: '4 Nov 20', kind: 'vehicle' },
  { uid: 'elm', name: 'Elm Partners', hq: 'Atlantis', date: '2024-02-30' },
  // A past statement (with a period) is newer than its fund_date; it must not move the row up.
  { uid: 'fir', name: 'Fir Fund IV', hq: 'Germany / France', date: '2021-06-15', kind: 'vehicle' },
  // A statement of a list taken down is newer still; it must not count either.
  { uid: 'gum', name: 'Gum Tree Fund', hq: 'Tel Aviv', date: '2020-01-20', kind: 'accelerator' },
  // No HQ at all, dated by a statement only.
  { uid: 'hazel', name: 'Hazel Seed Fund', date: 'Q3 2023', kind: 'resource' },
];

const ST = (fund_uid: string, reported_on: string, extra: Partial<ObservationInput> = {}): Partial<ObservationInput> =>
  ({ fund_uid, fact: 'investment_stage', wording: 'Seed', source_name: CITE, reported_on,
    source_record_ref: `${fund_uid}-${reported_on}-${extra.source_name ?? CITE}-${extra.fact ?? 'stage'}`, ...extra });

const STATEMENTS: Partial<ObservationInput>[] = [
  ST('birch', '2025-09-30'),
  ST('birch', '2023-01-01', { source_name: OPEN }),
  ST('fir', '2026-10-01', { period_start: '2018-01-01', period_end: '2020-12-31' }),
  ST('gum', '2026-11-01', { source_name: DOWN }),
  ST('hazel', '2023-07-04', { fact: 'manager_name', wording: 'Hazel Partners' }),
  // A statement with no reported date leaves the row as it was.
  ST('alder', null as unknown as string, { source_record_ref: 'alder-undated' }),
];

function fixture(o: { store?: boolean } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, role TEXT NOT NULL, is_active INTEGER NOT NULL DEFAULT 1,
                               jwt_min_iat INTEGER, name TEXT, email TEXT, kyc_status TEXT);`);
  db.exec(ddl('365_research_eurotech_fund_directory.sql'));
  db.exec(sql('202611270508_7744_research_fund_size_currency_and_kind.sql'));
  db.exec(sql('406_research_fund_sources.sql'));
  db.exec(sql('376_research_taxonomy.sql'));
  db.exec(ddl('229_research_market_directory.sql'));
  if (o.store !== false) {
    db.exec(sql('202611180052_7166_research_fund_directory_vehicles.sql').match(/CREATE TABLE IF NOT EXISTS research_fund_directory_uid_moves \(.*?\);/s)![0]);
    db.exec(sql('202611180053_7167_research_fund_vehicle_facts.sql'));
    db.exec(sql('202611191932_7743_research_fund_observations.sql'));
  }
  db.prepare(`INSERT INTO users (id, role, name, email) VALUES (?, 'founder', 'Fin', 'fin@example.test')`).run(USER);
  db.exec(`INSERT INTO research_fund_sources (source_name,title,publisher,published_url,terms_status,terms_quote,evidence_url,evidence,verdict,verdict_reason,reviewed_on) VALUES
    ('${CITE}','Copperfield','A publisher','https://list.example/cf','not found',NULL,NULL,'e','cite only','r','2026-11-28'),
    ('${OPEN}','Willowmere','A publisher','https://list.example/wm','found','Reuse is welcome.','https://list.example/wm/terms','e','republish allowed','r','2026-11-28'),
    ('${DOWN}','Granite Hollow','A publisher','https://list.example/gh','not found',NULL,NULL,'e','not allowed','r','2026-11-28')`);
  const ins = db.prepare(`INSERT INTO research_fund_directory (uid, name, hq, fund_date, eif_flag, eifo_flag, source_name, source_url, as_of, record_kind)
    VALUES (?, ?, ?, ?, 0, 0, ?, 'https://repo.example/cf.csv', '2026-11-27', ?)`);
  for (const r of ROWS) ins.run(r.uid, r.name, r.hq ?? null, r.date ?? null, r.list ?? CITE, r.kind ?? null);
  const env = { JWT_SECRET: SECRET, ENVIRONMENT: 'production', DB: d1Over(db) } as any;
  return { db, env };
}

async function seeded() {
  const f = fixture();
  const w = observationStatements(f.env.DB, STATEMENTS.map((s) => ({ imported_on: '2026-11-28', method: 'rule', source_url: 'https://list.example/row', ...s }) as ObservationInput));
  await f.env.DB.batch(w.statements);
  return f;
}

const app = new Hono<any>();
app.route('/api/research', research);
app.onError((err: any, c) => c.json({ detail: String(err?.message || '') }, 500));

async function get(env: any, qs = '') {
  const token = await new SignJWT({ user_id: USER, role: 'founder' }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
  const res = await app.request(`/api/research/fund-directory${qs}`, { headers: { Authorization: `Bearer ${token}` } }, env);
  return { status: res.status, body: JSON.parse(await res.text()) as any };
}
const order = (b: any) => (b.items as any[]).map((i) => i.uid);
const reported = (b: any) => Object.fromEntries((b.items as any[]).map((i) => [i.uid, i.reported]));
const sum = (values: Array<{ count: number }>) => values.reduce((t, v) => t + v.count, 0);
const count = (values: Array<{ value: string; count: number }>, value: string) => values.find((v) => v.value === value)?.count;

test('sort=-reported: newest first, undated last and counted; each row says its date', async () => {
  const f = await seeded();
  const r = await get(f.env, '?sort=-reported&limit=100');
  assert.equal(r.status, 200);
  // birch 2025-09-30 (statement), alder 2024-05-10, hazel 2023-07-04 (statement), fir 2021-06-15, gum 2020-01-20; then undated by name.
  assert.deepEqual(order(r.body), ['birch', 'alder', 'hazel', 'fir', 'gum', 'cedar', 'dogwood', 'elm']);
  assert.equal(r.body.reported_undated, 3);
  assert.equal(r.body.total, 8);
  const rep = reported(r.body);
  assert.deepEqual(rep.birch, { status: 'dated', date: '2025-09-30' });
  assert.deepEqual(rep.alder, { status: 'dated', date: '2024-05-10' });
  assert.equal(rep.cedar.status, 'undated');
  assert.equal(rep.cedar.date, null);
  assert.match(rep.cedar.reason, /^Not recorded/);
  assert.match(r.body.reported_basis, /never the list's as-of date/);
});

test('sort=reported: oldest first, undated rows still last', async () => {
  const f = await seeded();
  const r = await get(f.env, '?sort=reported&limit=100');
  assert.deepEqual(order(r.body), ['gum', 'fir', 'hazel', 'alder', 'birch', 'cedar', 'dogwood', 'elm']);
});

test('only as_of, a non-ISO date and an impossible date are undated; a past or withheld statement moves nothing', async () => {
  const f = await seeded();
  const rep = reported((await get(f.env, '?sort=-reported&limit=100')).body);
  assert.equal(rep.cedar.status, 'undated', 'as_of is never a reported date');
  assert.equal(rep.dogwood.status, 'undated', '"4 Nov 20" is not a full ISO date');
  assert.equal(rep.elm.status, 'undated', '2024-02-30 is not a day');
  assert.deepEqual(rep.fir, { status: 'dated', date: '2021-06-15' }, 'the 2026 statement about 2018-2020 is history');
  assert.deepEqual(rep.gum, { status: 'dated', date: '2020-01-20' }, 'a list taken down never dates a row');
  assert.deepEqual(rep.hazel, { status: 'dated', date: '2023-07-04' }, 'a non-ISO fund_date leaves the statement date');
});

test('reported_from keeps rows reported on or after it, applies to the total; a bad date is a 400 naming the field', async () => {
  const f = await seeded();
  const r = await get(f.env, '?reported_from=2023-07-04&sort=-reported');
  assert.equal(r.status, 200);
  assert.deepEqual(order(r.body), ['birch', 'alder', 'hazel']);
  assert.equal(r.body.total, 3);
  assert.equal(r.body.reported_undated, 0);
  assert.equal(r.body.reported_from, '2023-07-04');
  // A filter on a date the past statement would have passed does not admit its row.
  assert.deepEqual(order((await get(f.env, '?reported_from=2026-01-01')).body), []);
  for (const bad of ['2023-7-4', '04/07/2023', '2023-02-30', 'yesterday']) {
    const b = await get(f.env, `?reported_from=${encodeURIComponent(bad)}`);
    assert.equal(b.status, 400, bad);
    assert.equal(b.body.field, 'reported_from');
  }
});

test('coverage by HQ region, kind and reported year each sum to the served total, with every bucket', async () => {
  const f = await seeded();
  const { body } = await get(f.env);
  const total = body.coverage.total;
  assert.equal(total, 8);
  const regions = body.coverage.hq_regions;
  assert.equal(regions.label, 'HQ region');
  assert.match(regions.basis, /never where its funds invest/);
  assert.equal(sum(regions.values), total);
  // Berlin and Paris, and Germany / France (two countries, one region), count once each under Europe.
  assert.equal(count(regions.values, 'Europe'), 3);
  assert.equal(count(regions.values, 'North America'), 1);
  assert.equal(count(regions.values, 'Middle East'), 1);
  assert.equal(count(regions.values, 'several'), 1, 'Germany, USA names two regions and counts once');
  assert.equal(count(regions.values, 'not_placed'), 1, 'Atlantis');
  assert.equal(count(regions.values, 'none'), 1, 'no HQ');
  assert.equal(count(regions.values, 'Asia'), 0);

  assert.equal(sum(body.coverage.kinds), total);
  assert.equal(count(body.coverage.kinds, 'none'), 1);

  const years = body.coverage.reported_years;
  assert.equal(years.status, 'ok');
  assert.equal(sum(years.values), total);
  assert.deepEqual(years.values.map((v: any) => [v.value, v.count]),
    [['2025', 1], ['2024', 1], ['2023', 1], ['2021', 1], ['2020', 1], ['none', 3]]);
  // coverage.fields keeps its keys.
  assert.deepEqual(Object.keys(body.coverage.fields).sort(), ['fund_number', 'fund_year', 'hq', 'linkedin', 'notable_lps',
    'sector_focus', 'size_by_currency', 'size_eur', 'size_unknown_currency', 'size_usd', 'website']);
});

test('coverage is the whole served directory: a filter does not change it, and a withheld list is not in it', async () => {
  const f = await seeded();
  f.db.exec(`INSERT INTO research_fund_directory (uid, name, hq, fund_date, eif_flag, eifo_flag, source_name, source_url, as_of)
    VALUES ('down', 'Down Fund', 'Berlin', '2026-11-01', 0, 0, '${DOWN}', 'https://repo.example/gh.csv', '2026-11-27')`);
  const a = (await get(f.env)).body.coverage;
  const b = (await get(f.env, '?reported_from=2025-01-01')).body.coverage;
  assert.deepEqual(a.hq_regions, b.hq_regions);
  assert.deepEqual(a.reported_years, b.reported_years);
  assert.equal(a.total, 8);
  assert.equal(count(a.hq_regions.values, 'Europe'), 3);
  assert.equal(count(a.reported_years.values, '2026'), undefined);
});

test('a statement store that cannot be read: reported reads unavailable, the sort and filter are refused, never answered from fund_date', async () => {
  const f = fixture({ store: false });
  const r = await get(f.env);
  assert.equal(r.status, 200);
  assert.equal(r.body.reported_undated, null);
  assert.equal(r.body.coverage.reported_years.status, 'unavailable');
  assert.equal(r.body.items[0].reported.status, 'unavailable');
  // HQ regions do not read the store and still answer.
  assert.equal(sum(r.body.coverage.hq_regions.values), r.body.coverage.total);
  for (const qs of ['?sort=-reported', '?sort=reported', '?reported_from=2020-01-01']) {
    assert.equal((await get(f.env, qs)).status, 503, qs);
  }
});
