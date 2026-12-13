/**
 * D1439 (#3914, Part B of #3705) — record links preview as themselves.
 *
 * A shared `/events/<slug>`, `/articles/<slug>`, `/jobs/<slug>`, `/u/<handle>`,
 * `/startups/<handle>`, `/partners/<slug>`, `/authors/<id>` or
 * `/insights/public/<slug>` used to preview as the home card: the SPA shell is
 * the only HTML those paths have. These prefixes are now in both
 * `run_worker_first` lists, and `index.ts` hands them here before Hono, so the
 * shell never picks up the Worker's nonce CSP or `no-referrer`.
 *
 *   matchSocialPath  exactly one segment after the prefix; the SPA's own
 *                    literal routes (`/events/new`, `/articles/draft`, …) and
 *                    deeper paths are not cards and go out untouched.
 *   resolveCard      one bound read per kind, behind THE PAGE'S OWN public gate.
 *                    Never the route handler: the article read counts a view.
 *   rewriteShell     replaces the shell's generated `og:managed` block (written
 *                    by `scripts/prerender-og.mjs`) with the record's tags.
 *                    Everything else in the shell — every script and link tag —
 *                    is byte-identical, so the SPA boots as before.
 *
 * A missing record and a private one give the same bytes: the section's card,
 * with `x-robots-tag: noindex`. A card never confirms that a record exists. On
 * any error, or after 1.5 s, the shell goes out untouched.
 *
 * What a card never carries: an event's price, capacity, seats or join link; a
 * job's pay band; anything of a person but name and headline; a startup's
 * traction or amounts. Every value is escaped.
 */
import type { Env } from '../types';
import { authorSlugs, publicPartnerCard, publicPersonCard, publicStartupCard } from '../routes/public';
import { eventSocialCard } from '../../../frontend/src/lib/eventSocialCard.js';
import {
  SITE_NAME, SITE_URL, ogEntryFor, ogImageKeys, ogImageUrl, ogTagsFor,
} from '../../../frontend/src/lib/ogRegistry.js';
import { articleLd, eventLd, withStructuredData } from '../../../frontend/src/lib/structuredData.js';

export type CardKind = 'event' | 'article' | 'insight' | 'job' | 'person' | 'startup' | 'partner' | 'author' | 'handle';
export interface SocialMatch { kind: CardKind; key: string; path: string }

export interface CardTags {
  title: string;
  description: string;
  url: string;
  image: string;
  /** False when `image` is the record's own picture, whose size and type are unknown. */
  imageIsCard: boolean;
  imageAlt: string;
  type: 'website' | 'article' | 'profile';
  /** D7004 (#7004): the record's JSON-LD (`Article`, or `Event` when its facts are recorded); none when absent. */
  jsonLd?: object[];
}

/** The run_worker_first globs this module answers, in `wrangler.toml` order. */
export const SOCIAL_CARD_GLOBS = [
  '/events/*', '/articles/*', '/jobs/*', '/u/*', '/startups/*', '/partners/*', '/authors/*', '/insights/public/*', '/@*',
] as const;

/**
 * Part D (#3916): the token share links — bearer URLs that open a private page
 * with no sign-in. Every one previews as the same static `private` card, with
 * no record read and no D1 call: the token is never looked up, so a card can
 * never confirm that it is live, and it never appears in a tag. `/verify/*`
 * (certificate verification) is not here: it keeps the home card (#3705 B).
 */
export const PRIVATE_LINK_GLOBS = ['/esign/*', '/deck/share/*', '/share/*', '/invite/*', '/join/*'] as const;

const PREFIXES: ReadonlyArray<[string, CardKind]> = [
  ['/insights/public/', 'insight'],
  ['/events/', 'event'],
  ['/articles/', 'article'],
  ['/jobs/', 'job'],
  ['/u/', 'person'],
  ['/startups/', 'startup'],
  ['/partners/', 'partner'],
  ['/authors/', 'author'],
  // D4289 P2 (#4291): `axal.vc/@handle` and `/@handle/<channel>`, matched by `matchHandlePath`.
];

/** The SPA's literal one-segment routes under these prefixes (App.jsx): pages, not records. */
export const RESERVED: Readonly<Partial<Record<CardKind, readonly string[]>>> = {
  event: ['new'],
  job: ['new'],
  article: ['draft', 'mine', 'edit'],
  partner: ['onboard', 'portal'],
};

