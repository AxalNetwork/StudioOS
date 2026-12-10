/**
 * D9808 (#9808) — "Seen by the reviewer": the review drawer read stamps the author's replies, once,
 * and the author's draft read returns the stamp.
 *
 * `GET /api/admin/articles/:id` stamps `seen_at` and `seen_by` on every unseen author reply on the
 * article when the reading admin has written a comment on it. Nobody else's read stamps, the first
 * stamp is never moved, and a failed stamp leaves the drawer answering. `GET /api/articles/draft/:id`
 * returns `seen_at` and `seen_by_name` on every comment row, null where nothing was seen, and never
 * the reviewer's user id. Invented people and `.invalid` addresses only; no email is sent.
 *
 * Run:
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/article_reply_seen_9808.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import adminArticles from '../src/routes/admin_articles.ts';
import articles from '../src/routes/articles.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { splitStatements } from './_baseline.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const RAE = 1; // admin who comments
const LEE = 2; // second admin who comments
const AUTHOR = 3;
const OTHER = 4;
const NOOR = 5; // admin who never comments
const FOUNDERS = new Set([AUTHOR, OTHER]);

const SEEN_MIGRATION = readdirSync(new URL('../sql/migrations/', import.meta.url))
  .find((f) => /^\d{12}_9808_article_reply_seen\.sql$/.test(f));
const migration = (name: string) => readFileSync(new URL(`../sql/migrations/${name}`, import.meta.url), 'utf8');
const exec = (db: DatabaseSync, sql: string) => { for (const st of splitStatements(sql)) db.exec(st); };

function freshDb() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
  db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, uid TEXT, role TEXT NOT NULL, is_active INTEGER NOT NULL DEFAULT 1,
                               jwt_min_iat INTEGER, name TEXT, email TEXT, display_name TEXT, headline TEXT, socials TEXT,
                               headshot_r2_key TEXT)`);
  db.exec(`CREATE TABLE super_admins (user_id INTEGER PRIMARY KEY, granted_by_user_id INTEGER, granted_at TEXT, note TEXT)`);
  db.exec(`CREATE TABLE activity_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, action TEXT, details TEXT, actor TEXT, user_id INTEGER,
                                       created_at TEXT DEFAULT (datetime('now')))`);
  const u = db.prepare(`INSERT INTO users (id, uid, role, name, email) VALUES (?, ?, ?, ?, ?)`);
  u.run(RAE, 'u-rae', 'admin', '[Rae Reviewer]', 'rae@example.invalid');
  u.run(LEE, 'u-lee', 'admin', '[Lee Editor]', 'lee@example.invalid');
  u.run(AUTHOR, 'u-author', 'founder', '[Ada Example]', 'ada@example.invalid');
  u.run(OTHER, 'u-other', 'founder', '[Otto Member]', 'otto@example.invalid');
  u.run(NOOR, 'u-noor', 'admin', '[Noor Bystander]', 'noor@example.invalid');
  exec(db, migration('068_news_articles.sql'));
  exec(db, migration('092_article_editor_fields.sql'));
  exec(db, migration('093_article_views.sql'));
  exec(db, migration('346_article_publish_at.sql'));
  exec(db, migration('636_article_featured_and_comment_threads.sql'));
  assert.ok(SEEN_MIGRATION, 'the #9808 migration is in sql/migrations');
  exec(db, migration(SEEN_MIGRATION!));
  return db;
}

function addArticle(db: DatabaseSync, slug: string, author = AUTHOR) {
  return Number(db.prepare(
    `INSERT INTO articles (slug, title, status, author_user_id, body_markdown) VALUES (?, ?, 'in_review', ?, ?)`,
  ).run(slug, `[Title ${slug}]`, author, '# [Heading]\n\n[Body text].').lastInsertRowid);
}

/** A D1 binding whose seen stamp UPDATE throws; everything else runs. */
function stampThrows(db: DatabaseSync) {
  const real: any = d1Over(db);
  return {
    ...real,
    prepare(sql: string) {
      if (/UPDATE\s+article_review_comments\s+SET\s+seen_at/i.test(sql)) {
        const boom = () => { throw new Error('[synthetic D1 failure]'); };
        const stmt: any = { bind: () => stmt, run: boom, all: boom, first: boom };
        return stmt;
      }
      return real.prepare(sql);
    },
    batch: real.batch?.bind(real),
    exec: real.exec?.bind(real),
  };
}

