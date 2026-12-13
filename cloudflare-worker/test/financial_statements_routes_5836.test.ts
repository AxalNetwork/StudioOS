/**
 * D5836 (#5836, part 1) — the read routes over D5833's statement store, over the
 * full migrated schema with signed requests:
 *   · the venture's founder, a co-founder and an admin read; an advisor, an
 *     investor and a stranger get the same 404 (no raw ledger figure for them);
 *   · the latest revision of each statement, a superseded revision by its uid,
 *     and the pins with the revision each points at;
 *   · amounts stay the store's exact text, zero, negative and absent apart;
 *   · an unknown revision, another venture's revision and an unreadable filter
 *     are refused by code.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/financial_statements_routes_5836.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import router, { mount } from '../src/routes/financial_statements.ts';
import { fromQuickBooks } from '../src/services/financialStatements/quickbooks.ts';
import { pinRevision, writeSnapshot } from '../src/services/financialStatements/store.ts';

const JWT_SECRET = 'synthetic-5836-only-not-a-real-credential'.repeat(2);
const FOUNDER = 1, COFOUNDER = 2, ADVISOR = 3, STRANGER = 4, INVESTOR = 5, ADMIN = 6, PROJECT = 50, OTHER = 51;
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/accounting/${name}.json`, import.meta.url), 'utf8'));
const QB_BS = fixture('quickbooks_balance_sheet'), QB_PL = fixture('quickbooks_profit_and_loss');
const asUser = (id: number, founder_id: number | null, role = 'founder') => ({ id, role, founder_id, licences: [role] } as any);

async function world() {
  const db = new DatabaseSync(':memory:', { ...SCHEMA_OPTIONS });
  loadSchema(db);
  const u = db.prepare('INSERT INTO users (id, role, name, email, founder_id, is_active) VALUES (?, ?, ?, ?, ?, 1)');
  u.run(FOUNDER, 'founder', 'Fay', 'fay@example.test', 10);
  u.run(COFOUNDER, 'founder', 'Cid', 'cid@example.test', 20);
  u.run(ADVISOR, 'advisor', 'Ava', 'ava@example.test', null);
  u.run(STRANGER, 'founder', 'Sol', 'sol@example.test', 40);
  u.run(INVESTOR, 'investor', 'Ivy', 'ivy@example.test', null);
  u.run(ADMIN, 'admin', 'Ada', 'ada@example.test', null);
  db.prepare('INSERT INTO projects (id, name, founder_id) VALUES (?, ?, ?)').run(PROJECT, 'Venture', 10);
  db.prepare('INSERT INTO projects (id, name, founder_id) VALUES (?, ?, ?)').run(OTHER, 'Other', 40);
  const m = db.prepare("INSERT INTO project_members (project_id, user_id, role, status) VALUES (?, ?, ?, 'accepted')");
  m.run(PROJECT, COFOUNDER, 'cofounder'); m.run(PROJECT, ADVISOR, 'advisor'); m.run(PROJECT, INVESTOR, 'investor');
  const i = db.prepare("INSERT INTO integrations (id, uid, user_id, provider_key, status, auth_type) VALUES (?, ?, ?, ?, 'active', 'oauth2')");
  i.run(1, 'int-qb-founder', FOUNDER, 'quickbooks'); i.run(4, 'int-qb-stranger', STRANGER, 'quickbooks');
  const env: any = { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development' };
  const founder = { user: asUser(FOUNDER, 10), projectId: PROJECT };
  const bs = (as_of: string) => fromQuickBooks(QB_BS, { realm_id: '9130350000000001', requested: { as_of } });
  const first = await writeSnapshot(env, founder, 1, bs('2026-09-30'));
  // A correction of the same statement: a new revision that supersedes the first.
  const corrected = structuredClone(QB_BS);
  const second = await writeSnapshot(env, founder, 1, fromQuickBooks(mutateFirstAmount(corrected), { realm_id: '9130350000000001', requested: { as_of: '2026-09-30' } }));
  await writeSnapshot(env, founder, 1, fromQuickBooks(QB_PL, { realm_id: '9130350000000001', requested: { start: '2026-04-01', end: '2026-09-30' } }));
  const pin = await pinRevision(env, founder, first.uid, 'Use of Funds evidence');
  const other = await writeSnapshot(env, { user: asUser(STRANGER, 40), projectId: OTHER }, 4, bs('2026-06-30'));
  return { db, env, first, second, pin, other };
}
/** Change one cash account's amount so the second write is a correction, not `unchanged`. */
function mutateFirstAmount(body: any): any {
  const walk = (n: any): boolean => {
    if (n && typeof n === 'object') {
      if (Array.isArray(n.ColData) && n.ColData[1] && /^-?\d/.test(String(n.ColData[1].value ?? ''))) { n.ColData[1].value = '1.00'; return true; }
      for (const v of Object.values(n)) if (walk(v)) return true;
    }
    return false;
  };
  assert.ok(walk(body), 'the fixture has an amount to correct');
  return body;
}

