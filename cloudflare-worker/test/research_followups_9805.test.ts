/**
 * D9805 (#9805, D7033-p3 and D7039-p3 § Backend required): three Research reads the removal canvases drew as ◇.
 *
 *   · When a My funds entry became Passed: set once per move to Passed, kept on a save that does not move it,
 *     cleared on leaving, stamped again on passing again; returned on `GET /funds`, whichever writer moved it.
 *   · A service line's older readings: the caller's own only, newest first, with the reading the line falls back to.
 *   · The brief notes a Client prep draft read: exactly those, in its order, as it read them, behind a live grant.
 *
 * Every fund, reading, note, person and company is invented; addresses are `.invalid`. The model is a stub.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/research_followups_9805.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { AI_LOG_SCHEMA, AI_BUDGET_MIGRATION } from './_ai_budget_fixture.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { withGuard } from './_guard_stub.mjs';
import { splitStatements } from './_baseline.mjs';
import { BASELINE_CUTOFF, migrationNumber, compareMigrations } from '../../scripts/lib/migrationPlan.mjs';
import research from '../src/routes/research.ts';
import clientPrep from '../src/routes/research_client_prep.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');
const MIGRATIONS = resolve(ROOT, 'cloudflare-worker/sql/migrations');
const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const ADV = 30, OTHER = 31, FOUNDER = 10, INVESTOR = 50;
const ROLE: Record<number, string> = { [ADV]: 'partner', [OTHER]: 'partner', [FOUNDER]: 'founder', [INVESTOR]: 'investor' };

function built(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  db.exec(readFileSync(resolve(ROOT, 'cloudflare-worker/sql/schema_baseline.sql'), 'utf8'));
  const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort(compareMigrations)
    .filter((f) => migrationNumber(f) > BASELINE_CUTOFF);
  for (const f of files) {
    const text = readFileSync(resolve(MIGRATIONS, f), 'utf8');
    for (const stmt of splitStatements(text)) {
      try { db.exec(stmt); } catch { /* already present, or names an object this fixture does not need */ }
    }
    // `splitStatements` cuts a trigger's BEGIN … END body at its first `;`; D1 runs the file whole (`--file`).
    for (const trig of text.match(/CREATE TRIGGER[\s\S]*?\bEND;/gi) ?? []) {
      try { db.exec(trig); } catch { /* names an object this fixture does not need */ }
    }
  }
  for (const stmt of splitStatements(AI_LOG_SCHEMA + AI_BUDGET_MIGRATION)) { try { db.exec(stmt); } catch { /* present */ } }
  return db;
}
const BUILT = built();