const envFor = (db: DatabaseSync, DB: any = d1Over(db)) =>
  ({ JWT_SECRET, ENVIRONMENT: 'development', APP_URL: 'https://axal.vc', DB }) as any;
const ERRORS = { Unauthorized: 401, 'Admin required': 403 } as Record<string, 401 | 403>;
function appFor(router: any) {
  const a = new Hono<any>();
  a.onError((err: any, c) => c.json({ detail: err?.message }, ERRORS[err?.message] ?? 500));
  a.route('/', router);
  return a;
}
const adminApp = appFor(adminArticles);
const memberApp = appFor(articles);
async function call(app: any, env: any, method: string, path: string, as: number, body?: unknown) {
  const role = FOUNDERS.has(as) ? 'founder' : 'admin';
  const jwt = await new SignJWT({ user_id: as, role })
    .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(JWT_SECRET));
  const res = await app.request(path, {
    method,
    headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }, env);
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* status says it */ }
  return { status: res.status, body: json, text };
}
const admin = (db: DatabaseSync, m: string, p: string, as: number, b?: unknown) => call(adminApp, envFor(db), m, p, as, b);
const member = (db: DatabaseSync, m: string, p: string, as: number, b?: unknown) => call(memberApp, envFor(db), m, p, as, b);

/** Rae opens a thread, Lee adds an admin reply to it, the author replies. */
async function thread(db: DatabaseSync, slug = 'seen-thread') {
  const id = addArticle(db, slug);
  const head = (await admin(db, 'POST', `/${id}/comments`, RAE, { body: '[Name the source.]', anchor: 'p2' })).body.id;
  const adminReply = (await admin(db, 'POST', `/${id}/comments`, LEE, { body: '[Agreed.]', parent_id: head })).body.id;
  const posted = await member(db, 'POST', `/${id}/comments/${head}/replies`, AUTHOR, { body: '[Added the source.]' });
  return { id, head, adminReply, reply: posted.body.id, posted };
}

const rowById = (db: DatabaseSync, cid: number) =>
  db.prepare('SELECT seen_at, seen_by FROM article_review_comments WHERE id = ?').get(cid) as any;
async function authorRead(db: DatabaseSync, id: number) {
  const read = await member(db, 'GET', `/draft/${id}`, AUTHOR);
  assert.equal(read.status, 200);
  return { read, byId: new Map<number, any>(read.body.comments.map((c: any) => [c.id, c])) };
}

test('before any drawer read the reply carries seen_at and seen_by_name as present nulls', async () => {
  const db = freshDb();
  const { id, reply } = await thread(db);
  const { byId } = await authorRead(db, id);
  const r = byId.get(reply);
  assert.ok('seen_at' in r && 'seen_by_name' in r, 'both keys are present before anything is seen');
  assert.equal(r.seen_at, null);
  assert.equal(r.seen_by_name, null);
});

test('a commenting admin\'s drawer read stamps the reply; the author then reads that admin\'s name and a time', async () => {
  const db = freshDb();
  const { id, reply } = await thread(db);
  assert.equal((await admin(db, 'GET', `/${id}`, RAE)).status, 200);
  assert.equal(rowById(db, reply).seen_by, RAE);
  const { byId } = await authorRead(db, id);
  const r = byId.get(reply);
  assert.equal(r.seen_by_name, '[Rae Reviewer]');
  assert.match(String(r.seen_at), /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}/);
});

test('a second drawer read, by the same admin or another commenting admin, moves nothing', async () => {
  const db = freshDb();
  const { id, reply } = await thread(db);
  await admin(db, 'GET', `/${id}`, RAE);
  db.prepare(`UPDATE article_review_comments SET seen_at = '2026-12-01 09:00:00' WHERE id = ?`).run(reply);
  assert.equal((await admin(db, 'GET', `/${id}`, RAE)).status, 200);
  assert.equal((await admin(db, 'GET', `/${id}`, LEE)).status, 200);
  assert.deepEqual({ ...rowById(db, reply) }, { seen_at: '2026-12-01 09:00:00', seen_by: RAE });
  const { byId } = await authorRead(db, id);
  assert.equal(byId.get(reply).seen_at, '2026-12-01 09:00:00');
  assert.equal(byId.get(reply).seen_by_name, '[Rae Reviewer]');
});

