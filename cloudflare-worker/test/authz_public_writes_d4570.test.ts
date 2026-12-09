// #4570 slice 25 (S1 of #4554) — public writes and public single reads, on the real Worker.
//
// Twenty ledger routes that answer without a session, asked through `worker.fetch` on the fully migrated schema:
//
//   Public writes (anonymous or any session):
//     POST /api/contact                              an enquiry from the contact form
//     POST /api/client-error                         a browser error beacon (logged, never stored)
//     POST /api/track                                a batch of first-party funnel events
//     POST /api/newsletter/subscribe                 a newsletter signup (double opt-in)
//     POST /api/brand/landing/:slug/waitlist         a visitor joins a published landing page's waitlist
//     POST /api/brand/landing/:slug/view             a published landing page's view counter
//   Public single reads:
//     GET /api/brand/landing/:slug, /api/brand/p/:site/:page, /api/brand/templates
//     GET /api/health, /api/payments/config, /api/personas/taxonomy, /api/influencer/tiers,
//         /api/founder/cadence/starters, /api/imports/angellist/template.csv, /api/imports/portfolio/template.csv
//     GET /api/follows/status                        the follower count (a session adds only its own `following`)
//     GET /api/connectors/public/calendly/:userId    a member's shared Calendly booking link (both mounts)
//     GET /api/integrations/public/calendly/:userId
//   And one optional-auth read that is a venture's own:
//     GET /api/grow/ads                              a campaign's ad spend: the venture's members only
//
// For every write: it stores only what the caller sent, under the record the server chose (a body never names the
// owner, project, landing page, user or status it lands on), a session never changes what is stored, the answer
// names no stored address, id or other record, and a page that is not published takes nothing.
// For every read: an anonymous caller and every signed-in role get the same body (a session only adds the
// caller's own state), and no private field appears: no draft preview token, no unpublished page, no secret,
// no follower identity, no stored integration credential, no hidden tier field.
//
//   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
//     --test cloudflare-worker/test/authz_public_writes_d4570.test.ts
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';
import worker from '../src/index.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const SECRET = ['d4570', 'public', 'writes', 'fixture', 'only', 'signing', 'key'].join('-'); // A fixture key; never a service credential.
const STRIPE_SECRET = ['sk', 'test', 'd4570', 'never', 'returned'].join('_'); // A fixture; asserted absent from every answer.
const STRIPE_PUBLISHABLE = ['pk', 'test', 'd4570', 'publishable'].join('_');
const CALENDLY_TOKEN = ['calendly', 'access', 'token', 'd4570'].join('-'); // stored in a config row; never returned.

const FOUNDER = 1, OTHER_FOUNDER = 2, INVESTOR = 3, PARTNER = 4, ADMIN = 5, SUPER = 6;
const SIGNED_IN = [FOUNDER, OTHER_FOUNDER, INVESTOR, PARTNER, ADMIN, SUPER];
const WHO: Record<number, string> = {
  [FOUNDER]: 'the venture\'s founder', [OTHER_FOUNDER]: 'another founder', [INVESTOR]: 'an investor',
  [PARTNER]: 'an Operating Partner', [ADMIN]: 'an admin', [SUPER]: 'the Super Admin',
};
// Markers a leak check can find. None is a real person, company or address.
const DRAFT = 'Numbat draft headline', PREVIEW = 'numbat-preview-token-0123456789';
const PRIVATE_EMAILS = ['fay@example.test', 'olu@example.test', 'ivy@example.test', 'opal@example.test', 'abe@example.test', 'sue@example.test'];

let db: any, env: any;
const sessions: Record<number, string> = {};
const pending: Promise<unknown>[] = [];
const ctx: any = { waitUntil(p: Promise<unknown>) { pending.push(p); }, passThroughOnException() {} };
let realFetch: typeof fetch;
const outbound: string[] = [];

