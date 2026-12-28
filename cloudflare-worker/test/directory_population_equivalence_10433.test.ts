/**
 * D10433 (#10433) — the Research company and fund directories' rows, totals and facet counts, compared with a slow
 * reference written in plain JavaScript over the shared corpus (`fixtures/directory_corpus.ts`). No SQL in the reference.
 *
 * Known divergences are `todo` cases that name the issue that owns them; its pull request switches them on.
 *
 * Run with:
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/directory_population_equivalence_10433.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import research from '../src/routes/research.ts';
import { d1Over } from './_d1_sqlite.mjs';
import {
  COMPANIES, FUNDS, LISTS, LONG_COMPANY_PREFIX, LONG_FUND_PREFIX, loadDirectoryCorpus, servedCompanies, servedFunds,
  type CorpusCompany, type CorpusFund,
} from './fixtures/directory_corpus.ts';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const USER = 11;
const migration = (file: string) => readFileSync(new URL(`../sql/migrations/${file}`, import.meta.url), 'utf8');
/** The CREATE TABLE and INDEX statements of a migration, without the rows it inserts. */
const creates = (file: string) => migration(file).split(/;\s*\n/).map((s) => s.replace(/^\s*--.*$/gm, '').trim())
  .filter((s) => /^CREATE\s+(TABLE|INDEX)/i.test(s)).map((s) => `${s};`).join('\n');

