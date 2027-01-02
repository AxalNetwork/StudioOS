/** D10640 part 12 (#10640) — who sees and changes what inside a partner firm, by function, on the migrated schema and the mounted routes. Synthetic firms, clients and prices. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import firmRoutes, { mount as firmMounts } from '../src/routes/partner_firm_access.ts';
import opportunities from '../src/routes/partner_opportunities.ts';
import pipeline from '../src/routes/partner_pipeline.ts';
import delivery from '../src/routes/partner_delivery.ts';
import offers from '../src/routes/partner_offers.ts';
import { engagementsRouter, needs, quotesRouter } from '../src/routes/needs.ts';
import clientPrep from '../src/routes/research_client_prep.ts';
import { peopleFor } from '../src/services/mail/people.ts';
import research from '../src/routes/research.ts';
import { DELIVERY, ENGAGEMENTS, NEEDS, OFFERS, OPPORTUNITIES, PIPELINE, QUOTES, draftClosed, maskFor, type Rules } from '../src/services/partnerFirmAccess.ts';
import { limitsOf } from '../src/services/growOpportunityAccess.ts';
import { engagementMilestoneEvents } from '../src/services/calendar/taskDates.ts';
import { ownTargets } from '../src/services/mercuryPersonal.ts';
import { RECORD_SCOPES } from '../src/services/fills/scopes.ts';
import { profileRecord } from '../src/services/mail/profileRecords.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';

const SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const MAIN = 1, TOMAS = 2, GONE = 3, THEIRS = 4, FOUNDER = 5, HQ = 6, BOTH = 7;
const SIGNED = 101, HANDED = 102, OPEN = 103, SENT = 104;
const ROUTERS: Record<string, { router: any; rules: Rules }> = {
  '/api/partner/pipeline': { router: pipeline, rules: PIPELINE }, '/api/partner/delivery': { router: delivery, rules: DELIVERY },
  '/api/partner/offers': { router: offers, rules: OFFERS }, '/api/partner/opportunities': { router: opportunities, rules: OPPORTUNITIES },
  '/api/needs': { router: needs, rules: NEEDS }, '/api/quotes': { router: quotesRouter, rules: QUOTES }, '/api/engagements': { router: engagementsRouter, rules: ENGAGEMENTS },
};
const app = new Hono<any>().route('/api/research', clientPrep).route('/api/research', research);
app.onError((e, c) => c.json({ detail: e.message }, (AUTH_ERROR_STATUSES[e.message] ?? 500) as 500));
for (const [path, r] of Object.entries(ROUTERS)) app.route(path, r.router);
for (const m of firmMounts) app.route(m.path, m.router);

const pristine = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
loadSchema(pristine);
pristine.exec(`PRAGMA foreign_keys = ON;
  INSERT INTO partners (id, uid, name, email) VALUES (1, 'p1', 'Kestrel Partners', ' Priya@Example.test'), (2, 'p2', 'Heron Partners', 'nobody@example.test');
  INSERT INTO founders (id, name, email) VALUES (10, 'Larchmont', 'l@example.test'), (11, 'Ostrander', 'os@example.test');
  INSERT INTO users (id, email, name, role, partner_id, founder_id, is_active) VALUES (1, 'priya@example.test', 'Priya N', 'partner', 1, NULL, 1), (2, 't@example.test', 'Tomas R', 'partner', 1, NULL, 1),
    (3, 'g@example.test', 'Gone', 'partner', 1, NULL, 0), (4, 'x@example.test', 'Xan', 'partner', 2, NULL, 1), (5, 'f@example.test', 'Fay', 'founder', NULL, 10, 1), (6, 'hq@example.test', 'HQ', 'admin', NULL, NULL, 1),
    (7, 'b@example.test', 'Bo', 'partner', 1, 11, 1);
  INSERT INTO account_licences (user_id, licence, source) VALUES (7, 'founder', 'admin');
  INSERT INTO projects (id, name, founder_id) VALUES (7, 'Larch', 10), (8, 'Ost', 11);
  INSERT INTO founder_needs (id, uid, project_id, founder_id, category, title, description, status, budget_min, budget_max) VALUES
    (101, 'n1', 7, 10, 'gtm', 'Go-to-market sprint', 'Pilots', 'filled', 77101, 77102), (102, 'n2', 8, 11, 'ops', 'Sales ops reset', 'Forecast', 'filled', 77103, 77104),
    (103, 'n3', 7, 10, 'hr', 'Hiring plan', 'A sales lead', 'open', 77105, 77106), (104, 'n4', 7, 10, 'gtm', 'Pricing review', 'Prices', 'open', 77107, 77108);
  INSERT INTO quotes (id, uid, need_id, partner_id, price, deliverables, status, decided_at, created_at) VALUES
    (1, 'q1', 101, 1, 77201, 'Market map', 'accepted', '2026-12-15T10:00:00Z', '2026-12-05T10:00:00Z'), (2, 'q2', 102, 1, 77202, 'Audit', 'accepted', '2026-11-03T10:00:00Z', '2026-11-01T10:00:00Z'),
    (4, 'q4', 104, 1, 77203, 'Price list', 'submitted', NULL, '2026-12-16T10:00:00Z');
  INSERT INTO quote_versions (quote_id, version, change_summary, price_cents, created_at) VALUES (2, 1, 'First 77204', 7720400, '2026-11-01T10:00:00Z'), (2, 2, 'Now 77202', 7720200, '2026-11-02T10:00:00Z');
  INSERT INTO engagements (id, uid, need_id, quote_id, partner_id, founder_id, project_id, price, status, delivery_notes, invoice_id) VALUES
    (901, 'e1', 101, 1, 1, 10, 7, 77201, 'accepted', NULL, NULL), (902, 'e2', 102, 2, 1, 11, 8, 77202, 'in_progress', 'Rough week', 'INV-61');
  INSERT INTO engagement_deliverables (id, uid, engagement_id, title, version, sent_at, delivers_user_id) VALUES (21, 'd1', 902, 'Pipeline audit', 'v1', '2026-11-20', 2);
  INSERT INTO engagement_milestones (id, uid, engagement_id, title, due_at) VALUES (31, 'm1', 902, 'Audit read-out', '2026-12-20');
  INSERT INTO engagement_status_reports (id, uid, engagement_id, period, shipped, state) VALUES (41, 'r1', 902, '2026-12', 'Audit', 'draft');
  INSERT INTO partner_retainers (id, uid, engagement_id, shape, cadence, amount_cents, retained_hours, renews_at) VALUES (51, 't1', 902, 'retainer', 'monthly', 7730100, 40, '2027-01-20');
  INSERT INTO engagement_seats (id, uid, engagement_id, holder_user_id, scope) VALUES (81, 's1', 902, 2, 'Board');
  INSERT INTO engagement_invoices (id, uid, invoice_number, engagement_id, partner_user_id, founder_user_id, subtotal_cents, total_cents, currency, status, issued_at, due_at)
    VALUES (61, 'i1', 'INV-61', 902, 2, 5, 7720200, 7720200, 'USD', 'issued', '2026-12-10', '2027-01-10');
  INSERT INTO research_market_readings (id, uid, owner_user_id, metric, range_low_cents, range_high_cents, comparable_count, ran_at) VALUES (71, 'mr1', 2, 'Sprint', 100, 200, 4, '2099-01-01');
  SAVEPOINT clean;`);

function fixture() {
  pristine.exec('ROLLBACK TO clean');
  const env = { DB: d1Over(pristine), JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any;
  const roleOf = (who: number) => (who === FOUNDER ? 'founder' : who === HQ ? 'admin' : 'partner');
  const call = async (who: number, method: string, path: string, body?: unknown) => {
    const token = await new SignJWT({ user_id: who, role: roleOf(who) }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const res = await app.request(path, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) }, env);
    const text = await res.text();
    return { status: res.status, text, body: (() => { try { return JSON.parse(text); } catch { return null; } })() as any };
  };
  const sql = (q: string) => pristine.exec(q);
  const all = (q: string) => pristine.prepare(q).all().map((r) => ({ ...r })) as any[];
  const hold = (who: number, ...functions: string[]) => { for (const f of functions) sql(`INSERT INTO partner_firm_grants (partner_id, user_id, function) VALUES (1, ${who}, '${f}')`); };
  const user = (who: number) => all(`SELECT * FROM users WHERE id = ${who}`)[0];
  return { env, call, sql, all, hold, user };
}
const FOR: Record<string, string> = { ':needId': '104', ':quoteId': '4', ':engagementId': '902', ':period': '2026-12', ':stage': 'scoping', ':personId': '2', ':need': '102', ':dispute': 'x', ':consentId': '1', ':token': 'x' };
const IDS: Record<string, string> = { '/api/needs': '103', '/api/quotes': '4', '/api/engagements': '902' };
const real = (base: string, path: string) => `${base}${path === '/' ? '' : path}`.replace(/:[A-Za-z]+/g, (p) => (p === ':id' ? IDS[base] ?? '21' : FOR[p]));
const reads = Object.entries(ROUTERS).flatMap(([base, { rules }]) => Object.entries(rules).filter(([k, r]) => k.startsWith('GET ') && r !== 'client').map(([k]) => real(base, k.slice(4)) + (base.endsWith('opportunities') && k === 'GET /deliverables' ? '?ids=21' : '')));
const MONEY = /77[123][0-9]{2}/;

test('every route of the firm’s routers has a rule, and every rule has a route', () => {
  for (const [base, { router, rules }] of Object.entries(ROUTERS)) {
    const routes = [...new Set(router.routes.filter((r: any) => r.method !== 'ALL').map((r: any) => `${r.method} ${r.path}`))].sort();
    assert.deepEqual(Object.keys(rules).sort(), routes, `${base}: a route with no rule is refused to anyone with a function. Decide what it shows in services/partnerFirmAccess.ts`);
    assert.equal(router.routes[0].method, 'ALL', `${base}: the limits run before every route`);
  }
});

test('a route nobody has decided about is refused to a person with a function, and open to everyone else', async () => {
  const f = fixture(); const kept = PIPELINE['GET /leads'];
  delete PIPELINE['GET /leads'];
  try {
    f.hold(TOMAS, 'sales');
    const r = await f.call(TOMAS, 'GET', '/api/partner/pipeline/leads');
    assert.deepEqual([r.status, r.body.error], [403, 'function_denied']);
    assert.equal((await f.call(MAIN, 'GET', '/api/partner/pipeline/leads')).status, 200);
  } finally { PIPELINE['GET /leads'] = kept; }
});

test('with no function set, a colleague reads exactly what the main account reads', async () => {
  const f = fixture();
  const clean = (t: string) => t.replace(/"user_id":[12],"connected"/, '"connected"').replace(/"(read_at|generated_at|as_of|now)":"[^"]*"/g, '');
  let priced = 0;
  for (const path of reads) {
    const [a, b] = [await f.call(MAIN, 'GET', path), await f.call(TOMAS, 'GET', path)];
    assert.deepEqual([b.status, clean(b.text)], [a.status, clean(a.text)], path);
    assert.notEqual(a.body?.error, 'function_denied', path); assert.equal(a.body?.limited, undefined, path);
    if (MONEY.test(a.text)) priced += 1;
  }
  assert.ok(priced >= 10, `the seeded amounts are read on ${priced} routes, so hiding them can be tested`);
});

test('no read gives a delivery person a price, a retainer, an invoice or a lead', async () => {
  const f = fixture(); f.hold(TOMAS, 'delivery');
  const open: string[] = [];
  for (const path of reads) {
    const r = await f.call(TOMAS, 'GET', path);
    assert.doesNotMatch(r.text, MONEY, path);
    assert.doesNotMatch(r.text, /INV-61|2027-01-20|2027-01-10|Hiring plan|Pricing review/, path);
    if (r.status === 200) open.push(path); else assert.deepEqual([r.status, r.body.error], [403, 'function_denied'], path);
  }
  assert.deepEqual(open.sort(), ['/api/engagements', '/api/engagements/902', '/api/engagements/902/reviews', '/api/partner/delivery/board', '/api/partner/delivery/capacity', '/api/partner/delivery/capacity/hours',
    '/api/partner/delivery/deliverables', '/api/partner/delivery/engagements/902/blockers', '/api/partner/delivery/engagements/902/milestones', '/api/partner/delivery/engagements/902/report-draft/2026-12',
    '/api/partner/delivery/engagements/902/reviews', '/api/partner/delivery/health', '/api/partner/delivery/people', '/api/partner/delivery/status-reports', '/api/partner/offers/proof',
    '/api/partner/opportunities', '/api/partner/opportunities/102', '/api/partner/opportunities/deliverables?ids=21'].sort());
  const e = await f.call(TOMAS, 'GET', '/api/engagements/902');
  const totals = async (who: number) => { const b = (await f.call(who, 'GET', '/api/partner/delivery/board')).body; return [b.project_value, b.embedded_monthly, b.embedded_monthly_cents]; };
  assert.deepEqual([await totals(MAIN), await totals(TOMAS)], [[77201, 77301, 7730100], [null, null, null]], 'with one project and one retainer live, each total is that record’s own price');
  assert.deepEqual([e.body.price, e.body.invoice_id, e.body.delivery_notes, e.body.limited], [null, null, 'Rough week', { functions: ['delivery'], reason: 'Not part of what you do in this firm (delivery).', can: ['deliverables', 'recovery', 'review'], hidden: ['prices', 'renewals', 'invoices', 'client contacts'] }]);
});

test('support reads prices and renewals but no invoice; finance reads what was signed and collected, and nothing of the work', async () => {
  const f = fixture(); f.hold(TOMAS, 'support');
  const status = async (path: string) => (await f.call(TOMAS, 'GET', path)).status;
  assert.deepEqual(await Promise.all(['/api/partner/pipeline/proposals', '/api/partner/pipeline/retainers', '/api/partner/delivery/board', '/api/engagements/902/invoice'].map(status)), [200, 200, 200, 403]);
  assert.doesNotMatch((await f.call(TOMAS, 'GET', '/api/partner/opportunities/102')).text, /INV-61/);
  f.sql("UPDATE partner_firm_grants SET ended_at = '2026-12-20'"); f.hold(TOMAS, 'finance');
  assert.deepEqual(await Promise.all(['/api/partner/pipeline/proposals', '/api/quotes/me', '/api/quotes/analytics', '/api/needs', '/api/partner/delivery/board', '/api/partner/pipeline/retainers', '/api/engagements/902/invoice'].map(status)), [403, 403, 403, 403, 403, 200, 200]);
  const e = await f.call(TOMAS, 'GET', '/api/engagements/902');
  assert.deepEqual([e.body.price, e.body.delivery_notes], [77202, null]);
  f.sql("UPDATE partner_firm_grants SET ended_at = '2026-12-20'"); f.hold(TOMAS, 'sales');
  assert.deepEqual(await Promise.all(['/api/partner/pipeline/proposals', '/api/partner/delivery/board', '/api/engagements/902/invoice'].map(status)), [200, 200, 403]);
});

test('a write outside a person’s functions is refused and changes nothing', async () => {
  const PARTS: Record<string, string[]> = {
    sales: ['next_action', 'scope', 'renewal', 'review'], delivery: ['deliverables', 'recovery', 'review'], support: ['recovery', 'review'], finance: ['collection'],
  };
  for (const [held, parts] of Object.entries(PARTS)) {
    const f = fixture(); f.hold(TOMAS, held);
    const count = () => (pristine.prepare('SELECT total_changes() AS n').get() as any).n;
    let refusedOnes = 0;
    for (const [base, { rules }] of Object.entries(ROUTERS)) {
      for (const [key, rule] of Object.entries(rules)) {
        if (rule === 'client' || 'see' in rule) continue;
        const [method, path] = key.split(' ');
        const before = count();
        const r = await f.call(TOMAS, method, real(base, path), method === 'GET' || method === 'DELETE' ? undefined : {});
        const mine = parts.includes(rule.change);
        assert.equal(r.body?.error === 'function_denied', !mine, `${held}: ${key} at ${base} (${rule.change}) answered ${r.status}`);
        if (!mine) { refusedOnes += 1; assert.deepEqual([r.status, count()], [403, before], `${held}: ${key}`); }
      }
    }
    assert.ok(refusedOnes > 20, held);
  }
});

test('two functions together give the most either gives', async () => {
  const f = fixture(); f.hold(TOMAS, 'delivery', 'finance');
  assert.equal((await f.call(TOMAS, 'GET', '/api/partner/delivery/board')).status, 200);
  assert.equal((await f.call(TOMAS, 'GET', '/api/engagements/902')).body.price, 77202);
  assert.equal((await f.call(TOMAS, 'GET', '/api/partner/pipeline/leads')).status, 403);
});

test('an opportunity reaches Delivery only through the hand-off, and finance once it is signed', async () => {
  const f = fixture(); const base = '/api/partner/opportunities';
  const list = async () => (await f.call(TOMAS, 'GET', base)).body.items.map((o: any) => o.need_id).sort();
  f.hold(TOMAS, 'delivery');
  assert.deepEqual(await list(), [HANDED]);
  for (const need of [SIGNED, SENT, OPEN]) assert.equal((await f.call(TOMAS, 'GET', `${base}/${need}`)).status, 404, `${need}`);
  f.sql(`INSERT INTO partner_opportunities (uid, partner_id, need_id, handoff_uid, handed_off_at) VALUES ('o1', 1, ${SIGNED}, 'h1', '2026-12-18')`);
  assert.deepEqual(await list(), [SIGNED, HANDED]);
  const d = (await f.call(TOMAS, 'GET', `${base}/${HANDED}`)).body;
  assert.deepEqual([d.opportunity.scope.price_cents, d.opportunity.scope.price_reason, d.opportunity.collection.state, d.opportunity.collection.total_cents, d.opportunity.renewal.state, d.versions, d.scope_text, d.limited.functions],
    [null, 'Not part of what you do on this opportunity (delivery).', 'denied', null, 'denied', [], 'Audit', ['delivery']]);
  assert.equal(d.deliverables[0].title, 'Pipeline audit');
  f.sql("UPDATE partner_firm_grants SET ended_at = '2026-12-20'"); f.hold(TOMAS, 'finance');
  assert.deepEqual(await list(), [SIGNED, HANDED]);
  f.sql(`UPDATE partner_opportunities SET next_action = 'Ring them', buyer_criterion = 'Ten pilots' WHERE need_id = ${SIGNED}`);
  f.sql("INSERT INTO engagement_deliverable_disputes (uid, deliverable_id, reason, disputed_on, recorded_at) VALUES ('x1', 21, 'Numbers missing', '2026-12-17', '2026-12-17')");
  const m = (await f.call(TOMAS, 'GET', `${base}/${HANDED}`)).body, s = (await f.call(TOMAS, 'GET', `${base}/${SIGNED}`)).body.opportunity;
  assert.deepEqual([m.opportunity.scope.price_cents, m.opportunity.collection.invoice_number, m.versions, m.scope_text, m.need], [7_720_200, 'INV-61', [{ version: 2, change: null, price_cents: 7_720_200, on: '2026-11-02' }], null, null]);
  assert.deepEqual([m.deliverables[0].state, m.deliverables[0].disputes, m.deliverables[0].delivers, s.next_action, s.buyer_criterion], ['disputed', [], null, null, null]);
  f.sql("UPDATE partner_firm_grants SET ended_at = '2026-12-20'"); f.hold(TOMAS, 'support');
  assert.deepEqual(await list(), [SIGNED, HANDED, SENT]);
});

test('only the main account sets functions; it is matched by the firm’s email and never limited', async () => {
  const f = fixture(); const base = '/api/partner/firm/people';
  const mine = await f.call(MAIN, 'GET', base);
  assert.deepEqual([mine.body.can_set, mine.body.set_by.user_id, mine.body.people.map((p: any) => p.user_id)], [true, MAIN, [BOTH, MAIN, TOMAS]]);
  assert.doesNotMatch(mine.text, /@/, 'names, never addresses');
  assert.deepEqual((await f.call(MAIN, 'PUT', `${base}/${TOMAS}`, { functions: ['finance', 'delivery'] })).body.people.find((p: any) => p.user_id === TOMAS).functions, ['delivery', 'finance']);
  assert.equal((await f.call(TOMAS, 'GET', '/api/partner/pipeline/leads')).status, 403, 'it holds from the next request');
  assert.deepEqual((await f.call(TOMAS, 'GET', base)).body, { can_set: false, functions: ['sales', 'delivery', 'support', 'finance'], set_by: { user_id: MAIN, name: 'Priya N', main: true, in_firm: true, functions: [] }, note: null,
    people: [{ user_id: TOMAS, name: 'Tomas R', main: false, in_firm: true, functions: ['delivery', 'finance'] }] });
  for (const who of [TOMAS, BOTH, THEIRS]) assert.deepEqual([(await f.call(who, 'PUT', `${base}/${TOMAS}`, { functions: [] })).body.code], ['cannot_grant'], `${who}`);
  assert.equal((await f.call(FOUNDER, 'PUT', `${base}/${TOMAS}`, { functions: [] })).status, 403);
  assert.equal(f.all('SELECT * FROM partner_firm_grants WHERE ended_at IS NULL').length, 2);
  for (const [id, b, status] of [[TOMAS, { functions: ['owner'] }, 400], [TOMAS, {}, 400], [MAIN, { functions: ['sales'] }, 400], [THEIRS, { functions: ['sales'] }, 404], [GONE, { functions: ['sales'] }, 404], ['x', { functions: [] }, 404]] as const) {
    assert.equal((await f.call(MAIN, 'PUT', `${base}/${id}`, b)).status, status, JSON.stringify([id, b]));
  }
  await f.call(MAIN, 'PUT', `${base}/${TOMAS}`, { functions: ['delivery', 'support'] });
  assert.deepEqual(f.all('SELECT function, ended_by, ended_at IS NULL AS on_now, granted_by FROM partner_firm_grants ORDER BY id'), [
    { function: 'delivery', ended_by: null, on_now: 1, granted_by: MAIN }, { function: 'finance', ended_by: MAIN, on_now: 0, granted_by: MAIN }, { function: 'support', ended_by: null, on_now: 1, granted_by: MAIN }], 'ended, never deleted');
  await f.call(MAIN, 'PUT', `${base}/${TOMAS}`, { functions: [] });
  assert.equal((await f.call(TOMAS, 'GET', '/api/partner/pipeline/leads')).status, 200, 'with none, full access applies again');
  assert.deepEqual(f.all("SELECT user_id, details FROM activity_logs WHERE action = 'partner_firm_functions_set' ORDER BY id").map((r) => [r.user_id, JSON.parse(r.details).functions]), [[MAIN, ['delivery', 'finance']], [MAIN, ['delivery', 'support']], [MAIN, []]]);
  f.hold(MAIN, 'delivery');
  assert.equal((await f.call(MAIN, 'GET', '/api/partner/pipeline/leads')).status, 200);
});

test('a person who left keeps nothing open: what they held can be ended, and a new firm starts with full access there', async () => {
  const f = fixture(); f.hold(TOMAS, 'delivery');
  f.sql(`UPDATE users SET partner_id = 2 WHERE id = ${TOMAS}`);
  assert.equal((await f.call(TOMAS, 'GET', '/api/partner/pipeline/leads')).status, 200, 'the other firm set nothing for them');
  const people = (await f.call(MAIN, 'GET', '/api/partner/firm/people')).body.people;
  assert.deepEqual(people.find((p: any) => p.user_id === TOMAS), { user_id: TOMAS, name: 'Tomas R', main: false, in_firm: false, functions: ['delivery'] });
  assert.equal((await f.call(MAIN, 'PUT', `/api/partner/firm/people/${TOMAS}`, { functions: ['sales'] })).status, 404);
  assert.equal((await f.call(MAIN, 'PUT', `/api/partner/firm/people/${TOMAS}`, { functions: [] })).status, 200);
  assert.equal(f.all('SELECT * FROM partner_firm_grants WHERE ended_at IS NULL').length, 0);
});

test('with no account on the firm’s email HQ chooses one, and only then', async () => {
  const f = fixture(); const at = '/api/admin/partners/firms/2/main-account';
  const none = (await f.call(THEIRS, 'GET', '/api/partner/firm/people')).body;
  assert.deepEqual([none.can_set, none.set_by, /Ask Axal HQ/.test(none.note)], [false, null, true]);
  for (const who of [THEIRS, MAIN, FOUNDER]) assert.equal((await f.call(who, 'PUT', at, { user_id: THEIRS })).status, 403, `${who}`);
  assert.equal((await f.call(THEIRS, 'GET', at)).status, 403);
  assert.deepEqual((await f.call(HQ, 'GET', at)).body, { partner_id: 2, main_user_id: null, settled_by: null, accounts: [{ user_id: THEIRS, name: 'Xan' }] });
  for (const [b, status] of [[{}, 400], [{ user_id: TOMAS }, 400], [{ user_id: 'x' }, 400]] as const) assert.equal((await f.call(HQ, 'PUT', at, b)).status, status, JSON.stringify(b));
  assert.deepEqual((await f.call(HQ, 'PUT', at, { user_id: THEIRS })).body, { partner_id: 2, main_user_id: THEIRS, settled_by: 'hq', accounts: [{ user_id: THEIRS, name: 'Xan' }] });
  assert.equal((await f.call(THEIRS, 'GET', '/api/partner/firm/people')).body.can_set, true);
  assert.equal(f.all("SELECT * FROM admin_audit_log WHERE viewed_user_id = 4").length, 1);
  const mainOfOne = await f.call(HQ, 'PUT', '/api/admin/partners/firms/1/main-account', { user_id: TOMAS });
  assert.deepEqual([mainOfOne.status, mainOfOne.body.code], [409, 'main_by_email']);
  assert.equal((await f.call(HQ, 'GET', '/api/admin/partners/firms/99/main-account')).status, 404);
  // The choice holds only while that account is active and in the firm, and a matching email wins over it.
  f.sql(`UPDATE users SET partner_id = 2 WHERE id = ${TOMAS}; UPDATE users SET email = 'nobody@example.test' WHERE id = ${TOMAS}`);
  assert.deepEqual([(await f.call(THEIRS, 'GET', '/api/partner/firm/people')).body.can_set, (await f.call(TOMAS, 'GET', '/api/partner/firm/people')).body.can_set], [false, true]);
  f.sql(`UPDATE users SET is_active = 0 WHERE id = ${TOMAS}`);
  assert.equal((await f.call(THEIRS, 'GET', '/api/partner/firm/people')).body.can_set, true);
  // Anyone left in the firm sees who sets functions; a chosen account that is off, or has left, is nobody.
  f.sql(`UPDATE users SET is_active = 1, email = 't@example.test' WHERE id = ${TOMAS}`);
  const setBy = async () => (await f.call(TOMAS, 'GET', '/api/partner/firm/people')).body.set_by?.user_id ?? null;
  assert.equal(await setBy(), THEIRS);
  f.sql(`UPDATE users SET is_active = 0 WHERE id = ${THEIRS}`); assert.equal(await setBy(), null); assert.equal((await f.call(HQ, 'GET', at)).body.main_user_id, null);
  f.sql(`UPDATE users SET is_active = 1, partner_id = 1 WHERE id = ${THEIRS}`); assert.equal(await setBy(), null);
  assert.equal((await f.call(HQ, 'GET', at)).body.main_user_id, null);
  f.sql(`UPDATE users SET partner_id = 2 WHERE id = ${THEIRS}`); assert.equal(await setBy(), THEIRS);
  assert.equal((await f.call(HQ, 'PUT', at, { user_id: null })).body.main_user_id, null);
  assert.equal(f.all('SELECT * FROM partner_firm_leads WHERE ended_at IS NOT NULL').length, 1);
  f.sql(`UPDATE users SET partner_id = 1 WHERE id = ${THEIRS}`);
  assert.equal((await f.call(THEIRS, 'GET', '/api/partner/firm/people')).body.can_set, false);
});

test('the client side is not limited, nor is a colleague reading their own venture’s record', async () => {
  const f = fixture(); f.hold(BOTH, 'delivery');
  assert.equal((await f.call(FOUNDER, 'GET', '/api/engagements/901')).body.price, 77201);
  assert.equal((await f.call(FOUNDER, 'GET', '/api/needs/104/quotes')).body.items[0].price, 77203);
  assert.equal((await f.call(BOTH, 'GET', '/api/engagements/902')).body.price, 77202, 'Bo is the founder on this one');
  assert.equal((await f.call(BOTH, 'GET', '/api/engagements/901')).body.price, null);
  assert.deepEqual([(await f.call(BOTH, 'GET', '/api/needs')).status, (await f.call(BOTH, 'GET', '/api/needs/102')).status], [200, 200]);
  assert.equal((await f.call(BOTH, 'GET', '/api/needs/103')).status, 403);
});

test('on their own venture’s record a colleague does only what a client does; the firm’s writes keep their function', async () => {
  const f = fixture(); f.hold(BOTH, 'delivery');
  const count = () => (pristine.prepare('SELECT total_changes() AS n').get() as any).n; const before = count();
  for (const [path, body] of [['/api/engagements/902/invoice/paid', {}], ['/api/engagements/902/invoice', {}], ['/api/needs/102/quotes', { price: 5 }]] as const) {
    const r = await f.call(BOTH, 'POST', path, body); assert.deepEqual([r.status, r.body.error, count()], [403, 'function_denied', before], path);
  }
  f.sql("UPDATE engagements SET status = 'delivered' WHERE id = 902; UPDATE partner_firm_grants SET ended_at = '2026-12-20'"); f.hold(BOTH, 'finance');
  assert.equal((await f.call(BOTH, 'POST', '/api/engagements/902/reviews', { rating: 4 })).status, 200, 'finance cannot review for the firm, and the client can');
  f.sql("UPDATE engagements SET status = 'in_progress' WHERE id = 902");
  assert.equal((await f.call(BOTH, 'POST', '/api/engagements/901/cancel', {})).body.error, 'function_denied', 'another client’s record');
  assert.equal((await f.call(BOTH, 'POST', '/api/engagements/902/cancel', {})).status, 200);
});

test('a founder id without the founder licence opens nothing', async () => {
  const f = fixture(); f.sql(`DELETE FROM account_licences WHERE user_id = ${BOTH}`); f.hold(BOTH, 'delivery');
  for (const path of ['/api/needs', '/api/needs/102', '/api/needs/102/quotes']) { const r = await f.call(BOTH, 'GET', path); assert.deepEqual([r.status, r.body.error], [403, 'function_denied'], path); assert.doesNotMatch(r.text, MONEY); }
  assert.equal((await f.call(BOTH, 'GET', '/api/engagements/902')).body.price, null);
  assert.equal((await f.call(BOTH, 'POST', '/api/engagements/902/cancel', {})).status, 403);
});

test('an admin attached to a firm is not limited by it', async () => {
  const f = fixture(); f.sql(`UPDATE users SET partner_id = 1 WHERE id = ${HQ}`); f.hold(HQ, 'delivery');
  assert.equal((await f.call(HQ, 'GET', '/api/engagements/902')).body.price, 77202);
});

test('mail, calendar, Fill, a bank match and an Eadwyn draft hold to the same functions', async () => {
  const f = fixture();
  const seen = async () => {
    const u = f.user(TOMAS); const ref = async (r: string) => profileRecord(f.env, u, ...r.split(':') as [string, string], Date.parse('2026-12-20T00:00:00Z')).then(() => true, () => false);
    const report = f.all('SELECT r.*, e.partner_id AS engagement_partner_id, e.founder_id AS engagement_founder_id FROM engagement_status_reports r JOIN engagements e ON e.id = r.engagement_id')[0];
    const fill = await (RECORD_SCOPES.engagement_status_reports as any).access(f.env, u, report, null);
    const groups = (await peopleFor(f.env, u, Date.parse('2026-12-20T00:00:00Z'))).groups; const rows = (k: string) => groups.find((g) => g.key === k)!.people.length;
    const reading = (await f.call(TOMAS, 'GET', '/api/research/market-readings/mr1')).body;
    f.sql("DELETE FROM research_attachments; INSERT INTO research_attachments (uid, owner_user_id, kind, ref_key, quote_id) VALUES ('ra1', 2, 'reading', 'mr1', 2)");
    const named = (await f.call(TOMAS, 'GET', '/api/research/market-readings/mr1')).body.attachments.length;
    const attached = (await f.call(TOMAS, 'POST', '/api/research/attachments', { kind: 'reading', ref_key: 'mr1', quote_id: 4 })).status;
    const proposals = [reading.proposals.length, named, attached, rows('clients') > 0, rows('leads') > 0];
    return [...proposals, await ref('engagement:902'), await ref('lead:4'), (await engagementMilestoneEvents(f.env, TOMAS, '2026-12-01T00:00:00Z', '2026-12-31T00:00:00Z')).length, fill.read, fill.write,
      (await ownTargets(f.env, u, 'engagement_invoice')).length];
  };
  assert.deepEqual(await seen(), [3, 1, 201, true, true, true, true, 1, true, true, 1]);
  const want: Record<string, unknown[]> = { sales: [3, 1, 201, true, true, true, true, 1, true, false, 0], delivery: [0, 0, 404, true, false, true, false, 1, true, true, 0], support: [3, 1, 201, true, true, true, true, 1, true, false, 0], finance: [0, 0, 404, false, false, false, false, 0, false, false, 1] };
  for (const [held, expected] of Object.entries(want)) {
    f.sql("UPDATE partner_firm_grants SET ended_at = '2026-12-20' WHERE ended_at IS NULL"); f.hold(TOMAS, held);
    assert.deepEqual(await seen(), expected, held);
  }
});

test('an Eadwyn draft is closed where its page is, and a firm page nobody listed is closed too', async () => {
  const f = fixture(); f.hold(TOMAS, 'delivery');
  const closed = async (key: string) => (await draftClosed(f.env, f.user(TOMAS), key)) !== null;
  const answers = Object.fromEntries(await Promise.all(['delivery/board', 'delivery/health', 'home/brief', 'pipeline/leads', 'pipeline/retainers', 'pipeline/analytics', 'offers/audience-fit', 'offers/proof', 'offers/new-page', 'build/retro'].map(async (k) => [k, await closed(k)])));
  assert.deepEqual(answers, { 'delivery/board': false, 'delivery/health': true, 'home/brief': true, 'pipeline/leads': true, 'pipeline/retainers': true, 'pipeline/analytics': true, 'offers/audience-fit': true, 'offers/proof': false, 'offers/new-page': true, 'build/retro': false });
  assert.equal(await draftClosed(f.env, f.user(MAIN), 'pipeline/leads'), null);
  const r = await f.call(TOMAS, 'POST', '/api/research/drafts', { surface: 'pipeline/proposals' });
  assert.deepEqual([r.status, r.body.error], [403, 'function_denied']);
  // One already saved, from before the limit, closes with its page: read, accept and edit. Discarding it stays open.
  f.sql("INSERT INTO research_zone_drafts (uid, owner_user_id, surface, body) VALUES ('zd1', 2, 'pipeline/retainers', 'Renew at 77301'), ('zd2', 2, 'home/brief', 'Renews 2027-01-20'), ('zd3', 2, 'offers/proof', 'Ask Ost')");
  for (const [uid, surface, status] of [['zd1', 'pipeline/retainers', 403], ['zd2', 'home/brief', 403], ['zd3', 'offers/proof', 200]] as const) {
    for (const d of [await f.call(TOMAS, 'GET', `/api/research/drafts?surface=${surface}`), await f.call(TOMAS, 'PATCH', `/api/research/drafts/${uid}`, {})]) {
      assert.equal(d.status, status, surface); if (status === 403) { assert.equal(d.body.error, 'function_denied'); assert.doesNotMatch(d.text, /77301|2027-01-20/); }
    }
  }
  assert.deepEqual(f.all('SELECT uid FROM research_zone_drafts WHERE accepted_at IS NOT NULL').map((d) => d.uid), ['zd3']);
  assert.equal((await f.call(TOMAS, 'DELETE', '/api/research/drafts/zd1')).status, 200);
  assert.equal((await f.call(MAIN, 'POST', '/api/research/drafts', { surface: 'offers/proof' })).body.detail, 'nothing_to_draft');
  f.sql("UPDATE partner_firm_grants SET ended_at = '2026-12-20'"); f.hold(TOMAS, 'finance');
  assert.deepEqual([await closed('pipeline/retainers'), await closed('delivery/health'), await closed('home/brief'), await closed('delivery/board')], [false, true, true, true]);
  f.sql("UPDATE partner_firm_grants SET ended_at = '2026-12-20'"); f.hold(TOMAS, 'sales');
  assert.deepEqual([await closed('delivery/health'), await closed('home/brief')], [false, false]);
});

test('if the functions cannot be read, the page is not shown', async () => {
  const f = fixture(); const prepare = f.env.DB.prepare.bind(f.env.DB);
  f.env.DB = { ...f.env.DB, batch: f.env.DB.batch, prepare: (q: string) => { if (q.includes('partner_firm_grants')) throw new Error('D1_ERROR'); return prepare(q); } };
  const r = await f.call(TOMAS, 'GET', '/api/partner/pipeline/proposals');
  assert.deepEqual([r.status, r.body.error], [503, 'access_unread']); assert.doesNotMatch(r.text, MONEY);
});

test('a hidden value is null at any depth, and a new amount column starts hidden', () => {
  const a = { sees: null, functions: ['delivery'], edits: [], can_grant: false, owner_user_id: null, ...limitsOf(['delivery']) } as any;
  assert.deepEqual(maskFor(a, { items: [{ title: 'x', new_fee_cents: 5, monthly_amount: 3, project_value: 9, embedded_monthly: 4, renews_at: 'd', client_email: 'c@example.test', retained_hours: 40, nested: { price: 1 } }] }),
    { items: [{ title: 'x', new_fee_cents: null, monthly_amount: null, project_value: null, embedded_monthly: null, renews_at: null, client_email: null, retained_hours: 40, nested: { price: null } }], limited: { functions: ['delivery'], reason: 'Not part of what you do in this firm (delivery).', can: ['deliverables', 'recovery', 'review'], hidden: ['prices', 'renewals', 'invoices', 'client contacts'] } });
  assert.deepEqual(maskFor({ ...a, sees: null }, { price: 1 }), { price: 1 });
  assert.ok(firmRoutes);
});
