/**
 * #10653 (D10653 part 2) — the fund period close rehearsal, through its own
 * routes on a local D1 holding only invented records.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/fund_close_10653.test.ts
 */
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import funds from '../src/routes/funds.ts';
import {
  ALL_HELD, END, EUR, EUR_FUND, FUND, GOLDEN, GP, LP_A, LP_B, LP_EUR, LP_ROW_A, LP_ROW_B, LP_ROW_EUR, OTHER_FUND, OTHER_GP, PERIOD, POS, PREPARER,
  REVIEWER, START, USD, closeAndIssue, closeWorlds, eventSql, mark, period, prepare, proposeCarry, read, world, type Holds, type World,
} from './_fund_close_fixture_10653.ts';
import { balancesAt, deliver, foldEvents, replay, type CloseEvent } from '../src/services/fundCloseReplay.ts';

afterEach(closeWorlds);

const count = (w: World, table: string, where = '1=1') => Number(w.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get()!.n);
const entity = (body: any, id = FUND) => body.entities.find((e: any) => e.id === id);
const line = (body: any, key: string, id = FUND) => entity(body, id).lines.find((l: any) => l.key === key);
const calc = (body: any, key: string, id = FUND) => entity(body, id).calculations[key];
const mine = async (w: World, who: number) => (await w.request('/my-statements', who)).body.statements;
const path = (rest = '', id = PERIOD) => `/${FUND}/periods/${id}${rest}`;
const record = (w: World, body: Record<string, unknown>, who = GP) => w.request(`/${FUND}/records`, who, 'POST', { entity_id: FUND, period_end: END, currency: 'USD', source: 'Invented independent working', ...body });
const live = (w: World, kind: string) => Number(w.db.prepare('SELECT MAX(id) AS id FROM fund_close_records WHERE fund_id = ? AND kind = ?').get(FUND, kind)!.id);

test('a complete close matches the hand-worked minor-unit totals and the golden metrics, each entity in its own currency', async () => {
  const w = await prepare(world()); const body = await read(w);
  for (const [id, currency, totals] of [[FUND, 'USD', USD], [EUR_FUND, 'EUR', EUR]] as const) {
    assert.equal(entity(body, id).currency, currency);
    for (const [key, cents] of Object.entries(totals)) {
      const l = line(body, key, id);
      assert.deepEqual([l.platform, l.independent, l.difference, l.state], [cents, cents, 0, 'matched'], `${currency} ${key}`);
    }
  }
  assert.deepEqual(Object.fromEntries(entity(body).metrics.map((m: any) => [m.key, [m.golden, m.close, m.state]])), {
    dpi_bps: [GOLDEN.dpi_bps, 3000, 'matched'], rvpi_bps: [GOLDEN.rvpi_bps, 11189, 'matched'], tvpi_bps: [GOLDEN.tvpi_bps, 14189, 'matched'],
    xirr_bps: [GOLDEN.xirr_bps, 881, 'matched'], nav: [USD.nav, 167_833_383, 'matched'],
  });
  assert.deepEqual(entity(body, EUR_FUND).metrics.map((m: any) => m.close), [0, 9600, 9600, -400, 48_000_000]);
  assert.deepEqual(body.holds, []);
  // No figure in the read adds the two entities: the USD and EUR NAV sum appears nowhere.
  assert.ok(!JSON.stringify(body).includes(String(USD.nav + EUR.nav)));
});

type Case = { name: string; held: Holds; kind: string; item: string; stops: string[]; keeps: string[]; owner: string; amount: number | null; subject: string | null };
const CASES: Case[] = [
  { name: 'a missing price', held: { price: true }, kind: 'missing_price', item: 'prices', stops: ['nav', 'rvpi', 'tvpi', 'xirr'], keeps: ['dpi', 'called', 'distributed'], owner: 'Invented Partner', amount: 25_000_000, subject: 'Cindermoor Labs' },
  { name: 'an unknown reserve', held: { reserve: true }, kind: 'unknown_reserve', item: 'reserves', stops: ['reserves'], keeps: ['nav', 'dpi'], owner: 'Invented Partner', amount: null, subject: 'Eskerfield Energy' },
  { name: 'an unmatched receipt', held: { receipt: true }, kind: 'unmatched_receipt', item: 'receipts', stops: ['received'], keeps: ['nav', 'called'], owner: 'Invented Fund Administrator', amount: 20_000_000, subject: 'bank-604' },
  { name: 'a custody difference', held: { custody: true }, kind: 'custody_difference', item: 'custody', stops: ['units'], keeps: ['nav', 'cost'], owner: 'Invented Fund Administrator', amount: null, subject: 'Alderbank Robotics' },
  { name: 'an unapproved waterfall rule', held: { waterfall: true }, kind: 'rule_not_approved', item: 'waterfall', stops: ['carry_split'], keeps: ['nav', 'distributed'], owner: 'Invented Partner', amount: 18_000_000, subject: null },
];
for (const c of CASES) {
  test(`${c.name} holds its own calculation, names its owner, and the Worker refuses the close and the issue`, async () => {
    const w = await prepare(world(c.held)); const body = await read(w);
    const hold = body.holds.find((h: any) => h.kind === c.kind);
    assert.deepEqual([hold.item, hold.owner.name, hold.amount_minor, hold.currency, hold.subject], [c.item, c.owner, c.amount, 'USD', c.subject]);
    assert.ok(body.holds.every((h: any) => h.kind === c.kind), 'nothing else is held');
    assert.equal(body.items.find((i: any) => i.key === c.item).state, 'held');
    for (const key of c.stops) assert.deepEqual([calc(body, key).value, calc(body, key).state], [null, 'held'], key);
    for (const key of c.keeps) assert.deepEqual([calc(body, key).value === null, calc(body, key).state], [false, 'ready'], key);
    for (const act of ['close', 'issue']) {
      const res = await w.request(path(`/${act}`), GP, 'POST', { digest: body.digest });
      assert.deepEqual([res.status, res.body.error], [409, 'close_held'], act);
    }
    assert.equal(count(w, 'fund_period_closes'), 0); assert.equal(count(w, 'fund_close_statements'), 0);
    assert.equal(w.db.prepare('SELECT status FROM fund_report_periods WHERE id = ?').get(PERIOD)!.status, 'draft');
  });
}

test('a recorded receipt with no bank line at all is held, for its own LP and amount', async () => {
  const w = await prepare(world());
  w.db.exec(`INSERT INTO capital_call_receipts (id, uid, capital_call_id, limited_partner_id, fund_id, amount_cents, received_on, recorded_by) VALUES (690, 'receipt-690', 101, ${LP_ROW_A}, ${FUND}, 123, '2024-12-01', ${GP})`);
  const hold = (await read(w)).holds.find((h: any) => h.key === `${FUND}:unmatched_receipt:receipt:690`);
  assert.deepEqual([hold?.kind, hold?.amount_minor, hold?.currency], ['unmatched_receipt', 123, 'USD']);
});