const jwt = (claims: Record<string, unknown>) =>
  new SignJWT(claims).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('30m').sign(new TextEncoder().encode(SECRET));

async function call(path: string, who?: number, method = 'GET', body?: unknown) {
  const read = method === 'GET';
  const res = await worker.fetch(new Request(`https://unit.test${path}`, {
    method, redirect: 'manual',
    headers: {
      ...(who ? { authorization: `Bearer ${sessions[who]}` } : {}),
      ...(read ? {} : { 'content-type': 'application/json' }),
      'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Chrome/120 d4570-fixture',
      'CF-Connecting-IP': '203.0.113.25',
    },
    body: read ? undefined : (typeof body === 'string' ? body : JSON.stringify(body ?? {})),
  // A fresh limiter per request: this suite is about what each route takes and gives, not its bucket.
  }), { ...env, RATE_LIMITS: memKV() }, ctx);
  await Promise.all(pending.splice(0));
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: res.status, text, json, type: res.headers.get('content-type') };
}

const rows = (sql: string) => db.prepare(sql).all() as any[];
const count = (sql: string) => Number((db.prepare(sql).get() as any).n);
/** A route's body with nothing private in it. */
const noPrivate = (text: string, label: string) => {
  for (const marker of [DRAFT, PREVIEW, STRIPE_SECRET, CALENDLY_TOKEN, ...PRIVATE_EMAILS]) {
    assert.ok(!text.includes(marker), `${label}: the answer carries ${marker}`);
  }
};

before(async () => {
  db = migratedDatabase();
  db.exec(`INSERT INTO users (id, uid, name, email, role, founder_id, partner_id, is_active) VALUES
    (${FOUNDER},'u-f','Fay Founder','fay@example.test','founder',101,NULL,1),
    (${OTHER_FOUNDER},'u-of','Olu Other','olu@example.test','founder',102,NULL,1),
    (${INVESTOR},'u-inv','Ivy Investor','ivy@example.test','investor',NULL,NULL,1),
    (${PARTNER},'u-op','Opal Partner','opal@example.test','partner',NULL,112,1),
    (${ADMIN},'u-adm','Abe Admin','abe@example.test','admin',NULL,NULL,1),
    (${SUPER},'u-sup','Sue Super','sue@example.test','admin',NULL,NULL,1);
  INSERT INTO super_admins (user_id) VALUES (${SUPER});
  INSERT INTO projects (id, uid, name, founder_id) VALUES (20,'p-n','Numbat venture',101), (30,'p-else','Elsewhere venture',102);
  INSERT INTO brand_sites (project_id, slug) VALUES (20,'numbat');
  INSERT INTO landing_pages (id, project_id, slug, page_slug, name, headline, published, views_count, preview_token, archived_at) VALUES
    (500, 20, 'numbat-live', 'home', 'Home', 'Numbat public headline', 1, 7, '${PREVIEW}', NULL),
    (501, 20, 'numbat-draft', 'draft', 'Draft', '${DRAFT}', 0, 0, NULL, NULL),
    (502, 20, 'numbat-gone', 'gone', 'Gone', 'Numbat archived headline', 1, 3, NULL, '2026-11-01 00:00:00'),
    (503, 30, 'elsewhere-live', 'home', 'Home', 'Elsewhere public headline', 1, 0, NULL, NULL);
  INSERT INTO segment_profiles (key, name, profile, status, who) VALUES
    ('d4570-active', 'Numbat open segment', 'founder', 'active', 'People building a company'),
    ('d4570-retired', 'Numbat retired segment', 'founder', 'retired', 'never shown');
  INSERT OR REPLACE INTO influencer_tier_defaults (tier, position, percentage_bps, duration_invoices, offer_budget_cents, currency, updated_by, updated_at) VALUES
    ('affiliate_creator', 1, 2000, 12, 98765, 'USD', ${ADMIN}, '2026-11-20 10:00:00');
  INSERT INTO integrations (uid, user_id, provider_key, status, auth_type, credentials_enc, config_json) VALUES
    ('int-cal', ${PARTNER}, 'calendly', 'active', 'oauth2', '${CALENDLY_TOKEN}', '{"booking_url":"https://calendly.com/opal-partner/intro","default_event_type_name":"Intro call","access_token":"${CALENDLY_TOKEN}"}'),
    ('int-cal-off', ${INVESTOR}, 'calendly', 'revoked', 'oauth2', NULL, '{"booking_url":"https://calendly.com/ivy/old"}');
  INSERT INTO follows (follower_user_id, entity_type, entity_id) VALUES (${INVESTOR}, 'project', 20), (${PARTNER}, 'project', 20);
  INSERT INTO grow_campaigns (id, uid, project_id, name, goal, status, created_by) VALUES
    (900, 'camp-n', 20, 'Numbat launch', 'signups', 'active', ${FOUNDER}),
    (901, 'camp-else', 30, 'Elsewhere launch', 'signups', 'active', ${OTHER_FOUNDER});`);
  env = {
    DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', RATE_LIMITS: memKV(), TOKENS: memKV(),
    APP_URL: 'https://unit.test', STRIPE_SECRET_KEY: STRIPE_SECRET, STRIPE_PUBLISHABLE_KEY: STRIPE_PUBLISHABLE,
  };
  realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: any, init: any = {}) => {
    outbound.push(`${init?.method ?? 'GET'} ${String(url instanceof Request ? url.url : url)}`);
    return Response.json({ ok: true });
  }) as typeof fetch;
  for (const id of SIGNED_IN) sessions[id] = await jwt({ user_id: id });
});

