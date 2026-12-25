/** D10640 part 10 (#10640) — an operating partner's opportunities, the hand-off to Delivery and a client's dispute, on the migrated schema and the mounted routes. Synthetic firms, clients and prices. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import router, { mount } from '../src/routes/partner_opportunities.ts';
import partnerPipeline from '../src/routes/partner_pipeline.ts';
import partnerDelivery from '../src/routes/partner_delivery.ts';
import needs from '../src/routes/needs.ts';
import { answerDispute, handOff, partnerOpportunityList, PAGE, recordDispute, saveOpportunity } from '../src/services/partnerOpportunities.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';

const SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const PRIYA = 1, TOMAS = 2, GONE = 3, THEIRS = 4, FOUNDER = 5;
const LARCH = 101, OSTRANDER = 102, QUILLON = 103, FERRO = 104, LOST = 105;
const NOW = new Date('2026-12-18T09:40:00Z');
const FIRM = { partnerId: 1, companyId: null }; const USER = { id: PRIYA, email: 'p@example.test' } as any;
const app = new Hono<any>().route(mount.path, router).route('/api/partner/pipeline', partnerPipeline).route('/api/partner/delivery', partnerDelivery).route('/api/needs', needs);
const pristine = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
loadSchema(pristine);
pristine.exec(`PRAGMA foreign_keys = ON;
  INSERT INTO partners (id, uid, name, email) VALUES (1, 'p1', 'Kestrel Partners', 'k@example.test'), (2, 'p2', 'Heron Partners', 'h@example.test');
  INSERT INTO founders (id, name, email) VALUES (10, 'Larchmont', 'l@example.test'), (11, 'Ostrander', 'os@example.test'), (12, 'Quillon', 'q@example.test');
  INSERT INTO users (id, email, name, role, partner_id, founder_id, is_active) VALUES (1, 'p@example.test', 'Priya N', 'partner', 1, NULL, 1), (2, 't@example.test', 'Tomas R', 'partner', 1, NULL, 1),
    (3, 'g@example.test', 'Gone', 'partner', 1, NULL, 0), (4, 'x@example.test', 'Xan', 'partner', 2, NULL, 1), (5, 'f@example.test', 'Fay', 'founder', NULL, 10, 1);
  INSERT INTO projects (id, name, founder_id) VALUES (7, 'Larch', 10);
  INSERT INTO founder_needs (id, uid, project_id, founder_id, category, title, description, status) VALUES
    (101, 'n1', 7, 10, 'gtm', 'Go-to-market sprint', 'Pilots', 'filled'), (102, 'n2', 7, 11, 'ops', 'Sales ops reset', 'Forecast', 'filled'),
    (103, 'n3', 7, 12, 'hr', 'Hiring plan', 'A sales lead', 'open'), (104, 'n4', 7, 12, 'gtm', 'Pricing review', 'Prices', 'open'), (105, 'n5', 7, 12, 'gtm', 'Lost one', 'Gone', 'filled');
  INSERT INTO quotes (id, uid, need_id, partner_id, price, deliverables, status, decided_at, created_at) VALUES
    (1, 'q1', 101, 1, 12000, 'Market map, pilot playbook', 'accepted', '2026-12-15T10:00:00Z', '2026-12-05T10:00:00Z'), (2, 'q2', 102, 1, 9000.5, 'Audit', 'accepted', '2026-11-03T10:00:00Z', '2026-11-01T10:00:00Z'),
    (4, 'q4', 104, 1, 5000, 'Prices', 'submitted', NULL, '2026-12-16T10:00:00Z'), (5, 'q5', 105, 1, 5000, 'x', 'rejected', '2026-12-10T10:00:00Z', '2026-12-01T10:00:00Z'), (6, 'q6', 103, 2, 7777, 'secret', 'submitted', NULL, '2026-12-16T10:00:00Z');
  INSERT INTO quote_versions (quote_id, version, change_summary, price_cents, created_at) VALUES (1, 2, 'Workshop removed', 1200000, '2026-12-14T10:00:00Z');
  INSERT INTO engagements (id, uid, need_id, quote_id, partner_id, founder_id, project_id, price, status) VALUES (901, 'e1', 101, 1, 1, 10, 7, 12000, 'accepted'), (902, 'e2', 102, 2, 1, 11, 7, 9000.5, 'in_progress');
  INSERT INTO engagement_deliverables (id, uid, engagement_id, title, version, sent_at, signed_off_at) VALUES (21, 'd1', 902, 'Pipeline audit', 'v1', '2026-11-20', '2026-11-25'), (22, 'd2', 902, 'Forecast model', 'v2', '2026-12-12', NULL), (23, 'd3', 902, 'Rep playbook', 'v1', NULL, NULL);
  SAVEPOINT clean;`);

function fixture() {
  pristine.exec('ROLLBACK TO clean');
  const env = { DB: d1Over(pristine), JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any;
  const call = async (who: number, method: string, path: string, body?: unknown, base = mount.path, role = who === FOUNDER ? 'founder' : 'partner', headers = {}) => {
    const token = await new SignJWT({ user_id: who, role }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const res = await app.request(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }, env);
    return { status: res.status, body: await res.json() as any };
  };
  const list = (now = NOW, firm: any = FIRM) => partnerOpportunityList(env, firm, {}, now);
  const row = async (need: number, now = NOW) => (await list(now)).items.find((o) => o.need_id === need)!;
  const save = (need: number, over = {}, now = NOW) => saveOpportunity(env, FIRM, USER, need, { revision: 0, owner_user_id: PRIYA, buyer_criterion: 'Ten pilots by March', next_action: 'Hand off', next_action_on: '2026-12-18', ...over }, now);
  const hand = (over = {}, need = LARCH) => handOff(env, FIRM, USER, need, { revision: 1, delivers_user_id: TOMAS, starts_on: '2027-01-04', items: [{ title: 'Market map', due_on: '2027-01-08' }, { title: 'Pilot playbook' }], ...over }, NOW);
  const dispute = (id = 22, over = {}) => recordDispute(env, FIRM, USER, id, { reason: 'The Q1 numbers are missing', on: '2026-12-17', ...over }, NOW);
  const answer = (id: number, uid: string, over = {}) => answerDispute(env, FIRM, USER, id, uid, { answer: 'Added the Q1 numbers', on: '2026-12-18', ...over }, NOW);
  const sql = (q: string) => pristine.exec(q);
  const get = (q: string) => pristine.prepare(q).get() as any;
  return { env, call, list, row, save, hand, dispute, answer, sql, get };
}
const refused = (status: number, over: Record<string, unknown> = {}) => (e: any) => {
  assert.equal(e.status, status, e.sentence ?? e.message);
  for (const [k, v] of Object.entries(over)) assert.equal(k === 'code' ? e.extra?.code : e[k], v);
  return true;
};

test('the list holds this firm’s live opportunities, each with five states dated by the record that owns them', async () => {
  const f = fixture();
  assert.deepEqual((await f.list()).items.map((o) => o.need_id), [FERRO, OSTRANDER, LARCH], 'a lost bid is on Proposals, and an untracked lead is on Leads');
  const l = await f.row(LARCH), o = await f.row(OSTRANDER), p = await f.row(FERRO);
  assert.deepEqual(l.scope, { state: 'signed', version: 2, on: '2026-12-15', price_cents: 1_200_000 });
  assert.deepEqual([l.client, l.title, l.deliverables.state, l.collection.state, l.collection.collected_cents, l.renewal.state], ['Larchmont', 'Go-to-market sprint', 'not_handed_off', 'not_invoiced', 0, 'none'], 'a signature adds no cash and renews nothing');
  assert.deepEqual([o.scope.price_cents, o.scope.version], [900_050, 1]);
  assert.deepEqual(o.deliverables, { state: 'sent', total: 3, sent: 2, signed_off: 1, disputed: 0, on: '2026-12-12' });
  assert.deepEqual([p.scope.state, p.scope.on, p.deliverables.state, p.owner, p.qualified_on, p.revision], ['sent', '2026-12-16', 'not_started', null, null, 0]);
  assert.deepEqual((await f.list()).people, [{ user_id: PRIYA, name: 'Priya N' }, { user_id: TOMAS, name: 'Tomas R' }], 'only the firm’s active people, by name');
  f.sql("UPDATE users SET name = 't@example.test' WHERE id = 2");
  assert.deepEqual((await f.list()).people[1], { user_id: TOMAS, name: null }, 'an address is not a name');
});

test('an open lead becomes one opportunity when someone takes it, and never two', async () => {
  const f = fixture();
  const d = await f.save(QUILLON, { next_action_on: '2026-12-21' });
  assert.deepEqual([d.opportunity.need_id, d.opportunity.owner, d.opportunity.qualified_on, d.opportunity.scope.state], [QUILLON, { user_id: PRIYA, name: 'Priya N' }, '2026-12-18', 'none']);
  await assert.rejects(f.save(QUILLON), refused(409, { code: 'opportunity_changed' }), 'a repeat makes no second row');
  assert.throws(() => f.sql(`INSERT INTO partner_opportunities (uid, partner_id, need_id) VALUES ('again', 1, ${QUILLON})`), /UNIQUE/);
  assert.equal((await f.list()).items.filter((o) => o.need_id === QUILLON).length, 1);
  assert.doesNotMatch(JSON.stringify(await f.list()), /7777|secret/, 'another firm’s bid on the same need is not this firm’s to read');
  f.sql(`INSERT INTO partner_lead_passes (partner_id, need_id, reason) VALUES (1, ${QUILLON}, 'timing')`);
  assert.equal(await f.row(QUILLON), undefined, 'a passed lead leaves the list');
  await assert.rejects(f.save(QUILLON, { revision: 1 }), refused(409, { code: 'opportunity_closed' }));
  f.sql(`DELETE FROM partner_lead_passes; UPDATE founder_needs SET status = 'closed' WHERE id = ${QUILLON}; UPDATE quotes SET status = 'withdrawn' WHERE need_id = ${FERRO};`);
  assert.deepEqual((await f.list()).items.map((o) => o.need_id), [OSTRANDER, LARCH], 'so does a need the client closed, and a withdrawn proposal');
  const closed = async (need: number) => (await f.call(PRIYA, 'GET', `/${need}`)).body.closed;
  assert.deepEqual([await closed(QUILLON), await closed(FERRO)], ['The client closed this need.', 'This proposal was withdrawn. Its record is on Proposals.']);
});

test('a client who deletes a need takes nothing from the firm’s record of signed work', async () => {
  const f = fixture();
  await f.save(LARCH); await f.hand();
  f.sql(`INSERT INTO engagement_invoices (uid, engagement_id, invoice_number, status, total_cents, currency, issued_at, due_at) VALUES ('i1', 901, 'K-1', 'issued', 1200000, 'usd', '2026-12-16', '2027-01-15')`);
  const before = (await f.call(PRIYA, 'GET', `/${LARCH}`)).body, kept = f.get(`SELECT * FROM partner_opportunities WHERE need_id = ${LARCH}`);
  await f.save(QUILLON);
  f.sql(`UPDATE founder_needs SET founder_id = 10 WHERE id IN (${QUILLON}, ${FERRO})`);
  for (const need of [LARCH, QUILLON, FERRO]) assert.equal((await f.call(FOUNDER, 'DELETE', `/${need}`, undefined, '/api/needs')).status, 200);

  assert.deepEqual(f.get(`SELECT * FROM partner_opportunities WHERE need_id = ${LARCH}`), kept);
  const after = await f.call(PRIYA, 'GET', `/${LARCH}`);
  assert.equal(after.status, 200);
  assert.deepEqual(after.body.opportunity, { ...before.opportunity, title: 'A need the client deleted' }, 'the owner, the hand-off, the client and the unpaid invoice are all still there');
  assert.deepEqual([after.body.opportunity.collection.state, after.body.opportunity.collection.total_cents, after.body.deliverables.length, after.body.closed], ['invoiced', 1_200_000, 2, null]);
  assert.equal((await saveOpportunity(f.env, FIRM, USER, LARCH, { revision: 2, next_action: 'Chase the invoice' }, NOW)).opportunity.next_action, 'Chase the invoice');
  assert.deepEqual((await f.list()).items.map((o) => o.need_id).sort(), [LARCH, OSTRANDER], 'nothing was signed on the other two, so nothing is left to work');
  for (const need of [QUILLON, FERRO]) assert.equal((await f.call(PRIYA, 'GET', `/${need}`)).body.closed, 'The client deleted this need.');
  await assert.rejects(f.save(FERRO), refused(409, { code: 'opportunity_closed' }));
  assert.equal((await f.call(THEIRS, 'GET', `/${LARCH}`)).status, 404, 'another firm still reads nothing of it');
  assert.equal((await f.call(PRIYA, 'GET', '/99999')).status, 404, 'a need that never was is no opportunity');
});

test('a need in review still takes proposals, so its lead stays workable', async () => {
  const f = fixture();
  await f.save(QUILLON);
  f.sql(`UPDATE founder_needs SET status = 'in_review' WHERE id = ${QUILLON}`);
  assert.equal((await f.row(QUILLON)).need_open, true);
  const d = (await f.save(QUILLON, { revision: 1, next_action: 'Send the proposal' }));
  assert.deepEqual([d.closed, d.opportunity.next_action], [null, 'Send the proposal']);
  const g = fixture();
  g.sql(`UPDATE founder_needs SET status = 'in_review' WHERE id = ${QUILLON}`);
  assert.equal((await g.save(QUILLON)).opportunity.revision, 1, 'and it can be taken while in review');
});

test('it is qualified only while the owner, criterion, next action and date are all there, and keeps its first day', async () => {
  const f = fixture();
  assert.equal((await f.save(FERRO, { buyer_criterion: ' ' }).catch((e) => e.field)), 'buyer_criterion');
  let o = (await f.save(FERRO, { buyer_criterion: null })).opportunity;
  assert.deepEqual([o.qualified_on, o.next_action, o.revision], [null, 'Hand off', 1]);
  o = (await saveOpportunity(f.env, FIRM, USER, FERRO, { revision: 1, buyer_criterion: 'A price list by May' }, NOW)).opportunity;
  assert.deepEqual([o.qualified_on, o.owner?.user_id, o.next_action, o.next_action_on, o.revision], ['2026-12-18', PRIYA, 'Hand off', '2026-12-18', 2], 'a field left out keeps its value');
  o = (await saveOpportunity(f.env, FIRM, USER, FERRO, { revision: 2, next_action: 'Call' }, new Date('2026-12-20T09:00:00Z'))).opportunity;
  assert.equal(o.qualified_on, '2026-12-18');
  await assert.rejects(f.save(FERRO, { revision: 2 }), refused(409, { code: 'opportunity_changed', field: 'revision' }));
  const g = fixture(); await g.save(FERRO);
  const both = await Promise.allSettled([g.save(FERRO, { revision: 1, next_action: 'One' }), g.save(FERRO, { revision: 1, next_action: 'Two' })]);
  assert.deepEqual([both.map((x) => x.status).sort(), (await g.row(FERRO)).revision], [['fulfilled', 'rejected'], 2], 'two saves at once keep one');
  await saveOpportunity(f.env, FIRM, USER, FERRO, { revision: 2 }, NOW).catch(() => null);
  f.sql('ROLLBACK TO clean'); await f.save(FERRO); await f.save(FERRO, { revision: 1 }); await f.save(FERRO, { revision: 2 });
  await assert.rejects(f.save(FERRO, { revision: undefined }), refused(400, { field: 'revision' }));
  for (const who of [GONE, THEIRS, FOUNDER, 'x', 0]) await assert.rejects(f.save(FERRO, { revision: 3, owner_user_id: who }), refused(400, { field: 'owner_user_id' }));
  for (const [over, field] of [[{ next_action_on: '2026-02-30' }, 'next_action_on'], [{ next_action: 'x'.repeat(301) }, 'next_action'], [{ buyer_criterion: 'x'.repeat(501) }, 'buyer_criterion']] as const) {
    await assert.rejects(f.save(FERRO, { revision: 3, ...over }), refused(400, { field }));
  }
  assert.equal((await f.save(FERRO, { revision: 3, owner_user_id: null })).opportunity.qualified_on, null);
  f.sql('UPDATE partner_opportunities SET owner_user_id = 3');
  assert.equal((await f.save(FERRO, { revision: 4, owner_user_id: GONE })).opportunity.owner?.user_id, GONE, 'an owner who left stays until someone changes it');
});

test('the soonest next action comes first, and one with no date comes last', async () => {
  const f = fixture();
  await f.save(LARCH, { next_action_on: '2026-12-22' }); await f.save(OSTRANDER, { next_action_on: '2026-12-19' }); await f.save(QUILLON, { next_action_on: null });
  assert.deepEqual((await f.list()).items.map((o) => o.need_id), [OSTRANDER, LARCH, FERRO, QUILLON]);
});

test('a list longer than a page says so, and the next page carries on', async () => {
  const f = fixture();
  f.sql(`WITH RECURSIVE i(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM i WHERE n < ${PAGE}) INSERT INTO founder_needs (id, uid, project_id, founder_id, category, title, description, status) SELECT 1000 + n, 'x' || n, 7, 12, 'c', 'Need ' || n, 'd', 'open' FROM i;
    INSERT INTO partner_opportunities (uid, partner_id, need_id) SELECT 'o' || id, 1, id FROM founder_needs WHERE id > 1000;`);
  const first = (await f.call(PRIYA, 'GET', '')).body, rest = (await f.call(PRIYA, 'GET', `?offset=${first.next_offset}`)).body;
  assert.deepEqual([first.items.length, first.next_offset, rest.items.length, rest.next_offset], [PAGE, PAGE, 3, null]);
  assert.equal(new Set([...first.items, ...rest.items].map((o: any) => o.need_id)).size, PAGE + 3);
  f.sql(`DELETE FROM partner_opportunities WHERE need_id IN (1001, 1002, 1003)`);
  assert.deepEqual([(await f.list()).items.length, (await f.list()).next_offset], [PAGE, null], 'a page that is exactly full is the last one');
  for (const bad of ['-1', 'x', '1.5']) assert.deepEqual([(await f.call(PRIYA, 'GET', `?offset=${bad}`)).status], [400]);
});

test('the signed scope is handed to Delivery once: every deliverable, unsent, with who delivers it', async () => {
  const f = fixture();
  await f.save(LARCH);
  const r = await f.hand();
  assert.equal(r.added, 2);
  assert.deepEqual(r.deliverables.map((d) => [d.title, d.version, d.due_on, d.delivers, d.state, d.need_id, d.opportunity_uid]), [
    ['Market map', 'v1', '2027-01-08', { user_id: TOMAS, name: 'Tomas R' }, 'not_sent', LARCH, r.opportunity.uid], ['Pilot playbook', 'v1', null, { user_id: TOMAS, name: 'Tomas R' }, 'not_sent', LARCH, r.opportunity.uid]]);
  assert.deepEqual([r.opportunity.handed_off, r.opportunity.deliverables.state, r.opportunity.revision, r.opportunity.collection.collected_cents], [{ on: '2026-12-18', by: 'Priya N', starts_on: '2027-01-04' }, 'not_sent', 2, 0]);
  assert.deepEqual([f.get('SELECT COUNT(*) AS n FROM notifications').n, f.get("SELECT COUNT(*) AS n FROM activity_logs WHERE action = 'partner_opportunity_handed_off'").n], [0, 1], 'nobody is messaged');
  await assert.rejects(f.hand({ revision: 2, items: [{ title: 'More' }] }), refused(409, { code: 'handed_off' }));
  const log = (await f.call(PRIYA, 'GET', '/deliverables', undefined, '/api/partner/delivery')).body;
  assert.deepEqual(log.items.filter((d: any) => d.engagement_id === 901).map((d: any) => [d.title, d.sent_at]).sort(), [['Market map', null], ['Pilot playbook', null]], 'Delivery reads the same rows');
});

test('a hand-off waits for a signature, a qualified record and an engagement still in work, and says which', async () => {
  const f = fixture();
  await assert.rejects(f.hand({ revision: 0 }), refused(409, { code: 'not_qualified' }));
  await f.save(LARCH); await f.save(FERRO);
  await assert.rejects(f.hand({}, FERRO), refused(409, { code: 'nothing_signed' }));
  const detail = async (need: number) => (await f.call(PRIYA, 'GET', `/${need}`)).body;
  assert.match((await detail(FERRO)).handoff, /not signed a proposal yet/);
  assert.equal((await detail(LARCH)).handoff, null);
  await assert.rejects(f.hand({ revision: 9 }), refused(409, { code: 'opportunity_changed' }));
  for (const [over, field] of [[{ delivers_user_id: GONE }, 'delivers_user_id'], [{ delivers_user_id: null }, 'delivers_user_id'], [{ items: [] }, 'items'], [{ items: 'x' }, 'items'], [{ items: Array.from({ length: 51 }, (_, i) => ({ title: `T${i}` })) }, 'items'],
    [{ items: [{ title: 'A' }, null] }, 'items.1.title'], [{ items: [{ title: 'A', due_on: 'soon' }] }, 'items.0.due_on'], [{ starts_on: 'soon' }, 'starts_on']] as const) await assert.rejects(f.hand(over), refused(400, { field }));
  await assert.rejects(f.hand({ items: [{ title: 'A' }, { title: ' a ' }] }), refused(409, { code: 'deliverable_exists', field: 'items.1.title' }));
  assert.equal(f.get('SELECT COUNT(*) AS n FROM engagement_deliverables WHERE engagement_id = 901').n, 0, 'a refused hand-off adds nothing');
  await f.save(OSTRANDER);
  await assert.rejects(f.hand({ items: [{ title: 'pipeline AUDIT' }] }, OSTRANDER), refused(409, { code: 'deliverable_exists' }));
  for (const s of ['delivered', 'reviewed', 'invoiced', 'cancelled']) { f.sql(`UPDATE engagements SET status = '${s}' WHERE id = 901`); await assert.rejects(f.hand(), refused(409, { code: 'engagement_closed' })); }
});

test('two hand-offs at once make one set of deliverables', async () => {
  const f = fixture();
  await f.save(LARCH);
  const both = await Promise.allSettled([f.hand(), f.hand()]);
  assert.deepEqual(both.map((x) => x.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(f.get('SELECT COUNT(*) AS n FROM engagement_deliverables WHERE engagement_id = 901').n, 2);
  // An engagement cancelled between the read and the write takes nothing either.
  const g = fixture(); await g.save(LARCH);
  const batch = g.env.DB.batch.bind(g.env.DB); g.env.DB.batch = (s: any) => { g.sql("UPDATE engagements SET status = 'cancelled' WHERE id = 901"); return batch(s); };
  await assert.rejects(g.hand(), refused(409, { code: 'opportunity_changed' }));
  assert.equal(g.get('SELECT COUNT(*) AS n FROM engagement_deliverables WHERE engagement_id = 901').n, 0);
});

test('a client’s dispute holds the invoice, keeps its words, and an answer never makes it accepted', async () => {
  const f = fixture();
  f.sql("INSERT INTO engagement_invoices (uid, invoice_number, engagement_id, total_cents, issued_at, due_at) VALUES ('i1', 'AX-1', 902, 900050, '2026-12-01T00:00:00Z', '2026-12-10')");
  assert.deepEqual([(await f.row(OSTRANDER)).collection.state, (await f.row(OSTRANDER)).collection.due_on], ['late', '2026-12-10']);
  const d = await f.dispute();
  assert.deepEqual([d.state, d.disputes[0].reason, d.disputes[0].on, d.disputes[0].version, d.disputes[0].recorded_by], ['disputed', 'The Q1 numbers are missing', '2026-12-17', 'v2', 'Priya N']);
  let o = await f.row(OSTRANDER);
  assert.deepEqual([o.deliverables.state, o.deliverables.disputed, o.deliverables.on, o.collection.state, o.collection.on, o.collection.collected_cents], ['disputed', 1, '2026-12-17', 'on_hold', '2026-12-17', 0]);
  await assert.rejects(f.dispute(), refused(409, { code: 'dispute_open' }));
  assert.deepEqual((await f.call(PRIYA, 'GET', '/deliverables?ids=21,22,23')).body.items.map((x: any) => [x.deliverable_id, x.state, x.disputes.length]), [[21, 'signed_off', 0], [22, 'disputed', 1], [23, 'not_sent', 0]]);
  for (const c of ["reason = 'nothing'", "disputed_on = '2026-12-01'", 'deliverable_id = 21', "deliverable_version = 'v9'", "recorded_at = 'x'"]) assert.throws(() => f.sql(`UPDATE engagement_deliverable_disputes SET ${c}`), /deliverable_dispute_kept/, c);
  const a = await f.answer(22, d.disputes[0].uid);
  assert.deepEqual([a.state, a.signed_off_on, a.disputes[0].answer, a.disputes[0].answered_on, a.disputes[0].answered_by], ['sent', null, 'Added the Q1 numbers', '2026-12-18', 'Priya N']);
  o = await f.row(OSTRANDER);
  assert.deepEqual([o.deliverables.state, o.deliverables.signed_off, o.collection.state], ['sent', 1, 'late'], 'the hold ends with the answer, and nothing was accepted');
  await assert.rejects(f.answer(22, d.disputes[0].uid), refused(409, { code: 'dispute_answered' }));
  await assert.rejects(f.dispute(22, { on: '2026-12-17' }), refused(400, { field: 'on' }), 'a second dispute follows the answer to the first');
  assert.equal((await f.dispute(22, { on: '2026-12-18', reason: 'Still wrong' })).disputes.length, 2);
  for (const q of ["UPDATE engagement_deliverable_disputes SET reason = 'nothing'", "UPDATE engagement_deliverable_disputes SET answer = 'x' WHERE answered_on IS NOT NULL", 'DELETE FROM engagement_deliverable_disputes']) assert.throws(() => f.sql(q), /deliverable_dispute_kept/);
});

test('only something sent and not signed off can be disputed, on a day that fits', async () => {
  const f = fixture();
  await assert.rejects(f.dispute(23), refused(409, { code: 'not_sent' })); await assert.rejects(f.dispute(21), refused(409, { code: 'signed_off' }));
  for (const [over, field] of [[{ on: '2026-12-11' }, 'on'], [{ on: '2026-12-25' }, 'on'], [{ on: 'x' }, 'on'], [{ reason: '' }, 'reason'], [{ reason: 'x'.repeat(1001) }, 'reason']] as const) await assert.rejects(f.dispute(22, over), refused(400, { field }));
  const d = await f.dispute(22, { on: '2026-12-13' });
  f.sql('SAVEPOINT open; UPDATE engagement_deliverables SET signed_off_at = \'2026-12-14\' WHERE id = 22');
  assert.deepEqual([(await f.row(OSTRANDER)).deliverables.disputed, (await f.call(PRIYA, 'GET', '/deliverables?ids=22')).body.items[0].state], [0, 'signed_off'], 'a sign-off by the client settles it');
  f.sql('ROLLBACK TO open');
  await f.answer(22, d.disputes[0].uid, { on: '2026-12-14' });
  await assert.rejects(f.dispute(22, { on: '2026-12-13' }), (e: any) => /the last answer/.test(e.sentence));
  f.sql("UPDATE engagement_deliverables SET sent_at = '2026-12-16' WHERE id = 22");
  await assert.rejects(f.dispute(22, { on: '2026-12-15' }), (e: any) => /it was sent/.test(e.sentence), 'sent again since, so the new date counts');
  f.sql('ROLLBACK TO clean');
  // The client signs it off between the firm's read and its write.
  const prepare = f.env.DB.prepare; f.env.DB.prepare = (q: string) => { if (/^INSERT INTO engagement_deliverable_disputes/.test(q)) f.sql("UPDATE engagement_deliverables SET signed_off_at = '2026-12-18' WHERE id = 22"); return prepare.call(f.env.DB, q); };
  await assert.rejects(f.dispute(), refused(409, { code: 'deliverable_changed' }));
  f.env.DB.prepare = prepare; f.sql('ROLLBACK TO clean');
  const e = await f.dispute();
  for (const [over, field] of [[{ on: '2026-12-16' }, 'on'], [{ answer: ' ' }, 'answer']] as const) await assert.rejects(f.answer(22, e.disputes[0].uid, over), refused(400, { field }));
  await assert.rejects(f.answer(22, 'nope'), refused(404)); await assert.rejects(f.answer(23, e.disputes[0].uid), refused(404));
});

test('collection and renewal are read from the invoice and the retainer, each on its own date', async () => {
  const f = fixture();
  f.sql("INSERT INTO engagement_invoices (uid, invoice_number, engagement_id, total_cents, issued_at, due_at) VALUES ('i1', 'AX-1', 902, 900050, '2026-12-01T00:00:00Z', '2026-12-18')");
  assert.deepEqual((await f.row(OSTRANDER)).collection, { state: 'invoiced', on: '2026-12-01', invoice_number: 'AX-1', total_cents: 900050, currency: 'USD', due_on: '2026-12-18', collected_cents: 0 }, 'due today is not late');
  f.sql("UPDATE engagement_invoices SET status = 'paid', paid_at = '2026-12-17T08:00:00Z'");
  await f.dispute();
  const paid = (await f.row(OSTRANDER));
  assert.deepEqual([paid.collection.state, paid.collection.on, paid.collection.collected_cents, paid.renewal], ['paid', '2026-12-17', 900050, { state: 'none', on: null }], 'a paid invoice is not on hold, and payment renews nothing');
  f.sql("UPDATE engagement_invoices SET status = 'void', updated_at = '2026-12-18T08:00:00Z'");
  assert.deepEqual([(await f.row(OSTRANDER)).collection.state, (await f.row(OSTRANDER)).collection.collected_cents, (await f.row(OSTRANDER)).collection.on], ['void', 0, '2026-12-18']);
  f.sql("UPDATE engagements SET invoiced_at = '2026-01-02' WHERE id = 901");
  assert.deepEqual([(await f.row(LARCH)).collection.state, (await f.row(LARCH)).collection.collected_cents], ['not_recorded', null], 'an old invoice with no document is not a zero');
  f.sql("INSERT INTO partner_retainers (uid, engagement_id, amount_cents) VALUES ('r1', 902, 100000)");
  const renewal = async () => (await f.row(OSTRANDER)).renewal;
  assert.deepEqual(await renewal(), { state: 'no_date', on: null });
  for (const [on, state] of [['2026-12-18', 'renews'], ['2026-12-17', 'date_passed']]) { f.sql(`UPDATE partner_retainers SET renews_at = '${on}'`); assert.deepEqual(await renewal(), { state, on }); }
  f.sql("UPDATE partner_retainers SET ended_at = '2026-12-01T00:00:00Z'");
  assert.deepEqual(await renewal(), { state: 'ended', on: '2026-12-01' });
});

test('another firm, a founder and a signed-out caller read and change nothing', async () => {
  const f = fixture();
  await f.save(LARCH); await f.save(QUILLON); const d = await f.dispute();
  assert.deepEqual((await f.call(THEIRS, 'GET', '')).body.items.map((o: any) => o.need_id), [QUILLON], 'their own bid only');
  assert.doesNotMatch(JSON.stringify((await f.call(THEIRS, 'GET', `/${QUILLON}`)).body), /Priya|Ten pilots/, 'an open need shows them none of this firm’s record');
  const writes = [['PUT', `/${LARCH}`, { revision: 1, next_action: 'x' }], ['POST', `/${LARCH}/handoff`, { revision: 1 }], ['POST', '/deliverables/22/disputes', { reason: 'x', on: '2026-12-17' }], ['POST', `/deliverables/22/disputes/${d.disputes[0].uid}/answer`, { answer: 'x', on: '2026-12-18' }]] as const;
  assert.equal((await f.call(THEIRS, 'GET', `/${LARCH}`)).status, 404);
  assert.deepEqual((await f.call(THEIRS, 'GET', '/deliverables?ids=21,22')).body, { items: [] });
  for (const [m, p, b] of writes) { assert.equal((await f.call(THEIRS, m, p, b)).status, 404, p); assert.equal((await f.call(FOUNDER, m, p, b)).status, 403, p); }
  for (const p of ['', `/${LARCH}`, '/deliverables?ids=22']) { assert.equal((await f.call(FOUNDER, 'GET', p)).status, 403); assert.equal((await app.request(mount.path + p, {}, f.env)).status, 401); }
  for (const p of ['/0', '/1x', '/999', '/1.01e2']) assert.equal((await f.call(PRIYA, 'GET', p)).status, 404);
  for (const q of ['', '0', 'x', Array.from({ length: 301 }, (_, i) => i + 1).join(',')]) assert.equal((await f.call(PRIYA, 'GET', `/deliverables?ids=${q}`)).status, 400);
});

test('a person working in one company does not see or change another company’s opportunity', async () => {
  const f = fixture();
  f.sql('UPDATE quotes SET company_id = 5 WHERE id = 1; UPDATE quotes SET company_id = 6 WHERE id = 2;');
  const inFive = { partnerId: 1, companyId: 5 };
  assert.deepEqual((await f.list(NOW, inFive)).items.map((o) => o.need_id), [FERRO, LARCH]);
  await assert.rejects(saveOpportunity(f.env, inFive, USER, OSTRANDER, { revision: 0, next_action: 'x' }, NOW), refused(404));
  f.sql("INSERT INTO company_profiles (id, uid, company_name) VALUES (5, 'c5', 'Five'), (6, 'c6', 'Six')"); f.sql("INSERT INTO user_company_links (uid, user_id, company_id) VALUES ('l5', 1, 5)");
  const seen = async (company: string) => (await f.call(PRIYA, 'GET', '', undefined, mount.path, 'partner', { 'X-Company-Id': company })).body.items.map((o: any) => o.need_id);
  assert.deepEqual([await seen('5'), await seen('6')], [[FERRO, LARCH], [FERRO, OSTRANDER, LARCH]], 'the company comes from the request, and one the person is not in is ignored');
  f.sql('UPDATE users SET partner_id = NULL WHERE id = 1');
  assert.deepEqual([(await f.call(PRIYA, 'GET', '')).status, (await f.call(PRIYA, 'GET', '')).body.detail], [400, 'No partner profile attached to your account'], 'the pages read this sentence to explain an unlinked account');
});

test('the routes save, hand off, record a dispute and its answer, and a failed read is not an empty list', async () => {
  const f = fixture();
  const put = await f.call(PRIYA, 'PUT', `/${LARCH}`, { revision: 0, owner_user_id: TOMAS, buyer_criterion: 'c', next_action: 'n', next_action_on: '2026-12-18' });
  assert.deepEqual([put.status, put.body.opportunity.owner.user_id, put.body.scope_text, put.body.versions.map((v: any) => [v.version, v.change, v.price_cents, v.on]), put.body.closed], [200, TOMAS, 'Market map, pilot playbook', [[2, 'Workshop removed', 1200000, '2026-12-14']], null]);
  assert.equal((await f.call(PRIYA, 'POST', `/${LARCH}/handoff`, { revision: 1, delivers_user_id: TOMAS, items: [{ title: 'Map' }] })).status, 201);
  const d = await f.call(PRIYA, 'POST', '/deliverables/22/disputes', { reason: 'r', on: '2026-12-13' });
  assert.equal(d.status, 201);
  assert.equal((await f.call(PRIYA, 'POST', `/deliverables/22/disputes/${d.body.disputes[0].uid}/answer`, { answer: 'a', on: '2026-12-14' })).body.state, 'sent');
  assert.match((await f.call(PRIYA, 'GET', `/${LOST}`)).body.closed, /lost/);
  const again = await f.call(PRIYA, 'PUT', `/${LARCH}`, { revision: 1 });
  assert.deepEqual([again.status, again.body.code, again.body.field], [409, 'opportunity_changed', 'revision']);
  f.env.DB.prepare = ((p) => (s: string) => { if (/JOIN founder_needs/.test(s)) throw new Error('D1 is down'); return p(s); })(f.env.DB.prepare.bind(f.env.DB));
  const down = await f.call(PRIYA, 'GET', '');
  assert.deepEqual([down.status, down.body], [503, { detail: 'Opportunities could not be read. Try again.' }]);
});
