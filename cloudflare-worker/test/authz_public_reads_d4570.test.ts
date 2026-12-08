// #4570 slice 24 (S1 of #4554) — public reads that are public by design: the listing and detail pages a logged-out
// visitor reads, on the Worker's own routers and the full migrated schema, every person and record synthetic. Run:
//   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
//     --test cloudflare-worker/test/authz_public_reads_d4570.test.ts
//
// A public read has no gate to break, so what this suite pins is the other half of its contract:
//   * the same answer for no session and for any signed-in role, for the same input (no route widens for a session);
//   * only published, admin-approved or directory-listed rows: a draft, an unapproved, an unlisted, an inactive or a
//     private row never appears, by list or by slug;
//   * no private field: no account email, no review note, no referral code, no join link of a virtual event, no
//     article body of an unpublished article, no reviewer or rejection field;
//   * no write the caller can see, and no outbound request but the one the changelog makes to its own source.
// D4570-p24 records the code evidence that each route is public by design and the hardening notes.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import eventsPublicRoutes from '../src/routes/events_public.ts';
import jobsPublicRoutes from '../src/routes/jobs_public.ts';
import circlesPublicRoutes from '../src/routes/circles_public.ts';
import publicRoutes, { _resetPublicStatsCache } from '../src/routes/public.ts';
import teamPublic from '../src/routes/team_public.ts';
import newsRoutes from '../src/routes/news.ts';
import articlesRoutes from '../src/routes/articles.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const SECRET = ['d4570', 'public', 'reads', 'fixture', 'only', 'key'].join('-'); // A fixture key; never a service credential.
const THIS_TEST = 'cloudflare-worker/test/authz_public_reads_d4570.test.ts';

const ANON = null;
const AUTHOR = 1;          // wrote the published article and the draft
const DRAFTER = 2;         // wrote only a draft: no public author page
const FOUNDER = 3;         // founds the venture whose jobs and events are listed
const INVESTOR = 4;
const PARTNER = 5;         // an Operating Partner
const ADMIN = 6;
const SUPER = 7;           // the Super Admin
const SIGNED_IN = [AUTHOR, DRAFTER, FOUNDER, INVESTOR, PARTNER, ADMIN, SUPER];
const READERS = [ANON, FOUNDER, INVESTOR, PARTNER, ADMIN, SUPER];

// Published, listed rows carry "Wombat"; every row or field the public must never see carries "Numbat".
const PRIVATE = ['Numbat', 'numbat', 'NUMBAT', '@account.test'];

// The routes this slice verifies, as the ledger keys them.
const ROUTES = {
  public: [
    'GET /api/public/ai-models', 'GET /api/public/ai/models', 'GET /api/public/authors/:userId', 'GET /api/public/changelog',
    'GET /api/public/circles', 'GET /api/public/events', 'GET /api/public/events/:slug', 'GET /api/public/jobs',
    'GET /api/public/jobs/:slug', 'GET /api/public/partners', 'GET /api/public/plans-and-packs', 'GET /api/public/stats',
    'GET /api/public/team',
  ],
  news: ['GET /api/news', 'GET /api/news/:slug'],
  articles: ['GET /api/articles', 'GET /api/articles/:slug', 'GET /api/articles/by-author/:user_id', 'GET /api/articles/sectors'],
};

const pending: Promise<unknown>[] = [];
const ctx: any = { waitUntil(p: Promise<unknown>) { pending.push(p); }, passThroughOnException() {} };
// The Worker's mounts (index.ts), in its order.
const app = new Hono<any>();
app.route('/api/public', eventsPublicRoutes);
app.route('/api/public', jobsPublicRoutes);
app.route('/api/public', circlesPublicRoutes);
app.route('/api/public', publicRoutes);
app.route('/api/public', teamPublic);
app.route('/api/news', newsRoutes);
app.route('/api/articles', articlesRoutes);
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
// A fixed clock (D5614): every stored timestamp is synthetic. Events start far ahead, so "upcoming" holds whenever the
// suite runs; the archive is not read here.
const AT = '2026-11-20T12:00:00.000Z';
const AHEAD = '2099-06-01T15:00:00.000Z';
const AHEAD_END = '2099-06-01T17:00:00.000Z';

