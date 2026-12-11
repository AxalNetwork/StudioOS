/**
 * D8770-p4 (#8770, owner answer Q4 = A) — Theme-on-Keep.
 *
 *   · applying a template writes its theme on the proposal (migration 202612100157), and Keep makes it the
 *     new version's theme; the response says so and lists no lock when none is set;
 *   · a locked brand-kit part wins: fonts, palette (kind and background) and logo corner stay the
 *     version's, and each is listed with D1572's sentence; a locked part the template would not change
 *     is not listed;
 *   · the review's "keep and save" (`keep-slides` with `save`, D897) applies it the same way;
 *   · any other fill (no template theme) keeps the base version's theme, as D898 did;
 *   · the template's example (the fictional company and its figures) never reaches the proposal.
 *
 * The real migrated schema in memory (loadSchema, D4133). Synthetic accounts and decks only.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/theme_on_keep_8770.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import deckTemplates, { __resetSeedForTest } from '../src/routes/deck_templates.ts';
import decks, { proposeFill, sanitizeImageUrl } from '../src/routes/decks.ts';
import deckNew from '../src/routes/deck_new.ts';
import { sanitizeTheme } from '../src/services/decks/slideModel.ts';
import { ATTESTATION } from '../src/services/decks/templates.ts';
import { lockedLine, type BrandLocks } from '../src/services/decks/brandLocks.ts';
import { themeForKeep } from '../src/services/decks/templateTheme.ts';
import { ensureProjectMembershipSchema } from '../src/services/projectAccess.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';

const JWT_SECRET = 'synthetic-8770-only-not-a-real-credential'.repeat(2);
const EXAMPLE_COMPANY = 'Larder Lane'; // frontend/src/pages/raise/pitch/templateExamples.js

const TEMPLATE_THEME = {
  kind: 'neutral_light', background: { color: '#F4EDE0' },
  fonts: { display: 'Lora', body: 'Inter' },
  chrome: { page_number: true, logo_corner: false },
};
const BASE_THEME = {
  kind: 'brand', background: { color: '#112233' },
  fonts: { display: 'Merriweather', body: 'Work Sans' },
  chrome: { page_number: true, logo_corner: true },
};

const H = (id: string, text: string, grid: any, style = 'heading') => ({ id, kind: 'text', style, text, grid });
function template() {
  const statement = (card: string) => ({ card, title: `[${card}]`, layout: 'statement', blocks: [H('S', `[${card} in a line]`, { c1: 2, c2: 11, r1: 2, r2: 5 })], notes: '[Say it.]' });
  const cards = ['title', 'problem', 'why_now', 'solution', 'traction', 'market', 'competition', 'round', 'use_of_funds', 'cap_table'].map(statement);
  return {
    contract: 'deck_template/1', uid: 'tpl_fx_kitchen', name: 'Synthetic Kitchen', description: 'A synthetic editorial story.', stage: 'seed',
    audience_tags: ['seed_fund'], deck_audience: 'seed_fund', style: 'editorial', swatch: 'cream', length: 'full', aspect: '16:9', card_count: cards.length,
    theme: TEMPLATE_THEME, cards, pending_cards: [],
    provenance: { origin: 'original', prompt_id: 'TPL-07', authored_by: 'test', reviewed_by: null, attestation: ATTESTATION },
  };
}

async function world(locks: Array<'fonts' | 'palette' | 'logo'> = []) {
  __resetSeedForTest();
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  loadSchema(db);
  db.prepare('INSERT INTO users(id, role, founder_id, name, email, is_active, subscription_tier) VALUES (?, ?, ?, ?, ?, 1, ?)')
    .run(2, 'founder', 100, 'Synthetic Admin', 'f@example.invalid', 'studio');
  db.exec("INSERT INTO projects(id,name,founder_id) VALUES (1,'Synthetic venture',100)");
  db.prepare("INSERT INTO pitch_decks(id,project_id,version,slides,title,is_current,theme_json) VALUES (7,1,1,?,'Deck',1,?)")
    .run(JSON.stringify([{ layout: 'statement', title: 'Problem', blocks: [H('S', 'Our own words', { c1: 2, c2: 11, r1: 2, r2: 5 })] }]), JSON.stringify(BASE_THEME));
  for (const part of locks) db.prepare('INSERT INTO deck_brand_locks (project_id, part, locked_by) VALUES (1, ?, 2)').run(part);
  const t = template();
  db.prepare(
    `INSERT INTO deck_templates (uid, scope, owner_id, name, description, stage, audience_tags, deck_audience, style, swatch, card_count, structure_json, theme_json, provenance_json)
     VALUES (?, 'hq', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(t.uid, t.name, t.description, t.stage, JSON.stringify(t.audience_tags), t.deck_audience, t.style, t.swatch, t.card_count, JSON.stringify(t), JSON.stringify(t.theme), JSON.stringify(t.provenance));
  const env: any = { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development' };
  await ensureProjectMembershipSchema(env);
  const app = new Hono<any>().route('/api/decks', deckTemplates).route('/api/decks', deckNew).route('/api/decks', decks);
  app.onError((err, c) => c.json({ detail: err.message }, (AUTH_ERROR_STATUSES[err.message] || 500) as any));
  return { db, env, app };
}
type W = Awaited<ReturnType<typeof world>>;
async function call(w: W, method: string, path: string, body?: unknown) {
  const jwt = await new SignJWT({ user_id: 2 }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const r = await w.app.request(path, { method, headers: { Authorization: `Bearer ${jwt}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, w.env);
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
}
const keptTheme = (w: W) => JSON.parse(String((w.db.prepare('SELECT theme_json FROM pitch_decks WHERE project_id = 1 AND is_current = 1').get() as any).theme_json));
/** The theme as the Worker stores it (sanitizeTheme lower-cases colours and fills the chrome and background shapes). */
const lower = (t: any) => JSON.parse(JSON.stringify(sanitizeTheme(t, sanitizeImageUrl)));