test('a metric that differs from its golden figure is held on its own and refuses the close', async () => {
  const w = await prepare(world()); const last = w.db.prepare("SELECT MAX(id) AS id FROM fund_close_records WHERE fund_id = ? AND kind = 'dpi_bps'").get(FUND)!.id;
  assert.equal((await w.request(`/${FUND}/records`, GP, 'POST', { uid: 'other-dpi', entity_id: FUND, period_end: END, kind: 'dpi_bps', value: 3001, currency: 'USD', source: 'Invented working', supersedes_id: last })).status, 201);
  const body = await read(w);
  assert.deepEqual(body.holds.map((h: any) => [h.kind, h.subject]), [['golden_difference', 'dpi_bps']]);
  assert.equal((await w.request(path('/close'), GP, 'POST', { digest: body.digest })).body.error, 'close_held');
});

test('a missing price leaves the priced positions and the cost apart, never a zero in the total', async () => {
  const body = await read(await prepare(world({ price: true })));
  assert.deepEqual(entity(body).nav, { complete_minor: null, priced_minor: 142_833_383, held_at_cost_minor: 25_000_000, priced: 5, positions: 6 });
  assert.deepEqual(entity(body).metrics.map((m: any) => [m.key, m.close, m.state]), [['dpi_bps', 3000, 'matched'], ['rvpi_bps', null, 'held'], ['tvpi_bps', null, 'held'], ['xirr_bps', null, 'held'], ['nav', null, 'held']]);
});

test('a total with no independent record, a different one, or one in another currency is held', async () => {
  const none = world(); await prepare(none);
  // No reserve on file is unknown, not zero.
  none.db.exec("DROP TRIGGER fund_close_records_block_delete; DELETE FROM fund_close_records WHERE fund_id = 10 AND kind IN ('reserve', 'fees')");
  const a = await read(none);
  assert.deepEqual(a.holds.map((h: any) => h.kind).sort(), ['no_independent', 'unknown_reserve']);
  assert.deepEqual([line(a, 'fees').independent, line(a, 'fees').difference, line(a, 'reserves').platform, calc(a, 'reserves').value], [null, null, null, null]);
  const w = await prepare(world());
  assert.equal((await record(w, { uid: 'corrected-fees', kind: 'fees', value: 1_000_001, supersedes_id: live(w, 'fees') })).status, 201);
  const b = await read(w);
  assert.deepEqual([line(b, 'fees').difference, line(b, 'fees').reason, b.holds.map((h: any) => h.amount_minor)], [-1, 'difference', [1]]);
  assert.equal((await record(w, { uid: 'euro-fees-uid', kind: 'fees', value: 1_000_000, currency: 'EUR', supersedes_id: live(w, 'fees') })).status, 201);
  const c = await read(w);
  assert.deepEqual([line(c, 'fees').reason, line(c, 'fees').independent, line(c, 'fees').difference], ['currency_mixed', null, null]);
});

test('a position in another currency holds cost and NAV rather than being added', async () => {
  const w = await prepare(world());
  w.db.exec(`UPDATE portfolio_positions SET currency = 'EUR' WHERE id = ${POS.dunlowe}`);
  const body = await read(w);
  assert.ok(body.holds.some((h: any) => h.kind === 'currency_mixed' && h.subject === 'Dunlowe Freight'));
  assert.deepEqual([calc(body, 'cost').value, entity(body).nav.complete_minor, entity(body).nav.priced_minor, line(body, 'nav').state], [null, null, null, 'held']);
});

test('the read refuses to close on records that moved, closes the same records once, and re-closes changed ones as a new revision', async () => {
  const w = await prepare(world()); const { digest } = await read(w);
  assert.equal((await w.request(path('/close'), GP, 'POST', { digest: 'x' })).body.error, 'checklist_changed');
  assert.equal((await w.request(path('/issue'), GP, 'POST', { digest })).body.error, 'not_closed');
  assert.equal((await w.request(path('/close'), GP, 'POST', { digest })).status, 201);
  assert.equal((await w.request(path('/close'), GP, 'POST', { digest })).status, 200);
  assert.equal(count(w, 'fund_period_closes'), 1);
  // The custodian's count is corrected and agrees again: same totals, other records behind them.
  mark(w.db, POS.cindermoor, END, 25_000_001);
  for (const [kind, value] of [['nav', 167_833_384]] as const) await record(w, { uid: `moved-${kind}`, kind, value, supersedes_id: live(w, kind) });
  const moved = await read(w);
  assert.equal(moved.records_changed, true);
  assert.equal((await w.request(path('/issue'), GP, 'POST', { digest })).body.error, 'checklist_changed');
  assert.equal((await w.request(path('/issue'), GP, 'POST', { digest: moved.digest })).body.error, 'not_closed');
  assert.equal((await w.request(path('/close'), GP, 'POST', { digest: moved.digest })).body.close.revision, 2);
  assert.equal((await w.request(path('/issue'), GP, 'POST', { digest: moved.digest })).status, 200);
  assert.equal((await w.request(path('/issue'), GP, 'POST', { digest: moved.digest })).body.error, 'period_issued');
  assert.equal(count(w, 'fund_close_statements'), 3);
});

test('events applied in recorded order, reversed and twice give one set of balances and no second distribution', async () => {
  const recorded = eventSql();
  const passes = { recorded, reversed: [...recorded].reverse(), twice: [...recorded, ...recorded] };
  const seen: any[] = [];
  for (const [name, events] of Object.entries(passes)) {
    const w = await prepare(world({}, { events })); const body = await read(w);
    assert.deepEqual(body.holds, [], name);
    assert.deepEqual([count(w, 'fund_distributions'), count(w, 'capital_call_receipts', `fund_id = ${FUND}`), line(body, 'distributions').count, line(body, 'distributions').platform], [4, 4, 2, 45_000_000], name);
    assert.deepEqual(entity(body).replay, ['recorded', 'reversed', 'twice'].map((pass) => ({ pass, distributions: 2, balance_change_minor: 0, changed: [] })), name);
    seen.push([entity(body).lines, entity(body).metrics, (await mine(w, LP_A))[0].statement]);
  }
  assert.deepEqual(seen[1], seen[0]); assert.deepEqual(seen[2], seen[0]);
});

