/**
 * #10427 (D10427): the total and the rows of one directory answer are read from one state of the database.
 * A database wrapper commits a write after the first of the two reads; in one `DB.batch` nothing can land between
 * them, and in two statements it can. Synthetic rows on the real migrated schema.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/directory_count_page_snapshot_10427.test.ts
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { listCompanies, parseCompanyQuery, SORTS as COMPANY_SORTS } from '../src/services/researchCompanyDirectory.ts';
import { listDirectory, parseDirectoryQuery, SORTS as FUND_SORTS } from '../src/services/researchFundDirectory.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

after(removeMigratedDatabases);
const WORD = 'Zzsnapshot';
const LIST = 'Synthetic snapshot list';

function fixture() {
  const db = migratedDatabase();
  // The migrated schema carries no rows, so the list and its terms review are the test's own.
  db.prepare(`INSERT INTO research_fund_sources(source_name, title, terms_status, terms_quote, evidence_url, evidence, verdict, verdict_reason, reviewed_on)
    VALUES (?, 'Synthetic list', 'found', 'Synthetic terms', 'https://example.invalid/terms', 'Synthetic evidence', 'republish allowed', 'Synthetic', '2026-10-04')`).run(LIST);
  const company = db.prepare(`INSERT INTO research_company_directory(uid, name, website, country, founded_year, funding_total, funding_currency, source_url, as_of)
    VALUES (?, ?, 'https://example.invalid', 'Germany', ?, ?, 'USD', 'https://example.invalid/c', '2026-10-04')`);
  const fund = db.prepare(`INSERT INTO research_fund_directory(uid, name, hq, fund_year, fund_size_cents, fund_size_currency, source_name, source_url, as_of)
    VALUES (?, ?, 'Berlin', ?, ?, 'EUR', ?, 'https://example.invalid/f', '2026-10-04')`);
  const add = {
    company: (id: string, i = 0) => { company.run(`co-${id}`, `${WORD} ${id}`, i % 2 ? 2000 + i : null, i % 3 ? i * 1000 : null); },
    fund: (id: string, i = 0) => { fund.run(`fu-${id}`, `${WORD} ${id}`, i % 2 ? 2000 + i : null, i % 3 ? i * 1000 : null, LIST); },
  };
  for (const [i, id] of ['b', 'c', 'd', 'e', 'f'].entries()) { add.company(id, i); add.fund(id, i); }
  return { db, add, close: () => db.close() };
}

/**
 * The same database, with `write` committed once, straight after the first count or page read of `table` answers.
 * A batch is one transaction, so its write lands only after the whole batch.
 */
function writingBetween(db: any, table: string, write: () => void) {
  const inner: any = d1Over(db);
  const seen = { write: 0, batches: [] as string[][] };
  const isRead = (sql: string) => new RegExp(`${table}`).test(sql) && (/^SELECT COUNT\(\*\) AS n/.test(sql) || /LIMIT \? OFFSET \?/.test(sql));
  const land = (sql: string) => { if (!seen.write && isRead(sql)) { seen.write = 1; write(); } };
  const wrap = (sql: string, st: any): any => ({
    sql, st, bind: (...a: unknown[]) => wrap(sql, st.bind(...a)),
    all: async () => { const r = await st.all(); land(sql); return r; },
    first: async (...a: unknown[]) => { const r = await st.first(...a); land(sql); return r; },
    run: async () => { const r = await st.run(); land(sql); return r; },
  });
  const DB = {
    prepare: (sql: string) => wrap(sql, inner.prepare(sql)),
    batch: async (list: any[]) => { const r = await inner.batch(list.map((s) => s.st)); seen.batches.push(list.map((s) => s.sql)); for (const s of list) land(s.sql); return r; },
  };
  return { env: { DB } as any, seen };
}

const companies = (env: any, q: Record<string, string>) => listCompanies(env, parseCompanyQuery((k) => q[k]));
const funds = (env: any, q: Record<string, string>) => listDirectory(env, parseDirectoryQuery((k) => q[k]));
const KINDS = [
  { kind: 'company', table: 'research_company_directory', read: companies, prefix: 'co-', sorts: Object.keys(COMPANY_SORTS) },
  { kind: 'fund', table: 'research_fund_directory', read: funds, prefix: 'fu-', sorts: Object.keys(FUND_SORTS) },
] as const;

for (const k of KINDS) {
  test(`${k.kind}: a row added or removed while the list is read never splits the total from the rows`, async () => {
    for (const change of ['insert', 'delete'] as const) {
      const f = fixture();
      try {
        const w = writingBetween(f.db, k.table, () => {
          if (change === 'insert') f.add[k.kind]('a'); else f.db.prepare(`DELETE FROM ${k.table} WHERE uid = ?`).run(`${k.prefix}b`);
        });
        const r: any = await k.read(w.env, { q: WORD });
        assert.equal(w.seen.write, 1, 'the write landed while the list was being read');
        assert.equal(r.snapshot, true);
        assert.equal(r.items.length, r.total, `${change}: ${r.items.length} rows under a total of ${r.total}`);
        assert.equal(r.total, 5, `${change}: the state before the write`);
        const after: any = await k.read({ DB: d1Over(f.db) }, { q: WORD });
        assert.equal(after.total, change === 'insert' ? 6 : 4, 'the write was committed');
      } finally { f.close(); }
    }
  });

  test(`${k.kind}: on a quiet database every sort answers the ids, order and total the two statements give`, async () => {
    const f = fixture();
    try {
      for (const sort of k.sorts) {
        const w = writingBetween(f.db, k.table, () => {});
        const asked = { q: WORD, sort, limit: '3', offset: '1' };
        const r: any = await k.read(w.env, asked);
        assert.equal(w.seen.batches.length, 1, sort);
        const [countSql, pageSql] = w.seen.batches[0];
        assert.match(countSql, /^SELECT COUNT\(\*\) AS n/); assert.match(pageSql, /LIMIT \? OFFSET \?$/);
        const all: any = await k.read(w.env, { q: WORD, sort });
        assert.deepEqual(r.items.map((x: any) => x.uid), all.items.slice(1, 4).map((x: any) => x.uid), sort);
        assert.deepEqual([r.total, r.items.length, all.total, all.items.length], [5, 3, 5, 5], sort);
      }
      const byName: any = await k.read({ DB: d1Over(f.db) }, { q: WORD, sort: 'name' });
      assert.deepEqual(byName.items.map((x: any) => x.uid), ['b', 'c', 'd', 'e', 'f'].map((x) => `${k.prefix}${x}`));
      const down: any = await k.read({ DB: d1Over(f.db) }, { q: WORD, sort: '-name' });
      assert.deepEqual(down.items.map((x: any) => x.uid), ['f', 'e', 'd', 'c', 'b'].map((x) => `${k.prefix}${x}`));
    } finally { f.close(); }
  });
}

test('company: with no filter the total is the stored summary’s, and the answer says it is not one state', async () => {
  const f = fixture();
  try {
    const r: any = await companies({ DB: d1Over(f.db) }, {});
    assert.equal(r.snapshot, false);
    assert.equal(typeof r.total, 'number');
    assert.ok(r.items.length > 0);
    const filtered: any = await companies({ DB: d1Over(f.db) }, { q: 'no such synthetic company' });
    assert.deepEqual([filtered.snapshot, filtered.total, filtered.items], [true, 0, []]);
  } finally { f.close(); }
});
