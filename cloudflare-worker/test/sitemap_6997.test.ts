// D6997 (#6997): `GET`/`HEAD /sitemap.xml` through the real Worker entry (`src/index.ts`), on a database built
// from the baseline and every migration, with an ASSETS binding that serves the real
// `frontend/public/sitemap.xml` and a shell for record pages. Every name, slug and address is synthetic.
//
//   1. The static list is kept whole, and published self-canonical articles and their active authors are added,
//      each with its record's real date. /trust and its five sections, /help and each guide are there too.
//   2. Drafts, submitted, in review, approved (unpublished), rejected, scheduled, cross-posted and reserved-slug
//      articles never appear; an inactive author's page does not, an author with only drafts does not.
//   3. No listed record resolves to a noindex page, and the sign-in page and both v2 drafts are absent, even
//      when the static file names them.
//   4. Unpublishing through the admin route takes the article (and an author left with nothing) out of the next read.
//   5. A source that cannot be read answers 503, never a shorter list; HEAD answers like GET with no body.
//   6. The answer is public XML, cached five minutes, and the read writes nothing; the app host 301s to the apex.
//   7. The authorization ledger records the route as public by design and names this file.
//   8. A 200 is kept in the edge cache for its five minutes: a second read touches no D1, HEAD is served from it,
//      an unpublished article is gone once the window passes, and a 503 is never stored.
//   9. A list longer than one sitemap file may hold answers 503, never a shorter list.
//
//   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
//     --test cloudflare-worker/test/sitemap_6997.test.ts
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SignJWT } from 'jose';
import worker from '../src/index.ts';
import { SITEMAP_LIMITS } from '../src/routes/sitemap.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const STATIC = readFileSync(resolve(ROOT, 'frontend/public/sitemap.xml'), 'utf8');
const SECRET = ['d6997', 'sitemap', 'fixture', 'only', 'signing', 'key'].join('-'); // A fixture key; never a service credential.
const SHELL = `<!doctype html><html><head>
  <!-- BEGIN og:managed — fixture -->
    <title>Axal VC StudioOS</title>
  <!-- END og:managed -->
</head><body><div id="root"></div></body></html>`;

const AUTHOR = 1, QUIET = 2, GONE = 3, ADMIN = 4, BLANK = 5;
let db: any, env: any, adminToken = '';
const pending: Promise<unknown>[] = [];
const ctx: any = { waitUntil(p: Promise<unknown>) { pending.push(p); }, passThroughOnException() {} };

