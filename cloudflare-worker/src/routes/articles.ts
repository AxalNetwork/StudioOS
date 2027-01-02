/**
 * Task #1 — Public + author-facing /api/articles.
 *
 * Shares the `articles` / `article_revisions` / `article_review_comments`
 * tables with the (legacy) /api/news surface — same lazy schema bootstrap
 * via `ensureNewsSchema`. The differences vs /api/news:
 *
 *   - Role-aware listing: `?role=founder|investor|advisor|partner|admin`
 *   - Per-author endpoint for profile tabs: `GET /by-author/:user_id`
 *   - Sector taxonomy endpoint: `GET /sectors` (single source of truth)
 *   - Cover served at `/api/articles/cover/:id` (alongside legacy
 *     /api/news/cover/:id which still works for back-compat).
 *   - Public list shape includes `author_user_id` + `author_handle` so the
 *     FE can deep-link from cards into public profiles.
 *
 * Public reads are CORS-open (a leftover of the Jekyll marketing site the
 * Worker replaced on the apex; axal.vc is same-origin now) and edge-cached
 * for 60 days; author writes are open to any authenticated user (Task #9)
 * but still pass the same PII linter + weekly rate cap as /api/news.
 */
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import type { Env } from '../types';
import { requireAuth, getCurrentUser, selectJwt } from '../auth';
import { clampLimit, parseOffset } from '../util/pagination';
import {
  ensureNewsSchema,
  SUBMISSIONS_PER_WEEK,
  TRUST_AUTHOR_MIN,
} from '../services/newsSchema';
import { ensureAuthorWebsites } from '../services/authorWebsites';
import { ensureArticleCovers } from '../services/articleCovers';
import { computeAuthorTrust } from '../services/newsTrust';
import { lintForSend } from '../services/telegramRedactCheck';
import { notifyArticle, notifyCommentReply } from '../services/articleNotify';
import { hashEmail } from '../util/hashEmail';
import { countDailyView } from '../services/articleMetrics';
import { renderMarkdown, slugify, snapshotRevision, wordsAndMinutes, isValidArticleImageName } from '../services/newsRender';
import { SECTORS, isValidSector } from '../data/sectors';
import { sniffMime } from '../services/aiImages';
import { forgetArticleStorage } from '../services/storageUsage';
import { refuse } from '../util/refusal';
import { likeNeedle } from '../util/likeSearch';

const articles = new Hono<{ Bindings: Env }>();

// Public endpoints accept CORS from axal.vc / www (historical: the Jekyll
// marketing site; axal.vc is the same-origin SPA on this Worker now).
articles.use('/', cors({ origin: ['https://axal.vc', 'https://www.axal.vc'], credentials: false }));
articles.use('/sectors', cors({ origin: ['https://axal.vc', 'https://www.axal.vc'], credentials: false }));
articles.use('/by-author/:user_id', cors({ origin: ['https://axal.vc', 'https://www.axal.vc'], credentials: false }));
articles.use('/cover/:id', cors({ origin: ['https://axal.vc', 'https://www.axal.vc'], credentials: false }));
articles.use('/:id/image/:filename', cors({ origin: ['https://axal.vc', 'https://www.axal.vc'], credentials: false }));
articles.use('/:slug', cors({ origin: ['https://axal.vc', 'https://www.axal.vc'], credentials: false }));

const MAX_COVER_BYTES = 5 * 1024 * 1024;
const COVER_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};
// Short TTL on the public list — variants are unbounded (sector × role ×
// search × pagination × featured) and we can't enumerate every key for
// purge. 5 minutes is the longest a freshly-published or unpublished
// article should ever be stale. Slug + cover endpoints can stay long
// because we purge those exactly by key in bustArticleEdgeCache.
const CACHE_TTL_SECONDS = 60 * 24 * 60 * 60; // 60 days (slug + cover only)
const LIST_CACHE_TTL_SECONDS = 5 * 60;       // 5 minutes
const VALID_AUTHOR_ROLES = new Set(['admin', 'founder', 'investor', 'partner', 'advisor', 'coach']);

/** #9190 — the longest base64 text that can decode to at most MAX_IMAGE_BYTES. */
const MAX_IMAGE_BASE64 = 4 * Math.ceil(MAX_IMAGE_BYTES / 3);

/** #9190 — whether the bytes open with the signature of the declared image type (PNG, JPEG, WebP, GIF). */
function imageBytesAre(bytes: Uint8Array, mime: string): boolean {
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (mime === 'image/gif') return bytes.length >= 6 && (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a');
  return sniffMime(bytes) === mime;
}

function bytesFromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function publicArticleShape(row: any) {
  let tags: string[] = [];
  if (row.tags) {
    try { tags = JSON.parse(row.tags) || []; } catch { tags = []; }
  }
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    subtitle: row.subtitle,
    excerpt: row.excerpt || null,
    seo_title: row.seo_title || null,
    canonical_url: row.canonical_url || null,
    sector: row.sector,
    tags,
    cover_url: row.cover_r2_key ? `/api/articles/cover/${row.id}` : null,
    published_at: row.published_at,
    word_count: row.word_count,
    read_minutes: row.read_minutes,
    views: row.views ?? 0,
    // D1293 — a Super Admin's pick for the featured strip.
    featured: !!row.featured_at,
    author: row.author_name || null,
    author_user_id: row.author_user_id ?? null,
    author_handle: row.author_handle ?? null,
    author_role: row.author_role ?? null,
    author_headline: row.author_headline ?? null,
    author_website: row.author_website ?? null,
    author_bio: row.author_bio ?? null,
    author_twitter: row.author_twitter ?? null,
    author_linkedin: row.author_linkedin ?? null,
    author_photo_url: row.author_photo_url ?? null,
    author_socials: (() => {
      try { return JSON.parse(row.author_socials_json || '{}'); } catch { return {}; }
    })(),
  };
}

