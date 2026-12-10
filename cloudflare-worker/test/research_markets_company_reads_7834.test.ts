/**
 * #7834 preparation (S25): the synthetic fixture and the reference rules that Markets, Geographies and Sector company
 * reads must meet once they read the counted served rows (D7819) and the stored mapping (D7821).
 *
 * What runs now, against main: the fixture's review and mapping states through D7819's `COUNTED_COMPANIES` and
 * `REACHABLE_COMPANIES`, and the grouped statements the build will move into `services/researchDirectoryReads.ts`
 * (`GROUPED_BY_MARKET`, `GROUPED_BY_COUNTRY`, `COVERAGE_BY_STATE`), each checked against a computation over every
 * fixture company, plus their query plans. What waits is recorded with `test.todo`: the six handlers themselves
 * (#7834's own build, after #7824/#10100 lands in `research_sectors.ts`), the per-market totals read through
 * `readCompanySummary` (#7829), the tracked-market criterion (#7830's criteria builder), the Markets CSV and the
 * access matrix rows. Every company, market and country here is synthetic.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { splitStatements } from './_baseline.mjs';
import { COUNTED_COMPANIES, REACHABLE_COMPANIES } from '../src/services/researchCompanyRead.ts';
import { mapCompanyCountry } from '../src/services/researchTaxonomy.ts';

const sqlFile = (name: string) => readFileSync(new URL(`../sql/migrations/${name}.sql`, import.meta.url), 'utf8');

type Review = 'admitted' | 'held' | 'excluded' | 'withdrawn' | null;
type State = 'mapped' | 'no_label' | 'not_yet_considered' | 'outside_tracked_markets' | 'pinned_unmapped_by_hand' | null;
interface Company { uid: string; name: string; country: string | null; sector: string; review: Review; state: State; market: string | null }

/**
 * One row per case the issue names. `review: null` is a listed record with no review (D7819 counts it); `state: null`
 * has no mapping row yet. Labels deliberately disagree with the stored market, so a read that still maps the label at
 * read time gives a different answer from one that reads the stored mapping.
 */
export const COMPANIES: readonly Company[] = Object.freeze([
  { uid: 'c-listed-pay-gb', name: 'Synthetic Pay', country: 'United Kingdom', sector: 'automotive industry', review: null, state: 'mapped', market: 'payments' },
  { uid: 'c-admitted-pay-de', name: 'Synthetic Ledger', country: 'Germany', sector: 'bank', review: 'admitted', state: 'mapped', market: 'payments' },
  { uid: 'c-admitted-fin-gb', name: 'Synthetic Bank', country: 'United Kingdom', sector: 'bank', review: 'admitted', state: 'mapped', market: 'fintech' },
  { uid: 'c-listed-auto-us', name: 'Synthetic Motors', country: 'United States', sector: 'bank', review: null, state: 'mapped', market: 'autotech' },
  { uid: 'c-listed-auto-gb', name: 'Synthetic Wheels', country: 'United Kingdom', sector: 'automotive industry', review: null, state: 'mapped', market: 'autotech' },
  { uid: 'c-held-pay-gb', name: 'Synthetic Held', country: 'United Kingdom', sector: 'bank', review: 'held', state: 'mapped', market: 'payments' },
  { uid: 'c-excluded-fin-gb', name: 'Synthetic Excluded', country: 'United Kingdom', sector: 'bank', review: 'excluded', state: 'mapped', market: 'fintech' },
  { uid: 'c-withdrawn-auto-de', name: 'Synthetic Withdrawn', country: 'Germany', sector: 'automotive industry', review: 'withdrawn', state: 'mapped', market: 'autotech' },
  { uid: 'c-listed-nyc-gb', name: 'Synthetic Pending', country: 'United Kingdom', sector: 'bank', review: null, state: 'not_yet_considered', market: null },
  { uid: 'c-listed-none-de', name: 'Synthetic Unmapped', country: 'Germany', sector: 'bank', review: null, state: null, market: null },
  { uid: 'c-admitted-out-us', name: 'Synthetic Outside', country: 'United States', sector: 'fashion', review: 'admitted', state: 'outside_tracked_markets', market: null },
  { uid: 'c-listed-nolabel', name: 'Synthetic Blank', country: null, sector: '', review: null, state: 'no_label', market: null },
  { uid: 'c-pinned-gb', name: 'Synthetic Pinned', country: 'United Kingdom', sector: 'bank', review: 'admitted', state: 'pinned_unmapped_by_hand', market: null },
  { uid: 'c-held-nyc-us', name: 'Synthetic Held Pending', country: 'United States', sector: 'bank', review: 'held', state: 'not_yet_considered', market: null },
]);