function fixture() {
  _resetPublicStatsCache();
  const db = migratedDatabase();
  db.exec(`INSERT INTO users (id, uid, name, display_name, email, role, founder_id, partner_id, is_active, headline, bio, socials) VALUES
    (${AUTHOR},'u-au','Wombat Author','Wombat Author','wombat.author@account.test','founder',NULL,NULL,1,'Wombat headline','Wombat bio','{}'),
    (${DRAFTER},'u-dr','Numbat Drafter','Numbat Drafter','numbat.drafter@account.test','founder',NULL,NULL,1,NULL,NULL,'{}'),
    (${FOUNDER},'u-f','Wombat Founder',NULL,'wombat.founder@account.test','founder',301,NULL,1,NULL,NULL,'{}'),
    (${INVESTOR},'u-inv','Ivy Investor',NULL,'ivy@account.test','investor',NULL,NULL,1,NULL,NULL,'{}'),
    (${PARTNER},'u-op','Opal Partner',NULL,'opal@account.test','partner',NULL,112,1,NULL,NULL,'{}'),
    (${ADMIN},'u-adm','Abe Admin',NULL,'abe@account.test','admin',NULL,NULL,1,NULL,NULL,'{}'),
    (${SUPER},'u-sup','Sue Super',NULL,'sue@account.test','admin',NULL,NULL,1,NULL,NULL,'{}');
  INSERT INTO super_admins (user_id) VALUES (${SUPER});
  INSERT INTO projects (id, uid, name, founder_id) VALUES (20, 'p-w', 'Wombat venture', 301);
  INSERT INTO articles (id, slug, title, subtitle, body_markdown, tags, sector, status, author_user_id, reviewer_user_id,
      rejection_reason, published_at, word_count, read_minutes, created_at, updated_at, excerpt, views) VALUES
    (500, 'wombat-essay', 'Wombat essay', 'Wombat subtitle', 'Wombat public body', '[]', 'fintech', 'published', ${AUTHOR}, ${ADMIN},
      NULL, '${AT}', 300, 2, '${AT}', '${AT}', 'Wombat excerpt', 0),
    (501, 'numbat-draft', 'Numbat draft', 'Numbat subtitle', 'Numbat unpublished body', '[]', 'fintech', 'draft', ${AUTHOR}, NULL,
      NULL, NULL, 10, 1, '${AT}', '${AT}', 'Numbat excerpt', 0),
    (502, 'numbat-review', 'Numbat in review', NULL, 'Numbat body under review', '[]', 'fintech', 'in_review', ${DRAFTER}, ${ADMIN},
      NULL, NULL, 10, 1, '${AT}', '${AT}', NULL, 0),
    (503, 'numbat-rejected', 'Numbat rejected', NULL, 'Numbat rejected body', '[]', 'fintech', 'rejected', ${DRAFTER}, ${ADMIN},
      'Numbat rejection reason', NULL, 10, 1, '${AT}', '${AT}', NULL, 0);
  INSERT INTO job_postings (id, slug, host_user_id, project_id, title, summary, description, status, admin_published, review_notes, created_at, updated_at) VALUES
    (600, 'wombat-engineer', ${FOUNDER}, 20, 'Wombat engineer', 'Wombat summary', 'Wombat description', 'published', 1, 'Numbat review note', '${AT}', '${AT}'),
    (601, 'numbat-unapproved', ${FOUNDER}, 20, 'Numbat unapproved', 'Numbat summary', NULL, 'published', 0, NULL, '${AT}', '${AT}'),
    (602, 'numbat-draft-job', ${FOUNDER}, 20, 'Numbat draft job', 'Numbat summary', NULL, 'draft', 1, NULL, '${AT}', '${AT}');
  INSERT INTO events (id, slug, host_user_id, project_id, type, title, summary, starts_at, ends_at, location_kind, location_url,
      visibility, status, admin_published, review_note, created_at, updated_at) VALUES
    (700, 'wombat-meetup', ${FOUNDER}, 20, 'meetup', 'Wombat meetup', 'Wombat summary', '${AHEAD}', '${AHEAD_END}', 'virtual',
      'https://numbat.test/private-join', 'public', 'published', 1, 'Numbat review note', '${AT}', '${AT}'),
    (701, 'numbat-unapproved-event', ${FOUNDER}, 20, 'meetup', 'Numbat unapproved', NULL, '${AHEAD}', NULL, 'virtual', NULL,
      'public', 'published', 0, NULL, '${AT}', '${AT}'),
    (702, 'numbat-private-event', ${FOUNDER}, 20, 'meetup', 'Numbat private', NULL, '${AHEAD}', NULL, 'virtual', NULL,
      'private', 'published', 1, NULL, '${AT}', '${AT}'),
    (703, 'numbat-draft-event', ${FOUNDER}, 20, 'meetup', 'Numbat draft event', NULL, '${AHEAD}', NULL, 'virtual', NULL,
      'public', 'draft', 1, NULL, '${AT}', '${AT}');
  INSERT INTO circles (id, slug, name, type, tagline, published, created_at, updated_at) VALUES
    (800, 'wombat-circle', 'Wombat circle', 'founder', 'Wombat tagline', 1, '${AT}', '${AT}'),
    (801, 'numbat-circle', 'Numbat circle', 'founder', 'Numbat tagline', 0, '${AT}', '${AT}');
  INSERT INTO team_members (id, slug, name, title, short_bio, published, display_order, created_at, updated_at) VALUES
    (850, 'wombat-member', 'Wombat Member', 'Partner', 'Wombat bio', 1, 1, '${AT}', '${AT}'),
    (851, 'numbat-member', 'Numbat Member', 'Partner', 'Numbat bio', 0, 2, '${AT}', '${AT}');
  INSERT INTO partners (id, uid, name, company, email, specialization, referral_code, referrals_count, status, directory_listed) VALUES
    (900, 'pt-w', 'Wombat Partner', 'Wombat Co', 'wombat.partner@account.test', 'Wombat growth', 'NUMBATREF1', 3, 'active', 1),
    (901, 'pt-n', 'Numbat Unlisted', 'Numbat Co', 'numbat.partner@account.test', 'Numbat', 'NUMBATREF2', 0, 'active', 0),
    (902, 'pt-i', 'Numbat Inactive', 'Numbat Co', 'numbat.inactive@account.test', 'Numbat', 'NUMBATREF3', 0, 'inactive', 1);`);
  const env: any = {
    DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', RATE_LIMITS: memKV(), TOKENS: memKV(),
    APP_URL: 'https://unit.test', PUBLIC_BASE_URL: 'https://unit.test',
  };
  async function call(who: number | null, path: string) {
    const res = await app.fetch(new Request(`https://unit.test${path}`, {
      method: 'GET', headers: who ? { authorization: `Bearer ${sessions[who]}` } : {},
    }), { ...env, RATE_LIMITS: memKV() }, ctx);
    await Promise.all(pending.splice(0));
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, text, json };
  }
  /** Everything a read could change, but for the published article's view counters (its own design). */
  const snapshot = () => JSON.stringify([
    db.prepare('SELECT id, slug, title, status, body_markdown FROM articles ORDER BY id').all(),
    db.prepare('SELECT * FROM job_postings ORDER BY id').all(),
    db.prepare('SELECT * FROM events ORDER BY id').all(),
    db.prepare('SELECT * FROM circles ORDER BY id').all(),
    db.prepare('SELECT * FROM team_members ORDER BY id').all(),
    db.prepare('SELECT * FROM partners ORDER BY id').all(),
    db.prepare('SELECT COUNT(*) AS n FROM admin_audit_log').get(),
  ]);
  return { db, env, call, snapshot };
}