function authorArticleShape(row: any) {
  let tags: string[] = [];
  if (row.tags) {
    try { tags = JSON.parse(row.tags) || []; } catch { tags = []; }
  }
  return {
    id: row.id,
    slug: row.slug,
    title: row.title,
    subtitle: row.subtitle,
    excerpt: row.excerpt || null,
    seo_title: row.seo_title || null,
    canonical_url: row.canonical_url || null,
    body_markdown: row.body_markdown,
    sector: row.sector,
    tags,
    status: row.status,
    // D1292 — the author page asks whether the reader wrote it (the self-approval rule).
    author_user_id: row.author_user_id ?? null,
    cover_url: row.cover_r2_key ? `/api/articles/cover/${row.id}` : null,
    submitted_at: row.submitted_at,
    reviewed_at: row.reviewed_at,
    approved_at: row.approved_at,
    published_at: row.published_at,
    rejected_at: row.rejected_at,
    rejection_reason: row.rejection_reason,
    // D1406 (#3892) — when an approved article goes out (D484), and who set
    // that time, by display name: never an email, null when not recorded.
    publish_at: row.publish_at ?? null,
    publish_at_set_by: row.publish_at_set_by_name ?? null,
    word_count: row.word_count,
    read_minutes: row.read_minutes,
    views: row.views ?? 0,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/**
 * D1406 — the author reads' row: the article and, beside it, the display name
 * of whoever set its publish time. Every caller of `authorArticleShape` reads
 * through this, or through `/mine`'s list, which joins the same way.
 */
async function authorRow(env: Env, id: number): Promise<any | null> {
  return env.DB.prepare(
    `SELECT a.*, ps.name AS publish_at_set_by_name
       FROM articles a LEFT JOIN users ps ON ps.id = a.publish_at_set_by
      WHERE a.id = ? LIMIT 1`,
  ).bind(id).first();
}

/** D1406 — an autosave revision is written once the newest one is older than this. */
export const AUTOSAVE_REVISION_MINUTES = 15;
/** D1406 — the author's revision list returns at most this many, newest first. */
export const AUTHOR_REVISIONS_MAX = 50;

async function cacheLookup(c: any): Promise<Response | null> {
  try {
    const cache = (caches as any).default;
    if (!cache) return null;
    const hit = await cache.match(c.req.raw);
    return hit || null;
  } catch { return null; }
}

async function cachePut(c: any, body: any, ttl: number = CACHE_TTL_SECONDS): Promise<Response> {
  const res = new Response(JSON.stringify(body), {
    headers: {
      'content-type': 'application/json',
      'cache-control': `public, max-age=${ttl}, s-maxage=${ttl}`,
    },
  });
  try {
    const cache = (caches as any).default;
    if (cache) await cache.put(c.req.raw, res.clone());
  } catch { /* swallow */ }
  return res;
}

// ---------------------------------------------------------------------------
// PUBLIC
// ---------------------------------------------------------------------------

// D7012 (#7012): each sector carries how many published articles it has, so the public list offers only sectors that
// lead somewhere. The taxonomy itself is static: when the count cannot be read the sectors still answer, without
// `published`, and a reader must treat that as not known, never as none.
articles.get('/sectors', async (c) => {
  const cached = await cacheLookup(c);
  if (cached) return cached;
  try {
    await ensureNewsSchema(c.env);
    const r = await c.env.DB.prepare(
      "SELECT sector, COUNT(*) AS n FROM articles WHERE status = 'published' AND sector IS NOT NULL GROUP BY sector",
    ).all<{ sector: string; n: number }>();
    const counts = new Map((r.results || []).map((x) => [x.sector, Number(x.n)]));
    return cachePut(c, { sectors: SECTORS.map((s) => ({ ...s, published: counts.get(s.key) ?? 0 })) }, LIST_CACHE_TTL_SECONDS);
  } catch (e) {
    console.error('articles: the published counts by sector could not be read', e);
    return c.json({ sectors: SECTORS });
  }
});

articles.get('/', async (c) => {
  await ensureNewsSchema(c.env);
  await ensureAuthorWebsites(c.env);
  const seededCover = await ensureArticleCovers(c.env);
  const cached = seededCover ? null : await cacheLookup(c);
  if (cached) return cached;
  const url = new URL(c.req.url);
  const limit = clampLimit(url.searchParams.get('limit'), 20, 100);
  const offset = parseOffset(url.searchParams.get('offset'));
  const sector = url.searchParams.get('sector');
  const tag = url.searchParams.get('tag');
  const role = url.searchParams.get('role');
  const q = (url.searchParams.get('q') || '').trim().slice(0, 120);
  const featured = url.searchParams.get('featured') === '1';

  const where: string[] = ["a.status = 'published'"];
  const bind: any[] = [];
  if (sector) { where.push('a.sector = ?'); bind.push(sector); }
  if (tag) { where.push("a.tags LIKE ? ESCAPE '\\'"); bind.push(likeNeedle(`"${tag}"`, 1)); }
  if (role && VALID_AUTHOR_ROLES.has(role)) { where.push('u.role = ?'); bind.push(role); }
  if (q) {
    // Lightweight LIKE-based search on title/subtitle. D1 has no FTS by
    // default; this is good enough for the volume we expect on the
    // public feed. likeNeedle escapes the wildcards and caps the pattern at
    // D1's 50-byte LIKE limit (D9167).
    const like = likeNeedle(q, 1);
    where.push('(a.title LIKE ? ESCAPE \'\\\' OR a.subtitle LIKE ? ESCAPE \'\\\')');
    bind.push(like, like);
  }

  // Featured strip (D1293): a Super Admin's picks, `featured_at`, come
  // first, most recently featured first. An author's own "featured" tag no
  // longer counts (D1290 §4, question 4). Falls back to most-recent after
  // the picks so the strip never goes empty.
  const order = featured ? 'CASE WHEN a.featured_at IS NOT NULL THEN 0 ELSE 1 END, a.featured_at DESC, a.published_at DESC'
                          : 'a.published_at DESC';
  const sql = `SELECT a.id, a.slug, a.title, a.subtitle, a.sector, a.tags,
                      a.cover_r2_key, a.published_at, a.word_count, a.read_minutes,
                      a.author_user_id, a.excerpt, a.seo_title, a.canonical_url, a.featured_at,
                      COALESCE(u.display_name, u.name) AS author_name, u.uid AS author_uid, NULL AS author_handle, u.role AS author_role,
                      u.headline AS author_headline,
                      u.socials AS author_socials_json,
                      aw.website_url AS author_website,
                      aw.bio AS author_bio, aw.twitter_url AS author_twitter,
                      aw.linkedin_url AS author_linkedin,
                      CASE WHEN u.headshot_r2_key IS NOT NULL THEN '/api/settings/headshot/' || u.uid ELSE aw.photo_url END AS author_photo_url
                 FROM articles a
                 LEFT JOIN users u ON u.id = a.author_user_id
                 LEFT JOIN author_websites aw ON aw.user_id = a.author_user_id
                WHERE ${where.join(' AND ')}
             ORDER BY ${order}
                LIMIT ? OFFSET ?`;
  bind.push(limit, offset);
  const res = await c.env.DB.prepare(sql).bind(...bind).all<any>();
  const items = (res.results || []).map(publicArticleShape);
  // Total count must honour the same WHERE clause so pagination math
  // matches what the user actually sees on the page.
  const countSql = `SELECT COUNT(*) AS c FROM articles a LEFT JOIN users u ON u.id = a.author_user_id WHERE ${where.join(' AND ')}`;
  const cnt: any = await c.env.DB.prepare(countSql).bind(...bind.slice(0, -2)).first();
  return cachePut(c, { items, total: cnt?.c ?? items.length, limit, offset }, LIST_CACHE_TTL_SECONDS);
});

articles.get('/by-author/:user_id', async (c) => {
  await ensureNewsSchema(c.env);
  await ensureAuthorWebsites(c.env);
  await ensureArticleCovers(c.env);
  const userId = Number(c.req.param('user_id'));
  if (!Number.isInteger(userId) || userId <= 0) return c.json({ error: 'invalid' }, 400);
  const url = new URL(c.req.url);
  const limit = clampLimit(url.searchParams.get('limit'), 20, 100);
  const offset = parseOffset(url.searchParams.get('offset'));
  const res = await c.env.DB.prepare(
    `SELECT a.id, a.slug, a.title, a.subtitle, a.sector, a.tags,
            a.cover_r2_key, a.published_at, a.word_count, a.read_minutes,
            a.author_user_id, a.excerpt, a.seo_title, a.canonical_url,
            COALESCE(u.display_name, u.name) AS author_name, u.uid AS author_uid, NULL AS author_handle, u.role AS author_role,
            u.headline AS author_headline,
            u.socials AS author_socials_json,
            aw.website_url AS author_website,
            aw.bio AS author_bio, aw.twitter_url AS author_twitter,
            aw.linkedin_url AS author_linkedin,
            CASE WHEN u.headshot_r2_key IS NOT NULL THEN '/api/settings/headshot/' || u.uid ELSE aw.photo_url END AS author_photo_url
       FROM articles a
       LEFT JOIN users u ON u.id = a.author_user_id
       LEFT JOIN author_websites aw ON aw.user_id = a.author_user_id
      WHERE a.author_user_id = ? AND a.status = 'published'
      ORDER BY a.published_at DESC
      LIMIT ? OFFSET ?`,
  ).bind(userId, limit, offset).all<any>();
  const items = (res.results || []).map(publicArticleShape);
  return c.json({ items, limit, offset });
});

articles.get('/cover/:id', async (c) => {
  await ensureNewsSchema(c.env);
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'invalid' }, 400);
  const row: any = await c.env.DB.prepare(
    `SELECT cover_r2_key, cover_mime, status, author_user_id FROM articles WHERE id = ? LIMIT 1`,
  ).bind(id).first();
  if (!row || !row.cover_r2_key) return c.json({ error: 'not_found' }, 404);
  // Published covers are public and long-cached. Unpublished covers (draft /
  // submitted / in_review / changes_requested / rejected) are private: only the
  // author or an admin may view them, so the editor preview survives a hard
  // refresh without leaking unpublished art to the public. A same-origin <img>
  // can't send a Bearer header, so this authenticates via the studioos_auth
  // cookie; these responses are never cached.
  let cacheControl = `public, max-age=${CACHE_TTL_SECONDS}, s-maxage=${CACHE_TTL_SECONDS}`;
  if (row.status !== 'published') {
    const user = await getCurrentUser(c).catch(() => null);
    if (!user || (row.author_user_id !== user.id && user.role !== 'admin')) {
      return c.json({ error: 'not_found' }, 404);
    }
    cacheControl = 'private, no-store';
  }
  if (!c.env.FILES) return c.json({ error: 'r2_unavailable' }, 503);
  const obj = await c.env.FILES.get(row.cover_r2_key);
  if (!obj) return c.json({ error: 'not_found' }, 404);
  return new Response(obj.body, {
    headers: {
      'content-type': row.cover_mime || 'application/octet-stream',
      'cache-control': cacheControl,
    },
  });
});