test('the replay fold: a withdrawal before its call, a late price and a changed earlier balance', () => {
  const events: CloseEvent[] = [
    { uid: 'w', id: 1, kind: 'withdrawal', ref: '2', date: '2024-11-01' },
    { uid: 'a', id: 1, kind: 'call', ref: '1', date: '2024-01-01', cents: 700 },
    { uid: 'b', id: 2, kind: 'call', ref: '2', date: '2024-10-01', cents: 300 },
    { uid: 'p', id: 1, kind: 'position', ref: 'x', date: '2024-01-01' },
    { uid: 'm1', id: 1, kind: 'price', ref: 'x', date: '2024-12-31', cents: 500, recorded: '2025-01-02' },
    { uid: 'm2', id: 2, kind: 'price', ref: 'x', date: '2024-09-30', cents: 900, recorded: '2025-01-09' },
    { uid: 'd', id: 1, kind: 'distribution', ref: 'event:1', date: '2024-12-01', cents: 50 },
  ];
  for (const pass of ['recorded', 'reversed', 'twice'] as const) {
    const state = foldEvents(deliver(events, pass));
    assert.deepEqual(balancesAt(state, '2024-12-31'), { called: 700, received: 0, distributed: 50, distributions: 1, nav: 500 });
    assert.deepEqual(balancesAt(state, '2024-10-31'), { called: 1000, received: 0, distributed: 0, distributions: 0, nav: 900 }, 'before the withdrawal the call still counts');
  }
  const top = { call: 2, legacy_call: 0, withdrawal: 1, receipt: 0, distribution: 1, position: 1, price: 2 };
  const point = { label: 'Q4', end: '2024-12-31', balances: { called: 700, received: 0, distributed: 50, distributions: 1, nav: 500 }, highWater: top };
  // A later correction is not a change to what the earlier close had read; a rewritten event is.
  const late: CloseEvent = { uid: 'm3', id: 3, kind: 'price', ref: 'x', date: '2024-12-31', cents: 650, recorded: '2025-02-01' };
  assert.ok(replay([...events, late], '2024-12-31', [point]).every((r) => r.balance_change_minor === 0));
  const rewritten = events.map((e) => (e.uid === 'd' ? { ...e, cents: 60 } as CloseEvent : e));
  assert.deepEqual(replay(rewritten, '2024-12-31', [point]).map((r) => [r.balance_change_minor, r.changed]), Array(3).fill([10, ['Q4: distributed']]));
});

test('a call withdrawn after the period still counts in it, for the fund and for each LP', async () => {
  const later = eventSql().map((s) => s.replaceAll("'2024-11-01 09:00:00'", "'2025-02-01 09:00:00'"));
  const w = await prepare(world({}, { events: later }));
  assert.equal(calc(await read(w), 'called').state, 'held', 'the independent total still counts the withdrawal');
  await record(w, { uid: 'not-withdrawn-yet', kind: 'calls_withdrawn', value: 0, supersedes_id: live(w, 'calls_withdrawn') });
  const body = await read(w);
  assert.deepEqual([line(body, 'calls_withdrawn').platform, calc(body, 'called').value], [0, 160_000_000]);
  const [a] = await mine(w, LP_A); const [b] = await mine(w, LP_B);
  assert.deepEqual([a.statement.called_cents, b.statement.called_cents], [96_000_000, 64_000_000]);
});

// ── A correction ─────────────────────────────────────────────────────────────
// Dunlowe Freight is re-priced from 333,333.33 to 433,333.33. By hand: NAV 1,778,333.83; RVPI 1.18555589 -> 11856;
// TVPI 1.48555589 -> 14856; XIRR 0.0997405 by a separate bisection on the dated flows -> 997. A 177,833,383 x 0.6 = 106,700,029.8 -> 106,700,030, B 71,133,353.
const REVISED = { nav: 177_833_383, rvpi_bps: 11_856, tvpi_bps: 14_856, xirr_bps: 997 };
async function corrected(by = GP) {
  const w = await prepare(world());
  for (const r of await closeAndIssue(w)) assert.ok(r.status < 300, JSON.stringify(r.body));
  const asIssued = { a: (await mine(w, LP_A))[0], checklist: await read(w), rows: w.db.prepare('SELECT * FROM fund_close_statements ORDER BY id').all() };
  mark(w.db, POS.dunlowe, END, 43_333_333, by);
  for (const [kind, value] of Object.entries(REVISED)) assert.equal((await record(w, { uid: `revised-${kind}`, kind, value, supersedes_id: live(w, kind) })).status, 201);
  period(w.db, 101, 'Q4 2024 correction', PERIOD);
  return { w, asIssued };
}

test('a later correction keeps the as-issued and the revised statements, each unchanged and readable', async () => {
  const { w, asIssued } = await corrected();
  const provisional = await mine(w, LP_A);
  assert.deepEqual(provisional.map((s: any) => [s.period_id, s.state]), [[101, 'provisional'], [100, 'issued']]);
  for (const r of await closeAndIssue(w, 101, true)) assert.ok(r.status < 300, JSON.stringify(r.body));
  const after = await mine(w, LP_A);
  assert.deepEqual(after.map((s: any) => [s.period_id, s.state, s.corrects_period_id, s.statement.nav_share.cents, s.statement.tvpi_bps]),
    [[101, 'current', 100, 106_700_030, 14_856], [100, 'superseded', null, 100_700_030, 14_189]]);
  assert.deepEqual(after[1].statement, asIssued.a.statement);
  assert.deepEqual(w.db.prepare('SELECT * FROM fund_close_statements WHERE report_period_id = 100 ORDER BY id').all(), asIssued.rows);
  const frozen = await read(w);
  assert.deepEqual([frozen.frozen, frozen.digest, frozen.entities], [true, asIssued.checklist.digest, asIssued.checklist.entities]);
  for (const sql of ["UPDATE fund_close_statements SET figures_json = '{}'", 'DELETE FROM fund_close_statements', "UPDATE fund_period_closes SET figures_json = '{}'",
    "UPDATE fund_period_closes SET approved_by = NULL, approved_at = NULL", 'DELETE FROM fund_period_closes', "UPDATE fund_close_records SET value = 1", 'DELETE FROM fund_close_records']) {
    assert.throws(() => w.db.exec(sql), /D10653/, sql);
  }
});

