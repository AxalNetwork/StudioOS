/**
 * D9809 (#9809) — an admin's reply in an article's review thread tells the
 * article's author, in-app, without the reply's text. The other direction of
 * D1293's `notifyCommentReply`.
 *
 *   · One notice per admin reply (`parent_id` set), to the article's author.
 *   · None for a top-level comment, none for a refused reply, none to the
 *     admin who replied (also when that admin wrote the article).
 *   · The notice carries no reply text.
 *   · A failed notice is logged; the reply is still saved and answered 201.
 *
 * Invented people and articles only. `articles` and the thread columns come
 * from the real migrations, as content_queue_drawer_d1293.test.ts does.
 *
 * Run:
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/article_admin_reply_notice_9809.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import adminArticles from '../src/routes/admin_articles.ts';
import articles from '../src/routes/articles.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { splitStatements } from './_baseline.mjs';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const ADMIN = 2;
const SECOND_ADMIN = 5;
const AUTHOR = 3;
const REPLY = '[The second table still cites the 2023 survey; please use the 2025 one.]';
const MARKER = '2023 survey';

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
  u.run(ADMIN, 'u-admin', 'admin', '[Rae Reviewer]', 'rae@example.invalid');
  u.run(SECOND_ADMIN, 'u-admin-2', 'admin', '[Tom Becker]', 'tom@example.invalid');
  u.run(AUTHOR, 'u-author', 'founder', '[Ada Example]', 'ada@example.invalid');
  exec(db, migration('068_news_articles.sql'));
  exec(db, migration('092_article_editor_fields.sql'));
  exec(db, migration('093_article_views.sql'));
  exec(db, migration('346_article_publish_at.sql'));
  exec(db, migration('636_article_featured_and_comment_threads.sql'));
  return db;
}

function addArticle(db: DatabaseSync, slug: string, authorId = AUTHOR) {
  return Number(db.prepare(
    `INSERT INTO articles (slug, title, status, author_user_id, body_markdown) VALUES (?, ?, 'in_review', ?, ?)`,
  ).run(slug, `[Sample Labour Survey ${slug}]`, authorId, '# [Heading]\n\n[Body].').lastInsertRowid);
}

// `breaks` names SQL the database refuses, as a D1 outage on that statement would.
let breaks: RegExp | null = null;
function breakable(db: DatabaseSync) {
  const d1 = d1Over(db);
  return {
    ...d1,
    prepare(sql: string) {
      if (breaks && breaks.test(sql)) throw new Error('D1_ERROR: [simulated outage]');
      return d1.prepare(sql);
    },
  };
}
const env = (db: DatabaseSync) => ({ JWT_SECRET, ENVIRONMENT: 'development', APP_URL: 'https://axal.vc', DB: breakable(db) }) as any;

async function call(app: any, db: DatabaseSync, method: string, path: string, as: number, body?: unknown) {
  const role = as === AUTHOR ? 'founder' : 'admin';
  const jwt = await new SignJWT({ user_id: as, role })
    .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(JWT_SECRET));
  const res = await app.request(path, {
    method,
    headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }, env(db));
  let json: any = null;
  try { json = await res.json(); } catch { /* status says it */ }
  return { status: res.status, body: json };
}
const ERRORS = { Unauthorized: 401, 'Admin required': 403 } as Record<string, 401 | 403>;
function appFor(router: any) {
  const a = new Hono<any>();
  a.onError((err: any, c) => c.json({ detail: err?.message }, ERRORS[err?.message] ?? 500));
  a.route('/', router);
  return a;
}
const adminApp = appFor(adminArticles);
const memberApp = appFor(articles);
const admin = (db: DatabaseSync, method: string, path: string, as: number, body?: unknown) => call(adminApp, db, method, path, as, body);
const member = (db: DatabaseSync, method: string, path: string, as: number, body?: unknown) => call(memberApp, db, method, path, as, body);

const inbox = (db: DatabaseSync, userId: number) => {
  try { return db.prepare('SELECT type, title, body, link, payload FROM notifications_inbox WHERE user_id = ? ORDER BY id').all(userId) as any[]; }
  catch { return []; }
};
const replies = (db: DatabaseSync, articleId: number) =>
  (db.prepare('SELECT COUNT(*) AS n FROM article_review_comments WHERE article_id = ? AND parent_id IS NOT NULL').get(articleId) as any).n;