after(() => { if (realFetch) globalThis.fetch = realFetch; db?.close(); removeMigratedDatabases(); });

test('#4570 slice 25: the contact form stores only what was typed, under no account, and answers with a reference alone', async () => {
  for (const who of [undefined, FOUNDER, ADMIN]) {
    const before = count('SELECT COUNT(*) AS n FROM contact_submissions');
    const res = await call('/api/contact', who, 'POST', {
      name: 'Numbat Visitor', email: 'visitor@example.test', subject: 'A question', message: 'A question long enough to send.',
      intent: 'general',
      // Fields the form never sends: none may decide what is stored.
      id: 1, uid: 'chosen-uid', user_id: OTHER_FOUNDER, kind: 'support', notified_at: '2026-01-01', ip_hash: 'chosen',
    });
    assert.equal(res.status, 200, `${who ? WHO[who] : 'anonymous'}: ${res.text.slice(0, 160)}`);
    assert.deepEqual(Object.keys(res.json).sort(), ['ok', 'reference'], 'the answer is a reference, nothing more');
    assert.ok(!res.text.includes('visitor@example.test'), 'the answer echoes the address');
    noPrivate(res.text, 'contact');
    assert.equal(count('SELECT COUNT(*) AS n FROM contact_submissions'), before + 1);
    const row = db.prepare('SELECT * FROM contact_submissions WHERE uid = ?').get(res.json.reference) as any;
    assert.ok(row, 'the stored row is the one the reference names');
    assert.notEqual(row.uid, 'chosen-uid', 'a body chose the stored uid');
    assert.notEqual(row.ip_hash, 'chosen', 'a body chose the stored ip hash');
    assert.equal(row.notified_at, null, 'a body set the notified stamp');
    assert.equal(row.email, 'visitor@example.test');
  }
  // A honeypot answer stores nothing.
  const before = count('SELECT COUNT(*) AS n FROM contact_submissions');
  const trap = await call('/api/contact', undefined, 'POST', { hp: 'bot', name: 'x', email: 'bot@example.test', subject: 'x', message: 'spam spam spam' });
  assert.deepEqual([trap.status, trap.json], [200, { ok: true }]);
  assert.equal(count('SELECT COUNT(*) AS n FROM contact_submissions'), before);
});