test('the reviewer reads the comparison and the approval history', async () => {
  const { w } = await corrected(); await closeAndIssue(w, 101, true);
  for (const id of [PERIOD, 101]) {
    const { status, body } = await w.request(path('/corrections', id), REVIEWER);
    assert.equal(status, 200);
    assert.deepEqual([body.as_issued.state, body.revised.state], ['superseded', 'current']);
    assert.deepEqual(body.entities[0].rows.map((r: any) => [r.key, r.as_issued, r.revised, r.change]), [
      ['nav', 167_833_383, 177_833_383, 10_000_000], ['position:204', 33_333_333, 43_333_333, 10_000_000], ['called', 150_000_000, 150_000_000, 0],
      ['distributed', 45_000_000, 45_000_000, 0], ['rvpi', 11_189, 11_856, 667], ['tvpi', 14_189, 14_856, 667], ['dpi', 3000, 3000, 0]]);
    const acts = body.history.map((h: any) => [h.act, h.period, h.by]);
    for (const want of [['closed', 'Q4 2024', 'Invented Partner'], ['issued', 'Q4 2024', 'Invented Partner'], ['price_recorded', 'Q4 2024', 'Invented Partner'],
      ['draft_saved', 'Q4 2024 correction', 'Invented Partner'], ['approved', 'Q4 2024 correction', 'Invented Reviewer'], ['issued', 'Q4 2024 correction', 'Invented Partner']]) {
      assert.ok(acts.some((a: any) => JSON.stringify(a) === JSON.stringify(want)), JSON.stringify([want, acts]));
    }
  }
  for (const action of ['fund_close_rehearsal_marked', 'fund_close_record_filed', 'fund_period_closed', 'fund_period_close_approved', 'fund_close_statements_issued']) {
    assert.ok(count(w, 'activity_logs', `action = '${action}'`) > 0, action);
  }
  assert.equal(count(w, 'activity_logs', "action = 'fund_period_close_approved' AND user_id = 6"), 1);
});

test('a correction is issued only after an Axal admin who did not prepare it approves it', async () => {
  const { w } = await corrected(REVIEWER); const { digest } = await read(w, 101);
  assert.equal((await w.request(path('/approve', 101), PREPARER, 'POST', { digest })).body.error, 'not_closed');
  assert.equal((await w.request(path('/close', 101), GP, 'POST', { digest })).status, 201);
  assert.equal((await w.request(path('/issue', 101), GP, 'POST', { digest })).body.error, 'approval_required');
  const gp = await w.request(path('/approve', 101), GP, 'POST', { digest });
  assert.deepEqual([gp.status, gp.body.error], [403, 'admin_required']);
  // This reviewer recorded the corrected price.
  const own = await w.request(path('/approve', 101), REVIEWER, 'POST', { digest });
  assert.deepEqual([own.status, own.body.error], [403, 'preparer_cannot_approve']);
  assert.equal(count(w, 'fund_period_closes', 'approved_by IS NOT NULL'), 0);
  assert.equal((await w.request(path('/approve', 101), PREPARER, 'POST', { digest })).status, 200);
  assert.equal((await w.request(path('/issue', 101), GP, 'POST', { digest })).status, 200);
});

test('an admin who closed the period, saved its draft or filed its records cannot approve it', async () => {
  const closer = await prepare(world()); const { digest } = await read(closer);
  await closer.request(path('/close'), REVIEWER, 'POST', { digest });
  assert.equal((await closer.request(path('/approve'), REVIEWER, 'POST', { digest })).body.error, 'preparer_cannot_approve');
  assert.throws(() => closer.db.exec("UPDATE fund_period_closes SET approved_by = closed_by, approved_at = '2026-01-01'"), /CHECK/);
  const saver = await prepare(world());
  saver.db.exec(`INSERT INTO activity_logs (action, details, actor, user_id) VALUES ('fund_report_draft_saved', '{"fund_id":10,"period":"Q4 2024"}', '6', 6)`);
  await saver.request(path('/close'), GP, 'POST', { digest: (await read(saver)).digest });
  assert.equal((await saver.request(path('/approve'), REVIEWER, 'POST', { digest: (await read(saver)).digest })).body.error, 'preparer_cannot_approve');
  const filer = await prepare(world());
  assert.equal((await record(filer, { uid: 'filed-by-reviewer', kind: 'fees', value: USD.fees, supersedes_id: live(filer, 'fees') }, REVIEWER)).status, 201);
  await filer.request(path('/close'), GP, 'POST', { digest: (await read(filer)).digest });
  assert.equal((await filer.request(path('/approve'), REVIEWER, 'POST', { digest: (await read(filer)).digest })).body.error, 'preparer_cannot_approve');
});

test('a rewritten earlier distribution is held as a retroactive change', async () => {
  const { w } = await corrected();
  w.db.exec('UPDATE fund_distributions SET amount_cents = amount_cents + 1 WHERE id = 700');
  const body = await read(w, 101);
  const hold = body.holds.find((h: any) => h.kind === 'replay_difference');
  assert.equal(hold.owner.name, 'Invented Partner');
  assert.deepEqual(entity(body).replay.map((r: any) => [r.balance_change_minor, r.changed]), Array(3).fill([1, ['Q4 2024: distributed']]));
  assert.equal((await w.request(path('/close', 101), GP, 'POST', { digest: body.digest })).body.error, 'close_held');
});

// ── Who reads what ───────────────────────────────────────────────────────────
const LP_KEYS = ['called_cents', 'commitment_cents', 'currency', 'distributed_cents', 'dpi_bps', 'fund', 'held', 'held_share', 'lp', 'management_fee', 'nav_complete', 'nav_held', 'nav_share', 'period', 'positions', 'priced', 'schema', 'tvpi_bps', 'uncalled_cents'];

test('an LP reads only its own allocation, and nothing it reads carries a fund total, another LP, an owner or an approval', async () => {
  const w = await prepare(world(ALL_HELD));
  const seen = { [LP_A]: await mine(w, LP_A), [LP_B]: await mine(w, LP_B), [LP_EUR]: await mine(w, LP_EUR) };
  assert.deepEqual([seen[LP_A], seen[LP_B], seen[LP_EUR]].map((l) => l.map((s: any) => [s.statement.lp.id, s.statement.currency])), [[[LP_ROW_A, 'USD']], [[LP_ROW_B, 'USD']], [[LP_ROW_EUR, 'EUR']]]);
  const [a, b] = [seen[LP_A][0].statement, seen[LP_B][0].statement];
  assert.deepEqual([a.nav_share.cents, b.nav_share.cents, a.held_share.cents, b.held_share.cents], [85_700_030, 57_133_353, 15_000_000, 10_000_000]);
  assert.deepEqual([a.tvpi_bps, a.dpi_bps, a.nav_complete], [null, 3000, false]);
  assert.deepEqual(Object.keys(a).sort(), LP_KEYS);
  const text = JSON.stringify(seen[LP_A]);
  const totals = [200_000_000, USD.calls_issued, USD.receipts, USD.distributions, 142_833_383, USD.nav, USD.fees, 25_000_000];
  const others = [b.commitment_cents, b.called_cents, b.distributed_cents, b.nav_share.cents, 400_000];
  const numbers = new Set((text.match(/\d+/g) ?? []).map(Number));
  for (const n of [...totals, ...others]) assert.ok(!numbers.has(n), `LP A's read carries ${n}`);
  assert.doesNotMatch(text, /LP B|LP C|percent|owner|Partner|Administrator|Reviewer|Cindermoor|Eskerfield|bank-|digest|history|lp_count/i);
  assert.deepEqual((await w.request('/my-statements', OTHER_GP)).body, { statements: [] });
  assert.deepEqual((await w.request('/my-statements', PREPARER)).body, { statements: [] }, 'an admin with no LP row reads none');
});

