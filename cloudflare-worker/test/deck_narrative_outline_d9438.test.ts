/**
 * D9438 (#9438) — the narrative build takes New deck's outline, and can save a
 * venture's first version.
 *
 * 1. `POST /api/decks/narrative/outline` and `/narrative/build` take `outline`,
 *    `length`, `round_ref` and `exclude` as `/api/decks/generate` does, and plan
 *    the founder's cards in their order (`cardsForOutline`). The outline and the
 *    build read the same body, so the quote holds; a changed outline is a stale
 *    quote. A figure, a bad length, a foreign round or a bad exclusion is refused
 *    before anything is written.
 * 2. `PUT /api/decks/:id` on a build's version, for a venture with no current
 *    version, saves it as the first (`firstFromBuild`, and `insertVersion` with
 *    no base writing while no version is current). Any other non-current row is
 *    still a 409.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { cardsForOutline, notDrawn, notEvidenced } from '../src/services/decks/narrativeBuild.ts';
import { standardOutline } from '../src/services/decks/newDeck.ts';
import { D1GenRuntime } from '../src/services/decks/genRuntime.ts';
import { admitStatus } from '../src/services/decks/genRooms.ts';
import deckNarrative, { LEFT_OUT_ON_NEW_DECK, leaveOut } from '../src/routes/deck_narrative.ts';
import deckAreas from '../src/routes/deck_areas.ts';
import decks from '../src/routes/decks.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { withThrownResponses } from '../src/util/thrownResponse.ts';
import { loadSchema } from './_schema_once.mjs';
import { fullRecords, sparseRecords } from './fixtures/pitchStoryFixtures.ts';

// ---- the cut from an outline -----------------------------------------------------------

test('cardsForOutline: the founder\'s cards in their order and titles; a card named twice once; unproven and undrawn cards left out, each saying why', () => {
  const rows = [
    { card: 'market', title: 'Where we play', purpose: 'The room.' },
    { card: 'title', title: 'Kestrel', purpose: 'The venture.', message: 'Ledgers that read themselves.' },
    { card: 'market', title: 'Again', purpose: 'Twice.' },
    { card: 'every_figure', title: 'Every figure', purpose: 'The appendix.' },
  ];
  const cut = cardsForOutline('seed', rows, fullRecords().items as any);
  // Mutation checked: plan the stage's arc instead → title comes first and twelve cards are planned; this fails.
  assert.deepEqual(cut.cards.map((c) => [c.card, c.title]), [['market', 'Where we play'], ['title', 'Kestrel']]);
  assert.equal(cut.cards[1].why, 'Ledgers that read themselves.', 'the row\'s message, else its purpose');
  assert.equal(cut.cards[0].why, 'The room.');
  assert.deepEqual(cut.left_out, [{ card: 'every_figure', title: 'Every figure', line: notDrawn('Every figure') }]);

  const sparse = cardsForOutline('pre_seed', [{ card: 'problem', title: 'The pain', purpose: 'Why.' }, { card: 'title', title: 'Kestrel', purpose: 'x' }], sparseRecords().items as any);
  // Mutation checked: keep a card whose proof is missing → problem is planned and this fails.
  assert.deepEqual(sparse.cards.map((c) => c.card), ['title']);
  assert.deepEqual(sparse.left_out, [{ card: 'problem', title: 'The pain', line: notEvidenced('The pain') }]);
  assert.deepEqual(sparse.warnings, [{ card: 'problem', message: 'The pain not evidenced' }]);
});

// ---- the routes ------------------------------------------------------------------------

const FOUNDER = 10, P = 1;
const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef'; // synthetic test fixture
function world(opts: { current?: boolean } = {}) {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  loadSchema(db);
  db.prepare('INSERT INTO users (id, role, name, email, is_active, founder_id) VALUES (?, ?, ?, ?, 1, ?)').run(FOUNDER, 'founder', 'Fay Founder', 'fay@example.test', 1001);
  db.exec(`INSERT INTO projects (id, name, founder_id) VALUES (${P}, 'Kestrel Labs', 1001)`);
  db.exec(`INSERT INTO projects (id, name, founder_id) VALUES (2, 'Someone Else', 2002)`);
  if (opts.current !== false) {
    db.prepare('INSERT INTO pitch_decks (id, project_id, version, title, slides, is_current) VALUES (1, ?, 1, ?, ?, 1)').run(P, 'The current deck', JSON.stringify([{ title: 'Kestrel' }]));
  }
  db.prepare('INSERT INTO ai_topup_accounts (user_id, balance_microusd) VALUES (?, ?)').run(FOUNDER, 50_000_000);
  db.prepare("INSERT INTO raise_rounds (uid, project_id, name) VALUES ('rnd-kestrel-seed', ?, 'Seed')").run(P);
  db.prepare("INSERT INTO raise_rounds (uid, project_id, name) VALUES ('rnd-other', 2, 'Other')").run();
  return db;
}
function roomFor(db: DatabaseSync) {
  const env: any = { DB: d1Over(db) };
  return { idFromName: (n: string) => n, get: () => ({ fetch: async (_url: string, init: any) => {
    const a = await new D1GenRuntime(env, async () => ({ ok: false, charged_microusd: 0 })).admit(JSON.parse(init.body));
    return Response.json(a, { status: a.ok ? 200 : admitStatus(a.refusal) });
  } }) };
}
async function call(db: DatabaseSync, path: string, body?: unknown, headers: Record<string, string> = {}, method = 'POST') {
  const app = new Hono<any>().route('/api/decks', deckAreas).route('/api/decks', deckNarrative).route('/api/decks', decks);
  const token = await new SignJWT({ user_id: FOUNDER, role: 'founder' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const res = await withThrownResponses(() => app.request(path, {
    method, headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body ?? {}),
  }, { JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db), DECK_GEN_ROOM: roomFor(db) } as any));
  return { status: res.status, body: await res.json().catch(() => null) as any };
}
const count = (db: DatabaseSync, sql: string, ...a: any[]) => (db.prepare(sql).get(...a) as any).n;

const OUTLINE = [
  { card: 'why_now', title: 'Why this year', purpose: 'What changed.' },
  { card: 'title', title: 'Kestrel Labs', purpose: 'The venture in a line.' },
  { card: 'solution', title: 'What Kestrel does', purpose: 'The product.' },
];
// Title and Why now are words, not records; nothing in this venture proves the solution, so it is left out.
const PLANNED = OUTLINE.slice(0, 2);

test('routes: New deck\'s outline plans the founder\'s cards, the quote holds, the round is kept, and a changed outline is a stale quote', async () => {
  const db = world();
  const body = { project_id: P, stage: 'pre_seed', outline: OUTLINE, round_ref: 'rnd-kestrel-seed' };
  const o = await call(db, '/api/decks/narrative/outline', body);
  assert.equal(o.status, 200, JSON.stringify(o.body));
  // Mutation checked: ignore `outline` → the pre-seed arc plans its own cards from title and this fails.
  assert.deepEqual(o.body.cards.map((c: any) => [c.card, c.title]), PLANNED.map((r) => [r.card, r.title]));
  assert.deepEqual(o.body.left_out, [{ card: 'solution', title: 'What Kestrel does', line: 'What Kestrel does not evidenced' }]);
  const plain = await call(db, '/api/decks/narrative/outline', { project_id: P, stage: 'pre_seed' });
  assert.notDeepEqual(plain.body.cards.map((c: any) => c.card), OUTLINE.map((r) => r.card), 'without an outline the arc plans as before');

  const stale = await call(db, '/api/decks/narrative/build', { ...body, outline: OUTLINE.slice(0, 1), quote_uid: o.body.quote.quote_uid }, { 'Idempotency-Key': 'outline-test-0001' });
  assert.deepEqual([stale.status, stale.body.error], [409, 'quote_stale'], 'the quote is for the outline it was read with');

  const b = await call(db, '/api/decks/narrative/build', { ...body, quote_uid: o.body.quote.quote_uid }, { 'Idempotency-Key': 'outline-test-0002' });
  assert.equal(b.status, 200, JSON.stringify(b.body));
  assert.equal(b.body.hold_microusd, o.body.quote.hold_microusd);
  const row = db.prepare('SELECT * FROM pitch_decks WHERE id = ?').get(b.body.deck_id) as any;
  assert.deepEqual(JSON.parse(row.slides).map((c: any) => c.title), PLANNED.map((r) => r.title), 'the built version is the outline');
  // Mutation checked: drop round_ref from the insert → null and this fails.
  assert.deepEqual([row.round_ref, row.is_current], ['rnd-kestrel-seed', 0]);

  const lengthOnly = await call(db, '/api/decks/narrative/outline', { project_id: P, stage: 'pre_seed', length: 'short' });
  assert.equal(lengthOnly.status, 200, JSON.stringify(lengthOnly.body));
  const wanted = standardOutline('short' as any).map((r) => r.card);
  assert.deepEqual(lengthOnly.body.cards.map((c: any) => c.card), wanted.filter((c) => lengthOnly.body.cards.some((x: any) => x.card === c)), 'a length alone plans its standard rows, in their order');
  assert.ok(lengthOnly.body.cards.every((c: any) => wanted.includes(c.card)));
});

test('routes: a figure in a row, a bad length, another venture\'s round and a bad exclusion are refused, and nothing is written', async () => {
  const db = world();
  const cases: Array<[any, number, string]> = [
    [{ outline: [{ card: 'traction', title: 'We grew 40% a month', purpose: 'Growth.' }] }, 422, 'figure_in_prompt'],
    [{ outline: [{ card: 'nope', title: 'x', purpose: 'y' }] }, 400, 'outline_invalid'],
    [{ outline: [] }, 400, 'outline_invalid'],
    [{ length: 'epic' }, 400, 'invalid_length'],
    [{ round_ref: 'rnd-other' }, 400, 'invalid_round'],
    [{ exclude: ['Not A Key'] }, 400, 'invalid_exclude'],
  ];
  for (const [extra, status, code] of cases) {
    for (const path of ['/api/decks/narrative/outline', '/api/decks/narrative/build']) {
      const r = await call(db, path, { project_id: P, stage: 'pre_seed', ...extra }, { 'Idempotency-Key': `outline-refused-${code}` });
      assert.deepEqual([r.status, r.body?.error], [status, code], `${path} ${JSON.stringify(extra)}`);
    }
  }
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM pitch_decks'), 1, 'no version written');
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM deck_area_batches'), 0, 'nothing held');
});

test('routes: a record left out on New deck is on no card', async () => {
  const db = world();
  db.prepare("INSERT INTO cap_table_holders (user_id, project_id, name, founder_role) VALUES (?, ?, 'Fay Founder', 'ceo')").run(FOUNDER, P);
  const base = { project_id: P, stage: 'pre_seed', outline: [{ card: 'title', title: 'Kestrel', purpose: 'x' }, { card: 'team', title: 'Team', purpose: 'Who.' }] };
  const kept = await call(db, '/api/decks/narrative/outline', base);
  assert.deepEqual(kept.body.cards.find((c: any) => c.card === 'team')?.areas, [{ id: 'title', element: 'title' }, { id: 'body', element: 'team_grid' }], 'the founders are on record');
  const left = await call(db, '/api/decks/narrative/outline', { ...base, exclude: ['team.founders'] });
  assert.equal(left.status, 200, JSON.stringify(left.body));
  // Mutation checked: drop the sources filter → the founders still prove the team card and this fails.
  assert.deepEqual(left.body.cards.map((c: any) => c.card), ['title']);
  assert.deepEqual(left.body.left_out, [{ card: 'team', title: 'Team', line: 'Team not evidenced' }]);
});

test('leaveOut: the facts leave the record out, and a records element bound to it is not placed', async () => {
  const items = [{ source_key: 'team.founders', state: 'recorded', value: 2 }, { source_key: 'team.skills', state: 'recorded', value: 'Payments' }];
  const answer = { element: 'team_grid', available: true, blocks: [], bindings: [{ source_key: 'team.founders' }], model: null, label: null };
  const ctx: any = { sources: async () => items, venture: async () => answer };
  leaveOut(ctx, new Set());
  assert.equal(await ctx.venture('team_grid'), answer, 'nothing left out: unchanged');
  leaveOut(ctx, new Set(['team.founders']));
  assert.deepEqual((await ctx.sources()).map((i: any) => i.source_key), ['team.skills']);
  // Mutation checked: return the element as read → its founders binding is placed and this fails.
  assert.deepEqual(await ctx.venture('team_grid'), { element: 'team_grid', available: false, code: 'not_included', line: LEFT_OUT_ON_NEW_DECK });
  const other: any = { sources: async () => items, venture: async () => ({ ...answer, bindings: [{ source_key: 'team.skills' }] }) };
  leaveOut(other, new Set(['team.founders']));
  assert.equal((await other.venture('team_bios')).available, true, 'an element bound to other records is placed');
});

test('first version: a venture with no current version saves the build as its first; a second first save and an old version are 409', async () => {
  const db = world({ current: false });
  const b = await call(db, '/api/decks/narrative/build', { project_id: P, stage: 'pre_seed', outline: OUTLINE }, { 'Idempotency-Key': 'outline-first-0001' });
  assert.equal(b.status, 200, JSON.stringify(b.body));
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM pitch_decks WHERE project_id = ? AND is_current = 1', P), 0, 'no current version yet');
  const slides = JSON.parse((db.prepare('SELECT slides FROM pitch_decks WHERE id = ?').get(b.body.deck_id) as any).slides);

  const saved = await call(db, `/api/decks/${b.body.deck_id}`, { model_version: 2, slides, title: 'Kestrel seed deck' }, {}, 'PUT');
  // Mutation checked: keep the build's row as the base → the UPDATE matches no current row and this is a 409.
  // Mutation checked: keep `COUNT(*) = 0` in insertVersion → the build's own row is counted and this is a 409.
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const current = db.prepare('SELECT * FROM pitch_decks WHERE project_id = ? AND is_current = 1').all(P) as any[];
  assert.equal(current.length, 1, 'one current version');
  assert.notEqual(current[0].id, b.body.deck_id, 'a new version, the build\'s own row unchanged');
  assert.equal(current[0].title, 'Kestrel seed deck');
  assert.deepEqual(JSON.parse(current[0].slides).map((c: any) => c.title), PLANNED.map((r) => r.title));

  // A second first save is refused by insertVersion itself (no base writes only while no version is current), so
  // firstFromBuild's own "no current version" check is a second guard: dropping it alone is an equivalent mutation.
  const again = await call(db, `/api/decks/${b.body.deck_id}`, { model_version: 2, slides }, {}, 'PUT');
  assert.deepEqual([again.status, again.body?.error], [409, 'deck_version_conflict'], 'the venture has a current version now: save onto it');
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM pitch_decks WHERE project_id = ? AND is_current = 1', P), 1);
});

test('first version: a non-current row that is not a build stays a 409, even with no current version', async () => {
  const db = world({ current: false });
  db.prepare('INSERT INTO pitch_decks (id, project_id, version, title, slides, is_current) VALUES (5, ?, 1, ?, ?, 0)').run(P, 'An old version', JSON.stringify([{ title: 'Old' }]));
  // Mutation checked: drop the deck_build condition from firstFromBuild → the old row saves as the first and this fails.
  const r = await call(db, '/api/decks/5', { model_version: 2, slides: [{ title: 'Old' }] }, {}, 'PUT');
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM pitch_decks WHERE is_current = 1'), 0);
});