articles.get('/:slug', async (c, next) => {
  const slug = c.req.param('slug');
  // Reserved sub-paths (`/mine`, `/draft/:id`, `/trust/me`, …) have their own
  // handlers, but Hono runs matching handlers in registration order and this
  // catch-all is registered before some of them (e.g. `/mine`). Falling
  // through with next() lets the specific handler run; if there is genuinely
  // no match Hono's notFound() still yields a 404. Returning 404 here instead
  // silently shadowed `GET /articles/mine`, which is why the authoring list
  // always showed "No articles yet".
  if (['mine', 'draft', 'trust', 'cover', 'sectors', 'by-author', 'image'].includes(slug)) {
    return next();
  }
  await ensureNewsSchema(c.env);
  await ensureAuthorWebsites(c.env);
  const seededCover = await ensureArticleCovers(c.env);
  // Task #5 — increment view count for every request, even cache hits.
  // Fire-and-forget using the slug so we don't need to block on a DB read.
  c.executionCtx?.waitUntil?.(
    c.env.DB.prepare("UPDATE articles SET views = views + 1 WHERE slug = ? AND status = 'published'")
      .bind(slug).run().catch(() => {}),
  );
  // D1294 (#3390): the day's count, with no personal data (migration 637).
  // The token is read only to leave an admin, the author and an impersonated
  // session out; nothing of it is stored.
  c.executionCtx?.waitUntil?.(
    selectJwt(c)
      .then((sel) => countDailyView(c.env, slug, sel ? {
        userId: Number(sel.payload.user_id) || null, role: sel.payload.role ?? null, impersonated: !!sel.payload.impersonated_by,
      } : null))
      .catch(() => {}),
  );
  const cached = seededCover ? null : await cacheLookup(c);
  if (cached) return cached;
  const row: any = await c.env.DB.prepare(
    `SELECT a.*, COALESCE(u.display_name, u.name) AS author_name, u.uid AS author_uid, NULL AS author_handle, u.role AS author_role,
            u.headline AS author_headline,
            u.socials AS author_socials_json,
            aw.website_url AS author_website,
            aw.bio AS author_bio, aw.twitter_url AS author_twitter,
            aw.linkedin_url AS author_linkedin,
            CASE WHEN u.headshot_r2_key IS NOT NULL THEN '/api/settings/headshot/' || u.uid ELSE aw.photo_url END AS author_photo_url
       FROM articles a
       LEFT JOIN users u ON u.id = a.author_user_id
       LEFT JOIN author_websites aw ON aw.user_id = a.author_user_id
      WHERE a.slug = ? AND a.status = 'published' LIMIT 1`,
  ).bind(slug).first();
  if (!row) return c.json({ error: 'not_found' }, 404);
  // Re-render from the markdown source on read rather than trusting a stored
  // `body_html`: older rows were rendered before the renderer learned about
  // headings/lists, so their cached HTML leaks raw `##` markup. Markdown is
  // the source of truth; fall back to stored HTML only when markdown is empty.
  const html = row.body_markdown ? renderMarkdown(row.body_markdown) : (row.body_html || '');
  // Best-effort refresh of the stored HTML so non-reader consumers and the
  // fallback path also get the corrected markup. Fire-and-forget — never
  // blocks or fails the read.
  if (html && html !== row.body_html) {
    c.executionCtx?.waitUntil?.(
      c.env.DB.prepare(`UPDATE articles SET body_html = ? WHERE id = ?`)
        .bind(html, row.id).run().catch(() => {}),
    );
  }
  const body = {
    ...publicArticleShape(row),
    body_html: html,
    body_markdown: row.body_markdown,
  };
  return cachePut(c, body);
});