function assets(staticXml: string | null = STATIC) {
  return {
    fetch: async (input: Request | string) => {
      const path = new URL(typeof input === 'string' ? input : input.url).pathname;
      if (path === '/sitemap.xml') {
        return staticXml == null ? new Response('missing', { status: 404 }) : new Response(staticXml, { headers: { 'content-type': 'application/xml' } });
      }
      return new Response(SHELL, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    },
  };
}

async function call(path: string, opts: { method?: string; env?: any; token?: string; body?: unknown; host?: string } = {}) {
  const method = opts.method || 'GET';
  const res = await worker.fetch(new Request(`https://${opts.host || 'axal.vc'}${path}`, {
    method,
    redirect: 'manual',
    headers: {
      ...(opts.host ? { host: opts.host } : {}),
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
      ...(opts.body ? { 'content-type': 'application/json' } : {}),
      'CF-Connecting-IP': '203.0.113.97',
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  }), { ...(opts.env || env), RATE_LIMITS: memKV() }, ctx);
  await Promise.all(pending.splice(0));
  return { status: res.status, headers: res.headers, text: await res.text() };
}

/** Each `<url>` of a sitemap: its path and lastmod. */
function entries(xml: string) {
  return [...xml.matchAll(/<url>([\s\S]*?)<\/url>/g)].map((m) => {
    const loc = /<loc>([^<]+)<\/loc>/.exec(m[1])![1];
    const lastmod = /<lastmod>([^<]+)<\/lastmod>/.exec(m[1])?.[1] ?? null;
    return { path: new URL(loc).pathname, loc, lastmod };
  });
}
const paths = (xml: string) => entries(xml).map((e) => e.path);
const realDate = (s: string | null) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`))
  && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

before(async () => {
  db = migratedDatabase();
  db.exec(`INSERT INTO users (id, uid, name, display_name, email, role, is_active) VALUES
    (${AUTHOR}, 'u-author', 'Wren Writer', 'Wren Writer', 'wren@example.test', 'founder', 1),
    (${QUIET}, 'u-quiet', 'Quill Quiet', NULL, 'quill@example.test', 'founder', 1),
    (${GONE}, 'u-gone', 'Gail Gone', NULL, 'gail@example.test', 'founder', 0),
    (${ADMIN}, 'u-admin', 'Abe Admin', NULL, 'abe@example.test', 'admin', 1),
    (${BLANK}, 'u-blank', 'Eli Empty', '', 'eli@example.test', 'founder', 1);`);
  const ins = db.prepare(`INSERT INTO articles (id, slug, title, body_markdown, status, author_user_id, canonical_url, published_at, updated_at, publish_at)
    VALUES (?, ?, ?, 'Body text that the sitemap never reads.', ?, ?, ?, ?, ?, ?)`);
  ins.run(10, 'numbat-field-notes', 'Numbat field notes', 'published', AUTHOR, null, '2026-11-02 08:00:00', '2026-11-20 09:58:13', null);
  ins.run(11, 'numbat-own-canonical', 'Own canonical', 'published', AUTHOR, 'https://axal.vc/articles/numbat-own-canonical', '2026-10-01T10:00:00Z', '2026-10-03T11:00:00.000Z', null);
  ins.run(12, 'numbat-cross-posted', 'Cross-posted', 'published', AUTHOR, 'https://elsewhere.example.test/original', '2026-11-05 08:00:00', '2026-11-05 08:00:00', null);
  ins.run(13, 'numbat-left-behind', 'An inactive author', 'published', GONE, null, '2026-09-09 09:00:00', '2026-09-10 09:00:00', null);
  ins.run(14, 'mine', 'A reserved slug', 'published', AUTHOR, null, '2026-11-06 08:00:00', '2026-11-06 08:00:00', null);
  ins.run(15, 'numbat-undated', 'No update stamp', 'published', AUTHOR, null, '2026-08-08 08:00:00', 'not a date', null);
  // The article card needs a title, and the author card a `COALESCE(display_name, name)` that is not blank.
  ins.run(16, 'numbat-untitled', '', 'published', AUTHOR, null, '2026-07-07 08:00:00', '2026-07-07 08:00:00', null);
  ins.run(17, 'numbat-by-eli', 'By a blank display name', 'published', BLANK, null, '2026-07-08 08:00:00', '2026-07-08 08:00:00', null);
  let id = 20;
  for (const status of ['draft', 'submitted', 'in_review', 'changes_requested', 'approved', 'rejected']) {
    ins.run(id, `numbat-${status.replace('_', '-')}`, `A ${status} article`, status, status === 'draft' ? QUIET : AUTHOR, null, null, '2026-11-07 08:00:00', null);
    id += 1;
  }
  ins.run(id, 'numbat-scheduled', 'Scheduled', 'approved', AUTHOR, null, null, '2026-11-07 08:00:00', '2027-01-01 09:00:00');
  env = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', RATE_LIMITS: memKV(), TOKENS: memKV(), ASSETS: assets() };
  adminToken = await new SignJWT({ user_id: ADMIN }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('30m')
    .sign(new TextEncoder().encode(SECRET));
});

after(() => removeMigratedDatabases());

const PUBLISHED_SELF = ['/articles/numbat-field-notes', '/articles/numbat-own-canonical', '/articles/numbat-left-behind', '/articles/numbat-undated',
  '/articles/numbat-by-eli'];
const NEVER_LISTED = ['/articles/numbat-cross-posted', '/articles/mine', '/articles/numbat-draft', '/articles/numbat-submitted',
  '/articles/numbat-in-review', '/articles/numbat-changes-requested', '/articles/numbat-approved', '/articles/numbat-rejected',
  '/articles/numbat-scheduled', '/articles/numbat-untitled', '/authors/gailgone', '/authors/quillquiet', '/authors/eliempty',
  '/login', '/terms/v2-draft', '/privacy/v2-draft'];

test('1. the static list is kept whole, and published articles and their active authors are added with real dates', async () => {
  const r = await call('/sitemap.xml');
  assert.equal(r.status, 200, r.text.slice(0, 200));
  const got = entries(r.text);
  const listed = got.map((e) => e.path);
  // Mutation checked: the static half dropped → this fails.
  for (const path of paths(STATIC)) assert.ok(listed.includes(path), `${path} from the static list is kept`);
  for (const path of ['/trust', '/trust/security', '/trust/data', '/trust/subprocessors', '/trust/documents', '/trust/disclosure', '/help']) {
    assert.ok(listed.includes(path), `${path} is listed`);
  }
  assert.ok(listed.filter((p) => p.startsWith('/help/')).length >= 6, 'each public guide is listed');
  for (const path of PUBLISHED_SELF) assert.ok(listed.includes(path), `${path} is listed`);
  assert.ok(listed.includes('/authors/wrenwriter'), 'the active author is listed at the slug the author page settles on');
  const lastmod = Object.fromEntries(got.map((e) => [e.path, e.lastmod]));
  assert.equal(lastmod['/articles/numbat-field-notes'], '2026-11-20', 'lastmod is the record\'s update date');
  assert.equal(lastmod['/articles/numbat-own-canonical'], '2026-10-03', 'an ISO stamp reads as its date');
  assert.equal(lastmod['/articles/numbat-undated'], '2026-08-08', 'an unreadable update stamp falls back to the publication date');
  assert.equal(lastmod['/authors/wrenwriter'], '2026-11-20', 'an author\'s date is their latest published article');
  for (const e of got) assert.ok(realDate(e.lastmod), `${e.path} has a real lastmod (${e.lastmod})`);
  assert.equal(new Set(listed).size, listed.length, 'no URL is listed twice');
});

test('2. drafts, unpublished, rejected, scheduled, cross-posted and reserved-slug articles and their authors never appear', async () => {
  const listed = paths((await call('/sitemap.xml')).text);
  // Mutation checked: the status filter removed, the self-canonical check removed, the reserved-slug check
  // removed and the active-author condition removed → each fails here.
  for (const path of NEVER_LISTED) assert.ok(!listed.includes(path), `${path} is not listed`);
  assert.ok(!listed.some((p) => /^\/(esign|deck\/share|share|invite|join)\//.test(p)), 'no one-use link is listed');
});

test('3. no listed record resolves to a noindex page, and the denylist holds even against the static file', async () => {
  const listed = paths((await call('/sitemap.xml')).text).filter((p) => p.startsWith('/articles/') || p.startsWith('/authors/'));
  assert.ok(listed.length >= 5);
  for (const path of listed) {
    const page = await call(path);
    assert.equal(page.status, 200, path);
    assert.equal(page.headers.get('x-robots-tag'), null, `${path} is indexable (its card resolves)`);
  }
  // The control: a page left out is noindex.
  // Mutation checked: the title condition removed, or the author name read as `display_name || name` → the
  // untitled article or the blank-named author is listed and test 2 fails; these two are what the cards refuse.
  for (const path of ['/articles/numbat-draft', '/articles/numbat-approved', '/authors/quillquiet', '/articles/numbat-untitled', '/authors/eliempty']) {
    assert.equal((await call(path)).headers.get('x-robots-tag'), 'noindex', `${path} is noindex, and not listed`);
  }
  // Mutation checked: `excludedPath` returning false → this fails.
  const tampered = STATIC.replace('</urlset>', ['/login', '/terms/v2-draft', '/privacy/v2-draft/', '/invite/abc123', '/share/tok'].map(
    (p) => `  <url>\n    <loc>https://axal.vc${p}</loc>\n    <lastmod>2026-11-01</lastmod>\n  </url>\n`).join('') + '</urlset>');
  const r = await call('/sitemap.xml', { env: { ...env, ASSETS: assets(tampered) } });
  assert.equal(r.status, 200);
  const got = paths(r.text);
  for (const p of ['/login', '/terms/v2-draft', '/privacy/v2-draft/', '/invite/abc123', '/share/tok']) assert.ok(!got.includes(p), `${p} is dropped`);
});

