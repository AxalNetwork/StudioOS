/**
 * D10474 (#10474): the Pipeline import keeps the indicative check, the
 * commitment and the currency apart. `importProspects` stores the check in the
 * typed `amount_cents` (whole minor units, at the currency's own decimals) and
 * `currency` columns migration 607 added, skips a row whose currency is not a
 * code with its number and why, and never stores a row that names another
 * currency as USD. A commitment is never written to the check: until #6076
 * lands commitment storage, a row carrying one is skipped and says so.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/caprel_import_amounts.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { IMPORT_SKIP, importProspects } from '../src/services/raiseWriters.ts';

const P = 101;
const FOUNDER = 1;

function fixture(roundCurrency: string | null = null) {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.exec(`INSERT INTO users (id, role, name, email, is_active) VALUES (${FOUNDER}, 'founder', 'Fixture Founder', 'founder@example.test', 1);
           INSERT INTO projects (id, uid, name) VALUES (${P}, 'p-${P}', 'Fixture Venture');`);
  if (roundCurrency) db.exec(`INSERT INTO raise_rounds (uid, project_id, name, status, currency) VALUES ('rr-1', ${P}, 'Seed', 'active', '${roundCurrency}')`);
  return { db, env: { DB: d1Over(db) } as any };
}

const stored = (db: DatabaseSync) => db.prepare(
  'SELECT name, amount, amount_cents, currency FROM raise_prospects WHERE project_id = ? ORDER BY id',
).all(P) as { name: string; amount: number | null; amount_cents: number | null; currency: string }[];

test('the check is stored in minor units with its own currency, at that currency’s decimals', async () => {
  const { db, env } = fixture();
  const out = await importProspects(env, { projectId: P, userId: FOUNDER, rows: [
    { name: 'Fixture Euro Angel', check: '25000.50', currency: 'EUR' },
    { name: 'Fixture Yen Fund', check: '3000000', currency: 'JPY' },
    { name: 'Fixture Dinar Fund', check: '12.345', currency: 'KWD' },
    { name: 'Fixture No Check', currency: 'GBP' },
  ] });
  assert.deepEqual(out, { created: 4, skipped: [], total: 4 });
  assert.deepEqual(stored(db).map((r) => [r.name, r.amount_cents, r.currency]), [
    ['Fixture Euro Angel', 2500050, 'EUR'],
    ['Fixture Yen Fund', 3000000, 'JPY'],
    ['Fixture Dinar Fund', 12345, 'KWD'],
    ['Fixture No Check', null, 'GBP'],
  ], 'whole minor units at each currency’s exponent, never amount × 100');
  assert.deepEqual(stored(db).map((r) => r.amount), [25000.5, 3000000, 12.345, null], 'the old column keeps major units in step');
});

test('a row naming another currency is never stored as USD; a row naming none takes the round’s', async () => {
  const { db, env } = fixture('CHF');
  await importProspects(env, { projectId: P, userId: FOUNDER, rows: [
    { name: 'Fixture Sterling', check: '1000', currency: 'gbp' },
    { name: 'Fixture Unstated', check: '2000' },
  ] });
  assert.deepEqual(stored(db).map((r) => [r.name, r.amount_cents, r.currency]), [
    ['Fixture Sterling', 100000, 'GBP'],
    ['Fixture Unstated', 200000, 'CHF'],
  ]);
  const plain = fixture();
  await importProspects(plain.env, { projectId: P, userId: FOUNDER, rows: [{ name: 'Fixture No Round', check: '2000' }] });
  assert.deepEqual(stored(plain.db).map((r) => [r.amount_cents, r.currency]), [[200000, 'USD']], 'USD only where the venture has no round');
});

test('a malformed currency skips that row only, with its number and why', async () => {
  const { db, env } = fixture();
  const out = await importProspects(env, { projectId: P, userId: FOUNDER, rows: [
    { name: 'Fixture Good', check: '500', currency: 'EUR' },
    { name: 'Fixture Bad Code', check: '500', currency: 'EURO' },
    { name: 'Fixture Not Listed', check: '500', currency: 'ABC' },
    { name: 'Fixture Also Good', check: '700', currency: 'SEK' },
  ] });
  assert.deepEqual(out, { created: 2, total: 4, skipped: [{ row: 2, reason: IMPORT_SKIP.currency }, { row: 3, reason: IMPORT_SKIP.currency }] });
  assert.deepEqual(stored(db).map((r) => [r.name, r.currency]), [['Fixture Good', 'EUR'], ['Fixture Also Good', 'SEK']]);
});

test('a check that is not exact in its currency is skipped, never rounded or coerced', async () => {
  const { db, env } = fixture();
  const out = await importProspects(env, { projectId: P, userId: FOUNDER, rows: [
    { name: 'Fixture Yen Cents', check: '100.5', currency: 'JPY' },
    { name: 'Fixture Words', check: 'fifty thousand', currency: 'USD' },
  ] });
  assert.equal(out.created, 0);
  assert.deepEqual(out.skipped.map((s) => s.row), [1, 2]);
  assert.match(out.skipped[0].reason, /indicative check.*\(JPY\)/);
  assert.equal(stored(db).length, 0);
});

test('a commitment is never written to the check: the row is skipped until #6076 stores commitments', async () => {
  const { db, env } = fixture();
  const out = await importProspects(env, { projectId: P, userId: FOUNDER, rows: [
    { name: 'Fixture Committed', check: '10000', commitment: '50000', currency: 'EUR' },
    { name: 'Fixture Commitment Only', commitment: '40000', currency: 'EUR' },
    { name: 'Fixture Blank Commitment', check: '10000', commitment: '', currency: 'EUR' },
    { name: 'Fixture Old Page', amount: 25000 },
  ] });
  assert.deepEqual(out, { created: 1, total: 4, skipped: [
    { row: 1, reason: IMPORT_SKIP.commitment },
    { row: 2, reason: IMPORT_SKIP.commitment },
    { row: 4, reason: IMPORT_SKIP.amount },
  ] });
  assert.deepEqual(stored(db).map((r) => [r.name, r.amount_cents, r.currency]), [['Fixture Blank Commitment', 1000000, 'EUR']]);
  assert.ok(!stored(db).some((r) => r.amount_cents === 5000000 || r.amount_cents === 4000000 || r.amount === 25000), 'no commitment or bare amount reached the check');
});