test('#4570 slice 25: a client error beacon and a funnel batch are 204 with no body, and store no identity a caller names', async () => {
  for (const who of [undefined, FOUNDER]) {
    const beacon = await call('/api/client-error', who, 'POST', { scope: 'numbat', message: 'boom', user_id: OTHER_FOUNDER });
    assert.deepEqual([beacon.status, beacon.text], [204, ''], 'the beacon answers 204 with no body');
  }
  const before = count('SELECT COUNT(*) AS n FROM funnel_events');
  const res = await call('/api/track', FOUNDER, 'POST', {
    events: [
      { event: 'landing_view', anon_id: 'anon-d4570-0001', path: '/start?token=secret-magic-link#frag', user_id: OTHER_FOUNDER, email: 'olu@example.test' },
      { event: 'not_on_the_list', anon_id: 'anon-d4570-0002' },
    ],
  });
  assert.deepEqual([res.status, res.text], [204, ''], 'the batch answers 204 with no body');
  const stored = rows(`SELECT * FROM funnel_events WHERE anon_id LIKE 'anon-d4570-%'`);
  assert.equal(count('SELECT COUNT(*) AS n FROM funnel_events'), before + 1, 'only the allowlisted event is stored');
  assert.equal(stored.length, 1);
  assert.equal(stored[0].path, '/start', 'the query string and fragment are stripped');
  assert.ok(!JSON.stringify(stored[0]).includes('olu@example.test'), 'a body field the sink does not take was stored');
  assert.ok(!Object.keys(stored[0]).includes('user_id'), 'the sink keeps no account');
  assert.equal(stored[0].browser, 'chrome', 'only a coarse browser family is kept');
});

test('#4570 slice 25: a newsletter signup gives one answer, stores no account a session or body names, and echoes nothing', async () => {
  const answers = new Set<string>();
  for (const who of [undefined, INVESTOR]) {
    const res = await call('/api/newsletter/subscribe', who, 'POST', {
      email: `reader-${who ?? 'anon'}@example.test`, topics: [], user_id: OTHER_FOUNDER, status: 'confirmed', source: 'admin',
    });
    assert.equal(res.status, 200, res.text);
    answers.add(res.text);
    assert.ok(!res.text.includes('@example.test'), 'the answer echoes the address');
    const row = db.prepare('SELECT * FROM newsletter_subscribers WHERE email = ?').get(`reader-${who ?? 'anon'}@example.test`) as any;
    assert.ok(row);
    assert.equal(row.status, 'pending', 'a body chose the status: double opt-in skipped');
    assert.equal(row.user_id, null, 'a session or a body attached an account');
    assert.equal(row.source, 'website', 'a body chose the source');
  }
  // An address already confirmed gets the same answer, so a signup never tells whether someone is subscribed.
  db.exec(`INSERT INTO newsletter_subscribers (uid, email, status) VALUES ('ns-c', 'confirmed@example.test', 'confirmed')`);
  answers.add((await call('/api/newsletter/subscribe', undefined, 'POST', { email: 'confirmed@example.test' })).text);
  assert.equal(answers.size, 1, 'a new, a signed-in and an already confirmed signup answer differently');
});

