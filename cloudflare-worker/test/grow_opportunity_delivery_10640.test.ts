/** D10640 part 2 (#10640) — proposal versions, deliverables, a disputed acceptance and its recovery, on the migrated schema and the mounted routes. Synthetic people, customers and prices. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import router from '../src/routes/grow_opportunities.ts';
import { addOpportunity } from '../src/services/growOpportunities.ts';
import { addDeliverable, addProposal, decideProposal, recordDelivery } from '../src/services/growOpportunityDelivery.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';

const SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const FOUNDER = 1, SAM = 2, ADVISOR = 3, OTHER = 6;
const NOW = new Date('2026-12-18T09:40:00Z');
const USER = { id: FOUNDER } as any;
const app = new Hono<any>().route('/api/grow/opportunities', router);
const pristine = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
loadSchema(pristine);
pristine.exec(`PRAGMA foreign_keys = ON;
  INSERT INTO founders (id, name, email) VALUES (10, 'Founder A', 'fa@example.test'), (20, 'Founder B', 'fb@example.test');
  INSERT INTO users (id, email, name, role, founder_id) VALUES (1, 'f@example.test', 'Fay Founder', 'founder', 10), (2, 's@example.test', 'Sam Delivers', 'founder', NULL),
    (3, 'a@example.test', 'Ada Advisor', 'founder', NULL), (6, 'o@example.test', 'Oli Other', 'founder', 20);
  INSERT INTO projects (id, name, founder_id) VALUES (7, 'Kestrel', 10), (8, 'Heron', 20);
  INSERT INTO project_members (project_id, user_id, role, status) VALUES (7, 2, 'cofounder', 'accepted'), (7, 3, 'advisor', 'accepted');
  SAVEPOINT clean;`);

async function fixture() {
  pristine.exec('ROLLBACK TO clean');
  const env = { DB: d1Over(pristine), JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any;
  const { uid } = await addOpportunity(env, 7, USER, { name: 'Halden' }, NOW);
  const call = async (who: number, method: string, path: string, body?: unknown) => {
    const token = await new SignJWT({ user_id: who, role: 'founder' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const res = await app.request(`/api/grow/opportunities${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) }, env);
    return { status: res.status, body: await res.json() as any };
  };
  const count = (table: string) => (pristine.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as any).n;
  const propose = (after: number, over = {}) => addProposal(env, 7, USER, uid, { after_version: after, scope: 'Three deliverables', price_cents: 1_800_000, currency: 'USD', sent_on: '2026-11-25', ...over }, NOW);
  const decide = (p: string, state: string, on: string) => decideProposal(env, 7, USER, uid, p, { state, on }, NOW);
  const deliver = (over = {}) => addDeliverable(env, 7, USER, uid, { title: 'Pilot setup', delivers_user_id: SAM, due_on: '2026-12-12', ...over }, NOW);
  const event = (d: string, revision: number, kind: string, over = {}) => recordDelivery(env, 7, USER, uid, d, { revision, kind, ...over }, NOW);
  const read = async (who = FOUNDER) => (await call(who, 'GET', `/${uid}?project=7`)).body;
  const signed = async () => decide((await propose(0)).uid, 'signed', '2026-12-02');
  return { db: pristine, env, uid, call, count, propose, decide, deliver, event, read, signed };
}
const refused = (status: number, over: Record<string, unknown>) => (e: any) => { assert.equal(e.status, status, e.sentence ?? e.message); for (const [k, v] of Object.entries(over)) assert.equal(k === 'code' ? e.extra?.code : e[k], v, k); return true; };
const RECOVERY = { action: 'Add the two depots', delivers_user_id: SAM, resend_by: '2026-12-22', support_reason: 'Setup missed part of the scope' };

test('a revised proposal replaces an unsigned one at once, and a signed one only when the new one is signed', async () => {
  const f = await fixture();
  const v1 = await f.propose(0), v2 = await f.propose(1, { sent_on: '2026-12-01', price_cents: 1_500_000 });
  let d = await f.read();
  assert.deepEqual(d.proposals.map((p: any) => [p.version, p.state, p.closed_on]), [[1, 'superseded', '2026-12-01'], [2, 'sent', null]]);
  assert.deepEqual([d.opportunity.scope.state, d.opportunity.scope.version], ['sent', 2]);
  await assert.rejects(f.decide(v1.uid, 'signed', '2026-12-02'), refused(409, { code: 'proposal_settled' }));
  await f.decide(v2.uid, 'signed', '2026-12-02');
  const v3 = await f.propose(2, { sent_on: '2026-12-10' });
  d = await f.read();
  assert.deepEqual([d.opportunity.scope.state, d.opportunity.scope.version, d.opportunity.scope.waiting_version, d.opportunity.scope.on, d.opportunity.scope.price_cents], ['signed', 2, 3, '2026-12-02', 1_500_000]);
  await f.decide(v3.uid, 'signed', '2026-12-11');
  d = await f.read();
  assert.deepEqual(d.proposals.map((p: any) => p.state), ['superseded', 'superseded', 'signed']); assert.deepEqual([d.opportunity.scope.version, d.opportunity.scope.waiting_version], [3, null]);
  const v4 = await f.propose(3, { sent_on: '2026-12-12' }); await f.decide(v4.uid, 'withdrawn', '2026-12-13');
  assert.deepEqual([(await f.read()).opportunity.scope.version, (await f.read()).opportunity.scope.waiting_version], [3, null], 'a withdrawn revision leaves the signed one standing');
});

test('a signed proposal is scope and nothing else: no figure for cash or recurring revenue comes from it', async () => {
  const f = await fixture(); const tables = (f.db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as any[]).map((t) => t.name);
  const before = new Map(tables.map((t) => [t, f.count(`"${t}"`)]));
  await f.signed();
  assert.deepEqual(tables.filter((t) => f.count(`"${t}"`) !== before.get(t)).sort(), ['activity_logs', 'grow_opportunity_proposals'], 'no other table took a row');
  const o = (await f.read()).opportunity;
  assert.deepEqual([o.collection.state, o.collection.totals], ['not_invoiced', []], 'collection has nothing to add up');
  assert.deepEqual(o.deliverables, { state: 'not_started', total: 0, sent: 0, accepted: 0, disputed: 0, on: null });
});

test('what a version said is frozen, and each field and date is checked by name', async () => {
  const f = await fixture();
  for (const [over, field] of [[{ scope: ' ' }, 'scope'], [{ scope: 'x'.repeat(1001) }, 'scope'], [{ price_cents: null }, 'price_cents'], [{ price_cents: -1 }, 'price_cents'], [{ price_cents: 1.5 }, 'price_cents'], [{ currency: '' }, 'currency'], [{ sent_on: '2026-02-30' }, 'sent_on'], [{ sent_on: '2026-12-20' }, 'sent_on']] as const) await assert.rejects(f.propose(0, over), refused(400, { field }));
  assert.equal(f.count('grow_opportunity_proposals'), 0);
  const p = await f.propose(0, { price_cents: 0 });
  await assert.rejects(f.propose(1, { sent_on: '2026-11-24' }), refused(400, { field: 'sent_on' }));
  await assert.rejects(f.decide(p.uid, 'signed', '2026-11-24'), refused(400, { field: 'on' }));
  await assert.rejects(f.decide(p.uid, 'superseded', '2026-11-26'), refused(400, { field: 'state' }));
  for (const set of ['price_cents = 1', "scope = 'x'", "sent_on = '2026-01-01'", "currency = 'eur'", 'version = 9']) assert.throws(() => f.db.exec(`UPDATE grow_opportunity_proposals SET ${set}`), /frozen/, set);
});

test('two people cannot record the same version, or settle one proposal twice', async () => {
  const f = await fixture(); await f.propose(0);
  await assert.rejects(f.propose(0), refused(409, { code: 'proposal_changed' }));
  const raceWith = (other: () => Promise<unknown>) => { let done = false; const real = f.env.DB; return { ...f.env, DB: { prepare: (s: string) => real.prepare(s), batch: async (b: any) => { if (!done) { done = true; await other(); } return real.batch(b); } } } as any; };
  await assert.rejects(addProposal(raceWith(() => f.propose(1)), 7, USER, f.uid, { after_version: 1, scope: 's', price_cents: 1, currency: 'usd', sent_on: '2026-11-26' }, NOW), refused(409, { code: 'proposal_changed' }));
  assert.equal(f.count('grow_opportunity_proposals'), 2);
  const [, v2] = (await f.read()).proposals; await f.decide(v2.uid, 'signed', '2026-12-02');
  const v3 = await f.propose(2, { sent_on: '2026-12-03' });
  await assert.rejects(decideProposal(raceWith(() => f.decide(v3.uid, 'withdrawn', '2026-12-04')), 7, USER, f.uid, v3.uid, { state: 'signed', on: '2026-12-05' }, NOW), refused(409, { code: 'proposal_changed' }));
  assert.deepEqual((await f.read()).proposals.map((p: any) => p.state), ['superseded', 'signed', 'withdrawn'], 'the signed one still stands');
});

test('a deliverable comes from a signed proposal and says who delivers it', async () => {
  const f = await fixture(); await f.propose(0);
  await assert.rejects(f.deliver(), refused(409, { code: 'nothing_signed' }));
  await f.decide((await f.read()).proposals[0].uid, 'signed', '2026-12-02');
  await assert.rejects(f.deliver({ title: '' }), refused(400, { field: 'title' })); await assert.rejects(f.deliver({ delivers_user_id: OTHER }), refused(400, { field: 'delivers_user_id' }));
  await f.deliver(); const d = (await f.read()).deliverables[0];
  assert.deepEqual([d.title, d.from_version, d.delivers, d.due_on, d.state, d.state_on], ['Pilot setup', 1, { user_id: SAM, name: 'Sam Delivers' }, '2026-12-12', 'not_sent', null]);
  for (let i = 1; i < 50; i += 1) await f.deliver({ title: `D${i}` });
  await assert.rejects(f.deliver(), refused(409, { code: 'too_many' })); assert.equal(f.count('grow_opportunity_delivery_events'), 50);
});

test('partial delivery, a disputed acceptance and its recovery: only the buyer\'s answer after a re-send settles it', async () => {
  const f = await fixture(); await f.signed();
  const a = await f.deliver({ title: 'Audit' }), b = await f.deliver(), c = await f.deliver({ title: 'Readout' });
  assert.equal((await f.read()).opportunity.deliverables.state, 'not_sent');
  await assert.rejects(f.event(b.uid, 1, 'accepted', { on: '2026-12-08' }), refused(409, { code: 'not_yet' })); await assert.rejects(f.event(b.uid, 1, 'recovery', RECOVERY), refused(409, { code: 'not_yet' }));
  await f.event(a.uid, 1, 'sent', { on: '2026-12-05' }); await f.event(a.uid, 2, 'accepted', { on: '2026-12-08' });
  assert.deepEqual((await f.read()).opportunity.deliverables, { state: 'in_progress', total: 3, sent: 1, accepted: 1, disputed: 0, on: '2026-12-08' });
  await f.event(b.uid, 1, 'sent', { on: '2026-12-12' });
  await assert.rejects(f.event(b.uid, 2, 'sent', { on: '2026-12-13' }), refused(409, { code: 'not_yet' }));
  await assert.rejects(f.event(b.uid, 2, 'disputed', { on: '2026-12-16' }), refused(400, { field: 'reason' })); await assert.rejects(f.event(b.uid, 2, 'disputed', { on: '2026-12-11', reason: 'x' }), refused(400, { field: 'on' }));
  await f.event(b.uid, 2, 'disputed', { on: '2026-12-16', reason: 'Two depots are missing' });
  assert.deepEqual((await f.read()).opportunity.deliverables, { state: 'disputed', total: 3, sent: 2, accepted: 1, disputed: 1, on: '2026-12-16' });
  await assert.rejects(f.event(b.uid, 3, 'accepted', { on: '2026-12-17' }), refused(409, { code: 'not_yet' })); await assert.rejects(f.event(b.uid, 3, 'sent', { on: '2026-12-17' }), refused(409, { code: 'not_yet' }));
  for (const field of ['action', 'delivers_user_id', 'resend_by', 'support_reason']) await assert.rejects(f.event(b.uid, 3, 'recovery', { ...RECOVERY, [field]: null }), refused(400, { field }));
  await f.event(b.uid, 3, 'recovery', RECOVERY);
  let d = (await f.read()).deliverables[1];
  assert.deepEqual([d.state, d.recovery_recorded, d.due_on], ['disputed', true, '2026-12-22'], 'a plan is not an acceptance');
  await assert.rejects(f.event(b.uid, 4, 'accepted', { on: '2026-12-17' }), refused(409, { code: 'not_yet' }));
  await f.event(b.uid, 4, 'sent', { on: '2026-12-17' }); await f.event(b.uid, 5, 'accepted', { on: '2026-12-18' });
  d = (await f.read()).deliverables[1];
  assert.deepEqual(d.history.map((h: any) => [h.kind, h.on, h.reason]), [['added', null, null], ['sent', '2026-12-12', null], ['disputed', '2026-12-16', 'Two depots are missing'], ['recovery', null, 'Setup missed part of the scope'], ['sent', '2026-12-17', null], ['accepted', '2026-12-18', null]]);
  assert.equal(d.history[2].by, 'Fay Founder');
  for (const kind of ['changed', 'disputed', 'sent']) await assert.rejects(f.event(b.uid, 6, kind, { on: '2026-12-18', reason: 'x', title: 'y' }), refused(409, { code: 'not_yet' }));
  await f.event(c.uid, 1, 'sent', { on: '2026-12-18' }); await f.event(c.uid, 2, 'accepted', { on: '2026-12-18' });
  assert.equal((await f.read()).opportunity.deliverables.state, 'accepted');
});

test('who delivers and the due date can change; a title cannot once sent, and a second dispute needs a second plan', async () => {
  const f = await fixture(); await f.signed(); const { uid } = await f.deliver();
  await f.event(uid, 1, 'changed', { title: 'Pilot setup, five depots', delivers_user_id: FOUNDER, due_on: null });
  assert.equal((await f.event(uid, 2, 'changed', { due_on: null })).revision, 2, 'nothing changed, so no revision');
  await f.event(uid, 2, 'sent', { on: '2026-12-10' });
  await assert.rejects(f.event(uid, 3, 'changed', { title: 'Other' }), refused(409, { code: 'not_yet' })); await f.event(uid, 3, 'changed', { title: 'Pilot setup, five depots', delivers_user_id: SAM });
  await f.event(uid, 4, 'disputed', { on: '2026-12-11', reason: 'a' }); await f.event(uid, 5, 'recovery', RECOVERY); await f.event(uid, 6, 'sent', { on: '2026-12-12' }); await f.event(uid, 7, 'disputed', { on: '2026-12-13', reason: 'b' });
  await assert.rejects(f.event(uid, 8, 'sent', { on: '2026-12-14' }), refused(409, { code: 'not_yet' }));
  const d = (await f.read()).deliverables[0]; assert.deepEqual([d.title, d.delivers.user_id, d.history[1].details], ['Pilot setup, five depots', SAM, { title: 'Pilot setup, five depots', delivers_user_id: FOUNDER, due_on: null }]);
});

test('a stale or simultaneous answer is refused, and the delivery history cannot be rewritten', async () => {
  const f = await fixture(); await f.signed(); const { uid } = await f.deliver(); await f.event(uid, 1, 'sent', { on: '2026-12-10' });
  await assert.rejects(f.event(uid, 1, 'changed', { due_on: '2026-12-30' }), refused(409, { code: 'deliverable_changed' })); await assert.rejects(f.event(uid, undefined as any, 'accepted', { on: '2026-12-11' }), refused(400, { field: 'revision' }));
  let done = false; const real = f.env.DB; const env = { ...f.env, DB: { prepare: (s: string) => real.prepare(s), batch: async (b: any) => { if (!done) { done = true; await f.event(uid, 2, 'disputed', { on: '2026-12-11', reason: 'no' }); } return real.batch(b); } } } as any;
  await assert.rejects(recordDelivery(env, 7, USER, f.uid, uid, { revision: 2, kind: 'accepted', on: '2026-12-11' }, NOW), refused(409, { code: 'deliverable_changed' }));
  const d = (await f.read()).deliverables[0]; assert.deepEqual([d.state, d.history.length], ['disputed', 3]);
  for (const set of ["reason = 'x'", "on_date = '2026-01-01'", "kind = 'added'", "details_json = '[]'", 'revision = 9', "at = 'x'"]) assert.throws(() => f.db.exec(`UPDATE grow_opportunity_delivery_events SET by_user_id = NULL, ${set} WHERE revision = 3`), /append_only/, set);
  assert.throws(() => f.db.exec("UPDATE grow_opportunity_deliverables SET state = 'accepted', recovery = 1"), /CHECK/);
});

test('only people who can change the venture record any of it; an advisor reads the states without a price; another opportunity\'s records are not found', async () => {
  const f = await fixture(); await f.signed(); const { uid } = await f.deliver(); const proposal = (await f.read()).proposals[0].uid;
  const writes: [string, string, any][] = [['POST', '/proposals', { after_version: 1, scope: 's', price_cents: 1, currency: 'usd', sent_on: '2026-12-03' }], ['PATCH', `/proposals/${proposal}`, { state: 'withdrawn', on: '2026-12-03' }],
    ['POST', '/deliverables', { title: 'x' }], ['POST', `/deliverables/${uid}/events`, { revision: 1, kind: 'sent', on: '2026-12-03' }]];
  for (const [m, path, b] of writes) for (const who of [ADVISOR, OTHER]) assert.equal((await f.call(who, m, `/${f.uid}${path}`, { project: 7, ...b })).status, 403, `${m} ${path}`);
  const { uid: theirs } = await addOpportunity(f.env, 8, { id: OTHER } as any, { name: 'Theirs' }, NOW); const { uid: second } = await addOpportunity(f.env, 7, USER, { name: 'Second' }, NOW);
  for (const [m, path, b] of writes) {
    assert.equal((await f.call(OTHER, m, `/${f.uid}${path}`, { project: 8, ...b })).status, 404, `another venture: ${m} ${path}`);
    if (/\w{20}/.test(path)) { assert.equal((await f.call(OTHER, m, `/${theirs}${path}`, { project: 8, ...b })).status, 404, path); assert.equal((await f.call(FOUNDER, m, `/${second}${path}`, { project: 7, ...b })).status, 404, path); }
  }
  const seen = await f.read(ADVISOR); const list = (await f.call(ADVISOR, 'GET', '?project=7')).body;
  assert.deepEqual([seen.opportunity.scope.state, seen.opportunity.scope.price_cents, seen.proposals[0].price_cents], ['signed', null, null]); assert.match(seen.proposals[0].price_reason, /only to people who can change/);
  assert.doesNotMatch(JSON.stringify([seen, list]), /1800000/);
  assert.equal((await f.call(FOUNDER, 'POST', `/${f.uid}/deliverables`, { project: 7, title: 'Second one' })).status, 201);
});

test('the list carries each opportunity\'s own states', async () => {
  const f = await fixture(); await f.signed(); await f.deliver(); const { uid } = await addOpportunity(f.env, 7, USER, { name: 'Orrin' }, NOW);
  const p = await addProposal(f.env, 7, USER, uid, { after_version: 0, scope: 's', price_cents: 5, currency: 'eur', sent_on: '2026-12-01' }, NOW); await decideProposal(f.env, 7, USER, uid, p.uid, { state: 'withdrawn', on: '2026-12-02' }, NOW);
  await addOpportunity(f.env, 7, USER, { name: 'Pell' }, NOW);
  const items = (await f.call(FOUNDER, 'GET', '?project=7')).body.items;
  assert.deepEqual(items.map((i: any) => [i.name, i.scope.state, i.scope.on, i.scope.currency, i.deliverables.state, i.deliverables.total]), [['Halden', 'signed', '2026-12-02', 'usd', 'not_sent', 1], ['Orrin', 'withdrawn', '2026-12-02', 'eur', 'not_started', 0], ['Pell', 'none', null, null, 'not_started', 0]]);
});