const app = new Hono<any>();
app.route(mount.path, mount.router as any);
app.onError((err, c) => c.json({ detail: err.message }, (AUTH_ERROR_STATUSES[err.message] || 500) as any));
async function get(env: any, path: string, who: number | null) {
  const headers: Record<string, string> = {};
  if (who != null) headers.Authorization = `Bearer ${await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET))}`;
  const res = await app.request(path, { headers }, env);
  return { status: res.status, body: await res.json().catch(() => null) as any, cache: res.headers.get('cache-control') };
}

test('mounted at /api/financial-statements, reads only', () => {
  assert.equal(mount.path, '/api/financial-statements');
  assert.equal(mount.router, router);
  assert.deepEqual([...new Set((router as any).routes.map((r: any) => r.method))], ['GET']);
});

test('the founder, a co-founder and an admin read; an advisor, an investor and a stranger get the same 404', async () => {
  const w = await world();
  for (const who of [FOUNDER, COFOUNDER, ADMIN]) {
    const r = await get(w.env, `/api/financial-statements/${PROJECT}`, who);
    assert.equal(r.status, 200, String(who));
    assert.equal(r.cache, 'private, no-store');
  }
  for (const who of [ADVISOR, INVESTOR, STRANGER]) {
    for (const p of [`/api/financial-statements/${PROJECT}`, `/api/financial-statements/${PROJECT}/pins`, `/api/financial-statements/${PROJECT}/revisions/${w.first.uid}`]) {
      const r = await get(w.env, p, who);
      assert.deepEqual([r.status, r.body.error], [404, 'project_not_found'], `${who} ${p}`);
      assert.ok(!JSON.stringify(r.body).includes('232959'), 'no figure in a refusal');
    }
  }
  assert.equal((await get(w.env, `/api/financial-statements/${PROJECT}`, null)).status, 401);
  assert.equal((await get(w.env, '/api/financial-statements/0', FOUNDER)).status, 404);
  assert.equal((await get(w.env, '/api/financial-statements/abc', FOUNDER)).status, 404);
});

test('latest: one current revision per statement, the correction counted, exact amounts with their states', async () => {
  const w = await world();
  const r = await get(w.env, `/api/financial-statements/${PROJECT}`, FOUNDER);
  assert.deepEqual(r.body.items.map((s: any) => [s.report, s.revision, s.revisions]), [['balance_sheet', 2, 2], ['profit_and_loss', 1, 1]]);
  const bs = r.body.items[0];
  assert.equal(bs.uid, w.second.uid);
  assert.equal(bs.superseded_by, null);
  const states = new Set(bs.lines.map((l: any) => l.state));
  for (const s of ['value', 'zero', 'absent']) assert.ok(states.has(s), s);
  assert.ok(bs.lines.some((l: any) => /^-/.test(String(l.amount_minor))), 'a negative amount stays negative');
  for (const l of bs.lines) if (l.amount != null) assert.equal(typeof l.amount, 'string', 'exact text, never a float');
  assert.ok(!JSON.stringify(r.body).includes(w.other.uid), 'another venture\'s statement is not here');
  const pl = await get(w.env, `/api/financial-statements/${PROJECT}?report=profit_and_loss`, FOUNDER);
  assert.deepEqual(pl.body.items.map((s: any) => s.report), ['profit_and_loss']);
  assert.deepEqual([(await get(w.env, `/api/financial-statements/${PROJECT}?report=cash_flow`, FOUNDER)).body.error], ['invalid_report']);
});

test('a revision by its uid, superseded or not; pins point at their revision and say it was superseded', async () => {
  const w = await world();
  const old = await get(w.env, `/api/financial-statements/${PROJECT}/revisions/${w.first.uid}`, FOUNDER);
  assert.equal(old.status, 200);
  assert.deepEqual([old.body.item.revision, old.body.item.superseded_by], [1, w.second.uid]);
  const pins = await get(w.env, `/api/financial-statements/${PROJECT}/pins`, COFOUNDER);
  assert.deepEqual(pins.body.items.map((p: any) => [p.uid, p.snapshot_uid, p.revision, p.superseded_by, p.purpose]),
    [[w.pin.uid, w.first.uid, 1, w.second.uid, 'Use of Funds evidence']]);
  const foreign = await get(w.env, `/api/financial-statements/${PROJECT}/revisions/${w.other.uid}`, FOUNDER);
  assert.deepEqual([foreign.status, foreign.body.error], [404, 'snapshot_not_found'], 'another venture\'s revision is not found here');
  assert.deepEqual((await get(w.env, `/api/financial-statements/${PROJECT}/revisions/not-a-uid`, FOUNDER)).body.error, 'snapshot_not_found');
});

