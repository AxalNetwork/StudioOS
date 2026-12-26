/**
 * D8770-p6 (#8770): a template's palette and faces survive Keep. Every case reads the real library
 * (`templateLibrary.LIBRARY`, seeded as production seeds it), never a made-up theme.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import deckTemplates, { __resetSeedForTest } from '../src/routes/deck_templates.ts';
import decks, { sanitizeImageUrl } from '../src/routes/decks.ts';
import deckNew from '../src/routes/deck_new.ts';
import deckBrandKit from '../src/routes/deck_brand_kit.ts';
import { contentHash, sanitizeTheme } from '../src/services/decks/slideModel.ts';
import { ensureProjectMembershipSchema } from '../src/services/projectAccess.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { LIBRARY, FONT_LICENCES } from '../src/services/decks/templateLibrary.ts';
import { themeColoursOf } from '../src/services/decks/slideModel.ts';
import { BRAND_FONTS, TEMPLATE_FONTS, fontPairOf } from '../src/services/decks/brandFonts.ts';
import { contrast } from '../src/services/decks/designSystem.ts';

const JWT_SECRET = 'synthetic-8770-only-not-a-real-credential'.repeat(2);
const BRAND = { kind: 'brand', background: { color: '#112233', image_url: null }, fonts: { display: 'Merriweather', body: 'Work Sans' } };
const DRAWN = ['ground', 'surface', 'ink', 'muted', 'hairline', 'accent'];
const lc = (v: string) => v.toLowerCase();

async function world(locks: string[] = []) {
  __resetSeedForTest();
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  loadSchema(db);
  db.prepare("INSERT INTO users(id, role, founder_id, name, email, is_active, subscription_tier) VALUES (2, 'founder', 100, 'Synthetic Founder', 'f@example.invalid', 1, 'studio')").run();
  db.exec("INSERT INTO projects(id,name,founder_id) VALUES (1,'Synthetic venture',100)");
  for (const part of locks) db.prepare('INSERT INTO deck_brand_locks (project_id, part, locked_by) VALUES (1, ?, 2)').run(part);
  const env: any = { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development' };
  await ensureProjectMembershipSchema(env);
  const app = new Hono<any>().route('/api/decks', deckTemplates).route('/api/decks', deckNew).route('/api/decks', deckBrandKit).route('/api/decks', decks);
  app.onError((err, c) => c.json({ detail: err.message }, (AUTH_ERROR_STATUSES[err.message] || 500) as any));
  const jwt = await new SignJWT({ user_id: 2 }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await app.request(path, { method, headers: { Authorization: `Bearer ${jwt}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, env);
    return { status: r.status, body: await r.json() as any };
  };
  /** The venture's version before the template, on its brand kit. */
  const reset = (theme: unknown) => { db.exec('DELETE FROM pitch_decks; DELETE FROM pitch_deck_proposals'); db.prepare("INSERT INTO pitch_decks(id,project_id,version,slides,title,is_current,theme_json) VALUES (7,1,1,'[]','Deck',1,?)").run(JSON.stringify(theme)); };
  const keep = async (uid: string, theme: unknown = BRAND) => {
    reset(theme);
    const a = await call('POST', `/api/decks/templates/${uid}/apply`, { project_id: 1 });
    assert.equal(a.status, 200, `${uid}: ${JSON.stringify(a.body)}`);
    const k = await call('POST', `/api/decks/proposals/${a.body.proposal.id}/keep`);
    assert.equal(k.status, 200, uid);
    return k.body;
  };
  return { db, call, keep };
}

test('each of the 24 templates keeps its colours, chart colours and faces through Keep', async () => {
  const w = await world();
  await w.call('GET', '/api/decks/templates');
  assert.equal(LIBRARY.length, 24);
  for (const t of LIBRARY) {
    const { deck } = await w.keep(t.uid);
    for (const k of [...DRAWN, 'accent_ink']) assert.equal(deck.theme.colours[k], lc(t.theme.colours[k]), `${t.name}: ${k}`);
    assert.deepEqual(deck.theme.chart, t.theme.chart.map(lc), `${t.name}: chart`);
    assert.deepEqual(deck.theme.fonts, { display: t.theme.fonts.display, body: t.theme.fonts.body }, `${t.name}: fonts`);
    assert.ok(contrast(deck.theme.colours.accent_ink, deck.theme.colours.accent) >= 4.5, `${t.name}: words on the accent read`);
  }
});

test('applying the brand kit to a kept template draws the brand, not the template', async () => {
  const w = await world();
  await w.call('GET', '/api/decks/templates');
  w.db.prepare("INSERT INTO deck_brand_kits (project_id, display_font, body_font, palette_json) VALUES (1, 'Merriweather', 'Work Sans', ?)")
    .run(JSON.stringify({ ground: '#ffffff', ink: '#111111', accent: '#5b21b6' }));
  const { deck } = await w.keep(LIBRARY[0].uid);
  assert.ok(themeColoursOf(deck.theme), 'the template is drawn first');
  const r = await w.call('POST', `/api/decks/${deck.id}/apply-brand`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.deck.theme.kind, r.body.deck.theme.fonts], ['brand', { display: 'Merriweather', body: 'Work Sans' }]);
  assert.deepEqual([r.body.deck.theme.colours, r.body.deck.theme.chart], [undefined, undefined]);
});