// ---------------------------------------------------------------------------
// AUTHOR (auth required)
// ---------------------------------------------------------------------------

articles.get('/trust/me', async (c) => {
  const user = await requireAuth(c);
  const { score, signals } = await computeAuthorTrust(c.env, user.id);
  return c.json({ score, signals, min_required: TRUST_AUTHOR_MIN });
});

articles.get('/mine', async (c) => {
  const user = await requireAuth(c);
  await ensureNewsSchema(c.env);
  const url = new URL(c.req.url);
  const limit = clampLimit(url.searchParams.get('limit'), 50, 100);
  const offset = parseOffset(url.searchParams.get('offset'));
  const res = await c.env.DB.prepare(
    `SELECT a.*, ps.name AS publish_at_set_by_name
       FROM articles a LEFT JOIN users ps ON ps.id = a.publish_at_set_by
      WHERE a.author_user_id = ?
     ORDER BY a.updated_at DESC LIMIT ? OFFSET ?`,
  ).bind(user.id, limit, offset).all<any>();
  return c.json({ items: (res.results || []).map(authorArticleShape) });
});

articles.get('/draft/:id', async (c) => {
  const user = await requireAuth(c);
  await ensureNewsSchema(c.env);
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id <= 0) return c.json({ error: 'invalid' }, 400);
  const row: any = await authorRow(c.env, id);
  if (!row) return c.json({ error: 'not_found' }, 404);
  if (row.author_user_id !== user.id && user.role !== 'admin') return c.json({ error: 'forbidden' }, 403);
  // D9807 (#9807): who resolved each thread, as a name only, the same key the admin read
  // (`admin_articles.ts`) returns. Null when the thread is open, when it was resolved before
  // migration 636 recorded who, or when that account is gone: not recorded, never a guess.
  // The resolver's user id stays on the admin read.
  // D9808 (#9808): `seen_at` and `seen_by_name` on every row, null where nothing was seen: when
  // a reviewing admin first opened the author's reply in the review drawer, and that admin's name.
  // The name is null with the time kept when that account is gone. The reviewer's id is never
  // returned here.
  const cmts = await c.env.DB.prepare(
    `SELECT c.id, c.author_id, c.body, c.anchor, c.resolved_at, c.created_at,
            c.parent_id, c.edited_at,
            u.name AS author_name, u.role AS author_role,
            CASE WHEN c.resolved_at IS NULL THEN NULL ELSE rb.name END AS resolved_by_name,
            c.seen_at,
            CASE WHEN c.seen_at IS NULL THEN NULL ELSE sb.name END AS seen_by_name
       FROM article_review_comments c
       LEFT JOIN users u ON u.id = c.author_id
       LEFT JOIN users rb ON rb.id = c.resolved_by
       LEFT JOIN users sb ON sb.id = c.seen_by
      WHERE c.article_id = ? ORDER BY c.created_at, c.id`,
  ).bind(id).all<any>();
  return c.json({ article: authorArticleShape(row), comments: cmts.results || [] });
});

