/**
 * D10474 (#10474): the Pipeline import keeps the indicative check, the
 * commitment and the currency apart. `importProspects` stores the check in the
 * typed `amount_cents` (whole minor units, at the currency's own decimals) and
 * `currency` columns migration 607 added, skips a row whose currency is not a
 * code with its number and why, and never stores a row that names another
 * currency as USD. Part 2: a commitment is stored in #6076's own columns and
 * never in the check, only on a committed investor, with no status.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/caprel_import_amounts.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { IMPORT_SKIP, importProspects, updateProspect } from '../src/services/raiseWriters.ts';
import { createProspect } from '../src/routes/contacts.ts';
import { addLegacyProspect } from '../src/services/raiseProspectWriters.ts';
import { commitmentsRead } from '../src/services/capRelReads.ts';
import { commitmentToken } from '../src/services/prospectCommitment.ts';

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
  assert.deepEqual(out, { created: 4, commitments: 0, skipped: [], total: 4 });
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
  assert.deepEqual(out, { created: 2, commitments: 0, total: 4, skipped: [{ row: 2, reason: IMPORT_SKIP.currency }, { row: 3, reason: IMPORT_SKIP.currency }] });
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

type Full = { name: string; email: string | null; stage: string; commit_status: string | null; amount: number | null; amount_cents: number | null; currency: string;
  commitment_minor: number | null; commitment_currency: string | null; commitment_file_id: number | null; commitment_received_on: string | null; commitment_revision: number };
const full = (db: DatabaseSync) => db.prepare('SELECT * FROM raise_prospects WHERE project_id = ? ORDER BY id').all(P) as unknown as Full[];
const money = (r: Full) => [r.name, r.amount_cents, r.currency, r.commitment_minor, r.commitment_currency, r.commitment_revision];
const add = (env: any, rows: unknown[]) => importProspects(env, { projectId: P, userId: FOUNDER, rows });
const C = { stage: 'Committed' };

test('part 2: the check and the commitment are stored apart, each exact, with no status and nothing backing it', async () => {
  const { db, env } = fixture();
  const out = await add(env, [
    { ...C, name: 'Fixture Both', check: '10000', commitment: '50000.25', currency: 'EUR' },
    { ...C, name: 'Fixture Commitment Only', commitment: '40000', currency: 'EUR' },
    { ...C, name: 'Fixture Check Only', check: '10000', commitment: '', currency: 'EUR' },
    { ...C, name: 'Fixture Yen', check: '7', commitment: '3000000', currency: 'JPY' },
    { ...C, name: 'Fixture Dinar', commitment: '12.345', currency: 'KWD' },
    { ...C, name: 'Fixture Pence', commitment: '0.29', currency: 'GBP' },
  ]);
  assert.deepEqual(out, { created: 6, commitments: 5, skipped: [], total: 6 });
  assert.deepEqual(full(db).map(money), [
    ['Fixture Both', 1000000, 'EUR', 5000025, 'EUR', 1],
    ['Fixture Commitment Only', null, 'EUR', 4000000, 'EUR', 1],
    ['Fixture Check Only', 1000000, 'EUR', null, null, 0],
    ['Fixture Yen', 7, 'JPY', 3000000, 'JPY', 1],
    ['Fixture Dinar', null, 'KWD', 12345, 'KWD', 1],
    ['Fixture Pence', null, 'GBP', 29, 'GBP', 1],
  ]);
  for (const r of full(db)) assert.deepEqual([r.stage, r.commit_status, r.commitment_file_id, r.commitment_received_on], ['committed', null, null, null]);
  assert.equal(full(db)[1].amount, null, 'a commitment never fills the old amount column either');
});

test('part 2: a commitment that names no currency takes the round’s, and USD only with no round; a check in the row does the same', async () => {
  const chf = fixture('CHF');
  await add(chf.env, [{ ...C, name: 'Fixture Unstated', check: '1', commitment: '2' }, { ...C, name: 'Fixture Named', commitment: '3', currency: 'gbp' }]);
  assert.deepEqual(full(chf.db).map(money), [['Fixture Unstated', 100, 'CHF', 200, 'CHF', 1], ['Fixture Named', null, 'GBP', 300, 'GBP', 1]]);
  const none = fixture();
  await add(none.env, [{ ...C, name: 'Fixture No Round', commitment: '2' }]);
  assert.deepEqual(full(none.db).map((r) => [r.commitment_minor, r.commitment_currency]), [[200, 'USD']]);
});

test('part 2: a commitment that is not an exact amount above zero skips that row only and stores nothing of it', async () => {
  const { db, env } = fixture();
  const bad: [unknown, string][] = [['0', 'EUR'], ['0.00', 'EUR'], ['-5', 'EUR'], ['50k', 'EUR'], ['1,5', 'EUR'], ['1.005', 'EUR'], ['100.5', 'JPY'], ['1e6', 'USD'], ['99999999999999999', 'USD'],
    [{ minor: 5 }, 'USD'], [['5'], 'USD'], [true, 'USD']];
  const out = await add(env, [...bad.map(([commitment, currency], i) => ({ ...C, name: `Fixture Bad ${i}`, check: '10', commitment, currency })), { ...C, name: 'Fixture Good', commitment: '5', currency: 'EUR' }]);
  assert.deepEqual(out.skipped, bad.map(([, currency], i) => ({ row: i + 1, reason: `${IMPORT_SKIP.commitment} (${currency})` })));
  assert.deepEqual(full(db).map((r) => r.name), ['Fixture Good']);
  const code = await add(env, [{ ...C, name: 'Fixture Bad Code', commitment: '5', currency: 'EURO' }, { ...C, name: 'Fixture Old Page', amount: 25000, commitment: '5' }]);
  assert.deepEqual(code.skipped.map((s) => s.reason), [IMPORT_SKIP.currency, IMPORT_SKIP.amount]);
  assert.equal(full(db).length, 1);
});

test('part 2: only a committed investor has a commitment; a row at another stage is skipped whole, never moved or stripped', async () => {
  const { db, env } = fixture();
  const out = await add(env, [
    { name: 'Fixture No Stage', commitment: '5' },
    { name: 'Fixture Diligence', stage: 'Diligence', check: '9', commitment: '5' },
    { name: 'Fixture Lower', stage: ' committed ', commitment: '5' },
    { name: 'Fixture Diligence Check', stage: 'Diligence', check: '9' },
  ]);
  assert.deepEqual(out, { created: 2, commitments: 1, total: 4, skipped: [{ row: 1, reason: IMPORT_SKIP.stage }, { row: 2, reason: IMPORT_SKIP.stage }] });
  assert.deepEqual(full(db).map((r) => [r.name, r.stage, r.commitment_minor]), [['Fixture Lower', 'committed', 500], ['Fixture Diligence Check', 'diligence', null]]);
  assert.equal(await createProspect(env, P, { name: 'Fixture Direct', stage: 'meeting' }, undefined, { minor: 5, currency: 'USD' }), 'invalid');
  for (const commitment of [{ minor: 0, currency: 'USD' }, { minor: 1.5, currency: 'USD' }, { minor: '5' as any, currency: 'USD' }, { minor: 5, currency: 'EURO' }]) {
    assert.equal(await createProspect(env, P, { name: 'Fixture Direct', stage: 'committed' }, undefined, commitment), 'invalid', JSON.stringify(commitment));
  }
});

test('part 2: a commitment in a request body to the older Contacts routes is not stored', async () => {
  const { db, env } = fixture();
  await addLegacyProspect(env, { projectId: P, userId: FOUNDER, body: { name: 'Fixture Legacy', stage: 'committed', amount: 10, commitment: { minor: 999, currency: 'USD' }, commitment_minor: 999, commitment_currency: 'USD' } });
  assert.deepEqual(full(db).map(money), [['Fixture Legacy', 1000, 'USD', null, null, 0]]);
});

test('part 2: a repeated row, a repeated file and an investor already there never add a second commitment or change the first', async () => {
  const { db, env } = fixture();
  db.exec(`INSERT INTO raise_prospects (uid, project_id, name, email, stage, amount, currency) VALUES ('rp-old', ${P}, 'Fixture Existing', 'existing@example.test', 'committed', 100, 'USD')`);
  const before = JSON.stringify(full(db)[0]);
  const rows = [
    { ...C, name: 'Fixture Existing', email: 'Existing@example.test', commitment: '900', currency: 'USD' },
    { ...C, name: 'Fixture Mail', email: 'mail@example.test', commitment: '10', currency: 'EUR' },
    { ...C, name: 'Fixture Mail', email: 'mail@example.test', commitment: '99', currency: 'EUR' },
    { ...C, name: 'Fixture Nameonly', firm: 'Fixture Firm', commitment: '20', currency: 'EUR' },
    { ...C, name: ' fixture nameonly', firm: 'FIXTURE FIRM ', commitment: '88', currency: 'EUR' },
    { ...C, name: 'Fixture Nameonly', firm: 'Another Firm', commitment: '30', currency: 'EUR' },
  ];
  const dup = 'Already in the pipeline';
  assert.deepEqual(await add(env, rows), { created: 3, commitments: 3, total: 6, skipped: [1, 3, 5].map((row) => ({ row, reason: dup })) });
  assert.equal(JSON.stringify(full(db)[0]), before, 'the existing investor, and the check on it, are untouched');
  const once = JSON.stringify(full(db));
  assert.deepEqual(await add(env, rows), { created: 0, commitments: 0, total: 6, skipped: [1, 2, 3, 4, 5, 6].map((row) => ({ row, reason: dup })) });
  assert.equal(JSON.stringify(full(db)), once, 'the same file again changes nothing');
  db.exec(`INSERT INTO projects (id, uid, name) VALUES (202, 'p-202', 'Other Venture')`);
  const other = await importProspects(env, { projectId: 202, userId: FOUNDER, rows: [rows[3]] });
  assert.equal(other.created, 1, 'another venture’s investor of the same name is not this one');
});

test('part 2: an interrupted write leaves neither the investor nor half of the money, and the file can be sent again', async () => {
  const { db, env } = fixture();
  const row = { ...C, name: 'Fixture Interrupted', check: '10', commitment: '50', currency: 'EUR' };
  db.exec("CREATE TRIGGER t_fail BEFORE UPDATE OF commitment_minor ON raise_prospects BEGIN SELECT RAISE(ABORT, 'interrupted'); END");
  await assert.rejects(add(env, [row]), /interrupted/);
  assert.equal(full(db).length, 0);
  db.exec('DROP TRIGGER t_fail');
  assert.equal((await add(env, [row])).created, 1);
  assert.deepEqual(full(db).map(money), [['Fixture Interrupted', 1000, 'EUR', 5000, 'EUR', 1]]);
});

test('part 2: an imported commitment is listed as Status not recorded and never counted; the #6076 save takes it from there', async () => {
  const { db, env } = fixture('EUR');
  await add(env, [{ ...C, name: 'Fixture Listed', check: '10', commitment: '50', currency: 'EUR' }]);
  const read = await commitmentsRead(env, P) as any;
  const lines = read.investors.flatMap((i: any) => i.lines);
  assert.deepEqual(lines.map((l: any) => [l.source, l.status, l.cents, l.currency, l.amount_basis]), [['typed', 'not_recorded', 5000, 'EUR', 'commitment']]);
  const log = db.prepare("SELECT details FROM activity_logs WHERE action = 'prospect_created'").all() as { details: string }[];
  assert.equal(log.length, 1);
  assert.match(log[0].details, /imported at Committed, commitment amount recorded/);
  assert.doesNotMatch(log[0].details, /50/, 'Activity never holds the figure');
  const p = db.prepare('SELECT * FROM raise_prospects').get() as any;
  await updateProspect(env, { projectId: P, userId: FOUNDER, prospectId: p.id, body: { commit_status: 'soft', commitment_minor: 6000, commitment_currency: 'EUR', expected_commitment: commitmentToken(p) } });
  const after = db.prepare('SELECT commitment_minor, commitment_revision, commit_status, amount_cents FROM raise_prospects').get();
  assert.deepEqual({ ...after as object }, { commitment_minor: 6000, commitment_revision: 2, commit_status: 'soft', amount_cents: 1000 });
});

test('D10474: the same investor twice adds one row, with or without a commitment or an email, one after the other or at once', async () => {
  const count = (db: DatabaseSync) => Number((db.prepare('SELECT COUNT(*) AS n FROM raise_prospects').get() as any).n);
  const cases = [
    { name: 'Fixture Kite', firm: 'Kite Fund', check: '5', currency: 'EUR' },
    { name: 'Fixture Kite' },
    { name: 'Fixture Kite', email: 'kite@example.test', check: '5', currency: 'EUR' },
    { name: 'Fixture Kite', firm: 'Kite Fund', stage: 'Committed', commitment: '5', currency: 'EUR' },
  ];
  for (const row of cases) {
    const twice = fixture();
    const send = (env: any, rows: unknown[]) => importProspects(env, { projectId: P, userId: FOUNDER, rows });
    assert.deepEqual(await send(twice.env, [row, row]).then((o) => [o.created, o.skipped]), [1, [{ row: 2, reason: 'Already in the pipeline' }]]);
    assert.equal((await send(twice.env, [row])).created, 0, 'the file again');
    const both = fixture();
    const out = await Promise.all([send(both.env, [row]), send(both.env, [row])]);
    assert.deepEqual([count(twice.db), count(both.db), out[0].created + out[1].created], [1, 1, 1], JSON.stringify(row));
  }
  const other = fixture();
  await importProspects(other.env, { projectId: P, userId: FOUNDER, rows: [{ name: 'Fixture Kite', firm: 'Kite Fund' }, { name: 'Fixture Kite', firm: 'Another Fund' }, { name: 'Fixture Juno', firm: 'Kite Fund' }] });
  assert.equal(count(other.db), 3, 'another firm, or another name, is another investor');
});

const names = (db: DatabaseSync) => (db.prepare('SELECT name FROM raise_prospects ORDER BY id').all() as { name: string }[]).map((r) => r.name);

test('D10474: an email cell of spaces is no email, so two investors with one are two, and the same one twice is one', async () => {
  const { db, env } = fixture();
  const rows = [{ name: 'Fixture Kite', firm: 'Kite Fund', email: '  ' }, { name: 'Fixture Juno', firm: 'Juno Fund', email: ' ' }, { name: 'Fixture Kite', firm: 'Kite Fund' }];
  const out = await importProspects(env, { projectId: P, userId: FOUNDER, rows });
  assert.deepEqual([names(db), out.skipped], [['Fixture Kite', 'Fixture Juno'], [{ row: 3, reason: 'Already in the pipeline' }]]);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM raise_prospects WHERE email IS NOT NULL').get() as any).n, 0, 'stored as no email, not as a blank one');
  // A row an older writer left with a blank email is not every later investor's duplicate.
  db.exec(`INSERT INTO raise_prospects (uid, project_id, name, email, stage) VALUES ('old-1', ${P}, 'Fixture Older', '', 'to_contact')`);
  assert.equal((await importProspects(env, { projectId: P, userId: FOUNDER, rows: [{ name: 'Fixture New', email: ' ' }] })).created, 1);
});

test('D10474: an investor already there is matched whatever their case, spaces, stage or email, and is left exactly as it was', async () => {
  const { db, env } = fixture();
  db.exec(`INSERT INTO raise_prospects (uid, project_id, name, email, firm, stage, amount_cents, currency, commitment_minor, commitment_currency, commit_status, commitment_revision) VALUES
    ('old-1', ${P}, 'Fixture Kite', 'kite@example.invalid', 'Kite Fund', 'committed', 900, 'EUR', 5000, 'EUR', 'soft', 1),
    ('old-2', ${P}, 'Fixture Solo', NULL, NULL, 'passed', NULL, 'USD', NULL, NULL, NULL, 0)`);
  db.exec(`INSERT INTO projects (id, uid, name) VALUES (102, 'p-102', 'Another Venture')`);
  const before = db.prepare('SELECT * FROM raise_prospects ORDER BY id').all();
  const rows = [{ name: ' fixture KITE ', firm: 'kite fund', check: '1', currency: 'USD' }, { name: 'Fixture Solo', firm: '' },
    { name: 'Someone Else', email: 'KITE@example.invalid' }];
  const out = await importProspects(env, { projectId: P, userId: FOUNDER, rows });
  assert.deepEqual([out.created, out.skipped.map((s) => s.reason)], [0, Array(3).fill('Already in the pipeline')]);
  assert.deepEqual(db.prepare('SELECT * FROM raise_prospects ORDER BY id').all(), before);
  assert.equal((await importProspects(env, { projectId: 102, userId: FOUNDER, rows })).created, 3, 'another venture’s pipeline is its own');
});

test('D10474: a full fifty-row file sent three times at once lands once, with one contact, one record and one amount an investor', async () => {
  const { db, env } = fixture();
  const rows = Array.from({ length: 50 }, (_, i) => ({ name: `Fixture ${i}`, firm: `Firm ${i % 7}`, ...(i % 2 ? { email: `f${i}@example.invalid` } : {}),
    ...(i % 3 ? {} : { stage: 'Committed', commitment: '10', currency: 'JPY' }), ...(i % 5 ? {} : { check: '7', currency: 'JPY' }) }));
  const outs = await Promise.all([1, 2, 3].map(() => importProspects(env, { projectId: P, userId: FOUNDER, rows })));
  const n = (sql: string) => Number((db.prepare(sql).get() as any).n);
  assert.equal(outs.reduce((s, o) => s + o.created, 0), 50);
  assert.equal(outs.reduce((s, o) => s + o.commitments, 0), 17, 'a commitment is counted by the import that stored it');
  assert.ok(outs.every((o) => o.created + o.skipped.length === 50 && o.skipped.every((s) => s.reason === 'Already in the pipeline')));
  assert.deepEqual([n('SELECT COUNT(*) AS n FROM raise_prospects'), n('SELECT COUNT(commitment_minor) AS n FROM raise_prospects'), n('SELECT COUNT(amount_cents) AS n FROM raise_prospects')], [50, 17, 10]);
  assert.equal(n("SELECT COUNT(*) AS n FROM contacts"), 25, 'one contact an email');
  assert.equal(n("SELECT COUNT(*) AS n FROM raise_prospects WHERE commit_status IS NOT NULL"), 0, 'no commitment arrives as accepted or signed');
});

test('D10474: the largest exact amount imports in every currency’s decimals, and one unit more is refused, not rounded', async () => {
  const max = String(Number.MAX_SAFE_INTEGER);
  for (const [currency, dec] of [['USD', 2], ['EUR', 2], ['GBP', 2], ['JPY', 0], ['KRW', 0], ['KWD', 3]] as const) {
    const major = (minor: string) => (dec ? `${minor.slice(0, -dec)}.${minor.slice(-dec)}` : minor);
    const over = major(String(BigInt(max) + 1n));
    const { db, env } = fixture();
    const out = await importProspects(env, { projectId: P, userId: FOUNDER, rows: [
      { name: 'Fixture Most', stage: 'Committed', check: major(max), commitment: major(max), currency },
      { name: 'Fixture Over A', check: over, currency }, { name: 'Fixture Over B', stage: 'Committed', commitment: over, currency }] });
    const row = db.prepare('SELECT CAST(amount_cents AS TEXT) AS a, CAST(commitment_minor AS TEXT) AS c, currency, commitment_currency FROM raise_prospects').all().map((r) => ({ ...r }));
    assert.deepEqual([row, out.skipped.map((s) => s.row)], [[{ a: max, c: max, currency, commitment_currency: currency }], [2, 3]], currency);
  }
});

test('D10474: name and firm are only asked of an imported row with no email', async () => {
  const { db, env } = fixture();
  const kite = { name: 'Fixture Kite', firm: 'Kite Fund' };
  const out = await importProspects(env, { projectId: P, userId: FOUNDER, rows: [
    { ...kite, email: 'one@example.invalid' }, { ...kite, email: 'two@example.invalid' }, kite, { name: 'fixture kite ', firm: 'KITE FUND', currency: 'EUR' }, { name: ' FIXTURE kite', firm: ' kite fund' }] });
  assert.deepEqual([out.created, out.skipped.map((s) => s.row)], [2, [3, 4, 5]], 'two emails are two people; a row with none is one already here');
  const added = await createProspect(env, P, kite);
  assert.ok(typeof added === 'object', 'adding one by hand keeps its own rule');
  assert.equal(names(db).length, 3);
});
