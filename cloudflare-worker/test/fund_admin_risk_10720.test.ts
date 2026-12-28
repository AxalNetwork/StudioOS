/**
 * D10720 (#10720) — `GET /api/fund-admin/funds/:id/risk`, the five risk views behind ADPW-29. Real schema, the real
 * route, synthetic funds, companies and people.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/fund_admin_risk_10720.test.ts
 */
import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import riskRoute, { mount } from '../src/routes/fund_admin_risk.ts';
import { RISK_VIEWS } from '../src/services/fundAdminRisk.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over, onStatements } from './_d1_sqlite.mjs';
import { loadSchema } from './_schema_once.mjs';
import { ADMIN, FOUNDER, INVESTOR, JTI, ROLES, SUPER, envFor, tokenFor } from './_mercury_fixture.ts';

const app = new Hono<any>();
app.route(mount.path, riskRoute);
app.onError((err: any, c) => c.json({ detail: err?.message }, (AUTH_ERROR_STATUSES as any)[err?.message ?? ''] ?? 500));

/** Fund 1 is administered here, fund 2 belongs to an outside GP, fund 3 is administered and empty. */
function world(t: TestContext) {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  loadSchema(db);
  t.after(() => db.close());
  t.mock.method(console, 'warn', () => {}); t.mock.method(console, 'error', () => {});
  const u = db.prepare('INSERT INTO users (id, role, name, email, is_active) VALUES (?, ?, ?, ?, 1)');
  for (const [id, role] of Object.entries(ROLES)) u.run(Number(id), role, `User ${id}`, `user${id}@example.test`);
  db.exec(`INSERT INTO super_admins (user_id) VALUES (${SUPER});
    INSERT INTO user_sessions (user_id, jti, factor, created_at) VALUES (${SUPER}, '${JTI.superFresh}', 'totp', datetime('now')), (${ADMIN}, '${JTI.adminTotp}', 'totp', datetime('now'));
    INSERT INTO vc_funds (id, name, gp_user_id) VALUES (1, 'Fixture Fund I', NULL), (2, 'Outside Fund', ${FOUNDER}), (3, 'Empty Fund', ${SUPER});
    INSERT INTO company_profiles (id, uid, company_name) VALUES (70, 'co-a', 'Alder Labs, Inc.');
    INSERT INTO projects (id, uid, name, company_id) VALUES (7, 'p-a', 'Alder', 70), (8, 'p-b', 'Birch', NULL);
    INSERT INTO deals (id, uid, project_id) VALUES (50, 'deal-a', 7), (51, 'deal-b', 8);
    INSERT INTO closings (id, uid, deal_id, project_id, created_by) VALUES (60, 'cl-a', 50, 7, ${ADMIN}), (61, 'cl-b', 51, 8, ${ADMIN});
    INSERT INTO closing_lines (id, uid, closing_id, commitment_id, amount_cents, created_by) VALUES (61, 'line-a', 60, 1, 100, ${ADMIN}), (62, 'line-b', 61, 2, 100, ${ADMIN});
    INSERT INTO portfolio_positions (id, uid, fund_id, project_id, round_name, invested_amount, closing_line_uid) VALUES
      (11, 'pos-a', 1, 7, 'Seed', 1000, 'line-a'), (12, 'pos-b', 1, 8, 'Series A', 2000, 'line-b'), (13, 'pos-outside', 2, 7, 'Seed', 9999, NULL);
    INSERT INTO fund_position_valuations (id, uid, position_id, valuation_date, value_cents, source, recorded_by) VALUES
      (20, 'mark-old', 11, '2026-03-31', 100, 'Q1 memo', ${ADMIN}), (21, 'mark-a', 11, '2026-06-30', 300000, 'Q2 memo', ${ADMIN}), (22, 'mark-b', 12, '2026-06-30', 100000, 'Q2 memo', ${ADMIN});
    INSERT INTO limited_partners (id, fund_id, name, email, commitment_amount, status) VALUES (30, 1, 'Limited Partner A', 'lp-a@example.test', 1000, 'active');
    INSERT INTO fund_capital_calls (id, uid, fund_id, call_number, amount_cents, due_date, line_count) VALUES (40, 'call-1', 1, 1, 50000, '2020-01-31', 1);
    INSERT INTO capital_calls (id, uid, limited_partner_id, amount, amount_cents, due_date, status, fund_call_id) VALUES (41, 'cc-1', 30, 500, 50000, '2020-01-31', 'pending', 40);
    INSERT INTO capital_call_receipts (uid, capital_call_id, limited_partner_id, fund_id, amount_cents, received_on, recorded_by) VALUES ('r-1', 41, 30, 1, 20000, '2026-02-01', ${ADMIN});
  `);
  const get = async (fund: string | number = 1, { as = ADMIN, jti = (as === ADMIN ? JTI.adminTotp : undefined) as string | undefined, impersonated = false, env = {} as Record<string, unknown> } = {}) => {
    const res = await (app.request(`/api/fund-admin/funds/${fund}/risk`, { headers: { Authorization: `Bearer ${await tokenFor(as, { jti, impersonated })}` } }, envFor(db, env)) as Promise<Response>)
      .catch((e: unknown) => { if (e instanceof Response) return e; throw e; });
    const text = await res.text();
    const body = JSON.parse(text);
    return { status: res.status, text, body, view: (key: string) => body.views.find((v: any) => v.key === key) };
  };
  const failing = (pattern: RegExp) => ({ DB: onStatements(d1Over(db), (sql: string, st: any) => { if (pattern.test(sql)) st.all = st.first = st.run = async () => { throw new Error('storage down'); }; }) });
  const audits = () => (db.prepare("SELECT admin_user_id, filters_json FROM admin_audit_log WHERE action = 'fund_risk_read'").all() as any[]).map((r) => [r.admin_user_id, JSON.parse(r.filters_json)]);
  return { db, get, failing, audits };
}

