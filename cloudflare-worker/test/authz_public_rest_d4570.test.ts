// #4570 slice 27 — the rest of the public surface: calendar exports, influencer handle pages, public photos, the
// startup and member cards, the status and trust pages, the public writes, the token links of the newsletter, the
// subprocessor notices and a venture's sign-up address, the article, news and event media, the published insights,
// and the aliases and catch-alls that forward or answer for a retired path. On the Worker's own routers and the full
// migrated schema; every person and record is synthetic. Run:
//   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
//     --test cloudflare-worker/test/authz_public_rest_d4570.test.ts
//
// What it pins, route by route, is in D4570-p27. In short:
//   * a public read answers the same to no session and to any signed-in role, shows only what is published, and no
//     private field; an optional session adds only what the viewer may see of their own (a Hidden profile to its owner);
//   * a public write stores what was sent and nothing read back from another record, takes no owner id from the body,
//     and answers no record it did not write;
//   * a token reaches only its own record, once, and an expired or unknown token changes nothing;
//   * unpublished media are the unknown id's 404 to the public and to other members, and served (uncached) to the
//     author or host and an admin;
//   * an alias answers exactly what its gated target answers, to every caller; a catch-all answers its fixed refusal.
// Timestamps are fixed instants (D5614), except where a route's own window is relative to the real day: the status
// page's 90 days and the demo form's five minutes are seeded relative to SQLite's clock, never JavaScript's.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import eventsPublicRoutes from '../src/routes/events_public.ts';
import jobsPublicRoutes from '../src/routes/jobs_public.ts';
import circlesPublicRoutes from '../src/routes/circles_public.ts';
import publicRoutes from '../src/routes/public.ts';
import trustPublic from '../src/routes/trust_public.ts';
import teamPublic from '../src/routes/team_public.ts';
import networkPublic from '../src/routes/network_public.ts';
import publicHandle from '../src/routes/public_handle.ts';
import marketIntelPublic from '../src/routes/market_intel_public.ts';
import newsletterRoutes from '../src/routes/newsletter.ts';
import lovableSignups from '../src/routes/lovable_signups.ts';
import metricsRoutes from '../src/routes/metrics.ts';
import progressRoutes from '../src/routes/progress.ts';
import watchlistRoutes from '../src/routes/watchlist.ts';
import newsRoutes from '../src/routes/news.ts';
import articlesRoutes from '../src/routes/articles.ts';
import eventsRoutes from '../src/routes/events.ts';
import { confirmTokenHash } from '../src/services/newsletter.ts';
import { sha256Hex } from '../src/services/lovable/signups.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const SECRET = ['d4570', 'public', 'rest', 'fixture', 'only', 'key', 'padding'].join('-'); // A fixture key; never a service credential.
const THIS_TEST = 'cloudflare-worker/test/authz_public_rest_d4570.test.ts';

const ANON = null;
const FOUNDER = 1;   // founds venture 20; hosts the events; writes the articles
const OTHER = 2;     // founds venture 21: another venture's founder
const INVESTOR = 3;
const PARTNER = 4;   // an Operating Partner
const ADMIN = 5;
const SUPER = 6;     // the Super Admin
const HIDDEN = 7;    // a founder of venture 20 whose profile is Hidden
const MEMBERS = 8;   // a member whose profile is Members only
const INFLUENCER = 9;
const SIGNED_IN = [FOUNDER, OTHER, INVESTOR, PARTNER, ADMIN, SUPER, HIDDEN, MEMBERS, INFLUENCER];
const EVERYONE = [ANON, ...SIGNED_IN];

// What may be public carries "Wombat"; every row or field the public must never see carries "Numbat".
const PRIVATE = ['Numbat', 'numbat', 'NUMBAT', '@account.test'];
const leaked = (text: string) => PRIVATE.filter((l) => text.includes(l));

const AT = '2026-11-20T12:00:00.000Z';
const AHEAD = '2099-06-01T15:00:00.000Z';
const AHEAD_END = '2099-06-01T17:00:00.000Z';
const LAPSED = '2020-01-01T00:00:00.000Z';
const COVER = 'cover-0a1b2c3d-1111-4222-8333-444455556666.png';
const DRAWN = (n: number) => `cover-0a1b2c3d-1111-4222-8333-44445555${String(n).padStart(4, '0')}.png`;

// The routes this slice reviews, as the ledger keys them, and the state each is recorded with.
const ROUTES: Record<string, Record<string, 'verified' | 'public_by_design'>> = {
  public: {
    'GET /api/public/events.ics': 'public_by_design',
    'GET /api/public/events/:slug/ics': 'public_by_design',
    'GET /api/public/handle/:handle': 'public_by_design',
    'GET /api/public/handle/:handle/:channel': 'public_by_design',
    'GET /api/public/network/:id/photo': 'public_by_design',
    'GET /api/public/team/:slug/photo': 'public_by_design',
    'GET /api/public/startup/:handle': 'verified',
    'GET /api/public/u/:handle': 'verified',
    'GET /api/public/status': 'public_by_design',
    'GET /api/public/trust': 'public_by_design',
    'GET /api/public/trust/changes': 'public_by_design',
    'GET /api/public/trust/matrix': 'public_by_design',
    'GET /api/public/trust/subprocessors/confirm': 'verified',
    'POST /api/public/trust/subprocessors/confirm': 'verified',
    'POST /api/public/trust/subprocessors/subscribe': 'public_by_design',
    'POST /api/public/analytics/pageview': 'public_by_design',
    'POST /api/public/demo-request': 'public_by_design',
    'POST /api/public/status/incidents/:id/updates': 'verified',
  },
  articles: {
    'GET /api/articles/:id/image/:filename': 'verified',
    'GET /api/articles/cover/:id': 'verified',
  },
  news: { 'GET /api/news/cover/:id': 'verified' },
  events: { 'GET /api/events/:id/cover/:filename': 'verified' },
  'market-intel-public': {
    'GET /api/market-intel-public/publications': 'public_by_design',
    'GET /api/market-intel-public/publications/:slug': 'public_by_design',
  },
  newsletter: {
    'GET /api/newsletter/confirm': 'verified',
    'POST /api/newsletter/confirm': 'verified',
  },
  validate: { 'POST /api/validate/lovable-signups/:token': 'verified' },
  metrics: {
    'DELETE /api/metrics/snapshot/:id': 'verified',
    'GET /api/metrics/:projectId': 'verified',
    'GET /api/metrics/:projectId/series': 'verified',
    'GET /api/metrics/:projectId/summary': 'verified',
    'POST /api/metrics/:projectId': 'verified',
    'POST /api/metrics/:projectId/import-stripe': 'verified',
    'PUT /api/metrics/snapshot/:id': 'verified',
  },
  digest: { 'GET /api/digest': 'verified' },
  messages: { 'ALL /api/messages': 'public_by_design', 'ALL /api/messages/*': 'public_by_design' },
};

