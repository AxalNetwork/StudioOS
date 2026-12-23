/**
 * D10639 part 2 (#10639): the cash bridge, the versioned assumptions, the
 * scenario comparison and the board-pack choice, over the migrated schema with
 * signed requests. Every venture, person and figure here is made up.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/runway_bridge_10639.test.ts
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { mount } from '../src/routes/runway_bridge.ts';
import { writeSnapshot } from '../src/services/financialStatements/store.ts';
import { addDays, aroundText, dateAfterMonths, lastClosedMonth, monthEnd } from '../src/services/runwayBridge/dates.ts';
import { staleBalance } from '../src/services/runwayBridge/bridge.ts';
import { compare, project as plan, viewOf } from '../src/services/runwayBridge/forecast.ts';
import { canonical, fingerprintOf, readAssumptions, readScenarios } from '../src/services/runwayBridge/assumptions.ts';
import { packCsv } from '../src/services/runwayBridge/exportPack.ts';
import { choosePack, packRevision, readBooks, readRevision, saveRevision } from '../src/services/runwayBridge/store.ts';
import { runwayOf } from '../src/services/saasMetrics.ts';

const JWT_SECRET = 'synthetic-10639-only-not-a-real-credential'.repeat(2);
const FOUNDER = 1, COFOUNDER = 2, ADVISOR = 3, STRANGER = 4, INVESTOR = 5, ADMIN = 6, PROJECT = 50, OTHER = 51, MEETING = 70, OTHER_MEETING = 71;
const TODAY = '2026-12-17', INC = 'quickbooks:inc-1:USD', LTD = 'quickbooks:ltd-1:GBP';
const asUser = (id: number, founder_id: number | null, role = 'founder') => ({ id, role, founder_id, licences: [role] } as any);
const FAY = { user: asUser(FOUNDER, 10), projectId: PROJECT };

type Flow = { basis?: 'cash' | 'accrual'; income: unknown; expenses: unknown };
const bs = (as_of: string, cash: unknown, o: any = {}) => ({ provider: 'quickbooks', entity_key: 'inc-1', report: 'balance_sheet', basis: 'accrual', currency: 'USD',
  requested: { as_of }, returned: { as_of }, lines: [{ source_key: 'total:BankAccounts', label: 'Total Bank Accounts', section: null, kind: 'cash_total', amount: cash }], ...o } as any);
const pl = (month: string, f: Flow, o: any = {}) => ({ provider: 'quickbooks', entity_key: 'inc-1', report: 'profit_and_loss', basis: f.basis ?? 'cash', currency: 'USD',
  requested: { start: `${month}-01`, end: monthEnd(month) }, returned: { start: `${month}-01`, end: monthEnd(month) }, lines: [
    { source_key: 'total:Income', label: 'Total Income', section: null, kind: 'revenue_total', amount: f.income },
    { source_key: 'total:Expenses', label: 'Total Expenses', section: null, kind: 'expense_total', amount: f.expenses }], ...o } as any);
/** Aug 31 to Nov 30: 1,000,000 → 950,000 → 900,000 → 850,000 less collections on the way. All three reconcile. */
const RECONCILED = [
  bs('2026-08-31', '1000000.00'), pl('2026-09', { income: '60000.00', expenses: '110000.00' }),
  bs('2026-09-30', '950000.00'), pl('2026-10', { income: '70000.00', expenses: '120000.00' }),
  bs('2026-10-31', '900000.00'), pl('2026-11', { income: '67000.00', expenses: '152000.00' }), bs('2026-11-30', '815000.00'),
];