function seeded(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  const ddl = (BUILT.prepare(`SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
                               ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'index' THEN 1 ELSE 2 END`).all() as any[]).map((r) => r.sql);
  for (const s of ddl) { try { db.exec(s); } catch { /* views and triggers that name absent objects */ } }
  for (const stmt of splitStatements(AI_LOG_SCHEMA + AI_BUDGET_MIGRATION)) { try { db.exec(stmt); } catch { /* present */ } }
  db.exec(`
    INSERT INTO users (id, email, name, role, is_active, founder_id) VALUES
      (${ADV}, 'adv@example.invalid', '[Ada Advisor]', 'partner', 1, NULL),
      (${OTHER}, 'oth@example.invalid', '[Otto Other]', 'partner', 1, NULL),
      (${FOUNDER}, 'fay@example.invalid', '[Fay Founder]', 'founder', 1, 1001),
      (${INVESTOR}, 'ivy@example.invalid', '[Ivy Investor]', 'investor', 1, NULL);
    INSERT INTO projects (id, uid, name, founder_id, sector, stage) VALUES
      (1, 'p-live', '[Kestrel Labs]', 1001, 'Climate', 'seed'),
      (2, 'p-ended', '[Osprey Works]', 1001, 'Health', 'pre_seed');
    INSERT INTO advisor_client_grants (uid, project_id, advisor_user_id, granted_by_user_id, status) VALUES
      ('g-live', 1, ${ADV}, ${FOUNDER}, 'active'),
      ('g-ended', 2, ${ADV}, ${FOUNDER}, 'active');
    INSERT INTO research_brief_notes (uid, owner_user_id, project_id, section, body, open) VALUES
      ('n1', ${ADV}, 1, 'Still open', '[Pricing for the pilot]', 1),
      ('n2', ${ADV}, 1, 'What changed on their side', '[A new CFO]', 0),
      ('n3', ${ADV}, 1, 'Still open', '[Data-room access]', 1),
      ('n-other', ${OTHER}, 1, 'Still open', '[Another firm''s note]', 1),
      ('n-ended', ${ADV}, 2, 'Still open', '[Osprey note]', 1);
    INSERT INTO service_offerings (id, uid, owner_user_id, title) VALUES
      (5, 'o-retainer', ${ADV}, '[Retainer]'), (6, 'o-other', ${OTHER}, '[Retainer]');
    INSERT INTO research_market_readings (id, uid, owner_user_id, offering_id, metric, range_low_cents, range_high_cents, comparable_count, ran_at) VALUES
      (1, 'r-old', ${ADV}, 5, '[Retainer]', 100000, 200000, 4, '2026-06-01'),
      (2, 'r-mid', ${ADV}, 5, '[Retainer]', 110000, 210000, 5, '2026-09-01'),
      (3, 'r-new', ${ADV}, 5, '[Retainer]', 120000, 220000, 6, '2026-11-01'),
      (4, 'r-same-day', ${ADV}, 5, '[Retainer]', 90000, 95000, 2, '2026-09-01'),
      (5, 'r-theirs', ${OTHER}, 6, '[Retainer]', 1, 2, 1, '2026-12-01'),
      (6, 'r-loose', ${ADV}, NULL, '[Ad hoc]', 1000, 2000, 1, '2026-10-01'),
      (7, 'r-stray', ${OTHER}, 5, '[Retainer]', 3, 4, 1, '2026-12-02');
  `);
  return db;
}

const app = new Hono<any>();
app.route('/api/research', clientPrep);
app.route('/api/research', research);