const pending: Promise<unknown>[] = [];
const ctx: any = { waitUntil(p: Promise<unknown>) { pending.push(p); }, passThroughOnException() {} };
// The Worker's mounts (index.ts and the route registry), in its order.
const app = new Hono<any>();
app.route('/api/public/handle', publicHandle);
app.route('/api/public', eventsPublicRoutes);
app.route('/api/public', jobsPublicRoutes);
app.route('/api/public', circlesPublicRoutes);
app.route('/api/public', publicRoutes);
app.route('/api/public', trustPublic);
app.route('/api/public', teamPublic);
app.route('/api/public', networkPublic);
app.route('/api/market-intel-public', marketIntelPublic);
app.route('/api/news', newsRoutes);
app.route('/api/articles', articlesRoutes);
app.route('/api/events', eventsRoutes);
app.route('/api/progress', progressRoutes);
app.route('/api/validate/lovable-signups', lovableSignups);
app.route('/api/metrics', metricsRoutes);
// The retired messages paths are two lines of index.ts, which cannot be imported here; the suite runs them from its own
// source text, so a change there changes what is tested.
const INDEX = readFileSync('cloudflare-worker/src/index.ts', 'utf8');
const RETIRED_LINE = INDEX.split('\n').find((l) => l.startsWith('const messagesRetired = ')) || '';
const messagesRetired = new Function('return ' + RETIRED_LINE.replace(/^const messagesRetired = \(c: any\) => /, '(c) => ').replace(/;$/, ''))();
for (const path of ['/api/messages', '/api/messages/*']) {
  if (INDEX.includes(`app.all('${path}', messagesRetired);`)) app.all(path, messagesRetired);
}
app.route('/api', watchlistRoutes);
app.route('/api', newsletterRoutes);
app.onError((err: any, c) => {
  if (err instanceof Response) return err;
  const mapped = AUTH_ERROR_STATUSES[String(err?.message ?? '')] ?? (Number(err?.status) || 0);
  return mapped ? c.json({ detail: err.message }, mapped) : c.json({ detail: 'Internal server error', why: String(err?.message) }, 500);
});

let realFetch: typeof fetch;
const outbound: string[] = [];
const sessions: Record<number, string> = {};
const jwt = (claims: Record<string, unknown>) =>
  new SignJWT(claims).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('30m').sign(new TextEncoder().encode(SECRET));

/** A private R2 bucket: the keys a read asked for are recorded. */
function memR2(objects: Record<string, string>) {
  const reads: string[] = [];
  return {
    reads,
    async get(key: string) {
      reads.push(key);
      if (!(key in objects)) return null;
      return {
        body: new Response(objects[key]).body,
        httpMetadata: { contentType: 'image/png' },
        writeHttpMetadata(h: Headers) { h.set('content-type', 'image/png'); },
      };
    },
    async put() { throw new Error('a read wrote to the bucket'); },
  };
}

const NEWSLETTER_LIVE = 'wombat-newsletter-token-live-0001';
const NEWSLETTER_OLD = 'wombat-newsletter-token-lapsed-0002';
const NOTICES_LIVE = 'wombat-notices-token-live-00000001';
const NOTICES_OLD = 'wombat-notices-token-lapsed-0000002';
const SIGNUP_LIVE = 'a'.repeat(32);
const SIGNUP_OFF = 'b'.repeat(32);