async function world(statements: any[] = RECONCILED) {
  const db = new DatabaseSync(':memory:', { ...SCHEMA_OPTIONS });
  loadSchema(db);
  const u = db.prepare('INSERT INTO users (id, role, name, email, founder_id, is_active) VALUES (?, ?, ?, ?, ?, 1)');
  u.run(FOUNDER, 'founder', 'Fay', 'fay@example.test', 10); u.run(COFOUNDER, 'founder', 'Cid', 'cid@example.test', 20);
  u.run(ADVISOR, 'advisor', 'Ava', 'ava@example.test', null); u.run(STRANGER, 'founder', 'Sol', 'sol@example.test', 40);
  u.run(INVESTOR, 'investor', 'Ivy', 'ivy@example.test', null); u.run(ADMIN, 'admin', 'Ada', 'ada@example.test', null);
  const p = db.prepare('INSERT INTO projects (id, name, founder_id) VALUES (?, ?, ?)');
  p.run(PROJECT, 'Venture', 10); p.run(OTHER, 'Other', 40);
  const m = db.prepare("INSERT INTO project_members (project_id, user_id, role, status) VALUES (?, ?, ?, 'accepted')");
  m.run(PROJECT, COFOUNDER, 'cofounder'); m.run(PROJECT, ADVISOR, 'advisor'); m.run(PROJECT, INVESTOR, 'investor');
  const i = db.prepare("INSERT INTO integrations (id, uid, user_id, provider_key, status, auth_type) VALUES (?, ?, ?, 'quickbooks', 'active', 'oauth2')");
  i.run(1, 'int-1', FOUNDER); i.run(4, 'int-4', STRANGER);
  const e = db.prepare("INSERT INTO compliance_events (id, project_id, jurisdiction, event_type, title, due_date) VALUES (?, ?, 'US-DE', ?, ?, ?)");
  e.run(MEETING, PROJECT, 'board_meeting', 'December board meeting', '2026-12-29'); e.run(OTHER_MEETING, OTHER, 'board_meeting', 'Their meeting', '2026-12-29');
  e.run(72, PROJECT, 'board_meeting', 'November board meeting', '2026-11-20'); e.run(73, PROJECT, 'annual_report', 'Annual report', '2026-12-20');
  const env: any = { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development' };
  for (const s of statements) await writeSnapshot(env, FAY, 1, s);
  return { db, env };
}
const books = async (env: any, entity = INC, today = TODAY) => (await readBooks(env, FAY, today)).find((b) => `${b.provider}:${b.entity_key}:${b.currency}` === entity)!;

const app = new Hono<any>();
app.route(mount.path, mount.router as any);
app.onError((err, c) => c.json({ detail: err.message }, (AUTH_ERROR_STATUSES[err.message] || 500) as any));
async function call(env: any, method: string, path: string, who: number | null, body?: unknown, claims: object = {}) {
  const headers: Record<string, string> = body === undefined ? {} : { 'content-type': 'application/json' };
  if (who != null) headers.Authorization = `Bearer ${await new SignJWT({ user_id: who, ...claims }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET))}`;
  const res = await app.request(`/api/runway-bridge${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, env);
  const text = await res.text();
  let json: any = null; try { json = JSON.parse(text); } catch { /* a file */ }
  return { status: res.status, body: json, text, cache: res.headers.get('cache-control') };
}
async function at(day: string, run: () => Promise<void>) {
  mock.timers.enable({ apis: ['Date'], now: Date.parse(`${day}T12:00:00Z`) });
  try { await run(); } finally { mock.timers.reset(); }
}

const A = { recurring_burn_minor: 15200000, one_offs: [{ key: 'audit', label: 'Annual audit', amount_minor: 2400000, due_on: '2027-01-10' }],
  collections: [{ key: 'a', label: 'Customer A', amount_minor: 6800000, due_on: '2026-12-15' }, { key: 'b', label: 'Customer B', amount_minor: 7200000, due_on: '2027-01-20' }, { key: 'c', label: 'Customer A', amount_minor: 7400000, due_on: '2027-02-18' }],
  reserves: [{ key: 'hiring', label: 'Hiring reserve', amount_minor: 6000000 }] };
const S = { delays: [{ collection_key: 'a', days: 60 }], hires: [{ key: 'eng', role: 'Engineer', start_month: '2027-01', monthly_minor: 1200000 }] };

// ───────────────────────────────────────────────────────────── the bridge

test('three closed periods reconcile, each line with its source and date', async () => {
  const { env } = await world();
  const b = await books(env);
  assert.deepEqual(b.periods.map((p) => [p.month, p.state, p.opening.amount_minor, p.collections.amount_minor, p.outflows.amount_minor, p.closing.amount_minor, p.difference_minor]), [
    ['2026-09', 'resolved', 100000000, 6000000, 11000000, 95000000, 0],
    ['2026-10', 'resolved', 95000000, 7000000, 12000000, 90000000, 0],
    ['2026-11', 'resolved', 90000000, 6700000, 15200000, 81500000, 0],
  ]);
  for (const p of b.periods) {
    for (const l of [p.opening, p.collections, p.outflows, p.closing]) assert.ok(l.source?.statement_uid && l.source.imported_at && l.source.period, p.month);
    assert.deepEqual(p.closing.source!.period, { as_of: p.as_of });
    assert.deepEqual(p.outflows.source!.period, { start: `${p.month}-01`, end: p.as_of });
  }
  const v = viewOf({ books: b, assumptions: readAssumptions({}), scenarios: { delays: [], hires: [] } });
  // The one runway rule (D10478), over the same two dated figures.
  assert.deepEqual(v.runway.read, runwayOf({ value: 81500000, as_of: '2026-11-30' }, { value: 8500000, as_of: '2026-11-30' }));
  assert.equal(v.runway.read!.months, 9.6);
  assert.equal(v.runway.cash_out_on, '2027-09-18');
});

test('a period that does not reconcile returns the difference, unresolved, and no runway', async () => {
  const s = RECONCILED.map((x) => (x.report === 'balance_sheet' && x.requested.as_of === '2026-11-30' ? bs('2026-11-30', '1315000.00') : x));
  const { env } = await world(s);
  const b = await books(env), last = b.periods[2];
  assert.deepEqual([last.state, last.difference_minor, last.net_burn_minor], ['unresolved', 50000000, null]);
  assert.deepEqual([last.collections.amount_minor, last.closing.amount_minor], [6700000, 131500000], 'no line is plugged');
  assert.deepEqual(b.periods.map((p) => p.state), ['resolved', 'resolved', 'unresolved'], 'the other periods still show');
  const v = viewOf({ books: b, assumptions: readAssumptions(A), scenarios: { delays: [], hires: [] } });
  assert.deepEqual([v.runway.state, v.runway.read, v.runway.cash_out_on, v.commitments.state, v.comparison.state], ['unresolved', null, null, 'unresolved', 'unresolved']);
});

test('outflows are every cost the statement records: cost of sales is in them, and nothing is plugged', async () => {
  const net = (amount: unknown) => ({ source_key: 'group:NetIncome', label: 'Net Income', section: null, kind: 'net_income', amount });
  const nov = (income: unknown, expenses: unknown, n: unknown) => { const x = pl('2026-11', { income, expenses }); x.lines.push(net(n)); return x; };
  const last = async (x: any) => (await books((await world([...RECONCILED.slice(0, 5), x, RECONCILED[6]])).env)).periods[2];
  // 152,000 of costs: 112,000 of expenses and 40,000 of cost of sales, which the expense total leaves out.
  const cogs = await last(nov('67000.00', '112000.00', '-85000.00'));
  assert.deepEqual([cogs.state, cogs.outflows.amount_minor, cogs.difference_minor, cogs.net_burn_minor], ['resolved', 15200000, 0, 8500000]);
  assert.equal(cogs.outflows.source!.label, 'Total Income less Net Income');
  const same = await last(nov('67000.00', '152000.00', '-85000.00'));
  assert.equal(same.outflows.source!.label, 'Total Expenses', 'the listed total stands when it is the whole cost');
  // Net income never forces a match: 5,000 the books do not explain is still shown.
  const off = await last(nov('67000.00', '112000.00', '-80000.00'));
  assert.deepEqual([off.state, off.difference_minor, off.net_burn_minor], ['unresolved', -500000, null]);
  const unread = await last(nov('67000.00', '112000.00', 'n/a'));
  assert.deepEqual([unread.state, unread.outflows.amount_minor, unread.difference_minor], ['unresolved', 11200000, -4000000], 'an unreadable net income is not used');
  const other = await last(nov('67000.00', '1000.00', '90000.00'));
  assert.deepEqual([other.state, other.outflows.amount_minor], ['unresolved', 100000], 'never an outflow below zero');
});

test('restricted funds leave cash available; a release is dated; an accrual month and an unreadable line are not used', async () => {
  const { env } = await world([...RECONCILED.slice(0, 5), pl('2026-11', { basis: 'accrual', income: '67000.00', expenses: '152000.00' }), RECONCILED[6]]);
  assert.match((await books(env)).periods[2].reason!, /not on a cash basis/);
  assert.equal((await books(env)).periods[2].collections.amount_minor, null, 'accrual income holds unpaid invoices');
  const w = await world([...RECONCILED.slice(0, 5), pl('2026-11', { income: '67000.00', expenses: 'n/a' }), RECONCILED[6]]);
  const bad = (await books(w.env)).periods;
  assert.deepEqual(bad.map((p) => p.state), ['resolved', 'resolved', 'unavailable']);
  assert.equal(bad[2].outflows.amount_minor, null);
  assert.deepEqual([bad[2].closing.amount_minor, bad[2].net_burn_minor], [81500000, null]);

  const r = await world();
  await at(TODAY, async () => {
    const mark = await call(r.env, 'POST', `/${PROJECT}/restrictions`, FOUNDER, { entity: INC, amount_minor: 4500000, effective_on: '2026-10-02', reason: 'Lease deposit' });
    assert.equal(mark.status, 200);
    let b = await books(r.env);
    assert.deepEqual(b.periods.map((p) => [p.restricted_minor, p.unrestricted_minor]), [[0, 95000000], [4500000, 85500000], [4500000, 77000000]]);
    assert.equal(viewOf({ books: b, assumptions: readAssumptions({}), scenarios: { delays: [], hires: [] } }).runway.read!.months, 9.1, '770,000 over 85,000');
    assert.equal((await call(r.env, 'POST', `/${PROJECT}/restrictions/${mark.body.uid}/release`, FOUNDER, { effective_on: '2026-10-01', reason: 'Early' })).body.error, 'date_invalid');
    assert.equal((await call(r.env, 'POST', `/${PROJECT}/restrictions/${mark.body.uid}/release`, FOUNDER, { effective_on: '2026-11-15', reason: 'Lease ended' })).status, 200);
    b = await books(r.env);
    assert.deepEqual(b.periods.map((p) => p.restricted_minor), [0, 4500000, 0], 'the past month keeps what was restricted then');
    assert.equal((await call(r.env, 'POST', `/${PROJECT}/restrictions/${mark.body.uid}/release`, FOUNDER, { effective_on: '2026-11-15', reason: 'Again' })).body.error, 'already_released');
    for (const body of [{ amount_minor: 0 }, { amount_minor: 1.5 }, { reason: ' ' }, { effective_on: '2026-12-18' }, { effective_on: '2026-02-30' }, { entity: LTD }]) {
      const x = await call(r.env, 'POST', `/${PROJECT}/restrictions`, FOUNDER, { entity: INC, amount_minor: 1, effective_on: '2026-10-02', reason: 'x', ...body });
      assert.ok(x.status === 400 || x.status === 404, JSON.stringify(body));
    }
  });
  assert.throws(() => r.db.exec('UPDATE runway_restrictions SET amount_minor = 1'), /immutable/);
});

test('burn of zero or less is a dated cash trend: no months, no infinity', async () => {
  const s = [bs('2026-08-31', '856000.00'), pl('2026-09', { income: '100.00', expenses: '100.00' }), bs('2026-09-30', '856000.00'), pl('2026-10', { income: '12000.00', expenses: '0.00' }),
    bs('2026-10-31', '868000.00'), pl('2026-11', { income: '24000.00', expenses: '12000.00' }), bs('2026-11-30', '880000.00')];
  const { env } = await world(s);
  const v = viewOf({ books: await books(env), assumptions: readAssumptions({ recurring_burn_minor: 0 }), scenarios: { delays: [], hires: [] } });
  assert.deepEqual([v.runway.state, v.runway.read!.months, v.runway.read!.reason, v.runway.cash_out_on], ['not_applicable', null, 'not_burning', null]);
  assert.deepEqual(v.trend, [{ as_of: '2026-09-30', minor: 85600000 }, { as_of: '2026-10-31', minor: 86800000 }, { as_of: '2026-11-30', minor: 88000000 }]);
  assert.equal(v.comparison.scenarios[0].forward.state, 'not_applicable', 'planned burn of exactly 0');
  assert.doesNotMatch(JSON.stringify(v), /Infinity|∞/);
  const zero = await world([...s.slice(0, 5), pl('2026-11', { income: '12000.00', expenses: '12000.00' }), bs('2026-11-30', '868000.00')]);
  assert.equal(viewOf({ books: await books(zero.env), assumptions: readAssumptions({}), scenarios: { delays: [], hires: [] } }).runway.state, 'not_applicable', 'burn of exactly 0');
});

test('a missing balance stays unresolved and two currencies are never one total', async () => {
  const gbp = (x: any) => ({ ...x, entity_key: 'ltd-1', currency: 'GBP' });
  const { env } = await world([...RECONCILED, gbp(bs('2026-09-30', '5000.00')), gbp(pl('2026-10', { income: '1.00', expenses: '2.00' })), gbp(pl('2026-11', { income: '1.00', expenses: '2.00' })), gbp(bs('2026-11-30', '4000.00'))]);
  const ltd = await books(env, LTD);
  assert.deepEqual(ltd.periods.map((p) => p.state), ['unresolved', 'unresolved', 'unresolved']);
  assert.deepEqual([ltd.periods[1].closing.state, ltd.periods[1].closing.reason, ltd.periods[2].opening.state], ['missing', 'No balance for 2026-10-31.', 'missing']);
  assert.equal(ltd.periods[1].closing.amount_minor, null, 'never zero');
  await at(TODAY, async () => {
    const r = await call(env, 'GET', `/${PROJECT}`, FOUNDER);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.entities.map((e: any) => [e.id, e.view.runway.state]), [[INC, 'runway'], [LTD, 'unresolved']]);
    assert.deepEqual([r.body.combined.state, r.body.combined.currencies], ['unresolved', ['GBP', 'USD']]);
    assert.ok(!Object.keys(r.body.combined).some((k) => /minor|amount|months/.test(k)), 'the total is a state, not a number');
    assert.equal((await call((await world()).env, 'GET', `/${PROJECT}`, FOUNDER)).body.combined, null);
  });
});

test('two statements that disagree about one day are not chosen between; an open month is not a closed period', async () => {
  const { env } = await world([...RECONCILED, bs('2026-11-30', '1.00', { basis: 'cash' }), bs('2026-12-31', '5.00')]);
  const b = await books(env);
  assert.equal(b.as_of, '2026-11-30', 'December is not over');
  assert.deepEqual([b.periods[2].state, b.periods[2].closing.amount_minor], ['unresolved', null]);
  assert.match(b.periods[2].reason!, /different cash/);
});

// ───────────────────────────────────────────────────────────── dates

test('months and dates: month ends, leap February, UTC, and a runway date that keeps the month end', () => {
  assert.deepEqual([monthEnd('2027-02'), monthEnd('2028-02'), lastClosedMonth('2026-12-31'), lastClosedMonth('2027-01-01')], ['2027-02-28', '2028-02-29', '2026-11', '2026-12']);
  assert.equal(addDays('2026-12-15', 60), '2027-02-13');
  assert.equal(addDays('2027-03-13', 1), '2027-03-14', 'no day is lost to a clock change');
  assert.deepEqual([dateAfterMonths('2026-11-30', 3), dateAfterMonths('2027-02-28', 1), dateAfterMonths('2027-01-30', 1), dateAfterMonths('2026-11-30', 10.1), dateAfterMonths('2026-11-30', 0.5)],
    ['2027-02-28', '2027-03-31', '2027-02-28', '2027-10-03', '2026-12-16']);
  assert.deepEqual([dateAfterMonths('2026-11-30', Infinity), dateAfterMonths('2026-11-30', 5000)], [null, null]);
  assert.deepEqual(['2027-10-10', '2027-10-11', '2027-10-20', '2027-10-21'].map(aroundText), ['early Oct 2027', 'mid Oct 2027', 'mid Oct 2027', 'late Oct 2027']);
  const stale = (as_of: string, day: string) => staleBalance({ provider: 'quickbooks', as_of }, day).stale;
  assert.deepEqual([stale('2026-11-30', '2026-12-31'), stale('2026-11-30', '2027-01-01'), stale('2027-01-31', '2027-03-01'), stale('2027-01-31', '2027-03-03')], [false, true, false, true],
    'not on the last day of the open month, and not before the cadence');
});

// ───────────────────────────────────────────────────────────── scenarios

const shuffles = <T,>(xs: T[]): T[][] => (xs.length < 2 ? [xs] : xs.flatMap((x, i) => shuffles([...xs.slice(0, i), ...xs.slice(i + 1)]).map((r) => [x, ...r])));

test('base, delayed collection, new hire and both, against base; the default rule does not move', async () => {
  const { env } = await world();
  const b = await books(env), a = readAssumptions(A), s = readScenarios(S, a), c = compare(b, a, s);
  // 815,000 at 30 Nov. Base: -152+68; -152-24+72; -152+74 (thousands).
  assert.deepEqual(c.scenarios.map((x) => [x.key, ...x.closing.map((m) => m.minor / 100000)]), [['base', 731, 627, 549], ['delayed', 663, 559, 549], ['hire', 731, 615, 525], ['both', 663, 547, 525]]);
  assert.deepEqual(c.scenarios.map((x) => x.closing.map((m) => m.diff_minor / 100000)), [[0, 0, 0], [-68, -68, 0], [0, -12, -24], [-68, -80, -24]]);
  assert.deepEqual(c.scenarios.map((x) => x.runway.read!.months), [9.6, 9.6, 9.6, 9.6]);
  assert.deepEqual(c.scenarios.map((x) => [x.average_burn_minor, x.forward.read!.months, x.forward.read!.rule]), [
    [8866667, 9.2, 'forward_three_month_average'], [8866667, 9.2, 'forward_three_month_average'], [9666667, 8.4, 'forward_three_month_average'], [9666667, 8.4, 'forward_three_month_average']]);
  assert.deepEqual(c.scenarios.map((x) => x.forward_diff_months), [0, 0, -0.8, -0.8]);
  assert.equal(c.scenarios[0].forward.read!.burn_as_of, '2027-02-28');
  const p = plan(b, a, { delays: [], hires: [] }, 4);
  assert.deepEqual(p.months.map((m) => m.net_minor / 100000), [-84, -104, -78, -152]);
  assert.deepEqual(plan(b, readAssumptions({ ...A, reserves: [] }), { delays: [], hires: [] }, 4).months, p.months, 'a reserve is not an outflow');
  const old = plan(b, readAssumptions({ ...A, collections: [{ key: 'z', label: 'Late', amount_minor: 100, due_on: '2026-11-30' }] }), { delays: [], hires: [] }, 4);
  assert.deepEqual([old.passed.map((x) => x.key), old.months.flatMap((m) => m.collections)], [['z'], []], 'a date in the closed month is listed, not counted');
  assert.deepEqual([plan(b, readAssumptions({}), { delays: [], hires: [] }, 4).state, plan(b, readAssumptions({}), { delays: [], hires: [] }, 4).months], ['not_recorded', []]);
});

test('the same inputs in any order give the same fingerprint and the same figures', async () => {
  const { env } = await world();
  const b = await books(env);
  const s2 = { delays: [...S.delays, { collection_key: 'c', days: 20 }], hires: [...S.hires, { key: 'sales', role: 'Sales', start_month: '2027-02', monthly_minor: 900000 }] };
  const flip = (o: any) => Object.fromEntries(Object.entries(o).reverse());
  const seen = new Set<string>(); const figures = new Set<string>(); let n = 0;
  for (const collections of shuffles(A.collections)) for (const delays of shuffles(s2.delays)) for (const hires of shuffles(s2.hires)) for (const f of [(x: any) => x, flip]) {
    const a = readAssumptions(f({ ...A, collections: collections.map(f) })), s = readScenarios(f({ delays: delays.map(f), hires: hires.map(f) }), a);
    seen.add(await fingerprintOf(canonical(f({ assumptions: a, scenarios: s, books: b })))); figures.add(JSON.stringify(compare(b, a, s))); n += 1;
  }
  assert.deepEqual([n, seen.size, figures.size], [48, 1, 1]);
  const more = readAssumptions({ ...A, recurring_burn_minor: 15200001 });
  assert.ok(!seen.has(await fingerprintOf(canonical({ assumptions: more, scenarios: readScenarios(s2, more), books: b }))), 'one unit changes it');
  // Two delays of one collection would depend on their order, so they are refused.
  assert.throws(() => readScenarios({ delays: [...S.delays, { collection_key: 'a', days: 5 }] }, readAssumptions(A)), /same item twice/);
  assert.throws(() => readScenarios({ delays: [{ collection_key: 'nope', days: 5 }] }, readAssumptions(A)), /does not hold/);
  for (const bad of [{ recurring_burn_minor: -1 }, { recurring_burn_minor: 1.5 }, { cash: 5 }, { one_offs: [{ key: 'x', label: 'x', amount_minor: 1, due_on: '2027-02-30' }] }]) assert.throws(() => readAssumptions(bad), /./);
});

// ───────────────────────────────────────────────────────────── revisions

test('revisions append; a later save never changes an earlier one; the same content writes nothing', async () => {
  const { db, env } = await world();
  const one = await saveRevision(env, FAY, { entity: INC, assumptions: A }, TODAY);
  const first = JSON.stringify(await readRevision(env, FAY, one.uid, TODAY));
  const same = await saveRevision(env, FAY, { entity: INC, assumptions: { ...A, collections: [...A.collections].reverse() } }, TODAY);
  assert.deepEqual([one.revision, same.state, same.uid], [1, 'unchanged', one.uid]);
  const two = await saveRevision(env, FAY, { entity: INC, scenarios: S }, TODAY);
  assert.deepEqual([two.state, two.revision], ['created', 2]);
  assert.notEqual(two.fingerprint, one.fingerprint);
  assert.deepEqual((await readRevision(env, FAY, two.uid, TODAY)).view.assumptions, readAssumptions(A), 'what is left out is carried forward');
  // The books are corrected after the save; the saved revision still reads as it was saved.
  await writeSnapshot(env, FAY, 1, bs('2026-11-30', '1.00'));
  assert.equal(JSON.stringify(await readRevision(env, FAY, one.uid, TODAY)), first);
  assert.throws(() => db.exec("UPDATE runway_revisions SET body_json = '{}'"), /immutable/);
  await at(TODAY, async () => {
    const r = await call(env, 'GET', `/${PROJECT}`, FOUNDER);
    assert.deepEqual(r.body.revisions.map((x: any) => [x.revision, x.changed]), [[2, ['Scenarios changed']], [1, ['First revision']]]);
  });
});

test('two people saving at once take two numbers and neither save is lost', async () => {
  const { db, env } = await world();
  const saves = await Promise.all([1, 2, 3, 4].map((n) => saveRevision(env, FAY, { entity: INC, assumptions: { ...A, recurring_burn_minor: n } }, TODAY)));
  assert.deepEqual(saves.map((s) => s.revision).sort(), [1, 2, 3, 4]);
  const rows = db.prepare('SELECT revision, body_json FROM runway_revisions ORDER BY revision').all() as any[];
  assert.deepEqual(rows.map((r) => JSON.parse(r.body_json).assumptions.recurring_burn_minor).sort(), [1, 2, 3, 4]);
  for (const s of saves) assert.equal(JSON.parse(rows[s.revision - 1].body_json).assumptions.recurring_burn_minor, saves.indexOf(s) + 1);
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM activity_logs WHERE action = 'runway_revision_saved'").get() as any).n, 4);
});

test('a save that lands while another is being written is not undone by what the other carried forward', async () => {
  const { db, env } = await world();
  await saveRevision(env, FAY, { entity: INC, assumptions: A }, TODAY);
  const batch = env.DB.batch.bind(env.DB);
  let between = true;
  // The second save has read r1 and is about to write; a first one saves r2 with a new burn at that moment.
  env.DB.batch = async (q: any) => {
    if (between) { between = false; await saveRevision(env, FAY, { entity: INC, assumptions: { ...A, recurring_burn_minor: 777 } }, TODAY); }
    return batch(q);
  };
  const late = await saveRevision(env, FAY, { entity: INC, scenarios: S }, TODAY);
  assert.equal(late.revision, 3);
  const bodies = (db.prepare('SELECT body_json FROM runway_revisions ORDER BY revision').all() as any[]).map((r) => JSON.parse(r.body_json));
  assert.deepEqual(bodies.map((b) => b.assumptions.recurring_burn_minor), [15200000, 777, 777], 'r3 carries r2, not r1');
  assert.equal(bodies[2].scenarios.hires.length, 1);
});

test('an edit names the revision it read; one saved meanwhile stops it, and a repeated save is not a conflict', async () => {
  const { db, env } = await world();
  const count = () => (db.prepare('SELECT COUNT(*) AS n FROM runway_revisions').get() as any).n;
  await at(TODAY, async () => {
    const save = (body: object) => call(env, 'POST', `/${PROJECT}/revisions`, FOUNDER, { entity: INC, ...body });
    for (const expected_revision of [undefined, null, '0', -1, 0.5]) {
      for (const edit of [{ assumptions: A }, { scenarios: { delays: [], hires: [] } }]) {
        const r = await save({ ...edit, expected_revision });
        assert.deepEqual([r.status, r.body.error], [400, 'expected_revision_required'], JSON.stringify({ edit, expected_revision }));
      }
    }
    assert.equal((await save({ assumptions: A, expected_revision: 3 })).body.error, 'revision_changed', 'nothing is saved yet, so r3 was never read');
    assert.equal(count(), 0);
    assert.equal((await save({ assumptions: A, expected_revision: 0 })).body.revision, 1);
    // Two people open r1. The first saves r2.
    const second = { assumptions: { ...A, recurring_burn_minor: 777 }, expected_revision: 1 };
    assert.equal((await save(second)).body.revision, 2);
    const late = await save({ assumptions: { ...A, recurring_burn_minor: 1 }, expected_revision: 1 });
    assert.deepEqual([late.status, late.body.error], [409, 'revision_changed']);
    assert.match(late.body.message, /^r2 was saved since you opened this\. Nothing was saved\./);
    assert.equal(count(), 2);
    // The first person's save sent again, as after a lost answer: the same revision, not a conflict and not an r3.
    const again = await save(second);
    assert.deepEqual([again.status, again.body.state, again.body.revision], [200, 'unchanged', 2]);
    // Saving the books as they are sends no edit, so it needs no number.
    assert.equal((await save({})).status, 200);
    assert.equal(count(), 2);
  });
});

test('an edit that loses the race inside the write is refused, not saved on top', async () => {
  const { db, env } = await world();
  await saveRevision(env, FAY, { entity: INC, assumptions: A }, TODAY);
  const batch = env.DB.batch.bind(env.DB);
  let between = true;
  env.DB.batch = async (q: any) => {
    if (between) { between = false; await saveRevision(env, FAY, { entity: INC, assumptions: { ...A, recurring_burn_minor: 777 }, expected_revision: 1 }, TODAY); }
    return batch(q);
  };
  await assert.rejects(saveRevision(env, FAY, { entity: INC, assumptions: { ...A, recurring_burn_minor: 1 }, expected_revision: 1 }, TODAY), (e: any) => e.code === 'revision_changed' && e.status === 409);
  const last = db.prepare('SELECT revision, body_json FROM runway_revisions ORDER BY revision DESC LIMIT 1').get() as any;
  assert.deepEqual([last.revision, JSON.parse(last.body_json).assumptions.recurring_burn_minor], [2, 777]);
});

// ───────────────────────────────────────────────────────────── the board pack

const ACCOUNTING = ['financial_statement_snapshots', 'financial_statement_lines', 'financial_statement_pins', 'mercury_raise_facts', 'metrics_snapshots', 'integrations', 'compliance_events', 'runway_restrictions', 'runway_revisions'];
const dump = (db: DatabaseSync) => ACCOUNTING.map((t) => [t, db.prepare('SELECT name FROM sqlite_master WHERE name = ?').get(t) ? JSON.stringify(db.prepare(`SELECT * FROM ${t}`).all()) : null]);

test('choosing writes one choice and no accounting record; the export prints that revision, not the latest', async () => {
  const { db, env } = await world();
  await at(TODAY, async () => {
    const one = await saveRevision(env, FAY, { entity: INC, assumptions: A, scenarios: S }, TODAY);
    const before = dump(db);
    assert.ok(before.filter(([, v]) => v !== null).length >= 7);
    const r = await call(env, 'POST', `/${PROJECT}/packs/${MEETING}`, FOUNDER, { revision_uid: one.uid, expected_seq: 0 });
    assert.deepEqual([r.status, r.body.revision, r.body.seq], [200, 1, 1]);
    assert.deepEqual(dump(db), before);
    const two = await saveRevision(env, FAY, { entity: INC, assumptions: { ...A, recurring_burn_minor: 1 } }, TODAY);
    const x = await call(env, 'GET', `/${PROJECT}/packs/${MEETING}/2026-12-29`, FOUNDER);
    const shown = await call(env, 'GET', `/${PROJECT}/revisions/${one.uid}`, FOUNDER);
    assert.deepEqual([x.body.uid, x.body.view, x.body.export], [one.uid, shown.body.view, shown.body.export]);
    const csv = (await call(env, 'GET', `/${PROJECT}/packs/${MEETING}/2026-12-29/export.csv`, FOUNDER)).text;
    for (const line of ['Revision,r1', `Assumption fingerprint,${one.fingerprint}`, `Saved,${one.saved_at.slice(0, 10)}`, 'Cash as of,2026-11-30', 'Base runway,9.6 months', 'Closing cash 2026-12,731000.00,663000.00,731000.00,663000.00', 'Unrestricted operating cash,950000.00,900000.00,815000.00']) {
      assert.ok(csv.split('\r\n').includes(line), line);
    }
    assert.ok(!csv.includes(two.fingerprint));
    // One revision per pack: a second choice needs the seq it saw, and replaces nothing in the earlier row.
    assert.equal((await call(env, 'POST', `/${PROJECT}/packs/${MEETING}`, FOUNDER, { revision_uid: two.uid, expected_seq: 0 })).body.error, 'choice_changed');
    const raced = await Promise.allSettled([one.uid, two.uid].map((uid) => choosePack(env, FAY, MEETING, { revision_uid: uid, expected_seq: 1 }, TODAY)));
    assert.deepEqual(raced.map((z) => z.status).sort(), ['fulfilled', 'rejected']);
    assert.deepEqual((db.prepare('SELECT seq FROM runway_pack_choices ORDER BY seq').all() as any[]).map((z) => z.seq), [1, 2]);
    assert.equal((await call(env, 'GET', `/${PROJECT}`, FOUNDER)).body.pack.next.choice.seq, 2);
  });
});

test('a stale balance, an unresolved month, a held meeting and another venture’s meeting all block the pack', async () => {
  const { env } = await world();
  const one = await saveRevision(env, FAY, { entity: INC, assumptions: A }, TODAY);
  const choose = (event: number, today = TODAY, uid = one.uid) => choosePack(env, FAY, event, { revision_uid: uid, expected_seq: 0 }, today);
  const code = (c: string) => (e: any) => e.code === c;
  await assert.rejects(choose(72), code('meeting_held'));
  await assert.rejects(choose(OTHER_MEETING), code('meeting_not_found'));
  await assert.rejects(choose(73), code('meeting_not_found'), 'an annual report is not a board meeting');
  const late = await world(); late.db.exec(`UPDATE compliance_events SET due_date = '2027-01-15' WHERE id = ${MEETING}`);
  const l = await saveRevision(late.env, FAY, { entity: INC, assumptions: A }, TODAY);
  await assert.rejects(choosePack(late.env, FAY, MEETING, { revision_uid: l.uid, expected_seq: 0 }, '2027-01-02'), code('balance_stale'));
  assert.equal((late.db.prepare('SELECT COUNT(*) AS n FROM runway_pack_choices').get() as any).n, 0);
  const gap = await world(RECONCILED.filter((s) => s.requested.as_of !== '2026-11-30'));
  const g = await saveRevision(gap.env, FAY, { entity: INC, assumptions: A }, TODAY);
  await assert.rejects(choosePack(gap.env, FAY, MEETING, { revision_uid: g.uid, expected_seq: 0 }, TODAY), code('books_unresolved'));
});

test('a revision that no longer matches its fingerprint is withheld, never printed', async () => {
  const { db, env } = await world();
  const one = await saveRevision(env, FAY, { entity: INC, assumptions: A }, TODAY);
  await choosePack(env, FAY, MEETING, { revision_uid: one.uid, expected_seq: 0 }, TODAY);
  assert.match(packCsv(await packRevision(env, FAY, MEETING, '2026-12-29')), /Revision,r1/);
  db.exec('DROP TRIGGER trg_runway_revision_immutable');
  db.exec(`UPDATE runway_revisions SET body_json = replace(body_json, '15200000', '15200001')`);
  await assert.rejects(packRevision(env, FAY, MEETING, '2026-12-29'), (e: any) => e.code === 'export_withheld' && e.status === 409);
  await assert.rejects(readRevision(env, FAY, one.uid, TODAY), (e: any) => e.code === 'revision_unreadable');
});

// ───────────────────────────────────────────────────────────── who

test('reads: the team and an admin; an advisor, an investor and a stranger get one 404 with nothing in it', async () => {
  const { env } = await world();
  await at(TODAY, async () => {
    const one = await saveRevision(env, FAY, { entity: INC, assumptions: A }, TODAY);
    await choosePack(env, FAY, MEETING, { revision_uid: one.uid, expected_seq: 0 }, TODAY);
    const paths = [`/${PROJECT}`, `/${PROJECT}/revisions/${one.uid}`, `/${PROJECT}/packs/${MEETING}/2026-12-29`, `/${PROJECT}/packs/${MEETING}/2026-12-29/export.csv`];
    for (const who of [FOUNDER, COFOUNDER, ADMIN]) for (const p of paths) {
      const r = await call(env, 'GET', p, who);
      assert.deepEqual([r.status, r.cache], [200, 'private, no-store'], `${who} ${p}`);
    }
    for (const who of [ADVISOR, INVESTOR, STRANGER]) for (const p of paths) {
      const r = await call(env, 'GET', p, who);
      assert.deepEqual([r.status, r.body.error], [404, 'project_not_found'], `${who} ${p}`);
      assert.doesNotMatch(r.text, /inc-1|815|QuickBooks|r1/);
    }
    for (const p of paths) assert.equal((await call(env, 'GET', p, null)).status, 401);
    // The founder's revision is not readable through another venture they do not hold, nor by that venture's founder.
    assert.equal((await call(env, 'GET', `/${OTHER}/revisions/${one.uid}`, STRANGER)).body.error, 'revision_not_found');
    assert.equal((await call(env, 'GET', `/${OTHER}/packs/${MEETING}/2026-12-29`, STRANGER)).body.error, 'pack_not_chosen');
  });
});

test('writes: the venture’s owner only, with the reason; never a member, an admin, a support session or another venture', async () => {
  const { db, env } = await world();
  await at(TODAY, async () => {
    const one = await saveRevision(env, FAY, { entity: INC, assumptions: A }, TODAY);
    const mark = await call(env, 'POST', `/${PROJECT}/restrictions`, FOUNDER, { entity: INC, amount_minor: 5, effective_on: '2026-10-02', reason: 'x' });
    const writes: [string, object][] = [
      [`/${PROJECT}/revisions`, { entity: INC, assumptions: {} }], [`/${PROJECT}/packs/${MEETING}`, { revision_uid: one.uid, expected_seq: 0 }],
      [`/${PROJECT}/restrictions`, { entity: INC, amount_minor: 5, effective_on: '2026-10-02', reason: 'x' }], [`/${PROJECT}/restrictions/${mark.body.uid}/release`, { effective_on: '2026-10-03', reason: 'x' }],
    ];
    const rows = () => ['runway_revisions', 'runway_pack_choices', 'runway_restrictions'].map((t) => (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as any).n);
    const before = rows();
    for (const [p, body] of writes) {
      for (const who of [COFOUNDER, ADMIN]) {
        const r = await call(env, 'POST', p, who, body);
        assert.deepEqual([r.status, r.body.error], [403, 'owner_only'], `${who} ${p}`);
        assert.match(r.body.message, /Only the venture owner/);
      }
      for (const who of [ADVISOR, INVESTOR, STRANGER]) assert.equal((await call(env, 'POST', p, who, body)).status, 404, `${who} ${p}`);
      const support = await call(env, 'POST', p, FOUNDER, body, { impersonated_by: ADMIN });
      assert.deepEqual([support.status, support.body.error], [403, 'owner_only'], `support ${p}`);
    }
    assert.deepEqual(rows(), before);
    assert.equal((await call(env, 'POST', `/${OTHER}/packs/${OTHER_MEETING}`, STRANGER, { revision_uid: one.uid, expected_seq: 0 })).body.error, 'revision_not_found');
    assert.equal((await call(env, 'POST', `/${OTHER}/restrictions/${mark.body.uid}/release`, STRANGER, { effective_on: '2026-10-03', reason: 'x' })).body.error, 'restriction_not_found');
    const viewer = async (who: number) => (await call(env, 'GET', `/${PROJECT}`, who)).body.viewer;
    assert.deepEqual([(await viewer(FOUNDER)).owner, (await viewer(COFOUNDER)).owner, !!(await viewer(COFOUNDER)).reason, (await viewer(ADMIN)).owner], [true, false, true, false]);
  });
});