/**
 * The section each kind falls back to: the card a miss, a private record and
 * an error-free fallback all share. `null` is the Axal default card.
 */
const SECTION_PATH: Record<CardKind, string | null> = {
  event: '/events', article: '/articles', insight: '/articles', job: '/jobs', author: '/authors',
  person: null, startup: null, partner: null, handle: null,
};

/**
 * The family card each kind shows when the record has no picture of its own.
 * The first key the registry knows wins: #3913 (#3705) adds `event`, `authors`
 * and `profile`; a missing one falls through to the section's card.
 */
const FAMILY_KEYS: Record<CardKind, readonly string[]> = {
  event: ['event', 'content'],
  article: ['articles', 'content'],
  insight: ['articles', 'content'],
  job: ['jobs', 'content'],
  author: ['authors', 'content'],
  person: ['profile', 'default'],
  startup: ['profile', 'default'],
  partner: ['profile', 'default'],
  handle: ['profile', 'default'],
};

/** The shell's own headers (`frontend/public/_headers`, `/*`). `_headers` is not applied to a Worker response, so they are set here from one place. Never the Worker's CSP. */
export const SHELL_HEADERS: Readonly<Record<string, string>> = {
  'strict-transport-security': 'max-age=63072000; includeSubDomains; preload',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'geolocation=(), camera=(self), microphone=(self), payment=(), usb=(), bluetooth=(), accelerometer=(), gyroscope=(), magnetometer=(), midi=(), serial=(), hid=(), interest-cohort=()',
  // #9207: the shell's resource policy, as in _headers.
  'cross-origin-resource-policy': 'same-site',
  // D9166 (#9166), enforced since D9166-p2: the shell's hash-based policy, the same value as the second `/*` rule in _headers (test 11 pins it).
  'content-security-policy': "default-src 'self'; script-src 'self' 'sha256-dBGj+e/NaqsfFw4c8qA301HtqGJSSCd8v/S3nhmD2pc=' 'sha256-/PTziFTk6Dt/0Fcgs6yNpF4ys5xIJeohGtBpNJF7d9Y=' 'sha256-+pU4C5szN74PxrhEyWpPn1Apyx2qt+UWn8MBdhJmvNo=' 'sha256-DdjksPuk5lQ2eFx0WeQMDJvIaEXcvO609doQlj1FcOU=' 'unsafe-hashes' 'sha256-MhtPZXr7+LpJUY5qtMutB+qWfQtMaPccfe7QXtCcEYc=' https://js.stripe.com https://challenges.cloudflare.com https://accounts.google.com https://apis.google.com https://www.google.com https://www.gstatic.com https://connect.facebook.net https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https:; media-src 'self' blob: https:; connect-src 'self' https://axal.vc https://app.axal.vc https://www.axal.vc wss://axal.vc wss://app.axal.vc https://api.stripe.com https://*.cloudflareaccess.com https://accounts.google.com https://www.facebook.com https://cloudflareinsights.com; frame-src 'self' blob: https://js.stripe.com https://hooks.stripe.com https://*.stripe.network https://challenges.cloudflare.com https://accounts.google.com https://docs.google.com https://www.google.com https://www.facebook.com https://calendly.com https://www.youtube-nocookie.com https://player.vimeo.com https://iframe.videodelivery.net https://*.cloudflarestream.com; worker-src 'self' blob:; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
};

export const CARD_DEADLINE_MS = 1500;
const TITLE_MAX = 70;
const DESCRIPTION_MAX = 200;

/** `/@jane` or `/@jane/yt` (a trailing slash allowed): the handle card; the key is `jane` or `jane/yt`. */
export function matchHandlePath(pathname: string): SocialMatch | null {
  const m = /^\/@([A-Za-z0-9_]{3,24})(?:\/([A-Za-z0-9_]{1,24}))?\/?$/.exec(pathname);
  if (!m) return null;
  const handle = m[1].toLowerCase();
  const channel = m[2] ? m[2].toLowerCase() : null;
  return { kind: 'handle', key: channel ? `${handle}/${channel}` : handle, path: `/@${handle}${channel ? `/${channel}` : ''}` };
}