test('the five views, in order, each with its record, date and figures', async (t) => {
  const { get } = world(t);
  const r = await get();
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.views.map((v: any) => [v.key, v.state]), [['exposures', 'value'], ['liquidity', 'value'], ['leverage', 'not_recorded'], ['valuation', 'value'], ['conflicts', 'not_recorded']]);
  assert.deepEqual(r.body.views.map((v: any) => v.key), RISK_VIEWS);

  const [a, b] = r.view('exposures').items;
  assert.deepEqual([a.record, a.label, a.round, a.as_of, a.figures], [{ kind: 'portfolio_position', id: 11, uid: 'pos-a' }, 'Alder', 'Seed', '2026-06-30', { value_cents: 300000, share: 0.75 }]);
  assert.equal(b.figures.share, 0.25);
  assert.ok(!r.text.includes('pos-outside'), 'another fund’s position is not here');

  const [mark] = r.view('valuation').items;
  assert.deepEqual([mark.record, mark.as_of, mark.source, mark.figures.value_cents], [{ kind: 'fund_position_valuation', id: 21, uid: 'mark-a' }, '2026-06-30', 'Q2 memo', 300000]);

  const [call] = r.view('liquidity').items;
  assert.deepEqual([call.record, call.label, call.as_of], [{ kind: 'fund_capital_call', id: 40, uid: 'call-1' }, 'Capital call 1', r.body.as_of]);
  assert.deepEqual(call.figures, { called_cents: 50000, received_cents: 20000, outstanding_cents: 30000, overdue_lines: 1 });
  assert.deepEqual(call.follow_up, { owner: null, due_on: '2020-01-31', href: '/admin/fund-admin/calls?fund=1' });
  assert.ok(!/Limited Partner A|lp-a@|invested/.test(r.text), 'no LP is named, and invested cost is never offered as value');
});

test('a view names what no record covers', async (t) => {
  const { get } = world(t);
  const r = await get();
  assert.deepEqual(Object.fromEntries(r.body.views.map((v: any) => [v.key, v.gaps.map((g: any) => g.key)])), { exposures: ['look_through'], liquidity: ['cash_coverage'], leverage: [], valuation: ['review_due'], conflicts: [] });
  for (const key of ['leverage', 'conflicts']) assert.deepEqual([r.view(key).items, typeof r.view(key).reason], [[], 'string'], key);
});

