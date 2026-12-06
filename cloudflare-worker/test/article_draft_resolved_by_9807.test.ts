/**
 * D9807 (#9807) — the author's draft read names who resolved each review thread.
 *
 * `GET /api/articles/draft/:id` returns `resolved_by_name` on every comment: the resolver's name
 * on a resolved thread, null on an open one, null when the thread was resolved before migration
 * 636 recorded who. Another member's article stays the existing 403. Invented people and
 * `.invalid` addresses only; no notice is read and no email is sent.
 *
 * Run:
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/article_draft_resolved_by_9807.test.ts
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
const SUPER = 1;
const ADMIN = 2;
const AUTHOR = 3;
const OTHER = 4;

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
  u.run(SUPER, 'u-super', 'admin', '[Rae Reviewer]', 'rae@example.invalid');
  u.run(ADMIN, 'u-admin', 'admin', '[Lee Editor]', 'lee@example.invalid');
  u.run(AUTHOR, 'u-author', 'founder', '[Ada Example]', 'ada@example.invalid');
  u.run(OTHER, 'u-other', 'founder', '[Otto Member]', 'otto@example.invalid');
  db.prepare('INSERT INTO super_admins (user_id) VALUES (?)').run(SUPER);
  exec(db, migration('068_news_articles.sql'));
  exec(db, migration('092_article_editor_fields.sql'));
  exec(db, migration('093_article_views.sql'));
  exec(db, migration('346_article_publish_at.sql'));
  exec(db, migration('636_article_featured_and_comment_threads.sql'));
  return db;
}

function addArticle(db: DatabaseSync, slug: string, author = AUTHOR) {
  return Number(db.prepare(
    `INSERT INTO articles (slug, title, status, author_user_id, body_markdown) VALUES (?, ?, 'in_review', ?, ?)`,
  ).run(slug, `[Title ${slug}]`, author, '# [Heading]\n\n[Body text].').lastInsertRowid);
}

const env = (db: DatabaseSync) => ({ JWT_SECRET, ENVIRONMENT: 'development', APP_URL: 'https://axal.vc', DB: d1Over(db) }) as any;
const ERRORS = { Unauthorized: 401, 'Admin required': 403 } as Record<string, 401 | 403>;
function appFor(router: any) {
  const a = new Hono<any>();
  a.onError((err: any, c) => c.json({ detail: err?.message }, ERRORS[err?.message] ?? 500));
  a.route('/', router);
  return a;
}
const adminApp = appFor(adminArticles);
const memberApp = appFor(articles);
async function call(app: any, db: DatabaseSync, method: string, path: string, as: number, body?: unknown) {
  const role = as === AUTHOR || as === OTHER ? 'founder' : 'admin';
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
const admin = (db: DatabaseSync, m: string, p: string, as: number, b?: unknown) => call(adminApp, db, m, p, as, b);
const member = (db: DatabaseSync, m: string, p: string, as: number, b?: unknown) => call(memberApp, db, m, p, as, b);

/** Two threads on one article, one resolved by the Super Admin, one left open, each with an author reply. */
async function twoThreads(db: DatabaseSync) {
  const id = addArticle(db, 'two-threads');
  const resolved = (await admin(db, 'POST', `/${id}/comments`, ADMIN, { body: '[Name the source.]', anchor: 'p2' })).body.id;
  const open = (await admin(db, 'POST', `/${id}/comments`, ADMIN, { body: '[Check the date.]', anchor: 'p4' })).body.id;
  const reply = (await member(db, 'POST', `/${id}/comments/${resolved}/replies`, AUTHOR, { body: '[Added the source.]' })).body.id;
  assert.equal((await admin(db, 'PUT', `/comments/${resolved}`, SUPER, { resolved: true })).status, 200);
  return { id, resolved, open, reply };
}

test('the author reads who resolved a resolved thread, as a name', async () => {
  const db = freshDb();
  const { id, resolved } = await twoThreads(db);
  const read = await member(db, 'GET', `/draft/${id}`, AUTHOR);
  assert.equal(read.status, 200);
  const head = read.body.comments.find((c: any) => c.id === resolved);
  assert.ok(head.resolved_at, 'the thread is resolved');
  assert.equal(head.resolved_by_name, '[Rae Reviewer]');
  assert.equal('resolved_by' in head, false, 'the resolver\'s user id stays on the admin read');
});

test('an unresolved thread, and a reply, return null', async () => {
  const db = freshDb();
  const { id, open, reply } = await twoThreads(db);
  const read = await member(db, 'GET', `/draft/${id}`, AUTHOR);
  const byId = new Map(read.body.comments.map((c: any) => [c.id, c]));
  assert.equal((byId.get(open) as any).resolved_at, null);
  assert.ok('resolved_by_name' in (byId.get(open) as any), 'the key is present on an open thread');
  assert.equal((byId.get(open) as any).resolved_by_name, null);
  assert.equal((byId.get(reply) as any).resolved_by_name, null);
});

test('reopened, or resolved before anyone was recorded: null, never a guess', async () => {
  const db = freshDb();
  const { id, resolved, open } = await twoThreads(db);
  assert.equal((await admin(db, 'PUT', `/comments/${resolved}`, ADMIN, { resolved: false })).status, 200);
  // A thread resolved before migration 636 has a time and no resolver.
  db.prepare(`UPDATE article_review_comments SET resolved_at = '2026-10-01 09:00:00', resolved_by = NULL WHERE id = ?`).run(open);
  // A stale resolver left on an open row (written by hand) is not shown as one.
  db.prepare(`UPDATE article_review_comments SET resolved_by = ? WHERE id = ?`).run(SUPER, resolved);
  const read = await member(db, 'GET', `/draft/${id}`, AUTHOR);
  const byId = new Map(read.body.comments.map((c: any) => [c.id, c]));
  assert.equal((byId.get(resolved) as any).resolved_at, null);
  assert.equal((byId.get(resolved) as any).resolved_by_name, null, 'an open thread names no resolver');
  assert.ok((byId.get(open) as any).resolved_at);
  assert.equal((byId.get(open) as any).resolved_by_name, null, 'an unrecorded resolver reads null');
});

test('another member\'s article stays the existing 403, with no comments', async () => {
  const db = freshDb();
  const { id } = await twoThreads(db);
  const read = await member(db, 'GET', `/draft/${id}`, OTHER);
  assert.equal(read.status, 403);
  assert.deepEqual(read.body, { error: 'forbidden' });
});