test('an LP of one rehearsal is told nothing about a fund it holds no part of', async () => {
  const w = await prepare(world()); const ask = async (fund: number) => { const r = await w.request(`/${fund}/periods/${PERIOD}`, LP_A); return [r.status, r.body.error]; };
  const other = await ask(OTHER_FUND); assert.notEqual(other[1], 'lp_checklist_denied'); assert.ok(Number(other[0]) >= 400);
  assert.deepEqual(other, await ask(9999), 'the same answer as a fund that does not exist');
});

test('each LP reads its own issued statement, never the one filed before it', async () => {
  const w = await prepare(world()); for (const r of await closeAndIssue(w)) assert.ok(r.status < 300);
  for (const [who, row] of [[LP_A, LP_ROW_A], [LP_B, LP_ROW_B], [LP_EUR, LP_ROW_EUR]] as const) {
    assert.deepEqual((await mine(w, who)).map((s: any) => [s.state, s.statement.lp.id]), [['issued', row]]);
  }
});

test('an LP row reached by its email is linked to that account, so the address alone opens nothing later', async () => {
  const w = await prepare(world({ price: true })); await closeAndIssue(w);
  w.db.exec(`UPDATE limited_partners SET user_id = NULL WHERE id = ${LP_ROW_B}`);
  assert.deepEqual((await mine(w, LP_B)).map((s: any) => s.statement.lp.id), [LP_ROW_B]);
  assert.equal((w.db.prepare('SELECT user_id FROM limited_partners WHERE id = ?').get(LP_ROW_B) as any).user_id, LP_B);
  // The address moves to another account: the row stays with the LP who read it.
  w.db.exec(`UPDATE users SET email = 'moved@example.test' WHERE id = ${LP_B}`);
  w.db.exec(`UPDATE users SET email = 'user5@example.test' WHERE id = ${OTHER_GP}`);
  assert.deepEqual(await mine(w, OTHER_GP), []);
  assert.deepEqual((await mine(w, LP_B)).map((s: any) => s.statement.lp.id), [LP_ROW_B]);
});

test('an LP, a GP of another fund and a signed-out caller reach no GP read or write', async () => {
  const w = await prepare(world(ALL_HELD)); const { digest, holds } = await read(w);
  const calls: Array<[string, string, unknown?]> = [
    ['GET', path()], ['GET', path('/corrections')], ['GET', `/${FUND}/statements/${LP_ROW_B}`], ['PUT', path('/owner'), { digest, key: holds[0].key, role: 'gp' }],
    ['POST', path('/close'), { digest }], ['POST', path('/approve'), { digest }], ['POST', path('/issue'), { digest }],
    ['POST', `/${FUND}/records`, { uid: 'lp-record-uid', entity_id: FUND, period_end: END, kind: 'fees', value: 1, currency: 'USD', source: 'x' }],
    ['POST', `/${FUND}/rehearsal`, { currency: 'USD', reason: 'Invented synthetic records' }],
  ];
  const rows = () => ['fund_close_records', 'fund_close_exception_owners', 'fund_period_closes', 'fund_close_statements', 'fund_close_rehearsals', 'activity_logs'].map((t) => count(w, t));
  const before = rows();
  for (const [method, url, body] of calls) {
    for (const who of [LP_A, LP_EUR]) {
      const res = await w.request(url, who, method, body);
      assert.deepEqual([res.status, res.body.error], [403, 'lp_checklist_denied'], `${method} ${url} as LP ${who}`);
      assert.deepEqual(Object.keys(res.body).sort(), ['detail', 'error', 'message']);
    }
    assert.equal((await w.request(url, OTHER_GP, method, body)).status, 404, `${method} ${url} as another fund's GP`);
    assert.ok([401, 403].includes((await w.request(url, 999, method, body)).status), `${method} ${url} as no account`);
    if (method !== 'GET') {
      const support = await w.request(url, GP, method, body, { impersonated_by: PREPARER });
      assert.equal(support.status, 403, `${method} ${url} in a support session`);
    }
  }
  assert.deepEqual(rows(), before);
  // The other fund's GP cannot reach an LP row, a period or an entity of this fund through their own fund either.
  assert.equal((await w.request(`/${OTHER_FUND}/statements/${LP_ROW_A}`, OTHER_GP)).body.error, 'not_a_rehearsal');
  assert.deepEqual((await w.request(`/${OTHER_FUND}/periods/${PERIOD}`, OTHER_GP)).body, { rehearsal: false });
});

test('the GP preview is the statement the LP reads, for an LP of this close only', async () => {
  const w = await prepare(world({ price: true }));
  w.db.exec(`INSERT INTO limited_partners (id, fund_id, user_id, name, email, status, commitment_amount) VALUES (40, ${OTHER_FUND}, ${LP_B}, 'Invented LP B', 'user5@example.test', 'active', 5)`);
  assert.deepEqual((await w.request(`/${FUND}/statements/${LP_ROW_A}`, GP)).body.statements, await mine(w, LP_A));
  assert.equal((await w.request(`/${FUND}/statements/40`, GP)).status, 404);
});

test('an entity whose GP of record differs is refused, when it is marked and when it is read', async () => {
  const w = await prepare(world());
  const res = await w.request(`/${OTHER_FUND}/rehearsal`, PREPARER, 'POST', { currency: 'USD', main_fund_id: FUND, reason: 'Invented synthetic records' });
  assert.equal(res.body.error, 'entity_gp_differs');
  w.db.exec(`UPDATE vc_funds SET gp_user_id = ${OTHER_GP} WHERE id = ${EUR_FUND}`);
  assert.deepEqual([(await w.request(path(), GP)).status, (await w.request(path(), GP)).body.error], [409, 'entity_gp_differs']);
});