test('an admin who never commented on the article does not stamp', async () => {
  const db = freshDb();
  const { id, reply } = await thread(db);
  // Noor commented elsewhere, which does not count here.
  const elsewhere = addArticle(db, 'elsewhere');
  await admin(db, 'POST', `/${elsewhere}/comments`, NOOR, { body: '[Other piece.]' });
  const read = await admin(db, 'GET', `/${id}`, NOOR);
  assert.equal(read.status, 200);
  assert.deepEqual({ ...rowById(db, reply) }, { seen_at: null, seen_by: null });
});

test('the author\'s draft read, /mine, and the admin queue, authors and performance reads never stamp', async () => {
  const db = freshDb();
  const { id, reply } = await thread(db);
  assert.equal((await member(db, 'GET', `/draft/${id}`, AUTHOR)).status, 200);
  assert.equal((await member(db, 'GET', '/mine', AUTHOR)).status, 200);
  assert.equal((await admin(db, 'GET', '/queue', RAE)).status, 200);
  await admin(db, 'GET', '/authors', RAE);
  await admin(db, 'GET', '/performance', RAE);
  // An admin's own article: the author is the commenting admin, and their read never stamps.
  const own = addArticle(db, 'own-piece', LEE);
  const ownHead = (await admin(db, 'POST', `/${own}/comments`, RAE, { body: '[Tighten this.]' })).body.id;
  const ownReply = (await admin(db, 'POST', `/${own}/comments`, LEE, { body: '[Done.]', parent_id: ownHead })).body.id;
  assert.equal((await admin(db, 'GET', `/${own}`, LEE)).status, 200);
  assert.deepEqual({ ...rowById(db, ownReply) }, { seen_at: null, seen_by: null });
  assert.deepEqual({ ...rowById(db, reply) }, { seen_at: null, seen_by: null });
});

test('a top-level comment and an admin reply carry seen_at and seen_by_name as present nulls, after a stamp too', async () => {
  const db = freshDb();
  const { id, head, adminReply, reply } = await thread(db);
  await admin(db, 'GET', `/${id}`, RAE);
  // A reviewer left on an unseen row (written by hand) is not shown as one.
  db.prepare('UPDATE article_review_comments SET seen_by = ? WHERE id = ?').run(RAE, adminReply);
  const { byId } = await authorRead(db, id);
  for (const cid of [head, adminReply]) {
    const row = byId.get(cid);
    assert.ok('seen_at' in row, `seen_at is present on comment ${cid}`);
    assert.ok('seen_by_name' in row, `seen_by_name is present on comment ${cid}`);
    assert.equal(row.seen_at, null);
    assert.equal(row.seen_by_name, null);
    assert.equal(rowById(db, cid).seen_at, null);
  }
  assert.equal(rowById(db, head).seen_by, null);
  assert.ok(byId.get(reply).seen_at, 'the author reply on the same article was stamped');
});

test('on an admin\'s own article, another commenting admin stamps the author\'s reply but not the author\'s top-level comment', async () => {
  const db = freshDb();
  const id = addArticle(db, 'admin-authored', LEE);
  const head = (await admin(db, 'POST', `/${id}/comments`, RAE, { body: '[Cut the second paragraph.]' })).body.id;
  const own = (await admin(db, 'POST', `/${id}/comments`, LEE, { body: '[Note to self.]' })).body.id;
  const reply = (await admin(db, 'POST', `/${id}/comments`, LEE, { body: '[Cut.]', parent_id: head })).body.id;
  assert.ok(own && reply);
  assert.equal((await admin(db, 'GET', `/${id}`, RAE)).status, 200);
  assert.equal(rowById(db, reply).seen_by, RAE, 'the author\'s reply is stamped');
  assert.deepEqual({ ...rowById(db, own) }, { seen_at: null, seen_by: null }, 'a top-level comment never is');
});

