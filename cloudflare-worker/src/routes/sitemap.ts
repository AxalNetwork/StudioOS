/**
 * D6997 (#6997): `GET` and `HEAD /sitemap.xml`. The built static list, plus every published, self-canonical
 * article and every active author with a published article, each with its record's real date as `lastmod`.
 *
 * The static list is `frontend/public/sitemap.xml`, built into `docs/` and read here through the ASSETS binding,
 * so the registry routes keep one source (the frontend tests pin what it holds and leave out). The records are
 * read in two queries, at the gates their own pages use: an article is listed when `/articles/<slug>` renders its
 * card (`services/socialCards.ts`: status `published` and a non-empty title), an author when `/authors/<slug>`
 * does (an active account with a published article, at the slug `authorSlugs` gives it, the address the author
 * page settles on, and a card name `COALESCE(display_name, name)` that is not blank). A page whose card resolves
 * is not `noindex`, so nothing listed here is.
 *
 * Left out: drafts, submitted, approved (what unpublish writes), rejected and scheduled articles; an article whose
 * `canonical_url` names another address (cross-posted: its own page points search engines there); the sign-in
 * page, the two v2 legal drafts and every one-use link, even if the static file ever named them.
 *
 * Read only: no schema set-up, no article body, no view count. A source that cannot be read, or a list longer
 * than one sitemap file may hold (50,000 URLs), answers 503 with `no-store`, never a shorter list. A 200 is kept
 * in `caches.default` under the apex URL for the same five minutes its `cache-control` names, so D1 is read at
 * most once per five minutes per data centre, and an unpublished article leaves the sitemap within five minutes
 * of the change. A 503 is never stored. HEAD is answered from the stored GET.
 */
import { Hono } from 'hono';
import type { Env } from '../types';
import { refuse } from '../util/refusal';
import type { RouteMount } from '../util/routeRegistry';
import { authorSlugs } from './public';
import { PRIVATE_LINK_GLOBS, matchSocialPath, oneLine } from '../services/socialCards';

export const SITE_ORIGIN = 'https://axal.vc';
export const SITEMAP_TTL_SECONDS = 300;
export const SITEMAP_CACHE = `public, max-age=${SITEMAP_TTL_SECONDS}`;
/** The edge-cache key: one sitemap for both hosts, whatever URL the request came in on. */
const CACHE_KEY = `${SITE_ORIGIN}/sitemap.xml`;
/**
 * One sitemap file holds at most 50,000 URLs (sitemaps.org). Past it the answer is 503, never a shorter list; a
 * sitemap index is not built. An object so a test can lower it without writing 50,000 rows.
 */
export const SITEMAP_LIMITS = { maxUrls: 50_000 };

/** Thrown when the list would not fit in one file; the handler turns it into the 503. */
export class SitemapTooLarge extends Error {}

/** Paths that are never listed, whatever the static file says: a way in, the unadopted legal drafts. */
const NEVER = new Set(['/login', '/terms/v2-draft', '/privacy/v2-draft']);

/** True for a path the sitemap must not carry: the denylist, a one-use link or a member page. */
export function excludedPath(path: string): boolean {
  const p = path.replace(/\/+$/, '') || '/';
  if (NEVER.has(p)) return true;
  return PRIVATE_LINK_GLOBS.some((g) => p.startsWith(g.slice(0, -1)));
}

/** `YYYY-MM-DD` for a stored timestamp (`2026-11-20 09:58:13` or ISO), or null when it is not a real date. */
export function lastmodOf(...values: Array<string | null | undefined>): string | null {
  for (const v of values) {
    const s = String(v ?? '').trim();
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.exec(s);
    if (!m) continue;
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    if (d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3])) {
      return `${m[1]}-${m[2]}-${m[3]}`;
    }
  }
  return null;
}

/** An article is self-canonical when it names no canonical address, or names its own page on this site. */
export function selfCanonical(slug: string, canonical: string | null | undefined): boolean {
  const c = String(canonical ?? '').trim();
  if (!c) return true;
  const own = `${SITE_ORIGIN}/articles/${slug}`;
  return c.replace(/\/+$/, '') === own || c.replace(/\/+$/, '') === `${SITE_ORIGIN}/articles/${encodeURIComponent(slug)}`;
}

const xmlEscape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

function urlEntry(path: string, lastmod: string | null): string {
  return `  <url>\n    <loc>${xmlEscape(SITE_ORIGIN + path)}</loc>\n${lastmod ? `    <lastmod>${lastmod}</lastmod>\n` : ''}  </url>`;
}

/** The record path only when the Worker's own record matcher reads it back as that record. */
function recordPath(prefix: '/articles/' | '/authors/', key: string): string | null {
  const path = `${prefix}${encodeURIComponent(key)}`;
  const m = matchSocialPath(path);
  const kind = prefix === '/articles/' ? 'article' : 'author';
  return m && m.kind === kind && m.key === key ? path : null;
}

interface ArticleRow { slug: string; author_user_id: number; canonical_url: string | null; updated_at: string | null; published_at: string | null }
interface AuthorRow { id: number; name: string | null; display_name: string | null }

