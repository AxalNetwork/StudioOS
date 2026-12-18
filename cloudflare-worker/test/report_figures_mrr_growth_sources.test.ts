/**
 * #10477 (D10477) — investor report growth compares like sources, or says it
 * does not.
 *
 * WHAT IS PINNED (assembleReport, the report's figure builder):
 *   - with a same-source baseline and a NEWER other-source baseline, growth is
 *     taken against the same-source one (main took the newest of any source);
 *   - with only an other-source baseline, growth is computed, marked mixed, and
 *     its basis names both sources, dates and amounts;
 *   - with no earlier MRR it stays Not recorded, with no basis;
 *   - the basis sentence is carried into the figures a report stores and
 *     exports (applyChoices keeps it).
 * Synthetic venture only.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/report_figures_mrr_growth_sources.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';
import { applyChoices, assembleReport } from '../src/services/reportFigures.ts';

const Q = { start: '2026-07-01', end: '2026-09-30' };
function world(rows: Array<[string, string, number]>) {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  loadSchema(db);
  db.exec(`INSERT INTO projects (id, uid, name, founder_id) VALUES (7, 'p7', 'Invented Venture', 70);`);
  const ins = db.prepare('INSERT INTO project_metrics (project_id, snapshot_date, source, mrr) VALUES (7, ?, ?, ?)');
  for (const r of rows) ins.run(...r);
  return { DB: d1Over(db) } as any;
}
const growth = async (rows: Array<[string, string, number]>) =>
  (await assembleReport(world(rows), 7, Q, '2026-10-15')).figures.find((f) => f.key === 'growth')!;

test('#10477 a same-source baseline wins over a newer baseline from another source', async () => {
  const g = await growth([['2026-03-31', 'stripe', 10000], ['2026-06-15', 'manual', 15000], ['2026-09-30', 'stripe', 12000]]);
  assert.equal(g.value, 20, '12,000 against stripe\'s 10,000, not the typed 15,000');
  assert.equal(g.basis!.mixed, false);
  assert.deepEqual([g.basis!.baseline.source.provider, g.basis!.baseline.as_of, g.basis!.baseline.mrr], ['stripe', '2026-03-31', 10000]);
  assert.equal(g.basis!.sentence, 'Growth compares connector MRR of 12,000 on 2026-09-30 with connector MRR of 10,000 on 2026-03-31, from the same source (stripe).');
});

test('#10477 only another source before: growth is computed and marked mixed, naming both sources, dates and amounts', async () => {
  const g = await growth([['2026-06-15', 'manual', 15000], ['2026-09-30', 'stripe', 12000]]);
  assert.equal(g.value, -20);
  assert.deepEqual(g.source, { word: 'Connector', provider: 'stripe', computed: true }, 'source keeps its meaning: the current figure');
  assert.equal(g.basis!.mixed, true);
  assert.deepEqual(g.basis!.current, { source: { word: 'Connector', provider: 'stripe', computed: false }, as_of: '2026-09-30', mrr: 12000 });
  assert.deepEqual(g.basis!.baseline, { source: { word: 'Typed', provider: 'manual', computed: false }, as_of: '2026-06-15', mrr: 15000 });
  const sentence = 'Growth compares connector MRR of 12,000 on 2026-09-30 (stripe) with typed MRR of 15,000 on 2026-06-15 (manual): two different sources, so it is not a like-for-like rate.';
  assert.equal(g.basis!.sentence, sentence);
  // What the report stores and exports keeps the basis line.
  const stored = applyChoices([g], [], [], false);
  assert.equal(stored[0].basis!.sentence, sentence);
});

test('#10477 no earlier MRR: growth stays Not recorded, with no basis', async () => {
  const g = await growth([['2026-09-30', 'stripe', 12000]]);
  assert.equal(g.value, null);
  assert.match(g.reason!, /^Not recorded: growth needs MRR recorded in this period and before it/);
  assert.equal(g.basis, undefined);
});
