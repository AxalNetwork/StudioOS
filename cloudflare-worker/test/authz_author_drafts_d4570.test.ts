// #4570 slice 20 (S1 of #4554) — an author's unpublished article: the nine `/api/articles` and `/api/news` routes the
// ledger left unreviewed that read or write one article by id, on the Worker's own routers (mounted as index.ts mounts
// them) and the full migrated schema, every person and record synthetic. Run:
//   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
//     --test cloudflare-worker/test/authz_author_drafts_d4570.test.ts
//
// Each refusal is checked to change nothing (the article, its revisions and review comments, the stored files, the
// admin audit and the route-written activity), to make no outbound request, and to name nothing of the article:
//   * The draft read (`GET /api/articles/draft/:id`, `GET /api/news/draft/:id`): the author or an admin; anyone else
//     gets 403 `forbidden`, a missing article 404 (D4570-p20 records the difference).
//   * The revision history (`GET /api/articles/:id/revisions`, `/:id/revisions/:rev`): a support session is refused
//     first (403 `support_session_refused`), then the author or an admin; anyone else gets the unknown article's 404.
//   * The writes (`PUT /api/news/:id`, `POST /api/news/:id/retract`, `POST /api/{articles,news}/:id/cover`,
//     `POST /api/articles/:id/image`): the author or an admin (`loadOwned`); anyone else gets the unknown article's
//     404, before the body is read.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import newsRoutes from '../src/routes/news.ts';
import articleAssist from '../src/routes/article_assist.ts';
import articlesRoutes from '../src/routes/articles.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const SECRET = ['d4570', 'author', 'drafts', 'fixture', 'only', 'key'].join('-'); // A fixture key; never a service credential.
const THIS_TEST = 'cloudflare-worker/test/authz_author_drafts_d4570.test.ts';

// The parties. ANON is no session at all.
const ANON = null;
const AUTHOR = 1;          // wrote article 900 (submitted) and its revision
const OTHER_AUTHOR = 2;    // a founder who wrote article 901
const INVESTOR = 3;
const PARTNER = 4;         // an Operating Partner
const ADMIN = 5;
const SUPER = 6;           // the Super Admin
const WHO: Record<number, string> = {
  [AUTHOR]: 'the author', [OTHER_AUTHOR]: 'another author', [INVESTOR]: 'an investor', [PARTNER]: 'an Operating Partner',
  [ADMIN]: 'an admin', [SUPER]: 'the Super Admin',
};
const SIGNED_IN = [AUTHOR, OTHER_AUTHOR, INVESTOR, PARTNER, ADMIN, SUPER];
const STRANGERS = [OTHER_AUTHOR, INVESTOR, PARTNER];
const WRITERS = [AUTHOR, ADMIN, SUPER];

// Markers a leak check can find. None is a real person, company or document.
const LEAKS = ['Numbat', 'numbat', 'NUMBAT'];

const ROUTES: Record<string, string[]> = {
  articles: [
    'GET /api/articles/draft/:id', 'GET /api/articles/:id/revisions', 'GET /api/articles/:id/revisions/:rev',
    'POST /api/articles/:id/cover', 'POST /api/articles/:id/image',
  ],
  news: ['GET /api/news/draft/:id', 'PUT /api/news/:id', 'POST /api/news/:id/retract', 'POST /api/news/:id/cover'],
};

// A 1x1 PNG: real image bytes, so the image route's type check passes for the rightful callers.
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

const pending: Promise<unknown>[] = [];
const ctx: any = { waitUntil(p: Promise<unknown>) { pending.push(p); }, passThroughOnException() {} };
// The Worker's mounts, in index.ts's order.
const app = new Hono<any>();
app.route('/api/news', newsRoutes);
app.route('/api/articles', articleAssist);
app.route('/api/articles', articlesRoutes);
// As app.onError: a mapped refusal answers its own status; anything else is a 500, never a pass.
app.onError((err: any, c) => {
  if (err instanceof Response) return err;
  const mapped = AUTH_ERROR_STATUSES[String(err?.message ?? '')];
  return mapped ? c.json({ detail: err.message }, mapped) : c.json({ detail: 'Internal server error', why: String(err?.message) }, 500);
});
let realFetch: typeof fetch;
const outbound: string[] = [];
const sessions: Record<number, string> = {};
const jwt = (claims: Record<string, unknown>) =>
  new SignJWT(claims).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('30m').sign(new TextEncoder().encode(SECRET));
