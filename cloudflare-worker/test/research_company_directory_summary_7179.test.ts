/**
 * D7179 (#7179, the three ◇ items of D7045) — what one company-directory list
 * call costs, and what its summary does and does not say.
 *
 *   summary cost      D7829 rewrote this on purpose: coverage and facets come
 *                     from the stored summary (researchCompanySummary.ts), so a
 *                     list call is the overrides, one keyed summary read, the
 *                     filtered count (none when nothing is filtered) and the
 *                     page. No statement reads the whole directory, with or
 *                     without `country_code`, once a summary is stored.
 *   filtered facets   not drawn: coverage and facets are the whole directory's
 *                     under every filter, and the page says so.
 *   freshness         D7829 rewrote this on purpose: the list now carries when
 *                     its counts were computed, the latest data date and the
 *                     words that a count is a catalogue count.
 *
 * Run with:
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/research_company_directory_summary_7179.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import { listCompanies, parseCompanyQuery } from '../src/services/researchCompanyDirectory.ts';
import { COUNTED_COMPANIES } from '../src/services/researchCompanyRead.ts';
import { d1Over } from './_d1_sqlite.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const migration = (file: string) => readFileSync(resolve(here, `../sql/migrations/${file}`), 'utf8');
const creates = (file: string) => migration(file)
  .split(/;\s*\n/)
  .map((s) => s.replace(/^\s*--.*$/gm, '').trim())
  .filter((s) => /^CREATE\s+(TABLE|INDEX)/i.test(s))
  .map((s) => `${s};`).join('\n');

const COUNTRIES = ['Germany', 'France', 'United States', 'Netherlands', 'Spain'];
const SECTORS = ['robotics', 'software industry', 'Energy storage', null];

function fixture(n = 120) {
  const db = new DatabaseSync(':memory:');
  db.exec(creates('228_research_company_directory.sql'));
  db.exec(migration('375_research_company_directory_columns.sql'));
  // D7823: the directory reads go through the served rows, which join the #7819 review ledger.
  db.exec(migration('202611200052_7819_research_company_review_ledger.sql'));
  // The two directory columns the served rows project that later migrations add (405 also inserts 3000 rows; #7175
  // also alters competitor_analyses), added here alone.
  db.exec('ALTER TABLE research_company_directory ADD COLUMN sic_codes TEXT');
  db.exec('ALTER TABLE research_company_directory ADD COLUMN website_verified_at TEXT');
  db.exec(migration('229_research_market_directory.sql'));
  db.exec(migration('376_research_taxonomy.sql'));
  // D7829: the stored summary, its mapping marker's tables (#7821) and the publisher references (#7810).
  db.exec(migration('202611200052_7810_research_company_publishers.sql'));
  db.exec(migration('202611200102_7821_research_company_classification.sql'));
  db.exec(migration('202612091440_7829_research_company_directory_summary.sql'));
  const ins = db.prepare(
    `INSERT INTO research_company_directory (uid, name, website, country, founded_year, sector, source_url, as_of,
       funding_total, funding_currency, revenue, revenue_currency, employee_count)
     VALUES (?, ?, ?, ?, ?, ?, 'https://www.wikidata.org/wiki/Q1', '2026-10-04', ?, ?, ?, ?, ?)`,
  );
  for (let k = 0; k < n; k += 1) {
    const funded = k % 3 === 0;
    ins.run(`c${k}`, `Company ${k}`, k % 7 ? `https://c${k}.example` : '', COUNTRIES[k % COUNTRIES.length],
      k % 11 ? 1990 + (k % 35) : null, SECTORS[k % SECTORS.length],
      funded ? 1_000_000 + k : null, funded ? (k % 2 ? 'USD' : 'EUR') : null,
      k % 5 === 0 ? 250_000 : null, k % 5 === 0 ? 'EUR' : null, k % 4 === 0 ? 10 + k : null);
  }
  return db;
}

/** The D1 binding, recording every statement a call prepares. */
function counting(db: InstanceType<typeof DatabaseSync>) {
  const inner = d1Over(db);
  const seen: string[] = [];
  return { seen, env: { DB: { ...inner, prepare: (sql: string) => { seen.push(sql.replace(/\s+/g, ' ').trim()); return inner.prepare(sql); } } } as any };
}