test('#4570 slice 25: a landing waitlist lands on the published page the slug names, never where a body points, and echoes nothing', async () => {
  for (const who of [undefined, OTHER_FOUNDER]) {
    const email = `lead-${who ?? 'anon'}@example.test`;
    const res = await call('/api/brand/landing/numbat-live/waitlist', who, 'POST', {
      email, name: 'A Lead', audience: 'investor',
      // Fields that would move the lead: none may.
      project_id: 30, landing_page_id: 503, crm_status: 'promoted', promoted_at: '2026-01-01',
    });
    assert.deepEqual([res.status, res.json], [200, { ok: true }], `${who ? WHO[who] : 'anonymous'}: ${res.text}`);
    const row = db.prepare('SELECT * FROM waitlist_signups WHERE email = ?').get(email) as any;
    assert.deepEqual([row.project_id, row.landing_page_id], [20, 500], 'a body moved the lead to another venture or page');
    assert.equal(row.promoted_at, null, 'a body set the lead\'s promotion');
    assert.notEqual(row.crm_status, 'promoted', 'a body set the lead\'s status');
    const contact = db.prepare('SELECT project_id, landing_page_id FROM contacts WHERE email = ?').get(email) as any;
    assert.deepEqual([contact.project_id, contact.landing_page_id], [20, 500], 'the Contacts lead went elsewhere');
  }
  // A draft, an archived and an unknown page take nothing; a repeat is the same success with no second row.
  const before = count('SELECT COUNT(*) AS n FROM waitlist_signups');
  for (const slug of ['numbat-draft', 'numbat-gone', 'no-such-page']) {
    const res = await call(`/api/brand/landing/${slug}/waitlist`, undefined, 'POST', { email: 'late@example.test' });
    assert.equal(res.status, 404, slug);
    noPrivate(res.text, `waitlist ${slug}`);
  }
  const again = await call('/api/brand/landing/numbat-live/waitlist', undefined, 'POST', { email: 'lead-anon@example.test' });
  assert.deepEqual([again.status, again.json], [200, { ok: true, duplicate: true }]);
  assert.equal(count('SELECT COUNT(*) AS n FROM waitlist_signups'), before);
});

test('#4570 slice 25: a view counts only on a published page, and answers the same for every page', async () => {
  const views = (id: number) => Number((db.prepare('SELECT views_count AS n FROM landing_pages WHERE id = ?').get(id) as any).n);
  const [live, draft, gone] = [views(500), views(501), views(502)];
  const answers = new Set<string>();
  for (const slug of ['numbat-live', 'numbat-draft', 'numbat-gone', 'no-such-page']) {
    const res = await call(`/api/brand/landing/${slug}/view`, undefined, 'POST', {});
    assert.equal(res.status, 200, slug);
    answers.add(res.text);
  }
  assert.equal(answers.size, 1, 'the view answer tells a published page from a draft or an unknown one');
  assert.deepEqual([views(500), views(501), views(502)], [live + 1, draft, gone], 'a draft or an archived page counted a view');
});

