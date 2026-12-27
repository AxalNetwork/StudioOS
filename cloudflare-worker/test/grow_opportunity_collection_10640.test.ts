/** D10640 part 3 (#10640) — invoices, payments and refunds of an opportunity, on the migrated schema and the mounted routes. Synthetic people, customers and amounts. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import router from '../src/routes/grow_opportunities.ts';
import { addOpportunity, opportunityDetail, opportunityList } from '../src/services/growOpportunities.ts';
import { addDeliverable, addProposal, decideProposal, recordDelivery } from '../src/services/growOpportunityDelivery.ts';
import { addInvoice, addPayment, addRefund, collectionDetail, collectionStates, voidInvoice } from '../src/services/growOpportunityCollection.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';

const SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const FOUNDER = 1, ADVISOR = 3, OTHER = 6;
const NOW = new Date('2026-12-18T09:40:00Z');
const USER = { id: FOUNDER } as any;
const app = new Hono<any>().route('/api/grow/opportunities', router);
const pristine = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
loadSchema(pristine);
pristine.exec(`PRAGMA foreign_keys = ON;
  INSERT INTO founders (id, name, email) VALUES (10, 'Founder A', 'fa@example.test'), (20, 'Founder B', 'fb@example.test');
  INSERT INTO users (id, email, name, role, founder_id) VALUES (1, 'f@example.test', 'Fay Founder', 'founder', 10), (3, 'a@example.test', 'Ada Advisor', 'founder', NULL), (6, 'o@example.test', 'Oli Other', 'founder', 20);
  INSERT INTO projects (id, name, founder_id) VALUES (7, 'Kestrel', 10), (8, 'Heron', 20);
  INSERT INTO project_members (project_id, user_id, role, status) VALUES (7, 3, 'advisor', 'accepted');
  SAVEPOINT clean;`);

async function fixture() {
  pristine.exec('ROLLBACK TO clean');
  const env = { DB: d1Over(pristine), JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any;
  const { uid } = await addOpportunity(env, 7, USER, { name: 'Halden' }, NOW);
  const id = (pristine.prepare('SELECT id FROM grow_opportunities WHERE uid = ?').get(uid) as any).id;
  const call = async (who: number, method: string, path: string, body?: unknown) => {
    const token = await new SignJWT({ user_id: who, role: 'founder' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const res = await app.request(`/api/grow/opportunities${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) }, env);
    return { status: res.status, body: await res.json() as any };
  };
  let n = 29;
  const invoice = async (over = {}) => (await addInvoice(env, 7, USER, uid, { number: `INV-00${n += 1}`, what_for: 'Deposit', amount_cents: 300_000, currency: 'USD', issued_on: '2026-12-02', due_on: '2026-12-09', ...over }, NOW)).uid;
  const pay = (inv: string, over = {}) => addPayment(env, 7, USER, uid, inv, { amount_cents: 300_000, on: '2026-12-04', event_key: 'pay-0001', ...over }, NOW);
  const refund = (payment: string, over = {}) => addRefund(env, 7, USER, uid, payment, { amount_cents: 100_000, on: '2026-12-17', event_key: 'ref-0001', reason: 'Setup missed part of the scope', ...over }, NOW);
  const state = async (at = NOW) => (await collectionStates(env, [id], true, at)).get(id)!;
  const detail = async (at = NOW) => (await collectionDetail(env, id, true, at)) as any;
  const deliverable = async () => {
    const p = await addProposal(env, 7, USER, uid, { after_version: 0, scope: 's', price_cents: 1, currency: 'usd', sent_on: '2026-12-01' }, NOW); await decideProposal(env, 7, USER, uid, p.uid, { state: 'signed', on: '2026-12-02' }, NOW);
    return (await addDeliverable(env, 7, USER, uid, { title: 'Pilot setup' }, NOW)).uid;
  };
  const event = (d: string, revision: number, kind: string, over = {}) => recordDelivery(env, 7, USER, uid, d, { revision, kind, ...over }, NOW);
  return { db: pristine, env, uid, id, call, invoice, pay, refund, state, detail, deliverable, event, count: (t: string) => (pristine.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get() as any).n };
}
const refused = (status: number, over: Record<string, unknown>) => (e: any) => { assert.equal(e.status, status, e.sentence ?? e.message); for (const [k, v] of Object.entries(over)) assert.equal(k === 'code' ? e.extra?.code : e[k], v, k); return true; };
/** Runs `other` between this call's checks and its first write. */
const raceWith = (env: any, match: RegExp, other: () => Promise<unknown>) => { let done = false; const real = env.DB; return { ...env, DB: { batch: (b: any) => real.batch(b), prepare: (sql: string) => {
  const st = real.prepare(sql); if (!match.test(sql)) return st;
  return { bind: (...a: any[]) => { const bound = st.bind(...a); return { run: async () => { if (!done) { done = true; await other(); } return bound.run(); }, first: () => bound.first(), all: () => bound.all() }; } };
} } } as any; };