/** The records, in two read-only queries. Throws when D1 cannot answer, `SitemapTooLarge` past the cap. */
export async function sitemapRecords(env: Env): Promise<Array<{ path: string; lastmod: string | null }>> {
  const cap = SITEMAP_LIMITS.maxUrls;
  const [articles, authors] = await Promise.all([
    // The article card's gate: published, with a title (`!r?.title` is null there, so '' is noindex).
    env.DB.prepare(
      `SELECT slug, author_user_id, canonical_url, updated_at, published_at FROM articles
        WHERE status = 'published' AND title <> '' ORDER BY published_at DESC, id DESC LIMIT ?`,
    ).bind(cap + 1).all(),
    env.DB.prepare(
      `SELECT DISTINCT u.id, u.name, u.display_name
         FROM users u JOIN articles a ON a.author_user_id = u.id
        WHERE a.status = 'published' AND u.is_active = 1`,
    ).all(),
  ]);
  if ((articles.results || []).length > cap) throw new SitemapTooLarge(`more than ${cap} published articles`);
  const out: Array<{ path: string; lastmod: string | null }> = [];
  // An author's date is their latest published article's real date (a text MAX would rank a malformed stamp first).
  const authorDate = new Map<number, string>();
  for (const r of (articles.results || []) as unknown as ArticleRow[]) {
    const d = lastmodOf(r.updated_at, r.published_at);
    const id = Number(r.author_user_id);
    if (d && (!authorDate.has(id) || d > authorDate.get(id)!)) authorDate.set(id, d);
  }
  for (const r of (articles.results || []) as unknown as ArticleRow[]) {
    const slug = String(r.slug || '');
    if (!slug || !selfCanonical(slug, r.canonical_url)) continue;
    const path = recordPath('/articles/', slug);
    if (path) out.push({ path, lastmod: lastmodOf(r.updated_at, r.published_at) });
  }
  const rows = (authors.results || []) as unknown as AuthorRow[];
  // Slugs over every published author, as the card computes them, so a clash suffix lands where the page has it.
  const slugs = authorSlugs(rows);
  for (const r of [...rows].sort((a, b) => a.id - b.id)) {
    // The author card's name is `COALESCE(display_name, name)`: an empty display name is not skipped there, so a
    // blank one makes the page noindex even though the slug comes from `name`.
    if (!oneLine(r.display_name ?? r.name)) continue;
    const slug = slugs.get(r.id);
    const path = slug ? recordPath('/authors/', slug) : null;
    if (path) out.push({ path, lastmod: authorDate.get(r.id) ?? null });
  }
  return out;
}

/** The static list's `<url>` blocks, those whose path may be listed, or null when it is not a sitemap. */
export function staticEntries(xml: string): string[] | null {
  if (!/<urlset[\s>]/.test(xml) || !/<\/urlset>\s*$/.test(xml)) return null;
  const out: string[] = [];
  for (const m of xml.matchAll(/[ \t]*<url>[\s\S]*?<\/url>/g)) {
    const loc = /<loc>\s*([^<]+?)\s*<\/loc>/.exec(m[0]);
    if (!loc) continue;
    let path: string;
    try { path = new URL(loc[1]).pathname; } catch { continue; }
    if (!excludedPath(path)) out.push(m[0]);
  }
  return out;
}

const sitemap = new Hono<{ Bindings: Env }>();

function edgeCache(): Cache | null {
  try { return (caches as unknown as { default?: Cache }).default ?? null; } catch { return null; }
}

// Hono answers HEAD from this GET route with the same headers and no body.
sitemap.get('/', async (c) => {
  const head = c.req.method === 'HEAD';
  const key = new Request(CACHE_KEY, { method: 'GET' });
  const cache = edgeCache();
  if (cache) {
    let hit: Response | undefined;
    try { hit = await cache.match(key); } catch { hit = undefined; }
    if (hit && hit.status === 200) return new Response(head ? null : hit.body, { status: 200, headers: new Headers(hit.headers) });
  }
  const unavailable = (raw: unknown) => {
    const res = refuse(c, 503, { code: 'sitemap_unavailable', message: 'The sitemap could not be read just now. Please try again shortly.', raw });
    res.headers.set('cache-control', 'no-store');
    res.headers.set('retry-after', '60');
    return res;
  };
  if (!c.env.ASSETS || !c.env.DB) return unavailable('ASSETS or DB binding missing');
  let base: string[] | null = null;
  try {
    const res = await c.env.ASSETS.fetch(new Request(`${new URL(c.req.url).origin}/sitemap.xml`, { method: 'GET' }));
    if (res.ok) base = staticEntries(await res.text());
  } catch (e) {
    return unavailable(e);
  }
  if (!base) return unavailable('static sitemap missing or not a urlset');
  let records: Array<{ path: string; lastmod: string | null }>;
  try {
    records = await sitemapRecords(c.env);
  } catch (e) {
    return unavailable(e);
  }
  const seen = new Set(base.map((b) => /<loc>\s*([^<]+?)\s*<\/loc>/.exec(b)?.[1]));
  const added = records.filter((r) => !seen.has(SITE_ORIGIN + r.path)).map((r) => urlEntry(r.path, r.lastmod));
  const count = base.length + added.length;
  if (count > SITEMAP_LIMITS.maxUrls) return unavailable(`sitemap would hold ${count} URLs, over ${SITEMAP_LIMITS.maxUrls}`);
  const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${[...base, ...added].join('\n')}\n</urlset>\n`;
  const headers = { 'content-type': 'application/xml; charset=utf-8', 'cache-control': SITEMAP_CACHE };
  if (cache) {
    const put = cache.put(key, new Response(body, { status: 200, headers })).catch(() => {});
    try { c.executionCtx.waitUntil(put); } catch { await put; }
  }
  return new Response(head ? null : body, { status: 200, headers });
});

export const mount: RouteMount = { path: '/sitemap.xml', router: sitemap };

export default sitemap;