test('a fund with no records reads Not recorded in every view, with a reason and no figure', async (t) => {
  const { get } = world(t);
  const r = await get(3);
  for (const v of r.body.views) assert.deepEqual([v.state, v.items, v.reason.length > 0], ['not_recorded', [], true], v.key);
});

test('a position with no mark is Not recorded, never zero or its cost, and nobody gets a share', async (t) => {
  const { db, get } = world(t);
  db.exec('DELETE FROM fund_position_valuations WHERE position_id = 12');
  const r = await get();
  const [a, b] = r.view('exposures').items;
  assert.deepEqual([b.state, b.as_of, b.figures], ['not_recorded', null, { value_cents: null, share: null }]);
  assert.match(b.reason, /No valuation is recorded/);
  assert.deepEqual([a.figures.value_cents, a.figures.share], [300000, null]);
  assert.deepEqual(r.view('exposures').gaps.map((g: any) => g.key), ['look_through', 'share']);
  assert.deepEqual(r.view('valuation').items[1].record, { kind: 'portfolio_position', id: 12, uid: 'pos-b' }, 'there is no mark to name');
});

test('positions marked at zero have no share, not a division by zero', async (t) => {
  const { db, get } = world(t);
  db.exec('UPDATE fund_position_valuations SET value_cents = 0');
  assert.deepEqual((await get()).view('exposures').items.map((i: any) => [i.state, i.figures]), [['value', { value_cents: 0, share: null }], ['value', { value_cents: 0, share: null }]]);
});

test('a withdrawn call is not a risk item; a paid call has nothing to follow up; a line from before calls had headers stands alone', async (t) => {
  const { db, get } = world(t);
  db.exec(`INSERT INTO capital_calls (id, uid, limited_partner_id, amount, due_date, status) VALUES (42, 'cc-old', 30, 100, '2099-01-31', 'pending'), (43, 'cc-gone', 30, 5, NULL, 'withdrawn')`);
  const before = (await get()).view('liquidity').items;
  assert.deepEqual(before.map((i: any) => [i.record.kind, i.record.id, i.figures.outstanding_cents]), [['fund_capital_call', 40, 30000], ['capital_call_line', 42, 10000]]);
  assert.equal(before[1].follow_up.due_on, '2099-01-31');
  db.exec(`UPDATE capital_calls SET status = 'paid' WHERE id = 41`);
  assert.equal((await get()).view('liquidity').items[0].follow_up, null);
  db.exec(`UPDATE capital_calls SET status = 'withdrawn' WHERE id = 41`);
  assert.deepEqual((await get()).view('liquidity').items.map((i: any) => i.record.id), [42]);
});

test('a position from a closing links its deal, project and issuer; one in private preparation is withheld whole', async (t) => {
  const { db, get } = world(t);
  const open = (await get()).view('exposures').items;
  assert.deepEqual(open[0].linked_deal, { state: 'ok', deal: { uid: 'deal-a' }, project: { uid: 'p-a', name: 'Alder' }, issuer: { uid: 'co-a', name: 'Alder Labs, Inc.' } });
  assert.equal(open[1].linked_deal.issuer, null, 'a project with no company has no issuer');

  db.exec(`INSERT INTO deal_preparations (uid, scope_code, company_id, project_id, deal_id, origin, publication_state, released_revision_id, created_by_user_id) VALUES ('prep-1', 'hq', 70, 7, 50, 'preparation', 'unreleased', 5, ${SUPER})`);
  const r = await get();
  assert.deepEqual(r.view('exposures').items[0].linked_deal, { state: 'withheld' });
  assert.deepEqual([r.view('exposures').items[0].label, r.view('valuation').items[0].label], [null, null]);
  assert.ok(!/Alder|deal-a|p-a|co-a/.test(r.text), 'nothing in the answer says which deal it is');
  assert.equal(r.view('exposures').items[1].label, 'Birch');

  db.exec('UPDATE portfolio_positions SET closing_line_uid = NULL');
  assert.deepEqual((await get()).view('exposures').items.map((i: any) => [i.linked_deal, i.label]), [[null, 'Alder'], [null, 'Birch']], 'a position recorded without a closing has no deal to link');
});