test('#4570 slice 25: the public reads give every caller the same body, and no private field', async () => {
  const READS = [
    '/api/brand/landing/numbat-live', '/api/brand/p/numbat/home', '/api/brand/templates',
    '/api/health', '/api/payments/config', '/api/personas/taxonomy', '/api/influencer/tiers', '/api/founder/cadence/starters',
    '/api/imports/angellist/template.csv', '/api/imports/portfolio/template.csv',
    '/api/connectors/public/calendly/4', '/api/integrations/public/calendly/4',
  ];
  for (const path of READS) {
    const anon = await call(path);
    assert.equal(anon.status, 200, `${path}: ${anon.text.slice(0, 160)}`);
    noPrivate(anon.text, path);
    for (const who of SIGNED_IN) {
      const res = await call(path, who);
      assert.deepEqual([res.status, res.text], [anon.status, anon.text], `${path}: ${WHO[who]} gets another body`);
    }
  }
  // The published page carries its public copy and nothing of the draft's; the preview token stays private.
  const page = await call('/api/brand/landing/numbat-live');
  assert.equal(page.json.headline, 'Numbat public headline');
  assert.ok(!('preview_token' in page.json), 'the public page carries a preview_token key');
  // A draft, an archived and another site's page are each the unknown page's 404, to every caller.
  for (const path of ['/api/brand/landing/numbat-draft', '/api/brand/landing/numbat-gone', '/api/brand/p/numbat/draft', '/api/brand/p/numbat/gone', '/api/brand/p/numbat/no-such']) {
    for (const who of [undefined, FOUNDER, ADMIN]) {
      const res = await call(path, who);
      assert.equal(res.status, 404, `${path}: ${who ? WHO[who] : 'anonymous'}`);
      noPrivate(res.text, path);
    }
  }
  // Health names which bindings and secrets are set, never a value; payments names only the publishable key.
  const health = await call('/api/health');
  assert.equal(health.json.status, 'ok');
  assert.ok(!health.text.includes(SECRET), 'health carries the signing key');
  const pay = await call('/api/payments/config');
  assert.deepEqual(Object.keys(pay.json).sort(), ['mode', 'publishable_key']);
  // Only active segments, and the tier answer drops the offer budget and who set it.
  const personas = await call('/api/personas/taxonomy');
  const listed = personas.json.personas.map((p: any) => p.id);
  assert.ok(listed.includes('d4570-active'), 'an active segment is missing');
  assert.ok(!listed.includes('d4570-retired') && !personas.text.includes('Numbat retired'), 'a retired segment is listed');
  const tiers = await call('/api/influencer/tiers');
  assert.deepEqual(Object.keys(tiers.json.tiers[0]).sort(), ['currency', 'duration_invoices', 'label', 'percentage_bps', 'tier']);
  assert.ok(!tiers.text.includes('98765'), 'the tier answer carries the offer budget');
  // The Calendly read gives the shared link and its name, never the stored config or credential; an inactive one is 404.
  const cal = await call('/api/integrations/public/calendly/4');
  assert.deepEqual(cal.json, { booking_url: 'https://calendly.com/opal-partner/intro', event_type_name: 'Intro call' });
  for (const path of ['/api/integrations/public/calendly/3', '/api/connectors/public/calendly/3', '/api/integrations/public/calendly/99']) {
    const res = await call(path);
    assert.equal(res.status, 404, path);
    assert.ok(!res.text.includes('calendly.com/ivy'), `${path}: an inactive link is named`);
  }
});

test('#4570 slice 25: the follower count is public, and a session adds only whether the caller follows', async () => {
  const anon = await call('/api/follows/status?entity_type=project&entity_id=20');
  assert.deepEqual([anon.status, anon.json], [200, { following: false, followers: 2 }]);
  for (const who of SIGNED_IN) {
    const res = await call('/api/follows/status?entity_type=project&entity_id=20', who);
    assert.deepEqual(res.json, { following: who === INVESTOR || who === PARTNER, followers: 2 }, WHO[who]);
    noPrivate(res.text, `follows ${WHO[who]}`);
    assert.ok(!res.text.includes('Ivy') && !res.text.includes('Opal'), 'the answer names a follower');
  }
});

test('#4570 slice 25: a campaign\'s ad spend is the venture\'s own: no session 401, an outsider 403 naming nothing, another venture\'s campaign 404', async () => {
  const path = '/api/grow/ads?project=20&campaign=camp-n';
  assert.equal((await call(path)).status, 401);
  for (const who of [OTHER_FOUNDER, INVESTOR]) {
    const res = await call(path, who);
    assert.equal(res.status, 403, `${WHO[who]}: ${res.text.slice(0, 120)}`);
    assert.ok(!res.text.includes('Numbat'), `${WHO[who]}: the refusal names the campaign`);
  }
  // Another venture's campaign under this venture's id is the unknown campaign's 404, even for its founder.
  assert.equal((await call('/api/grow/ads?project=20&campaign=camp-else', FOUNDER)).status, 404);
  const own = await call(path, FOUNDER);
  assert.equal(own.status, 200, own.text.slice(0, 160));
  assert.equal(own.json.campaign.name, 'Numbat launch');
  assert.ok(!('id' in own.json.campaign && own.json.campaign.id !== undefined), 'the answer carries the internal campaign id');
});