test('apply puts the template theme on the proposal, and Keep makes it the version\'s theme (no lock)', async () => {
  // Mutations: apply passing no theme → the theme_json assert fails; Keep using the base theme → the kept-theme assert fails.
  const w = await world();
  const a = await call(w, 'POST', '/api/decks/templates/tpl_fx_kitchen/apply', { project_id: 1 });
  assert.equal(a.status, 200);
  const row = w.db.prepare('SELECT theme_json FROM pitch_deck_proposals WHERE id = ?').get(a.body.proposal.id) as any;
  assert.deepEqual(JSON.parse(row.theme_json), lower(TEMPLATE_THEME));
  const k = await call(w, 'POST', `/api/decks/proposals/${a.body.proposal.id}/keep`);
  assert.equal(k.status, 200);
  assert.equal(k.body.theme_applied, true);
  assert.deepEqual(k.body.brand_locks_kept, []);
  assert.deepEqual(keptTheme(w), lower(TEMPLATE_THEME));
  assert.equal(w.db.prepare('SELECT COUNT(*) AS n FROM pitch_deck_proposals').get().n, 0, 'the proposal is gone after Keep');
});

test('locked fonts, palette and logo win on Keep and are listed with the brand-kit sentence', async () => {
  // Mutation: themeForKeep ignoring locks → every part assert fails; the list dropped → the kept assert fails.
  const w = await world(['fonts', 'palette', 'logo']);
  const a = await call(w, 'POST', '/api/decks/templates/tpl_fx_kitchen/apply', { project_id: 1 });
  const k = await call(w, 'POST', `/api/decks/proposals/${a.body.proposal.id}/keep`);
  assert.equal(k.status, 200);
  const t = keptTheme(w);
  assert.deepEqual(t.fonts, BASE_THEME.fonts, 'locked fonts stay the brand kit\'s');
  assert.equal(t.kind, 'brand', 'a locked palette keeps the brand colours');
  assert.deepEqual(t.background, { color: '#112233', image_url: null });
  assert.equal(t.chrome.logo_corner, true, 'a locked logo keeps its corner');
  assert.equal(t.chrome.page_number, true, 'an unlocked chrome setting still comes from the template');
  assert.deepEqual(k.body.brand_locks_kept.map((x: any) => x.part), ['fonts', 'palette', 'logo']);
  for (const x of k.body.brand_locks_kept) {
    assert.equal(x.by, 'Synthetic Admin');
    assert.equal(x.line, lockedLine(x.part, 'Synthetic Admin'));
  }
});