async function fixture() {
  const db = migratedDatabase();
  db.exec(`INSERT INTO users (id, uid, name, display_name, email, role, founder_id, investor_id, partner_id, is_active, headline, bio, socials, privacy_prefs) VALUES
    (${FOUNDER},'wombat-founder','Wombat Founder',NULL,'wombat.founder@account.test','founder',301,NULL,NULL,1,'Wombat headline','Wombat bio','{}',NULL),
    (${OTHER},'other-founder','Numbat Other',NULL,'numbat.other@account.test','founder',302,NULL,NULL,1,NULL,NULL,'{}',NULL),
    (${INVESTOR},'ivy-investor','Ivy Investor',NULL,'ivy@account.test','investor',NULL,NULL,NULL,1,NULL,NULL,'{}',NULL),
    (${PARTNER},'opal-partner','Opal Partner',NULL,'opal@account.test','partner',NULL,NULL,112,1,NULL,NULL,'{}',NULL),
    (${ADMIN},'abe-admin','Abe Admin',NULL,'abe@account.test','admin',NULL,NULL,NULL,1,NULL,NULL,'{}',NULL),
    (${SUPER},'sue-super','Sue Super',NULL,'sue@account.test','admin',NULL,NULL,NULL,1,NULL,NULL,'{}',NULL),
    (${HIDDEN},'numbat-hidden','Numbat Hidden',NULL,'numbat.hidden@account.test','founder',301,NULL,NULL,1,'Numbat hidden headline',NULL,'{}',NULL),
    (${MEMBERS},'members-only','Members Wombat',NULL,'members@account.test','founder',NULL,NULL,NULL,1,'Wombat members headline',NULL,'{}',NULL),
    (${INFLUENCER},'wombat-influencer','Wombat Influencer',NULL,'influencer@account.test','founder',NULL,NULL,NULL,1,NULL,NULL,'{}',NULL);
  INSERT INTO super_admins (user_id) VALUES (${SUPER});
  INSERT INTO founders (id, uid, name, email) VALUES (301,'f-w','Wombat Founder','wombat.founder@account.test'),(302,'f-o','Numbat Other','numbat.other@account.test');
  INSERT INTO projects (id, uid, name, founder_id, status, sector, users_count, created_at) VALUES
    (20, 'p-wombat', 'Wombat venture', 301, 'active', 'fintech', 12, '${AT}'),
    (21, 'p-numbat-other', 'Numbat other venture', 302, 'active', 'fintech', 3, '${AT}'),
    (22, 'p-numbat-rejected', 'Numbat rejected', 301, 'rejected', 'fintech', 1, '${AT}'),
    (23, 'p-numbat-intake', 'Numbat intake', 302, 'intake', 'fintech', 1, '${AT}');
  INSERT INTO project_metrics (id, project_id, snapshot_date, mrr, notes, created_by, created_at) VALUES
    (40, 20, '2026-10-31', 1000, 'Numbat private note', ${FOUNDER}, '${AT}'),
    (41, 21, '2026-10-31', 2000, 'Numbat other note', ${OTHER}, '${AT}');
  INSERT INTO events (id, slug, host_user_id, project_id, type, title, summary, starts_at, ends_at, location_kind, location_url,
      visibility, status, admin_published, review_note, created_at, updated_at, cover_url) VALUES
    (700, 'wombat-meetup', ${FOUNDER}, 20, 'meetup', 'Wombat meetup', 'Wombat summary', '${AHEAD}', '${AHEAD_END}', 'virtual',
      'https://numbat.test/private-join', 'public', 'published', 1, 'Numbat review note', '${AT}', '${AT}', NULL),
    (701, 'numbat-unapproved', ${FOUNDER}, 20, 'meetup', 'Numbat unapproved', NULL, '${AHEAD}', NULL, 'virtual', NULL,
      'public', 'published', 0, NULL, '${AT}', '${AT}', NULL),
    (702, 'numbat-private', ${FOUNDER}, 20, 'meetup', 'Numbat private', NULL, '${AHEAD}', NULL, 'virtual', NULL,
      'private', 'published', 1, NULL, '${AT}', '${AT}', NULL),
    (703, 'numbat-draft', ${FOUNDER}, 20, 'meetup', 'Numbat draft', NULL, '${AHEAD}', NULL, 'virtual', NULL,
      'public', 'draft', 1, NULL, '${AT}', '${AT}', NULL),
    (704, 'wombat-unlisted', ${FOUNDER}, 20, 'meetup', 'Wombat unlisted', NULL, '${AHEAD}', NULL, 'in_person', NULL,
      'unlisted', 'published', 0, NULL, '${AT}', '${AT}', NULL);
  INSERT INTO articles (id, slug, title, body_markdown, tags, sector, status, author_user_id, published_at, word_count, read_minutes,
      created_at, updated_at, cover_r2_key, cover_mime, views) VALUES
    (500, 'wombat-essay', 'Wombat essay', 'Wombat body', '[]', 'fintech', 'published', ${FOUNDER}, '${AT}', 3, 1, '${AT}', '${AT}', 'articles/500/cover.png', 'image/png', 0),
    (501, 'numbat-draft', 'Numbat draft', 'Numbat body', '[]', 'fintech', 'draft', ${FOUNDER}, NULL, 3, 1, '${AT}', '${AT}', 'articles/501/cover.png', 'image/png', 0),
    (502, 'numbat-review', 'Numbat review', 'Numbat body', '[]', 'fintech', 'in_review', ${FOUNDER}, NULL, 3, 1, '${AT}', '${AT}', 'articles/502/cover.png', 'image/png', 0);
  INSERT INTO team_members (id, slug, name, title, published, photo_r2_key, display_order, created_at, updated_at) VALUES
    (850, 'wombat-member', 'Wombat Member', 'Partner', 1, 'team/wombat.png', 1, '${AT}', '${AT}'),
    (851, 'numbat-member', 'Numbat Member', 'Partner', 0, 'team/numbat.png', 2, '${AT}', '${AT}'),
    (852, 'numbat-repointed', 'Numbat Repointed', 'Partner', 1, 'articles/501/cover.png', 3, '${AT}', '${AT}');
  INSERT INTO network_profiles (id, name, photo_r2_key, is_active, created_at, updated_at) VALUES
    (860, 'Wombat Mentor', 'network/wombat.png', 1, '${AT}', '${AT}'),
    (861, 'Numbat Inactive', 'network/numbat.png', 0, '${AT}', '${AT}'),
    (862, 'Numbat Repointed', 'team/wombat.png', 1, '${AT}', '${AT}');
  INSERT INTO influencers (id, uid, user_id, tier, status, handle, admitted_by, admitted_at, page_line) VALUES
    (880, 'inf-w', ${INFLUENCER}, 'affiliate_creator', 'active', 'wombatcast', ${ADMIN}, '${AT}', 'Wombat line'),
    (881, 'inf-p', ${MEMBERS}, 'affiliate_creator', 'paused', 'numbatpaused', ${ADMIN}, '${AT}', 'Numbat paused line');
  INSERT INTO influencer_links (uid, influencer_id, channel, created_at, archived_at) VALUES
    ('il-1', 880, 'youtube', '${AT}', NULL), ('il-2', 880, 'tiktok', '${AT}', '${AT}');
  INSERT INTO slug_history (kind, slug, target_id, retired_at, expires_at, taken_down) VALUES
    ('handle', 'wombatold', 880, '${AT}', '${AHEAD}', 0),
    ('handle', 'numbatdown', 880, '${AT}', '${AHEAD}', 1),
    ('handle', 'numbatlapsed', 880, '${AT}', '${LAPSED}', 0);
  INSERT INTO lovable_signup_tokens (id, uid, project_id, experiment_id, token_hash, created_by, created_at, revoked_at) VALUES
    (950, 'lv-live', 20, 1, '${await sha256Hex(SIGNUP_LIVE)}', ${FOUNDER}, '${AT}', NULL),
    (951, 'lv-off', 21, 2, '${await sha256Hex(SIGNUP_OFF)}', ${OTHER}, '${AT}', '${AT}');
  INSERT INTO newsletter_subscribers (id, uid, email, status, confirm_token_hash, confirm_expires_at, created_at) VALUES
    (960, 'ns-live', 'wombat.reader@account.test', 'pending', '${await confirmTokenHash(NEWSLETTER_LIVE)}', '${AHEAD}', '${AT}'),
    (961, 'ns-old', 'numbat.reader@account.test', 'pending', '${await confirmTokenHash(NEWSLETTER_OLD)}', '${LAPSED}', '${AT}'),
    (962, 'ns-other', 'numbat.other.reader@account.test', 'pending', NULL, NULL, '${AT}');
  INSERT INTO subprocessor_subscribers (id, uid, email_hash, email_enc, status, confirm_token_hash, confirm_expires_at, created_at) VALUES
    (970, 'sps_00000000000000000001', 'h1', 'enc1', 'pending', '${await confirmTokenHash(NOTICES_LIVE)}', '${AHEAD}', '${AT}'),
    (971, 'sps_00000000000000000002', 'h2', 'enc2', 'pending', '${await confirmTokenHash(NOTICES_OLD)}', '${LAPSED}', '${AT}'),
    (972, 'sps_00000000000000000003', 'h3', 'enc3', 'pending', NULL, NULL, '${AT}');
  INSERT INTO status_incidents (id, title, status, severity, affected_services, created_at, created_by) VALUES
    (990, 'Wombat incident', 'investigating', 'minor', NULL, datetime('now','-1 day'), ${ADMIN}),
    (991, 'Wombat other incident', 'investigating', 'minor', NULL, datetime('now','-2 day'), ${ADMIN});`);
  // Visibility (D702): Hidden for HIDDEN, Members only for MEMBERS, chosen at a fixed instant.
  db.exec(`INSERT INTO user_settings (user_id, visibility, visibility_chosen_at) VALUES (${HIDDEN}, 'private', '${AT}'), (${MEMBERS}, 'network', '${AT}');`);
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS admin_publications (id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL, subtitle TEXT, audience TEXT NOT NULL DEFAULT 'internal', section TEXT NOT NULL, filters_json TEXT NOT NULL DEFAULT '{}', summary_text TEXT NOT NULL DEFAULT '', summary_human_edited INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'draft', created_by INTEGER NOT NULL, created_at TEXT, updated_at TEXT, published_at TEXT)`);
  } catch { /* the schema has it */ }
  db.exec(`INSERT INTO admin_publications (id, slug, title, subtitle, audience, section, filters_json, summary_text, status, created_by, created_at, updated_at, published_at) VALUES
    (1, 'wombat-report', 'Wombat report', 'Wombat subtitle', 'lp', 'fundraising', '{}', 'Wombat summary', 'published', ${ADMIN}, '${AT}', '${AT}', '${AT}'),
    (2, 'draft-0a0b0c0d', 'Numbat draft report', NULL, 'lp', 'fundraising', '{}', 'Numbat draft summary', 'draft', ${ADMIN}, '${AT}', '${AT}', NULL);`);

  const files = memR2({
    'articles/500/cover.png': 'WOMBAT-COVER', 'articles/501/cover.png': 'NUMBAT-DRAFT-COVER', 'articles/502/cover.png': 'NUMBAT-REVIEW-COVER',
    'articles/500/img-0a1b.png': 'WOMBAT-IMAGE', 'articles/501/img-0a1b.png': 'NUMBAT-DRAFT-IMAGE',
    'team/wombat.png': 'WOMBAT-TEAM', 'team/numbat.png': 'NUMBAT-TEAM', 'network/wombat.png': 'WOMBAT-NETWORK', 'network/numbat.png': 'NUMBAT-NETWORK',
    [`events/700/covers/${COVER}`]: 'WOMBAT-EVENT', [`events/702/covers/${COVER}`]: 'NUMBAT-PRIVATE-EVENT',
    [`events/703/covers/${COVER}`]: 'NUMBAT-DRAFT-EVENT', [`events/704/covers/${COVER}`]: 'WOMBAT-UNLISTED-EVENT',
    [`events/701/covers/${COVER}`]: 'NUMBAT-UNAPPROVED-EVENT',
  });
  const env: any = {
    DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', RATE_LIMITS: memKV(), TOKENS: memKV(),
    APP_URL: 'https://unit.test', PUBLIC_BASE_URL: 'https://unit.test', FILES: files, TURNSTILE_SECRET_KEY: 'fixture-turnstile',
  };
  async function call(who: number | null, method: string, path: string, init: { body?: unknown; headers?: Record<string, string> } = {}) {
    const headers: Record<string, string> = { ...(init.headers || {}) };
    if (who) headers.authorization = `Bearer ${sessions[who]}`;
    let body: BodyInit | undefined;
    if (init.body !== undefined) {
      if (typeof init.body === 'string') body = init.body;
      else { body = JSON.stringify(init.body); headers['content-type'] = headers['content-type'] || 'application/json'; }
    }
    const res = await app.fetch(new Request(`https://unit.test${path}`, { method, headers, body }), { ...env, RATE_LIMITS: memKV() }, ctx);
    await Promise.all(pending.splice(0));
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, text, json, headers: res.headers };
  }
  const get = (who: number | null, path: string, headers?: Record<string, string>) => call(who, 'GET', path, { headers });
  const rows = (sql: string) => db.prepare(sql).all().map((r: any) => ({ ...r }));
  /** Everything a refusal or a public read must leave as it was. */
  const snapshot = () => JSON.stringify([
    rows('SELECT * FROM project_metrics ORDER BY id'), rows('SELECT * FROM events ORDER BY id'),
    rows('SELECT id, status, cover_r2_key FROM articles ORDER BY id'), rows('SELECT * FROM status_incidents ORDER BY id'),
    rows('SELECT * FROM status_incident_updates ORDER BY id'), rows('SELECT * FROM newsletter_subscribers ORDER BY id'),
    rows('SELECT * FROM subprocessor_subscribers ORDER BY id'), rows('SELECT * FROM lovable_signup_seen ORDER BY id'),
    rows('SELECT * FROM waitlist_signups ORDER BY id'), rows('SELECT * FROM demo_requests ORDER BY id'),
    rows('SELECT * FROM handle_visits ORDER BY id'), rows('SELECT * FROM admin_publications ORDER BY id'),
  ]);
  return { db, env, files, call, get, rows, snapshot };
}