const query = (qs: string) => {
  const p = new URLSearchParams(qs);
  return parseCompanyQuery((k) => p.get(k) ?? undefined);
};

/** A whole-directory aggregate: reads the table, binds nothing, filters by nothing the request sent. */
const isWholeDirectory = (sql: string) => /FROM research_company_directory/.test(sql) && !sql.includes('?') && !/SELECT DISTINCT country/.test(sql);

test('summary cost: with a stored summary a list call reads no whole-directory aggregate', async () => {
  const db = fixture();
  await listCompanies({ DB: d1Over(db) } as any, query('')); // the first read computes and stores the summary
  const { seen, env } = counting(db);
  await listCompanies(env, query('q=company&founded_from=2000&founded_to=2020&has=funding&sort=-funding&limit=25&offset=25'));
  assert.equal(seen.length, 4, `one list call prepared:\n${seen.join('\n')}`);
  assert.equal(seen.filter(isWholeDirectory).length, 0, 'coverage and facets come from the stored summary');
  assert.equal(seen.filter((s) => /research_taxonomy_overrides/.test(s)).length, 1, 'the overrides are read once');
  assert.equal(seen.filter((s) => /LEFT JOIN research_company_directory_summary s ON s\.id = 1$/.test(s)).length, 1, 'one keyed summary read');
  // D7823: the count reads the served rows (COUNTED_COMPANIES), so the statement starts with that relation.
  assert.equal(seen.filter((s) => s.startsWith(`SELECT COUNT(*) AS n FROM ${COUNTED_COMPANIES} c WHERE`.replace(/\s+/g, ' '))).length, 1, 'one filtered count');
  assert.equal(seen.filter((s) => /LIMIT \? OFFSET \?$/.test(s)).length, 1, 'one page');
});

test('summary cost: an unfiltered call takes its total from the summary; country_code reads no country list', async () => {
  const db = fixture();
  await listCompanies({ DB: d1Over(db) } as any, query(''));
  const plain = counting(db);
  const r = await listCompanies(plain.env, query('limit=1'));
  assert.equal(r.total, 120);
  assert.equal(plain.seen.length, 3, `an unfiltered call prepared:\n${plain.seen.join('\n')}`);
  assert.equal(plain.seen.filter((s) => /SELECT COUNT\(\*\)/.test(s)).length, 0, 'no count for a total the summary holds');
  const coded = counting(db);
  const de = await listCompanies(coded.env, query('country_code=DE'));
  assert.equal(de.total, 24);
  assert.equal(coded.seen.length, 4, `one list call prepared:\n${coded.seen.join('\n')}`);
  assert.equal(coded.seen.filter((s) => /SELECT DISTINCT country/.test(s)).length, 0, 'the country lookup reads the summary');
  assert.equal(coded.seen.filter(isWholeDirectory).length, 0);
});

test('filtered facets are not drawn: coverage and facets are the whole directory under every filter', async () => {
  const db = fixture();
  const whole = await listCompanies({ DB: d1Over(db) } as any, query(''));
  assert.equal(whole.total, 120);
  for (const qs of ['country=Germany', 'sector_label=robotics', 'sector_label=none', 'has=funding,revenue', 'founded_from=2000&founded_to=2005', 'q=Company 1', 'country_code=FR']) {
    const r = await listCompanies({ DB: d1Over(db) } as any, query(qs));
    assert.ok(r.total < whole.total, `${qs} narrows the results`);
    assert.deepEqual(r.facets, whole.facets, `${qs}: the facet counts stay whole-directory`);
    assert.deepEqual(r.coverage, whole.coverage, `${qs}: coverage stays whole-directory`);
  }
});

test('freshness: the list carries when its counts were computed, the latest data date and what a count is', async () => {
  const r: any = await listCompanies({ DB: d1Over(fixture()) } as any, query(''));
  assert.deepEqual(Object.keys(r.coverage).sort(), ['fields', 'of'], 'coverage keeps its fields');
  assert.equal(r.summary.status, 'computed', 'the first read computes the summary');
  assert.match(r.summary.computed_at, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.equal(r.summary.latest_data_on, '2026-10-04', 'the latest as-of date among the served rows');
  assert.match(r.summary.basis, /catalogue counts/);
  assert.match(r.summary.basis, /not the size or share of any market/);
});