test('when the stamp UPDATE throws, the drawer still answers 200 with its comments and the failure is logged', async () => {
  const db = freshDb();
  const { id, reply } = await thread(db);
  const logged: unknown[][] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => { logged.push(args); };
  let read;
  try {
    read = await call(adminApp, envFor(db, stampThrows(db)), 'GET', `/${id}`, RAE);
  } finally {
    console.error = original;
  }
  assert.equal(read.status, 200);
  assert.equal(read.body.comments.length, 3);
  assert.equal(read.body.article.id, id);
  assert.equal(read.text.includes('[synthetic D1 failure]'), false, 'no raw error text reaches the client');
  assert.ok(logged.some((a) => String(a[0]).includes('reply seen stamp failed')), 'the failure is logged');
  assert.deepEqual({ ...rowById(db, reply) }, { seen_at: null, seen_by: null });
});

test('when the reviewer\'s account is gone, seen_by_name is null and seen_at stays', async () => {
  const db = freshDb();
  const { id, reply } = await thread(db);
  await admin(db, 'GET', `/${id}`, RAE);
  const stamped = rowById(db, reply).seen_at;
  assert.ok(stamped);
  db.prepare('DELETE FROM users WHERE id = ?').run(RAE);
  const { byId } = await authorRead(db, id);
  assert.equal(byId.get(reply).seen_at, stamped);
  assert.equal(byId.get(reply).seen_by_name, null);
});

test('the author reply still answers 201 { id, parent_id, ok: true } exactly', async () => {
  const db = freshDb();
  const { head, reply, posted } = await thread(db);
  assert.equal(posted.status, 201);
  assert.deepEqual(posted.body, { id: reply, parent_id: head, ok: true });
});

test('the author read never carries the reviewer\'s user id', async () => {
  const db = freshDb();
  // An id no other field of the reply row can hold, so its appearance there is the reviewer's id.
  const SOL = 987654;
  db.prepare(`INSERT INTO users (id, uid, role, name, email) VALUES (?, ?, 'admin', ?, ?)`)
    .run(SOL, 'u-sol', '[Sol Checker]', 'sol@example.invalid');
  const id = addArticle(db, 'id-leak');
  const head = (await call(adminApp, envFor(db), 'POST', `/${id}/comments`, SOL, { body: '[Cite it.]' })).body.id;
  const reply = (await member(db, 'POST', `/${id}/comments/${head}/replies`, AUTHOR, { body: '[Cited.]' })).body.id;
  assert.equal((await call(adminApp, envFor(db), 'GET', `/${id}`, SOL)).status, 200);
  assert.equal(rowById(db, reply).seen_by, SOL, 'Sol stamped the reply');
  const { read, byId } = await authorRead(db, id);
  assert.equal(byId.get(reply).seen_by_name, '[Sol Checker]');
  for (const row of read.body.comments) assert.equal('seen_by' in row, false, `no seen_by key on comment ${row.id}`);
  assert.equal(Object.values(byId.get(reply)).includes(SOL), false, 'the reply row holds no reviewer id');
  assert.equal(read.text.includes('seen_by"'), false);
});

test('the runtime bootstrap on a database that already has both columns adds nothing and the drawer still stamps', async () => {
  const { ensureNewsSchema } = await import('../src/services/newsSchema.ts');
  const db = freshDb();
  const cols = () => (db.prepare(`PRAGMA table_info(article_review_comments)`).all() as any[]).map((c) => c.name);
  const before = cols();
  assert.equal(before.filter((n) => n === 'seen_at' || n === 'seen_by').length, 2);
  const warned: unknown[] = [];
  const warn = console.warn;
  console.warn = (...a: unknown[]) => { warned.push(a); };
  try { await ensureNewsSchema(envFor(db)); } finally { console.warn = warn; }
  assert.deepEqual(warned, [], 'the bootstrap does not fail on columns that are there');
  assert.deepEqual(cols(), before, 'no column is added twice');
  const { id, reply } = await thread(db, 'seen-bootstrap');
  await admin(db, 'GET', `/${id}`, RAE);
  assert.equal(rowById(db, reply).seen_by, RAE);
});

