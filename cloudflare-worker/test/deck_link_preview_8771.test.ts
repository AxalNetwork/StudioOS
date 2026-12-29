/**
 * D8771 part 4 (#8771; PTX08) — one version, three ways out: the investor link's preview, the link itself and the
 * investor copy of the export carry the same cards, and none of them the private note.
 *
 * The preview (`POST /api/decks/:id/preflight/link-cards`) is held to what `GET /api/decks/share/:token` serves,
 * including a quote or a logo the venture recorded consent for. Synthetic names only.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/deck_link_preview_8771.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import deckShareActions from '../src/routes/deck_share_actions.ts';
import deckSlideAnalytics from '../src/routes/deck_slide_analytics.ts';
import deckInvestorLinks from '../src/routes/deck_investor_links.ts';
import deckPreflight from '../src/routes/deck_preflight.ts';
import decks, { effectiveSlidesFor, printDeckOf } from '../src/routes/decks.ts';

const JWT_SECRET = 'unit-test-jwt-secret-d8771-link-preview-0123456789';
const ADMIN = 1, FOUNDER = 3, OTHER = 4, PLAIN_ADMIN = 9;
const P = 5, OTHER_P = 6, DECK = 6, PAT = 7, SAM = 8;
const LOGO = `logo_${'a'.repeat(24)}`;
const grid = { c1: 1, r1: 1, c2: 6, r2: 2 };
const text = (value: string) => [{ key: 'body', label: 'Body', kind: 'paragraph', value, source: 'data' }];
// Four cards as stored: one hidden, one with a private note, one with a quote and a customer logo.
const SLIDES = [
  { uid: 'cover', title: 'Kestrel Labs', fields: text('Seed round') },
  { uid: 'later', hidden: true, title: 'Later', fields: text('Synthetic, not ready.') },
  { uid: 'proof', title: 'Customers', blocks: [
    { id: 'q', kind: 'text', element: 'interview_quote', session_uid: 'sess-1', text: 'Synthetic quote.', grid },
    { id: 'l', kind: 'image', element: 'logo_wall', logo_key: LOGO, image_url: 'https://img.example.test/logo.png', alt: 'Synthetic customer', grid: { ...grid, r1: 3, r2: 4 } },
  ] },
  { uid: 'ask', title: 'The Ask', notes: 'Private: the lead has not confirmed yet.', fields: text('Synthetic ask') },
];

function fixture() {
  // #8437: the schema is built once per run (_schema_once.mjs); each test still loads its own fresh copy.
  const db = loadSchema(new DatabaseSync(':memory:', { enableForeignKeyConstraints: false }));
  const u = db.prepare('INSERT INTO users (id, role, name, email, is_active, founder_id) VALUES (?, ?, ?, ?, 1, ?)');
  u.run(ADMIN, 'admin', 'Ada Admin', 'ada@example.test', null);
  u.run(FOUNDER, 'founder', 'Fay Founder', 'fay@example.test', 1001);
  u.run(OTHER, 'founder', 'Oz Other', 'oz@example.test', 1002);
  u.run(PLAIN_ADMIN, 'admin', 'Al Admin', 'al@example.test', null);
  const ss = db.prepare("INSERT INTO user_sessions (user_id, jti, factor, created_at) VALUES (?, ?, 'totp', datetime('now'))");
  for (const id of [ADMIN, FOUNDER, OTHER, PLAIN_ADMIN]) ss.run(id, `j-${id}`);
  db.prepare('INSERT INTO super_admins (user_id) VALUES (?)').run(ADMIN);
  db.exec(`INSERT INTO projects (id, name, founder_id, sector, stage) VALUES (${P}, 'Kestrel Labs', 1001, 'Fintech', 'seed'), (${OTHER_P}, 'Other', 1002, 'Health', 'seed')`);
  db.prepare('INSERT INTO pitch_decks (id, project_id, version, slides, title, is_current, created_at) VALUES (?, ?, 2, ?, ?, 1, ?)')
    .run(DECK, P, JSON.stringify(SLIDES), 'Seed deck', '2026-10-21 09:00:00');
  db.prepare("INSERT INTO raise_prospects (id, uid, project_id, name, firm) VALUES (?, 'p-7', ?, 'Pat Partner', 'Fund A'), (?, 'p-8', ?, 'Sam Second', 'Fund B')").run(PAT, P, SAM, P);
  return db;
}

const app = new Hono<any>();
app.route('/api/decks', deckSlideAnalytics);
app.route('/api/decks', deckInvestorLinks);
app.route('/api/decks', deckPreflight);
app.route('/api/decks', decks);
app.route('/api/decks', deckShareActions);
app.onError((err: any, c) => {
  const s = AUTH_ERROR_STATUSES[String(err?.message || '')];
  if (s) return c.json({ detail: err.message }, s);
  throw err;
});
async function req(db: DatabaseSync, method: string, path: string, as: number | null = null, body?: unknown) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (as) {
    const role = as === ADMIN || as === PLAIN_ADMIN ? 'admin' : 'founder';
    headers.Authorization = `Bearer ${await new SignJWT({ user_id: as, role, jti: `j-${as}` }).setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET))}`;
  }
  const res = await app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, { JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db) } as any);
  return { status: res.status, body: await res.json().catch(() => null) as any };
}
const tokenOf = (sharePath: string) => sharePath.replace('/share/deck/', '');
const make = (db: DatabaseSync, body: Record<string, unknown> = {}) => req(db, 'POST', `/api/decks/${DECK}/investor-links`, ADMIN, { prospect_id: PAT, expires_days: 14, ...body });
/** Open a link as its reader, and answer the view id the heartbeat names. */
async function open(db: DatabaseSync, made: any) {
  const r = await req(db, 'GET', `/api/decks/share/${tokenOf(made.body.share_path)}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return Number(r.body.view_id);
}
const row = (db: DatabaseSync) => db.prepare('SELECT * FROM pitch_decks WHERE id = ?').get(DECK) as any;
const permit = (db: DatabaseSync) => {
  db.exec(`INSERT INTO discovery_interviews (id, project_id, interviewee_name, quote_consent) VALUES (1, ${P}, 'Synthetic', 1);
    INSERT INTO interview_sessions (uid, project_id, interview_id, consent_status, consent_at, created_by_user_id, channel) VALUES ('sess-1', ${P}, 1, 'given', '2026-10-01', ${FOUNDER}, 'in_person');
    INSERT INTO deck_logos (project_id, logo_key, customer_name, image_uid, permitted, permitted_at, permission_reference) VALUES (${P}, '${LOGO}', 'Synthetic', 'img-1', 1, '2026-10-01', 'Synthetic letter')`);
};
const preview = async (db: DatabaseSync, as = ADMIN) => req(db, 'POST', `/api/decks/${DECK}/preflight/link-cards`, as, {});
const served = async (db: DatabaseSync) => {
  const made = await make(db);
  const r = await req(db, 'GET', `/api/decks/share/${tokenOf(made.body.share_path)}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
};
const blocks = (slides: any[]) => slides.find((s) => s.uid === 'proof').blocks.map((b: any) => b.id);

test('1. the preview is the card list the link serves, with a consented quote and logo, and without them once withdrawn', async () => {
  const db = fixture();
  permit(db);
  let seen = (await preview(db)).body;
  let sent = await served(db);
  assert.deepEqual(blocks(sent.slides), ['q', 'l'], 'the link sends both');
  assert.deepEqual(seen.slides, sent.slides, 'and the preview shows both');
  assert.deepEqual([seen.version, sent.frozen.version], [2, 2]);

  db.exec("UPDATE discovery_interviews SET quote_consent = 0; UPDATE deck_logos SET permitted = 0");
  seen = (await preview(db)).body; sent = await served(db);
  assert.deepEqual(blocks(sent.slides), []);
  assert.deepEqual(seen.slides, sent.slides);
});

test('2. the investor copy, the preview and the link carry the same cards in the same order, and no private note', async () => {
  const db = fixture();
  const seen = (await preview(db)).body.slides;
  const sent = (await served(db)).slides;
  const exported = await effectiveSlidesFor({ DB: d1Over(db) } as any, row(db), { kind: 'export' });
  const printed = printDeckOf(row(db), { notes: false, sources: true } as any);
  const order = ['cover', 'proof', 'ask'];
  for (const [name, list] of Object.entries({ seen, sent, exported, printed: printed.slides })) assert.deepEqual((list as any[]).map((s) => s.uid), order, name);
  for (const [name, what] of Object.entries({ seen, sent, printed })) assert.doesNotMatch(JSON.stringify(what), /Private:/, name);
  const working = printDeckOf(row(db), { notes: true, sources: true } as any);
  assert.deepEqual(working.slides.map((s: any) => s.uid), order);
  assert.match(JSON.stringify(working), /Private:/, 'only the working copy carries it');
});

test('3. looking uses no view and makes no link, and another founder cannot look', async () => {
  const db = fixture();
  assert.equal((await preview(db)).status, 200);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM pitch_deck_share_tokens').get() as any).n, 0);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM deck_share_views').get() as any).n, 0);
  const no = await preview(db, OTHER);
  assert.equal(no.status, 403);
  assert.equal(no.body.slides, undefined);
});