// POST /api/articles/:id/comments/:cid/replies  { body }
//
// D1293 (#3389) — the author answers an admin's review comment on their own
// article. Only the article's author may: an admin answers through
// /api/admin/articles/:id/comments with `parent_id`, and any other member is
// refused. The comment must be a thread's first comment on this article,
// written by someone else. The admin who wrote it is told, without the text.
articles.post('/:id/comments/:cid/replies', async (c) => {
  const user = await requireAuth(c);
  await ensureNewsSchema(c.env);
  const id = Number(c.req.param('id'));
  const cid = Number(c.req.param('cid'));
  if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(cid) || cid <= 0) return c.json({ error: 'invalid' }, 400);
  const row: any = await c.env.DB.prepare(
    'SELECT id, slug, title, author_user_id FROM articles WHERE id = ? LIMIT 1',
  ).bind(id).first();
  if (!row) return c.json({ error: 'not_found' }, 404);
  if (Number(row.author_user_id) !== Number(user.id)) {
    return c.json({ error: 'not_your_article', detail: 'Only the article’s author replies here. Nothing was posted.' }, 403);
  }
  const parent: any = await c.env.DB.prepare(
    'SELECT id, author_id FROM article_review_comments WHERE id = ? AND article_id = ? AND parent_id IS NULL',
  ).bind(cid, id).first();
  if (!parent || Number(parent.author_id) === Number(user.id)) {
    return c.json({ error: 'comment_not_found', detail: 'That review comment is not on this article. Nothing was posted.' }, 404);
  }
  const body: any = await c.req.json().catch(() => ({}));
  const text = String(body?.body || '').slice(0, 5000).trim();
  if (!text) return c.json({ error: 'empty', detail: 'Write a reply first. Nothing was posted.' }, 400);
  const ins: any = await c.env.DB.prepare(
    `INSERT INTO article_review_comments (article_id, author_id, body, parent_id) VALUES (?, ?, ?, ?)`,
  ).bind(id, user.id, text, cid).run();
  const replyId = Number(ins?.meta?.last_row_id);
  await notifyCommentReply(c.env, {
    articleId: id, slug: row.slug, title: row.title, commentAuthorId: Number(parent.author_id), commentId: replyId,
  });
  return c.json({ id: replyId, parent_id: cid, ok: true }, 201);
});

articles.post('/draft', async (c) => {
  // Task #9 — authoring is open to any authenticated user. The trust-score
  // gate was removed; the PII linter + weekly submission cap on /submit stay.
  const user = await requireAuth(c);
  await ensureNewsSchema(c.env);
  const body: any = await c.req.json().catch(() => ({}));
  const title = String(body.title || 'Untitled draft').slice(0, 280).trim() || 'Untitled draft';
  const subtitle = body.subtitle ? String(body.subtitle).slice(0, 500) : null;
  const md = String(body.body_markdown || '').slice(0, 200_000);
  let sector: string | null = body.sector ? String(body.sector).slice(0, 64) : null;
  if (sector && !isValidSector(sector)) sector = null;
  const tags = Array.isArray(body.tags)
    ? body.tags.slice(0, 8).map((t: any) => String(t).slice(0, 40))
    : [];
  const excerpt = body.excerpt ? String(body.excerpt).slice(0, 200) : null;
  const seoTitle = body.seo_title ? String(body.seo_title).slice(0, 120) : null;
  const canonicalUrl = body.canonical_url ? String(body.canonical_url).slice(0, 500) : null;
  const wm = wordsAndMinutes(md);
  const baseSlug = slugify(title);
  let slug = baseSlug;
  for (let i = 1; i < 10; i++) {
    const exists: any = await c.env.DB.prepare(`SELECT id FROM articles WHERE slug = ?`).bind(slug).first();
    if (!exists) break;
    slug = `${baseSlug}-${i + 1}`;
  }
  const ins: any = await c.env.DB.prepare(
    `INSERT INTO articles (slug, title, subtitle, body_markdown, sector, tags, status,
                           author_user_id, word_count, read_minutes, excerpt, seo_title, canonical_url)
     VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?)`,
  ).bind(slug, title, subtitle, md, sector, JSON.stringify(tags), user.id, wm.words, wm.minutes, excerpt, seoTitle, canonicalUrl).run();
  const id = Number(ins?.meta?.last_row_id);
  await snapshotRevision(c.env, id, user.id, 'manual');
  const row: any = await authorRow(c.env, id);
  return c.json({ article: authorArticleShape(row) }, 201);
});

/** The article when the member wrote it or is an admin, else null. D1409: `routes/article_assist.ts` gates on it too. */
export async function loadOwned(env: Env, id: number, userId: number, role: string): Promise<any | null> {
  const row: any = await env.DB.prepare(`SELECT * FROM articles WHERE id = ? LIMIT 1`).bind(id).first();
  if (!row) return null;
  if (row.author_user_id !== userId && role !== 'admin') return null;
  return row;
}

/**
 * D1406 (#3892) — the author's revision reads. The author or an admin
 * (`loadOwned`), else 404; a support session is refused 403, as Eadwyn on an
 * article is (`article_assist.ts`), before anything is read. `saved_by_name`
 * is the saver's display name, never an email, and null when that account
 * is gone.
 */
async function revisionGate(c: any): Promise<{ id: number } | { refused: Response }> {
  const user = await requireAuth(c);
  await ensureNewsSchema(c.env);
  if ((await selectJwt(c))?.payload?.impersonated_by) {
    return { refused: refuse(c, 403, { code: 'support_session_refused', message: 'A support session cannot read a member’s article history.' }) };
  }
  const id = Number(c.req.param('id'));
  if (!Number.isSafeInteger(id) || id <= 0) return { refused: c.json({ error: 'not_found_or_forbidden' }, 404) };
  if (!(await loadOwned(c.env, id, Number(user.id), String(user.role)))) return { refused: c.json({ error: 'not_found_or_forbidden' }, 404) };
  return { id };
}