/** Markets and the market-intelligence sector each is mapped to (synthetic sector names). */
const MARKETS = [['fintech', 'Synthetic Finance'], ['payments', 'Synthetic Finance'], ['autotech', 'Synthetic Mobility'], ['fashion', null]] as const;

/** Candidate statements for `researchDirectoryReads.ts`. Each reads counted rows only; an unmapped row is in no market. */
export const GROUPED_BY_MARKET = `SELECT m.market_slug AS market, d.country AS country, COUNT(*) AS count
  FROM ${COUNTED_COMPANIES} d JOIN research_company_mapping m ON m.company_uid = d.uid AND m.state = 'mapped'
  GROUP BY m.market_slug, d.country`;
export const GROUPED_BY_COUNTRY = `SELECT d.country AS country, COUNT(*) AS count FROM ${COUNTED_COMPANIES} d GROUP BY d.country`;
/** A counted company with no mapping row yet is reported as not yet considered, never dropped (issue item 3, last line). */
export const COVERAGE_BY_STATE = `SELECT COALESCE(m.state, 'not_yet_considered') AS state, COUNT(*) AS count
  FROM ${COUNTED_COMPANIES} d LEFT JOIN research_company_mapping m ON m.company_uid = d.uid GROUP BY 1`;

function database(companies: readonly Company[] = COMPANIES) {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
  for (const file of ['228_research_company_directory', '229_research_market_directory']) {
    for (const sql of splitStatements(sqlFile(file))) if (/^CREATE (TABLE|(?:UNIQUE )?INDEX)/i.test(sql)) db.exec(sql);
  }
  for (const file of ['375_research_company_directory_columns', '376_research_taxonomy',
    '202611250114_7713_company_directory_sector_index', '202611200052_7819_research_company_review_ledger']) db.exec(sqlFile(file));
  // D7821's backfill reads `sic_codes`, which migration 405 adds with 3,000 seeded rows this fixture does not want.
  db.exec('ALTER TABLE research_company_directory ADD COLUMN sic_codes TEXT');
  db.exec(sqlFile('202611200102_7821_research_company_classification'));
  // Later migrations add more projected columns; this test reads none of their values, so add any the served-rows
  // projection names and the schema above lacks, with no default.
  const have = new Set(db.prepare('PRAGMA table_info(research_company_directory)').all().map((r: any) => r.name));
  for (const [, col] of COUNTED_COMPANIES.matchAll(/\bd\.(\w+)/g)) {
    if (!have.has(col)) { db.exec(`ALTER TABLE research_company_directory ADD COLUMN ${col}`); have.add(col); }
  }
  db.exec('DELETE FROM research_market_sectors');
  const market = db.prepare(`INSERT INTO research_market_directory (slug,name,company_count,source_name,source_boundary,as_of)
    VALUES (?,?,0,'Synthetic','supplied','2026-01-01')`);
  const sector = db.prepare(`INSERT INTO research_market_sectors (market_slug, mi_sector, note) VALUES (?,?,'synthetic')`);
  for (const [slug, mi] of MARKETS) { market.run(slug, slug); if (mi) sector.run(slug, mi); }
  const company = db.prepare(`INSERT INTO research_company_directory (uid,name,website,sector,country,as_of,source_url)
    VALUES (?,?,?,?,?,'2026-09-01','https://example.org/source')`);
  const review = db.prepare(`INSERT INTO research_company_reviews (uid,status,reason_code,reviewer,reviewed_on) VALUES (?,?,?,1,'2026-12-01')`);
  const mapping = db.prepare(`INSERT INTO research_company_mapping (company_uid,state,market_slug,method,proof,rules_version,mapped_on)
    VALUES (?,?,?,?,'{}','D7821.1','2026-12-01')`);
  const reasons: Record<string, string> = { admitted: 'verified', held: 'quality_hold', excluded: 'out_of_scope', withdrawn: 'source_withdrawn' };
  for (const c of companies) {
    company.run(c.uid, c.name, `https://example.org/${c.uid}`, c.sector, c.country);
    if (c.review) review.run(c.uid, c.review, reasons[c.review]);
    if (c.state) mapping.run(c.uid, c.state, c.market, c.state === 'pinned_unmapped_by_hand' ? 'manual' : 'rule');
  }
  return db;
}