before(async () => {
  realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: any, init: any = {}) => {
    const href = String(url instanceof Request ? url.url : url);
    outbound.push(`${init?.method ?? 'GET'} ${href}`);
    if (href.startsWith('https://challenges.cloudflare.com/turnstile/')) {
      const response = init?.body instanceof URLSearchParams || init?.body instanceof FormData ? String(init.body.get('response') || '') : '';
      return Response.json({ success: response === 'human-pass' });
    }
    return Response.json({ error: 'not a fixture path' }, { status: 404 });
  }) as typeof fetch;
  for (const id of SIGNED_IN) sessions[id] = await jwt({ user_id: id });
});
after(() => {
  if (realFetch) globalThis.fetch = realFetch;
  removeMigratedDatabases();
});

test('#4570 slice 27: the suite covers every route it ledgers, each recorded as reviewed, naming this test and the decision', () => {
  for (const [family, routes] of Object.entries(ROUTES)) {
    const ledger = JSON.parse(readFileSync(`scripts/baselines/auth-inventory/%2Fapi%2F${family}.json`, 'utf8'));
    for (const [route, state] of Object.entries(routes)) {
      assert.ok(ledger[route], `${route} is in the ledger`);
      assert.equal(ledger[route].state, state, `${route} is recorded ${state}`);
      assert.equal(ledger[route].test, THIS_TEST, `${route} names this suite`);
      assert.match(ledger[route].note, /D4570-p27/, `${route}'s note cites the decision`);
    }
  }
});

test('#4570 slice 27: the calendar exports carry only events the public may see, and no private field', async () => {
  const f = await fixture();
  const before = f.snapshot();
  const feed = await f.get(ANON, '/api/public/events.ics');
  assert.equal(feed.status, 200);
  assert.match(feed.headers.get('content-type') || '', /text\/calendar/);
  assert.ok(feed.text.includes('Wombat meetup'), 'the published event is in the feed');
  assert.deepEqual(leaked(feed.text), [], 'the feed carries an unapproved, private or draft event, or a join link');
  assert.ok(!feed.text.includes('Wombat unlisted'), 'an unlisted event is not in the public feed');
  const one = await f.get(ANON, '/api/public/events/wombat-meetup/ics');
  assert.equal(one.status, 200);
  assert.ok(one.text.includes('Wombat meetup'));
  assert.deepEqual(leaked(one.text), [], 'a join link of a virtual event is never in its file');
  assert.equal((await f.get(ANON, '/api/public/events/wombat-unlisted/ics')).status, 200, 'an unlisted event is reachable by its link');
  const missing = await f.get(ANON, '/api/public/events/no-such-event/ics');
  for (const slug of ['numbat-unapproved', 'numbat-private', 'numbat-draft']) {
    for (const who of [ANON, FOUNDER, ADMIN, SUPER]) {
      const res = await f.get(who, `/api/public/events/${slug}/ics`);
      assert.deepEqual([res.status, res.text], [missing.status, missing.text], `${slug}: user ${who} can tell it exists`);
    }
  }
  for (const who of SIGNED_IN) {
    assert.equal((await f.get(who, '/api/public/events.ics')).text, feed.text, `user ${who}: a session changed the feed`);
    assert.equal((await f.get(who, '/api/public/events/wombat-meetup/ics')).text, one.text, `user ${who}: a session changed the file`);
  }
  assert.equal(f.snapshot(), before, 'a calendar read changed a row');
});

