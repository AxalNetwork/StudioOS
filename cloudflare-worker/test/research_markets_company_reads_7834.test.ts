/**
 * D7834 (#7834, part 1): the Markets, Geographies and Sector reads list and count the served company rows only. A held,
 * excluded or withdrawn company is in no list, count, breakdown or newest date of the six handlers; an admitted or
 * never-reviewed one is. Placement still follows the label rule of D7713; the stored mapping is part 2.
 * Per-account answers are in research_company_access_matrix_7824.test.ts. Synthetic records only.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/research_markets_company_reads_7834.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import research from '../src/routes/research.ts';
import researchSectors from '../src/routes/research_sectors.ts';
import researchMarkets, { NO_COMPANY_REASON } from '../src/routes/research_markets.ts';
import { companyReviewStatesFixture, FIXTURE_COUNTRY, FIXTURE_MARKET, SERVED_COUNT, STATE_UID } from './_company_review_states_7834.ts';

type Fixture = ReturnType<typeof companyReviewStatesFixture>;
const app = new Hono<any>().route('/api/research', research).route('/api/research', researchSectors).route('/api/research', researchMarkets);
app.onError((e, c) => c.json({ detail: e.message }, 500));

async function get({ env, reviewer }: Fixture, path: string) {
  const token = await new SignJWT({ user_id: reviewer, role: 'admin' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(env.JWT_SECRET));
  const res = await app.fetch(new Request(`http://t/api/research${path}`, { headers: { Authorization: `Bearer ${token}` } }), env,
    { waitUntil() {}, passThroughOnException() {} } as any);
  return { status: res.status, body: await res.json() as any };
}
async function ok(f: Fixture, path: string) {
  const r = await get(f, path);
  assert.equal(r.status, 200, `${path}: ${JSON.stringify(r.body)}`);
  return r.body;
}

const SECTOR = 'fintech-defi';
const uids = (body: any) => body.companies.map((c: any) => c.uid).sort();
const SIX = ['/markets?limit=100', `/markets/${FIXTURE_MARKET}`, '/geographies?limit=100', `/geographies/${FIXTURE_COUNTRY.code}`, '/sectors', `/sectors/${SECTOR}`];

/** Every count of the four-state fixture's one market, country and sector, by read. */
async function counts(f: Fixture) {
  const [markets, market, geographies, country, sectors, sector] = await Promise.all(SIX.map((p) => ok(f, p)));
  return {
    'markets list': markets.items.find((m: any) => m.slug === FIXTURE_MARKET).company_count,
    'markets list, country': markets.items.find((m: any) => m.slug === FIXTURE_MARKET).countries.value[0].count,
    'market page': market.company_count,
    'market page rows': market.companies.length,
    'geographies list': geographies.items.find((g: any) => g.code === FIXTURE_COUNTRY.code).company_count,
    'country page': country.company_count,
    'country page rows': country.companies.length,
    'country page, whole directory': country.totals.companies,
    'sectors list': sectors.items.find((s: any) => s.slug === SECTOR).company_count,
    'sector page': sector.company_count,
    'sector page rows': sector.companies.length,
    directory: (await ok(f, '/company-directory')).total,
  };
}
const every = (got: Record<string, number>, n: number) => assert.deepEqual(got, Object.fromEntries(Object.keys(got).map((k) => [k, n])));

test('one company in each review state: all six reads and the Companies directory count and list the served one only', async () => {
  const f = companyReviewStatesFixture();
  every(await counts(f), SERVED_COUNT);
  for (const path of [SIX[1], SIX[3], SIX[5]]) assert.deepEqual(uids(await ok(f, path)), [STATE_UID('listed')], path);
});

test('a record follows its review: admitted it is counted everywhere, held again it is counted nowhere', async () => {
  const f = companyReviewStatesFixture();
  const set = f.db.prepare(`UPDATE research_company_reviews SET status = ?, reason_code = ? WHERE uid = '${STATE_UID('held')}'`);
  set.run('admitted', 'verified');
  every(await counts(f), SERVED_COUNT + 1);
  for (const path of [SIX[1], SIX[3], SIX[5]]) assert.deepEqual(uids(await ok(f, path)), [STATE_UID('held'), STATE_UID('listed')], path);
  set.run('held', 'quality_hold');
  every(await counts(f), SERVED_COUNT);
});