articles.get('/:id/revisions', async (c) => {
  const gate = await revisionGate(c);
  if ('refused' in gate) return gate.refused;
  const res = await c.env.DB.prepare(
    `SELECT r.rev, r.title, r.status_at_save, r.reason, s.name AS saved_by_name, r.created_at
       FROM article_revisions r LEFT JOIN users s ON s.id = r.saved_by
      WHERE r.article_id = ? ORDER BY r.rev DESC LIMIT ?`,
  ).bind(gate.id, AUTHOR_REVISIONS_MAX).all<any>();
  return c.json({ revisions: res.results || [] });
});

articles.get('/:id/revisions/:rev', async (c) => {
  const gate = await revisionGate(c);
  if ('refused' in gate) return gate.refused;
  const rev = Number(c.req.param('rev'));
  if (!Number.isSafeInteger(rev) || rev <= 0) return c.json({ error: 'revision_not_found', detail: 'That revision is not stored for this article.' }, 404);
  const row = await c.env.DB.prepare(
    `SELECT r.rev, r.title, r.subtitle, r.body_markdown, r.status_at_save, r.reason, s.name AS saved_by_name, r.created_at
       FROM article_revisions r LEFT JOIN users s ON s.id = r.saved_by
      WHERE r.article_id = ? AND r.rev = ? LIMIT 1`,
  ).bind(gate.id, rev).first<any>();
  if (!row) return c.json({ error: 'revision_not_found', detail: 'That revision is not stored for this article.' }, 404);
  return c.json({ revision: row });
});

articles.put('/:id', async (c) => {
  const user = await requireAuth(c);
  await ensureNewsSchema(c.env);
  const id = Number(c.req.param('id'));
  const row = await loadOwned(c.env, id, user.id, user.role);
  if (!row) return c.json({ error: 'not_found_or_forbidden' }, 404);
  if (row.status === 'published') return c.json({ error: 'already_published' }, 409);
  if (row.status === 'in_review') return c.json({ error: 'locked_for_review' }, 409);
  const body: any = await c.req.json().catch(() => ({}));
  const patch: Record<string, any> = {};
  if (typeof body.title === 'string') patch.title = body.title.slice(0, 280).trim();
  if (typeof body.subtitle === 'string') patch.subtitle = body.subtitle.slice(0, 500);
  if (typeof body.body_markdown === 'string') patch.body_markdown = body.body_markdown.slice(0, 200_000);
  if (typeof body.excerpt === 'string') patch.excerpt = body.excerpt.slice(0, 200);
  if (typeof body.seo_title === 'string') patch.seo_title = body.seo_title.slice(0, 120);
  if (typeof body.canonical_url === 'string') {
    const cu = body.canonical_url.slice(0, 500);
    patch.canonical_url = /^https?:\/\//i.test(cu) ? cu : null;
  }
  if (typeof body.sector === 'string') {
    const s = body.sector.slice(0, 64);
    patch.sector = isValidSector(s) ? s : null;
  }
  if (Array.isArray(body.tags)) patch.tags = JSON.stringify(body.tags.slice(0, 8).map((t: any) => String(t).slice(0, 40)));
  // Slug override: allowed for non-published drafts; auto-dedupe excluding self.
  if (typeof body.slug === 'string') {
    const proposed = slugify(body.slug.slice(0, 120));
    if (proposed !== row.slug) {
      let finalSlug = proposed;
      for (let i = 1; i < 10; i++) {
        const exists: any = await c.env.DB.prepare(
          `SELECT id FROM articles WHERE slug = ? AND id != ?`,
        ).bind(finalSlug, id).first();
        if (!exists) break;
        finalSlug = `${proposed}-${i + 1}`;
      }
      patch.slug = finalSlug;
    }
  }
  if (Object.keys(patch).length === 0) return c.json({ error: 'no_changes' }, 400);
  // D1292 — a submitted or approved text is the one an admin reads or
  // approved. A field that matches what is stored changes nothing (the
  // editor saves every field, the admin publish chain included), so only a
  // real change counts, and a real change sends the article back to
  // Submitted: an approval, and any publish time on it, was of a text that
  // no longer exists.
  const locked = row.status === 'submitted' || row.status === 'approved';
  if (locked) {
    for (const k of Object.keys(patch)) if ((patch[k] ?? null) === (row[k] ?? null)) delete patch[k];
    if (Object.keys(patch).length === 0) return c.json({ article: authorArticleShape(await authorRow(c.env, id)), returned_to_queue: null });
  }
  if (patch.body_markdown !== undefined) {
    const wm = wordsAndMinutes(patch.body_markdown);
    patch.word_count = wm.words;
    patch.read_minutes = wm.minutes;
  }
  if (row.status === 'changes_requested') patch.status = 'draft';
  if (locked) {
    patch.status = 'submitted';
    if (row.status === 'approved') Object.assign(patch, { approved_at: null, approved_by: null });
    Object.assign(patch, { publish_at: null, publish_at_set_by: null });
  }
  // `patch`'s keys are the literals above. The status guard keeps an edit
  // from landing on an article an admin moved (approved, published) since it
  // was read.
  const sets = Object.keys(patch).map((k) => `${k} = ?`).join(', ');
  const binds = [...Object.values(patch), new Date().toISOString(), id, row.status];
  const res = await c.env.DB.prepare(`UPDATE articles SET ${sets}, updated_at = ? WHERE id = ? AND status = ?`).bind(...binds).run();
  if (!res?.meta?.changes) {
    return c.json({ error: 'status_changed', detail: 'This article moved on while you were editing. Reload it; nothing was saved.' }, 409);
  }
  const updated: any = await authorRow(c.env, id);
  let returned: { from: string; publish_at_cleared: boolean } | null = null;
  // D1406 — an autosave revision: the body changed and the newest revision
  // is more than 15 minutes old (or there is none), so a history keeps the
  // text as it was written without a row per keystroke. Not when this PUT
  // returns an approved text to Submitted: that writes its own revision below.
  const bodyChanged = patch.body_markdown !== undefined && patch.body_markdown !== (row.body_markdown ?? '');
  if (bodyChanged && !(locked && row.status === 'approved')) {
    const recent = await c.env.DB.prepare(
      "SELECT 1 AS ok FROM article_revisions WHERE article_id = ? AND created_at > datetime('now', ?) LIMIT 1",
    ).bind(id, `-${AUTOSAVE_REVISION_MINUTES} minutes`).first().catch(() => null);
    if (!recent) await snapshotRevision(c.env, id, user.id, 'autosave');
  }
  if (locked) {
    returned = { from: row.status, publish_at_cleared: !!row.publish_at };
    // One audit row for the transition: ids and statuses, never the text.
    try {
      await c.env.DB.prepare('INSERT INTO activity_logs (action, details, actor, user_id) VALUES (?, ?, ?, ?)').bind(
        'article.returned_to_submitted',
        JSON.stringify({ article_id: id, from: row.status, to: 'submitted', publish_at_cleared: !!row.publish_at, fields: Object.keys(patch).length }),
        await hashEmail(user.email || ''), user.id,
      ).run();
    } catch (e) {
      console.warn('[articles] returned_to_submitted audit failed', (e as Error).message);
    }
    if (row.status === 'approved') {
      await snapshotRevision(c.env, id, user.id, 'manual');
      await notifyArticle(c.env, 'author_back_to_submitted', {
        articleId: id, slug: updated.slug, title: updated.title, authorUserId: row.author_user_id,
      });
    }
  }
  return c.json({ article: authorArticleShape(updated), returned_to_queue: returned });
});