test('4. unpublishing through the admin route takes the article, and an author left with nothing, out of the next read', async () => {
  const solo = db.prepare(`INSERT INTO users (id, uid, name, email, role, is_active) VALUES (9, 'u-solo', 'Sol Solo', 'sol@example.test', 'founder', 1)`);
  solo.run();
  db.prepare(`INSERT INTO articles (id, slug, title, body_markdown, status, author_user_id, published_at, updated_at)
    VALUES (40, 'numbat-to-unpublish', 'To unpublish', 'x', 'published', 9, '2026-11-11 08:00:00', '2026-11-12 08:00:00')`).run();
  let listed = paths((await call('/sitemap.xml')).text);
  assert.ok(listed.includes('/articles/numbat-to-unpublish') && listed.includes('/authors/solsolo'));
  const un = await call('/api/admin/articles/40/unpublish', { method: 'POST', token: adminToken, body: { reason: 'A synthetic correction is needed.' } });
  assert.equal(un.status, 200, un.text.slice(0, 200));
  assert.equal(db.prepare('SELECT status FROM articles WHERE id = 40').get().status, 'approved', 'unpublish writes approved');
  listed = paths((await call('/sitemap.xml')).text);
  assert.ok(!listed.includes('/articles/numbat-to-unpublish'), 'the unpublished article is gone from the next read');
  assert.ok(!listed.includes('/authors/solsolo'), 'an author with no published article left is gone too');
});