// A fixed clock (D5614): every stored timestamp is synthetic.
const AT = '2026-11-20T12:00:00.000Z';

/** An in-memory object store with R2's get/put/delete shape. */
function memFiles() {
  const objects = new Map<string, Uint8Array>();
  return {
    objects,
    async put(key: string, body: any) { objects.set(key, body instanceof Uint8Array ? body : new Uint8Array([0])); return { key }; },
    async get(key: string) { const b = objects.get(key); return b ? { body: b, arrayBuffer: async () => b.slice().buffer, httpMetadata: {}, customMetadata: {} } : null; },
    async head(key: string) { return objects.has(key) ? { key, size: objects.get(key)!.length } : null; },
    async delete(key: string | string[]) { for (const k of [key].flat()) objects.delete(k); },
  };
}

/** A fresh, seeded Worker: every person and record is synthetic. */
function fixture() {
  const db = migratedDatabase();
  db.exec(`INSERT INTO users (id, uid, name, email, role, founder_id, partner_id, is_active) VALUES
    (${AUTHOR},'u-a','Ann Author','ann@example.test','founder',101,NULL,1),
    (${OTHER_AUTHOR},'u-oa','Oli Other','oli@example.test','founder',102,NULL,1),
    (${INVESTOR},'u-inv','Ivy Investor','ivy@example.test','investor',NULL,NULL,1),
    (${PARTNER},'u-op','Opal Partner','opal@example.test','partner',NULL,112,1),
    (${ADMIN},'u-adm','Abe Admin','abe@example.test','admin',NULL,NULL,1),
    (${SUPER},'u-sup','Sue Super','sue@example.test','admin',NULL,NULL,1);
  INSERT INTO super_admins (user_id) VALUES (${SUPER});
  INSERT INTO articles (id, slug, title, subtitle, status, author_user_id, body_markdown, created_at, updated_at) VALUES
    (900, 'numbat-draft', 'Numbat private draft', 'Numbat subtitle', 'submitted', ${AUTHOR}, 'Numbat private body text of some length', '${AT}', '${AT}'),
    (901, 'elsewhere-draft', 'Elsewhere draft', NULL, 'draft', ${OTHER_AUTHOR}, 'Their body', '${AT}', '${AT}');
  INSERT INTO article_revisions (article_id, rev, title, subtitle, body_markdown, status_at_save, saved_by, reason, created_at) VALUES
    (900, 1, 'Numbat first title', NULL, 'Numbat first body', 'draft', ${AUTHOR}, 'autosave', '${AT}');
  INSERT INTO article_review_comments (article_id, author_id, body, created_at) VALUES
    (900, ${ADMIN}, 'Numbat review note', '${AT}');`);
  const files = memFiles();
  const env: any = {
    DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', RATE_LIMITS: memKV(), TOKENS: memKV(), FILES: files,
    APP_URL: 'https://unit.test', PUBLIC_BASE_URL: 'https://unit.test',
  };
  async function call(who: number | null, method: string, path: string, body?: unknown, token?: string) {
    const read = method === 'GET';
    const auth = token ?? (who ? sessions[who] : null);
    const res = await app.fetch(new Request(`https://unit.test${path}`, {
      method,
      headers: { ...(auth ? { authorization: `Bearer ${auth}` } : {}), ...(read ? {} : { 'content-type': 'application/json' }) },
      body: read ? undefined : JSON.stringify(body ?? {}),
    // A fresh limiter per request: this suite is about gates, and the limiter would otherwise answer 429 first.
    }), { ...env, RATE_LIMITS: memKV() }, ctx);
    await Promise.all(pending.splice(0));
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, text, json };
  }
  /** Everything a refused route could have changed. */
  const snapshot = () => JSON.stringify([
    db.prepare('SELECT * FROM articles ORDER BY id').all(),
    db.prepare('SELECT * FROM article_revisions ORDER BY id').all(),
    db.prepare('SELECT * FROM article_review_comments ORDER BY id').all(),
    [...files.objects.keys()].sort(),
    db.prepare('SELECT COUNT(*) AS n FROM admin_audit_log').get(),
    // The app-wide request log writes its own `http_*` row for every request, refused or not: not the route's write.
    db.prepare("SELECT COUNT(*) AS n FROM activity_logs WHERE action NOT LIKE 'http\\_%' ESCAPE '\\'").get(),
  ]);
  return { db, env, files, call, snapshot };
}