const db = new DatabaseSync(':memory:');
db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, role TEXT NOT NULL, is_active INTEGER NOT NULL DEFAULT 1, jwt_min_iat INTEGER, name TEXT, email TEXT);
  INSERT INTO users (id, role, name, email) VALUES (${USER}, 'founder', 'Synthetic Founder', 'founder@example.invalid')`);
db.exec(creates('228_research_company_directory.sql'));
db.exec(migration('375_research_company_directory_columns.sql'));
db.exec(migration('202611200052_7819_research_company_review_ledger.sql'));
db.exec('ALTER TABLE research_company_directory ADD COLUMN sic_codes TEXT; ALTER TABLE research_company_directory ADD COLUMN website_verified_at TEXT');
db.exec(creates('370_company_research_tables.sql'));
db.exec(creates('365_research_eurotech_fund_directory.sql'));
db.exec(creates('202611180052_7166_research_fund_directory_vehicles.sql'));
db.exec(migration('202611270508_7744_research_fund_size_currency_and_kind.sql'));
db.exec(creates('406_research_fund_sources.sql'));
db.exec(creates('202611222146_7825_research_record_identity.sql'));
db.exec(migration('229_research_market_directory.sql'));
db.exec(migration('376_research_taxonomy.sql'));
loadDirectoryCorpus(db);

const app = new Hono<any>();
app.route('/api/research', research);
const token = await new SignJWT({ user_id: USER, role: 'founder' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
  .sign(new TextEncoder().encode(JWT_SECRET));

type Params = Record<string, string | number>;
async function read(path: string, params: Params = {}) {
  const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
  const res = await app.request(`/api/research/${path}?${qs}`, { headers: { Authorization: `Bearer ${token}` } }, { JWT_SECRET, ENVIRONMENT: 'production', DB: d1Over(db) });
  return { status: res.status, type: res.headers.get('content-type') ?? '', body: await res.json().catch(() => null) as any };
}

/** Every page of a query, five rows at a time: the uids in order, each page's total, and the first page's answer. */
async function walk(path: string, params: Params) {
  const uids: string[] = []; const totals = new Set<number>(); let first: any = null;
  for (let offset = 0; ; offset += 5) {
    const { status, body } = await read(path, { ...params, limit: 5, offset });
    assert.equal(status, 200, JSON.stringify(body));
    first ??= body;
    totals.add(body.total);
    uids.push(...body.items.map((i: any) => i.uid));
    if (body.items.length < 5) return { uids, totals: [...totals], first };
  }
}

/* ------------------------------------------------------------------ the reference */

const lower = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
const has = (text: string | null, term: string) => text !== null && lower(text).includes(lower(term));
const blank = (s: string | null) => s === null || s.trim() === '';
type Key = string | number | null;
const compare = (a: Key, b: Key) => (typeof a === 'string' && typeof b === 'string' ? Buffer.compare(Buffer.from(a), Buffer.from(b)) : Number(a) - Number(b));
/** Sort by each key in turn; a missing first key sorts last in both directions, and the uid settles a tie. */
function order<T extends { uid: string }>(rows: T[], keys: Array<[(r: T) => Key, 1 | -1]>): string[] {
  return [...rows].sort((a, b) => {
    for (const [key, dir] of keys) {
      const x = key(a); const y = key(b);
      if (x === null || y === null) { if (x !== y) return x === null ? 1 : -1; continue; }
      const d = compare(x, y); if (d) return d * dir;
    }
    return compare(a.uid, b.uid);
  }).map((r) => r.uid);
}
/** How many rows carry each value; a row may carry several. */
function tally<T>(rows: T[], valuesOf: (r: T) => string[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rows) for (const v of valuesOf(r)) out[v] = (out[v] ?? 0) + 1;
  return out;
}
const counted = (list: any[], key: string, keepZero = false) => Object.fromEntries(list.filter((x) => keepZero || x.count > 0).map((x) => [x[key], x.count]));

/* ------------------------------------------------------------------ companies */

const COMPANY_FILTERS: Record<string, (c: CorpusCompany, v: string) => boolean> = {
  q: (c, v) => has(c.name, v) || has(c.website, v),
  country: (c, v) => c.country === v,
  country_code: (c, v) => c.code === v,
  sector: (c, v) => has(c.sector, v.replaceAll('-', ' ')),
  sector_label: (c, v) => (v === 'none' ? blank(c.sector) : c.sector?.trim() === v),
  founded_from: (c, v) => c.year !== null && c.year >= Number(v),
  founded_to: (c, v) => c.year !== null && c.year <= Number(v),
  has: (c, v) => v.split(',').every((h) => ({ funding: c.funding, revenue: c.revenue, headcount: c.employees })[h] !== null),
};
const cName = (c: CorpusCompany) => lower(c.name);
const COMPANY_ORDER: Record<string, Array<[(c: CorpusCompany) => Key, 1 | -1]>> = {
  'name': [[cName, 1]], '-name': [[cName, -1]],
  'founded': [[(c) => c.year, 1], [cName, 1]], '-founded': [[(c) => c.year, -1], [cName, 1]],
  // Currency first, so no amount is ranked against another currency's.
  'funding': [[(c) => (c.funding === null ? null : c.currency), 1], [(c) => c.funding, 1], [cName, 1]],
  '-funding': [[(c) => (c.funding === null ? null : c.currency), 1], [(c) => c.funding, -1], [cName, 1]],
};
const companyMatches = (p: Params) => servedCompanies().filter((c) => Object.entries(p).every(([k, v]) => k === 'sort' || COMPANY_FILTERS[k](c, String(v))));

const COMPANY_QUERIES: Params[] = [
  {}, { q: 'mill' }, { q: 'MILL' }, { q: 'twin pines' }, { q: '%_' }, { q: '%' }, { q: 'Café' }, { q: 'percent.example' }, { q: 'no such company' },
  { q: LONG_COMPANY_PREFIX.slice(0, 40) }, { country: 'Germany' }, { country_code: 'US' }, { country_code: 'IS' }, { sector: 'quantum-widgets' },
  { sector_label: 'Forestry' }, { sector_label: 'none' }, { sector_label: 'Hidden Sector' }, { founded_from: 2015, founded_to: 2018 },
  { has: 'funding' }, { has: 'revenue,headcount' }, { q: 'mill', country_code: 'ES', has: 'funding' },
  { sort: '-name' }, { sort: 'founded' }, { sort: '-founded' }, { sort: 'funding' }, { sort: '-funding' },
];

for (const p of COMPANY_QUERIES) {
  test(`companies ${JSON.stringify(p)}: rows, order and total equal the reference`, async () => {
    const got = await walk('company-directory', p);
    const want = order(companyMatches(p), COMPANY_ORDER[String(p.sort ?? 'name')]);
    assert.deepEqual(got.uids, want);
    assert.deepEqual(got.totals, [want.length], 'every page states the same exact total');
    companyCounts(got.first);
  });
}

/** Company coverage and facets count the whole served directory, whatever the query (D7829). Unknowns are the gap to `of`. */
function companyCounts(body: any) {
  const all = servedCompanies();
  const n = (f: (c: CorpusCompany) => boolean) => all.filter(f).length;
  assert.deepEqual(body.coverage, { of: all.length, fields: {
    website: n((c) => !blank(c.website)), country: n((c) => !blank(c.country)), founded_year: n((c) => c.year !== null), sector: n((c) => !blank(c.sector)),
    funding: n((c) => c.funding !== null), last_round: n((c) => c.last_round !== null), revenue: n((c) => c.revenue !== null), headcount: n((c) => c.employees !== null),
  } });
  assert.deepEqual(counted(body.facets.sector_labels, 'label', true), tally(all, (c) => (blank(c.sector) ? [] : [c.sector!.trim()])));
  assert.equal(body.facets.sector_none, n((c) => blank(c.sector)));
  assert.equal(body.facets.sector_none + body.facets.sector_labels.reduce((t: number, x: any) => t + x.count, 0), all.length, 'every company is under one label or none');
  assert.deepEqual(counted(body.facets.countries, 'country', true), tally(all, (c) => (blank(c.country) ? [] : [c.country!])));
  for (const x of body.facets.countries) assert.equal(x.code, all.find((c) => c.country === x.country)!.code, x.country);
  assert.deepEqual(body.facets.has, { funding: n((c) => c.funding !== null), revenue: n((c) => c.revenue !== null), headcount: n((c) => c.employees !== null) });
}

/* ------------------------------------------------------------------ funds */

const M = 1_000_000_00;
const BANDS: Array<[string, number, number]> = [['lt25', -Infinity, 25 * M], ['25-50', 25 * M, 50 * M], ['50-100', 50 * M, 100 * M],
  ['100-250', 100 * M, 250 * M], ['250-500', 250 * M, 500 * M], ['500+', 500 * M, Infinity]];
const sizeIn = (f: CorpusFund, ccy: string) => (f.currency === ccy ? f.size_cents : null);
const bandOf = (cents: number | null) => (cents === null ? 'none' : BANDS.find(([, lo, hi]) => cents >= lo && cents < hi)![0]);
const backing = (flag: 0 | 1, f: CorpusFund) => (flag ? 'backed' : blank(f.lps) ? 'unknown' : 'not_backed');
const ccyOf = (p: Params) => String(p.size_currency ?? 'EUR');

const FUND_FILTERS: Record<string, (f: CorpusFund, v: string, p: Params) => boolean> = {
  q: (f, v) => has(f.name, v) || (f.number !== null && has(`${f.name} ${f.number}`, v)) || [f.legal_name, ...(f.aliases ?? [])].some((n) => has(n ?? null, v)),
  hq_country: (f, v) => (v === 'none' ? blank(f.hq) : f.hq_codes.includes(v)),
  focus: (f, v) => (v === 'none' ? blank(f.focus) : f.markets.includes(v)),
  size_band: (f, v, p) => bandOf(sizeIn(f, ccyOf(p))) === v,
  size_min: (f, v, p) => (sizeIn(f, ccyOf(p)) ?? -1) >= Number(v) * 100,
  size_max: (f, v, p) => (sizeIn(f, ccyOf(p)) ?? Infinity) <= Number(v) * 100,
  size_currency: () => true,
  vintage: (f, v) => (v === 'none' ? f.year === null : f.year === Number(v)),
  vintage_from: (f, v) => f.year !== null && f.year >= Number(v),
  vintage_to: (f, v) => f.year !== null && f.year <= Number(v),
  eif: (f, v) => backing(f.eif, f) === (v === '1' ? 'backed' : 'not_backed'),
  eifo: (f, v) => backing(f.eifo, f) === (v === '1' ? 'backed' : 'not_backed'),
  kind: (f, v) => (f.kind ?? 'none') === v,
};
const fName = (f: CorpusFund) => lower(f.name);
const fundOrder = (p: Params): Array<[(f: CorpusFund) => Key, 1 | -1]> => {
  const sort = String(p.sort ?? 'name'); const dir = sort.startsWith('-') ? -1 : 1;
  if (sort.endsWith('vintage')) return [[(f) => f.year, dir], [fName, 1]];
  // A size is never ranked against one in another currency, so the funds with none in the asked one come last, by name.
  if (sort.endsWith('size')) return [[(f) => sizeIn(f, ccyOf(p)), dir], [fName, 1]];
  return [[fName, dir]];
};
/** The served funds every filter keeps, except the filters named by `omit`. */
const fundMatches = (p: Params, ...omit: string[]) =>
  servedFunds().filter((f) => Object.entries(p).every(([k, v]) => k === 'sort' || omit.includes(k) || FUND_FILTERS[k](f, String(v), p)));

const FUND_QUERIES: Params[] = [
  {}, { q: 'vessel' }, { q: 'twin oak iii' }, { q: 'calendula' }, { q: 'crimson dusk' }, { q: 'no such fund' }, { hq_country: 'DE' }, { hq_country: 'US' },
  { hq_country: 'none' }, { focus: 'fintech' }, { focus: 'none' }, { size_band: 'lt25' }, { size_band: '25-50' }, { size_band: 'none', size_currency: 'USD' },
  { size_min: 25_000_000, size_max: 60_000_000, kind: 'vehicle' }, { vintage: 'none' }, { vintage_from: 2019, vintage_to: 2021, focus: 'fintech', eif: 0 },
  { eifo: 1, kind: 'vehicle' }, { sort: '-vintage', kind: 'vehicle' }, { sort: '-size', size_currency: 'USD' }, { sort: 'size' }, { kind: 'none' },
];

for (const p of FUND_QUERIES) {
  test(`funds ${JSON.stringify(p)}: rows, order, total and every facet equal the reference`, async () => {
    const got = await walk('fund-directory', p);
    const want = order(fundMatches(p), fundOrder(p));
    // The order of the funds a size sort cannot rank is the todo case below: here they must follow, each once.
    const ranked = String(p.sort ?? '').endsWith('size') ? fundMatches(p).filter((f) => sizeIn(f, ccyOf(p)) !== null).length : want.length;
    assert.deepEqual(got.uids.slice(0, ranked), want.slice(0, ranked));
    assert.deepEqual(got.uids.slice(ranked).sort(), want.slice(ranked).sort());
    assert.deepEqual(got.totals, [want.length], 'every page states the same exact total');
    fundCounts(got.first, p);
  });
}

/** Each fund facet counts the rows every OTHER filter keeps; coverage counts the whole served directory. */
function fundCounts(body: any, p: Params) {
  const { facets, facets_unmapped: unmapped } = body;
  const hq = fundMatches(p, 'hq_country'); const focus = fundMatches(p, 'focus');
  const count = <T,>(rows: T[], f: (r: T) => boolean) => rows.filter(f).length;
  assert.deepEqual(counted(facets.hq_country, 'value'), tally(hq, (f) => (blank(f.hq) ? ['none'] : f.hq_codes)));
  assert.equal(unmapped.hq_country, count(hq, (f) => !blank(f.hq) && !f.hq_codes.length));
  assert.deepEqual(counted(facets.focus, 'value'), tally(focus, (f) => (blank(f.focus) ? ['none'] : f.markets)));
  assert.equal(unmapped.focus, count(focus, (f) => !blank(f.focus) && !f.markets.length));
  assert.deepEqual(counted(facets.vintage, 'value'), tally(fundMatches(p, 'vintage', 'vintage_from', 'vintage_to'), (f) => [f.year === null ? 'none' : String(f.year)]));
  const bySize = tally(fundMatches(p, 'size_band', 'size_min', 'size_max'), (f) => [bandOf(sizeIn(f, ccyOf(p)))]);
  assert.deepEqual({ ...counted(facets.size_band, 'value', true), none: facets.size_not_comparable },
    Object.fromEntries([...BANDS.map(([v]) => v), 'none'].map((v) => [v, bySize[v] ?? 0])));
  for (const k of ['eif', 'eifo'] as const) {
    assert.deepEqual(facets[k], { backed: 0, not_backed: 0, unknown: 0, ...tally(fundMatches(p, k), (f) => [backing(f[k], f)]) }, k);
  }
  assert.deepEqual(counted(facets.kind, 'value'), tally(fundMatches(p, 'kind'), (f) => [f.kind ?? 'none']));

  const all = servedFunds(); const n = (f: (x: CorpusFund) => boolean) => count(all, f);
  assert.equal(body.coverage.total, all.length);
  assert.deepEqual(body.coverage.fields, {
    size_eur: n((f) => f.currency === 'EUR'), size_usd: n((f) => f.currency === 'USD'), size_unknown_currency: n((f) => f.size_cents !== null && f.currency === null),
    size_by_currency: tally(all, (f) => (f.currency ? [f.currency] : [])), hq: n((f) => !blank(f.hq)), website: 0, linkedin: 0, sector_focus: n((f) => !blank(f.focus)),
    fund_year: n((f) => f.year !== null), notable_lps: n((f) => !blank(f.lps)), fund_number: n((f) => f.number !== null),
  });
  assert.deepEqual(counted(body.coverage.kinds, 'value'), tally(all, (f) => [f.kind ?? 'none']));
  const inList = (verdict: string | null) => FUNDS.filter((f) => LISTS.find((l) => l.name === f.list)!.verdict === verdict).length;
  assert.deepEqual([body.unreviewed_withheld.lists, body.unreviewed_withheld.funds], [1, inList(null)]);
  assert.deepEqual(body.removed_sources.map((s: any) => s.funds_withheld), [inList('not allowed')]);
}

/* ------------------------------------------------------------------ the corpus, and what still differs */

test('the corpus holds the cases it is for', () => {
  assert.deepEqual([COMPANIES.length, servedCompanies().length, FUNDS.length, servedFunds().length], [19, 16, 14, 12]);
  assert.ok(LONG_COMPANY_PREFIX.length > 48 && LONG_FUND_PREFIX.length > 48);
  for (const k of ['country', 'year', 'sector', 'funding', 'last_round', 'revenue', 'employees'] as const) assert.ok(servedCompanies().some((c) => c[k] === null), k);
  for (const k of ['number', 'hq', 'focus', 'size_cents', 'currency', 'year', 'lps', 'kind'] as const) assert.ok(servedFunds().some((f) => f[k] === null), k);
});

const found = async (path: string, q: string) => (await walk(path, { q })).uids;
const PATH = { companies: 'company-directory', funds: 'fund-directory' };

test('companies: an unaccented term finds the accented name too', { todo: '#7832' }, async () => {
  assert.deepEqual((await found(PATH.companies, 'cafe eclair')).sort(), ['accented', 'plain']);
});
test('companies: an accented capital matches its small letter', { todo: '#7832' }, async () => {
  assert.deepEqual(await found(PATH.companies, 'éclair systems'), ['accented']);
});
test('companies: an alias finds the company', { todo: '#7833' }, async () => {
  assert.deepEqual(await found(PATH.companies, 'turnsole'), ['renamed']);
});
test('companies: a legal name finds the company', { todo: '#7833' }, async () => {
  assert.deepEqual(await found(PATH.companies, 'violet dawn'), ['renamed']);
});
test('companies: a term over 48 characters matches the whole term, not its first 48', { todo: 'no issue owns this for companies yet; #10428 owns it for funds' }, async () => {
  assert.deepEqual(await found(PATH.companies, `${LONG_COMPANY_PREFIX} Two`), ['long-two']);
});
test('funds: a term over 48 characters matches the whole term, not its first 48', { todo: '#10428' }, async () => {
  assert.deepEqual(await found(PATH.funds, `${LONG_FUND_PREFIX} Two`), ['f-long-two']);
});
test('funds: an unaccented term finds the accented name too', { todo: '#10428' }, async () => {
  assert.deepEqual((await found(PATH.funds, 'evora')).sort(), ['f-accented', 'f-plain']);
});
test('funds: a size sort never ranks the funds with no size in the asked currency by their figure', { todo: 'no issue owns this yet' }, async () => {
  const p = { sort: '-size', size_currency: 'USD' };
  assert.deepEqual((await walk(PATH.funds, p)).uids, order(fundMatches(p), fundOrder(p)));
});
test('companies: the export of a filtered list holds exactly the rows the list counts', { todo: '#7831' }, async () => {
  const res = await read('company-directory/export', { q: 'mill' });
  assert.equal(res.status, 200, 'no export route exists yet');
});