test('#4570 slice 27: a handle page names a live influencer only, a paused one is neutral, and a visit is recorded only with the visitor header', async () => {
  const f = await fixture();
  const live = await f.get(ANON, '/api/public/handle/wombatcast');
  assert.equal(live.status, 200);
  assert.equal(live.json.state, 'live');
  assert.equal(live.json.name, 'Wombat Influencer');
  assert.equal(live.headers.get('cache-control'), 'no-store');
  for (const k of ['email', 'user_id', 'id', 'uid', 'privacy_prefs']) assert.equal(live.json[k], undefined, `a handle page's ${k} is private`);
  assert.deepEqual(leaked(live.text), []);
  const channel = await f.get(ANON, '/api/public/handle/wombatcast/youtube');
  assert.equal(channel.json.channel, 'youtube');
  assert.equal((await f.get(ANON, '/api/public/handle/wombatcast/tiktok')).json.channel, null, 'an archived channel is the handle itself');
  const paused = await f.get(ANON, '/api/public/handle/numbatpaused');
  assert.deepEqual([paused.status, paused.json], [200, { state: 'unavailable' }], 'a paused influencer: no name, offer or attribution');
  assert.deepEqual((await f.get(ANON, '/api/public/handle/numbatpaused/youtube')).json, { state: 'unavailable' });
  const moved = await f.get(ANON, '/api/public/handle/wombatold/youtube');
  assert.deepEqual(moved.json, { state: 'moved', handle: 'wombatcast', redirect: '/@wombatcast/youtube' });
  const unknown = await f.get(ANON, '/api/public/handle/no-such-handle');
  assert.deepEqual([unknown.status, unknown.json], [404, { state: 'unknown' }]);
  for (const gone of ['numbatdown', 'numbatlapsed']) {
    const res = await f.get(ANON, `/api/public/handle/${gone}`);
    assert.deepEqual([res.status, res.text], [unknown.status, unknown.text], `${gone}: a taken-down or lapsed old handle is unknown`);
  }
  for (const who of SIGNED_IN) {
    assert.equal((await f.get(who, '/api/public/handle/wombatcast')).text, live.text, `user ${who}: a session changed the page`);
    assert.equal((await f.get(who, '/api/public/handle/numbatpaused')).text, paused.text);
  }
  assert.equal(f.rows('SELECT * FROM handle_visits').length, 0, 'no visit without the visitor header');
  await f.get(ANON, '/api/public/handle/numbatpaused', { 'x-axal-visitor': 'visitor-0001-wombat-fixture' });
  assert.equal(f.rows('SELECT * FROM handle_visits').length, 0, 'a paused influencer records no visit');
  await f.get(ANON, '/api/public/handle/wombatcast/youtube', { 'x-axal-visitor': 'visitor-0001-wombat-fixture' });
  const visits: any[] = f.rows('SELECT * FROM handle_visits');
  assert.equal(visits.length, 1, 'a live read with the header records one visit');
  assert.deepEqual([visits[0].influencer_id, visits[0].handle, visits[0].channel], [880, 'wombatcast', 'youtube']);
  assert.ok(!String(visits[0].visitor_hash).includes('visitor-0001'), 'the visitor id is stored hashed');
});

test('#4570 slice 27: the photo proxies serve only a published or active row, and only from their own prefix', async () => {
  const f = await fixture();
  const team = await f.get(ANON, '/api/public/team/wombat-member/photo');
  assert.deepEqual([team.status, team.text], [200, 'WOMBAT-TEAM']);
  const network = await f.get(ANON, '/api/public/network/860/photo');
  assert.deepEqual([network.status, network.text], [200, 'WOMBAT-NETWORK']);
  const teamMissing = await f.get(ANON, '/api/public/team/no-such-member/photo');
  const netMissing = await f.get(ANON, '/api/public/network/9999/photo');
  for (const who of [ANON, FOUNDER, ADMIN, SUPER]) {
    for (const slug of ['numbat-member', 'numbat-repointed']) {
      const res = await f.get(who, `/api/public/team/${slug}/photo`);
      assert.deepEqual([res.status, res.text], [teamMissing.status, teamMissing.text], `team ${slug}: user ${who} got ${res.status}`);
    }
    for (const id of [861, 862]) {
      const res = await f.get(who, `/api/public/network/${id}/photo`);
      assert.deepEqual([res.status, res.text], [netMissing.status, netMissing.text], `network ${id}: user ${who} got ${res.status}`);
    }
    assert.equal((await f.get(who, '/api/public/team/wombat-member/photo')).text, 'WOMBAT-TEAM');
  }
  assert.equal(f.files.reads.some((k) => k.startsWith('articles/')), false, 'a repointed row read outside its prefix');
  assert.equal(f.files.reads.filter((k) => k === 'team/wombat.png').length, 1 + 4, 'a network row repointed at a team key read it');
  assert.equal((await f.get(ANON, '/api/public/team/Bad%20Slug/photo')).status, 404);
});

test('#4570 slice 27: the startup and member cards — a session adds only the viewer\'s own view, never another record', async () => {
  const f = await fixture();
  const before = f.snapshot();
  const startup = await f.get(ANON, '/api/public/startup/p-wombat');
  assert.equal(startup.status, 200);
  assert.equal(startup.json.name, 'Wombat venture');
  assert.deepEqual(startup.json.founders.map((p: any) => p.handle), ['wombat-founder'], 'a Hidden founder is not drawn for no session');
  for (const k of ['email', 'founder_id', 'data_room_url', 'contact_email']) assert.equal(startup.json[k], undefined, `a startup's ${k} is private`);
  assert.deepEqual(leaked(startup.text), []);
  const missing = await f.get(ANON, '/api/public/startup/no-such-venture');
  for (const handle of ['p-numbat-rejected', 'p-numbat-intake']) {
    for (const who of EVERYONE) {
      const res = await f.get(who, `/api/public/startup/${handle}`);
      assert.deepEqual([res.status, res.text], [missing.status, missing.text], `${handle}: user ${who} can tell it exists`);
    }
  }
  for (const who of SIGNED_IN.filter((u) => u !== HIDDEN)) {
    assert.equal((await f.get(who, '/api/public/startup/p-wombat')).text, startup.text, `user ${who}: a session changed the startup card`);
  }
  const own = await f.get(HIDDEN, '/api/public/startup/p-wombat');
  assert.deepEqual(own.json.founders.map((p: any) => p.handle).sort(), ['numbat-hidden', 'wombat-founder'], 'a Hidden founder sees their own card');

  const person = await f.get(ANON, '/api/public/u/wombat-founder');
  assert.equal(person.status, 200);
  assert.equal(person.json.handle, 'wombat-founder');
  assert.deepEqual(person.json.projects.map((p: any) => p.handle), ['p-wombat'], 'a rejected venture is not listed on the card');
  assert.equal(person.json.email, undefined);
  assert.deepEqual(leaked(person.text), []);
  for (const who of SIGNED_IN) assert.equal((await f.get(who, '/api/public/u/wombat-founder')).text, person.text, `user ${who}: a session changed a Public card`);
  const nobody = await f.get(ANON, '/api/public/u/no-such-person');
  for (const who of EVERYONE.filter((u) => u !== HIDDEN)) {
    const res = await f.get(who, '/api/public/u/numbat-hidden');
    assert.deepEqual([res.status, res.text], [nobody.status, nobody.text], `user ${who} reads a Hidden profile`);
  }
  const self = await f.get(HIDDEN, '/api/public/u/numbat-hidden');
  assert.equal(self.status, 200, 'the member reads their own Hidden profile');
  const members = await f.get(ANON, '/api/public/u/members-only');
  assert.deepEqual([members.status, members.text], [nobody.status, nobody.text], 'a Members-only profile is a 404 to no session');
  for (const who of SIGNED_IN) assert.equal((await f.get(who, '/api/public/u/members-only')).status, 200, `user ${who} is signed in`);
  assert.equal(f.snapshot(), before, 'a card read changed a row');
});