/*
 * D9670 (#9670): `figures` on the latest and exact-revision reads — each the
 * contract's own `supportedFigure` of that item, with exact strings, zero and
 * negative apart, the four missing states apart, provenance kept, an old uid's
 * own figures, and no write, token refresh or provider call behind a read.
 */
const FIG = 52;
const BIG = '90071992547409931.07'; // minor units 9007199254740993107: far beyond Number.MAX_SAFE_INTEGER
type L = { source_key: string; label: string; section: null; kind: any; amount: unknown };
const line = (source_key: string, kind: string, amount: unknown, label = source_key): L => ({ source_key, label, section: null, kind, amount });
const snap = (report: 'balance_sheet' | 'profit_and_loss', requested: any, returned: any, lines: L[], basis: any = 'accrual') =>
  ({ provider: 'quickbooks' as const, entity_key: 'realm-9670', report, basis, currency: 'USD', requested, returned, lines });

async function figuresWorld() {
  const w = await world();
  w.db.prepare('INSERT INTO projects (id, name, founder_id) VALUES (?, ?, ?)').run(FIG, 'Figures', 10);
  w.db.prepare("INSERT INTO project_members (project_id, user_id, role, status) VALUES (?, ?, 'cofounder', 'accepted')").run(FIG, COFOUNDER);
  w.db.prepare("INSERT INTO project_members (project_id, user_id, role, status) VALUES (?, ?, ?, 'accepted')").run(FIG, ADVISOR, 'advisor');
  w.db.prepare("INSERT INTO project_members (project_id, user_id, role, status) VALUES (?, ?, ?, 'accepted')").run(FIG, INVESTOR, 'investor');
  const f = { user: asUser(FOUNDER, 10), projectId: FIG };
  const put = (s: any) => writeSnapshot(w.env, f, 1, s);
  const negative = await put(snap('balance_sheet', { as_of: '2026-06-30' }, { as_of: '2026-06-30' },
    [line('bank:1', 'cash_account', '-12.34'), line('BankAccounts', 'cash_total', '-12.34', 'Total Bank Accounts')], 'cash'));
  const zero = await put(snap('balance_sheet', { as_of: '2026-07-31' }, { as_of: '2026-07-31' }, [line('BankAccounts', 'cash_total', '0.00', 'Total Bank Accounts')]));
  const big = await put(snap('balance_sheet', { as_of: '2026-08-31' }, { as_of: '2026-08-31' }, [line('BankAccounts', 'cash_total', BIG, 'Total Bank Accounts')]));
  const noTotal = await put(snap('balance_sheet', { as_of: '2026-09-30' }, { as_of: '2026-09-30' }, [line('bank:1', 'cash_account', '500.00')]));
  // Returned period differs from the one asked for; revenue left empty, net income past the precision.
  const q1 = await put(snap('profit_and_loss', { start: '2026-01-01', end: '2026-03-31' }, { start: '2026-01-01', end: '2026-03-30' },
    [line('Income', 'revenue_total', null, 'Total Income'), line('NetIncome', 'net_income', '12.345', 'Net Income')]));
  const q2 = await put(snap('profit_and_loss', { start: '2026-04-01', end: '2026-06-30' }, null,
    [line('Income', 'revenue_total', '1500.00', 'Total Income'), line('NetIncome', 'net_income', '(250.50)', 'Net Income')]));
  // A correction: the same quarter read again with a different net income.
  const q2b = await put(snap('profit_and_loss', { start: '2026-04-01', end: '2026-06-30' }, null,
    [line('Income', 'revenue_total', '1500.00', 'Total Income'), line('NetIncome', 'net_income', '(260.50)', 'Net Income')]));
  assert.deepEqual([q2b.state, q2b.revision, q2b.supersedes], ['created', 2, q2.uid]);
  return { ...w, negative, zero, big, noTotal, q1, q2, q2b };
}
const byPeriod = (items: any[], report: string, key: string) => items.find((s: any) => s.report === report && JSON.stringify(s.requested).includes(key));