test('rows written before the migration keep seen_at and seen_by null after it', async () => {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
  db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, role TEXT, name TEXT)`);
  for (const m of ['068_news_articles.sql', '092_article_editor_fields.sql', '093_article_views.sql',
    '346_article_publish_at.sql', '636_article_featured_and_comment_threads.sql']) exec(db, migration(m));
  db.prepare(`INSERT INTO articles (id, slug, title, status, author_user_id) VALUES (1, 'old', '[Old]', 'in_review', ?)`).run(AUTHOR);
  db.prepare(`INSERT INTO article_review_comments (id, article_id, author_id, body) VALUES (10, 1, ?, '[Old head]')`).run(RAE);
  db.prepare(`INSERT INTO article_review_comments (id, article_id, author_id, body, parent_id) VALUES (11, 1, ?, '[Old reply]', 10)`).run(AUTHOR);
  exec(db, migration(SEEN_MIGRATION!));
  const rows = db.prepare(`SELECT id, seen_at, seen_by FROM article_review_comments ORDER BY id`).all().map((r: any) => ({ ...r }));
  assert.deepEqual(rows, [{ id: 10, seen_at: null, seen_by: null }, { id: 11, seen_at: null, seen_by: null }]);
});

test('a reply posted after an earlier receipt starts unseen, and the earlier receipt does not move', async () => {
  const db = freshDb();
  const { id, head, reply } = await thread(db, 'seen-later');
  await admin(db, 'GET', `/${id}`, RAE);
  db.prepare(`UPDATE article_review_comments SET seen_at = '2026-12-01 09:00:00' WHERE id = ?`).run(reply);
  const later = (await member(db, 'POST', `/${id}/comments/${head}/replies`, AUTHOR, { body: '[One more source.]' })).body.id;
  let { byId } = await authorRead(db, id);
  assert.equal(byId.get(later).seen_at, null);
  assert.equal(byId.get(later).seen_by_name, null);
  assert.equal(byId.get(reply).seen_at, '2026-12-01 09:00:00');
  await admin(db, 'GET', `/${id}`, LEE);
  ({ byId } = await authorRead(db, id));
  assert.equal(byId.get(later).seen_by_name, '[Lee Editor]', 'the next commenting reader stamps the new reply');
  assert.equal(byId.get(reply).seen_by_name, '[Rae Reviewer]');
  assert.equal(byId.get(reply).seen_at, '2026-12-01 09:00:00');
});

test('two replies keep independent receipts: each carries its own time and reviewer', async () => {
  const db = freshDb();
  const { id, head, reply } = await thread(db, 'seen-two');
  await admin(db, 'GET', `/${id}`, RAE);
  db.prepare(`UPDATE article_review_comments SET seen_at = '2026-12-01 09:00:00' WHERE id = ?`).run(reply);
  const second = (await member(db, 'POST', `/${id}/comments/${head}/replies`, AUTHOR, { body: '[And a chart.]' })).body.id;
  await admin(db, 'GET', `/${id}`, LEE);
  const a = rowById(db, reply);
  const b = rowById(db, second);
  assert.deepEqual({ ...a }, { seen_at: '2026-12-01 09:00:00', seen_by: RAE });
  assert.equal(b.seen_by, LEE);
  assert.notEqual(b.seen_at, a.seen_at);
});

test('the author\'s draft read returns each thread\'s own receipt, and a drawer read stamps only its own article', async () => {
  const db = freshDb();
  const one = await thread(db, 'seen-one');
  const head2 = (await admin(db, 'POST', `/${one.id}/comments`, LEE, { body: '[Check the date.]', anchor: 'p4' })).body.id;
  const reply2 = (await member(db, 'POST', `/${one.id}/comments/${head2}/replies`, AUTHOR, { body: '[Fixed the date.]' })).body.id;
  const other = await thread(db, 'seen-other');
  await admin(db, 'GET', `/${one.id}`, RAE);
  const { byId } = await authorRead(db, one.id);
  assert.equal(byId.get(one.reply).seen_by_name, '[Rae Reviewer]');
  assert.equal(byId.get(reply2).seen_by_name, '[Rae Reviewer]', 'a reply in the article\'s other thread is stamped by the same read');
  assert.equal(byId.get(reply2).parent_id, head2);
  const { byId: otherRows } = await authorRead(db, other.id);
  assert.equal(otherRows.get(other.reply).seen_at, null, 'another article\'s reply stays unseen');
  assert.equal(otherRows.get(other.reply).seen_by_name, null);
});
