/**
 * #7830 (D7830): each row of the company directory's list says its review status, in the profile's own names and
 * values, and a record on hold is still in no row and no total. Synthetic companies on the real schema.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/research_company_list_review_7830.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { SORTS, getCompany, listCompanies, parseCompanyQuery } from '../src/services/researchCompanyDirectory.ts';

test('a list row and the profile give one review status and one reason; a held record is in neither the rows nor the total', async () => {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  try {
    db.exec('DELETE FROM research_company_directory');
    db.exec("INSERT INTO users (id, email, name, role) VALUES (1, 'reviewer@example.test', 'Sample reviewer', 'admin')");
    const add = db.prepare(`INSERT INTO research_company_directory (uid, name, website, country, sector, source_name, source_url, as_of)
      VALUES (?, ?, 'https://example.test', 'Germany', 'robotics', 'Synthetic Registry', 'https://example.test/s', '2026-09-30')`);
    const review = db.prepare("INSERT INTO research_company_reviews (uid, status, reason_code, reviewer, reviewed_on) VALUES (?, ?, ?, 1, '2026-11-20')");
    for (const uid of ['plain', 'checked', 'held', 'excluded', 'withdrawn']) add.run(uid, `${uid} Robotics`);
    review.run('checked', 'admitted', 'verified');
    review.run('held', 'held', 'quality_hold');
    review.run('excluded', 'excluded', 'out_of_scope');
    review.run('withdrawn', 'withdrawn', 'source_withdrawn');
    const env: any = { DB: d1Over(db) };
    for (const sort of Object.keys(SORTS)) for (const extra of [{}, { q: 'Robotics' }] as Record<string, string>[]) {
      const list: any = await listCompanies(env, parseCompanyQuery((k) => ({ sort, ...extra } as Record<string, string>)[k]));
      assert.equal(list.total, 2, sort);
      const rows = Object.fromEntries(list.items.map((i: any) => [i.uid, [i.review_status, i.review_reason]]));
      assert.deepEqual(rows, {
        plain: ['not_recorded', 'No review recorded'],
        checked: ['admitted', 'The recorded evidence has been checked.'],
      }, sort);
      for (const item of list.items) {
        const { item: one } = (await getCompany(env, item.uid)) as any;
        assert.deepEqual([one.review_status, one.review_reason], rows[item.uid], `${item.uid}: the profile agrees`);
        assert.equal('reason' in item || 'reason_code' in item || 'reviewer' in item, false, 'and nothing else of the review');
      }
    }
    const { item: held } = (await getCompany(env, 'held')) as any;
    assert.deepEqual([held.review_status, held.review_reason], ['held', 'This record is held while its quality is checked.'], 'held is said where the record opens');
  } finally { db.close(); }
});