test('collected cash is payments less refunds, and the payment stays recorded as paid', async () => {
  const f = await fixture(); const inv = await f.invoice();
  assert.deepEqual([(await f.state(new Date('2026-12-05'))).state, (await f.state(new Date('2026-12-05'))).totals![0].collected_cents], ['open', 0], 'an invoice is not cash');
  const p = await f.pay(inv); await f.refund(p.uid);
  const s = await f.state(); assert.deepEqual(s, { state: 'paid', reason: null, on: '2026-12-17', invoices: 1, late: 0, on_hold: 0,
    totals: [{ currency: 'usd', invoiced_cents: 300_000, paid_cents: 300_000, refunded_cents: 100_000, collected_cents: 200_000, late_cents: 0, on_hold_cents: 0 }] });
  const d = await f.detail();
  assert.deepEqual([d.invoices[0].state, d.invoices[0].paid_cents, d.invoices[0].refunded_cents], ['paid', 300_000, 100_000]);
  assert.deepEqual(d.cash_events.map((e: any) => [e.kind, e.amount_cents, e.on, e.reason, e.payment_uid === p.uid, e.by]), [['payment', 300_000, '2026-12-04', null, false, 'Fay Founder'], ['refund', 100_000, '2026-12-17', 'Setup missed part of the scope', true, 'Fay Founder']]);
});

test('a repeated payment is not a second one, and no late payment can undo a refund', async () => {
  const f = await fixture(); const inv = await f.invoice(); const p = await f.pay(inv); const r = await f.refund(p.uid, { amount_cents: 300_000 });
  assert.equal((await f.state()).totals![0].collected_cents, 0);
  assert.deepEqual(await f.pay(inv), { uid: p.uid, repeated: true });
  await assert.rejects(f.pay(inv, { event_key: 'pay-late' }), refused(409, { code: 'over_invoice' }));
  await assert.rejects(f.pay(inv, { event_key: 'pay-late', amount_cents: 1 }), refused(409, { code: 'over_invoice' }));
  assert.deepEqual(await f.refund(p.uid, { amount_cents: 300_000 }), { uid: r.uid, repeated: true });
  assert.deepEqual([(await f.state()).totals![0].collected_cents, f.count('grow_opportunity_cash_events')], [0, 2]);
  for (const over of [{ amount_cents: 1 }, { on: '2026-12-05' }]) await assert.rejects(f.pay(inv, over), refused(409, { code: 'event_key_used' }));
  await assert.rejects(f.pay(await f.invoice(), {}), refused(409, { code: 'event_key_used' }), 'the same reference on another invoice');
  await assert.rejects(f.refund(p.uid, { event_key: 'pay-0001', amount_cents: 300_000, on: '2026-12-04' }), refused(409, { code: 'event_key_used' }));
});

test('part payments and part refunds stop at what is owed and at what was paid', async () => {
  const f = await fixture(); const inv = await f.invoice({ due_on: '2026-12-30' });
  const a = await f.pay(inv, { amount_cents: 100_000, event_key: 'pay-a' }); await f.pay(inv, { amount_cents: 150_000, event_key: 'pay-b' });
  assert.deepEqual([(await f.detail()).invoices[0].state, (await f.state()).state], ['part_paid', 'open']);
  await f.pay(await f.invoice({ due_on: '2026-12-30' }), { event_key: 'pay-other' }); assert.equal((await f.state()).state, 'open', 'one paid invoice does not make them all paid');
  await assert.rejects(f.pay(inv, { amount_cents: 50_001, event_key: 'pay-c' }), refused(409, { field: 'amount_cents' }));
  await f.refund(a.uid, { amount_cents: 60_000, event_key: 'ref-a' }); assert.equal((await f.state(new Date('2026-12-31'))).totals![0].late_cents, 50_000, 'what is late is what was never paid, not what was refunded');
  await assert.rejects(f.refund(a.uid, { amount_cents: 40_001, event_key: 'ref-b' }), refused(409, { code: 'over_payment' }));
  await f.refund(a.uid, { amount_cents: 40_000, event_key: 'ref-b' }); await f.pay(inv, { amount_cents: 50_000, event_key: 'pay-c' });
  assert.deepEqual([(await f.detail()).invoices[0].state, (await f.state()).totals![0].collected_cents], ['paid', 500_000]);
});