test('#4570 slice 27: the status and trust pages answer the same to everyone and name no account', async () => {
  const f = await fixture();
  const before = f.snapshot();
  const status = await f.get(ANON, '/api/public/status');
  assert.equal(status.status, 200);
  assert.deepEqual(status.json.incidents.map((i: any) => i.id), [990, 991]);
  for (const inc of status.json.incidents) {
    assert.deepEqual(Object.keys(inc).sort(), ['affected_services', 'created_at', 'id', 'severity', 'status', 'title', 'updates']);
  }
  for (const who of SIGNED_IN) {
    assert.deepEqual((await f.get(who, '/api/public/status')).json.incidents, status.json.incidents, `user ${who}: a session changed the incidents`);
  }
  for (const path of ['/api/public/trust', '/api/public/trust/changes', '/api/public/trust/matrix']) {
    const anon = await f.get(ANON, path);
    assert.equal(anon.status, 200, `${path}: ${anon.text.slice(0, 160)}`);
    assert.deepEqual(leaked(anon.text), [], `${path} names an account`);
    const stable = (t: string) => t.replace(/"read_at":"[^"]+"/, '"read_at":""');
    for (const who of SIGNED_IN) assert.equal(stable((await f.get(who, path)).text), stable(anon.text), `${path}: user ${who} widened it`);
  }
  assert.ok(!(await f.get(ANON, '/api/public/trust')).text.includes('enc1'), 'the trust page never lists a subscriber');
  assert.equal(f.snapshot(), before, 'a status or trust read changed a row');
});

test('#4570 slice 27: an incident update is an admin\'s write; every other caller is refused and nothing changes', async () => {
  const f = await fixture();
  const before = f.snapshot();
  const send = (who: number | null, id = 990) => f.call(who, 'POST', `/api/public/status/incidents/${id}/updates`, { body: { status: 'resolved', body: 'Wombat fixed', created_by: FOUNDER } });
  assert.equal((await send(ANON)).status, 401);
  for (const who of [FOUNDER, OTHER, INVESTOR, PARTNER, HIDDEN, MEMBERS, INFLUENCER]) {
    const res = await send(who);
    assert.equal(res.status, 403, `user ${who} got ${res.status} ${res.text.slice(0, 120)}`);
    assert.deepEqual(leaked(res.text), []);
  }
  assert.equal(f.snapshot(), before, 'a refused update wrote a row');
  for (const [who, id] of [[ADMIN, 990], [SUPER, 991]] as const) {
    assert.deepEqual((await send(who, id)).json, { ok: true });
    const upd: any[] = f.rows(`SELECT incident_id, status, body, created_by FROM status_incident_updates WHERE incident_id = ${id}`);
    assert.deepEqual(upd, [{ incident_id: id, status: 'resolved', body: 'Wombat fixed', created_by: who }], 'the author is the session, never the body');
    assert.equal((f.rows(`SELECT status FROM status_incidents WHERE id = ${id}`)[0] as any).status, 'resolved');
  }
});

test('#4570 slice 27: the public writes store only what was sent, take no owner from the body, and read nothing back', async () => {
  const f = await fixture();
  // Pageview: only an allowlisted path counts, and only its day, path and count are stored.
  for (const who of [ANON, FOUNDER, ADMIN]) {
    assert.equal((await f.call(who, 'POST', '/api/public/analytics/pageview', { body: { path: '/pricing?utm=numbat#x', user_id: OTHER } })).status, 204);
    assert.equal((await f.call(who, 'POST', '/api/public/analytics/pageview', { body: { path: '/numbat-secret' } })).status, 204);
  }
  const views: any[] = f.rows('SELECT path, views FROM public_pageviews');
  assert.deepEqual(views, [{ path: '/pricing', views: 3 }], 'only the allowlisted path, stripped of its query, is counted');
  assert.deepEqual(Object.keys(f.rows('SELECT * FROM public_pageviews')[0] as object).sort(), ['day', 'path', 'views']);

  // Demo request: the row holds what was sent; a session or a body id never becomes its owner.
  const demo = await f.call(FOUNDER, 'POST', '/api/public/demo-request', {
    body: { topic: 'product', name: 'Wombat Lead', email: 'wombat.lead@example.test', company: 'Wombat Co', message: 'Wombat hello', user_id: OTHER, id: 990 },
  });
  assert.equal(demo.status, 200, demo.text);
  assert.deepEqual(Object.keys(demo.json).sort(), ['id', 'ok']);
  const stored: any[] = f.rows('SELECT topic, name, email, company, message, github_issue_url FROM demo_requests');
  assert.deepEqual(stored, [{ topic: 'product', name: 'Wombat Lead', email: 'wombat.lead@example.test', company: 'Wombat Co', message: 'Wombat hello', github_issue_url: null }]);
  for (const bad of [{ topic: 'numbat', name: 'A', email: 'a@example.test' }, { topic: 'product', name: '', email: 'a@example.test' }, { topic: 'product', name: 'A', email: 'nope' }]) {
    assert.equal((await f.call(ANON, 'POST', '/api/public/demo-request', { body: bad })).status, 400);
  }
  assert.equal(f.rows('SELECT * FROM demo_requests').length, 1, 'a refused request stored a row');
  assert.ok(outbound.every((o) => !o.includes('api.github.com')), 'a demo request is never filed to the public repository');

  // Subprocessor subscribe: Turnstile first; the same answer for every address; nothing about the address comes back.
  const before = f.rows('SELECT * FROM subprocessor_subscribers').length;
  const failed = await f.call(ANON, 'POST', '/api/public/trust/subprocessors/subscribe', { body: { email: 'wombat.new@example.test', turnstileToken: 'bot' } });
  assert.equal(failed.status, 403);
  assert.equal(f.rows('SELECT * FROM subprocessor_subscribers').length, before, 'a failed challenge stored a row');
  const trap = await f.call(ANON, 'POST', '/api/public/trust/subprocessors/subscribe', { body: { email: 'wombat.trap@example.test', turnstileToken: 'human-pass', hp: 'x' } });
  assert.equal(trap.status, 200);
  assert.equal(f.rows('SELECT * FROM subprocessor_subscribers').length, before, 'the honeypot stored a row');
  const fresh = await f.call(ANON, 'POST', '/api/public/trust/subprocessors/subscribe', { body: { email: 'wombat.new@example.test', turnstileToken: 'human-pass' } });
  assert.deepEqual([fresh.status, fresh.json], [200, trap.json], 'a new address gets the honeypot\'s answer');
  const added: any[] = f.rows("SELECT status, email_enc FROM subprocessor_subscribers WHERE id > 972");
  assert.equal(added.length, 1);
  assert.equal(added[0].status, 'pending', 'a subscribe is pending until its link is used');
  assert.ok(!String(added[0].email_enc).includes('wombat.new'), 'the address is stored encrypted');
  const again = await f.call(FOUNDER, 'POST', '/api/public/trust/subprocessors/subscribe', { body: { email: 'wombat.new@example.test', turnstileToken: 'human-pass' } });
  assert.equal(again.text, fresh.text, 'a repeat address gets the same answer');
});