const named = (r: { text: string }) => LEAKS.filter((l) => r.text.includes(l));

before(async () => {
  realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: any, init: any = {}) => {
    outbound.push(`${init?.method ?? 'GET'} ${String(url instanceof Request ? url.url : url)}`);
    return Response.json({ error: 'not a fixture path' }, { status: 404 });
  }) as typeof fetch;
  for (const id of SIGNED_IN) sessions[id] = await jwt({ user_id: id });
});
after(() => {
  if (realFetch) globalThis.fetch = realFetch;
  removeMigratedDatabases();
});

/** Every signed-in account but `allowed` gets exactly the answer an unknown article gets, names nothing, changes nothing. */
async function refusedLikeUnknown(f: ReturnType<typeof fixture>, method: string, path: string, missing: string, allowed: number[], body?: unknown) {
  const before = f.snapshot();
  assert.equal((await f.call(ANON, method, path, body)).status, 401, `${method} ${path}: no session`);
  const unknown = await f.call(STRANGERS[0], method, missing, body);
  assert.equal(unknown.status, 404, `${method} ${missing}: an unknown article`);
  for (const who of SIGNED_IN.filter((w) => !allowed.includes(w))) {
    const res = await f.call(who, method, path, body);
    assert.deepEqual([res.status, res.text], [unknown.status, unknown.text], `${method} ${path}: ${WHO[who]} can tell the article exists`);
    assert.deepEqual(named(res), [], `${method} ${path}: ${WHO[who]}'s refusal names the article`);
  }
  assert.equal(f.snapshot(), before, `${method} ${path}: a refusal changed a row or a file`);
}

test('#4570 slice 20: the suite covers each route it names, and each is verified by it', () => {
  for (const [family, routes] of Object.entries(ROUTES)) {
    const ledger = JSON.parse(readFileSync(new URL(`../../scripts/baselines/auth-inventory/%252Fapi%252F${family}.json`, import.meta.url), 'utf8'));
    const mine = Object.entries<any>(ledger).filter(([, e]) => e.test === THIS_TEST).map(([k]) => k).sort();
    assert.deepEqual(mine, [...routes].sort(), family);
    for (const key of routes) assert.equal(ledger[key].state, 'verified', key);
  }
});

