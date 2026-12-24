/**
 * D10640 (#10640) — customer opportunities, the Worker: import deduplication, proposal revision, partial delivery, a
 * disputed acceptance, late collection, a refund, a renewal decision, and four functions kept apart.
 * Real routes over the migrated schema. Every person, company and figure is made up.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/customer_opportunities_10640.test.ts
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import routes from '../src/routes/grow_opportunities.ts';
import { accessFor } from '../src/services/customerOpportunityAccess.ts';
import { addMonths } from '../src/services/customerOpportunities.ts';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';

const SECRET = 'fixture-only-d10640-0123456789012345678';
const DAY = 86400000;
const [ADA, SAM, JUN, LEE, OTHER, ADVISOR, STAFF] = [1, 2, 3, 4, 5, 6, 7];
/** Ada founded venture 1; Sam, Jun and Lee are accepted co-founders. Venture 2 is another founder's. */
function fixture() {
  const db = new DatabaseSync(':memory:', { ...SCHEMA_OPTIONS, enableForeignKeyConstraints: false });
  loadSchema(db);
  db.exec("INSERT INTO founders(id,name,email) VALUES(1,'Ada','ada@example.invalid'),(5,'Other','other@example.invalid')");
  const user = db.prepare('INSERT INTO users(id,name,email,role,founder_id,kyc_status,is_active) VALUES(?,?,?,?,?,?,1)');
  for (const [id, name, role, founder] of [[ADA, 'Ada', 'founder', 1], [SAM, 'Sam', 'founder', null], [JUN, 'Jun', 'founder', null], [LEE, 'Lee', 'founder', null], [OTHER, 'Other', 'founder', 5], [ADVISOR, 'Vera', 'founder', null], [STAFF, 'Staff', 'admin', null]] as const) {
    user.run(id, name, `${name.toLowerCase()}@example.invalid`, role, founder, 'approved');
  }
  db.exec(`INSERT INTO projects(id,uid,name,founder_id,stage) VALUES (1,'north','Northwind',1,'seed'),(2,'other','Other',5,'seed');
    INSERT INTO project_members(project_id,user_id,role,status,accepted_at) VALUES (1,2,'cofounder','accepted','2026-11-01'),(1,3,'cofounder','accepted','2026-11-01'),(1,4,'cofounder','accepted','2026-11-01'),(1,6,'advisor','accepted','2026-11-01');`);
  return { db, env: { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'production' } as any };
}
type F = ReturnType<typeof fixture>;
async function call(f: F, who: number | null, method: string, path: string, body: object = {}, project: number | null = 1) {
  const app = new Hono<any>(); app.route('/o', routes);
  app.onError((e, c) => c.json({ error: e.message }, (AUTH_ERROR_STATUSES[e.message] || 500) as any));
  const headers: any = { 'Content-Type': 'application/json' };
  if (who) headers.Authorization = 'Bearer ' + await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
  const get = method === 'GET'; const saved = console.error; console.error = () => {};
  try {
    const r = await app.request('/o' + path + (get ? `?project=${project}` : ''), { method, headers, ...(get ? {} : { body: JSON.stringify({ project, ...body }) }) }, f.env);
    return { status: r.status, body: await r.json() as any };
  } finally { console.error = saved; }
}
const at = (day: string) => mock.timers.setTime(Date.parse(`${day}T12:00:00Z`));
test.beforeEach(() => mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-01T12:00:00Z') }));
test.afterEach(() => mock.timers.reset());
const ok = (r: { status: number; body: any }, status = 200) => { assert.equal(r.status, status, JSON.stringify(r.body)); return r.body; };
const refused = (r: { status: number; body: any }, status: number, code: string) => { assert.deepEqual([r.status, r.body.error], [status, code]); assert.ok(r.body.message); };
/** Every row this feature keeps, to show a refusal changed none. */
const TABLES = ['opportunities', 'opportunity_grants', 'opportunity_imports', 'opportunity_proposals', 'opportunity_deliverables', 'opportunity_acceptance', 'opportunity_recoveries', 'opportunity_invoices', 'opportunity_invoice_events', 'opportunity_renewals', 'opportunity_reviews'];
const all = (f: F) => JSON.stringify(TABLES.map((t) => f.db.prepare(`SELECT * FROM customer_${t} ORDER BY id`).all()));

async function signed(f: F, price = 1_500_000) {
  const { uid } = ok(await call(f, ADA, 'POST', '', { account: 'Halden Freight', title: 'Paid pilot' }), 201);
  ok(await call(f, ADA, 'POST', `/${uid}/proposals`, { version: 1, price_cents: price, currency: 'USD', terms: 'Three deliverables' }), 201);
  ok(await call(f, ADA, 'PATCH', `/${uid}/proposals/1`, { state: 'sent', on: '2026-11-25' }));
  ok(await call(f, ADA, 'PATCH', `/${uid}/proposals/1`, { state: 'signed', on: '2026-11-30' }));
  return uid as string;
}
const detail = async (f: F, uid: string, who = ADA) => ok(await call(f, who, 'GET', `/${uid}`));
const deliver = async (f: F, uid: string, title: string) => ok(await call(f, ADA, 'POST', `/${uid}/deliverables`, { title, deliverer_user_id: SAM, due_on: '2026-12-20' }), 201).uid as string;
const accept = (f: F, uid: string, d: string, step: number, kind: string, on: string, extra = {}, who = ADA) => call(f, who, 'POST', `/${uid}/deliverables/${d}/acceptance`, { step, kind, on, ...(kind === 'sent' ? {} : { buyer_source: 'buyer call' }), ...extra });
const invoice = async (f: F, uid: string, extra = {}) => ok(await call(f, ADA, 'POST', `/${uid}/invoices`, { reference: 'INV-1', label: 'Deposit', amount_cents: 300_000, currency: 'usd', issued_on: '2026-12-01', due_on: '2026-12-09', ...extra }), 201).uid as string;
const pay = (f: F, uid: string, i: string, kind: string, amount: number | undefined, key: string, extra = {}, who = ADA) => call(f, who, 'POST', `/${uid}/invoices/${i}/events`, { kind, amount_cents: amount, event_key: key, on: '2026-12-01', ...extra });

test('a repeated import merges into the same opportunity, fills only what is empty and sends nothing', async () => {
  const f = fixture();
  const tables = (f.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND (name LIKE '%notification%' OR name LIKE '%message%' OR name LIKE '%outbox%' OR name LIKE '%email%')").all() as any[]).map((r) => r.name);
  const quiet = () => JSON.stringify(tables.map((t) => (f.db.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get() as any).n));
  const before = quiet();
  const rows = [{ account: 'Halden Freight', title: 'Paid pilot', next_action: 'Call the buyer' }, { account: 'Orrin', title: 'Audit', source_ref: 'crm-2' }, { account: 'halden  freight.', title: 'PAID PILOT', buyer_criterion: 'Cut planning time' }, { account: '', title: 'x' }];
  const first = ok(await call(f, ADA, 'POST', '/import', { file_name: 'crm.csv', rows }));
  assert.deepEqual([first.rows_read, first.rows_new, first.rows_merged, first.refused, first.messages_sent], [4, 2, 1, [{ row: 4, code: 'field_required', message: 'Fill this in.' }], 0]);
  const again = ok(await call(f, ADA, 'POST', '/import', { rows: [{ ...rows[0], next_action: 'Something else', source_ref: 'crm-1' }, { ...rows[1], title: 'Audit, renamed' }, rows[0]] }));
  assert.deepEqual([again.rows_new, again.rows_merged], [0, 3]);
  const list = ok(await call(f, ADA, 'GET', ''));
  assert.deepEqual([list.total, list.last_import.rows_merged], [2, 3]);
  const row = f.db.prepare("SELECT next_action, buyer_criterion, source_ref FROM customer_opportunities WHERE account='Halden Freight'").get() as any;
  assert.deepEqual({ ...row }, { next_action: 'Call the buyer', buyer_criterion: 'Cut planning time', source_ref: 'crm-1' });
  assert.equal(quiet(), before);
  refused(await call(f, ADA, 'POST', '', { account: 'HALDEN FREIGHT', title: 'paid pilot' }), 409, 'opportunity_exists');
  // Two imports of one new row at once leave one opportunity.
  const both = await Promise.all([1, 2].map(() => call(f, ADA, 'POST', '/import', { rows: [{ account: 'Marrow', title: 'Lead' }] })));
  assert.equal(both.reduce((n, r) => n + ok(r).rows_new, 0), 1);
  assert.equal((f.db.prepare("SELECT COUNT(*) AS n FROM customer_opportunities WHERE account='Marrow'").get() as any).n, 1);
  // The same name under two source ids is two opportunities; a row naming neither is not guessed.
  ok(await call(f, ADA, 'POST', '/import', { rows: [{ account: 'Twin', title: 'A', source_ref: 't1' }, { account: 'Twin', title: 'A', source_ref: 't2' }] }));
  assert.equal(ok(await call(f, ADA, 'POST', '/import', { rows: [{ account: 'Twin', title: 'A' }] })).refused[0].code, 'match_unclear');
});

test('a merge changes nothing the importer may not change, and never reopens a lost opportunity', async () => {
  const f = fixture();
  const { uid } = ok(await call(f, ADA, 'POST', '', { account: 'Marrow', title: 'Lead' }), 201);
  assert.equal(ok(await call(f, SAM, 'POST', '/import', { rows: [{ account: 'Marrow', title: 'Lead', next_action: 'Mine now' }] })).rows_merged, 1);
  assert.equal((await detail(f, uid)).states.next_action.status, 'not_recorded');
  ok(await call(f, ADA, 'POST', `/${uid}/lost`, { revision: 1, reason: 'Moved in-house' }));
  const before = all(f).replace(/"opportunity_imports".*/, '');
  ok(await call(f, ADA, 'POST', '/import', { rows: [{ account: 'Marrow', title: 'Lead', next_action: 'Try again' }] }));
  assert.equal(JSON.parse(all(f))[0][0].next_action, JSON.parse(before)[0][0].next_action);
  assert.equal((await detail(f, uid)).stage, 'lost');
});

test('a qualified lead has an owner, a next action, a buyer criterion and a date, and an old reading is refused', async () => {
  const f = fixture();
  const { uid } = ok(await call(f, ADA, 'POST', '', { account: 'Orrin', title: 'Audit' }), 201);
  const full = { next_action: 'Book the call', next_action_on: '2026-12-19', buyer_criterion: 'Logs exported' };
  for (const field of Object.keys(full)) refused(await call(f, ADA, 'PATCH', `/${uid}`, { revision: 1, qualified: true, ...full, [field]: null }), 409, 'qualified_needs');
  ok(await call(f, ADA, 'PATCH', `/${uid}`, { revision: 1, qualified: true, ...full }));
  const d = await detail(f, uid);
  assert.deepEqual([d.stage, d.owner.name, d.states.next_action], ['qualified', 'Ada', { status: 'recorded', text: 'Book the call', on: '2026-12-19', buyer_criterion: 'Logs exported', qualified_on: '2026-12-01' }]);
  const before = all(f);
  refused(await call(f, ADA, 'PATCH', `/${uid}`, { revision: 1, next_action: 'Old page' }), 409, 'opportunity_changed');
  refused(await call(f, ADA, 'PATCH', `/${uid}`, { revision: 2, buyer_criterion: '' }), 409, 'qualified_needs');
  refused(await call(f, ADA, 'PATCH', `/${uid}`, { revision: 2, next_action_on: '2026-02-30' }), 400, 'date_invalid');
  refused(await call(f, ADA, 'PATCH', `/${uid}`, { revision: 2, owner_user_id: OTHER }), 400, 'person_not_on_team');
  assert.equal(all(f), before);
  // Two people saving the same reading: one lands.
  const race = await Promise.all(['a', 'b'].map((next_action) => call(f, ADA, 'PATCH', `/${uid}`, { revision: 2, next_action })));
  assert.deepEqual(race.map((r) => r.status).sort(), [200, 409]);
  // A change that lands between this request's read and its write is kept, and this one is refused.
  const prepare = f.env.DB.prepare; const { revision } = await detail(f, uid);
  f.env.DB.prepare = (sql: string) => { if (sql.startsWith('UPDATE customer_opportunities SET owner')) { f.env.DB.prepare = prepare; f.db.exec("UPDATE customer_opportunities SET next_action = 'Theirs', revision = revision + 1"); } return prepare.call(f.env.DB, sql); };
  refused(await call(f, ADA, 'PATCH', `/${uid}`, { revision, next_action: 'Mine' }), 409, 'opportunity_changed');
  assert.equal((await detail(f, uid)).states.next_action.text, 'Theirs');
});

test('a revised proposal keeps the first version, and signing changes neither collected cash nor recurring revenue', async () => {
  const f = fixture(); const uid = await signed(f, 1_800_000);
  refused(await call(f, ADA, 'POST', `/${uid}/proposals`, { version: 2, price_cents: 1, currency: 'USD', terms: 'x' }), 400, 'field_required');
  ok(await call(f, ADA, 'POST', `/${uid}/proposals`, { version: 2, price_cents: 1_500_000, currency: 'USD', terms: 'Two deliverables', change_note: 'Workshop removed' }), 201);
  refused(await call(f, ADA, 'POST', `/${uid}/proposals`, { version: 2, price_cents: 1, currency: 'USD', terms: 'x', change_note: 'x' }), 409, 'opportunity_changed');
  refused(await call(f, ADA, 'PATCH', `/${uid}/proposals/2`, { state: 'signed', on: '2026-12-01' }), 409, 'proposal_changed');
  assert.equal((await detail(f, uid)).states.scope.version, 1, 'a refused signature leaves the signed one in force');
  ok(await call(f, ADA, 'PATCH', `/${uid}/proposals/2`, { state: 'sent', on: '2026-12-01' }));
  assert.deepEqual([(await detail(f, uid)).states.scope.version, (await detail(f, uid)).states.scope.status], [1, 'signed']);
  refused(await call(f, ADA, 'PATCH', `/${uid}/proposals/2`, { state: 'signed', on: '2026-11-30' }), 409, 'proposal_changed');
  refused(await call(f, ADA, 'PATCH', `/${uid}/proposals/2`, { state: 'signed', on: '2027-01-30' }), 400, 'date_ahead');
  ok(await call(f, ADA, 'PATCH', `/${uid}/proposals/2`, { state: 'signed', on: '2026-12-01' }));
  const d = await detail(f, uid);
  assert.deepEqual(d.proposals.map((p: any) => [p.version, p.state, p.price_cents]), [[1, 'superseded', 1_800_000], [2, 'signed', 1_500_000]]);
  assert.deepEqual([d.states.collection.status, d.states.collection.totals, d.states.renewal.recurring], ['none', [], null]);
  const { totals } = ok(await call(f, ADA, 'GET', ''));
  assert.deepEqual([totals.signed_scope.amounts, totals.collected.amounts, totals.recurring.amounts], [[{ currency: 'usd', cents: 1_500_000 }], [], []]);
  assert.throws(() => f.db.exec('UPDATE customer_opportunity_proposals SET price_cents = 1'), /keeps its terms/);
});

test('partial delivery, a dispute, its recovery and the buyer\'s acceptance, each recorded and none skipped', async () => {
  const f = fixture(); const uid = await signed(f);
  const [a, b] = [await deliver(f, uid, 'Route audit'), await deliver(f, uid, 'Planner setup')];
  refused(await accept(f, uid, a, 1, 'accepted', '2026-12-01'), 409, 'acceptance_changed');
  ok(await accept(f, uid, a, 1, 'sent', '2026-12-01'), 201);
  assert.deepEqual((({ status, total, sent, accepted }) => [status, total, sent, accepted])((await detail(f, uid)).states.deliverables), ['partial', 2, 1, 0]);
  refused(await accept(f, uid, a, 2, 'accepted', '2026-12-01', { buyer_source: '' }), 400, 'field_required');
  refused(await accept(f, uid, a, 2, 'disputed', '2026-12-01'), 400, 'field_required');
  ok(await accept(f, uid, a, 2, 'disputed', '2026-12-01', { reason: 'Two depots are missing' }), 201);
  assert.equal((await detail(f, uid)).states.deliverables.status, 'disputed');
  // A recovery plan is not an acceptance, and a disputed deliverable is not accepted until it is sent again.
  const plan = { action: 'Add the depots', deliverer_user_id: SAM, resend_by: '2026-12-22', support_reason: 'Setup missed scope', remedy: 'refund', remedy_cents: 100_000 };
  refused(await call(f, ADA, 'POST', `/${uid}/deliverables/${b}/recovery`, plan), 409, 'not_disputed');
  ok(await call(f, ADA, 'POST', `/${uid}/deliverables/${a}/recovery`, plan), 201);
  let d = await detail(f, uid);
  assert.deepEqual([d.deliverables[0].acceptance, d.deliverables[0].history[1].reason, d.recoveries[0].support_reason, d.states.collection.status], ['disputed', 'Two depots are missing', 'Setup missed scope', 'none']);
  refused(await accept(f, uid, a, 3, 'accepted', '2026-12-01'), 409, 'acceptance_changed');
  refused(await accept(f, uid, a, 3, 'sent', '2026-11-20'), 409, 'acceptance_changed');
  const race = await Promise.all([1, 2].map(() => accept(f, uid, a, 3, 'sent', '2026-12-01')));
  assert.deepEqual(race.map((r) => r.status).sort(), [201, 409]);
  ok(await accept(f, uid, a, 4, 'accepted', '2026-12-01'), 201);
  d = await detail(f, uid);
  assert.deepEqual(d.deliverables[0].history.map((h: any) => h.kind), ['sent', 'disputed', 'sent', 'accepted']);
  assert.throws(() => f.db.exec("UPDATE customer_opportunity_acceptance SET kind = 'accepted'"), /append-only/);
});

test('a late invoice, one held by a dispute, and a refund that no late or repeated payment can undo', async () => {
  const f = fixture(); const uid = await signed(f);
  const d = await deliver(f, uid, 'Planner setup');
  const deposit = await invoice(f, uid);
  const setup = await invoice(f, uid, { reference: 'INV-2', label: 'Setup', amount_cents: 500_000, deliverable_uid: d });
  refused(await call(f, ADA, 'POST', `/${uid}/invoices`, { reference: 'INV-1', label: 'x', amount_cents: 1, currency: 'usd', issued_on: '2026-12-01', due_on: '2026-12-02' }), 409, 'invoice_exists');
  refused(await call(f, ADA, 'POST', `/${uid}/invoices`, { reference: 'INV-3', label: 'x', amount_cents: 1, currency: 'eur', issued_on: '2026-12-01', due_on: '2026-12-02' }), 400, 'currency_differs');
  const paid = ok(await pay(f, uid, deposit, 'paid', 300_000, 'bank-0001'));
  assert.deepEqual(ok(await pay(f, uid, deposit, 'paid', 300_000, 'bank-0001')), { id: paid.id, repeated: true });
  refused(await pay(f, uid, deposit, 'paid', 200_000, 'bank-0001'), 409, 'event_key_used');
  ok(await accept(f, uid, d, 1, 'sent', '2026-12-01'), 201); ok(await accept(f, uid, d, 2, 'disputed', '2026-12-01', { reason: 'Depots missing' }), 201);
  const plan = ok(await call(f, ADA, 'POST', `/${uid}/deliverables/${d}/recovery`, { action: 'Fix', deliverer_user_id: SAM, resend_by: '2026-12-05', support_reason: 'Missed scope', remedy: 'refund', remedy_cents: 100_000 }), 201);
  assert.deepEqual((({ remedy_cents, remedy_currency }) => [remedy_cents, remedy_currency])((await detail(f, uid)).recoveries[0]), [100_000, 'usd']);
  ok(await call(f, ADA, 'POST', `/${uid}/functions`, { user_id: LEE, duty: 'finance', on: true }));
  assert.deepEqual((await detail(f, uid, LEE)).recoveries, [{ id: plan.id, deliverable_uid: d, deliverable: 'Planner setup', remedy: 'refund', remedy_cents: 100_000, remedy_currency: 'usd' }], 'finance reads the refund asked for, not the support problem');
  refused(await pay(f, uid, setup, 'refunded', 100_000, 'refund-01'), 409, 'money_refused');
  const refunds = await Promise.all([1, 2].map((n) => pay(f, uid, deposit, 'refunded', 200_000, `refund-0${n}`, { recovery_id: plan.id })));
  assert.deepEqual(refunds.map((r) => r.status).sort(), [200, 409], 'together they are more than was paid');
  const net = async () => { const t = (await detail(f, uid)).states.collection.totals[0]; return [t.collected_cents, t.refunded_cents, t.late_cents]; };
  assert.deepEqual(await net(), [100_000, 200_000, 0]);
  const before = all(f);
  refused(await pay(f, uid, deposit, 'paid', 200_000, 'bank-0002'), 409, 'money_refused');
  ok(await pay(f, uid, deposit, 'paid', 300_000, 'bank-0001'));
  assert.equal(all(f), before, 'the refund stands');
  // Past its due date a disputed invoice is held; once the buyer accepts, it is late.
  at('2026-12-12');
  const states = async () => (await detail(f, uid)).invoices.map((i: any) => [i.reference, i.status, i.days_late]);
  assert.deepEqual(await states(), [['INV-1', 'paid', 0], ['INV-2', 'held', 0]]);
  ok(await accept(f, uid, d, 3, 'sent', '2026-12-10'), 201); ok(await accept(f, uid, d, 4, 'accepted', '2026-12-11'), 201);
  assert.deepEqual(await states(), [['INV-1', 'paid', 0], ['INV-2', 'late', 3]]);
  assert.deepEqual(await net(), [100_000, 200_000, 500_000]);
  const { totals } = ok(await call(f, ADA, 'GET', ''));
  assert.deepEqual([totals.late.count, totals.collected.amounts], [1, [{ currency: 'usd', cents: 100_000 }]]);
  refused(await pay(f, uid, deposit, 'voided', undefined, 'void-0001'), 409, 'money_refused');
  ok(await pay(f, uid, setup, 'voided', undefined, 'void-0002'));
  refused(await pay(f, uid, setup, 'paid', 500_000, 'bank-0009'), 409, 'money_refused');
  assert.throws(() => f.db.exec('UPDATE customer_opportunity_invoice_events SET amount_cents = 1'), /append-only/);
});

test('recurring revenue starts only with a recorded renewal, for its term, and every decision is kept', async () => {
  const f = fixture(); const lead = ok(await call(f, ADA, 'POST', '', { account: 'Orrin', title: 'Audit' }), 201).uid;
  refused(await call(f, ADA, 'POST', `/${lead}/renewals`, { step: 1, decision: 'not_renewing', reason: 'x' }), 409, 'nothing_signed');
  const uid = await signed(f); const i = await invoice(f, uid); ok(await pay(f, uid, i, 'paid', 300_000, 'bank-0001'));
  const renewal = async () => (await detail(f, uid)).states.renewal;
  assert.deepEqual([(await renewal()).status, (await renewal()).recurring], ['none', null], 'paid is not renewed');
  ok(await call(f, ADA, 'PATCH', `/${uid}`, { revision: (await detail(f, uid)).revision, renewal_due_on: '2027-01-10' }));
  assert.deepEqual([(await renewal()).status, (await renewal()).due_on], ['not_recorded', '2027-01-10'], 'a date is not a decision');
  ok(await call(f, ADA, 'POST', `/${uid}/renewals`, { step: 1, decision: 'decide_later', next_decision_on: '2027-01-15' }), 201);
  assert.deepEqual([(await renewal()).status, (await renewal()).due_on], ['decide_later', '2027-01-15']);
  const renew = { decision: 'renew', term_months: 12, amount_cents: 1_200_000, currency: 'usd', starts_on: '2027-01-31' };
  refused(await call(f, ADA, 'POST', `/${uid}/renewals`, { step: 2, ...renew, term_months: null }), 400, 'term_invalid');
  refused(await call(f, ADA, 'POST', `/${uid}/renewals`, { step: 1, ...renew }), 409, 'opportunity_changed');
  const race = await Promise.all([1, 2].map(() => call(f, ADA, 'POST', `/${uid}/renewals`, { step: 2, ...renew })));
  assert.deepEqual(race.map((r) => r.status).sort(), [201, 409]);
  assert.equal((await renewal()).recurring, null, 'it has not started');
  at('2027-01-31'); assert.deepEqual((await renewal()).recurring, { currency: 'usd', term_cents: 1_200_000, term_months: 12, monthly_cents: 100_000 });
  assert.deepEqual(ok(await call(f, ADA, 'GET', '')).totals.recurring.amounts, [{ currency: 'usd', cents: 100_000 }]);
  at('2028-01-31'); assert.equal((await renewal()).recurring, null, 'its term ended with no new decision');
  refused(await call(f, ADA, 'POST', `/${uid}/renewals`, { step: 3, decision: 'not_renewing' }), 400, 'field_required');
  ok(await call(f, ADA, 'POST', `/${uid}/renewals`, { step: 3, decision: 'not_renewing', reason: 'Pilot did not cover every depot' }), 201);
  const d = await detail(f, uid);
  assert.deepEqual([d.stage, d.closed_reason, d.decisions.map((x: any) => x.decision)], ['lost', 'Pilot did not cover every depot', ['decide_later', 'renew', 'not_renewing']]);
  refused(await call(f, ADA, 'POST', `/${uid}/reopen`, { revision: d.revision }), 409, 'reopen_refused');
  ok(await call(f, ADA, 'POST', `/${uid}/renewals`, { step: 4, ...renew, starts_on: '2028-01-31' }), 201);
  assert.equal((await detail(f, uid)).stage, 'customer');
  assert.deepEqual([addMonths('2027-01-31', 1), addMonths('2028-01-31', 1), addMonths('2026-11-30', 14)], ['2027-02-28', '2028-02-29', '2028-01-30']);
  assert.throws(() => f.db.exec("UPDATE customer_opportunity_renewals SET reason = 'x'"), /append-only/);
});

test('sales, delivery, support and finance each see and change only their own part', async () => {
  const f = fixture(); const uid = await signed(f); const d = await deliver(f, uid, 'Planner setup'); const i = await invoice(f, uid); ok(await pay(f, uid, i, 'paid', 300_000, 'bank-0001'));
  ok(await accept(f, uid, d, 1, 'sent', '2026-12-01'), 201); ok(await accept(f, uid, d, 2, 'disputed', '2026-12-01', { reason: 'Depots missing' }), 201);
  ok(await call(f, ADA, 'POST', `/${uid}/proposals`, { version: 2, price_cents: 1_400_000, currency: 'USD', terms: 'Less', change_note: 'Price cut' }), 201);
  refused(await call(f, SAM, 'GET', `/${uid}`), 404, 'opportunity_not_found');
  assert.deepEqual((({ total, not_shared }) => [total, not_shared])(ok(await call(f, SAM, 'GET', ''))), [0, 1]);
  for (const [user_id, duty] of [[SAM, 'delivery'], [JUN, 'support'], [LEE, 'finance']] as const) ok(await call(f, ADA, 'POST', `/${uid}/functions`, { user_id, duty, on: true }));
  const [sam, jun, lee] = [await detail(f, uid, SAM), await detail(f, uid, JUN), await detail(f, uid, LEE)];
  const why = (x: any) => Object.values(x.parts).join(' ');
  assert.deepEqual([sam, jun, lee].map(why), ['read read read denied denied read', 'read read read denied read read', 'read read read read read denied']);
  assert.deepEqual([sam.states.collection, sam.states.renewal, jun.states.collection, lee.states.next_action], Array(4).fill({ status: 'denied' }));
  assert.doesNotMatch(JSON.stringify(sam), /1500000|1400000|300000|Price cut|INV-1/, 'delivery reads no price');
  assert.deepEqual(lee.proposals, [{ version: 1, state: 'signed', sent_on: '2026-11-25', signed_on: '2026-11-30', price_cents: 1_500_000, currency: 'usd' }]);
  assert.deepEqual(lee.deliverables, [{ uid: d, title: 'Planner setup', acceptance: 'disputed', on: '2026-12-01' }]);
  assert.deepEqual([lee.grants, lee.can_grant], [null, false]);
  // Each may do its own part; every other change is refused and leaves every row alone.
  const before = all(f);
  const plan = { action: 'Fix', deliverer_user_id: SAM, resend_by: '2026-12-05', support_reason: 'Missed', remedy: 'none' };
  for (const who of [SAM, JUN, LEE]) {
    refused(await call(f, who, 'PATCH', `/${uid}`, { revision: 1, next_action: 'x' }), 403, 'function_required');
    refused(await call(f, who, 'POST', `/${uid}/proposals`, { version: 3, price_cents: 1, currency: 'usd', terms: 'x', change_note: 'x' }), 403, 'function_required');
    refused(await call(f, who, 'PATCH', `/${uid}/proposals/2`, { state: 'sent', on: '2026-12-01' }), 403, 'function_required');
    refused(await call(f, who, 'POST', `/${uid}/renewals`, { step: 1, decision: 'not_renewing', reason: 'x' }), 403, 'function_required');
    refused(await call(f, who, 'POST', `/${uid}/functions`, { user_id: who, duty: 'sales', on: true }), 403, 'owner_required');
    refused(await call(f, who, 'PATCH', `/${uid}`, { revision: 1, owner_user_id: who }), 403, 'owner_required');
  }
  for (const who of [SAM, JUN]) refused(await pay(f, uid, i, 'refunded', 1, 'refund-01', {}, who), 403, 'function_required');
  for (const who of [JUN, LEE]) refused(await accept(f, uid, d, 3, 'sent', '2026-12-01', {}, who), 403, 'function_required');
  refused(await call(f, LEE, 'POST', `/${uid}/deliverables/${d}/recovery`, plan), 403, 'function_required');
  refused(await call(f, LEE, 'POST', `/${uid}/reviews`, { deliverable_uid: d }), 403, 'function_required');
  assert.equal(all(f), before);
  ok(await call(f, JUN, 'POST', `/${uid}/deliverables/${d}/recovery`, plan), 201);
  assert.deepEqual((await detail(f, uid, LEE)).recoveries, [], 'finance reads a refund that is asked for, and no other recovery');
  ok(await accept(f, uid, d, 3, 'sent', '2026-12-01', {}, SAM), 201);
  ok(await pay(f, uid, i, 'refunded', 1, 'refund-01', {}, LEE));
  // Sales alone reads money as totals.
  ok(await call(f, ADA, 'POST', `/${uid}/functions`, { user_id: ADA, duty: 'finance', on: false }));
  const ada = await detail(f, uid);
  assert.deepEqual([ada.parts.invoices, ada.invoices, ada.states.collection.totals[0].collected_cents], ['denied', null, 299_999]);
  refused(await pay(f, uid, i, 'refunded', 1, 'refund-02'), 403, 'function_required');
  assert.deepEqual([accessFor(['delivery', 'finance']).scope, accessFor(['delivery', 'support']).scope, accessFor(['sales', 'finance']).collection, accessFor([]).review], ['terms_signed_price', 'read', 'edit', null]);
  ok(await call(f, ADA, 'POST', `/${uid}/functions`, { user_id: SAM, duty: 'finance', on: true }));
  assert.deepEqual((await detail(f, uid, SAM)).proposals.map((p: any) => [p.version, p.price_cents, p.terms]), [[1, 1_500_000, 'Three deliverables'], [2, undefined, 'Less']]);
});

test('a revoked function, a removed member, a rejoined member and another venture stop at the next request', async () => {
  const f = fixture(); const uid = await signed(f);
  const grant = (on: boolean) => call(f, ADA, 'POST', `/${uid}/functions`, { user_id: SAM, duty: 'delivery', on });
  ok(await grant(true)); await detail(f, uid, SAM);
  ok(await grant(false)); refused(await call(f, SAM, 'GET', `/${uid}`), 404, 'opportunity_not_found');
  ok(await grant(true));
  f.db.exec("UPDATE project_members SET status='removed', removed_at='2026-12-01' WHERE user_id=2");
  refused(await call(f, SAM, 'GET', `/${uid}`), 404, 'venture_not_found');
  mock.timers.tick(DAY);
  f.db.exec("UPDATE project_members SET status='accepted', removed_at=NULL, accepted_at='2026-12-02 00:00:00' WHERE user_id=2");
  refused(await call(f, SAM, 'GET', `/${uid}`), 404, 'opportunity_not_found');
  assert.deepEqual((await detail(f, uid)).grants.find((g: any) => g.id === SAM).duties, []);
  ok(await grant(true)); await detail(f, uid, SAM);
  f.db.exec("UPDATE project_members SET role='advisor' WHERE user_id=2");
  refused(await call(f, SAM, 'GET', `/${uid}`), 404, 'opportunity_not_found');
  for (const [who, project] of [[OTHER, 1], [STAFF, 1], [OTHER, null]] as const) refused(await call(f, who, 'GET', `/${uid}`, {}, project), 404, 'venture_not_found');
  refused(await call(f, OTHER, 'GET', `/${uid}`, {}, 2), 404, 'opportunity_not_found');
  refused(await call(f, OTHER, 'PATCH', `/${uid}`, { project: 2, revision: 1, next_action: 'x' }), 404, 'opportunity_not_found');
  refused(await call(f, ADVISOR, 'POST', '', { account: 'A', title: 'B' }), 403, 'read_only');
  assert.equal(ok(await call(f, ADVISOR, 'GET', '')).not_shared, 1);
  refused(await call(f, ADA, 'POST', `/${uid}/functions`, { user_id: ADVISOR, duty: 'sales', on: true }), 400, 'person_not_on_team');
  assert.equal((await call(f, null, 'GET', '')).status, 401);
});

test('a dispute or a lost customer opens one product review with the reason, title and criterion only', async () => {
  const f = fixture(); const uid = await signed(f); const d = await deliver(f, uid, 'Planner setup');
  ok(await call(f, ADA, 'PATCH', `/${uid}`, { revision: 1, buyer_criterion: 'Cut planning time' }));
  refused(await call(f, ADA, 'POST', `/${uid}/reviews`, { deliverable_uid: d }), 409, 'not_disputed');
  refused(await call(f, ADA, 'POST', `/${uid}/reviews`), 409, 'not_lost');
  ok(await accept(f, uid, d, 1, 'sent', '2026-12-01'), 201); ok(await accept(f, uid, d, 2, 'disputed', '2026-12-01', { reason: 'Depots missing' }), 201);
  const pair = (await Promise.all([1, 2].map(() => call(f, ADA, 'POST', `/${uid}/reviews`, { deliverable_uid: d })))).map((r) => ok(r));
  assert.deepEqual(pair.map((r) => r.repeated).sort(), [false, true]);
  const items = f.db.prepare('SELECT body, source, from_name, from_email, from_company, contact_uid FROM product_feedback').all().map((r) => ({ ...r }));
  assert.deepEqual(items, [{ body: 'Disputed: Planner setup\nReason: Depots missing\nBuyer criterion: Cut planning time', source: 'customer', from_name: null, from_email: null, from_company: null, contact_uid: null }]);
  for (const reason of ['Call buyer@example.invalid', 'They paid $5,000 for this', 'Ring +44 20 7946 0000']) {
    const g = fixture(); const { uid: u } = ok(await call(g, ADA, 'POST', '', { account: 'A', title: 'B' }), 201);
    ok(await call(g, ADA, 'POST', `/${u}/lost`, { revision: 1, reason }));
    refused(await call(g, ADA, 'POST', `/${u}/reviews`), 409, 'review_private');
    assert.equal((g.db.prepare('SELECT COUNT(*) AS n FROM product_feedback').get() as any).n, 0);
  }
  ok(await call(f, ADA, 'POST', `/${uid}/functions`, { user_id: SAM, duty: 'delivery', on: true }));
  ok(await call(f, ADA, 'POST', `/${uid}/renewals`, { step: 1, decision: 'not_renewing', reason: 'Went elsewhere' }), 201);
  refused(await call(f, SAM, 'POST', `/${uid}/reviews`), 403, 'function_required');
});

test('a lost lead keeps its reason, its proposal is withdrawn and it can be reopened; a signed one is not lost this way', async () => {
  const f = fixture(); const { uid } = ok(await call(f, ADA, 'POST', '', { account: 'Tamsin', title: 'Ports' }), 201);
  ok(await call(f, ADA, 'POST', `/${uid}/proposals`, { version: 1, price_cents: 100, currency: 'eur', terms: 'x' }), 201);
  refused(await call(f, ADA, 'POST', `/${uid}/lost`, { revision: 1 }), 400, 'field_required');
  refused(await call(f, ADA, 'POST', `/${uid}/lost`, { revision: 9, reason: 'x' }), 409, 'opportunity_changed');
  ok(await call(f, ADA, 'POST', `/${uid}/lost`, { revision: 1, reason: 'Moved in-house' }));
  const d = await detail(f, uid);
  assert.deepEqual([d.stage, d.closed_reason, d.proposals[0].state, d.states.next_action.status], ['lost', 'Moved in-house', 'withdrawn', 'closed']);
  refused(await call(f, ADA, 'POST', `/${uid}/proposals`, { version: 2, price_cents: 1, currency: 'eur', terms: 'x', change_note: 'x' }), 409, 'opportunity_closed');
  ok(await call(f, ADA, 'POST', `/${uid}/reopen`, { revision: d.revision })); assert.equal((await detail(f, uid)).stage, 'lead');
  const s = await signed(f); refused(await call(f, ADA, 'POST', `/${s}/lost`, { revision: 1, reason: 'x' }), 409, 'signed_scope');
});

test('a store that cannot be read is Unreadable for its own part, never zero', async () => {
  const f = fixture(); const uid = await signed(f);
  f.db.exec('ALTER TABLE customer_opportunity_invoice_events RENAME TO gone');
  const d = await detail(f, uid);
  assert.deepEqual([d.states.collection, d.parts.invoices, d.states.scope.status], [{ status: 'unreadable' }, 'unreadable', 'signed']);
  const { totals } = ok(await call(f, ADA, 'GET', ''));
  assert.deepEqual([totals.collected, totals.late, totals.signed_scope.status], [{ status: 'unreadable' }, { status: 'unreadable' }, 'recorded']);
  f.db.exec('DROP TABLE customer_opportunity_grants');
  refused(await call(f, ADA, 'GET', ''), 503, 'opportunities_unreadable');
});
