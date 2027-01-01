/**
 * D6076 (#6076, CRL6): an investor's commitment has its own amount, currency, signed document and received date, apart
 * from the indicative check. These hold the save (what each status needs, the blank amount, the stale-write 409), the
 * rule that a row whose commitment was never saved keeps counting by its check and says so, and every reader that takes
 * a figure as a commitment.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/raise_commitment_6076.test.ts
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import cycleRaise from '../src/routes/cycle_raise.ts';
import contacts from '../src/routes/contacts.ts';
import { commitmentsRead } from '../src/services/capRelReads.ts';
import { figures } from '../src/services/raiseCycle.ts';
import { readClose } from '../src/services/capTableClose.ts';
import { ownTargets } from '../src/services/mercuryPersonal.ts';
import { collectEvidenceSources } from '../src/services/raiseEvidenceSources.ts';
import { commitmentMajor, commitmentToken } from '../src/services/prospectCommitment.ts';

const JWT_SECRET = ['raise', 'commitment', 'fixture', '6076'].join('-');
const DAY = '2026-12-22';
mock.timers.enable({ apis: ['Date'], now: Date.parse(`${DAY}T12:00:00Z`) });

function fixture() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.exec(`
    INSERT INTO founders (id, name, email) VALUES (11, 'Fixture Founder', 'founder@example.test'), (22, 'Fixture Other', 'other@example.test');
    INSERT INTO users (id, role, founder_id, name, email, is_active, subscription_tier) VALUES
      (1, 'founder', 11, 'Fixture Founder', 'founder@example.test', 1, 'studio'), (2, 'founder', 22, 'Fixture Other', 'other@example.test', 1, 'studio');
    INSERT INTO projects (id, uid, name, founder_id) VALUES (101, 'p-101', 'Fixture Co', 11), (202, 'p-202', 'Fixture Other Co', 22);
    INSERT INTO raise_rounds (id, uid, project_id, name, target_amount, target_cents, status, currency) VALUES (1, 'r-1', 101, 'Seed', 1000000, 100000000, 'active', 'USD');
    INSERT INTO data_room_files (id, uid, project_id, name, r2_key, removed_at) VALUES
      (71, 'f-71', 101, 'signed.pdf', 'k71', NULL), (72, 'f-72', 202, 'theirs.pdf', 'k72', NULL), (73, 'f-73', 101, 'binned.pdf', 'k73', '2026-12-01T00:00:00Z');
    INSERT INTO raise_prospects (id, uid, project_id, name, email, stage, commit_status, amount, amount_cents, currency) VALUES
      (1, 'rp-1', 101, 'Fixture Meeting', 'one@example.test', 'meeting', NULL, 50000, 5000000, 'USD'),
      (2, 'rp-2', 101, 'Fixture Old Signed', 'two@example.test', 'committed', 'signed', 200000, 20000000, 'USD'),
      (3, 'rp-3', 101, 'Fixture Old Wired', 'three@example.test', 'committed', 'wired', 100000, 10000000, 'USD'),
      (4, 'rp-4', 101, 'Fixture Old Soft', 'four@example.test', 'committed', 'soft', 75000, 7500000, 'USD'),
      (5, 'rp-5', 202, 'Fixture Theirs', 'five@example.test', 'committed', NULL, 1000, 100000, 'USD');`);
  const env: any = { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development' };
  const row = (id: number) => ({ ...(db.prepare('SELECT * FROM raise_prospects WHERE id = ?').get(id) as any) });
  return { db, env, row, token: (id: number) => commitmentToken(row(id)) };
}
type F = ReturnType<typeof fixture>;

const app = new Hono<any>();
app.route('/api/cycles/raise', cycleRaise);
app.route('/api/contacts', contacts);

async function call(f: F, method: string, path: string, body?: unknown, who = 1) {
  const jwt = await new SignJWT({ user_id: who, role: 'founder' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const res = await app.request(`/api${path}`, { method, headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, f.env);
  return { status: res.status, body: await res.json() as any };
}
const save = (f: F, id: number, body: Record<string, unknown>, who = 1, project = 101) =>
  call(f, 'PATCH', `/cycles/raise/prospects/${id}?project=${project}`, { expected_commitment: f.token(id), ...body }, who);
const set = (o: Record<string, unknown> = {}) => ({ commit_status: 'soft', commitment_minor: 4000000, commitment_currency: 'USD', signed_file_id: null, received_on: null, ...o });
const read = (f: F) => commitmentsRead(f.env, 101, 1);

test('a move to Committed saves the commitment with it, apart from the check, and the log holds no figure', async () => {
  const f = fixture();
  const r = await save(f, 1, set({ stage: 'committed', commit_status: 'signed', signed_file_id: 71 }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const p = f.row(1);
  assert.deepEqual([p.stage, p.commit_status, p.commitment_minor, p.commitment_currency, p.commitment_file_id, p.commitment_received_on, p.commitment_revision],
    ['committed', 'signed', 4000000, 'USD', 71, null, 1]);
  assert.deepEqual([p.amount, p.amount_cents, p.currency], [50000, 5000000, 'USD'], 'the indicative check is untouched');
  const log = f.db.prepare("SELECT details FROM activity_logs WHERE action = 'prospect_updated' ORDER BY id DESC").get() as any;
  assert.match(log.details, /commitment amount recorded/);
  assert.match(log.details, /signed document attached/);
  assert.ok(!/40000|4000000|signed\.pdf/.test(log.details), log.details);
});

test('each status asks for what backs it, and a refused save writes nothing', async () => {
  const f = fixture();
  const before = JSON.stringify(f.row(2));
  for (const [why, body] of [
    ['signed with no document', set({ commit_status: 'signed' })],
    ['another venture’s file', set({ commit_status: 'signed', signed_file_id: 72 })],
    ['a file in the trash', set({ commit_status: 'signed', signed_file_id: 73 })],
    ['a file that never was', set({ commit_status: 'signed', signed_file_id: 999 })],
    ['a document on Soft', set({ signed_file_id: 71 })],
    ['wired with no date', set({ commit_status: 'wired' })],
    ['a date still to come', set({ commit_status: 'wired', received_on: '2026-12-24' })],
    ['a date that is not one', set({ commit_status: 'wired', received_on: '2026-02-31' })],
    ['a date on Signed', set({ commit_status: 'signed', signed_file_id: 71, received_on: DAY })],
    ['zero', set({ commitment_minor: 0 })],
    ['a negative amount', set({ commitment_minor: -5 })],
    ['part of a cent', set({ commitment_minor: 10.5 })],
    ['no currency', set({ commitment_currency: null })],
    ['a currency that is not one', set({ commitment_currency: 'ABC' })],
    ['no status given', { commitment_minor: 5, commitment_currency: 'USD' }],
    ['no word of what was opened', { ...set(), expected_commitment: undefined }],
    ['a commitment off Committed', set({ stage: 'diligence' })],
  ] as [string, Record<string, unknown>][]) {
    const r = await save(f, 2, body);
    assert.equal(r.status, 400, `${why}: ${JSON.stringify(r.body)}`);
    assert.equal(JSON.stringify(f.row(2)), before, `${why} wrote something`);
  }
  assert.equal((await save(f, 1, set())).status, 400, 'an investor at Meeting has no commitment');
  assert.equal((await save(f, 1, set({ commit_status: null }))).status, 400, 'nor one with no status');
  assert.equal(f.row(1).commitment_revision, 0);
  assert.equal((await save(f, 5, set())).status, 404, 'another venture’s investor');
  assert.equal((await save(f, 2, set(), 2)).status >= 403, true, 'another founder');
  assert.equal(f.row(5).commitment_revision, 0);
  assert.equal((await save(f, 2, set({ commit_status: 'wired', received_on: DAY }))).status, 200, 'a date and no document is enough for Wired');
});

test('a blank amount is saved as not recorded: null in the store, no figure in the read, never 0 and never the check', async () => {
  const f = fixture();
  assert.equal((await save(f, 2, set({ commit_status: 'signed', signed_file_id: 71, commitment_minor: null, commitment_currency: null }))).status, 200);
  const p = f.row(2);
  assert.deepEqual([p.commitment_minor, p.commitment_currency, p.commitment_revision, p.amount_cents], [null, null, 1, 20000000]);
  const r = await read(f);
  const line = r.investors.find((i) => i.name === 'Fixture Old Signed')!.chosen;
  assert.deepEqual([line.cents, line.status, line.amount_basis, line.document], [null, 'signed', 'commitment', 'attached']);
  assert.deepEqual([r.totals.counted_cents, r.totals.counted_amount_not_recorded], [10000000, 1]);
  assert.equal(commitmentMajor(p, 'USD'), null);
});

test('a save made over someone else’s change is a 409 and writes nothing, before the write and inside it', async () => {
  const f = fixture();
  const opened = f.token(4);
  assert.equal((await save(f, 4, set({ commitment_minor: 100 }))).status, 200);
  const stale = await save(f, 4, set({ commitment_minor: 999, expected_commitment: opened }));
  assert.deepEqual([stale.status, stale.body.error, stale.body.current_revision], [409, 'changed_since_open', f.token(4)]);
  assert.ok(/latest/i.test(stale.body.message), stale.body.message);
  assert.deepEqual([f.row(4).commitment_minor, f.row(4).commitment_revision], [100, 1]);
  assert.equal((await save(f, 4, set({ commit_status: 'signed', expected_commitment: opened }))).status, 409, 'a stale card is said first, before a missing document');

  // A status written elsewhere (Mercury, a call) changes the token with no commitment saved.
  const was = f.token(2);
  f.db.exec("UPDATE raise_prospects SET commit_status = 'wired' WHERE id = 2");
  assert.equal((await save(f, 2, set({ expected_commitment: was }))).status, 409);

  // The race: the other write lands after the check and before the UPDATE.
  const g = fixture();
  const prepare = g.env.DB.prepare.bind(g.env.DB);
  let raced = false;
  g.env.DB.prepare = (sql: string) => {
    if (!raced && /^UPDATE raise_prospects SET/.test(sql) && sql.includes('commitment_revision')) { raced = true; g.db.exec("UPDATE raise_prospects SET commitment_revision = 7 WHERE id = 4"); }
    return prepare(sql);
  };
  const r = await save(g, 4, set({ commitment_minor: 999 }));
  assert.ok(raced, 'the race was played');
  assert.deepEqual([r.status, r.body.error], [409, 'changed_since_open']);
  assert.deepEqual([g.row(4).commitment_minor, g.row(4).commitment_revision], [null, 7]);
  assert.equal((g.db.prepare("SELECT COUNT(*) AS n FROM activity_logs WHERE action = 'prospect_updated'").get() as any).n, 0, 'nothing is logged for a save that did not land');
});

test('deploying changes no round total: rows nobody saved a commitment on count by their check, and every read says so', async () => {
  const f = fixture();
  const r = await read(f);
  assert.equal(r.totals.counted_cents, 30000000, 'signed 200,000 and wired 100,000, as before D6076');
  assert.deepEqual([r.totals.counted_from_check_cents, r.totals.counted_from_check], [30000000, 2], 'soft is not part of it: it is not counted');
  assert.deepEqual(r.investors.map((i) => i.chosen.amount_basis), ['check', 'check', 'check']);
  const round = await call(f, 'GET', '/contacts/raise-round?project_id=101');
  assert.equal(round.status, 200, JSON.stringify(round.body));
  const text = JSON.stringify(round.body);
  assert.ok(text.includes('300000'), text);

  // Once saved, the commitment is the figure in both reads.
  assert.equal((await save(f, 2, set({ commit_status: 'signed', signed_file_id: 71, commitment_minor: 15000000 }))).status, 200);
  const after = await read(f);
  assert.deepEqual([after.totals.counted_cents, after.totals.counted_from_check_cents, after.totals.counted_from_check], [25000000, 10000000, 1]);
  assert.ok(JSON.stringify((await call(f, 'GET', '/contacts/raise-round?project_id=101')).body).includes('250000'));
});

test('only Signed and Wired count, and a commitment in another currency is listed and never added in', async () => {
  const f = fixture();
  assert.equal((await save(f, 2, set())).status, 200);
  assert.equal((await read(f)).totals.counted_cents, 10000000, 'saved as Soft: off the total');
  assert.equal((await save(f, 2, set({ commit_status: null }))).status, 200);
  assert.equal((await read(f)).totals.counted_cents, 10000000, 'status not recorded: off the total');
  assert.equal((await save(f, 2, set({ commit_status: 'signed', signed_file_id: 71, commitment_currency: 'EUR' }))).status, 200);
  const r = await read(f);
  assert.deepEqual([r.totals.counted_cents, r.totals.other_currency], [10000000, 1]);
  const line = r.investors.find((i) => i.name === 'Fixture Old Signed')!.chosen;
  assert.deepEqual([line.cents, line.currency], [4000000, 'EUR']);
  const round = JSON.stringify((await call(f, 'GET', '/contacts/raise-round?project_id=101')).body);
  assert.ok(!round.includes('140000'), 'euros are not added to dollars');
});

test('a wired line is dated by the day the money arrived, and a document that left the data room is said to be gone', async () => {
  const f = fixture();
  assert.equal((await save(f, 3, set({ commit_status: 'wired', received_on: '2026-11-03', signed_file_id: 71 }))).status, 200);
  const line = async () => (await read(f)).investors.find((i) => i.name === 'Fixture Old Wired')!.chosen;
  assert.deepEqual([(await line()).on, (await line()).document], ['2026-11-03', 'attached']);
  f.db.exec("UPDATE data_room_files SET removed_at = '2026-12-01T00:00:00Z' WHERE id = 71");
  assert.equal((await line()).document, 'gone');
  f.db.exec('ALTER TABLE data_room_files RENAME TO away');
  assert.equal((await line()).document, 'unreadable', 'a failed read is never "no document"');
});

test('the prospect list carries what a dialog opens on, and it is the value the save compares', async () => {
  const f = fixture();
  const list = await call(f, 'GET', '/contacts/raise-prospects?project_id=101');
  assert.equal(list.status, 200, JSON.stringify(list.body));
  for (const p of list.body.items) assert.equal(p.commitment_token, f.token(p.id));
  const one = list.body.items.find((p: any) => p.id === 4);
  assert.equal((await save(f, 4, set({ expected_commitment: one.commitment_token }))).status, 200);
});

test('a status written on its own keeps the row where it was: no commitment is invented from the check', async () => {
  const f = fixture();
  const r = await call(f, 'PATCH', '/cycles/raise/prospects/4?project=101', { stage: 'committed', commit_status: 'signed' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([f.row(4).commit_status, f.row(4).commitment_minor, f.row(4).commitment_revision], ['signed', null, 0]);
});

test('a matched bank receipt is withdrawn when the figure it was matched to changes, and only then', async () => {
  const f = fixture();
  const cols = (f.db.prepare("SELECT name, \"notnull\" AS nn, dflt_value AS d, type, pk FROM pragma_table_info('mercury_personal_matches')").all() as any[]);
  const values: Record<string, unknown> = { uid: 'm-1', target_kind: 'raise_prospect', target_id: 3, state: 'confirmed', amount_cents: 10000000, project_id: 101, account_last_four: '1234' };
  for (const c of cols) if (!c.pk && c.nn && c.d == null && !(c.name in values)) values[c.name] = /INT/.test(c.type) ? 1 : 'x';
  const keys = Object.keys(values).filter((k) => cols.some((c) => c.name === k));
  f.db.exec('PRAGMA foreign_keys = OFF');
  f.db.prepare(`INSERT INTO mercury_personal_matches (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...keys.map((k) => values[k]) as any[]);
  const state = () => (f.db.prepare('SELECT state FROM mercury_personal_matches').get() as any).state;
  assert.equal((await save(f, 3, set({ commit_status: 'wired', received_on: DAY, commitment_minor: 10000000 }))).status, 200);
  assert.equal(state(), 'confirmed', 'the same money, now typed as the commitment');
  assert.equal((await save(f, 3, set({ commit_status: 'wired', received_on: '2026-12-01', commitment_minor: 10000000 }))).status, 200);
  assert.equal(state(), 'confirmed', 'a date alone');
  assert.equal((await save(f, 3, set({ commit_status: 'wired', received_on: DAY, commitment_minor: 9000000 }))).status, 200);
  assert.equal(state(), 'withdrawn');
});

const evidence = (f: F) => collectEvidenceSources(f.env, 101, 1, '2026-12-22T00:00:00.000Z', ['typed-commitment']).then((r) => JSON.stringify(r.candidates.filter((c) => c.source_ref === '2' || String(c.source_ref).endsWith(':2'))));
const committed = async (f: F) => (await figures({ env: f.env, projectId: 101, today: DAY } as any)).find((x) => x.key === 'committed') as any;
const target = async (f: F, id: number) => (await ownTargets(f.env, { id: 1, role: 'founder', founder_id: 11 } as any, 'raise_prospect', id, true))[0] as any;

test('every other reader takes the saved commitment, the check where none was saved, and nothing where it was saved blank', async () => {
  const f = fixture();
  f.db.exec(`INSERT INTO raise_closes (id, uid, project_id, round_id, name, sequence, state, closed_date) VALUES (1, 'cl-1', 101, 1, 'First close', 0, 'closed', '2026-12-01');
             UPDATE raise_prospects SET close_id = 1, instrument = 'equity' WHERE id = 2`);
  const close = async () => ((await readClose(f.env, 101, 'cl-1')) as any).rows.find((x: any) => x.prospect_uid === 'rp-2').amount_cents;
  const first = await committed(f);
  assert.deepEqual(first.value, [300000, 1000000]);
  assert.match(JSON.stringify(first), /Counted by the check, no commitment recorded: 2/);
  assert.equal(await close(), 20000000);
  assert.equal((await target(f, 2)).expected_cents, 20000000);
  const before = await evidence(f);
  assert.ok(before.includes('20000000'), before);

  const signed = (o: Record<string, unknown>) => save(f, 2, set({ commit_status: 'signed', signed_file_id: 71, ...o }));
  assert.equal((await signed({ commitment_minor: 15000000 })).status, 200);
  assert.deepEqual((await committed(f)).value, [250000, 1000000]);
  assert.match(JSON.stringify(await committed(f)), /Counted by the check, no commitment recorded: 1/);
  assert.equal(await close(), 15000000);
  assert.equal((await target(f, 2)).expected_cents, 15000000);
  const after = await evidence(f);
  assert.ok(after.includes('15000000') && !after.includes('20000000'), after);

  assert.equal((await signed({ commitment_minor: 15000000, commitment_currency: 'EUR' })).status, 200);
  assert.deepEqual((await committed(f)).value, [100000, 1000000]);
  assert.match(JSON.stringify(await committed(f)), /In another currency, not added: 1/);
  assert.equal(await close(), null);
  assert.equal((await target(f, 2)).unmatchable, 'amount_other_currency');
  assert.ok((await evidence(f)).includes('EUR'));

  assert.equal((await signed({ commitment_minor: null, commitment_currency: null })).status, 200);
  assert.equal(await close(), null);
  assert.equal((await target(f, 2)).unmatchable, 'amount_missing');
  assert.ok(!/20000000|200000/.test(await evidence(f)), 'the check never stands in for a commitment saved blank');
  assert.ok(!/300000/.test(JSON.stringify(await committed(f))));
});

test('the committed figure is written in the round’s own currency, and a USD round reads as before (#11264)', async () => {
  const f = fixture();
  const usdRound = await committed(f);
  assert.match(usdRound.reason, /Wired: \$100,000 \(Founder's figure\) · Signed: \$200,000/);
  assert.doesNotMatch(usdRound.reason, /Bank matching/);
  assert.deepEqual([usdRound.unit, usdRound.currency], ['of', 'USD']);

  f.db.exec("UPDATE raise_rounds SET currency = 'EUR'");
  for (const [id, minor] of [[2, 25000000], [3, 10000000]]) {
    assert.equal((await save(f, id, set({ commit_status: 'signed', signed_file_id: 71, commitment_minor: minor, commitment_currency: 'EUR' }))).status, 200);
  }
  const eur = await committed(f);
  assert.deepEqual([eur.value, eur.unit, eur.currency], [[350000, 1000000], 'of', 'EUR']);
  assert.match(eur.reason, /Signed: EUR 350,000 \(Founder's figure\)/);
  assert.match(eur.reason, /Bank matching reads USD only, and this round is in EUR$/);
  assert.ok(!eur.reason.includes('$'), eur.reason);

  f.db.exec('UPDATE raise_rounds SET target_amount = NULL');
  const open = await committed(f);
  assert.deepEqual([open.value, open.unit, open.currency], [350000, 'EUR', 'EUR'], 'with no target the unit itself names the currency');
  assert.ok(!open.reason.includes('$'), open.reason);
  f.db.exec("UPDATE raise_rounds SET currency = 'USD'");
  assert.equal((await committed(f)).unit, 'usd');
});

test('the phone meter names the round’s currency too (#11264)', async () => {
  const f = fixture();
  f.db.exec("UPDATE raise_rounds SET currency = 'GBP'; UPDATE raise_prospects SET currency = 'GBP' WHERE project_id = 101");
  const meter = async () => (await call(f, 'GET', '/cycles/raise/overview?project=101')).body.meter;
  assert.equal((await meter()).display, 'GBP 300k of GBP 1M');
  f.db.exec('UPDATE raise_rounds SET target_amount = NULL');
  assert.equal((await meter()).display, 'GBP 300k');
  f.db.exec("UPDATE raise_rounds SET currency = 'USD', target_amount = 1000000");
  assert.equal((await meter()).display, '$300k of $1M');
});