/** Which card a pathname asks for, or null when it is not a record path. */
export function matchSocialPath(pathname: string): SocialMatch | null {
  if (pathname.startsWith('/@')) return matchHandlePath(pathname);
  for (const [prefix, kind] of PREFIXES) {
    if (!pathname.startsWith(prefix)) continue;
    let rest = pathname.slice(prefix.length);
    if (rest.endsWith('/')) rest = rest.slice(0, -1);
    if (!rest) return null;
    let key: string;
    try { key = decodeURIComponent(rest); } catch { return null; }
    // A deeper path (`/events/12/manage`), or an encoded slash, is not a record.
    if (!key || key.length > 160 || /[\u0000-\u001f/]/.test(key)) return null;
    if (RESERVED[kind]?.includes(key.toLowerCase())) return null;
    return { kind, key, path: `${prefix}${rest}` };
  }
  return null;
}

/** True for a token share link: one of the private prefixes with something after it. */
export function matchPrivatePath(pathname: string): boolean {
  for (const glob of PRIVATE_LINK_GLOBS) {
    const prefix = glob.slice(0, -1);
    if (pathname.startsWith(prefix) && pathname.slice(prefix.length).replace(/\/+$/, '') !== '') return true;
  }
  return false;
}

/** SC8: the one card every token link shows. Nothing in it comes from the URL. */
export function privateTags(): CardTags {
  return {
    title: 'Sign in to view',
    description: 'This link opens a private page on Axal VC.',
    url: SITE_URL,
    image: ogImageUrl('private'),
    imageIsCard: true,
    imageAlt: 'Sign in to view',
    type: 'website',
  };
}