test('two events at the same moment cannot pass the invoice or the payment together', async () => {
  const f = await fixture(); const inv = await f.invoice(); const insert = /INSERT INTO grow_opportunity_cash_events/;
  const body = { amount_cents: 200_000, on: '2026-12-04', event_key: 'pay-x' };
  await assert.rejects(addPayment(raceWith(f.env, insert, () => f.pay(inv, { amount_cents: 200_000, event_key: 'pay-y' })), 7, USER, f.uid, inv, body, NOW), refused(409, { code: 'over_invoice' }));
  const [paid] = (await f.detail()).cash_events;
  await assert.rejects(addRefund(raceWith(f.env, insert, () => f.refund(paid.uid, { amount_cents: 150_000, event_key: 'ref-y' })), 7, USER, f.uid, paid.uid, { amount_cents: 100_000, on: '2026-12-10', event_key: 'ref-x', reason: 'r' }, NOW), refused(409, { code: 'over_payment' }));
  const same = { amount_cents: 1000, on: '2026-12-05', event_key: 'pay-same' };
  assert.equal((await addPayment(raceWith(f.env, insert, () => f.pay(inv, same)), 7, USER, f.uid, inv, same, NOW)).repeated, true, 'one event delivered twice at once');
  const other = await f.invoice();
  await assert.rejects(voidInvoice(raceWith(f.env, /UPDATE grow_opportunity_invoices/, () => f.pay(other, { event_key: 'pay-z' })), 7, USER, f.uid, other, { reason: 'mistake' }, NOW), refused(409, { code: 'invoice_paid' }));
  const third = await f.invoice();
  await assert.rejects(addPayment(raceWith(f.env, insert, () => voidInvoice(f.env, 7, USER, f.uid, third, { reason: 'mistake' }, NOW)), 7, USER, f.uid, third, { ...body, event_key: 'pay-v' }, NOW), refused(409, {}));
  assert.equal((await f.state()).totals![0].collected_cents, 200_000 - 150_000 + 1000 + 300_000);
});

test('late starts the day after the due date; a disputed deliverable holds its invoice instead, until it is accepted', async () => {
  const f = await fixture(); const d = await f.deliverable();
  await f.invoice({ amount_cents: 500_000, issued_on: '2026-12-08', due_on: '2026-12-15' }); const held = await f.invoice({ amount_cents: 400_000, issued_on: '2026-12-12', due_on: '2026-12-16', deliverable_uid: d });
  const at = async (day: string) => { const s = await f.state(new Date(`${day}T12:00:00Z`)); return [s.state, s.late, s.on_hold, s.totals![0].late_cents, s.totals![0].on_hold_cents]; };
  assert.deepEqual(await at('2026-12-15'), ['open', 0, 0, 0, 0]); assert.deepEqual(await at('2026-12-16'), ['late', 1, 0, 500_000, 0]); assert.deepEqual(await at('2026-12-17'), ['late', 2, 0, 900_000, 0]);
  await f.event(d, 1, 'sent', { on: '2026-12-12' }); await f.event(d, 2, 'disputed', { on: '2026-12-16', reason: 'Two depots are missing' });
  assert.deepEqual(await at('2026-12-17'), ['late', 1, 1, 500_000, 400_000]);
  const inv = (await f.detail()).invoices.find((i: any) => i.uid === held); assert.deepEqual([inv.state, inv.held_since, inv.deliverable_uid], ['on_hold', '2026-12-16', d]);
  await f.event(d, 3, 'recovery', { action: 'a', delivers_user_id: FOUNDER, resend_by: '2026-12-22', support_reason: 's' }); assert.equal((await at('2026-12-17'))[2], 1);
  await f.event(d, 4, 'sent', { on: '2026-12-17' }); await f.event(d, 5, 'accepted', { on: '2026-12-18' });
  assert.deepEqual((await at('2026-12-19')).slice(0, 3), ['late', 2, 0]);
});