test('a locked palette or font pair keeps the version\'s, and the other part still comes from the template', async () => {
  const t = LIBRARY.find((x) => x.name === 'Kitchen Table')!, other = LIBRARY.find((x) => x.name === 'Patch Bay')!;
  const p = await world(['palette']); await p.call('GET', '/api/decks/templates');
  const brand = await p.keep(t.uid);
  assert.deepEqual([brand.deck.theme.kind, brand.deck.theme.colours, brand.deck.theme.chart], ['brand', undefined, undefined], 'the brand colours draw');
  assert.equal(brand.deck.theme.fonts.display, 'Lora'); assert.deepEqual(brand.brand_locks_kept.map((x: any) => x.part), ['palette']);
  const held = await p.keep(t.uid, { ...other.theme, kind: 'neutral_dark' });
  assert.equal(held.deck.theme.colours.accent, lc(other.theme.colours.accent), 'a palette kept earlier is the version\'s own'); assert.deepEqual(held.deck.theme.chart, other.theme.chart.map(lc));
  // Same kind, no background on either: the palettes alone differ, so the lock still has something to keep.
  const twin = await p.keep(t.uid, { ...LIBRARY.find((x) => x.name === 'Quiet Start')!.theme });
  assert.deepEqual(twin.brand_locks_kept.map((x: any) => x.part), ['palette']); assert.equal(twin.deck.theme.colours.ground, '#ffffff');
  const f = await world(['fonts']); await f.call('GET', '/api/decks/templates');
  const kept = await f.keep(t.uid); assert.deepEqual(kept.deck.theme.fonts, BRAND.fonts); assert.equal(kept.deck.theme.colours.ground, '#f4ede0');
});

test('a save sends the kept palette back unchanged, and a named theme drops it', async () => {
  const w = await world(); await w.call('GET', '/api/decks/templates');
  const { deck } = await w.keep(LIBRARY[0].uid);
  const same = await w.call('PUT', `/api/decks/${deck.id}`, { slides: deck.slides, theme: deck.theme, model_version: 2 });
  assert.equal(same.status, 200, JSON.stringify(same.body)); assert.deepEqual((same.body.deck ?? same.body).theme.colours, deck.theme.colours);
  const plain = sanitizeTheme({ kind: 'neutral_light', background: null }, sanitizeImageUrl); assert.deepEqual(plain, { kind: 'neutral_light', background: null });
});

test('the palette is whole or absent: only six-digit hex values are kept, and an older theme hashes as it did', async () => {
  const good = { ground: '#FFFFFF', surface: '#FAFAFA', ink: '#111111', muted: '#555555', hairline: '#DDDDDD', accent: '#2F5D50' };
  assert.deepEqual(themeColoursOf({ colours: { ...good, extra: 'x' } }), { colours: Object.fromEntries(Object.entries(good).map(([k, v]) => [k, lc(v)])) });
  for (const k of DRAWN) for (const bad of [undefined, null, 'red', '#fff', '#12345g', 'url(x)', '#111111;x', 5]) assert.equal(themeColoursOf({ colours: { ...good, [k]: bad } }), null, `${k} ${bad}`);
  assert.equal(themeColoursOf({ colours: { ...good, accent_ink: 'white' } })!.colours.accent_ink, undefined);
  for (const chart of [[], ['#111111', 'red'], Array(13).fill('#111111'), '#111111']) assert.equal(themeColoursOf({ colours: good, chart })!.chart, undefined);
  assert.equal(themeColoursOf({ chart: ['#111111'] }), null, 'no chart colours without a palette');
  const older = { kind: 'neutral_light', background: null, fonts: { display: 'Lora', body: 'Inter' } };
  assert.equal(JSON.stringify(sanitizeTheme(older, sanitizeImageUrl)), JSON.stringify(older));
  assert.notEqual(await contentHash([], older), await contentHash([], { ...older, colours: good }), 'two looks are two versions');
});

test('the faces a deck keeps are the brand kit\'s and the library\'s, and the kit\'s own list did not grow', () => {
  const used = [...new Set(LIBRARY.flatMap((t) => [t.theme.fonts.display, t.theme.fonts.body]))];
  assert.deepEqual([...TEMPLATE_FONTS].sort(), used.filter((f) => !(BRAND_FONTS as readonly string[]).includes(f)).sort());
  for (const f of TEMPLATE_FONTS) assert.equal(FONT_LICENCES[f].licence, 'OFL-1.1', f);
  assert.equal(fontPairOf({ display: 'Fraunces', body: 'Inter' }), null);
  for (const fonts of [{ display: 'Comic Sans MS', body: 'Inter' }, { display: 'Fraunces', body: 'x;}' }]) assert.equal((sanitizeTheme({ kind: 'brand', fonts }, sanitizeImageUrl) as any).fonts, undefined);
});