test('#4570 slice 20: an unpublished draft is read by its author or an admin; anyone else is refused and nothing changes', async () => {
  for (const base of ['/api/articles', '/api/news']) {
    const f = fixture();
    const before = f.snapshot();
    const path = `${base}/draft/900`;
    assert.equal((await f.call(ANON, 'GET', path)).status, 401, `${base}: no session`);
    for (const who of STRANGERS) {
      const res = await f.call(who, 'GET', path);
      assert.equal(res.status, 403, `${base}: ${WHO[who]} got ${res.status}`);
      assert.equal(res.json?.error, 'forbidden');
      assert.deepEqual(named(res), [], `${base}: ${WHO[who]}'s refusal names the draft`);
    }
    assert.equal((await f.call(OTHER_AUTHOR, 'GET', `${base}/draft/999`)).status, 404, `${base}: an unknown draft`);
    for (const who of WRITERS) {
      const res = await f.call(who, 'GET', path);
      assert.equal(res.status, 200, `${base}: ${WHO[who]}: ${res.text.slice(0, 160)}`);
      assert.equal(res.json.article.title, 'Numbat private draft');
      assert.equal(res.json.comments.length, 1, `${base}: ${WHO[who]} reads the review note`);
    }
    // Another author reads their own draft, never this one.
    assert.equal((await f.call(OTHER_AUTHOR, 'GET', `${base}/draft/901`)).status, 200);
    assert.equal(f.snapshot(), before, `${base}: reading a draft changed a row`);
  }
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 20: an article\'s revisions refuse a support session first, then are its author\'s or an admin\'s', async () => {
  const f = fixture();
  for (const [path, missing] of [['/api/articles/900/revisions', '/api/articles/999/revisions'], ['/api/articles/900/revisions/1', '/api/articles/999/revisions/1']]) {
    await refusedLikeUnknown(f, 'GET', path, missing, WRITERS);
    // A support session, even one acting as the author, is refused before anything is read.
    const support = await f.call(null, 'GET', path, undefined, await jwt({ user_id: AUTHOR, impersonated_by: ADMIN }));
    assert.equal(support.status, 403, `${path}: support session got ${support.status} ${support.text.slice(0, 120)}`);
    assert.equal(support.json?.code ?? support.json?.error, 'support_session_refused');
    assert.deepEqual(named(support), []);
    for (const who of WRITERS) {
      const res = await f.call(who, 'GET', path);
      assert.equal(res.status, 200, `${path}: ${WHO[who]}: ${res.text.slice(0, 160)}`);
      assert.match(res.text, /Numbat first title/, `${path}: ${WHO[who]} reads the revision`);
    }
  }
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 20: an article\'s writes are its author\'s or an admin\'s; anyone else gets the unknown article\'s 404 and nothing changes', async () => {
  const f = fixture();
  const writes: Array<[string, string, string, unknown]> = [
    ['PUT', '/api/news/900', '/api/news/999', { title: 'Rewritten by a stranger' }],
    ['POST', '/api/news/900/retract', '/api/news/999/retract', {}],
    ['POST', '/api/news/900/cover', '/api/news/999/cover', { data_uri: PNG }],
    ['POST', '/api/articles/900/cover', '/api/articles/999/cover', { data_uri: PNG }],
    ['POST', '/api/articles/900/image', '/api/articles/999/image', { data_uri: PNG }],
  ];
  for (const [method, path, missing, body] of writes) await refusedLikeUnknown(f, method, path, missing, WRITERS, body);
  assert.deepEqual(outbound.splice(0), []);
});

test('#4570 slice 20: the author and an admin pass every write gate', async () => {
  for (const who of WRITERS) {
    const f = fixture();
    const put = await f.call(who, 'PUT', '/api/news/900', { title: `Retitled by ${who}` });
    assert.equal(put.status, 200, `${WHO[who]} PUT: ${put.text.slice(0, 160)}`);
    assert.equal(f.db.prepare('SELECT title FROM articles WHERE id = 900').get().title, `Retitled by ${who}`);
    for (const path of ['/api/news/900/cover', '/api/articles/900/cover', '/api/articles/900/image']) {
      const res = await f.call(who, 'POST', path, { data_uri: PNG });
      assert.equal(res.status, 200, `${WHO[who]} ${path}: ${res.text.slice(0, 160)}`);
    }
    assert.ok([...f.files.objects.keys()].some((k) => k.startsWith('articles/900/img-')), `${WHO[who]}: the image is stored under the article`);
    const retract = await f.call(who, 'POST', '/api/news/900/retract', {});
    assert.equal(retract.status, 200, `${WHO[who]} retract: ${retract.text.slice(0, 160)}`);
    assert.equal(f.db.prepare('SELECT status FROM articles WHERE id = 900').get().status, 'draft');
  }
  assert.deepEqual(outbound.splice(0), []);
});