test('5. a source that cannot be read answers 503, never a shorter list; HEAD answers like GET with no body', async () => {
  const broken = { ...env.DB, prepare: () => { throw new Error('D1_ERROR: synthetic outage'); } };
  // Mutation checked: the catch around the record read returning the static list → this fails.
  for (const variant of [{ ...env, DB: broken }, { ...env, ASSETS: assets(null) }, { ...env, ASSETS: assets('<html>not a sitemap</html>') }, { ...env, ASSETS: undefined }]) {
    const r = await call('/sitemap.xml', { env: variant });
    assert.equal(r.status, 503, r.text.slice(0, 160));
    assert.equal(r.headers.get('cache-control'), 'no-store', 'a refusal is never cached');
    assert.ok(!r.text.includes('<urlset'), 'no partial list');
    assert.ok(!/synthetic outage|D1_ERROR/.test(r.text), 'the raw error stays in the log');
    assert.equal(JSON.parse(r.text).error, 'sitemap_unavailable');
  }
  const get = await call('/sitemap.xml');
  const head = await call('/sitemap.xml', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.text, '', 'HEAD carries no body');
  assert.equal(head.headers.get('content-type'), get.headers.get('content-type'));
  assert.equal(head.headers.get('cache-control'), get.headers.get('cache-control'));
});