/** Ten companies across labels, countries and review states. 'Synthetic both' is placed in two markets by hand override. */
const COMPANIES = [
  // uid, label, country, headcount, as of, review
  ['m-both-gb', 'Synthetic both', 'United Kingdom', 10, '2026-09-01', null],
  ['m-fin-de', 'financial services', 'Germany', null, '2026-09-02', 'admitted'],
  ['x-held-fin-gb', 'financial services', 'United Kingdom', 999, '2026-12-01', 'held'],
  ['x-excluded-both-de', 'Synthetic both', 'Germany', 50, '2026-09-01', 'excluded'],
  ['x-withdrawn-auto-gb', 'automotive industry', 'United Kingdom', 40, '2026-09-01', 'withdrawn'],
  ['m-auto-us', 'automotive industry', 'United States', 5, '2026-09-01', null],
  ['x-held-none-fr', 'conglomerate', 'France', 7, '2026-09-01', 'held'],
  ['m-none-gb', 'conglomerate', 'United Kingdom', 20, '2026-09-03', null],
  ['m-fin-nowhere', 'financial services', null, 3, '2026-09-01', 'admitted'],
  ['x-withdrawn-fashion-gb', 'fashion', 'United Kingdom', 4, '2026-09-01', 'withdrawn'],
] as const;
const REASON = { admitted: 'verified', held: 'quality_hold', excluded: 'out_of_scope', withdrawn: 'source_withdrawn' };

function mixedFixture() {
  const f = companyReviewStatesFixture();
  f.db.exec(`DELETE FROM research_company_directory;
    INSERT INTO research_taxonomy_overrides (kind, raw_value, target) VALUES ('company_sector', 'Synthetic both', 'fintech'), ('company_sector', 'Synthetic both', 'payments')`);
  const add = f.db.prepare(`INSERT INTO research_company_directory (uid, name, website, sector, country, employee_count, as_of, source_name, source_url)
    VALUES (?, ?, 'https://example.test', ?, ?, ?, ?, 'Synthetic Registry A', 'https://example.test/source')`);
  for (const [uid, label, country, headcount, asOf] of COMPANIES) add.run(uid, `Name ${uid}`, label, country, headcount, asOf);
  return f;
}
function review(f: Fixture) {
  const put = f.db.prepare(`INSERT INTO research_company_reviews (uid, status, reason_code, reviewer, reviewed_on) VALUES (?, ?, ?, ?, '2026-11-20')`);
  for (const [uid, , , , , status] of COMPANIES) if (status) put.run(uid, status, REASON[status], f.reviewer);
}

/** The six answers' company counts, as D7834's table prints them. */
async function table(f: Fixture) {
  const [markets, fintech, payments, geographies, gb, sectors, sector] = await Promise.all(
    [SIX[0], '/markets/fintech', '/markets/payments', '/geographies?limit=100', '/geographies/GB', '/sectors', `/sectors/${SECTOR}`].map((p) => ok(f, p)));
  const nonZero = (items: any[], key: string) => Object.fromEntries(items.filter((i) => i.company_count > 0).map((i) => [i[key], i.company_count]).sort());
  const by = (rows: any[], key: string) => Object.fromEntries(rows.map((r) => [r[key] ?? 'none', r.count]).sort());
  return {
    markets: nonZero(markets.items, 'slug'), markets_unmapped: markets.companies_unmapped,
    fintech: [fintech.company_count, by(fintech.companies_by_country, 'code')], payments: [payments.company_count, by(payments.companies_by_country, 'code')],
    geographies: nonZero(geographies.items, 'code'), geographies_unmapped: geographies.companies_unmapped,
    GB: [gb.company_count, by(gb.companies_by_market, 'slug'), by(gb.companies_by_label, 'label')], directory: [gb.totals.companies, gb.as_of.companies],
    sectors: nonZero(sectors.items, 'slug'),
    sector: [sector.company_count, by(sector.companies_by_country, 'code'), nonZero(sector.sub_markets, 'slug')],
  };
}