articles.post('/:id/submit', async (c) => {
  const user = await requireAuth(c);
  await ensureNewsSchema(c.env);
  const id = Number(c.req.param('id'));
  const row = await loadOwned(c.env, id, user.id, user.role);
  if (!row) return c.json({ error: 'not_found_or_forbidden' }, 404);
  if (!['draft', 'changes_requested', 'rejected'].includes(row.status)) {
    return c.json({ error: 'invalid_status', status: row.status }, 409);
  }
  if (!row.title || !String(row.title).trim()) return c.json({ error: 'title_required' }, 400);
  if (!row.body_markdown || String(row.body_markdown).trim().length < 200) {
    return c.json({ error: 'body_too_short', min_chars: 200 }, 400);
  }
  // `article_submission_log.submitted_at` defaults to zone-less datetime('now')
  // ('YYYY-MM-DD HH:MM:SS', UTC). Compare against the SAME space-form string:
  // an ISO-T weekAgo would mis-sort on the boundary day (space 0x20 < 'T'),
  // letting a just-expired row slip back inside the window and loosen the cap.
  const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000)
    .toISOString().replace('T', ' ').slice(0, 19);
  const cnt: any = await c.env.DB.prepare(
    `SELECT COUNT(*) AS c,
            strftime('%Y-%m-%dT%H:%M:%SZ', datetime(MIN(submitted_at), '+7 days')) AS next_available_at
       FROM article_submission_log
      WHERE author_id = ? AND submitted_at >= ?`,
  ).bind(user.id, weekAgo).first();
  if ((cnt?.c ?? 0) >= SUBMISSIONS_PER_WEEK) {
    // `next_available_at` = when the oldest in-window submission ages out, so
    // the editor can show "next slot opens {when}" instead of a bare cap.
    return c.json({
      error: 'rate_limited',
      per_week: SUBMISSIONS_PER_WEEK,
      used: cnt?.c ?? SUBMISSIONS_PER_WEEK,
      next_available_at: cnt?.next_available_at ?? null,
    }, 429);
  }
  const lint = await lintForSend(c.env, String(row.body_markdown), 'public');
  if (!lint.ok) {
    const blocking = lint.findings.filter((f) => f.severity === 'high');
    if (blocking.length > 0) {
      return c.json({ error: 'pii_blocked', findings: blocking }, 422);
    }
  }
  const now = new Date().toISOString();
  await c.env.DB.prepare(
    `UPDATE articles SET status='submitted', submitted_at=?, updated_at=? WHERE id = ?`,
  ).bind(now, now, id).run();
  await c.env.DB.prepare(
    `INSERT INTO article_submission_log (author_id, article_id) VALUES (?, ?)`,
  ).bind(user.id, id).run();
  await snapshotRevision(c.env, id, user.id, 'submit');
  await notifyArticle(c.env, 'author_submitted', { articleId: id, slug: row.slug, title: row.title, authorUserId: user.id });
  await notifyArticle(c.env, 'admin_submitted', { articleId: id, slug: row.slug, title: row.title, authorUserId: user.id });
  const updated: any = await authorRow(c.env, id);
  return c.json({ article: authorArticleShape(updated) });
});

articles.post('/:id/retract', async (c) => {
  const user = await requireAuth(c);
  await ensureNewsSchema(c.env);
  const id = Number(c.req.param('id'));
  const row = await loadOwned(c.env, id, user.id, user.role);
  if (!row) return c.json({ error: 'not_found_or_forbidden' }, 404);
  if (!['submitted', 'changes_requested'].includes(row.status)) {
    return c.json({ error: 'invalid_status', status: row.status }, 409);
  }
  await c.env.DB.prepare(
    `UPDATE articles SET status='draft', updated_at = ? WHERE id = ?`,
  ).bind(new Date().toISOString(), id).run();
  // Notify admins that the in-queue article was pulled so the review
  // queue stays honest. We piggy-back on `admin_submitted` with a
  // retracted-prefix title via the reason field for context.
  await notifyArticle(c.env, 'admin_submitted', {
    articleId: id,
    slug: row.slug,
    title: `[retracted] ${row.title}`,
    authorUserId: user.id,
    reason: 'Author pulled this article back to draft. No further review action needed.',
  });
  return c.json({ ok: true });
});