// ── Owners and records ───────────────────────────────────────────────────────
test('naming an owner is recorded with its note, changes no figure and clears no hold', async () => {
  const w = await prepare(world({ price: true })); const before = await read(w); const key = before.holds[0].key;
  assert.equal((await w.request(path('/owner'), GP, 'PUT', { digest: 'old', key, role: 'fund_admin' })).body.error, 'checklist_changed');
  assert.equal((await w.request(path('/owner'), GP, 'PUT', { digest: before.digest, key, role: 'auditor' })).body.error, 'invalid_owner');
  assert.equal((await w.request(path('/owner'), GP, 'PUT', { digest: before.digest, key, role: 'gp', note: 'n'.repeat(501) })).status, 400);
  assert.equal((await w.request(path('/owner'), GP, 'PUT', { digest: before.digest, key: '10:missing_price:position:999', role: 'gp' })).body.error, 'not_held');
  assert.equal((await w.request(path('/owner'), GP, 'PUT', { digest: before.digest, key, role: 'fund_admin', note: 'Chase the price.' })).status, 200);
  const after = await read(w);
  assert.deepEqual([after.holds[0].owner.name, after.holds[0].owner.assigned, after.holds[0].owner.note], ['Invented Fund Administrator', true, 'Chase the price.']);
  assert.deepEqual([after.digest, after.entities], [before.digest, before.entities]);
  assert.equal(count(w, 'activity_logs', "action = 'fund_close_owner_assigned'"), 1);
  w.db.exec(`UPDATE vc_funds SET gp_user_id = NULL, fund_admin_user_id = NULL WHERE id IN (${FUND}, ${EUR_FUND})`);
  w.db.exec('DROP TRIGGER fund_close_exception_owners_block_delete; DELETE FROM fund_close_exception_owners');
  assert.equal((await read(w, PERIOD, PREPARER)).holds[0].owner.name, null, 'no account on record is not recorded, never invented');
});

test('an independent record is kept once per event id and once per subject', async () => {
  const w = await prepare(world()); const n = count(w, 'fund_close_records');
  const again = { uid: 'same-event-id', kind: 'bank_receipt', value: 5, reference: 'bank-new' };
  assert.deepEqual([(await record(w, again)).status, (await record(w, again)).status, count(w, 'fund_close_records')], [201, 200, n + 1]);
  assert.equal((await record(w, { ...again, value: 6 })).body.error, 'close_record_uid_used');
  assert.equal((await record(w, { ...again, uid: 'other-event-id' })).body.error, 'close_record_exists');
  assert.equal((await record(w, { uid: 'second-fees-id', kind: 'fees', value: 7 })).body.error, 'close_record_exists');
  assert.equal((await record(w, { uid: 'wrong-subject', kind: 'fees', value: 7, supersedes_id: live(w, 'nav') })).body.error, 'close_record_exists');
  for (const bad of [{ kind: 'fees', value: null }, { kind: 'fees', value: 1.5 }, { kind: 'fees', value: -1 }, { kind: 'fees', value: 1, currency: 'usd' }, { kind: 'custody_units', value: 1 },
    { kind: 'reserve', value: 1, position_id: POS.eur }, { kind: 'bank_receipt', value: 5, reference: 'r', receipt_id: 609 }, { kind: 'carry_rule', value: 1 }, { kind: 'fees', value: 1, note: 'x' }]) {
    assert.equal((await record(w, { uid: 'bad-record-id', ...bad })).status, 400, JSON.stringify(bad));
  }
  assert.equal(count(w, 'fund_close_records'), n + 1);
});

// ── The boundary with live reports ───────────────────────────────────────────
const TOLD = ['notifications_inbox', 'fund_report_notice_delivery', 'fund_report_lp_delivery'];
async function liveRequest(w: World, url: string, who: number, body?: unknown, method = body ? 'POST' : 'GET') {
  const { SignJWT } = await import('jose');
  const token = await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(w.env.JWT_SECRET));
  const res = await funds.request(url, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, ...(body ? { body: JSON.stringify(body) } : {}) }, w.env);
  return { status: res.status, body: await res.json() as any };
}

test('issuing a rehearsal sends no notice, moves no money and freezes no fund total an LP can read', async () => {
  const w = await prepare(world()); const money = () => ['fund_distributions', 'fund_distribution_executions', 'capital_calls', 'capital_call_receipts', 'fund_ledger_lines'].map((t) => w.db.prepare(`SELECT * FROM ${t}`).all());
  const before = money();
  for (const r of await closeAndIssue(w)) assert.ok(r.status < 300);
  assert.deepEqual(money(), before);
  for (const t of TOLD) assert.equal(count(w, t), 0, t);
  assert.equal(w.db.prepare('SELECT snapshot_json FROM fund_report_periods WHERE id = ?').get(PERIOD)!.snapshot_json, null);
  const lp = await liveRequest(w, `/${FUND}/report-periods/${PERIOD}`, LP_A);
  assert.deepEqual([lp.status, lp.body.period.figures], [200, null]);
});

test('the live issue path refuses a rehearsal fund and is unchanged for any other', async () => {
  const w = await prepare(world({ price: true }));
  const issue = { period_start: START, period_end: END, narrative: { letter: ['Invented.'], developments: [], outlook: [], subsequent: [] }, issue: true };
  const refused = await liveRequest(w, `/${FUND}/report-periods`, GP, { ...issue, period: 'Q3 2024' });
  assert.deepEqual([refused.status, refused.body.error], [409, 'fund_close_rehearsal']);
  assert.throws(() => w.db.exec(`UPDATE fund_report_periods SET status = 'issued' WHERE id = ${PERIOD}`), /fund_close_rehearsal/);
  w.db.exec(`INSERT INTO limited_partners (id, fund_id, user_id, name, email, status, commitment_amount) VALUES (41, ${OTHER_FUND}, ${LP_A}, 'Invented LP A', 'user3@example.test', 'active', 5)`);
  const other = await liveRequest(w, `/${OTHER_FUND}/report-periods`, OTHER_GP, { ...issue, period: 'Q3 2024' });
  assert.equal(other.status, 201, JSON.stringify(other.body));
  assert.deepEqual(TOLD.map((t) => count(w, t)), [1, 1, 1], 'a fund that is not a rehearsal still tells its LPs');
  // Having issued a live report, that fund can no longer be marked.
  const late = await w.request(`/${OTHER_FUND}/rehearsal`, PREPARER, 'POST', { currency: 'USD', reason: 'Invented synthetic records' });
  assert.equal(late.body.error, 'live_fund');
  w.db.exec("INSERT INTO vc_funds (id, name, slug, status) VALUES (21, 'Live one', 'spinout-fund-i', 'investing')");
  assert.equal((await w.request('/21/rehearsal', PREPARER, 'POST', { currency: 'USD', reason: 'Invented synthetic records' })).body.error, 'live_fund');
  const gp = await w.request(`/${FUND}/rehearsal`, GP, 'POST', { currency: 'USD', reason: 'Invented synthetic records' });
  assert.deepEqual([gp.status, gp.body.error], [403, 'admin_required']);
});

test('the recovery file puts both issue guards back exactly as the migration wrote them, and may run twice', async () => {
  const w = await prepare(world());
  const guards = () => w.db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'fund_report_periods' ORDER BY name").all().map((r: any) => [r.name, r.sql]);
  const before = guards();
  const names = ['fund_report_periods_rehearsal_issue_insert', 'fund_report_periods_rehearsal_issue_update'];
  for (const n of names) assert.ok(before.some(([name]: any) => name === n), n);
  const fix = readFileSync(new URL('../sql/forward-fixes/202612221343_10653_fund_close_rehearsal.fix.sql', import.meta.url), 'utf8');
  for (const n of names) w.db.exec(`DROP TRIGGER ${n}`);
  w.db.exec(fix); w.db.exec(fix);
  assert.deepEqual(guards(), before);
  assert.throws(() => w.db.exec(`UPDATE fund_report_periods SET status = 'issued' WHERE id = ${PERIOD}`), /fund_close_rehearsal/);
});