test('mixed labels, countries and states: every count and breakdown leaves the five blocked records out and keeps its rule', async () => {
  const f = mixedFixture();
  review(f);
  assert.deepEqual(await table(f), {
    markets: { autotech: 1, fintech: 3 }, markets_unmapped: 1,
    fintech: [3, { DE: 1, GB: 1, none: 1 }], payments: [1, { GB: 1 }],
    geographies: { DE: 1, GB: 2, US: 1 }, geographies_unmapped: 1,
    GB: [2, { fintech: 1, none: 1 }, { 'Synthetic both': 1, conglomerate: 1 }], directory: [5, '2026-09-03'],
    sectors: { 'fintech-defi': 3 },
    sector: [3, { DE: 1, GB: 1, none: 1 }, { fintech: 3, payments: 1 }],
  });
});

test('a list, its count and its breakdowns agree on every page, and no blocked record is named anywhere', async () => {
  const f = mixedFixture();
  review(f);
  const sum = (rows: any[]) => rows.reduce((n, r) => n + r.count, 0);
  const pages = ['/markets/fintech', '/markets/payments', '/markets/autotech', '/markets/fashion', '/geographies/GB', '/geographies/DE',
    '/geographies/US', '/geographies/FR', `/sectors/${SECTOR}`];
  for (const path of pages) {
    const body = await ok(f, path);
    assert.equal(body.companies.length, body.company_count, `${path}: rows`);
    for (const key of ['companies_by_country', 'companies_by_market']) if (body[key]) assert.equal(sum(body[key]), body.company_count, `${path}: ${key}`);
    if (body.companies_by_label) assert.equal(sum(body.companies_by_label) + body.companies_without_label, body.company_count, `${path}: labels`);
  }
  for (const path of [...SIX, ...pages]) assert.doesNotMatch(JSON.stringify(await ok(f, path)), /x-(held|excluded|withdrawn)/, path);
  // The one company of each is blocked: the market has no company, and the country is not in the list of countries with data.
  const fashion = (await ok(f, '/markets?limit=100')).items.find((m: any) => m.slug === 'fashion');
  assert.deepEqual([fashion.company_count, fashion.countries], [0, { status: 'not_recorded', value: null, reason: NO_COMPANY_REASON }]);
});

test('the source fields of every market (D7710) and the supplied count do not move with a review', async () => {
  const f = mixedFixture();
  f.db.exec(`INSERT INTO signals (id, type, title, thesis, region, country, sector, niche, market_cap_band, tags, status, updated_at)
      VALUES ('s-7834', 'signal', 'Sample', 'Thesis', 'Europe', 'Germany', 'Finance', 'Payments', 'mid', '["fintech"]', 'active', '2026-10-02');
    INSERT INTO signal_evidence (id, signal_id, kind, title, source_key, observed_at) VALUES ('e-7834', 's-7834', 'item', 'Sample', 'sample', '2026-10-01')`);
  const read = async () => (await ok(f, '/markets?limit=100')).items.map(({ slug, supplied_count, source_count, newest_source_at, newest_source_basis,
    distinct_source_count, sources_by_kind, sources }: any) => ({ slug, supplied_count, source_count, newest_source_at, newest_source_basis,
    distinct_source_count, sources_by_kind, sources }));
  const before = await read();
  assert.equal(before.find((m: any) => m.slug === 'fintech').source_count.value, 1);
  review(f);
  assert.deepEqual(await read(), before);
});

test('an unreadable review ledger is each route\'s unreadable answer, never every row', async () => {
  const f = companyReviewStatesFixture();
  f.db.exec('DROP TABLE research_company_reviews');
  for (const path of SIX) {
    const r = await get(f, path);
    assert.equal(r.status, path.startsWith('/sectors') ? 503 : 500, path);
    if (path.startsWith('/sectors')) assert.equal(r.body.error, 'sector_unreadable', path);
    assert.doesNotMatch(JSON.stringify(r.body), /company_count|co-listed/, path);
  }
});
