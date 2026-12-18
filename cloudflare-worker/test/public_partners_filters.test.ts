/**
 * D10479 (#10479) — `GET /api/public/partners` (routes/public.ts) applies
 * every filter it accepts and refuses the ones the directory cannot apply.
 *
 *   - `q` narrows by name, company or specialization;
 *   - `category`, `capacity`, `pricing` and `verified_only` are 400
 *     `filter_unsupported` naming the field (nothing records them), never a
 *     200 that silently ignored them;
 *   - `rate_max` is a number ≥ 0 and matches nobody, because no partner has a
 *     recorded rate and an unknown rate is never read as zero; anything else
 *     is 400 `rate_max_invalid`;
 *   - `total` is the exact match count; past the 200-row cap the reply says
 *     `capped: true, cap: 200`; under it the reply keeps D9793's
 *     `{ partners, total }`.
 *
 * Over an in-memory D1 built from the baseline and every migration; every
 * name and address is invented.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/public_partners_filters.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';

import publicRoutes from '../src/routes/public.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';

function fixture(rows: string) {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  loadSchema(db);
  db.exec(rows);
  const env: any = { DB: d1Over(db), ENVIRONMENT: 'development' };
  const app = new Hono<any>().route('/api/public', publicRoutes);
  return { env, app };
}

const SMALL = `
  INSERT INTO partners (id, uid, name, email, company, specialization, status, directory_listed, referrals_count) VALUES
    (1, 'p-fenwick', 'Fenwick Lowe', 'fl@example.invalid', 'Lowe Counsel', 'Formation counsel', 'active', 1, 4),
    (2, 'p-marisol', 'Marisol Quint', 'mq@example.invalid', 'Quint Books', 'Fractional finance', 'active', 1, 2),
    (3, 'p-oskar',   'Oskar Vell',    'ov@example.invalid', 'Vell Studio', 'Brand design', 'active', 1, 1),
    (4, 'p-hidden',  'Hidden Counsel', 'hc@example.invalid', 'Hidden LLP', 'Formation counsel', 'active', 0, 9),
    (5, 'p-gone',    'Gone Counsel',  'gc@example.invalid', 'Gone LLP', 'Formation counsel', 'inactive', 1, 9);
`;

async function list(f: ReturnType<typeof fixture>, query = '') {
  const previous = console.error;
  console.error = () => {};
  try {
    const res = await f.app.request(`/api/public/partners${query}`, {}, f.env);
    const text = await res.text();
    return { status: res.status, text, body: JSON.parse(text) };
  } finally { console.error = previous; }
}

test('q narrows the listed partners, and total is the match count', async () => {
  const f = fixture(SMALL);
  const all = await list(f);
  assert.equal(all.status, 200, all.text);
  assert.deepEqual(all.body.partners.map((p: any) => p.slug), ['p-fenwick', 'p-marisol', 'p-oskar']);
  assert.equal(all.body.total, 3);
  assert.ok(!('capped' in all.body), 'an uncapped reply keeps the D9793 shape');

  const counsel = await list(f, '?q=counsel');
  assert.deepEqual(counsel.body.partners.map((p: any) => p.slug), ['p-fenwick'], 'an unlisted or inactive partner never matches');
  assert.equal(counsel.body.total, 1);

  const byCompany = await list(f, '?q=QUINT');
  assert.deepEqual(byCompany.body.partners.map((p: any) => p.slug), ['p-marisol']);
  assert.equal(byCompany.body.total, 1);
});

for (const field of ['category', 'capacity', 'pricing', 'verified_only']) {
  test(`${field} is refused with 400 naming the field, never silently ignored`, async () => {
    const f = fixture(SMALL);
    const r = await list(f, `?${field}=legal`);
    assert.equal(r.status, 400, r.text);
    assert.equal(r.body.error, 'filter_unsupported');
    assert.equal(r.body.field, field);
    assert.ok(r.body.message.includes(field.replace(/_/g, ' ')), r.body.message);
    assert.ok(!('partners' in r.body), 'a refusal carries no list');
  });
}

test('an empty unsupported filter is still refused: the page sends no parameter it cannot apply', async () => {
  const f = fixture(SMALL);
  const r = await list(f, '?capacity=');
  assert.equal(r.status, 400);
  assert.equal(r.body.field, 'capacity');
});

test('rate_max matches no partner, since none has a recorded rate (an unknown rate is not zero)', async () => {
  const f = fixture(SMALL);
  for (const v of ['0', '150', '1e9']) {
    const r = await list(f, `?rate_max=${v}`);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.body.partners, [], `rate_max=${v}`);
    assert.equal(r.body.total, 0);
  }
  const both = await list(f, '?q=counsel&rate_max=500');
  assert.equal(both.body.total, 0);
});

test('a rate_max that is not a number of 0 or more is 400 rate_max_invalid', async () => {
  const f = fixture(SMALL);
  for (const v of ['', 'cheap', '-1', 'Infinity']) {
    const r = await list(f, `?rate_max=${encodeURIComponent(v)}`);
    assert.equal(r.status, 400, `rate_max=${v}: ${r.text}`);
    assert.equal(r.body.error, 'rate_max_invalid');
  }
});

test('past 200 matches the reply returns 200 rows, the exact total and capped', async () => {
  const values = Array.from({ length: 201 }, (_, i) => {
    const n = i + 1;
    return `(${n}, 'p-${String(n).padStart(3, '0')}', 'Partner ${n}', 'p${n}@example.invalid', 'Firm ${n}', 'Advisory', 'active', 1, 0)`;
  }).join(',\n');
  const f = fixture(`INSERT INTO partners (id, uid, name, email, company, specialization, status, directory_listed, referrals_count) VALUES ${values};`);
  const r = await list(f);
  assert.equal(r.status, 200, r.text.slice(0, 200));
  assert.equal(r.body.partners.length, 200);
  assert.equal(r.body.total, 201);
  assert.equal(r.body.capped, true);
  assert.equal(r.body.cap, 200);

  const narrowed = await list(f, '?q=Partner%2020');
  assert.equal(narrowed.body.total, 3, 'Partner 20, 200 and 201');
  assert.ok(!('capped' in narrowed.body) && !('cap' in narrowed.body));
});