/** The rules of #7834 item 3, computed over every fixture company with no SQL. */
export function reference(companies: readonly Company[] = COMPANIES) {
  const counted = companies.filter((c) => c.review === null || c.review === 'admitted');
  const mapped = counted.filter((c) => c.state === 'mapped');
  const tally = (keys: (string | null)[]) => keys.reduce<Record<string, number>>((o, k) => (k == null ? o : { ...o, [k]: (o[k] ?? 0) + 1 }), {});
  const sectorOf = new Map<string, string | null>(MARKETS.map(([slug, mi]) => [slug, mi]));
  const countryOf = (c: Company) => mapCompanyCountry(c.country).targets[0] ?? null;
  return {
    counted: counted.map((c) => c.uid).sort(),
    reachable: companies.filter((c) => c.review !== 'excluded' && c.review !== 'withdrawn').map((c) => c.uid).sort(),
    marketsList: tally(mapped.map((c) => c.market)),
    marketPage: (slug: string) => mapped.filter((c) => c.market === slug).map((c) => c.uid).sort(),
    geographiesList: tally(counted.map(countryOf)),
    countryByMarket: (code: string) => tally(mapped.filter((c) => countryOf(c) === code).map((c) => c.market)),
    sectorsList: tally(mapped.map((c) => sectorOf.get(c.market!) ?? null)),
    coverage: tally(counted.map((c) => c.state ?? 'not_yet_considered')),
  };
}

/** Folds the raw-country groups into codes through the crosswalk, as the grouped read leaves to the handler. */
function byCode(rows: { country: string | null; count: number }[]) {
  const out: Record<string, number> = {};
  for (const r of rows) { const code = mapCompanyCountry(r.country).targets[0]; if (code) out[code] = (out[code] ?? 0) + Number(r.count); }
  return out;
}

test('#7834 fixture: counted rows hold listed and admitted records only; held stays reachable, excluded and withdrawn do not', () => {
  const db = database();
  const ref = reference();
  const counted = db.prepare(`SELECT uid FROM ${COUNTED_COMPANIES} ORDER BY uid`).all().map((r: any) => r.uid);
  const reachable = db.prepare(`SELECT uid FROM ${REACHABLE_COMPANIES} ORDER BY uid`).all().map((r: any) => r.uid);
  assert.deepEqual(counted, ref.counted);
  assert.deepEqual(reachable, ref.reachable);
  for (const uid of ['c-held-pay-gb', 'c-excluded-fin-gb', 'c-withdrawn-auto-de', 'c-held-nyc-us']) assert.ok(!counted.includes(uid), uid);
  assert.ok(reachable.includes('c-held-pay-gb'));
});

test('#7834 direct match: the market list, every market page and the sector list agree on one stored market per company', () => {
  const db = database();
  const ref = reference();
  const rows = db.prepare(GROUPED_BY_MARKET).all() as { market: string; country: string | null; count: number }[];
  const perMarket: Record<string, number> = {};
  for (const r of rows) perMarket[r.market] = (perMarket[r.market] ?? 0) + Number(r.count);
  assert.deepEqual(perMarket, ref.marketsList);
  assert.deepEqual(perMarket, { payments: 2, fintech: 1, autotech: 2 });
  for (const [slug] of MARKETS) {
    const members = db.prepare(`SELECT d.uid FROM ${COUNTED_COMPANIES} d JOIN research_company_mapping m
      ON m.company_uid = d.uid AND m.state = 'mapped' WHERE m.market_slug = ? ORDER BY d.uid`).all(slug).map((r: any) => r.uid);
    assert.deepEqual(members, ref.marketPage(slug), slug);
    assert.equal(members.length, perMarket[slug] ?? 0, `${slug}: page members equal the list count`);
  }
  const sectorOf = new Map(db.prepare('SELECT market_slug, mi_sector FROM research_market_sectors').all().map((r: any) => [r.market_slug, r.mi_sector]));
  const perSector: Record<string, number> = {};
  for (const [slug, n] of Object.entries(perMarket)) { const s = sectorOf.get(slug); if (s) perSector[s as string] = (perSector[s as string] ?? 0) + n; }
  assert.deepEqual(perSector, ref.sectorsList);
  assert.deepEqual(perSector, { 'Synthetic Finance': 3, 'Synthetic Mobility': 2 });
});

test('#7834 direct match: geographies keep the first country target over counted rows, and a country breaks down by stored market', () => {
  const db = database();
  const ref = reference();
  assert.deepEqual(byCode(db.prepare(GROUPED_BY_COUNTRY).all() as any), ref.geographiesList);
  assert.deepEqual(ref.geographiesList, { GB: 5, DE: 2, US: 2 });
  const rows = db.prepare(GROUPED_BY_MARKET).all() as { market: string; country: string | null; count: number }[];
  for (const code of ['GB', 'DE', 'US']) {
    const got: Record<string, number> = {};
    for (const r of rows) if (mapCompanyCountry(r.country).targets[0] === code) got[r.market] = (got[r.market] ?? 0) + Number(r.count);
    assert.deepEqual(got, ref.countryByMarket(code), code);
  }
});