test('a deal that cannot be checked is not named', async (t) => {
  const { get, failing } = world(t);
  for (const pattern of [/FROM deal_preparations/, /JOIN closing_lines/]) {
    const r = await get(1, { env: failing(pattern) });
    assert.deepEqual(r.view('exposures').items.map((i: any) => [i.linked_deal, i.label]), [[{ state: 'unreadable' }, null], [{ state: 'unreadable' }, null]], String(pattern));
    assert.ok(!/Alder|Birch|deal-a/.test(r.text));
  }
});

test('one store that fails makes only its own views unreadable', async (t) => {
  const { get, failing } = world(t);
  const states = async (pattern: RegExp) => Object.fromEntries((await get(1, { env: failing(pattern) })).body.views.map((v: any) => [v.key, [v.state, v.items.length > 0]]));
  assert.deepEqual(await states(/FROM fund_capital_calls/), { exposures: ['value', true], liquidity: ['unreadable', false], leverage: ['not_recorded', false], valuation: ['value', true], conflicts: ['not_recorded', false] });
  assert.deepEqual(await states(/LEFT JOIN fund_position_valuations/), { exposures: ['unreadable', false], liquidity: ['value', true], leverage: ['not_recorded', false], valuation: ['unreadable', false], conflicts: ['not_recorded', false] });
});

test('more call lines than one read returns is said', async (t) => {
  const { db, get } = world(t);
  db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2001)
    INSERT INTO capital_calls (uid, limited_partner_id, amount, status) SELECT 'bulk-' || i, 30, 1, 'pending' FROM n`);
  assert.deepEqual((await get()).view('liquidity').gaps.map((g: any) => g.key), ['cash_coverage', 'truncated']);
});

test('only an HQ admin in their own session reads it, and only for a fund administered here', async (t) => {
  const { get, audits } = world(t);
  for (const as of [FOUNDER, INVESTOR]) assert.equal((await get(1, { as, jti: undefined })).status, 403);
  assert.equal((await get(1, { as: SUPER, jti: JTI.superFresh, impersonated: true })).body.code, 'support_session_refused');
  assert.equal((await get(1, { env: { BRANCH_CODE: 'fr' } })).status, 403);
  for (const fund of [2, 99]) { const r = await get(fund); assert.deepEqual([r.status, r.body.error], [404, 'fund_not_administered'], String(fund)); }
  for (const bad of ['0', 'x', '1e3']) assert.equal((await get(bad)).status, 400, bad);
  assert.deepEqual(audits(), [], 'a refused read leaves no audit row');
  assert.equal((await get(1, { as: SUPER, jti: JTI.superFresh })).status, 200);
});

test('it is audited before a figure is read, and answers nothing when it cannot be', async (t) => {
  const { get, failing, audits } = world(t);
  assert.equal((await get()).status, 200);
  assert.deepEqual(audits(), [[ADMIN, { surface: 'fund_admin.risk', fund_id: 1 }]]);
  const r = await get(1, { env: failing(/INSERT INTO admin_audit_log/) });
  assert.deepEqual([r.status, r.body.code, 'views' in r.body], [503, 'audit_unavailable', false]);
});

test('a fund that cannot be looked up is a failed read, not a missing fund', async (t) => {
  const { get, failing } = world(t);
  const r = await get(1, { env: failing(/FROM vc_funds f WHERE f\.id/) });
  assert.deepEqual([r.status, r.body.error, r.text.includes('storage down')], [503, 'fund_risk_unreadable', false]);
});

test('it writes nothing but its audit row', async (t) => {
  const { db, get } = world(t);
  const count = () => (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND sql NOT LIKE 'CREATE VIRTUAL%'").all() as any[])
    .map(({ name }) => [name, (db.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get() as any).n] as [string, number]);
  const before = new Map(count());
  await get();
  assert.deepEqual(count().filter(([name, n]) => before.get(name) !== n).map(([name, n]) => [name, n - before.get(name)!]), [['admin_audit_log', 1]]);
});