test('#4570 slice 27: the confirm links reach only their own row, once; an expired or unknown token changes nothing', async () => {
  const f = await fixture();
  const before = f.snapshot();
  const cases = [
    { name: 'newsletter', path: '/api/newsletter/confirm', live: NEWSLETTER_LIVE, old: NEWSLETTER_OLD, table: 'newsletter_subscribers', own: 960 },
    { name: 'notices', path: '/api/public/trust/subprocessors/confirm', live: NOTICES_LIVE, old: NOTICES_OLD, table: 'subprocessor_subscribers', own: 970 },
  ];
  for (const k of cases) {
    // The GET only reads, whoever opens it (mail scanners open every link).
    for (const who of [ANON, FOUNDER, ADMIN]) {
      const page = await f.get(who, `${k.path}?token=${k.live}`);
      assert.deepEqual([page.status, page.json], [200, { ok: true, status: 'pending' }], `${k.name}: GET for user ${who}`);
      assert.deepEqual(leaked(page.text), [], `${k.name}: the GET names its address`);
    }
    for (const token of [k.old, 'wombat-not-a-token-at-all-000000', 'short']) {
      for (const method of ['GET', 'POST']) {
        const res = await f.call(ANON, method, `${k.path}?token=${token}`);
        assert.equal(res.status, 410, `${k.name}: ${method} ${token} got ${res.status}`);
        assert.deepEqual(leaked(res.text), []);
      }
    }
    assert.equal(f.snapshot(), before, `${k.name}: a read, an expired or an unknown token changed a row`);
  }
  for (const k of cases) {
    const ok = await f.call(ANON, 'POST', `${k.path}?token=${k.live}`);
    assert.equal(ok.status, 200, `${k.name}: ${ok.text.slice(0, 160)}`);
    assert.equal(ok.json.status, 'confirmed');
    assert.deepEqual(leaked(ok.text), [], `${k.name}: the confirmation names an address`);
    const all: any[] = f.rows(`SELECT id, status FROM ${k.table} ORDER BY id`);
    assert.deepEqual(all.filter((r) => r.status === 'confirmed').map((r) => r.id), [k.own], `${k.name}: the token reached another row`);
    const twice = await f.call(ANON, 'POST', `${k.path}?token=${k.live}`);
    assert.equal(twice.status, 410, `${k.name}: a used link works once`);
  }
});

test('#4570 slice 27: a sign-up address counts one sign-up for its own venture and keeps no address', async () => {
  const f = await fixture();
  const post = (token: string, body: unknown) => f.call(ANON, 'POST', `/api/validate/lovable-signups/${token}`, { body, headers: { accept: 'application/json' } });
  const before = f.snapshot();
  for (const token of [SIGNUP_OFF, 'c'.repeat(32), 'not-a-token']) {
    const res = await post(token, { email: 'wombat.visitor@example.test' });
    assert.deepEqual([res.status, res.json?.code], [404, 'not_found'], `${token.slice(0, 6)}: a turned-off or unknown address`);
  }
  assert.equal((await post(SIGNUP_LIVE, { email: 'nope' })).status, 400);
  assert.equal(f.snapshot(), before, 'a refused sign-up stored a row');
  assert.deepEqual((await post(SIGNUP_LIVE, { email: 'wombat.visitor@example.test', name: 'Numbat Name', project_id: 21 })).json, { ok: true });
  assert.deepEqual((await post(SIGNUP_LIVE, { email: 'WOMBAT.visitor@example.test' })).json, { ok: true }, 'a repeat answers as a success');
  const signups: any[] = f.rows('SELECT project_id, email, name, source FROM waitlist_signups');
  assert.deepEqual(signups, [{ project_id: 20, email: '', name: null, source: 'lovable' }], 'one sign-up, on the address\'s own venture, with no address or name');
  assert.ok(!JSON.stringify(f.rows('SELECT * FROM lovable_signup_seen')).includes('wombat.visitor'), 'the address is kept only as a keyed hash');
});

test('#4570 slice 27: unpublished media are the unknown id\'s 404 to the public and other members, and served uncached to the author or host and an admin', async () => {
  const f = await fixture();
  const before = f.snapshot();
  const pub = [
    { path: '/api/articles/cover/500', body: 'WOMBAT-COVER' },
    { path: '/api/articles/500/image/img-0a1b.png', body: 'WOMBAT-IMAGE' },
    { path: '/api/news/cover/500', body: 'WOMBAT-COVER' },
    { path: `/api/events/700/cover/${COVER}`, body: 'WOMBAT-EVENT' },
    { path: `/api/events/704/cover/${COVER}`, body: 'WOMBAT-UNLISTED-EVENT' },
  ];
  for (const p of pub) {
    for (const who of EVERYONE) {
      const res = await f.get(who, p.path);
      assert.deepEqual([res.status, res.text], [200, p.body], `${p.path}: user ${who}`);
      assert.match(res.headers.get('cache-control') || '', /^public/, `${p.path}: a published file is public`);
    }
  }
  const hidden = [
    { path: '/api/articles/cover/501', missing: '/api/articles/cover/9999', owners: [FOUNDER, ADMIN, SUPER] },
    { path: '/api/articles/cover/502', missing: '/api/articles/cover/9999', owners: [FOUNDER, ADMIN, SUPER] },
    { path: '/api/articles/501/image/img-0a1b.png', missing: '/api/articles/9999/image/img-0a1b.png', owners: [FOUNDER, ADMIN, SUPER] },
    { path: '/api/news/cover/501', missing: '/api/news/cover/9999', owners: [] },
    { path: '/api/news/cover/502', missing: '/api/news/cover/9999', owners: [] },
    { path: `/api/events/701/cover/${COVER}`, missing: `/api/events/9999/cover/${COVER}`, owners: [FOUNDER, ADMIN, SUPER] },
    { path: `/api/events/702/cover/${COVER}`, missing: `/api/events/9999/cover/${COVER}`, owners: [FOUNDER, ADMIN, SUPER] },
    { path: `/api/events/703/cover/${COVER}`, missing: `/api/events/9999/cover/${COVER}`, owners: [FOUNDER, ADMIN, SUPER] },
  ];
  for (const h of hidden) {
    for (const who of EVERYONE) {
      const res = await f.get(who, h.path);
      if ((h.owners as Array<number | null>).includes(who)) {
        assert.equal(res.status, 200, `${h.path}: the owner or an admin (${who}) reads it`);
        assert.equal(res.headers.get('cache-control'), 'private, no-store', `${h.path}: an unpublished file is never cached`);
      } else {
        const none = await f.get(who, h.missing);
        assert.deepEqual([res.status, res.text], [none.status, none.text], `${h.path}: user ${who} can tell it exists`);
        assert.equal(res.status, 404);
      }
    }
  }
  // A name off the pattern never reaches the bucket.
  const reads = f.files.reads.length;
  assert.equal((await f.get(ANON, '/api/articles/500/image/..%2F501%2Fcover.png')).status, 400);
  assert.equal((await f.get(ANON, `/api/events/700/cover/..%2F..%2F702%2Fcovers%2F${COVER}`)).status, 404);
  assert.equal((await f.get(ANON, `/api/events/700/cover/${DRAWN(1)}`)).status, 404, 'a well-formed name that is not stored');
  assert.equal(f.files.reads.length, reads + 1, 'only the well-formed name was looked up');
  assert.equal(f.snapshot(), before, 'a media read changed a row');
});

