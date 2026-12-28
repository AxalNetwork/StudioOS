/** D10640 part 5 (#10640) — sales, delivery, support and finance on one opportunity (COR-20), on the migrated schema and the mounted routes. Synthetic people, customers and amounts. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import router from '../src/routes/grow_opportunities.ts';
import { addOpportunity, recordRenewal, updateOpportunity } from '../src/services/growOpportunities.ts';
import { addDeliverable, addProposal, decideProposal, recordDelivery } from '../src/services/growOpportunityDelivery.ts';
import { addInvoice, addPayment } from '../src/services/growOpportunityCollection.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';

const SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const FOUNDER = 1, COFOUNDER = 2, ADVISOR = 3, OTHER = 6;
const NOW = new Date('2026-12-18T09:40:00Z');
const USER = { id: FOUNDER } as any;
const app = new Hono<any>().route('/api/grow/opportunities', router);
const pristine = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
loadSchema(pristine);
pristine.exec(`PRAGMA foreign_keys = ON;
  INSERT INTO founders (id, name, email) VALUES (10, 'Founder A', 'fa@example.test'), (20, 'Founder B', 'fb@example.test');
  INSERT INTO users (id, email, name, role, founder_id) VALUES (1, 'f@example.test', 'Fay Founder', 'founder', 10), (2, 'c@example.test', 'Cleo Cofounder', 'founder', NULL), (3, 'a@example.test', 'Ada Advisor', 'founder', NULL), (6, 'o@example.test', 'Oli Other', 'founder', 20);
  INSERT INTO projects (id, name, founder_id) VALUES (7, 'Kestrel', 10), (8, 'Heron', 20);
  INSERT INTO project_members (project_id, user_id, role, status) VALUES (7, 2, 'cofounder', 'accepted'), (7, 3, 'advisor', 'accepted');
  SAVEPOINT clean;`);

/** One opportunity with something in every state: two proposals, a disputed deliverable, a part-paid invoice and a renewal. */
async function fixture() {
  pristine.exec('ROLLBACK TO clean');
  const env = { DB: d1Over(pristine), JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any;
  const { uid } = await addOpportunity(env, 7, USER, { name: 'Halden', contact_name: 'Ines Buyer', contact_email: 'ines@halden.test', owner_user_id: FOUNDER, next_action: 'Call the depot', next_action_on: '2026-12-20', buyer_criterion: 'Cut planning time' }, NOW);
  const p1 = await addProposal(env, 7, USER, uid, { after_version: 0, scope: 'First scope', price_cents: 111_100, currency: 'usd', sent_on: '2026-12-01' }, NOW);
  await addProposal(env, 7, USER, uid, { after_version: 1, scope: 'Second scope', price_cents: 222_200, currency: 'usd', sent_on: '2026-12-02' }, NOW);
  const signed = (pristine.prepare('SELECT uid FROM grow_opportunity_proposals WHERE version = 2').get() as any).uid; await decideProposal(env, 7, USER, uid, signed, { state: 'signed', on: '2026-12-03' }, NOW);
  await addProposal(env, 7, USER, uid, { after_version: 2, scope: 'Third scope', price_cents: 333_300, currency: 'usd', sent_on: '2026-12-04' }, NOW);
  const d = (await addDeliverable(env, 7, USER, uid, { title: 'Pilot setup', delivers_user_id: COFOUNDER }, NOW)).uid;
  await recordDelivery(env, 7, USER, uid, d, { revision: 1, kind: 'sent', on: '2026-12-05' }, NOW); await recordDelivery(env, 7, USER, uid, d, { revision: 2, kind: 'disputed', on: '2026-12-06', reason: 'Depots are missing' }, NOW);
  const inv = (await addInvoice(env, 7, USER, uid, { number: 'INV-0030', what_for: 'Deposit', amount_cents: 444_400, currency: 'usd', issued_on: '2026-12-02', due_on: '2026-12-30' }, NOW)).uid;
  const pay = (await addPayment(env, 7, USER, uid, inv, { amount_cents: 55_500, on: '2026-12-04', event_key: 'pay-0001' }, NOW)).uid;
  await recordRenewal(env, 7, USER, uid, { after_seq: 0, decision: 'renew', decided_on: '2026-12-10', term_months: 1, amount_cents: 666_600, currency: 'usd', starts_on: '2026-12-10' }, NOW);
  const call = async (who: number, method: string, path: string, body?: unknown) => {
    const token = await new SignJWT({ user_id: who, role: 'founder' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const res = await app.request(`/api/grow/opportunities${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) }, env);
    return { status: res.status, body: await res.json() as any };
  };
  const grant = (who: number, functions: unknown, by = FOUNDER) => call(by, 'POST', `/${uid}/grants`, { project: 7, user_id: who, functions });
  const read = async (who: number) => (await call(who, 'GET', `/${uid}?project=7`)).body;
  const listed = async (who: number) => (await call(who, 'GET', '?project=7')).body.items.find((i: any) => i.uid === uid);
  return { db: pristine, env, uid, d, inv, pay, p1: p1.uid, call, grant, read, listed };
}
type F = Awaited<ReturnType<typeof fixture>>;
/** One write per state that is refused by its own rules (400, 404 or 409), never by access, when the person may make it. */
const WRITES = (f: F): Record<string, [string, string, object]> => ({
  next_action: ['PATCH', `/${f.uid}`, { revision: 99 }], scope: ['POST', `/${f.uid}/proposals`, {}], decide: ['PATCH', `/${f.uid}/proposals/${f.p1}`, {}], deliverables: ['POST', `/${f.uid}/deliverables`, {}],
  delivery_event: ['POST', `/${f.uid}/deliverables/${f.d}/events`, { kind: 'sent', revision: 99 }], recovery: ['POST', `/${f.uid}/deliverables/${f.d}/events`, { kind: 'recovery', revision: 99 }],
  invoice: ['POST', `/${f.uid}/invoices`, {}], void: ['POST', `/${f.uid}/invoices/${f.inv}/void`, {}], payment: ['POST', `/${f.uid}/invoices/${f.inv}/payments`, {}], refund: ['POST', `/${f.uid}/payments/${f.pay}/refunds`, {}],
  renewal: ['POST', `/${f.uid}/renewals`, {}], review: ['POST', `/${f.uid}/reviews`, {}],
});
const allowed = async (f: F, who: number) => {
  const out: string[] = [];
  for (const [name, [method, path, body]] of Object.entries(WRITES(f))) { const r = await f.call(who, method, path, { project: 7, ...body }); assert.ok([400, 403, 409].includes(r.status), `${name} ${r.status}`); if (r.status !== 403) out.push(name); }
  return out;
};
const EDITS: Record<string, string[]> = {
  sales: ['next_action', 'scope', 'decide', 'renewal', 'review'], delivery: ['deliverables', 'delivery_event', 'recovery', 'review'], support: ['recovery', 'review'], finance: ['invoice', 'void', 'payment', 'refund'],
};

test('each function changes exactly its own states, for a cofounder it limits and for an advisor it lets in', async () => {
  const f = await fixture();
  assert.deepEqual([await allowed(f, COFOUNDER), await allowed(f, ADVISOR)], [Object.keys(WRITES(f)), []], 'before any grant, the venture’s own access');
  for (const who of [COFOUNDER, ADVISOR]) for (const [fn, edits] of Object.entries(EDITS)) {
    assert.equal((await f.grant(who, [fn])).status, 200); assert.deepEqual(await allowed(f, who), edits, `${fn} ${who}`);
  }
  await f.grant(ADVISOR, ['support', 'finance']); assert.deepEqual(await allowed(f, ADVISOR), ['recovery', ...EDITS.finance, 'review']);
  assert.deepEqual((await f.read(ADVISOR)).opportunity.access, { functions: ['support', 'finance'], edits: ['recovery', 'collection', 'review'], can_grant: false });
  assert.deepEqual(await allowed(f, FOUNDER), Object.keys(WRITES(f)));
});

test('sales reads everything but invoices, of which it sees the totals', async () => {
  const f = await fixture(); await f.grant(ADVISOR, ['sales']); const d = await f.read(ADVISOR), o = d.opportunity;
  assert.deepEqual([o.next_action, o.contact.email, o.scope.price_cents, o.collection.totals[0].collected_cents, o.renewal.recurring.amount_cents], ['Call the depot', 'ines@halden.test', 222_200, 55_500, 666_600]);
  assert.deepEqual([d.proposals.map((p: any) => p.price_cents), d.deliverables[0].history.length, d.invoices, d.cash_events, d.renewals[0].amount_cents], [[111_100, 222_200, 333_300], 3, null, null, 666_600]);
});

test('delivery reads the scope and the deliverables: no price, contact, collection or renewal anywhere in what it is sent', async () => {
  const f = await fixture(); await updateOpportunity(f.env, 7, USER, f.uid, { revision: 1, stage: 'lost', lost_reason: 'Budget was cut' }, NOW); await f.grant(COFOUNDER, ['delivery']);
  const d = await f.read(COFOUNDER), item = await f.listed(COFOUNDER), o = d.opportunity;
  assert.deepEqual([d.proposals.map((p: any) => p.scope), d.deliverables[0].history[2].reason, o.buyer_criterion], [['First scope', 'Second scope', 'Third scope'], 'Depots are missing', 'Cut planning time']);
  assert.deepEqual([o.collection.state, o.collection.totals, o.collection.late, o.renewal.state, o.renewal.recurring, o.renewal.due_on, d.invoices, d.cash_events, d.renewals, o.contact, o.lost_reason], ['denied', null, null, 'denied', null, null, null, null, null, null, null]);
  for (const why of [o.collection.reason, o.renewal.reason, o.renewal.recurring_reason, o.scope.price_reason, o.contact_reason, d.proposals[0].price_reason]) assert.equal(why, 'Not part of what you do on this opportunity (delivery).');
  for (const sent of [d, item]) assert.doesNotMatch(JSON.stringify(sent), /111100|222200|333300|444400|55500|666600|INV-0030|pay-0001|ines@|Ines|Budget was cut/);
  assert.deepEqual(Object.keys(d.history[0].changes), ['stage']); assert.equal(o.next_action_reason, 'No next action: lost');
});

test('support reads the scope, its price and the renewal, and no collection or contact', async () => {
  const f = await fixture(); await f.grant(ADVISOR, ['support']); const d = await f.read(ADVISOR), o = d.opportunity;
  assert.deepEqual([o.next_action, o.scope.price_cents, o.renewal.recurring.amount_cents, o.collection.state, d.invoices, o.contact], ['Call the depot', 222_200, 666_600, 'denied', null, null]);
  assert.doesNotMatch(JSON.stringify([d, await f.listed(ADVISOR)]), /444400|55500|INV-0030|ines@/);
});

test('finance reads invoices, the signed price only and whether work was accepted, and no next action or dispute', async () => {
  const f = await fixture(); await f.grant(ADVISOR, ['finance']); const d = await f.read(ADVISOR), item = await f.listed(ADVISOR), o = d.opportunity;
  assert.deepEqual([d.invoices[0].number, d.cash_events[0].event_key, o.collection.totals[0].collected_cents, o.renewal.recurring.amount_cents], ['INV-0030', 'pay-0001', 55_500, 666_600]);
  assert.deepEqual(d.proposals.map((p: any) => [p.version, p.price_cents, p.scope]), [[2, 222_200, null]]); assert.deepEqual([o.scope.price_cents, o.scope.waiting_version], [222_200, null]);
  assert.deepEqual(d.deliverables, [{ uid: f.d, title: 'Pilot setup', state: 'disputed', state_on: '2026-12-06' }]);
  assert.deepEqual([o.next_action, o.next_action_on, o.next_action_reason, o.contact], [null, null, 'Not part of what you do on this opportunity (finance).', null]);
  for (const sent of [d, item]) assert.doesNotMatch(JSON.stringify(sent), /111100|333300|First scope|Third scope|Call the depot|2026-12-20|Depots are missing|ines@/);
  const { uid: open } = await addOpportunity(f.env, 7, USER, { name: 'Unsigned' }, NOW); await addProposal(f.env, 7, USER, open, { after_version: 0, scope: 's', price_cents: 777_700, currency: 'usd', sent_on: '2026-12-01' }, NOW);
  await f.call(FOUNDER, 'POST', `/${open}/grants`, { project: 7, user_id: ADVISOR, functions: ['finance'] });
  const other = (await f.call(ADVISOR, 'GET', `/${open}?project=7`)).body; assert.deepEqual([other.opportunity.scope.state, other.opportunity.scope.price_cents, other.proposals, other.opportunity.missing], ['sent', null, [], ['owner_user_id', 'buyer_criterion']]);
});

test('two functions give what either gives, and a grant holds for its own opportunity only', async () => {
  const f = await fixture(); await f.grant(COFOUNDER, ['delivery', 'finance']); const d = await f.read(COFOUNDER);
  assert.deepEqual([d.opportunity.next_action, d.invoices.length, d.deliverables[0].history.length, d.opportunity.renewal.state], ['Call the depot', 1, 3, 'renewed']);
  const { uid: second } = await addOpportunity(f.env, 7, USER, { name: 'Second', contact_email: 'b@second.test' }, NOW);
  const items = (await f.call(COFOUNDER, 'GET', '?project=7')).body.items;
  assert.deepEqual(items.map((i: any) => [i.name, i.access.functions, i.contact?.email ?? null]), [['Halden', ['delivery', 'finance'], null], ['Second', [], 'b@second.test']]);
  assert.equal((await f.call(COFOUNDER, 'PATCH', `/${second}`, { project: 7, revision: 1, next_action: 'x' })).status, 200);
});

test('only the founder or the opportunity’s owner sets functions, and nobody lifts their own limit', async () => {
  const f = await fixture();
  for (const who of [COFOUNDER, ADVISOR]) assert.equal((await f.grant(who, ['sales'], who)).body.code, 'cannot_grant');
  assert.equal((await f.grant(ADVISOR, ['sales'], OTHER)).status, 403);
  assert.equal((await f.call(OTHER, 'POST', `/${f.uid}/grants`, { project: 8, user_id: OTHER, functions: ['sales'] })).status, 404);
  await f.grant(COFOUNDER, ['sales']);
  for (const owner of [COFOUNDER, null]) { const r = await f.call(COFOUNDER, 'PATCH', `/${f.uid}`, { project: 7, revision: 1, owner_user_id: owner }); assert.deepEqual([r.status, r.body.field], [403, 'owner_user_id']); }
  assert.equal((await f.call(COFOUNDER, 'PATCH', `/${f.uid}`, { project: 7, revision: 1, owner_user_id: FOUNDER, next_action: 'Send the plan' })).status, 200, 'sending the owner back unchanged is not a change');
  await f.call(FOUNDER, 'PATCH', `/${f.uid}`, { project: 7, revision: 2, owner_user_id: COFOUNDER });
  const now = (await f.read(COFOUNDER)); assert.deepEqual([now.opportunity.access.can_grant, now.opportunity.access.functions, now.invoices.length], [true, [], 1]);
  assert.equal((await f.grant(ADVISOR, ['support'], COFOUNDER)).status, 200);
  await f.call(FOUNDER, 'PATCH', `/${f.uid}`, { project: 7, revision: 3, owner_user_id: ADVISOR }); const adv = await f.read(ADVISOR);
  assert.deepEqual([adv.opportunity.access.can_grant, adv.opportunity.access.functions], [false, ['support']], 'an owner who can only read the venture stays limited');
});

test('setting functions replaces them, keeps the ended ones on record, and checks who and what', async () => {
  const f = await fixture(); await f.grant(ADVISOR, ['sales', 'finance']); await f.grant(ADVISOR, ['finance', 'support', 'support']);
  const rows = () => (f.db.prepare('SELECT function, granted_by, ended_by, ended_at IS NOT NULL AS ended FROM grow_opportunity_grants ORDER BY id').all() as any[]).map((r) => [r.function, r.granted_by, r.ended_by, r.ended]);
  assert.deepEqual(rows(), [['sales', 1, 1, 1], ['finance', 1, null, 0], ['support', 1, null, 0]]);
  assert.deepEqual((await f.read(FOUNDER)).grants, [{ user_id: ADVISOR, name: 'Ada Advisor', functions: ['support', 'finance'] }]); assert.equal((await f.read(ADVISOR)).grants, null);
  for (const [who, fns, field] of [[ADVISOR, ['owner'], 'functions'], [ADVISOR, 'sales', 'functions'], [OTHER, ['sales'], 'user_id'], [null, ['sales'], 'user_id'], [FOUNDER, ['sales'], 'user_id']] as const) { const r = await f.grant(who as number, fns); assert.deepEqual([r.status, r.body.field], [400, field]); }
  f.db.exec("UPDATE project_members SET status = 'removed' WHERE user_id = 3");
  assert.equal((await f.call(ADVISOR, 'GET', `/${f.uid}?project=7`)).status, 403, 'a function does not keep someone in the venture');
  assert.equal((await f.call(ADVISOR, 'POST', `/${f.uid}/invoices`, { project: 7 })).status, 403);
  assert.equal((await f.grant(ADVISOR, [])).status, 200); assert.deepEqual((await f.read(FOUNDER)).grants, []);
});

test('ending every function gives back the venture’s own access', async () => {
  const f = await fixture(); await f.grant(ADVISOR, ['finance']); await f.grant(ADVISOR, []); const d = await f.read(ADVISOR);
  assert.deepEqual([d.opportunity.collection.state, d.invoices, d.opportunity.next_action, d.opportunity.scope.price_cents, await allowed(f, ADVISOR)], ['denied', null, 'Call the depot', null, []]);
  assert.match(d.opportunity.collection.reason, /only to people who can change/);
});

test('an import does not change an opportunity on which the person does not do sales', async () => {
  const f = await fixture(); const { uid } = await addOpportunity(f.env, 7, USER, { name: 'Orrin' }, NOW);
  const give = (functions: string[]) => f.call(FOUNDER, 'POST', `/${uid}/grants`, { project: 7, user_id: COFOUNDER, functions });
  const send = async () => (await f.call(COFOUNDER, 'POST', '/import', { project: 7, rows: [{ name: 'Orrin', next_action: 'Imported' }, { name: 'New one' }] })).body.rows.map((r: any) => r.outcome);
  await give(['delivery']); assert.deepEqual(await send(), ['refused', 'created']); assert.equal((await f.call(FOUNDER, 'GET', `/${uid}?project=7`)).body.opportunity.next_action, null);
  await give(['delivery', 'sales']); assert.deepEqual(await send(), ['merged', 'unchanged']);
  await give(['delivery']); await f.call(FOUNDER, 'PATCH', `/${uid}`, { project: 7, revision: 2, owner_user_id: COFOUNDER }); assert.deepEqual(await send(), ['unchanged', 'unchanged'], 'its owner is not limited');
  await f.grant(ADVISOR, ['sales']); assert.equal((await f.call(ADVISOR, 'POST', '/import', { project: 7, rows: [{ name: 'X' }] })).status, 403, 'a function on one opportunity does not add others');
  assert.equal((await f.call(ADVISOR, 'POST', '', { project: 7, name: 'X' })).status, 403);
});

test('the founder of another venture is limited here like any member, and each person’s functions are their own', async () => {
  const f = await fixture(); f.db.exec("INSERT INTO project_members (project_id, user_id, role, status) VALUES (7, 6, 'cofounder', 'accepted')");
  assert.equal((await f.grant(OTHER, ['support'])).status, 200); await f.grant(ADVISOR, ['finance']);
  const a = (await f.read(OTHER)).opportunity.access; assert.deepEqual(a, { functions: ['support'], edits: ['recovery', 'review'], can_grant: false });
  assert.equal((await f.grant(OTHER, [], OTHER)).body.code, 'cannot_grant');
  assert.deepEqual((await f.read(FOUNDER)).grants.map((g: any) => [g.user_id, g.functions]), [[ADVISOR, ['finance']], [OTHER, ['support']]]);
});

test('the list names who may own an opportunity only to people who can choose one, and never an email', async () => {
  const f = await fixture(); f.db.exec("UPDATE users SET name = 'cleo@example.test' WHERE id = 2");
  assert.deepEqual((await f.call(FOUNDER, 'GET', '?project=7')).body.members, [{ user_id: 3, name: 'Ada Advisor' }, { user_id: 1, name: 'Fay Founder' }, { user_id: 2, name: null }]);
  const seen = (await f.call(ADVISOR, 'GET', '?project=7')).body; assert.equal(seen.can_write, false); assert.equal(seen.members, null);
});

test('the detail names the members only to someone who can choose an owner or who delivers', async () => {
  const f = await fixture(); const names = async (who: number) => (await f.read(who)).members?.map((m: any) => m.name) ?? null;
  const all = ['Ada Advisor', 'Cleo Cofounder', 'Fay Founder'];
  assert.deepEqual(await names(FOUNDER), all); assert.equal(await names(ADVISOR), null);
  for (const [fn, want] of [['sales', all], ['delivery', all], ['support', all], ['finance', null]] as const) { await f.grant(ADVISOR, [fn]); assert.deepEqual(await names(ADVISOR), want, fn); }
  assert.deepEqual((await f.read(FOUNDER)).members, [{ user_id: 3, name: 'Ada Advisor', founder: false }, { user_id: 2, name: 'Cleo Cofounder', founder: false }, { user_id: 1, name: 'Fay Founder', founder: true }], 'the founder is marked, because nobody can limit them');
});