articles.post('/:id/cover', async (c) => {
  const user = await requireAuth(c);
  await ensureNewsSchema(c.env);
  const id = Number(c.req.param('id'));
  const row = await loadOwned(c.env, id, user.id, user.role);
  if (!row) return c.json({ error: 'not_found_or_forbidden' }, 404);
  if (!c.env.FILES) return c.json({ error: 'r2_unavailable' }, 503);
  const body: any = await c.req.json().catch(() => ({}));
  let mime: string;
  let bytes: Uint8Array;
  if (typeof body.image === 'string') {
    // D1409: the cover from one of this article's own images. The bytes are
    // copied to a cover key, so replacing the cover never deletes a body image.
    if (!isValidArticleImageName(body.image)) return c.json({ error: 'invalid_image' }, 400);
    const source = await c.env.FILES.get(`articles/${id}/${body.image}`);
    if (!source) return c.json({ error: 'image_missing' }, 400);
    bytes = new Uint8Array(await source.arrayBuffer());
    mime = sniffMime(bytes) ?? '';
    if (!COVER_MIME[mime]) return c.json({ error: 'unsupported_mime' }, 400);
  } else {
    const dataUri = String(body.data_uri || '');
    const m = dataUri.match(/^data:([\w/+\-.]+);base64,(.+)$/);
    if (!m) return c.json({ error: 'invalid_data_uri' }, 400);
    mime = m[1].toLowerCase();
    if (!COVER_MIME[mime]) return c.json({ error: 'unsupported_mime' }, 400);
    bytes = bytesFromBase64(m[2]);
  }
  const ext = COVER_MIME[mime];
  if (bytes.byteLength > MAX_COVER_BYTES) return c.json({ error: 'too_large', max: MAX_COVER_BYTES }, 413);
  const uuid = crypto.randomUUID();
  const key = `articles/${id}/cover-${uuid}.${ext}`;
  await c.env.FILES.put(key, bytes, { httpMetadata: { contentType: mime } });
  if (row.cover_r2_key && (row.cover_r2_key.startsWith('articles/') || row.cover_r2_key.startsWith('news/'))) {
    try { await c.env.FILES.delete(row.cover_r2_key); } catch (e) { console.warn('[articles] old cover delete failed', e); }
  }
  forgetArticleStorage(id); // D1411: the author's storage reads this prefix afresh.
  await c.env.DB.prepare(
    `UPDATE articles SET cover_r2_key = ?, cover_mime = ?, updated_at = ? WHERE id = ?`,
  ).bind(key, mime, new Date().toISOString(), id).run();
  return c.json({ ok: true, cover_url: `/api/articles/cover/${id}` });
});

articles.post('/:id/image', async (c) => {
  const user = await requireAuth(c);
  await ensureNewsSchema(c.env);
  const id = Number(c.req.param('id'));
  const row = await loadOwned(c.env, id, user.id, user.role);
  if (!row) return c.json({ error: 'not_found_or_forbidden' }, 404);
  if (!c.env.FILES) return c.json({ error: 'r2_unavailable' }, 503);
  const body: any = await c.req.json().catch(() => ({}));
  const dataUri = String(body.data_uri || '');
  const m = dataUri.match(/^data:([\w/+\-.]+);base64,(.+)$/);
  if (!m) return c.json({ error: 'invalid_data_uri' }, 400);
  const mime = m[1].toLowerCase();
  const ext = IMAGE_MIME[mime];
  if (!ext) return c.json({ error: 'unsupported_mime' }, 400);
  // #9190 — the size is read from the base64 length, before anything is decoded.
  if (m[2].length > MAX_IMAGE_BASE64) return c.json({ error: 'too_large', max: MAX_IMAGE_BYTES }, 413);
  let bytes: Uint8Array;
  try { bytes = bytesFromBase64(m[2]); } catch { return c.json({ error: 'invalid_data_uri' }, 400); }
  if (bytes.byteLength > MAX_IMAGE_BYTES) return c.json({ error: 'too_large', max: MAX_IMAGE_BYTES }, 413);
  // #9190 — the bytes must be the image type they declare.
  if (!imageBytesAre(bytes, mime)) return refuse(c, 400, { code: 'mime_mismatch', message: 'That file is not the image type it says it is. Upload a PNG, JPEG, WebP or GIF.' });
  const uuid = crypto.randomUUID();
  const filename = `img-${uuid}.${ext}`;
  const key = `articles/${id}/${filename}`;
  await c.env.FILES.put(key, bytes, { httpMetadata: { contentType: mime } });
  forgetArticleStorage(id); // D1411
  return c.json({ ok: true, url: `/api/articles/${id}/image/${filename}` });
});

articles.get('/:id/image/:filename', async (c) => {
  await ensureNewsSchema(c.env);
  const id = Number(c.req.param('id'));
  const filename = c.req.param('filename');
  if (!Number.isInteger(id) || id <= 0 || !isValidArticleImageName(filename)) {
    return c.json({ error: 'invalid' }, 400);
  }
  const row: any = await c.env.DB.prepare(
    `SELECT status, author_user_id FROM articles WHERE id = ? LIMIT 1`,
  ).bind(id).first();
  if (!row) return c.json({ error: 'not_found' }, 404);
  // Published images are public. Unpublished images are gated exactly like
  // covers: the author or an admin may view them via the studioos_auth cookie;
  // these responses are never cached.
  let cacheControl = 'public, max-age=86400, s-maxage=86400';
  if (row.status !== 'published') {
    const user = await getCurrentUser(c).catch(() => null);
    if (!user || (row.author_user_id !== user.id && user.role !== 'admin')) {
      return c.json({ error: 'not_found' }, 404);
    }
    cacheControl = 'private, no-store';
  }
  if (!c.env.FILES) return c.json({ error: 'r2_unavailable' }, 503);
  const key = `articles/${id}/${filename}`;
  const obj = await c.env.FILES.get(key);
  if (!obj) return c.json({ error: 'not_found' }, 404);
  // sniff mime from the extension in the filename since the stored key
  // extension matches the image-mime map.
  const ext = filename.split('.').pop()?.toLowerCase() || 'png';
  const mimeMap: Record<string, string> = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  };
  return new Response(obj.body, {
    headers: {
      'content-type': mimeMap[ext] || 'application/octet-stream',
      'cache-control': cacheControl,
    },
  });
});

export default articles;