const leaked = (text: string) => PRIVATE.filter((l) => text.includes(l));
/** The same answer for the same input, whoever asks. `views` is a counter the read itself advances. */
const stable = (text: string) => text.replace(/"views":\d+/g, '"views":0');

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

test('#4570 slice 24: the suite covers every route it ledgers, and each is recorded public by design, naming this test', () => {
  for (const [family, routes] of Object.entries(ROUTES)) {
    const ledger = JSON.parse(readFileSync(`scripts/baselines/auth-inventory/%2Fapi%2F${family}.json`, 'utf8'));
    for (const route of routes) {
      assert.ok(ledger[route], `${route} is in the ledger`);
      assert.equal(ledger[route].state, 'public_by_design', `${route} is recorded public by design`);
      assert.equal(ledger[route].kind, 'public_content', `${route} is public content`);
      assert.equal(ledger[route].test, THIS_TEST, `${route} names this suite`);
      assert.match(ledger[route].note, /D4570-p24/, `${route}'s note cites the decision`);
    }
  }
});

// Every read, with what it must show and what it must hide. `show` is a published marker it must carry.
const READS: { route: string; path: string; status?: number; show?: string }[] = [
  { route: 'GET /api/public/events', path: '/api/public/events', show: 'Wombat meetup' },
  { route: 'GET /api/public/events/:slug', path: '/api/public/events/wombat-meetup', show: 'Wombat meetup' },
  { route: 'GET /api/public/jobs', path: '/api/public/jobs', show: 'Wombat engineer' },
  { route: 'GET /api/public/jobs/:slug', path: '/api/public/jobs/wombat-engineer', show: 'Wombat engineer' },
  { route: 'GET /api/public/circles', path: '/api/public/circles', show: 'Wombat circle' },
  { route: 'GET /api/public/team', path: '/api/public/team', show: 'Wombat Member' },
  { route: 'GET /api/public/partners', path: '/api/public/partners', show: 'Wombat Partner' },
  { route: 'GET /api/public/authors/:userId', path: `/api/public/authors/${AUTHOR}`, show: 'Wombat essay' },
  { route: 'GET /api/news', path: '/api/news', show: 'Wombat essay' },
  { route: 'GET /api/news/:slug', path: '/api/news/wombat-essay', show: 'Wombat public body' },
  { route: 'GET /api/articles', path: '/api/articles', show: 'Wombat essay' },
  { route: 'GET /api/articles/:slug', path: '/api/articles/wombat-essay', show: 'Wombat public body' },
  { route: 'GET /api/articles/by-author/:user_id', path: `/api/articles/by-author/${AUTHOR}`, show: 'Wombat essay' },
  { route: 'GET /api/articles/sectors', path: '/api/articles/sectors' },
  { route: 'GET /api/public/stats', path: '/api/public/stats' },
  { route: 'GET /api/public/ai-models', path: '/api/public/ai-models' },
  { route: 'GET /api/public/ai/models', path: '/api/public/ai/models' },
  { route: 'GET /api/public/plans-and-packs', path: '/api/public/plans-and-packs' },
  { route: 'GET /api/public/changelog', path: '/api/public/changelog' },
];