const clip = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`);
/** Collapsed to one line and trimmed; what a card title is judged by (`routes/sitemap.ts` reuses it). */
export const oneLine = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim();
const https = (v: unknown) => (typeof v === 'string' && /^https:\/\/[^\s"'<>]+$/i.test(v.trim()) ? v.trim() : null);

function familyImage(kind: CardKind): string {
  const known = new Set(ogImageKeys());
  const key = FAMILY_KEYS[kind].find((k) => known.has(k)) || 'default';
  return ogImageUrl(key);
}

function recordTags(m: SocialMatch, r: { title: string; description: string; image?: string | null; type: CardTags['type'] }): CardTags {
  const name = clip(oneLine(r.title), TITLE_MAX - SITE_NAME.length - 3);
  const own = r.image ? https(r.image) : null;
  return {
    title: `${name} — ${SITE_NAME}`,
    description: clip(oneLine(r.description), DESCRIPTION_MAX),
    url: `${SITE_URL}${m.path}`,
    image: own || familyImage(m.kind),
    imageIsCard: !own,
    imageAlt: name,
    type: r.type,
  };
}

/** The card a miss, a private record and a non-public one all share. */
export function sectionTags(kind: CardKind): CardTags {
  const path = SECTION_PATH[kind];
  const t = path ? ogTagsFor(path) : ogTagsFor('/', { title: SITE_NAME });
  return {
    title: t.title,
    description: path ? t.description : (ogEntryFor('/')?.description || ''),
    url: path ? t.url : SITE_URL,
    image: path ? t.image : ogImageUrl('default'),
    imageIsCard: true,
    imageAlt: t.imageAlt,
    type: 'website',
  };
}

/** The record's card, or null when it is missing or not public. Bound reads only. */
export async function resolveCard(env: Env, m: SocialMatch): Promise<CardTags | null> {
  const db = env.DB;
  switch (m.kind) {
    case 'event': {
      // events_public.ts GET /events/:slug — owner question C (a): an unlisted event is carded.
      const r = await db.prepare(
        `SELECT title, summary, starts_at, ends_at, timezone, location_kind, location_text, cover_url FROM events
          WHERE slug = ? AND status = 'published'
            AND ((visibility = 'public' AND admin_published = 1) OR visibility = 'unlisted')`,
      ).bind(m.key).first<any>();
      if (!r?.title) return null;
      // D7004: never the join link (`location_url`) or the price; `eventLd` is null without a date and a place or online format.
      const ld = eventLd({ ...r, path: m.path });
      return { ...eventSocialCard(r), url: `${SITE_URL}${m.path}`, ...(ld ? { jsonLd: [ld] } : {}) };
    }
    case 'article': {
      // articles.ts GET /:slug's gate, without its view count.
      const r = await db.prepare(
        `SELECT a.id, a.title, a.subtitle, a.excerpt, a.read_minutes, a.cover_r2_key, a.published_at, a.updated_at,
                COALESCE(u.display_name, u.name) AS author_name
           FROM articles a LEFT JOIN users u ON u.id = a.author_user_id
          WHERE a.slug = ? AND a.status = 'published' LIMIT 1`,
      ).bind(m.key).first<any>();
      if (!r?.title) return null;
      const by = [oneLine(r.author_name) ? `By ${oneLine(r.author_name)}` : '', Number(r.read_minutes) > 0 ? `${Number(r.read_minutes)} min read` : ''].filter(Boolean).join(' · ');
      const lede = oneLine(r.excerpt) || oneLine(r.subtitle);
      const image = r.cover_r2_key ? `${SITE_URL}/api/articles/cover/${Number(r.id)}` : null;
      const ld = articleLd({ ...r, image, path: m.path });
      return {
        ...recordTags(m, { title: r.title, description: [lede, by].filter(Boolean).join(' — '), image, type: 'article' }),
        ...(ld ? { jsonLd: [ld] } : {}),
      };
    }
    case 'insight': {
      // market_intel_public.ts GET /publications/:slug's gate.
      if (!/^[a-z0-9-]{1,80}$/i.test(m.key)) return null;
      const r = await db.prepare(
        "SELECT title, subtitle, summary_text FROM admin_publications WHERE slug = ? AND status = 'published' LIMIT 1",
      ).bind(m.key).first<any>();
      if (!r?.title) return null;
      return recordTags(m, { title: r.title, description: oneLine(r.subtitle) || oneLine(r.summary_text), type: 'article' });
    }
    case 'job': {
      // jobs_public.ts GET /jobs/:slug's gate. Never the pay band.
      const r = await db.prepare(
        `SELECT j.title, j.location_text, j.remote, p.name AS project_name
           FROM job_postings j LEFT JOIN projects p ON p.id = j.project_id
          WHERE j.slug = ? AND j.status = 'published' AND j.admin_published = 1`,
      ).bind(m.key).first<any>();
      if (!r?.title) return null;
      const where = [oneLine(r.location_text), Number(r.remote) === 1 ? 'Remote' : ''].filter(Boolean).join(' · ');
      return recordTags(m, { title: r.title, description: [oneLine(r.project_name), where].filter(Boolean).join(' · '), type: 'website' });
    }
    case 'person': {
      // public.ts publicPersonCard, anonymous: Members-only and Hidden are not found. Name and headline only.
      const out = await publicPersonCard(env, m.key.toLowerCase(), null);
      const name = out.status === 200 ? oneLine((out.body as any).name) : '';
      if (!name) return null;
      return recordTags(m, { title: name, description: oneLine((out.body as any).headline), type: 'profile' });
    }
    case 'startup': {
      // public.ts publicStartupCard, anonymous. Name, stage, one line of description.
      const out = await publicStartupCard(env, m.key.toLowerCase(), null);
      const b: any = out.status === 200 ? out.body : null;
      if (!b?.name) return null;
      const line = oneLine(b.description).split(/(?<=[.!?])\s/)[0] || '';
      return recordTags(m, { title: b.name, description: [oneLine(b.stage), line].filter(Boolean).join(' · '), type: 'website' });
    }
    case 'partner': {
      // D8958 (#8958): public.ts publicPartnerCard, anonymous — the directory's gate, and Members only:
      // a link card is read signed out, so it carries the partner's display name and nothing of the profile.
      const out = await publicPartnerCard(env, m.key.toLowerCase(), null);
      const name = out.status === 200 ? oneLine((out.body as any).name) : '';
      if (!name) return null;
      return recordTags(m, { title: name, description: "Members only: sign in to Axal VC to see this partner's profile.", type: 'website' });
    }
    case 'handle': {
      // D4289 P2 (#4291): an active influencer's page only; the disclosure rides in the description (FTC 16 CFR 255).
      const [handle] = m.key.split('/');
      const r = await db.prepare(
        `SELECT COALESCE(u.display_name, u.name) AS name, i.page_line FROM influencers i JOIN users u ON u.id = i.user_id
          WHERE i.handle = ? AND i.status = 'active' LIMIT 1`,
      ).bind(handle).first<any>();
      const name = oneLine(r?.name);
      if (!name) return null;
      const line = oneLine(r.page_line);
      return recordTags(m, {
        title: `${name} invites you to Axal VC`,
        description: [line, `${name} earns a commission when you subscribe.`].filter(Boolean).join(' '),
        type: 'profile',
      });
    }
    case 'author': {
      // public.ts GET /authors/:userId's gate: an active user with a published article, by id or slug.
      const key = m.key.trim().toLowerCase();
      let id = /^\d+$/.test(key) ? Number(key) : 0;
      if (!id) {
        if (!/^[a-z0-9-]{1,120}$/.test(key)) return null;
        const res = await db.prepare(
          `SELECT DISTINCT u.id, u.name, u.display_name
             FROM users u JOIN articles a ON a.author_user_id = u.id
            WHERE a.status = 'published' AND u.is_active = 1`,
        ).all<{ id: number; name: string | null; display_name: string | null }>();
        for (const [uid, slug] of authorSlugs(res.results || [])) if (slug === key) { id = uid; break; }
      }
      if (!Number.isSafeInteger(id) || id <= 0) return null;
      const r = await db.prepare(
        `SELECT COALESCE(u.display_name, u.name) AS name, u.headline FROM users u
          WHERE u.id = ? AND u.is_active = 1
            AND EXISTS (SELECT 1 FROM articles a WHERE a.author_user_id = u.id AND a.status = 'published') LIMIT 1`,
      ).bind(id).first<any>();
      if (!oneLine(r?.name)) return null;
      return recordTags(m, { title: r.name, description: oneLine(r.headline) || `Articles by ${oneLine(r.name)} on Axal VC.`, type: 'profile' });
    }
  }
  return null;
}

export function escapeAttr(s: string): string {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** The managed block, as `prerender-og.mjs` writes it, for these tags. */
export function cardBlock(t: CardTags): string {
  const e = escapeAttr;
  const lines = [
    `<title>${e(t.title)}</title>`,
    `<meta name="description" content="${e(t.description)}" />`,
    `<link rel="canonical" href="${e(t.url)}" />`,
    '',
    `<meta property="og:type" content="${e(t.type)}" />`,
    `<meta property="og:site_name" content="${e(SITE_NAME)}" />`,
    `<meta property="og:title" content="${e(t.title)}" />`,
    `<meta property="og:description" content="${e(t.description)}" />`,
    `<meta property="og:url" content="${e(t.url)}" />`,
    `<meta property="og:image" content="${e(t.image)}" />`,
    `<meta property="og:image:secure_url" content="${e(t.image)}" />`,
    ...(t.imageIsCard ? [
      '<meta property="og:image:type" content="image/png" />',
      '<meta property="og:image:width" content="1200" />',
      '<meta property="og:image:height" content="630" />',
    ] : []),
    `<meta property="og:image:alt" content="${e(t.imageAlt)}" />`,
    '',
    '<meta name="twitter:card" content="summary_large_image" />',
    `<meta name="twitter:title" content="${e(t.title)}" />`,
    `<meta name="twitter:description" content="${e(t.description)}" />`,
    `<meta name="twitter:image" content="${e(t.image)}" />`,
    `<meta name="twitter:image:alt" content="${e(t.imageAlt)}" />`,
  ];
  return `  <!-- BEGIN og:managed — D1439 record card, written by the Worker. -->
