// D7012 (#7012): `GET /api/articles/sectors` says how many published articles each sector has, and when the count
// cannot be read it still answers the taxonomy, without a count. Synthetic rows only.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import articles from '../src/routes/articles.ts';
import { SECTORS } from '../src/data/sectors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

after(removeMigratedDatabases);
const app = new Hono<any>();
app.route('/a', articles);

function world() {
  const db = migratedDatabase();
  db.exec("DELETE FROM articles; INSERT INTO users (id, uid, name, email, role) VALUES (901, 'u901', '[Author A]', 'a@example.test', 'founder');");
  const add = db.prepare("INSERT INTO articles (slug, title, author_user_id, sector, status, published_at) VALUES (?, ?, 901, ?, ?, '2026-11-01 09:00:00')");
  for (const [slug, sector, status] of [['one', 'ai', 'published'], ['two', 'ai', 'published'], ['three', 'infra', 'published'], ['four', 'fintech', 'draft'], ['five', null, 'published']] as const) add.run(slug, slug, sector, status);
  return { DB: d1Over(db), ENVIRONMENT: 'development' } as any;
}
const read = async (env: any) => {
  const res = await app.request('/a/sectors', {}, env);
  return { status: res.status, sectors: (await res.json() as any).sectors as { key: string; label: string; published?: number }[] };
};

test('every sector answers with its published count: a draft is not counted, and none is a recorded 0', async () => {
  const { status, sectors } = await read(world());
  assert.equal(status, 200);
  assert.deepEqual(sectors.map((s) => [s.key, s.label]), SECTORS.map((s) => [s.key, s.label]), 'the taxonomy is unchanged');
  const n = Object.fromEntries(sectors.map((s) => [s.key, s.published]));
  assert.deepEqual([n.ai, n.infra, n.fintech, n.climate], [2, 1, 0, 0]);
});

test('a count that cannot be read is left out, never sent as 0', async () => {
  const env = world();
  const DB = env.DB;
  env.DB = { ...DB, batch: DB.batch.bind(DB), prepare(sql: string) { if (/COUNT\(\*\) AS n FROM articles/.test(sql)) throw new Error('D1_ERROR: synthetic'); return DB.prepare(sql); } };
  const e = console.error; console.error = () => {};
  try {
    const { status, sectors } = await read(env);
    assert.equal(status, 200);
    assert.equal(sectors.length, SECTORS.length);
    assert.ok(sectors.every((s) => !('published' in s)));
  } finally { console.error = e; }
});
