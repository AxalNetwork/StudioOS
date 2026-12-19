/**
 * #10389 (D10389) — every published posting on the public jobs feed can be
 * reached. `GET /api/public/jobs` answers `total`, the count under the same
 * predicate as its page of rows, so the page can offer the next page. Real
 * SQLite with the production schema (`_schema_once.mjs`). Every company, role
 * and place is made up.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/jobs_public_paging_10389.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';

import jobsPublic from '../src/routes/jobs_public.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';

const app = new Hono<any>();
app.route('/api/public', jobsPublic);

/**
 * 21 published, approved postings, one a minute apart, so the newest is "Role 21".
 * Odd roles are contract and remote; roles 1–3 belong to "Kestrel Labs". Plus one
 * draft and one published-but-unapproved posting that must be in neither the rows nor `total`.
 */
function fixture() {
  const db = loadSchema(new DatabaseSync(':memory:', { enableForeignKeyConstraints: false }), {});
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(`INSERT INTO founders (id, name, email) VALUES (10, 'Founder A', 'fa@example.test');
    INSERT INTO projects (id, name, founder_id) VALUES (7, 'Kestrel Labs', 10), (8, 'Quill Works', 10);`);
  const add = db.prepare(`INSERT INTO job_postings
      (slug, project_id, title, employment_type, remote, seniority, location_text, status, admin_published, created_at)
    VALUES (?, ?, ?, ?, ?, 'mid', ?, ?, ?, datetime('2026-12-01 09:00:00', ?))`);
  for (let n = 1; n <= 21; n += 1) {
    add.run(`role-${n}`, n <= 3 ? 7 : 8, `Role ${n}`, n % 2 ? 'contract' : 'full_time', n % 2, n % 3 ? 'Lisbon' : 'Oslo', 'published', 1, `+${n} minutes`);
  }
  add.run('draft-role', 8, 'Draft Role', 'full_time', 0, 'Lisbon', 'draft', 0, '+30 minutes');
  add.run('unapproved-role', 8, 'Unapproved Role', 'full_time', 0, 'Lisbon', 'published', 0, '+31 minutes');
  return { ENVIRONMENT: 'production', DB: d1Over(db) } as any;
}

async function feed(env: any, query = '') {
  const res = await app.fetch(new Request(`http://t/api/public/jobs${query}`), env, { waitUntil() {}, passThroughOnException() {} } as any);
  assert.equal(res.status, 200);
  return res.json() as Promise<any>;
}
const titles = (body: any) => body.jobs.map((j: any) => j.title);

test('the first page holds 20 rows, newest first, and total counts all 21', async () => {
  const env = fixture();
  const first = await feed(env);
  assert.equal(first.jobs.length, 20);
  assert.equal(first.total, 21);
  assert.equal(first.jobs[0].title, 'Role 21');
  assert.equal(first.jobs[19].title, 'Role 2');
});

test('offset=20 returns the 21st posting, and the two pages together hold each posting once', async () => {
  const env = fixture();
  const first = await feed(env);
  const second = await feed(env, '?offset=20');
  assert.deepEqual(titles(second), ['Role 1']);
  assert.equal(second.total, 21);
  const all = [...titles(first), ...titles(second)];
  assert.equal(new Set(all).size, 21);
});

test('total follows each filter and the search text, not the page size', async () => {
  const env = fixture();
  assert.equal((await feed(env, '?employment_type=contract')).total, 11);
  assert.equal((await feed(env, '?employment_type=full_time')).total, 10);
  assert.equal((await feed(env, '?remote=1')).total, 11);
  assert.equal((await feed(env, '?seniority=senior')).total, 0);
  assert.equal((await feed(env, '?q=Oslo')).total, 7, 'search by city');
  assert.equal((await feed(env, '?q=Kestrel')).total, 3, 'search by company name, through the join');
  const narrow = await feed(env, '?employment_type=contract&limit=5');
  assert.equal(narrow.jobs.length, 5);
  assert.equal(narrow.total, 11);
});

test('a draft or an unapproved posting is in neither the rows nor total', async () => {
  const env = fixture();
  const all = await feed(env, '?limit=100');
  assert.equal(all.total, 21);
  assert.equal(all.jobs.length, 21);
  assert.ok(!titles(all).includes('Draft Role'));
  assert.ok(!titles(all).includes('Unapproved Role'));
  assert.equal((await feed(env, '?q=Role')).total, 21);
});

test('limit and offset keep their bounds: default 20, at most 100, bad values fall back', async () => {
  const env = fixture();
  const body = await feed(env, '?limit=500&offset=-3');
  assert.equal(body.limit, 100);
  assert.equal(body.offset, 0);
  assert.equal((await feed(env, '?limit=abc')).limit, 20);
  const past = await feed(env, '?offset=40');
  assert.deepEqual(past.jobs, []);
  assert.equal(past.total, 21, 'past the end, the count still says how many there are');
});

test('postings posted in the same second split across pages by id, newest id first, each shown once', async () => {
  const env = fixture();
  // Every posting now carries one shared timestamp, so only the id orders them.
  await env.DB.prepare(`UPDATE job_postings SET created_at = '2026-12-01 09:00:00'`).run();
  const first = await feed(env);
  const second = await feed(env, '?offset=20');
  assert.deepEqual(titles(first), Array.from({ length: 20 }, (_, i) => `Role ${21 - i}`));
  assert.deepEqual(titles(second), ['Role 1']);
});