${lines.map((l) => (l ? `  ${l}` : '')).join('\n')}
  <!-- END og:managed -->`;
}

const MANAGED = /[ \t]*<!-- BEGIN og:managed[\s\S]*?<!-- END og:managed -->/;

/**
 * The shell with its managed block replaced, or null when it has none to replace. D7004: the shell's own
 * structured data (the home's `Organization`) is removed, and the record's JSON-LD, if any, written in its place.
 */
export function rewriteShell(html: string, tags: CardTags): string | null {
  if (!MANAGED.test(html)) return null;
  return withStructuredData(html.replace(MANAGED, () => cardBlock(tags)), tags.jsonLd || []);
}

function withShellHeaders(from: Headers, extra: Record<string, string> = {}): Headers {
  const h = new Headers(from);
  for (const k of ['content-length', 'etag', 'content-security-policy', 'content-security-policy-report-only']) h.delete(k);
  for (const [k, v] of Object.entries({ ...SHELL_HEADERS, ...extra })) h.set(k, v);
  return h;
}

class Deadline extends Error {}

/**
 * The response for a record path or a token share link, or null when there is
 * no ASSETS binding (the caller goes on as before). Never throws.
 */
export async function serveSocialCard(request: Request, env: Env): Promise<Response | null> {
  const pathname = new URL(request.url).pathname;
  const isPrivate = matchPrivatePath(pathname);
  const match = isPrivate ? null : matchSocialPath(pathname);
  // A `/@…` path no handle can have (`/@ab`, `/@jane-doe`, `/@kim/yt/x`) is still the handle page's address, and
  // the SPA's HandlePage answers it. Passed to ASSETS as it came, the asset layer answers 307 to its own encoding
  // (`/%40jane-doe`), and on Cloudflare's edge a browser navigation to that answers 307 to itself until the browser
  // gives up (ERR_TOO_MANY_REDIRECTS, seen live on 2026-12-09). It gets the handle section's card instead, the same
  // bytes an unknown well-formed handle gets, with no D1 call.
  const malformedHandle = !match && !isPrivate && pathname.startsWith('/@');
  const method = request.method.toUpperCase();
  if (!env.ASSETS) return null;
  if ((!match && !isPrivate && !malformedHandle) || (method !== 'GET' && method !== 'HEAD')) {
    const res = await env.ASSETS.fetch(request);
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers: withShellHeaders(res.headers) });
  }
  // The shell, unconditionally: a 304 has no body to rewrite. A malformed handle reads it at `/`, which the asset
  // layer never answers with a redirect.
  const shellReq = new Request(malformedHandle ? new URL('/', request.url).toString() : request.url, { method: 'GET', headers: { accept: 'text/html' } });
  const shell = await env.ASSETS.fetch(shellReq);
  const type = shell.headers.get('content-type') || '';
  if (shell.status !== 200 || !/text\/html/i.test(type)) {
    return new Response(method === 'HEAD' ? null : shell.body, { status: shell.status, statusText: shell.statusText, headers: withShellHeaders(shell.headers) });
  }
  const html = await shell.text();
  const untouched = () => new Response(method === 'HEAD' ? null : html, { status: 200, headers: withShellHeaders(shell.headers) });
  if (malformedHandle) {
    const body = rewriteShell(html, sectionTags('handle'));
    if (body == null) return untouched();
    const headers = withShellHeaders(shell.headers, { 'x-robots-tag': 'noindex' });
    headers.set('content-type', 'text/html; charset=utf-8');
    return new Response(method === 'HEAD' ? null : body, { status: 200, headers });
  }
  if (isPrivate || !match) {
    // Part D: the static card, before any D1 is touched.
    const body = rewriteShell(html, privateTags());
    if (body == null) return untouched();
    const headers = withShellHeaders(shell.headers, { 'x-robots-tag': 'noindex' });
    headers.set('content-type', 'text/html; charset=utf-8');
    return new Response(method === 'HEAD' ? null : body, { status: 200, headers });
  }
  if (!env.DB) return untouched();

  let timer: ReturnType<typeof setTimeout> | undefined;
  let card: CardTags | null;
  try {
    card = await Promise.race([
      resolveCard(env, match),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Deadline()), CARD_DEADLINE_MS); }),
    ]);
  } catch (e) {
    console.warn('[social-cards] shell untouched', match.kind, e instanceof Deadline ? 'deadline' : (e as Error)?.name || 'error');
    return untouched();
  } finally {
    if (timer) clearTimeout(timer);
  }
  const body = rewriteShell(html, card || sectionTags(match.kind));
  if (body == null) return untouched();
  const headers = withShellHeaders(shell.headers, card ? {} : { 'x-robots-tag': 'noindex' });
  headers.set('content-type', 'text/html; charset=utf-8');
  return new Response(method === 'HEAD' ? null : body, { status: 200, headers });
}
