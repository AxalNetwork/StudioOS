/**
 * D9793 (#9793) — `GET /api/public/partners` (routes/public.ts) answers a 503
 * refusal when its read fails, and 200 `{ partners: [], total: 0 }` only when
 * the read succeeded and nothing is listed. Before, a failed read answered the
 * empty list with 200, so the directory and the Resources hub said "No one is
 * listed in the directory yet." when nobody could tell.
 *
 * Over an in-memory D1 built from the baseline and every migration; every
 * name and address is synthetic.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/public_partners_unreadable_9793.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';

import publicRoutes from '../src/routes/public.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';

const SECRET = 'D1_ERROR: no such table: partners_shard_7 at offset 42';

function fixture(rows = '') {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  loadSchema(db);
  if (rows) db.exec(rows);
  const DB = d1Over(db);
  const env: any = { DB, ENVIRONMENT: 'development' };
  const app = new Hono<any>().route('/api/public', publicRoutes);
  return { db, env, app };
}

/** The partners read throws; every other statement runs as before. */
function failPartnersRead(env: any) {
  const prepare = env.DB.prepare.bind(env.DB);
  env.DB.prepare = (sql: string) => {
    if (/FROM partners/.test(sql) && /directory_featured DESC/.test(sql)) throw new Error(SECRET);
    return prepare(sql);
  };
}

async function list(f: ReturnType<typeof fixture>, query = '') {
  const logged: string[] = [];
  const previous = console.error;
  console.error = (...a: unknown[]) => { logged.push(a.map(String).join(' ')); };
  try {
    const res = await f.app.request(`/api/public/partners${query}`, {}, f.env);
    const text = await res.text();
    return { status: res.status, text, body: JSON.parse(text), logged };
  } finally { console.error = previous; }
}

test('a failed read answers 503 partners_unreadable in the refusal shape, with no exception text in the body', async () => {
  const f = fixture();
  failPartnersRead(f.env);
  const r = await list(f);
  assert.equal(r.status, 503, r.text);
  assert.equal(r.body.error, 'partners_unreadable');
  assert.equal(r.body.message, 'Unreadable: the partner directory could not be read.');
  assert.ok(!('partners' in r.body), 'a refusal carries no list a page could draw as empty');
  assert.ok(!r.text.includes('D1_ERROR') && !r.text.includes('partners_shard_7'), `no exception text in the body: ${r.text}`);
  // The failure is logged as a refusal with its kind; the house log keeps no exception text (D9186).
  assert.ok(r.logged.some((l) => l.includes('"refusal"') && l.includes('"kind":"error"')), `the failure is logged: ${JSON.stringify(r.logged)}`);
});

test('a search whose read fails is the same 503', async () => {
  const f = fixture();
  failPartnersRead(f.env);
  const r = await list(f, '?q=counsel');
  assert.equal(r.status, 503);
  assert.equal(r.body.error, 'partners_unreadable');
});

test('a read that succeeds with nobody listed still answers 200 with the empty list', async () => {
  const f = fixture(`
    INSERT INTO partners (id, uid, name, email, status, directory_listed) VALUES
      (1, 'quiet-p', 'Quiet Partner', 'qp@example.invalid', 'active', 0);
  `);
  const r = await list(f);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body, { partners: [], total: 0 });
});

test('a read with listed partners answers them, as before', async () => {
  const f = fixture(`
    INSERT INTO partners (id, uid, name, email, company, specialization, status, directory_listed) VALUES
      (1, 'listed-p', 'Listed Partner', 'lp@example.invalid', 'Synthetic Counsel LLP', 'Synthetic tax law', 'active', 1);
  `);
  const r = await list(f);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.total, 1);
  assert.equal(r.body.partners[0].slug, 'listed-p');
});
