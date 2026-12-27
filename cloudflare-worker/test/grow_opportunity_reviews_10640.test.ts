/** D10640 part 6 (#10640) — the product review opened from a dispute or a loss, on the migrated schema and the mounted routes. Synthetic people, customers and amounts. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import router from '../src/routes/grow_opportunities.ts';
import { addOpportunity, updateOpportunity } from '../src/services/growOpportunities.ts';
import { addDeliverable, addProposal, decideProposal, recordDelivery } from '../src/services/growOpportunityDelivery.ts';
import { openReview } from '../src/services/growOpportunityReviews.ts';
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
  const { uid } = await addOpportunity(env, 7, USER, { name: 'Halden', contact_name: 'Ines Buyer', contact_email: 'ines@halden.test', next_action: 'Private next step', buyer_criterion: 'Cut planning time' }, NOW);
  const p = await addProposal(env, 7, USER, uid, { after_version: 0, scope: 'Scope words', price_cents: 987_600, currency: 'usd', sent_on: '2026-12-01' }, NOW); await decideProposal(env, 7, USER, uid, p.uid, { state: 'signed', on: '2026-12-02' }, NOW);
  const d = (await addDeliverable(env, 7, USER, uid, { title: 'Pilot setup' }, NOW)).uid;
  const event = (revision: number, kind: string, over = {}) => recordDelivery(env, 7, USER, uid, d, { revision, kind, ...over }, NOW);
  const dispute = async () => { await event(1, 'sent', { on: '2026-12-05' }); await event(2, 'disputed', { on: '2026-12-06', reason: 'Depots are missing' }); };
  const recover = (revision = 3) => event(revision, 'recovery', { action: 'Private plan', delivers_user_id: FOUNDER, resend_by: '2026-12-22', support_reason: 'Setup missed a step' });
  const lose = (revision = 1, lost_reason = 'Did not cover every depot') => updateOpportunity(env, 7, USER, uid, { revision, stage: 'lost', lost_reason }, NOW);
  const call = async (who: number, method: string, path: string, body?: unknown) => {
    const token = await new SignJWT({ user_id: who, role: 'founder' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const res = await app.request(`/api/grow/opportunities${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) }, env);
    return { status: res.status, body: await res.json() as any };
  };
  const open = (body: object, who = FOUNDER) => call(who, 'POST', `/${uid}/reviews`, { project: 7, ...body });
  const feedback = () => pristine.prepare('SELECT * FROM product_feedback ORDER BY id').all() as any[];
  const detail = async (who = FOUNDER) => (await call(who, 'GET', `/${uid}?project=7`)).body;
  return { db: pristine, env, uid, d, event, dispute, recover, lose, call, open, feedback, detail };
}

test('a dispute review carries the title, the reason and the criterion, and nothing else, whatever the request sends', async () => {
  const f = await fixture(); await f.dispute();
  const r = await f.open({ kind: 'dispute', deliverable_uid: f.d, body: 'Injected', from_name: 'Ines Buyer', note: 'Injected' }); assert.equal(r.status, 201);
  const [row] = f.feedback(); assert.equal(row.body, 'Disputed deliverable: Pilot setup\nReason: Depots are missing\nBuyer’s criterion: Cut planning time');
  assert.deepEqual([row.project_id, row.uid, row.source, row.status, row.origin, row.from_name, row.from_email, row.from_company, row.contact_uid, row.theme, row.created_by], [7, r.body.feedback_uid, 'customer', 'open', 'typed', null, null, null, null, null, FOUNDER]);
  assert.doesNotMatch(JSON.stringify(row), /Halden|Ines|987600|Private|Scope words|Injected/);
});

test('a loss review carries the lost reason, the last support problem and the criterion', async () => {
  const f = await fixture(); await f.dispute(); await f.recover(); await f.event(4, 'sent', { on: '2026-12-07' }); await f.event(5, 'disputed', { on: '2026-12-08', reason: 'x' });
  await f.event(6, 'recovery', { action: 'Private plan', delivers_user_id: FOUNDER, resend_by: '2026-12-22', support_reason: 'Second problem' }); await f.lose(); await f.open({ kind: 'lost' });
  assert.equal(f.feedback()[0].body, 'Why the customer was lost: Did not cover every depot\nSupport problem: Second problem\nBuyer’s criterion: Cut planning time');
  const g = await fixture(); await updateOpportunity(g.env, 7, USER, g.uid, { revision: 1, buyer_criterion: null }, NOW); await g.lose(2); await g.open({ kind: 'lost' });
  assert.equal(g.feedback()[0].body, 'Why the customer was lost: Did not cover every depot', 'what was not recorded is left out');
});

test('a loss review takes a support problem only from this customer, and never a dispute in its place', async () => {
  const f = await fixture(); await f.dispute(); await f.recover(); await f.event(4, 'sent', { on: '2026-12-07' }); await f.event(5, 'disputed', { on: '2026-12-08', reason: 'A later dispute' });
  const { uid: second } = await addOpportunity(f.env, 7, USER, { name: 'Second', stage: 'lost', lost_reason: 'No budget' }, NOW);
  await f.lose(); await f.open({ kind: 'lost' }); await f.call(FOUNDER, 'POST', `/${second}/reviews`, { project: 7, kind: 'lost' });
  assert.deepEqual(f.feedback().map((x) => x.body), ['Why the customer was lost: Did not cover every depot\nSupport problem: Setup missed a step\nBuyer’s criterion: Cut planning time', 'Why the customer was lost: No budget']);
});

test('each dispute and each loss is reviewed once, and a new one can be reviewed again', async () => {
  const f = await fixture(); await f.dispute(); const body = { kind: 'dispute', deliverable_uid: f.d };
  const a = (await f.open(body)).body; assert.deepEqual((await f.open(body)).body, { feedback_uid: a.feedback_uid, repeated: true }); assert.equal(f.feedback().length, 1);
  await f.recover(); await f.event(4, 'sent', { on: '2026-12-07' }); assert.equal((await f.open(body)).body.repeated, true, 'still the same dispute');
  await f.event(5, 'disputed', { on: '2026-12-08', reason: 'Again' }); assert.equal((await f.open(body)).body.repeated, false); assert.match(f.feedback()[1].body, /Reason: Again/);
  await f.lose(); await f.open({ kind: 'lost' }); await updateOpportunity(f.env, 7, USER, f.uid, { revision: 2, next_action: 'x' }, NOW); assert.equal((await f.open({ kind: 'lost' })).body.repeated, true);
  await f.lose(3, 'Another reason'); assert.equal((await f.open({ kind: 'lost' })).body.repeated, false); assert.equal(f.feedback().length, 4);
});

test('two people opening the same review at once make one item', async () => {
  const f = await fixture(); await f.dispute(); const body = { kind: 'dispute', deliverable_uid: f.d }; let done = false; const real = f.env.DB; let first: any;
  const env = { ...f.env, DB: { prepare: (s: string) => real.prepare(s), batch: async (b: any) => { if (!done) { done = true; first = (await f.open(body)).body; } return real.batch(b); } } } as any;
  const second = await openReview(env, 7, USER, f.uid, body, { sees: null } as any, NOW);
  assert.deepEqual([second, f.feedback().length], [{ feedback_uid: first.feedback_uid, repeated: true }, 1]);
});

test('there is nothing to review before a dispute or a loss, and an unknown kind or deliverable is refused', async () => {
  const f = await fixture();
  assert.deepEqual([(await f.open({ kind: 'dispute', deliverable_uid: f.d })).body.code, (await f.open({ kind: 'lost' })).body.code], ['nothing_to_review', 'nothing_to_review']);
  assert.equal((await f.open({ kind: 'other' })).body.field, 'kind'); for (const uid of [undefined, 'missing-uid']) assert.equal((await f.open({ kind: 'dispute', deliverable_uid: uid })).status, 404);
  const { uid: second } = await addOpportunity(f.env, 7, USER, { name: 'Second' }, NOW); await f.dispute();
  assert.equal((await f.call(FOUNDER, 'POST', `/${second}/reviews`, { project: 7, kind: 'dispute', deliverable_uid: f.d })).status, 404);
  assert.deepEqual([f.feedback().length, (f.db.prepare("SELECT COUNT(*) AS n FROM activity_logs WHERE action = 'grow_opportunity_review_opened'").get() as any).n], [0, 0]);
});

test('the opportunity lists its reviews with where each stands, and removing the item lets it be opened again', async () => {
  const f = await fixture(); await f.dispute(); const { feedback_uid } = (await f.open({ kind: 'dispute', deliverable_uid: f.d })).body;
  f.db.exec("UPDATE product_feedback SET status = 'planned'"); const [r] = (await f.detail()).reviews;
  assert.deepEqual([r.kind, r.feedback_uid, r.feedback_status, r.deliverable_uid], ['dispute', feedback_uid, 'planned', f.d]);
  f.db.exec('DELETE FROM product_feedback'); assert.deepEqual((await f.detail()).reviews, []); assert.equal((await f.open({ kind: 'dispute', deliverable_uid: f.d })).body.repeated, false);
});

test('delivery cannot share a lost reason it cannot see, finance opens and sees none, and others are refused', async () => {
  const f = await fixture(); await f.dispute(); await f.lose(); const dispute = { kind: 'dispute', deliverable_uid: f.d };
  for (const who of [ADVISOR, OTHER]) assert.equal((await f.open(dispute, who)).status, 403);
  assert.equal((await f.call(OTHER, 'POST', `/${f.uid}/reviews`, { project: 8, ...dispute })).status, 404);
  const grant = (functions: string[]) => f.call(FOUNDER, 'POST', `/${f.uid}/grants`, { project: 7, user_id: ADVISOR, functions });
  await grant(['delivery']); assert.deepEqual([(await f.open({ kind: 'lost' }, ADVISOR)).body.code, (await f.open(dispute, ADVISOR)).status, (await f.detail(ADVISOR)).reviews.length], ['function_denied', 201, 1]);
  await grant(['finance']); assert.deepEqual([(await f.open({ kind: 'lost' }, ADVISOR)).status, (await f.detail(ADVISOR)).reviews], [403, null]);
  await grant(['support']); assert.equal((await f.open({ kind: 'lost' }, ADVISOR)).status, 201);
});