test('#7834 coverage: every counted company not in a market is reported by its state, never dropped', () => {
  const db = database();
  const ref = reference();
  const got = Object.fromEntries((db.prepare(COVERAGE_BY_STATE).all() as any[]).map((r) => [r.state, Number(r.count)]));
  assert.deepEqual(got, ref.coverage);
  assert.equal(Object.values(got).reduce((a, b) => a + b, 0), ref.counted.length);
  assert.deepEqual(got, { mapped: 5, not_yet_considered: 2, outside_tracked_markets: 1, no_label: 1, pinned_unmapped_by_hand: 1 });
});

/**
 * The Companies list filter `state=not_yet_considered` (#7830, contract settled on #7834 and #7830 on 2026-12-10):
 * a counted company with no mapping row is not yet considered, so the filter is a LEFT JOIN that also takes the
 * missing row. #7829's `mapping.shares.not_yet_considered` folds the same companies; its `mapping.states` keeps
 * `no_mapping_row` apart, which a caller folds before comparing with COVERAGE_BY_STATE.
 */
export const FILTER_BY_STATE = `SELECT d.uid AS uid FROM ${COUNTED_COMPANIES} d LEFT JOIN research_company_mapping m ON m.company_uid = d.uid
  WHERE m.state = ? OR (? = 'not_yet_considered' AND m.company_uid IS NULL) ORDER BY d.uid`;

test('#7830 contract: the state filter total equals the coverage facet for every state, the missing mapping row included', () => {
  const db = database();
  const facet = Object.fromEntries((db.prepare(COVERAGE_BY_STATE).all() as any[]).map((r) => [r.state, Number(r.count)]));
  for (const [state, count] of Object.entries(facet)) {
    assert.equal((db.prepare(FILTER_BY_STATE).all(state, state) as any[]).length, count, state);
  }
  const inner = db.prepare(`SELECT COUNT(*) AS n FROM ${COUNTED_COMPANIES} d JOIN research_company_mapping m ON m.company_uid = d.uid
    WHERE m.state = 'not_yet_considered'`).get() as any;
  assert.equal(Number(inner.n), facet.not_yet_considered - 1, 'an inner join drops the company with no mapping row');
  assert.deepEqual((db.prepare(FILTER_BY_STATE).all('not_yet_considered', 'not_yet_considered') as any[]).map((r) => r.uid),
    ['c-listed-none-de', 'c-listed-nyc-gb']);
});

test('#7834 label disagreement: the label rule at read time would place these fixture companies elsewhere', () => {
  // Evidence for the PR's before/after table: the stored market, not the label, decides membership after the switch.
  const disagree = COMPANIES.filter((c) => c.state === 'mapped' && (c.review === null || c.review === 'admitted'))
    .filter((c) => (c.sector === 'bank' && c.market !== 'fintech') || (c.sector === 'automotive industry' && c.market !== 'autotech'));
  assert.deepEqual(disagree.map((c) => c.uid).sort(), ['c-admitted-pay-de', 'c-listed-auto-us', 'c-listed-pay-gb']);
});

test('#7834 query plans: the grouped statements name an index on the review and mapping lookups', (t) => {
  const db = database();
  for (const [name, sql] of [['GROUPED_BY_MARKET', GROUPED_BY_MARKET], ['GROUPED_BY_COUNTRY', GROUPED_BY_COUNTRY], ['COVERAGE_BY_STATE', COVERAGE_BY_STATE]]) {
    const plan = (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as any[]).map((r) => r.detail).join(' | ');
    assert.match(plan, /research_company_reviews.*(PRIMARY KEY|INDEX)|USING (INDEX|PRIMARY KEY)/, `${name}: ${plan}`);
    t.diagnostic(`${name}: ${plan}`);
  }
});

test.todo('#7834 build: GET /markets, /markets/:slug, /geographies, /geographies/:code, /sectors, /sectors/:slug answer the reference above on this fixture');
test.todo('#7834 build: a held fixture record is absent from all six responses and the review table being unreadable gives each route its unreadable answer');
test.todo('#7829 seam: readCompanySummary(env).mapping.markets[] equals GROUPED_BY_MARKET, and mapping.states with no_mapping_row folded into not_yet_considered equals COVERAGE_BY_STATE, on this fixture (S13 ran it in a scratch tree on 2026-12-10; needs #7829 on main)');
test.todo('#7830 seam: the market page members equal the Companies tracked-market filter built by #7830\'s criteria builder (needs #7830 on main)');
test.todo('#7834 export parity: the Markets CSV keeps its header "Companies (taxonomy count)" and each row equals the market list count');
test.todo('#7824 matrix: Markets and Geographies rows give names, countries and counts to every signed-in licence and record-level fields only under the Companies rule (needs #10100 on main)');
test.todo('#7834 index: GROUPED_BY_MARKET and the market-page member read SCAN research_company_mapping (plan above); the build adds an index on research_company_mapping(state, market_slug) in its own migration, per item 4');
test.todo('#7834 listed companies: GET /listed-companies answers every fixture account as main does, handler unchanged');
