/**
 * D5836 part 5 (#5836; RA-42, RA-42 B case 3) — Beside Mercury and Stripe, over the full migrated schema with signed
 * requests and D5833's synthetic QuickBooks fixtures. The owner's answers of 2026-12-04:
 *   · Q1 A: Stripe beside revenue is Not recorded;
 *   · Q2 A: cash beside Mercury cash, compared on the same date only; revenue beside Mercury's bank credits for the
 *     same calendar month, compared only on a Cash basis; net income Not applicable;
 *   · Q3 A: the venture's founder only, from their own connections.
 * Nothing is summed or converted; a difference is given only when it is comparable.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/financial_statements_beside_5836.test.ts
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
import { mount } from '../src/routes/financial_statements.ts';
import { fromQuickBooks } from '../src/services/financialStatements/quickbooks.ts';
import { writeSnapshot } from '../src/services/financialStatements/store.ts';
import { calendarMonth, centsText } from '../src/services/financialStatements/beside.ts';

const JWT_SECRET = 'synthetic-5836-only-not-a-real-credential'.repeat(2);
const FOUNDER = 1, COFOUNDER = 2, ADMIN = 6, PROJECT = 50;
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/accounting/${name}.json`, import.meta.url), 'utf8'));
const asUser = (id: number, founder_id: number | null, role = 'founder') => ({ id, role, founder_id, licences: [role] } as any);

async function world({ mercury = true, basis = 'accrual' as 'accrual' | 'cash' } = {}) {
  const db = new DatabaseSync(':memory:', { ...SCHEMA_OPTIONS });
  loadSchema(db);
  const u = db.prepare('INSERT INTO users (id, role, name, email, founder_id, is_active) VALUES (?, ?, ?, ?, ?, 1)');
  u.run(FOUNDER, 'founder', 'Fay', 'fay@example.test', 10);
  u.run(COFOUNDER, 'founder', 'Cid', 'cid@example.test', 20);
  u.run(ADMIN, 'admin', 'Ada', 'ada@example.test', null);
  db.prepare('INSERT INTO projects (id, name, founder_id) VALUES (?, ?, ?)').run(PROJECT, 'Venture', 10);
  db.prepare("INSERT INTO project_members (project_id, user_id, role, status) VALUES (?, ?, 'cofounder', 'accepted')").run(PROJECT, COFOUNDER);
  const i = db.prepare("INSERT INTO integrations (id, uid, user_id, provider_key, status, auth_type) VALUES (?, ?, ?, ?, 'active', 'oauth2')");
  i.run(1, 'int-qb-founder', FOUNDER, 'quickbooks');
  if (mercury) i.run(2, 'int-mercury-founder', FOUNDER, 'mercury');
  i.run(3, 'int-mercury-cofounder', COFOUNDER, 'mercury');
  const env: any = { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development' };
  const founder = { user: asUser(FOUNDER, 10), projectId: PROJECT };
  const bs = await writeSnapshot(env, founder, 1, fromQuickBooks(fixture('quickbooks_balance_sheet'), { realm_id: '9130350000000001', requested: { as_of: '2026-10-31' } }));
  const plIn = fromQuickBooks(fixture('quickbooks_profit_and_loss'), { realm_id: '9130350000000001', requested: { start: '2026-10-01', end: '2026-10-31' } });
  const pl = await writeSnapshot(env, founder, 1, { ...plIn, basis, returned: { start: '2026-10-01', end: '2026-10-31' } } as any);
  const f = db.prepare("INSERT INTO mercury_raise_facts (integration_id, project_id, kind, fact_key, label, months, amount_cents, as_of) VALUES (?, ?, ?, ?, ?, 1, ?, ?)");
  if (mercury) { f.run(2, PROJECT, 'runway', 'runway', 'Runway', 76218018, '2026-11-01'); f.run(2, PROJECT, 'revenue', 'revenue:2026-10', '2026-10', 3861200, '2026-11-01'); }
  // The co-founder's own Mercury records other figures; the founder's view never reads them.
  f.run(3, PROJECT, 'runway', 'runway', 'Runway', 111, '2026-10-31');
  return { db, env, bs, pl };
}

const app = new Hono<any>();
app.route(mount.path, mount.router as any);
app.onError((err, c) => c.json({ detail: err.message }, (AUTH_ERROR_STATUSES[err.message] || 500) as any));
async function get(env: any, path: string, who: number) {
  const token = await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const res = await app.request(path, { headers: { Authorization: `Bearer ${token}` } }, env);
  return { status: res.status, body: await res.json().catch(() => null) as any };
}
async function totalOf(env: any, uid: string, figure: string) {
  const r = await get(env, `/api/financial-statements/${PROJECT}/revisions/${uid}`, FOUNDER);
  return r.body.item.figures[figure];
}
const beside = (env: any, uid: string, line: string, who = FOUNDER) => get(env, `/api/financial-statements/${PROJECT}/revisions/${uid}/beside?line=${encodeURIComponent(line)}`, who);

test('D5836 p5: exact cents text and whole calendar months', () => {
  assert.deepEqual(['76218018', '-5', '0', '100', 'x', null].map(v => centsText(v as any)), ['762180.18', '-0.05', '0.00', '1.00', null, null]);
  assert.equal(calendarMonth({ start: '2026-10-01', end: '2026-10-31' }), '2026-10');
  assert.equal(calendarMonth({ start: '2028-02-01', end: '2028-02-29' }), '2028-02');
  assert.equal(calendarMonth({ start: '2026-10-01', end: '2026-10-30' }), null);
  assert.equal(calendarMonth({ start: '2026-09-01', end: '2026-10-31' }), null);
  assert.equal(calendarMonth({ as_of: '2026-10-31' }), null);
});

test('D5836 p5 Q3 A: only the venture\'s founder reads it; a co-founder and an admin are refused with no figure', async () => {
  const w = await world();
  const cash = await totalOf(w.env, w.bs.uid, 'cash_balance');
  assert.equal((await beside(w.env, w.bs.uid, cash.source_key)).status, 200);
  for (const who of [COFOUNDER, ADMIN]) {
    const r = await beside(w.env, w.bs.uid, cash.source_key, who);
    assert.deepEqual([r.status, r.body.error], [403, 'founder_only'], String(who));
    assert.ok(!JSON.stringify(r.body).includes('762180'), 'no bank figure in a refusal');
  }
});

test('D5836 p5 Q2 A: cash beside the founder\'s own Mercury cash — a different date is never compared', async () => {
  const w = await world();
  const cash = await totalOf(w.env, w.bs.uid, 'cash_balance');
  const r = await beside(w.env, w.bs.uid, cash.source_key);
  assert.equal(r.body.figure, 'cash_balance');
  assert.equal(r.body.ledger.amount_minor, cash.amount_minor);
  const [m, s] = r.body.rows;
  assert.deepEqual([m.source, m.label, m.state, m.amount, m.amount_minor, m.currency], ['mercury', 'Mercury · balance', 'value', '762180.18', '76218018', 'USD']);
  assert.deepEqual(m.period, { as_of: '2026-11-01' });
  assert.deepEqual([m.comparable, m.difference, m.reason], [false, null, 'Different period.']);
  assert.deepEqual([s.source, s.state], ['stripe', 'not_applicable']);
  // The same date: compared, a difference and no total.
  assert.notEqual(cash.period.as_of, '2026-11-01');
  w.db.prepare("UPDATE mercury_raise_facts SET as_of = ? WHERE integration_id = 2 AND fact_key = 'runway'").run(cash.period.as_of);
  const same = (await beside(w.env, w.bs.uid, cash.source_key)).body.rows[0];
  assert.equal(same.comparable, true);
  assert.equal(same.difference_minor, (BigInt('76218018') - BigInt(cash.amount_minor)).toString());
  assert.equal(same.difference, centsText(same.difference_minor));
  assert.ok(!('total' in (await beside(w.env, w.bs.uid, cash.source_key)).body), 'never summed');
});

test('D5836 p5 Q1 A, Q2 A: revenue beside Mercury\'s credits for the month, compared only on a Cash basis; Stripe Not recorded', async () => {
  const accrual = await world();
  const rev = await totalOf(accrual.env, accrual.pl.uid, 'revenue');
  const r = await beside(accrual.env, accrual.pl.uid, rev.source_key);
  assert.equal(r.body.figure, 'revenue');
  const [m, s] = r.body.rows;
  assert.deepEqual([m.label, m.amount, m.comparable, m.difference], ['Mercury · bank credits, cash basis', '38612.00', false, null]);
  assert.match(m.reason, /^Different basis/);
  assert.deepEqual([s.label, s.state, s.amount, s.reason], ['Stripe · revenue', 'not_recorded', null, 'Stripe revenue for a period is not stored; only MRR snapshots are.']);
  const cash = await world({ basis: 'cash' });
  const c = (await beside(cash.env, cash.pl.uid, rev.source_key)).body.rows[0];
  assert.deepEqual([c.comparable, c.reason], [true, null]);
  assert.equal(c.difference_minor, (BigInt('3861200') - BigInt(rev.amount_minor)).toString());
  cash.db.prepare("DELETE FROM mercury_raise_facts WHERE fact_key = 'revenue:2026-10'").run();
  const none = (await beside(cash.env, cash.pl.uid, rev.source_key)).body.rows[0];
  assert.deepEqual([none.state, none.amount], ['not_recorded', null]);
});

test('D5836 p5: net income is Not applicable; a non-total is refused; no Mercury says so, never a zero', async () => {
  const w = await world({ mercury: false });
  const net = await totalOf(w.env, w.pl.uid, 'profit');
  if (net.state === 'recorded') {
    const r = await beside(w.env, w.pl.uid, net.source_key);
    assert.deepEqual(r.body.rows.map((x: any) => [x.source, x.state]), [['mercury', 'not_applicable'], ['stripe', 'not_applicable']]);
  }
  const cash = await totalOf(w.env, w.bs.uid, 'cash_balance');
  const off = (await beside(w.env, w.bs.uid, cash.source_key)).body.rows[0];
  assert.deepEqual([off.state, off.amount, off.amount_minor], ['not_connected', null, null], 'the co-founder\'s Mercury is never the founder\'s');
  const item = (await get(w.env, `/api/financial-statements/${PROJECT}/revisions/${w.bs.uid}`, FOUNDER)).body.item;
  const other = item.lines.find((l: any) => l.source_key !== cash.source_key && l.state === 'value');
  assert.deepEqual([(await beside(w.env, w.bs.uid, other.source_key)).body.error], ['not_a_total']);
  assert.deepEqual([(await get(w.env, `/api/financial-statements/${PROJECT}/revisions/${w.bs.uid}/beside`, FOUNDER)).body.error], ['line_required']);
});
