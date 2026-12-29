/**
 * D9030 (#9030): the operator's driver against the real recompute (`recomputeCompanyClassifications`) on the migrated
 * schema. Whatever way the run is cut, the totals it prints are what the database then holds. Synthetic companies only.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/research_company_recompute_reconcile_9030.test.ts
 */
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { runRecompute } from '../../scripts/research-company-recompute.mjs';
import { recomputeCompanyClassifications } from '../src/services/researchCompanyClassification.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

after(removeMigratedDatabases);
const ROWS = 257;

function world() {
  const db = migratedDatabase();
  const market = String((db.prepare('SELECT slug FROM research_market_directory ORDER BY slug LIMIT 1').get() as any)?.slug ?? 'synthetic');
  db.prepare('INSERT OR IGNORE INTO research_market_directory(slug, name) VALUES (?, ?)').run(market, 'Synthetic market');
  const company = db.prepare(`INSERT INTO research_company_directory(uid, name, website, country, sector, source_url, as_of) VALUES (?, ?, '', '', ?, 'https://example.invalid/c', '2026-10-04')`);
  for (let i = 0; i < ROWS; i++) company.run(`syn-${String(i).padStart(4, '0')}`, `Synthetic ${i}`, i % 3 ? `Synthetic label ${i % 7}` : null);
  db.prepare(`INSERT INTO research_taxonomy_overrides(kind, raw_value, target, method, note, author) VALUES ('company_sector', 'Synthetic label 1', ?, 'manual', 'Synthetic', 1), ('company_sector', 'Synthetic label 2', '', 'manual', 'Synthetic', 1)`).run(market);
  const env = { DB: d1Over(db) } as any;
  const answer = async (_url: string, init: any) => {
    const b = JSON.parse(init.body);
    const r = await recomputeCompanyClassifications(env, b.after, b.limit, b.rules_version ?? null);
    return Response.json(r.stale ? { error: 'recompute_rules_changed' } : r, { status: r.stale ? 409 : 200 });
  };
  const held = (column: string) => Object.fromEntries((db.prepare(`SELECT COALESCE(${column}, 'none') AS k, COUNT(*) AS n FROM research_company_mapping GROUP BY 1`).all() as any[]).map((r) => [r.k, Number(r.n)]));
  const drive = (o: object = {}) => runRecompute({ origin: 'https://synthetic.invalid', fetchImpl: answer as any, ...o });
  return { db, held, drive };
}

test('a whole run counts every company once, and its totals are the stored mapping’s', async () => {
  for (const limit of [100, 1, 37, 64]) {
    const w = world();
    const r: any = await w.drive({ limit, expectRows: ROWS });
    assert.deepEqual([r.complete, r.counts_cover, r.reconciled, r.pages], [true, 'whole_catalogue', true, Math.ceil(ROWS / limit)]);
    assert.deepEqual(r.counts.state, w.held('state'));
    assert.deepEqual(r.counts.method, w.held('method'));
    assert.ok(Object.keys(r.counts.state).length >= 3, 'the fixture reaches several states');
  }
});

test('a bounded run and its resume together equal one whole run, and an override between them is caught', async () => {
  const w = world();
  const first: any = await w.drive({ maxPages: 1 });
  assert.deepEqual([first.stopped.code, first.processed], ['page_limit', 100]);
  const rest: any = await w.drive({ after: first.stopped.at_after, rulesVersion: first.rules_version });
  assert.deepEqual([rest.complete, rest.counts_cover, first.processed + rest.processed], [true, 'since_resume', ROWS]);
  const total: Record<string, number> = { ...first.counts.state };
  for (const [k, n] of Object.entries(rest.counts.state)) total[k] = (total[k] ?? 0) + Number(n);
  assert.deepEqual(total, w.held('state'));

  w.db.exec('INSERT INTO research_company_mapping_revision(id, revision) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET revision = revision + 1');
  const again: any = await w.drive({ after: first.stopped.at_after, rulesVersion: first.rules_version });
  assert.deepEqual([again.complete, again.restarts, again.counts_cover, again.processed], [true, 1, 'whole_catalogue', ROWS], 'the resume starts over and then covers everything');
});

test('a company added behind the cursor is not in the totals, and --expect-rows says so', async () => {
  const w = world();
  let calls = 0;
  const r: any = await w.drive({ expectRows: ROWS + 1, fetchImpl: async (u: string, i: any) => {
    const b = JSON.parse(i.body);
    const page = await recomputeCompanyClassifications({ DB: d1Over(w.db) } as any, b.after, b.limit, b.rules_version ?? null);
    if (++calls === 1) w.db.prepare(`INSERT INTO research_company_directory(uid, name, website, country, source_url, as_of) VALUES ('aaa-late', 'Late', '', '', 'https://example.invalid/l', '2026-10-04')`).run();
    return Response.json(page);
  } });
  assert.deepEqual([r.complete, r.processed, r.reconciled], [true, ROWS, false]);
});