test('#4570 slice 24: every read answers the same to no session and to any signed-in role, shows its published rows and nothing private', async () => {
  const f = fixture();
  const before = f.snapshot();
  for (const r of READS) {
    const anon = await f.call(ANON, r.path);
    assert.equal(anon.status, r.status ?? 200, `${r.route}: ${anon.status} ${anon.text.slice(0, 160)}`);
    if (r.show) assert.ok(anon.text.includes(r.show), `${r.route} shows its published row`);
    assert.deepEqual(leaked(anon.text), [], `${r.route} answers a private row or field to no session`);
    for (const who of READERS.slice(1) as number[]) {
      const res = await f.call(who, r.path);
      assert.equal(stable(res.text), stable(anon.text), `${r.route}: a session (user ${who}) widened or changed the answer`);
    }
  }
  assert.equal(f.snapshot(), before, 'a public read changed a row');
});

test('#4570 slice 24: an unpublished, unapproved, private, unlisted or inactive row is the unknown one\'s 404 by slug, to every caller', async () => {
  const f = fixture();
  const hidden: { route: string; real: string; missing: string }[] = [
    { route: 'GET /api/public/events/:slug (unapproved)', real: '/api/public/events/numbat-unapproved-event', missing: '/api/public/events/no-such-event' },
    { route: 'GET /api/public/events/:slug (private)', real: '/api/public/events/numbat-private-event', missing: '/api/public/events/no-such-event' },
    { route: 'GET /api/public/events/:slug (draft)', real: '/api/public/events/numbat-draft-event', missing: '/api/public/events/no-such-event' },
    { route: 'GET /api/public/jobs/:slug (unapproved)', real: '/api/public/jobs/numbat-unapproved', missing: '/api/public/jobs/no-such-job' },
    { route: 'GET /api/public/jobs/:slug (draft)', real: '/api/public/jobs/numbat-draft-job', missing: '/api/public/jobs/no-such-job' },
    { route: 'GET /api/news/:slug (draft)', real: '/api/news/numbat-draft', missing: '/api/news/no-such-article' },
    { route: 'GET /api/news/:slug (in review)', real: '/api/news/numbat-review', missing: '/api/news/no-such-article' },
    { route: 'GET /api/news/:slug (rejected)', real: '/api/news/numbat-rejected', missing: '/api/news/no-such-article' },
    { route: 'GET /api/articles/:slug (draft)', real: '/api/articles/numbat-draft', missing: '/api/articles/no-such-article' },
    { route: 'GET /api/articles/:slug (rejected)', real: '/api/articles/numbat-rejected', missing: '/api/articles/no-such-article' },
    { route: 'GET /api/public/authors/:userId (drafts only)', real: `/api/public/authors/${DRAFTER}`, missing: '/api/public/authors/9999' },
  ];
  for (const h of hidden) {
    for (const who of [ANON, AUTHOR, DRAFTER, ADMIN, SUPER]) {
      const real = await f.call(who, h.real);
      const none = await f.call(who, h.missing);
      assert.equal(real.status, 404, `${h.route}: user ${who} got ${real.status} ${real.text.slice(0, 120)}`);
      assert.deepEqual([real.status, real.text], [none.status, none.text], `${h.route}: user ${who} can tell the row exists`);
      assert.deepEqual(leaked(real.text), []);
    }
  }
  // By author, the drafter's page lists nothing; the author's lists only the published essay.
  for (const who of [ANON, DRAFTER, ADMIN]) {
    assert.deepEqual((await f.call(who, `/api/articles/by-author/${DRAFTER}`)).json.items, [], `user ${who}: a draft listed by author`);
    const mine = await f.call(who, `/api/articles/by-author/${AUTHOR}`);
    assert.deepEqual(mine.json.items.map((i: any) => i.slug), ['wombat-essay'], `user ${who}: the author's draft listed`);
  }
});