test('an invoice says what it is, its number is used once per venture, and it is voided only while unpaid', async () => {
  const f = await fixture();
  for (const [over, field] of [[{ number: '' }, 'number'], [{ what_for: null }, 'what_for'], [{ amount_cents: 0 }, 'amount_cents'], [{ amount_cents: null }, 'amount_cents'], [{ amount_cents: 1.5 }, 'amount_cents'], [{ currency: 'us' }, 'currency'], [{ issued_on: '2026-12-20' }, 'issued_on'], [{ due_on: '' }, 'due_on'], [{ due_on: '2026-12-01' }, 'due_on']] as const) await assert.rejects(f.invoice(over), refused(400, { field }));
  assert.equal(f.count('grow_opportunity_invoices'), 0);
  const inv = await f.invoice({ number: 'INV-1' }); await assert.rejects(f.invoice({ number: 'inv-1' }), refused(409, { code: 'invoice_exists' }));
  const { uid: second } = await addOpportunity(f.env, 7, USER, { name: 'Second' }, NOW);
  await assert.rejects(addInvoice(f.env, 7, USER, second, { number: 'INV-1', what_for: 'x', amount_cents: 1, currency: 'usd', issued_on: '2026-12-02', due_on: '2026-12-02' }, NOW), refused(409, { code: 'invoice_exists' }));
  await assert.rejects(voidInvoice(f.env, 7, USER, f.uid, inv, {}, NOW), refused(400, { field: 'reason' }));
  await voidInvoice(f.env, 7, USER, f.uid, inv, { reason: 'Wrong amount' }, NOW);
  assert.deepEqual([(await f.state()).state, (await f.state()).invoices, (await f.detail()).invoices[0].state, (await f.detail()).invoices[0].void_reason], ['not_invoiced', 0, 'voided', 'Wrong amount']);
  await assert.rejects(f.pay(inv), refused(409, { code: 'invoice_voided' })); await assert.rejects(voidInvoice(f.env, 7, USER, f.uid, inv, { reason: 'x' }, NOW), refused(409, { code: 'invoice_voided' }));
  const paid = await f.invoice(); await f.pay(paid); await assert.rejects(voidInvoice(f.env, 7, USER, f.uid, paid, { reason: 'x' }, NOW), refused(409, { code: 'invoice_paid' }));
});

test('a payment and a refund are checked by name, and the ledger cannot be rewritten', async () => {
  const f = await fixture(); const inv = await f.invoice();
  for (const [over, field] of [[{ amount_cents: 0 }, 'amount_cents'], [{ on: '2026-12-20' }, 'on'], [{ on: 'x' }, 'on'], [{ event_key: '' }, 'event_key'], [{ event_key: 'abc' }, 'event_key']] as const) await assert.rejects(f.pay(inv, over), refused(400, { field }));
  const p = await f.pay(inv);
  for (const [over, field] of [[{ on: '2026-12-03' }, 'on'], [{ reason: ' ' }, 'reason'], [{ amount_cents: -1 }, 'amount_cents']] as const) await assert.rejects(f.refund(p.uid, over), refused(400, { field }));
  const r = await f.refund(p.uid); await assert.rejects(f.refund(r.uid, { event_key: 'ref-2' }), refused(404, {}), 'a refund cannot be refunded');
  for (const set of ['amount_cents = 1', "on_date = '2026-01-01'", "event_key = 'other'", "reason = 'x'", 'invoice_id = 99']) assert.throws(() => f.db.exec(`UPDATE grow_opportunity_cash_events SET recorded_by = NULL, ${set} WHERE kind = 'refund'`), /append_only/, set);
  for (const set of ['amount_cents = 1', "due_on = '2027-01-01'", "number = 'x'", "currency = 'eur'", 'deliverable_id = 1']) assert.throws(() => f.db.exec(`UPDATE grow_opportunity_invoices SET ${set}`), /frozen/, set);
});

test('amounts in two currencies are never added together', async () => {
  const f = await fixture(); await f.pay(await f.invoice()); await f.pay(await f.invoice({ currency: 'EUR', amount_cents: 50_000 }), { amount_cents: 50_000, event_key: 'pay-eur' });
  assert.deepEqual((await f.state()).totals!.map((t) => [t.currency, t.collected_cents]), [['eur', 50_000], ['usd', 300_000]]);
});