test('D9670: latest items carry the three supported figures, exact and with their provenance', async () => {
  const w = await figuresWorld();
  const r = await get(w.env, `/api/financial-statements/${FIG}`, FOUNDER);
  assert.equal(r.status, 200);
  assert.equal(r.cache, 'private, no-store');
  assert.ok(typeof r.body.read_at === 'string');
  for (const item of r.body.items) assert.deepEqual(Object.keys(item.figures), ['cash_balance', 'revenue', 'profit']);

  const neg = byPeriod(r.body.items, 'balance_sheet', '2026-06-30');
  assert.deepEqual(neg.figures.cash_balance, { state: 'recorded', amount: '-12.34', amount_minor: '-1234', currency: 'USD', basis: 'cash',
    period: { as_of: '2026-06-30' }, source_key: 'BankAccounts', label: 'Total Bank Accounts' });
  assert.deepEqual(neg.figures.revenue, { state: 'not_supported', reason: 'A balance sheet does not support revenue.' });
  assert.deepEqual(neg.figures.profit, { state: 'not_supported', reason: 'A balance sheet does not support profit.' });
  assert.equal(neg.lines.length, 2, 'every existing item field stays');

  const zero = byPeriod(r.body.items, 'balance_sheet', '2026-07-31').figures.cash_balance;
  assert.deepEqual([zero.state, zero.amount, zero.amount_minor], ['recorded', '0.00', '0'], 'zero is a recorded zero, not missing');

  const big = byPeriod(r.body.items, 'balance_sheet', '2026-08-31').figures.cash_balance;
  assert.deepEqual([big.amount, big.amount_minor], [BIG, '9007199254740993107'], 'no numeric conversion of a large amount');

  assert.deepEqual(byPeriod(r.body.items, 'balance_sheet', '2026-09-30').figures.cash_balance,
    { state: 'not_recorded', reason: 'The source report has no line for this figure.' }, 'a cash account is never summed into a cash total');

  const q1 = byPeriod(r.body.items, 'profit_and_loss', '2026-03-31');
  assert.deepEqual(q1.figures.revenue, { state: 'absent', reason: 'Not recorded in the source report.', source_key: 'Income' });
  assert.deepEqual(q1.figures.profit, { state: 'unreadable', reason: 'Unreadable in the source report.', source_key: 'NetIncome' });
  assert.deepEqual(q1.figures.cash_balance, { state: 'not_supported', reason: 'A profit and loss does not support cash balance.' });
  for (const f of Object.values(q1.figures) as any[]) assert.ok(!('amount' in f) && !('label' in f), 'no value or label made up for a missing figure');

  const q2 = byPeriod(r.body.items, 'profit_and_loss', '2026-04-01');
  assert.equal(q2.uid, w.q2b.uid, 'latest is the correction');
  assert.deepEqual(q2.figures.profit, { state: 'recorded', amount: '-260.50', amount_minor: '-26050', currency: 'USD', basis: 'accrual',
    period: { start: '2026-04-01', end: '2026-06-30' }, source_key: 'NetIncome', label: 'Net Income' });
  assert.equal(q2.figures.revenue.amount, '1500.00');
});

test('D9670: a returned period differing from the request is the figure\'s period', async () => {
  const w = await figuresWorld();
  const r = await get(w.env, `/api/financial-statements/${FIG}/revisions/${w.q1.uid}`, FOUNDER);
  assert.equal(r.status, 200);
  assert.equal(r.body.item.period_mismatch, true);
  // Neither figure is recorded here, so prove provenance on a recorded one written with a returned period.
  const s = await writeSnapshot(w.env, { user: asUser(FOUNDER, 10), projectId: FIG }, 1, snap('profit_and_loss',
    { start: '2026-10-01', end: '2026-10-31' }, { start: '2026-10-01', end: '2026-10-30' }, [line('Income', 'revenue_total', '7.00', 'Total Income')]));
  const one = await get(w.env, `/api/financial-statements/${FIG}/revisions/${s.uid}`, FOUNDER);
  assert.deepEqual(one.body.item.figures.revenue.period, { start: '2026-10-01', end: '2026-10-30' });
  assert.deepEqual(one.body.item.figures.profit, { state: 'not_recorded', reason: 'The source report has no line for this figure.' });
});