test('#4570 slice 24: the lists hold only what the public may see, and the private fields of a published row stay out', async () => {
  const f = fixture();
  const events = await f.call(ANON, '/api/public/events');
  assert.deepEqual(events.json.events.map((e: any) => e.slug), ['wombat-meetup']);
  assert.equal(events.json.total, 1, 'the count matches the rows a visitor may see');
  assert.equal(events.json.events[0].location_url, null, 'a virtual event\'s join link is never public');
  const event = await f.call(ANON, '/api/public/events/wombat-meetup');
  assert.equal(event.json.event.location_url, null);
  assert.equal(event.json.event.review_note, undefined, 'the review note is an admin field');

  const jobs = await f.call(ANON, '/api/public/jobs');
  assert.deepEqual(jobs.json.jobs.map((j: any) => j.slug), ['wombat-engineer']);
  const job = await f.call(ANON, '/api/public/jobs/wombat-engineer');
  for (const k of ['review_notes', 'admin_published', 'published_at']) assert.equal(job.json.job[k], undefined, `a job's ${k} is private`);

  assert.deepEqual((await f.call(ANON, '/api/public/circles')).json.circles.map((c: any) => c.slug ?? c.id), ['wombat-circle']);
  const team = await f.call(ANON, '/api/public/team');
  assert.deepEqual(team.json.members.map((m: any) => m.slug), ['wombat-member']);
  assert.equal(team.json.count, 1);

  const partners = await f.call(ANON, '/api/public/partners');
  assert.deepEqual(partners.json.partners.map((p: any) => p.slug), ['pt-w'], 'only an active, listed partner');
  for (const p of partners.json.partners) {
    for (const k of ['email', 'referral_code', 'id']) assert.equal(p[k], undefined, `a partner's ${k} is never listed`);
  }

  for (const path of ['/api/news', '/api/articles']) {
    const list = await f.call(ANON, path);
    assert.deepEqual(list.json.items.map((i: any) => i.slug), ['wombat-essay'], `${path}: only the published article`);
    assert.equal(list.json.total, 1, `${path}: the count matches the published rows`);
  }
  for (const path of ['/api/news/wombat-essay', '/api/articles/wombat-essay']) {
    const one = await f.call(ANON, path);
    for (const k of ['rejection_reason', 'reviewer_user_id', 'author_email', 'publish_at_set_by']) {
      assert.equal(one.json[k], undefined, `${path}: ${k} is private`);
    }
  }

  const stats = await f.call(ANON, '/api/public/stats');
  assert.deepEqual(Object.keys(stats.json).sort(), ['companies', 'deals_scored', 'funds', 'members_verified', 'partners', 'spinouts', 'users']);
  assert.ok(Object.values(stats.json).every((v) => typeof v === 'number'), 'the home page\'s figures are counts only');
  assert.equal(stats.json.members_verified, 1, 'a verified member is an active, listed partner');

  const aiModels = await f.call(ANON, '/api/public/ai-models');
  assert.ok(aiModels.json.models.length > 0);
  for (const m of aiModels.json.models) assert.deepEqual(Object.keys(m).sort(), ['feature', 'model', 'name', 'provider'], 'only the safe fields');

  outbound.splice(0);
  const changelog = await f.call(ANON, '/api/public/changelog');
  assert.deepEqual(changelog.json, { entries: [] }, 'an unreadable release feed is an empty changelog, never an error');
  assert.ok(outbound.length >= 1 && outbound.every((o) => /^GET https:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+\/releases/.test(o)),
    `the changelog reads only its release feed: ${outbound.join(', ')}`);
  outbound.splice(0);
});