test('6. the answer is public XML, cached for five minutes, and the read writes nothing', async () => {
  const before = db.prepare('SELECT SUM(views) AS v, COUNT(*) AS n, MAX(updated_at) AS u FROM articles').get();
  const tables = db.prepare(`SELECT COUNT(*) AS n FROM sqlite_master`).get().n;
  const r = await call('/sitemap.xml');
  assert.equal(r.headers.get('content-type'), 'application/xml; charset=utf-8');
  assert.equal(r.headers.get('cache-control'), 'public, max-age=300');
  assert.match(r.text, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/);
  assert.match(r.text, /<\/urlset>\n$/);
  assert.ok(!r.text.includes('Body text that the sitemap never reads'), 'no article body');
  assert.deepEqual(db.prepare('SELECT SUM(views) AS v, COUNT(*) AS n, MAX(updated_at) AS u FROM articles').get(), before, 'no view count or record changed');
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM sqlite_master`).get().n, tables, 'no schema set-up ran');
  // In production the app host's non-API paths 301 to the apex (index.ts), so one sitemap answers for both hosts.
  const prod = { ...env, ENVIRONMENT: 'production' };
  const app = await call('/sitemap.xml', { env: prod, host: 'app.axal.vc' });
  assert.equal(app.status, 301, 'the app host redirects');
  assert.equal(app.headers.get('location'), 'https://axal.vc/sitemap.xml');
  assert.ok(!app.text.includes('<urlset'), 'the redirect carries no sitemap');
  assert.equal((await call('/sitemap.xml', { env: prod })).status, 200, 'the apex answers in production');
});

test('7. the ledger records /sitemap.xml as public by design and names this file', () => {
  const ledger = JSON.parse(readFileSync(resolve(ROOT, 'scripts/baselines/auth-inventory/%2Fsitemap.xml.json'), 'utf8'));
  const entry = (ledger.entries || ledger)['GET /sitemap.xml'];
  assert.ok(entry, 'GET /sitemap.xml has a ledger entry');
  assert.equal(entry.state, 'public_by_design');
  assert.match(entry.note, /sitemap_6997/);
});

/** A process-local edge cache that honours `max-age` against its own clock, swapped onto `caches.default`. */
function installCache() {
  const store = new Map<string, { res: Response; expires: number }>();
  const clock = { now: 0 };
  (globalThis as any).caches = {
    default: {
      async match(req: Request) {
        const e = store.get(req.url);
        return e && clock.now < e.expires ? e.res.clone() : undefined;
      },
      async put(req: Request, res: Response) {
        const age = Number(/max-age=(\d+)/.exec(res.headers.get('cache-control') || '')?.[1] || 0);
        store.set(req.url, { res: res.clone(), expires: clock.now + age * 1000 });
      },
    },
  };
  return { store, clock };
}

/** The env with a D1 that counts prepared statements. */
function counting() {
  const reads = { n: 0 };
  const DB = { ...env.DB, prepare: (sql: string) => { reads.n += 1; return env.DB.prepare(sql); } };
  return { reads, env: { ...env, DB } };
}

test('8. a 200 is kept in the edge cache for its five minutes, and a 503 never is', async () => {
  const { store, clock } = installCache();
  try {
    db.prepare(`INSERT INTO articles (id, slug, title, body_markdown, status, author_user_id, published_at, updated_at)
      VALUES (41, 'numbat-cached', 'Cached', 'x', 'published', ${AUTHOR}, '2026-11-13 08:00:00', '2026-11-13 08:00:00')`).run();
    const { reads, env: e } = counting();
    const first = await call('/sitemap.xml', { env: e });
    assert.equal(first.status, 200);
    assert.ok(reads.n > 0, 'the first read reads D1');
    assert.deepEqual([...store.keys()], ['https://axal.vc/sitemap.xml'], 'stored once, under the apex URL');
    reads.n = 0;
    // Mutation checked: the cache lookup removed → this fails.
    const second = await call('/sitemap.xml', { env: e });
    assert.equal(reads.n, 0, 'a second read within the window touches no D1');
    assert.equal(second.text, first.text);
    assert.equal(second.headers.get('content-type'), 'application/xml; charset=utf-8');
    assert.equal(second.headers.get('cache-control'), 'public, max-age=300');
    const head = await call('/sitemap.xml', { env: e, method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.text, '', 'HEAD from the stored GET carries no body');
    assert.equal(reads.n, 0, 'HEAD is served from the stored GET');
    // Unpublish: still listed inside the window, gone once it passes.
    const un = await call('/api/admin/articles/41/unpublish', { method: 'POST', token: adminToken, body: { reason: 'A synthetic correction is needed.' } });
    assert.equal(un.status, 200, un.text.slice(0, 200));
    clock.now = 299_000;
    assert.ok(paths((await call('/sitemap.xml', { env: e })).text).includes('/articles/numbat-cached'), 'inside the window, the stored list');
    clock.now = 300_000;
    reads.n = 0;
    const later = paths((await call('/sitemap.xml', { env: e })).text);
    assert.ok(reads.n > 0, 'past five minutes D1 is read again');
    assert.ok(!later.includes('/articles/numbat-cached'), 'the unpublished article is gone once the window passes');
    // Mutation checked: storing every answer → the 503 is stored and this fails.
    store.clear();
    const broken = { ...env, DB: { ...env.DB, prepare: () => { throw new Error('D1_ERROR: synthetic outage'); } } };
    const refused = await call('/sitemap.xml', { env: broken });
    assert.equal(refused.status, 503);
    assert.equal(store.size, 0, 'a 503 is never stored');
    assert.equal((await call('/sitemap.xml', { env: { ...env, ASSETS: assets(null) } })).status, 503);
    assert.equal(store.size, 0, 'nor one for a missing static list');
    reads.n = 0;
    assert.equal((await call('/sitemap.xml', { env: e })).status, 200, 'the next read after a 503 answers in full');
    assert.ok(reads.n > 0);
  } finally {
    delete (globalThis as any).caches;
  }
});

test('9. a list longer than one sitemap file may hold answers 503, never a shorter list', async () => {
  const full = entries((await call('/sitemap.xml')).text).length;
  const cap = SITEMAP_LIMITS.maxUrls;
  assert.equal(cap, 50_000, 'the protocol limit');
  try {
    SITEMAP_LIMITS.maxUrls = full;
    assert.equal((await call('/sitemap.xml')).status, 200, 'exactly at the cap is served');
    // Mutation checked: the total-count check removed → this answers 200 with every URL and fails.
    SITEMAP_LIMITS.maxUrls = full - 1;
    let r = await call('/sitemap.xml');
    assert.equal(r.status, 503, 'one over the cap is refused');
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.equal(JSON.parse(r.text).error, 'sitemap_unavailable');
    // More published articles than the cap: the read stops at cap + 1 rows, so without the article-count check a
    // cut-off read could fit and be served short. With an empty static list and a cap of 4, the first five rows
    // by date hold three listable articles and their author: four URLs, under the cap, and still short.
    // Mutation checked: the article-count check removed → this answers 200 and fails.
    SITEMAP_LIMITS.maxUrls = 4;
    const bare = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n</urlset>\n';
    r = await call('/sitemap.xml', { env: { ...env, ASSETS: assets(bare) } });
    assert.equal(r.status, 503, 'more published articles than the cap is refused');
    assert.ok(!r.text.includes('<urlset'));
  } finally {
    SITEMAP_LIMITS.maxUrls = cap;
  }
});
