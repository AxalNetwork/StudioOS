/** D10640 part 4 (#10640) — renewal decisions and the recurring revenue read from them, on the migrated schema and the mounted routes. Synthetic people, customers and amounts. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import router from '../src/routes/grow_opportunities.ts';
import { addOpportunity, opportunityDetail, recordRenewal, updateOpportunity } from '../src/services/growOpportunities.ts';
import { addProposal, decideProposal } from '../src/services/growOpportunityDelivery.ts';
import { addInvoice, addPayment } from '../src/services/growOpportunityCollection.ts';
import { addMonths, renewalStates } from '../src/services/growOpportunityRenewals.ts';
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

const RENEW = { decision: 'renew', decided_on: '2026-12-01', term_months: 12, amount_cents: 800_000, currency: 'USD', starts_on: '2026-12-01' };
async function fixture({ signed = true } = {}) {
  pristine.exec('ROLLBACK TO clean');
  const env = { DB: d1Over(pristine), JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any;
  const { uid } = await addOpportunity(env, 7, USER, { name: 'Pell' }, NOW);
  const id = (pristine.prepare('SELECT id FROM grow_opportunities WHERE uid = ?').get(uid) as any).id;
  if (signed) { const p = await addProposal(env, 7, USER, uid, { after_version: 0, scope: 's', price_cents: 900_000, currency: 'usd', sent_on: '2026-09-01' }, NOW); await decideProposal(env, 7, USER, uid, p.uid, { state: 'signed', on: '2026-09-02' }, NOW); }
  const call = async (who: number, method: string, path: string, body?: unknown) => {
    const token = await new SignJWT({ user_id: who, role: 'founder' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const res = await app.request(`/api/grow/opportunities${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) }, env);
    return { status: res.status, body: await res.json() as any };
  };
  const decide = (after_seq: number, over: Record<string, unknown> = {}) => recordRenewal(env, 7, USER, uid, { after_seq, ...RENEW, ...over }, NOW);
  const state = async (day = '2026-12-18', canWrite = true) => (await renewalStates(env, [id], canWrite, new Date(`${day}T12:00:00Z`))).get(id)!;
  const detail = () => opportunityDetail(env, 7, { id: 1 } as any, uid, true) as Promise<any>;
  return { db: pristine, env, uid, id, call, decide, state, detail, count: (t: string) => (pristine.prepare(`SELECT COUNT(*) AS n FROM "${t}"`).get() as any).n };
}
const refused = (status: number, over: Record<string, unknown>) => (e: any) => { assert.equal(e.status, status, e.sentence ?? e.message); for (const [k, v] of Object.entries(over)) assert.equal(k === 'code' ? e.extra?.code : e[k], v, k); return true; };

test('a signed proposal and a paid invoice do not renew anyone: recurring revenue is zero until a renewal is recorded', async () => {
  const f = await fixture();
  const inv = await addInvoice(f.env, 7, USER, f.uid, { number: 'INV-1', what_for: 'x', amount_cents: 900_000, currency: 'usd', issued_on: '2026-09-03', due_on: '2026-09-10' }, NOW);
  await addPayment(f.env, 7, USER, f.uid, inv.uid, { amount_cents: 900_000, on: '2026-09-05', event_key: 'pay-1' }, NOW);
  assert.deepEqual(await f.state(), { state: 'not_recorded', on: null, due_on: null, reason: null, seq: 0, recurring: null, recurring_reason: 'No renewal covers today' });
  await f.decide(0);
  assert.deepEqual(await f.state(), { state: 'renewed', on: '2026-12-01', due_on: '2027-12-01', reason: null, seq: 1, recurring_reason: null,
    recurring: { currency: 'usd', amount_cents: 800_000, term_months: 12, monthly_cents: 66_667, starts_on: '2026-12-01', ends_on: '2027-12-01' } });
});

test('recurring revenue covers the term and nothing outside it, and the decision is due again when it ends', async () => {
  const f = await fixture(); await f.decide(0, { starts_on: '2027-01-01', term_months: 3, amount_cents: 300 });
  const at = async (day: string) => { const s = await f.state(day); return [s.state, s.recurring?.monthly_cents ?? 0]; };
  assert.deepEqual([await at('2026-12-31'), await at('2027-01-01'), await at('2027-03-31'), await at('2027-04-01')], [['renewed', 0], ['renewed', 100], ['renewed', 100], ['due', 0]]);
  await assert.rejects(f.decide(1, { starts_on: '2027-03-31' }), refused(400, { field: 'starts_on' }));
  await f.decide(1, { starts_on: '2027-04-01', term_months: 1, amount_cents: 500 });
  assert.deepEqual([await at('2027-03-31'), await at('2027-04-01')], [['renewed', 100], ['renewed', 500]], 'the running term is not replaced by the next one');
});

test('a month ends on the last day it has', () => {
  assert.deepEqual([addMonths('2027-01-31', 1), addMonths('2027-12-15', 1), addMonths('2028-02-29', 12), addMonths('2027-10-31', 4), addMonths('2027-03-31', 1)], ['2027-02-28', '2028-01-15', '2029-02-28', '2028-02-29', '2027-04-30']);
});

test('not renewing needs a reason and loses the customer in the same write; the reason and the decision both stay', async () => {
  const f = await fixture(); await f.decide(0);
  await assert.rejects(f.decide(1, { decision: 'not_renewing', reason: ' ' }), refused(400, { field: 'reason' }));
  await f.decide(1, { decision: 'not_renewing', decided_on: '2026-12-15', reason: 'Pilot did not cover every depot', note: 'May return' });
  const d = await f.detail();
  assert.deepEqual([d.opportunity.stage, d.opportunity.lost_reason, d.opportunity.lost_on, d.opportunity.renewal.state, d.opportunity.renewal.reason, d.opportunity.renewal.due_on], ['lost', 'Pilot did not cover every depot', '2026-12-15', 'not_renewing', 'Pilot did not cover every depot', null]);
  assert.equal((await f.state()).recurring!.amount_cents, 800_000, 'a term already sold runs to its end');
  assert.deepEqual(d.history[0].changes.stage, { from: 'lead', to: 'lost' });
  assert.deepEqual(d.renewals.map((r: any) => [r.seq, r.decision, r.reason, r.note, r.by]), [[1, 'renew', null, null, 'Fay Founder'], [2, 'not_renewing', 'Pilot did not cover every depot', 'May return', 'Fay Founder']]);
  await assert.rejects(f.decide(2), refused(409, { code: 'opportunity_lost' }));
  await updateOpportunity(f.env, 7, USER, f.uid, { revision: 2, stage: 'lead' }, NOW);
  await f.decide(2, { decided_on: '2026-12-18', starts_on: '2027-12-01' }); assert.equal((await f.detail()).renewals.length, 3);
});

test('deciding later sets a new date and comes due on it', async () => {
  const f = await fixture();
  for (const next of [null, 'x', '2026-12-10']) await assert.rejects(f.decide(0, { decision: 'later', decided_on: '2026-12-10', next_decision_on: next }), refused(400, { field: 'next_decision_on' }));
  await f.decide(0, { decision: 'later', decided_on: '2026-12-10', next_decision_on: '2027-01-15' });
  assert.deepEqual([(await f.state()).state, (await f.state()).due_on, (await f.state('2027-01-14')).state, (await f.state('2027-01-15')).state], ['later', '2027-01-15', 'later', 'due']);
  assert.equal((await f.detail()).opportunity.stage, 'lead');
});

test('a renewal says its term, amount and start, and needs something signed', async () => {
  const none = await fixture({ signed: false }); await addProposal(none.env, 7, USER, none.uid, { after_version: 0, scope: 's', price_cents: 1, currency: 'usd', sent_on: '2026-09-01' }, NOW); // sent, not signed
  assert.equal((await none.state()).state, 'not_due');
  await assert.rejects(none.decide(0), refused(409, { code: 'nothing_signed' })); await none.decide(0, { decision: 'later', next_decision_on: '2027-01-01' });
  const f = await fixture();
  for (const [over, field] of [[{ term_months: null }, 'term_months'], [{ term_months: 0 }, 'term_months'], [{ term_months: 1.5 }, 'term_months'], [{ term_months: 121 }, 'term_months'], [{ amount_cents: null }, 'amount_cents'], [{ amount_cents: 0 }, 'amount_cents'], [{ currency: '' }, 'currency'], [{ starts_on: '' }, 'starts_on'], [{ decided_on: '2026-12-20' }, 'decided_on'], [{ decision: 'maybe' }, 'decision'], [{ note: 'x'.repeat(1001) }, 'note']] as const) await assert.rejects(f.decide(0, over), refused(400, { field }));
  assert.equal(f.count('grow_opportunity_renewals'), 0);
  await f.decide(0); await assert.rejects(f.decide(1, { decided_on: '2026-11-30', starts_on: '2028-01-01' }), refused(400, { field: 'decided_on' }));
});

test('a decision made from an older history is refused whole, even when two are recorded together', async () => {
  const f = await fixture(); await f.decide(0);
  for (const seq of [0, undefined, 2]) await assert.rejects(f.decide(seq as number, { starts_on: '2027-12-01' }), refused(409, { code: 'renewal_changed' }));
  let done = false; const real = f.env.DB; const env = { ...f.env, DB: { prepare: (s: string) => real.prepare(s), batch: async (b: any) => { if (!done) { done = true; await f.decide(1, { decision: 'later', next_decision_on: '2027-06-01' }); } return real.batch(b); } } } as any;
  await assert.rejects(recordRenewal(env, 7, USER, f.uid, { after_seq: 1, decision: 'not_renewing', decided_on: '2026-12-15', reason: 'gone' }, NOW), refused(409, { code: 'renewal_changed' }));
  const d = await f.detail(); assert.deepEqual([d.opportunity.stage, d.opportunity.revision, d.renewals.map((r: any) => r.decision)], ['lead', 1, ['renew', 'later']], 'the customer was not lost by the refused one');
  for (const set of ["reason = 'x'", 'amount_cents = 1', "ends_on = '2030-01-01'", "decision = 'later'", "decided_on = '2026-01-01'", 'seq = 9']) assert.throws(() => f.db.exec(`UPDATE grow_opportunity_renewals SET recorded_by = NULL, ${set} WHERE seq = 1`), /append_only/, set);
});

test('only people who can change the venture decide; an advisor reads the decision without the amounts; other opportunities are not found', async () => {
  const f = await fixture(); const post = (who: number, uid: string, project: number, after_seq = 0) => f.call(who, 'POST', `/${uid}/renewals`, { project, after_seq, ...RENEW });
  for (const who of [ADVISOR, OTHER]) assert.equal((await post(who, f.uid, 7)).status, 403);
  assert.equal((await post(OTHER, f.uid, 8)).status, 404); assert.equal((await post(FOUNDER, f.uid, 7)).status, 201);
  await addOpportunity(f.env, 7, USER, { name: 'Second' }, NOW);
  const list = (await f.call(ADVISOR, 'GET', '?project=7')).body, seen = (await f.call(ADVISOR, 'GET', `/${f.uid}?project=7`)).body;
  assert.deepEqual(list.items.map((i: any) => [i.name, i.renewal.state, i.renewal.recurring]), [['Pell', 'renewed', null], ['Second', 'not_due', null]]);
  assert.deepEqual([seen.renewals[0].amount_cents, seen.renewals[0].currency, seen.renewals[0].ends_on], [null, null, '2027-12-01']); assert.match(seen.opportunity.renewal.recurring_reason, /only to people who can change/);
  assert.doesNotMatch(JSON.stringify([list, seen]), /800000|66667/);
});

test('no other table takes a figure from a renewal', async () => {
  const f = await fixture(); const tables = (f.db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as any[]).map((t) => t.name);
  const before = new Map(tables.map((t) => [t, f.count(t)])); await f.decide(0);
  assert.deepEqual(tables.filter((t) => f.count(t) !== before.get(t)).sort(), ['activity_logs', 'grow_opportunity_renewals']);
});