test('nothing recorded here reaches a revenue figure or any other table', async () => {
  const f = await fixture(); const tables = (f.db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as any[]).map((t) => t.name);
  const before = new Map(tables.map((t) => [t, f.count(t)]));
  await f.refund((await f.pay(await f.invoice())).uid);
  assert.deepEqual(tables.filter((t) => f.count(t) !== before.get(t)).sort(), ['activity_logs', 'grow_opportunity_cash_events', 'grow_opportunity_invoices']);
});

test('only people who can change the venture record or read collection; a reader is told it is denied, never shown a 0; other records are not found', async () => {
  const f = await fixture(); const inv = await f.invoice(); const p = await f.pay(inv);
  const writes: [string, any][] = [['/invoices', { number: 'N', what_for: 'x', amount_cents: 1, currency: 'usd', issued_on: '2026-12-02', due_on: '2026-12-02' }], [`/invoices/${inv}/void`, { reason: 'x' }], [`/invoices/${inv}/payments`, { amount_cents: 1, on: '2026-12-02', event_key: 'k-111' }], [`/payments/${p.uid}/refunds`, { amount_cents: 1, on: '2026-12-05', event_key: 'k-222', reason: 'x' }]];
  const { uid: theirs } = await addOpportunity(f.env, 8, { id: OTHER } as any, { name: 'Theirs' }, NOW); const { uid: second } = await addOpportunity(f.env, 7, USER, { name: 'Second' }, NOW);
  for (const [path, b] of writes) {
    for (const who of [ADVISOR, OTHER]) assert.equal((await f.call(who, 'POST', `/${f.uid}${path}`, { project: 7, ...b })).status, 403, path);
    assert.equal((await f.call(OTHER, 'POST', `/${f.uid}${path}`, { project: 8, ...b })).status, 404, path);
    if (path !== '/invoices') { assert.equal((await f.call(OTHER, 'POST', `/${theirs}${path}`, { project: 8, ...b })).status, 404, path); assert.equal((await f.call(FOUNDER, 'POST', `/${second}${path}`, { project: 7, ...b })).status, 404, path); }
  }
  const deliverable = await f.deliverable();
  assert.equal((await f.call(FOUNDER, 'POST', `/${second}/invoices`, { project: 7, ...writes[0][1], deliverable_uid: deliverable })).body.field, 'deliverable_uid');
  const seen = (await f.call(ADVISOR, 'GET', `/${f.uid}?project=7`)).body, list = (await f.call(ADVISOR, 'GET', '?project=7')).body;
  assert.deepEqual([seen.opportunity.collection.state, seen.opportunity.collection.totals, seen.invoices, seen.cash_events, list.items[0].collection.state], ['denied', null, null, null, 'denied']);
  assert.doesNotMatch(JSON.stringify([seen, list]), /300000|INV-0030|pay-0001/);
  const mine = (await f.call(FOUNDER, 'GET', `/${f.uid}?project=7`)).body; assert.deepEqual([mine.opportunity.collection.state, mine.invoices.length, mine.cash_events.length], ['paid', 1, 1]);
  assert.equal((await f.call(FOUNDER, 'POST', `/${f.uid}/payments/${p.uid}/refunds`, { project: 7, amount_cents: 1, on: '2026-12-05', event_key: 'k-333', reason: 'x' })).status, 201);
});

test('the list gives each opportunity its own collection, and an invoice limit holds', async () => {
  const f = await fixture(); await f.pay(await f.invoice()); const { uid: second } = await addOpportunity(f.env, 7, USER, { name: 'Orrin' }, NOW);
  const items = (await opportunityList(f.env, 7, { id: 1 } as any, true)).items; assert.deepEqual(items.map((i: any) => [i.name, i.collection.state, i.collection.invoices]), [['Halden', 'paid', 1], ['Orrin', 'not_invoiced', 0]]);
  assert.equal((await opportunityDetail(f.env, 7, { id: 1 } as any, second, true)).invoices!.length, 0);
  for (let i = 1; i < 100; i += 1) await f.invoice({ number: `B${i}` });
  await assert.rejects(f.invoice(), refused(409, { code: 'too_many' }));
});
