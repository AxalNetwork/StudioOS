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
 *   · the template's example (the fictional company and its figures) never reaches the proposal, and an apply
 *     body carrying it is ignored, so neither Keep path saves it in the version;
 *   · a proposal row written before the migration (theme_json null) keeps D898's base theme on Keep;
 *   · after a template Keep, the editor's explicit theme choice is the next version's theme.
 *
 *   · D8770-p5 (Q5 = A): the kept theme records the template's uid, name and the time; the venture reads it,
 *     a reader outside and a new template do not, and choosing another theme drops it.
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
import decks, { proposeFill, publicDeckOf, rowToDeck, sanitizeImageUrl } from '../src/routes/decks.ts';
import deckNew from '../src/routes/deck_new.ts';
import { contentHash, sanitizeTheme } from '../src/services/decks/slideModel.ts';
import { applyBrand, sanitizeBrandKit } from '../src/services/decks/brandKit.ts';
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
const storedTheme = (w: W) => JSON.parse(String((w.db.prepare('SELECT theme_json FROM pitch_decks WHERE project_id = 1 AND is_current = 1').get() as any).theme_json));
/** The kept theme as it is drawn. D8770-p5 also records where it came from; its own tests read that from `storedTheme`. */
const keptTheme = (w: W) => { const { origin, ...drawn } = storedTheme(w); void origin; return drawn; };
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

// Task 11 (#8770 acceptance 1): the example stays in the preview. The apply route reads `project_id` only, so a body
// carrying example cards, a company or a theme changes nothing, and neither Keep path puts the example in the version.
test('an apply body carrying the example is ignored, and neither Keep path saves the example in the version', async () => {
  const example = { project_id: 1, slides: [{ layout: 'statement', title: EXAMPLE_COMPANY, blocks: [H('S', '$540k MRR, 38% up', { c1: 2, c2: 11, r1: 2, r2: 5 })] }],
    title: `${EXAMPLE_COMPANY} seed deck`, example: true, theme: { kind: 'forest' } };
  for (const path of ['keep', 'keep-slides'] as const) {
    const w = await world();
    const a = await call(w, 'POST', '/api/decks/templates/tpl_fx_kitchen/apply', example);
    assert.equal(a.status, 200);
    const proposal = w.db.prepare('SELECT slides, theme_json, title FROM pitch_deck_proposals WHERE id = ?').get(a.body.proposal.id) as any;
    assert.deepEqual(JSON.parse(proposal.theme_json), lower(TEMPLATE_THEME), `${path}: the template's theme, not the body's`);
    const k = await call(w, 'POST', `/api/decks/proposals/${a.body.proposal.id}/${path}`, path === 'keep' ? undefined : { all: true, save: true });
    assert.equal(k.status, 200, JSON.stringify(k.body));
    const v = w.db.prepare('SELECT slides, title, theme_json FROM pitch_decks WHERE project_id = 1 AND is_current = 1').get() as any;
    const saved = `${v.slides}${v.title}${v.theme_json}`;
    assert.ok(!saved.includes(EXAMPLE_COMPANY), `${path}: no fictional company in the saved version`);
    assert.ok(!/\d+(\.\d+)?\s*(%|k|m|K|M)\b|\$\d/.test(v.slides), `${path}: no example figure in the saved cards`);
    assert.equal(JSON.parse(v.theme_json).kind, 'neutral_light', `${path}: the body's theme never reaches the version`);
  }
});

// Task 12: a proposal written before the migration has no theme_json (the column is nullable with no default). Keep
// is D898's: the base version's theme, with no theme_applied and no kept list.
test('a proposal row written before the migration keeps the base theme on Keep (D898 fallback)', async () => {
  const w = await world(['fonts', 'palette', 'logo']);
  // The pre-migration INSERT shape: every column but theme_json.
  const cols = (w.db.prepare('PRAGMA table_info(pitch_deck_proposals)').all() as any[]).map(c => c.name);
  assert.ok(cols.includes('theme_json'));
  const legacy = w.db.prepare(`INSERT INTO pitch_deck_proposals (project_id, base_deck_id, slides, title, method_id, created_by)
    VALUES (1, 7, ?, 'Legacy', 'template:tpl_fx_kitchen', 2)`).run(JSON.stringify([{ layout: 'statement', title: 'Old', blocks: [] }]));
  const id = Number(legacy.lastInsertRowid);
  assert.equal((w.db.prepare('SELECT theme_json FROM pitch_deck_proposals WHERE id = ?').get(id) as any).theme_json, null);
  const k = await call(w, 'POST', `/api/decks/proposals/${id}/keep`);
  assert.equal(k.status, 200, JSON.stringify(k.body));
  assert.equal(k.body.theme_applied, undefined);
  assert.equal(k.body.brand_locks_kept, undefined, 'nothing is listed when no template theme was applied');
  assert.deepEqual(keptTheme(w), lower(BASE_THEME));
});

// Task 12: a theme kept from a template is a starting point. The editor's later explicit choice (PUT with `theme`,
// D898's versionMetaOf) is saved as the next version's theme, and the template's is not re-applied over it.
test('after a template Keep, an explicit theme chosen in the editor is the next version\'s theme', async () => {
  const w = await world();
  const a = await call(w, 'POST', '/api/decks/templates/tpl_fx_kitchen/apply', { project_id: 1 });
  const k = await call(w, 'POST', `/api/decks/proposals/${a.body.proposal.id}/keep`);
  assert.equal(k.status, 200);
  const kept = w.db.prepare('SELECT id, version, slides FROM pitch_decks WHERE project_id = 1 AND is_current = 1').get() as any;
  assert.equal(keptTheme(w).kind, 'neutral_light');
  const chosen = { kind: 'ocean', fonts: { display: 'Inter', body: 'Inter' } };
  const put = await call(w, 'PUT', `/api/decks/${kept.id}`, { model_version: 2, slides: JSON.parse(kept.slides), theme: chosen });
  assert.ok(put.status === 200 || put.status === 201, JSON.stringify(put.body));
  const now = w.db.prepare('SELECT version, theme_json FROM pitch_decks WHERE project_id = 1 AND is_current = 1').get() as any;
  assert.ok(Number(now.version) > Number(kept.version), 'saved as a new version');
  assert.deepEqual(JSON.parse(now.theme_json), lower(chosen));
});