const undo = (w: World, id: number, who = PREPARER, reason: unknown = 'Marked the wrong fund') => w.request(`/${id}/rehearsal/undo`, who, 'POST', { reason });
test('a mark made by mistake is undone: the fund reports live again, its rehearsal is read by nobody, and it cannot be marked twice', async () => {
  const w = await prepare(world()); const body = await read(w);
  assert.equal((await w.request(path('/close'), GP, 'POST', { digest: body.digest })).status, 201);
  assert.deepEqual([(await undo(w, FUND, GP)).status, (await undo(w, FUND, GP)).body.error], [403, 'admin_required']);
  for (const reason of [null, 'short', 'x'.repeat(501)]) assert.equal((await undo(w, FUND, PREPARER, reason)).body.error, 'invalid_undo');
  // The parallel vehicle's close runs through the main fund, so it goes first.
  assert.deepEqual([(await undo(w, FUND)).status, (await undo(w, FUND)).body.error], [409, 'entities_marked']);
  assert.equal((await undo(w, EUR_FUND)).status, 200);
  assert.equal((await read(w)).entities.length, 1, 'the undone entity leaves the close');
  assert.deepEqual(await mine(w, LP_EUR), []);
  assert.equal((await undo(w, FUND)).status, 200);
  assert.deepEqual((await w.request(path(), GP)).body, { rehearsal: false });
  assert.notEqual((await w.request(path(), LP_A)).body.error, 'lp_checklist_denied', 'an LP is no longer told of a close');
  assert.deepEqual(await mine(w, LP_A), []);
  for (const act of ['/close', '/issue']) assert.equal((await w.request(path(act), GP, 'POST', { digest: body.digest })).body.error, 'not_a_rehearsal');
  assert.throws(() => w.db.exec("UPDATE fund_period_closes SET status = 'issued', issued_by = 1, issued_at = '2025-01-01'"), /no longer a rehearsal/, 'an issue already on its way is refused by the store');
  assert.equal((await undo(w, FUND)).body.error, 'not_a_rehearsal');
  assert.equal((await w.request(`/${FUND}/rehearsal`, PREPARER, 'POST', { currency: 'USD', reason: 'Invented synthetic records' })).body.error, 'mark_undone');
  assert.equal(count(w, 'activity_logs', "action = 'fund_close_rehearsal_undone'"), 2);
  assert.throws(() => w.db.exec('UPDATE fund_close_rehearsals SET undone_at = NULL, undone_by = NULL, undone_reason = NULL'), /only be undone/);
  assert.throws(() => w.db.exec('DELETE FROM fund_close_rehearsals'), /never deleted/);
  // The live path that the mark had closed is open again.
  const live = await liveRequest(w, `/${FUND}/report-periods`, GP, { period: 'Q3 2024', period_start: START, period_end: END, narrative: { letter: ['Invented.'], developments: [], outlook: [], subsequent: [] }, issue: true });
  assert.equal(live.status, 201, JSON.stringify(live.body));
});
test('a rehearsal whose statements were issued keeps its mark, on every entity', async () => {
  const w = await prepare(world());
  for (const r of await closeAndIssue(w)) assert.ok(r.status < 300, JSON.stringify(r.body));
  for (const id of [EUR_FUND, FUND]) assert.deepEqual([(await undo(w, id)).status, (await undo(w, id)).body.error], [409, 'rehearsal_issued']);
  assert.equal((await mine(w, LP_A)).length, 1);
  assert.equal(count(w, 'activity_logs', "action = 'fund_close_rehearsal_undone'"), 0);
});

test('a carry split stays held whatever else is resolved', async () => {
  const w = await prepare(world()); proposeCarry(w.db);
  w.db.exec("UPDATE fund_distributions SET status = 'paid', distributed_at = '2024-12-20 09:00:00', amount_cents = amount_cents - 1 WHERE source_liquidity_event_id = 50");
  const body = await read(w);
  assert.deepEqual(body.holds.filter((h: any) => h.item === 'waterfall').map((h: any) => [h.kind, h.amount_minor]), [['rule_not_approved', 2]]);
  assert.equal(calc(body, 'carry_split').value, null);
});

// ── What the checklist holds, the LP statement holds ─────────────────────────
const UNDATED = `INSERT INTO fund_distributions (id, fund_id, lp_id, amount_cents, distribution_type, status, distributed_at, created_at) VALUES (900, ${FUND}, ${LP_ROW_A}, 9000000, 'exit_proceeds', 'paid', NULL, '2024-12-01 00:00:00')`;
const other = (kind: string, value: number) => (w: World) => record(w, { uid: `other-${kind}`, kind, value, supersedes_id: live(w, kind) });
type Shown = [called: number | null, uncalled: number | null, distributed: number | null, dpi: number | null, tvpi: number | null, fee: number | null, nav: number | null];
const LP_HOLDS: Array<{ name: string; hold: (w: World) => unknown; held: string[]; shown: Shown }> = [
  { name: 'a paid distribution with no date', hold: (w) => w.db.exec(UNDATED), held: ['distributed', 'dpi', 'tvpi'], shown: [90_000_000, 30_000_000, null, null, null, 600_000, 100_700_030] },
  { name: 'an independent calls total that differs', hold: other('calls_issued', 1), held: ['called', 'dpi', 'tvpi'], shown: [null, null, 27_000_000, null, null, 600_000, 100_700_030] },
  { name: 'an independent distributions total that differs', hold: other('distributions', 1), held: ['distributed', 'dpi', 'tvpi'], shown: [90_000_000, 30_000_000, null, null, null, 600_000, 100_700_030] },
  { name: 'an independent fee total that differs', hold: other('fees', 1), held: ['fees'], shown: [90_000_000, 30_000_000, 27_000_000, 3000, 14_189, null, 100_700_030] },
  { name: 'an independent NAV that differs', hold: other('nav', 1), held: ['tvpi', 'nav'], shown: [90_000_000, 30_000_000, 27_000_000, 3000, null, 600_000, null] },
];
for (const c of LP_HOLDS) {
  test(`${c.name} is held on the LP statement as it is on the checklist`, async () => {
    const w = await prepare(world());
    assert.deepEqual((await mine(w, LP_A))[0].statement.held, [], 'nothing is held before');
    await c.hold(w); const body = await read(w); const { statement: s } = (await mine(w, LP_A))[0];
    assert.deepEqual(s.held, c.held);
    assert.deepEqual([s.called_cents, s.uncalled_cents, s.distributed_cents, s.dpi_bps, s.tvpi_bps, s.management_fee.cents, s.nav_share.cents], c.shown);
    for (const key of c.held) assert.deepEqual([calc(body, key).state, calc(body, key).value], ['held', null], key);
    for (const line_ of [s.management_fee, s.nav_share]) if (line_.cents === null) assert.match(line_.reason, /^Held: /);
    assert.equal(s.nav_complete, !c.held.includes('nav')); assert.equal(s.held_share, null);
  });
}