test('D9670: an old uid returns that revision\'s own figures and supersession; filters keep working', async () => {
  const w = await figuresWorld();
  const old = await get(w.env, `/api/financial-statements/${FIG}/revisions/${w.q2.uid}`, COFOUNDER);
  assert.equal(old.status, 200);
  assert.equal(old.cache, 'private, no-store');
  assert.deepEqual([old.body.item.uid, old.body.item.revision, old.body.item.superseded_by], [w.q2.uid, 1, w.q2b.uid]);
  assert.deepEqual([old.body.item.figures.profit.amount, old.body.item.figures.profit.amount_minor], ['-250.50', '-25050']);
  const now = await get(w.env, `/api/financial-statements/${FIG}/revisions/${w.q2b.uid}`, ADMIN);
  assert.deepEqual([now.body.item.superseded_by, now.body.item.figures.profit.amount], [null, '-260.50']);
  const foreign = await get(w.env, `/api/financial-statements/${FIG}/revisions/${w.other.uid}`, FOUNDER);
  assert.deepEqual([foreign.status, foreign.body.error], [404, 'snapshot_not_found']);
  assert.ok(!('figures' in foreign.body));
  const pl = await get(w.env, `/api/financial-statements/${FIG}?report=profit_and_loss`, FOUNDER);
  assert.ok(pl.body.items.length >= 2 && pl.body.items.every((s: any) => s.report === 'profit_and_loss' && s.figures.cash_balance.state === 'not_supported'));
  const pins = await get(w.env, `/api/financial-statements/${PROJECT}/pins`, FOUNDER);
  assert.ok(pins.body.items.every((p: any) => !('figures' in p)), 'the pins route is unchanged');
});

test('D9670: an advisor, an investor and a stranger get the same 404 with no figure; an empty venture reads empty', async () => {
  const w = await figuresWorld();
  for (const who of [ADVISOR, INVESTOR, STRANGER]) {
    for (const p of [`/api/financial-statements/${FIG}`, `/api/financial-statements/${FIG}/revisions/${w.q2.uid}`]) {
      const r = await get(w.env, p, who);
      assert.deepEqual([r.status, r.body.error], [404, 'project_not_found'], `${who} ${p}`);
      const text = JSON.stringify(r.body);
      assert.ok(!text.includes('figures') && !text.includes('260.50') && !text.includes('-12.34'), 'no figure in a refusal');
    }
  }
  w.db.prepare('INSERT INTO projects (id, name, founder_id) VALUES (53, ?, 10)').run('Empty');
  const e = await get(w.env, '/api/financial-statements/53', FOUNDER);
  assert.deepEqual([e.status, e.body.items], [200, []]);
});

test('D9670: reads write nothing, refresh nothing and call no provider', async () => {
  const w = await figuresWorld();
  const count = () => ['financial_statement_snapshots', 'financial_statement_lines', 'financial_statement_pins', 'integrations']
    .map(t => (w.db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as any).n);
  const integrations = () => JSON.stringify(w.db.prepare('SELECT * FROM integrations ORDER BY id').all());
  const before = [count(), integrations(), (w.db.prepare('SELECT total_changes() AS n').get() as any).n];
  const real = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = (async () => { calls += 1; throw new Error('a read must not call out'); }) as any;
  try {
    for (const p of [`/api/financial-statements/${FIG}`, `/api/financial-statements/${FIG}?report=balance_sheet`, `/api/financial-statements/${FIG}/revisions/${w.q2.uid}`]) {
      assert.equal((await get(w.env, p, FOUNDER)).status, 200, p);
    }
  } finally { globalThis.fetch = real; }
  assert.equal(calls, 0, 'no provider or token call');
  assert.deepEqual([count(), integrations(), (w.db.prepare('SELECT total_changes() AS n').get() as any).n], before, 'no row written or changed');
});

test('D5836 part 2: each item names the revision it corrected, so a reader can step back and forward', async () => {
  const w = await figuresWorld();
  const latest = (await get(w.env, `/api/financial-statements/${FIG}?report=profit_and_loss`, FOUNDER)).body.items.find((s: any) => s.requested.start === '2026-04-01');
  assert.deepEqual([latest.uid, latest.supersedes, latest.superseded_by], [w.q2b.uid, w.q2.uid, null]);
  const back = (await get(w.env, `/api/financial-statements/${FIG}/revisions/${latest.supersedes}`, COFOUNDER)).body.item;
  assert.deepEqual([back.uid, back.revision, back.supersedes, back.superseded_by], [w.q2.uid, 1, null, w.q2b.uid]);
  const single = (await get(w.env, `/api/financial-statements/${FIG}/revisions/${w.zero.uid}`, FOUNDER)).body.item;
  assert.equal(single.supersedes, null, 'a first revision corrected nothing');
  // Another venture's chain never leaks in: the main fixture's correction points only at its own first revision.
  const main = (await get(w.env, `/api/financial-statements/${PROJECT}?report=balance_sheet`, FOUNDER)).body.items[0];
  assert.equal(main.supersedes, w.first.uid);
});