const ORIGIN = { template_uid: 'tpl_fx_kitchen', name: 'Synthetic Kitchen' };
async function keptFromTemplate(locks: Array<'fonts' | 'palette' | 'logo'> = [], path = 'keep', before: (w: W) => void = () => {}) {
  const w = await world(locks);
  const a = await call(w, 'POST', '/api/decks/templates/tpl_fx_kitchen/apply', { project_id: 1 });
  before(w);
  const k = await call(w, 'POST', `/api/decks/proposals/${a.body.proposal.id}/${path}`, path === 'keep' ? undefined : { all: true, save: true });
  assert.equal(k.status, 200);
  return { w, k };
}

const KEPT = new Date('2026-12-23T12:00:00.000Z');
test('p5: both Keep paths record the template, its name and when, and the deck read says so', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: KEPT });
  for (const path of ['keep', 'keep-slides']) {
    const { w, k } = await keptFromTemplate(['palette'], path);
    const { kept_at, ...origin } = storedTheme(w).origin;
    assert.deepEqual(origin, ORIGIN, path);
    assert.equal(kept_at, KEPT.toISOString());
    assert.deepEqual(k.body.deck.theme.origin, { ...ORIGIN, kept_at });
  }
});

test('p5: a fill with no template, and a template that is gone, record nothing', async () => {
  const w = await world();
  const p = await proposeFill(w.env, { id: 7, project_id: 1, title: 'Deck' }, [{ layout: 'statement', title: 'x', blocks: [] }], 'yc_seed', 2);
  assert.equal((await call(w, 'POST', `/api/decks/proposals/${p.id}/keep`)).status, 200);
  assert.equal('origin' in storedTheme(w), false);
  const gone = await keptFromTemplate([], 'keep', (x) => { x.db.exec("DELETE FROM deck_templates WHERE uid = 'tpl_fx_kitchen'"); });
  assert.equal('origin' in storedTheme(gone.w), false);
  assert.deepEqual(keptTheme(gone.w), lower(TEMPLATE_THEME), 'the theme itself still applies');
});

test('p5: a save that keeps the theme keeps where it came from; another theme, or the brand kit, drops it', async () => {
  const { w, k } = await keptFromTemplate();
  const deck = k.body.deck;
  const saved = await call(w, 'PUT', `/api/decks/${deck.id}`, { slides: deck.slides, model_version: 2, title: 'Deck', theme: deck.theme });
  assert.equal(saved.status, 200);
  assert.deepEqual(storedTheme(w).origin, deck.theme.origin);
  const again = await call(w, 'PUT', `/api/decks/${saved.body.id}`, { slides: deck.slides, model_version: 2, title: 'Deck', theme: { kind: 'sand', background: null } });
  assert.equal(again.status, 200);
  assert.equal('origin' in storedTheme(w), false);
  assert.equal('origin' in applyBrand(deck.theme, null, sanitizeBrandKit({})).theme, false);
});

test('p5: a reader outside the venture and a template saved from the deck never carry it', async () => {
  const { w } = await keptFromTemplate();
  const row = w.db.prepare('SELECT * FROM pitch_decks WHERE project_id = 1 AND is_current = 1').get() as any;
  assert.equal(rowToDeck(row).theme.origin.name, ORIGIN.name);
  // The deck's own title starts as "<venture> — <template>" (D1535) and is the founder's to change, so it is not part of this.
  assert.doesNotMatch(JSON.stringify(publicDeckOf(row)), /tpl_fx_kitchen|kept_at|"origin"/);
  assert.deepEqual(publicDeckOf(row).theme, lower(TEMPLATE_THEME));
  const t = await call(w, 'POST', `/api/decks/${row.id}/save-as-template`, { name: 'Ours' });
  assert.equal(t.status, 201);
  const made = w.db.prepare('SELECT structure_json, theme_json FROM deck_templates WHERE uid = ?').get(t.body.template.uid) as any;
  assert.doesNotMatch(made.structure_json + made.theme_json, /tpl_fx_kitchen|Synthetic Kitchen|kept_at/);
});

test('p5: it is stored whole or not at all, and never changes the content hash', async () => {
  const at = '2026-11-26T09:00:00.000Z';
  const theme = (origin: unknown) => sanitizeTheme({ ...TEMPLATE_THEME, origin }, sanitizeImageUrl) as any;
  assert.deepEqual(theme({ ...ORIGIN, kept_at: at, extra: 'x' }).origin, { ...ORIGIN, kept_at: at });
  for (const bad of [null, 'x', {}, { ...ORIGIN }, { ...ORIGIN, kept_at: 'soon' }, { ...ORIGIN, kept_at: '2026-99-99T00:00:00Z' }, { ...ORIGIN, name: ' ', kept_at: at }, { ...ORIGIN, template_uid: '<b>', kept_at: at }]) {
    assert.equal('origin' in theme(bad), false, JSON.stringify(bad));
  }
  assert.equal(await contentHash([], theme({ ...ORIGIN, kept_at: at })), await contentHash([], theme(null)));
});