test('a position in another currency holds the LP NAV for that reason, never as a missing price or a held amount of zero', async () => {
  const w = await prepare(world());
  w.db.exec(`UPDATE portfolio_positions SET currency = 'EUR' WHERE id = ${POS.dunlowe}`);
  const { statement: s } = (await mine(w, LP_A))[0];
  const reason = 'Held: a position is recorded in EUR, and this statement is in USD.';
  assert.deepEqual([s.nav_share, s.held_share, s.nav_held, s.nav_complete, s.tvpi_bps], [{ cents: null, reason }, { cents: null, reason }, 'currency_mixed', false, null]);
  assert.deepEqual(s.held, ['tvpi', 'nav']);
  assert.deepEqual([s.priced, s.positions], [6, 6]);
  const unpriced = await prepare(world({ price: true })); const { statement: p } = (await mine(unpriced, LP_A))[0];
  assert.deepEqual([p.nav_held, p.held_share.cents, p.held], ['missing_price', 15_000_000, ['tvpi', 'nav']]);
});

// ── One correction in force ──────────────────────────────────────────────────
/** Two drafts correcting Q4 2024, both closed and approved. */
async function twoCorrections() {
  const { w } = await corrected(); period(w.db, 102, 'Q4 2024 second correction', PERIOD);
  const digest: Record<number, string> = {};
  for (const id of [101, 102]) {
    digest[id] = (await read(w, id)).digest;
    assert.equal((await w.request(path('/close', id), GP, 'POST', { digest: digest[id] })).status, 201);
    assert.equal((await w.request(path('/approve', id), REVIEWER, 'POST', { digest: digest[id] })).status, 200);
  }
  return { w, issue: async (id: number) => { const r = await w.request(path('/issue', id), GP, 'POST', { digest: (await read(w, id)).digest }); return [r.status, r.body.error ?? null]; } };
}
const states = async (w: World) => (await mine(w, LP_A)).filter((s: any) => s.state !== 'provisional').map((s: any) => [s.period_id, s.state]);

test('one issued correction per period: a second is refused at every step, and correcting the correction is not', async () => {
  const { w, issue } = await twoCorrections();
  assert.deepEqual(await issue(101), [200, null]);
  assert.deepEqual(await issue(102), [409, 'already_corrected']);
  period(w.db, 103, 'Q4 2024 third correction', PERIOD);
  const { digest } = await read(w, 103);
  assert.equal((await w.request(path('/close', 103), GP, 'POST', { digest })).body.error, 'already_corrected');
  assert.equal(count(w, 'fund_period_closes', 'report_period_id = 103'), 0);
  assert.deepEqual(await states(w), [[101, 'current'], [100, 'superseded']]);
  // The next correction names the version in force.
  period(w.db, 104, 'Q4 2024 correction, corrected', 101);
  for (const r of await closeAndIssue(w, 104, true)) assert.ok(r.status < 300, JSON.stringify(r.body));
  assert.deepEqual(await states(w), [[104, 'current'], [101, 'superseded'], [100, 'superseded']]);
});

test('an approval of a second correction is refused once the first is issued', async () => {
  const { w } = await corrected(); period(w.db, 102, 'Q4 2024 second correction', PERIOD);
  const { digest } = await read(w, 102);
  assert.equal((await w.request(path('/close', 102), GP, 'POST', { digest })).status, 201);
  for (const r of await closeAndIssue(w, 101, true)) assert.ok(r.status < 300, JSON.stringify(r.body));
  const again = await w.request(path('/approve', 102), REVIEWER, 'POST', { digest: (await read(w, 102)).digest });
  assert.deepEqual([again.status, again.body.error], [409, 'already_corrected']);
});

test('two corrections issued at once: the one whose write lands second changes nothing', async () => {
  const { w, issue } = await twoCorrections();
  // The other issue lands after this one has passed every read and before its own write.
  const batch = w.env.DB.batch; let first: unknown = null;
  w.env.DB.batch = async (statements: unknown[]) => {
    if (!first) { first = 'landing'; first = await issue(101); }
    return batch.call(w.env.DB, statements);
  };
  const second = await issue(102); w.env.DB.batch = batch;
  assert.deepEqual([first, second], [[200, null], [409, 'already_corrected']]);
  assert.deepEqual(await states(w), [[101, 'current'], [100, 'superseded']]);
  assert.equal(count(w, 'fund_close_statements', 'report_period_id = 102'), 0);
  assert.equal(count(w, 'activity_logs', "action = 'fund_close_statements_issued' AND json_extract(details, '$.period_id') = 102"), 0);
  assert.equal(w.db.prepare('SELECT status FROM fund_report_periods WHERE id = 102').get()!.status, 'draft');
});

// ── Deleting a draft ─────────────────────────────────────────────────────────
test('a draft with an exception owner or a close on file says why it cannot be deleted, and one with neither is deleted', async () => {
  const drop = (w: World) => liveRequest(w, `/${FUND}/report-periods/${PERIOD}`, GP, { revision: `write-${PERIOD}` }, 'DELETE');
  const kept = 'This draft has a named exception owner or a saved close on file, so it is kept and cannot be deleted.';
  for (const on of ['owner', 'close', 'nothing']) {
    const w = await prepare(world(on === 'owner' ? { price: true } : {})); const body = await read(w);
    if (on === 'owner') assert.equal((await w.request(path('/owner'), GP, 'PUT', { digest: body.digest, key: body.holds[0].key, role: 'gp' })).status, 200);
    if (on === 'close') assert.equal((await w.request(path('/close'), GP, 'POST', { digest: body.digest })).status, 201);
    w.db.exec('PRAGMA foreign_keys = ON'); // As D1 runs; the seed is written without it.
    const res = await drop(w);
    assert.deepEqual([res.status, res.body.message ?? null], on === 'nothing' ? [200, null] : [409, kept], on);
    assert.equal(count(w, 'fund_report_periods', `id = ${PERIOD}`), on === 'nothing' ? 0 : 1);
    assert.equal(count(w, 'activity_logs', "action = 'fund_report_draft_deleted'"), on === 'nothing' ? 1 : 0);
  }
});