test('an admin reply tells the article\'s author once, without the reply\'s text; a top-level comment tells no one', async () => {
  const db = freshDb();
  const id = addArticle(db, 'a');
  const thread = await admin(db, 'POST', `/${id}/comments`, ADMIN, { body: '[Please name the source.]', anchor: 'p2' });
  assert.equal(thread.status, 201);
  assert.equal(inbox(db, AUTHOR).length, 0, 'a top-level comment sends no notice');

  const r1 = await admin(db, 'POST', `/${id}/comments`, ADMIN, { body: REPLY, parent_id: thread.body.id });
  assert.equal(r1.status, 201);
  const told = inbox(db, AUTHOR);
  assert.equal(told.length, 1, 'one notice for one reply');
  assert.equal(told[0].type, 'articles_author_comment_reply');
  assert.equal(told[0].title, 'A reviewer replied on your article');
  assert.equal(told[0].body, `On “[Sample Labour Survey a]”.`);
  assert.equal(told[0].link, `/articles/edit/${id}`);
  assert.deepEqual(JSON.parse(told[0].payload), { article_id: id, slug: 'a', comment_id: r1.body.id, parent_id: thread.body.id });
  assert.ok(!JSON.stringify(told[0]).includes(MARKER), 'the reply text stays out of the notice');
  assert.equal(inbox(db, ADMIN).length, 0, 'the admin who replied is not told');

  // A second admin answers the same thread: one more notice, still to the author only.
  const r2 = await admin(db, 'POST', `/${id}/comments`, SECOND_ADMIN, { body: '[Agreed.]', parent_id: thread.body.id });
  assert.equal(r2.status, 201);
  assert.equal(inbox(db, AUTHOR).length, 2, 'one notice per admin reply');
  assert.equal(inbox(db, ADMIN).length + inbox(db, SECOND_ADMIN).length, 0);
});

test('a refused reply sends nothing; the author\'s own reply does not tell the author', async () => {
  const db = freshDb();
  const id = addArticle(db, 'b');
  const other = addArticle(db, 'c');
  const foreign = (await admin(db, 'POST', `/${other}/comments`, ADMIN, { body: '[Elsewhere.]' })).body.id;
  const crossed = await admin(db, 'POST', `/${id}/comments`, ADMIN, { body: REPLY, parent_id: foreign });
  assert.equal(crossed.status, 404);
  const empty = await admin(db, 'POST', `/${id}/comments`, ADMIN, { body: '  ', parent_id: foreign });
  assert.equal(empty.status, 400);
  assert.equal(inbox(db, AUTHOR).length, 0, 'a refused reply is never announced');

  const thread = (await admin(db, 'POST', `/${id}/comments`, ADMIN, { body: '[Name the source.]' })).body.id;
  const own = await member(db, 'POST', `/${id}/comments/${thread}/replies`, AUTHOR, { body: '[Done.]' });
  assert.equal(own.status, 201);
  assert.equal(inbox(db, AUTHOR).length, 0, 'the author is not told of their own reply');
  assert.equal(inbox(db, ADMIN).length, 1, 'D1293 still tells the admin');
});

test('an admin replying on an article they wrote is not told', async () => {
  const db = freshDb();
  const id = addArticle(db, 'd', ADMIN);
  const thread = (await admin(db, 'POST', `/${id}/comments`, SECOND_ADMIN, { body: '[Name the source.]' })).body.id;
  const r = await admin(db, 'POST', `/${id}/comments`, ADMIN, { body: REPLY, parent_id: thread });
  assert.equal(r.status, 201);
  assert.equal(inbox(db, ADMIN).length, 0, 'none to the admin who replied, though they are the author');
  assert.equal(inbox(db, SECOND_ADMIN).length, 0);
});

test('a failed notice is logged and the reply is still saved', async () => {
  const warned: string[] = [];
  const { warn, error } = console;
  console.warn = (...a: any[]) => { warned.push(a.map(String).join(' ')); };
  console.error = (...a: any[]) => { warned.push(a.map(String).join(' ')); };
  try {
    for (const [what, re] of [
      ['the article read', /SELECT id, slug, title, author_user_id FROM articles WHERE id = \? LIMIT 1/],
      ['the inbox write', /notifications_inbox/],
    ] as const) {
      const db = freshDb();
      const id = addArticle(db, 'e');
      const thread = (await admin(db, 'POST', `/${id}/comments`, ADMIN, { body: '[Name the source.]' })).body.id;
      warned.length = 0;
      breaks = re;
      let r;
      try { r = await admin(db, 'POST', `/${id}/comments`, ADMIN, { body: REPLY, parent_id: thread }); } finally { breaks = null; }
      assert.equal(r.status, 201, `${what} failing does not fail the reply`);
      assert.ok(Number.isInteger(r.body.id) && r.body.id > 0, `${what}: the reply's id is returned`);
      assert.equal(replies(db, id), 1, `${what}: the reply is saved`);
      assert.equal(inbox(db, AUTHOR).length, 0, `${what}: no notice was written`);
      assert.ok(warned.some((w) => /^\[(articleNotify|notify)\]/.test(w)), `${what}: the failure is logged (${warned.join(' | ')})`);
    }
  } finally {
    console.warn = warn;
    console.error = error;
  }
});