test('a locked part the template would not change is not listed; an unlocked part still applies', () => {
  const locks: BrandLocks = { fonts: { part: 'fonts', by: 'A', at: 'x' }, palette: null, logo: null };
  const same = themeForKeep({ ...TEMPLATE_THEME, fonts: BASE_THEME.fonts }, BASE_THEME, locks);
  assert.deepEqual(same.kept, []);
  assert.equal(same.theme?.kind, 'neutral_light', 'the unlocked palette comes from the template');
  const none = themeForKeep(null, BASE_THEME, locks);
  assert.deepEqual(none, { theme: BASE_THEME, kept: [] });
  const noBaseFonts = themeForKeep(TEMPLATE_THEME, { kind: 'brand' }, locks);
  assert.equal(noBaseFonts.theme?.fonts, undefined, 'with fonts locked and none on the version, the template fonts are not applied');
});

test('any other fill keeps the base version\'s theme on Keep, as D898 did', async () => {
  const w = await world(['fonts']);
  const p = await proposeFill(w.env, { id: 7, project_id: 1, title: 'Filled' }, [{ layout: 'statement', title: 'X', blocks: [] }], 'fill:project', 2);
  assert.equal((w.db.prepare('SELECT theme_json FROM pitch_deck_proposals WHERE id = ?').get(p.id) as any).theme_json, null);
  const k = await call(w, 'POST', `/api/decks/proposals/${p.id}/keep`);
  assert.equal(k.status, 200);
  assert.equal(k.body.theme_applied, undefined);
  assert.deepEqual(keptTheme(w), lower(BASE_THEME));
});

test('the template\'s example never reaches the proposal', async () => {
  const w = await world();
  const a = await call(w, 'POST', '/api/decks/templates/tpl_fx_kitchen/apply', { project_id: 1 });
  const row = w.db.prepare('SELECT slides, theme_json, title FROM pitch_deck_proposals WHERE id = ?').get(a.body.proposal.id) as any;
  const all = `${row.slides}${row.theme_json}${row.title}`;
  assert.ok(!all.includes(EXAMPLE_COMPANY), 'no fictional company');
  assert.ok(!/\d+(\.\d+)?\s*(%|k|m|K|M)\b|\$\d/.test(row.slides), 'no figure in the cards');
});

test('keep-slides with save (the review page) applies the template theme the same way, locks listed', async () => {
  // Mutation: keep-slides back to the base theme → the kind and fonts asserts fail.
  const w = await world(['fonts']);
  const a = await call(w, 'POST', '/api/decks/templates/tpl_fx_kitchen/apply', { project_id: 1 });
  const k = await call(w, 'POST', `/api/decks/proposals/${a.body.proposal.id}/keep-slides`, { all: true, save: true });
  assert.equal(k.status, 200, JSON.stringify(k.body));
  assert.equal(k.body.theme_applied, true);
  assert.deepEqual(k.body.brand_locks_kept.map((x: any) => x.part), ['fonts']);
  const t = keptTheme(w);
  assert.equal(t.kind, 'neutral_light', 'the template palette applies where it is not locked');
  assert.deepEqual(t.fonts, BASE_THEME.fonts, 'locked fonts stay');
});