test('#4570 slice 27: the published insights list only published, non-internal reports; a draft is the unknown slug', async () => {
  const f = await fixture();
  f.db.exec(`INSERT INTO admin_publications (id, slug, title, audience, section, filters_json, summary_text, status, created_by, created_at, updated_at, published_at)
    VALUES (3, 'wombat-unlisted-report', 'Wombat unlisted report', 'internal', 'fundraising', '{}', 'Wombat unlisted summary', 'published', ${ADMIN}, '${AT}', '${AT}', '${AT}')`);
  // One k-anonymous cell, whose raw payload carries a private marker, and one cell below the k floor.
  f.db.exec(`UPDATE admin_publications SET section = 'sector_heat' WHERE id = 1;
    INSERT INTO market_intel_aggregates (extractor, dimension_key, period_key, n, value, payload_json, computed_at) VALUES
      ('sector_heat', 'sector_heat:fintech', '2026-W46', 7, 0.5, '{"note":"Numbat partner note"}', '${AT}'),
      ('sector_heat', 'sector_heat:numbat-small', '2026-W46', 2, 0.9, NULL, '${AT}')`);
  const list = await f.get(ANON, '/api/market-intel-public/publications');
  assert.equal(list.status, 200);
  assert.deepEqual(list.json.publications.map((p: any) => p.slug), ['wombat-report']);
  for (const p of list.json.publications) assert.deepEqual(Object.keys(p).sort(), ['published_at', 'section', 'slug', 'subtitle', 'title']);
  const one = await f.get(ANON, '/api/market-intel-public/publications/wombat-report');
  assert.equal(one.status, 200, one.text);
  assert.equal(one.json.publication.title, 'Wombat report');
  for (const k of ['id', 'created_by', 'status', 'summary_human_edited']) assert.equal(one.json.publication[k], undefined, `a report's ${k} is private`);
  assert.deepEqual(one.json.aggregates.map((a: any) => a.dimension_key), ['sector_heat:fintech'], 'only a cell at or above the k floor');
  for (const a of one.json.aggregates) assert.deepEqual(Object.keys(a).sort(), ['dimension_key', 'n', 'period_key', 'value'], 'only the k-anonymous aggregate fields');
  assert.deepEqual(leaked(one.text), [], 'a report carries a raw payload or a cell below the k floor');
  // The owner's rule (D4570-p27, owner question): a published report of the internal audience stays off the index,
  // and is readable by its link like any published report.
  assert.equal((await f.get(ANON, '/api/market-intel-public/publications/wombat-unlisted-report')).status, 200);
  const missing = await f.get(ANON, '/api/market-intel-public/publications/no-such-report');
  for (const who of [ANON, FOUNDER, ADMIN, SUPER]) {
    const draft = await f.get(who, '/api/market-intel-public/publications/draft-0a0b0c0d');
    assert.deepEqual([draft.status, draft.text], [missing.status, missing.text], `user ${who} reads a draft report`);
    assert.equal((await f.get(who, '/api/market-intel-public/publications')).text, list.text, `user ${who}: a session changed the index`);
  }
});

test('#4570 slice 27: each metrics alias answers exactly what its gated target answers, to every caller', async () => {
  const pairs: Array<[string, string, string, unknown?]> = [
    ['GET', '/api/metrics/20', '/api/progress/metrics/20'],
    ['GET', '/api/metrics/20/series', '/api/progress/metrics/20/series'],
    ['GET', '/api/metrics/20/summary', '/api/progress/metrics/20/summary'],
    ['POST', '/api/metrics/20', '/api/progress/metrics/20', { snapshot_date: '2026-11-01', mrr: 1500 }],
    ['POST', '/api/metrics/20/import-stripe', '/api/progress/metrics/20/import-stripe', {}],
    ['PUT', '/api/metrics/snapshot/40', '/api/progress/metrics/snapshot/40', { mrr: 1200 }],
    ['DELETE', '/api/metrics/snapshot/40', '/api/progress/metrics/40'],
  ];
  // Stamps the write itself sets are the only difference two fresh worlds may show.
  const norm = (t: string) => t.replace(/"(created_at|updated_at)":"[^"]*"/g, '"$1":""');
  const strangers = [OTHER, INVESTOR, MEMBERS, INFLUENCER]; // HIDDEN is a co-founder of venture 20
  for (const [method, alias, target, body] of pairs) {
    for (const who of EVERYONE) {
      const a = await fixture();
      const b = await fixture();
      const viaAlias = await a.call(who, method, alias, { body });
      const direct = await b.call(who, method, target, { body });
      // The relay calls the progress router's own fetch, outside the Worker's error handler: a refusal the target
      // throws (401, 403) reaches the caller as that router's bare 500, with nothing of the record (D4570-p27,
      // hardening). Every other answer is the target's, byte for byte.
      const expected = [401, 403].includes(direct.status) ? [500, 'Internal Server Error'] : [direct.status, norm(direct.text)];
      assert.deepEqual([viaAlias.status, norm(viaAlias.text)], expected, `${method} ${alias}: user ${who} (target ${direct.status})`);
      assert.equal(norm(a.snapshot()), norm(b.snapshot()), `${method} ${alias}: user ${who} — the alias wrote differently`);
      if (who === ANON) assert.equal(direct.status, 401, `${method} ${alias}: no session`);
      if (strangers.includes(who as number)) {
        assert.ok([403, 404].includes(direct.status), `${method} ${alias}: user ${who}'s target answered ${direct.status}`);
        assert.ok([403, 404, 500].includes(viaAlias.status), `${method} ${alias}: user ${who} got ${viaAlias.status}`);
        assert.deepEqual(leaked(viaAlias.text), [], `${method} ${alias}: user ${who} reads another venture's figures`);
      }
      if (who === FOUNDER && method === 'GET') assert.equal(viaAlias.status, 200, `${alias}: the venture's founder reads it`);
    }
  }
  // Another venture's snapshot through the alias is refused, and stays.
  const f = await fixture();
  // The series alias puts a query string into the relayed path, so with one it matches no route: the same 404 for
  // every caller, the owner's included, and nothing read (D4570-p27, hardening).
  const lost = await f.get(ANON, '/api/metrics/20/series?metric=mrr');
  assert.equal(lost.status, 404);
  for (const who of SIGNED_IN) {
    const res = await f.get(who, '/api/metrics/20/series?metric=mrr');
    assert.deepEqual([res.status, res.text], [lost.status, lost.text], `user ${who}: the series alias with a query`);
  }
  for (const [method, body] of [['PUT', { mrr: 1 }], ['DELETE', undefined]] as const) {
    const res = await f.call(FOUNDER, method, '/api/metrics/snapshot/41', { body });
    assert.ok([403, 404, 500].includes(res.status), `${method}: another venture's snapshot answered ${res.status}`);
    assert.deepEqual(leaked(res.text), []);
  }
  assert.deepEqual(f.rows('SELECT id, mrr FROM project_metrics WHERE id = 41'), [{ id: 41, mrr: 2000 }]);
});

test('#4570 slice 27: the digest alias answers 404 to every caller and reads no row; the retired messages paths answer 410 to everyone', async () => {
  const f = await fixture();
  const before = f.snapshot();
  const first = await f.get(ANON, '/api/digest');
  assert.equal(first.status, 404);
  for (const who of SIGNED_IN) {
    const res = await f.get(who, '/api/digest');
    assert.deepEqual([res.status, res.text], [first.status, first.text], `user ${who}: the digest alias answered differently`);
  }
  const retired = { code: 'messages_retired', detail: 'Messages is now Email.', moved_to: '/email' };
  for (const who of EVERYONE) {
    for (const [method, path] of [['GET', '/api/messages'], ['POST', '/api/messages'], ['GET', '/api/messages/threads/1'], ['DELETE', '/api/messages/1']]) {
      const res = await f.call(who, method, path, method === 'POST' ? { body: { to: OTHER, body: 'Numbat' } } : {});
      assert.deepEqual([res.status, res.json], [410, retired], `${method} ${path}: user ${who}`);
    }
  }
  assert.equal(f.snapshot(), before, 'a retired path changed a row');
});