async function call(db: DatabaseSync, who: number, method: string, path: string, body?: unknown, AI?: unknown) {
  const auth = await new SignJWT({ user_id: who, role: ROLE[who] }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const saved = [console.warn, console.error]; console.warn = () => {}; console.error = () => {};
  try {
    const res = await app.request(`/api/research${path}`, {
      method, headers: { Authorization: `Bearer ${auth}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }, { JWT_SECRET, ENVIRONMENT: 'development', DB: d1Over(db), AI } as any);
    return { status: res.status, body: await res.json().catch(() => null) as any };
  } finally { [console.warn, console.error] = saved; }
}

// ------------------------------------------------------------------ 1. Passed time

const passedAt = (db: DatabaseSync, uid: string) => (db.prepare('SELECT passed_at FROM research_funds WHERE uid = ?').get(uid) as any).passed_at;
const wait = () => new Promise((r) => setTimeout(r, 5));

test('Passed: set once per move to Passed, kept on a save that does not move it, cleared on leaving', async () => {
  const db = seeded();
  const made = await call(db, FOUNDER, 'POST', '/funds', { name: '[Alder Ventures]' });
  assert.equal(made.status, 201);
  const uid = made.body.uid;
  assert.equal(made.body.passed_at, null, 'researching: no Passed time');

  const passed = await call(db, FOUNDER, 'PATCH', `/funds/${uid}`, { status: 'passed', pass_reason: '[Wrong stage]' });
  assert.equal(passed.status, 200);
  const first = passed.body.passed_at;
  assert.match(first, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, 'ISO UTC, as updated_at is written');
  assert.equal(passedAt(db, uid), first);

  await wait();
  const edited = await call(db, FOUNDER, 'PATCH', `/funds/${uid}`, { note: '[Met at a dinner]' });
  assert.equal(edited.body.passed_at, first, 'a save that writes status unchanged keeps the time');
  await wait();
  const again = await call(db, FOUNDER, 'PATCH', `/funds/${uid}`, { status: 'passed' });
  assert.equal(again.body.passed_at, first, 'Passed to Passed is not a move');

  const left = await call(db, FOUNDER, 'PATCH', `/funds/${uid}`, { status: 'researching' });
  assert.equal(left.body.passed_at, null);
  assert.equal(passedAt(db, uid), null, 'leaving clears the stored time');

  await wait();
  const back = await call(db, FOUNDER, 'PATCH', `/funds/${uid}`, { status: 'passed' });
  assert.ok(back.body.passed_at > first, 'passing again stamps the new move');

  const list = await call(db, FOUNDER, 'GET', '/funds');
  assert.equal(list.status, 200);
  assert.equal(list.body.items.find((f: any) => f.uid === uid).passed_at, back.body.passed_at, 'GET /funds returns it');
});

test('Passed: a fund saved as Passed is stamped; any writer moves it; an older Passed row reads null, not a guess', async () => {
  const db = seeded();
  const made = await call(db, FOUNDER, 'POST', '/funds', { name: '[Birch Capital]', status: 'passed' });
  assert.match(made.body.passed_at ?? '', /Z$/, 'a fund saved straight to Passed has its time');
  // A writer that is not the route (the sheet import, the shortlist add) moves the same column.
  db.exec(`INSERT INTO research_funds (uid, owner_user_id, name, status, created_at, updated_at) VALUES ('f-sheet', ${FOUNDER}, '[Cedar Fund]', 'researching', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z')`);
  db.exec(`UPDATE research_funds SET status = 'passed' WHERE uid = 'f-sheet'`);
  assert.match(passedAt(db, 'f-sheet') ?? '', /Z$/);
  // A row already Passed before the column existed: nobody recorded when.
  db.exec(`INSERT INTO research_funds (uid, owner_user_id, name, status, created_at, updated_at) VALUES ('f-legacy', ${FOUNDER}, '[Dune Partners]', 'researching', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`);
  db.exec(`UPDATE research_funds SET status = 'passed', passed_at = NULL WHERE uid = 'f-legacy'`);
  db.exec(`UPDATE research_funds SET passed_at = NULL WHERE uid = 'f-legacy'`);
  const list = await call(db, FOUNDER, 'GET', '/funds');
  const legacy = list.body.items.find((f: any) => f.uid === 'f-legacy');
  assert.equal(legacy.status, 'passed');
  assert.equal(legacy.passed_at, null, 'Not recorded, never updated_at passed off as the Passed time');
  // Another account's funds are never listed, Passed or not.
  assert.equal((await call(db, ADV, 'GET', '/funds')).body.items.length, 0);
});

// ------------------------------------------------------------------ 2. older readings

test('Older readings: the caller\'s own on that line, newest first, and the reading the line falls back to', async () => {
  const db = seeded();
  const newest = await call(db, ADV, 'GET', '/market-readings/r-new/older');
  assert.equal(newest.status, 200);
  assert.deepEqual(newest.body.line, { offering_uid: 'o-retainer', metric: '[Retainer]' });
  assert.equal(newest.body.is_newest, true);
  // Same run date: the later one saved is the newer (id), as the card orders them.
  assert.deepEqual(newest.body.readings.map((r: any) => r.uid), ['r-same-day', 'r-mid', 'r-old']);
  assert.equal(newest.body.fallback.uid, 'r-same-day', 'removing the newest falls back to the next');
  assert.equal(newest.body.readings[0].range_low_cents, 90000);
  assert.ok(!newest.body.readings.some((r: any) => r.uid === 'r-theirs'), 'another member\'s reading on a same-named line is not listed');
  // Owner-scoped even on the line itself: another member's row that names this offering is never read.
  assert.ok(!newest.body.readings.some((r: any) => r.uid === 'r-stray'), 'another member\'s reading on this line is not listed');

  const older = await call(db, ADV, 'GET', '/market-readings/r-old/older');
  assert.equal(older.body.is_newest, false);
  assert.deepEqual(older.body.readings.map((r: any) => r.uid), ['r-new', 'r-same-day', 'r-mid']);
  assert.equal(older.body.fallback.uid, 'r-new', 'removing an older one leaves the newest in place');

  const loose = await call(db, ADV, 'GET', '/market-readings/r-loose/older');
  assert.deepEqual([loose.body.line, loose.body.readings, loose.body.fallback], [null, null, null], 'no line, nothing to fall back on');

  db.exec(`DELETE FROM research_market_readings WHERE uid IN ('r-old', 'r-mid', 'r-same-day')`);
  const last = await call(db, ADV, 'GET', '/market-readings/r-new/older');
  assert.deepEqual([last.body.readings, last.body.fallback], [[], null], 'the last reading: the line goes back to Not recorded');
});

test('Older readings: another member\'s reading is a 404, an investor is refused before any read', async () => {
  const db = seeded();
  const theirs = await call(db, ADV, 'GET', '/market-readings/r-theirs/older');
  assert.equal(theirs.status, 404);
  assert.equal(theirs.body.error, 'not_found');
  assert.equal((await call(db, OTHER, 'GET', '/market-readings/r-new/older')).status, 404);
  const inv = await call(db, INVESTOR, 'GET', '/market-readings/r-new/older');
  assert.equal(inv.status, 403);
  assert.equal(inv.body.error, 'readings_hidden_for_investors');
});

// ------------------------------------------------------------------ 3. notes a draft read

function stubAI() {
  const prompts: string[] = [];
  const AI = withGuard({
    run: async (_model: string, payload: any) => {
      const messages = payload?.messages || [];
      prompts.push(String(messages[messages.length - 1]?.content ?? ''));
      return { response: 'A drafted checkpoint brief.' };
    },
  });
  return { AI, prompts };
}

test('Notes a draft read: exactly those it read, in its order, as it read them, and what changed since', async () => {
  const db = seeded();
  const { AI, prompts } = stubAI();
  const run = await call(db, ADV, 'POST', '/drafts', { surface: 'research/client-prep', scope_key: 'p-live', page: '/research/client-prep' }, AI);
  assert.equal(run.status, 201, JSON.stringify(run.body));
  const uid = run.body.item.uid;

  // Change the record after the draft: edit one note, remove one, add one.
  db.exec(`UPDATE research_brief_notes SET body = '[Pricing settled at a fixed fee]' WHERE uid = 'n1'`);
  db.exec(`DELETE FROM research_brief_notes WHERE uid = 'n3'`);
  db.exec(`INSERT INTO research_brief_notes (uid, owner_user_id, project_id, section, body, open) VALUES ('n4', ${ADV}, 1, 'Still open', '[Written after the draft]', 1)`);

  const read = await call(db, ADV, 'GET', `/drafts/${uid}/notes`);
  assert.equal(read.status, 200, JSON.stringify(read.body));
  assert.equal(read.body.recorded, true);
  assert.equal(read.body.count, 3);
  assert.deepEqual(read.body.notes.map((n: any) => [n.position, n.uid, n.section, n.body, n.open, n.now]), [
    [1, 'n1', 'Still open', '[Pricing for the pilot]', true, 'edited'],
    [2, 'n2', 'What changed on their side', '[A new CFO]', false, 'unchanged'],
    [3, 'n3', 'Still open', '[Data-room access]', true, 'removed'],
  ], 'the notes as the draft read them, oldest first; not the other firm\'s, not the other client\'s, not one written later');
  // A note whose only change is that it was closed reads as edited.
  db.exec(`UPDATE research_brief_notes SET open = 1 WHERE uid = 'n2'`);
  const reopened = await call(db, ADV, 'GET', `/drafts/${uid}/notes`);
  assert.equal(reopened.body.notes[1].now, 'edited', 'a change to open alone is an edit');
  assert.equal(reopened.body.notes[1].open, false, 'the note still reads as the draft read it');
  // The list is the material: every note listed was in the prompt, and no other note was.
  const prompt = prompts[0];
  for (const n of read.body.notes) assert.ok(prompt.includes(n.body), `the draft read ${n.uid}`);
  for (const absent of ['[Another firm', '[Osprey note]', '[Written after the draft]']) assert.ok(!prompt.includes(absent), absent);
});

test('Notes a draft read: a live grant, the caller\'s own draft, the Client prep surface; an older draft says Not recorded', async () => {
  const db = seeded();
  const { AI } = stubAI();
  const ended = await call(db, ADV, 'POST', '/drafts', { surface: 'research/client-prep', scope_key: 'p-ended' }, AI);
  assert.equal(ended.status, 201);
  const live = await call(db, ADV, 'POST', '/drafts', { surface: 'research/client-prep', scope_key: 'p-live' }, AI);

  db.exec(`UPDATE advisor_client_grants SET status = 'revoked' WHERE uid = 'g-ended'`);
  const gone = await call(db, ADV, 'GET', `/drafts/${ended.body.item.uid}/notes`);
  assert.equal(gone.status, 403);
  assert.equal(gone.body.error, 'grant_not_live');
  assert.ok(!JSON.stringify(gone.body).includes('[Osprey note]'), 'nothing read after the grant ended');
  db.exec(`UPDATE advisor_client_grants SET status = 'active', expires_at = '2026-01-01 00:00:00' WHERE uid = 'g-ended'`);
  assert.equal((await call(db, ADV, 'GET', `/drafts/${ended.body.item.uid}/notes`)).body.error, 'grant_not_live', 'an expired grant is not live');

  const notMine = await call(db, OTHER, 'GET', `/drafts/${live.body.item.uid}/notes`);
  assert.equal(notMine.status, 404);

  db.exec(`INSERT INTO research_zone_drafts (uid, owner_user_id, surface, scope_key, body) VALUES
    ('d-ask', ${ADV}, 'research/ask', NULL, '[A brief]'),
    ('d-before', ${ADV}, 'research/client-prep', 'p-live', '[An older brief]')`);
  const other = await call(db, ADV, 'GET', '/drafts/d-ask/notes');
  assert.equal(other.status, 400);
  assert.equal(other.body.error, 'not_client_prep');
  const before = await call(db, ADV, 'GET', '/drafts/d-before/notes');
  assert.equal(before.status, 200);
  assert.deepEqual([before.body.recorded, before.body.notes], [false, null], 'not recorded, never an empty list');

  // A draft that read no note of ours records that it read none.
  db.exec(`DELETE FROM research_brief_notes WHERE owner_user_id = ${ADV} AND project_id = 1`);
  const none = await call(db, ADV, 'POST', '/drafts', { surface: 'research/client-prep', scope_key: 'p-live' }, AI);
  assert.equal(none.status, 201, 'the client\'s own side is still material');
  const noneRead = await call(db, ADV, 'GET', `/drafts/${none.body.item.uid}/notes`);
  assert.deepEqual([noneRead.body.recorded, noneRead.body.count, noneRead.body.notes], [true, 0, []]);

  // Discarding the draft takes its record with it.
  assert.equal((await call(db, ADV, 'DELETE', `/drafts/${live.body.item.uid}`)).status, 200);
  const draftId = db.prepare(`SELECT id FROM research_zone_drafts WHERE uid = ?`).get(live.body.item.uid);
  assert.equal(draftId, undefined);
});
