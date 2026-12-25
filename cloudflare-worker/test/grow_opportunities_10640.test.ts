/** D10640 part 1 (#10640) — customer opportunities on the migrated schema and the mounted routes. Synthetic people and customers. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import router from '../src/routes/grow_opportunities.ts';
import { addOpportunity, importOpportunities, IMPORT_MAX, updateOpportunity } from '../src/services/growOpportunities.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';

const SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const FOUNDER = 1, COFOUNDER = 2, ADVISOR = 3, OTHER = 6;
const NOW = new Date('2026-12-18T09:40:00Z');
const app = new Hono<any>().route('/api/grow/opportunities', router);

const pristine = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
loadSchema(pristine);
pristine.exec(`PRAGMA foreign_keys = ON;
  INSERT INTO founders (id, name, email) VALUES (10, 'Founder A', 'fa@example.test'), (20, 'Founder B', 'fb@example.test');
  INSERT INTO users (id, email, name, role, founder_id) VALUES (1, 'f@example.test', 'Fay Founder', 'founder', 10), (2, 'c@example.test', 'Cal Cofounder', 'founder', NULL),
    (3, 'a@example.test', 'Ada Advisor', 'founder', NULL), (6, 'o@example.test', 'Oli Other', 'founder', 20);
  INSERT INTO projects (id, name, founder_id) VALUES (7, 'Kestrel', 10), (8, 'Heron', 20);
  INSERT INTO project_members (project_id, user_id, role, status) VALUES (7, 2, 'cofounder', 'accepted'), (7, 3, 'advisor', 'accepted');
  SAVEPOINT clean;`);
function fixture() {
  pristine.exec('ROLLBACK TO clean');
  const env = { DB: d1Over(pristine), JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any;
  const one = (sql: string, ...a: any[]) => ({ ...(pristine.prepare(sql).get(...a) as any) });
  const call = async (who: number | null, method: string, path: string, body?: unknown) => {
    const token = who && await new SignJWT({ user_id: who, role: 'founder' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const res = await app.request(`/api/grow/opportunities${path}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }, env);
    return { status: res.status, body: await res.json() as any };
  };
  const count = (table: string) => one(`SELECT COUNT(*) AS n FROM ${table}`).n;
  return { db: pristine, env, one, call, count };
}
const USER = { id: FOUNDER } as any;
const QUALIFIED = { stage: 'qualified', owner_user_id: COFOUNDER, next_action: 'Book the scoping call', next_action_on: '2026-12-22', buyer_criterion: 'Cut planning time by 20%' };
const refused = (status: number, field: string | null) => (e: any) => { assert.equal(e.status, status, e.sentence ?? e.message); assert.equal(e.field, field); return true; };

test('a qualified opportunity holds an owner, a next action, the criterion and a date; each one missing is refused by name', async () => {
  const f = fixture();
  for (const field of ['owner_user_id', 'next_action', 'buyer_criterion', 'next_action_on']) {
    for (const stage of ['qualified', 'paid_pilot', 'customer']) await assert.rejects(addOpportunity(f.env, 7, USER, { name: 'Halden', ...QUALIFIED, stage, [field]: null }), refused(400, field));
  }
  assert.equal(f.count('grow_opportunities'), 0);
  const lead = await f.call(FOUNDER, 'POST', '', { project: 7, name: ' Halden Freight ' });
  assert.equal(lead.status, 201);
  let d = (await f.call(FOUNDER, 'GET', `/${lead.body.uid}?project=7`)).body.opportunity;
  assert.deepEqual([d.name, d.stage, d.missing, d.next_action, d.next_action_reason, d.owner], ['Halden Freight', 'lead', ['owner_user_id', 'next_action', 'buyer_criterion', 'next_action_on'], null, 'Not recorded', null]);
  assert.equal((await f.call(COFOUNDER, 'PATCH', `/${lead.body.uid}`, { project: 7, revision: 1, ...QUALIFIED })).status, 200);
  const read = (await f.call(FOUNDER, 'GET', `/${lead.body.uid}?project=7`)).body; d = read.opportunity;
  assert.deepEqual([d.stage, d.missing, d.owner, d.next_action_on, d.revision], ['qualified', [], { user_id: COFOUNDER, name: 'Cal Cofounder' }, '2026-12-22', 2]);
  assert.ok(d.qualified_at);
  assert.deepEqual(read.history.map((h: any) => [h.revision, h.kind, h.by]), [[2, 'changed', 'Cal Cofounder'], [1, 'added', 'Fay Founder']]);
  assert.deepEqual(read.history[0].changes.stage, { from: 'lead', to: 'qualified' });
  assert.equal((await f.call(FOUNDER, 'PATCH', `/${lead.body.uid}`, { project: 7, revision: 2, next_action: '' })).body.field, 'next_action', 'a qualified one cannot lose its next action');
  f.db.exec('UPDATE users SET is_active = 1 WHERE id = 2; DELETE FROM project_members WHERE user_id = 2; DELETE FROM activity_logs WHERE user_id = 2; DELETE FROM users WHERE id = 2');
  assert.deepEqual((await f.call(FOUNDER, 'GET', `/${lead.body.uid}?project=7`)).body.opportunity.missing, ['owner_user_id'], 'a departed owner is said to be missing');
});

test('a lost opportunity needs a reason, shows no next action, and keeps the reason in its history when it is reopened', async () => {
  const f = fixture(); const { uid } = await addOpportunity(f.env, 7, USER, { name: 'Tamsin', ...QUALIFIED }, NOW);
  await assert.rejects(updateOpportunity(f.env, 7, USER, uid, { revision: 1, stage: 'lost' }, NOW), refused(400, 'lost_reason'));
  await updateOpportunity(f.env, 7, USER, uid, { revision: 1, stage: 'lost', lost_reason: 'Moved planning in-house' }, NOW);
  let d = (await f.call(FOUNDER, 'GET', `/${uid}?project=7`)).body.opportunity;
  assert.deepEqual([d.lost_reason, d.lost_on, d.next_action, d.next_action_on, d.next_action_reason, d.missing], ['Moved planning in-house', '2026-12-18', null, null, 'No next action: lost', []]);
  await updateOpportunity(f.env, 7, USER, uid, { revision: 2, stage: 'qualified' }, NOW);
  const read = (await f.call(FOUNDER, 'GET', `/${uid}?project=7`)).body; d = read.opportunity;
  assert.deepEqual([d.lost_reason, d.lost_on, d.next_action], [null, null, 'Book the scoping call']);
  assert.deepEqual(read.history[0].changes.lost_reason, { from: 'Moved planning in-house', to: null });
});

test('the same file imported twice adds nothing the second time and sends no message', async () => {
  const f = fixture();
  const rows = [{ external_id: 41, name: 'Halden Freight', contact_email: 'Ops@Halden.test' }, { name: 'Orrin Cold Chain', contact_email: 'buyer@orrin.test' }, { name: 'Marrow Logistics' }, { name: 'marrow  LOGISTICS' }];
  const outbound = () => ['outbound_messages', 'contact_replies', 'notifications'].map((t) => { try { return f.count(t); } catch { return 0; } });
  const before = outbound();
  const first = (await f.call(FOUNDER, 'POST', '/import', { project: 7, system: 'HubSpot', rows })).body;
  assert.deepEqual([first.read, first.created, first.matched, first.conflicts, first.refused, first.messages_sent], [4, 3, 1, 0, 0, 0]);
  assert.deepEqual(first.rows.map((r: any) => r.outcome), ['created', 'created', 'created', 'unchanged']);
  const second = (await f.call(COFOUNDER, 'POST', '/import', { project: 7, system: ' hubspot', rows })).body;
  assert.deepEqual([second.created, second.matched], [0, 4]); assert.ok(second.rows.every((r: any) => r.outcome === 'unchanged'));
  assert.equal(f.count('grow_opportunities'), 3); assert.equal(f.count('grow_opportunity_events'), 3);
  assert.deepEqual(outbound(), before);
  assert.equal((await f.call(OTHER, 'POST', '/import', { project: 8, system: 'HubSpot', rows })).body.created, 3, 'another venture has its own');
});

test('a match fills blanks only: a person\'s words, the stage and the owner are never replaced', async () => {
  const f = fixture(); const { uid } = await addOpportunity(f.env, 7, USER, { name: 'Halden Freight', ...QUALIFIED }, NOW);
  const r = await importOpportunities(f.env, 7, USER, { rows: [{ name: 'HALDEN freight', contact_email: 'ops@halden.test', next_action: 'Something else', buyer_criterion: 'Other', stage: 'lost', owner_user_id: 1 }] }, NOW);
  assert.deepEqual(r.rows, [{ row: 1, outcome: 'merged', uid }]);
  const read = (await f.call(FOUNDER, 'GET', `/${uid}?project=7`)).body; const d = read.opportunity;
  assert.deepEqual([d.name, d.stage, d.owner.user_id, d.next_action, d.buyer_criterion, d.contact.email], ['Halden Freight', 'qualified', COFOUNDER, QUALIFIED.next_action, QUALIFIED.buyer_criterion, 'ops@halden.test']);
  assert.deepEqual([read.history[0].kind, read.history[0].changes], ['merged', { contact_email: { changed: true } }], 'the history does not repeat the address');
  assert.equal((await importOpportunities(f.env, 7, USER, { rows: [{ name: 'Renamed at source', contact_email: 'OPS@halden.test' }] }, NOW)).rows[0].uid, uid, 'the email now finds it under any name');
});

test('two customers can share a name; a row that could be either is a conflict and changes nothing', async () => {
  const f = fixture();
  const go = (...rows: any[]) => importOpportunities(f.env, 7, USER, { system: 'crm', rows }, NOW);
  const made = await go({ name: 'Acme', contact_email: 'a@acme.test' }, { name: 'Acme', contact_email: 'b@acme.test' });
  assert.equal(made.created, 2);
  assert.equal((await go({ name: 'Acme' })).rows[0].outcome, 'conflict');
  await go({ name: 'Brook', external_id: 'X1' });
  assert.equal((await go({ name: 'Brook', external_id: 'X2' })).created, 1, 'another id from the same system is another customer');
  assert.equal((await importOpportunities(f.env, 7, USER, { system: 'other', rows: [{ name: 'Acme', external_id: 'X1', contact_email: 'a@acme.test' }] }, NOW)).rows[0].uid, made.rows[0].uid);
  await go({ name: 'Cedar', external_id: 'C1' }); await go({ name: 'Dell', contact_email: 'd@dell.test' });
  const before = f.count('grow_opportunity_events');
  assert.equal((await go({ name: 'Cedar', external_id: 'C1', contact_email: 'd@dell.test' })).rows[0].outcome, 'conflict');
  assert.equal(f.count('grow_opportunity_events'), before);
});

test('one bad row is refused with its reason and the others are still imported; an empty or oversized file is refused whole', async () => {
  const f = fixture();
  const r = await importOpportunities(f.env, 7, USER, { rows: [null, { name: '' }, { name: 'A', contact_email: 'nope' }, { name: 'B', next_action_on: '2026-02-30' }, { name: 'C'.repeat(161) }, { name: 'Good' }] }, NOW);
  assert.deepEqual(r.rows.map((x) => [x.outcome, x.field]), [['refused', null], ['refused', 'name'], ['refused', 'contact_email'], ['refused', 'next_action_on'], ['refused', 'name'], ['created', undefined]]);
  assert.deepEqual([r.read, r.created, r.refused], [6, 1, 5]);
  for (const rows of [[], 'x', Array.from({ length: IMPORT_MAX + 1 }, () => ({ name: 'x' }))]) await assert.rejects(importOpportunities(f.env, 7, USER, { rows }), refused(400, 'rows'));
});

test('two imports of one row at the same moment make one opportunity', async () => {
  const f = fixture();
  // The other import lands between this one's look-up and its write.
  let raced = false;
  const real = f.env.DB; const env = { ...f.env, DB: { prepare: (sql: string) => real.prepare(sql), batch: async (s: any) => {
    if (!raced) { raced = true; await importOpportunities(f.env, 7, USER, { rows: [{ name: 'Halden', contact_email: 'ops@halden.test' }] }, NOW); }
    return real.batch(s);
  } } };
  const r = await importOpportunities(env as any, 7, USER, { rows: [{ name: 'Halden', contact_email: 'ops@halden.test', next_action: 'Call' }] }, NOW);
  assert.equal(r.rows[0].outcome, 'merged'); assert.equal(f.count('grow_opportunities'), 1);
  assert.equal(f.one('SELECT next_action FROM grow_opportunities').next_action, 'Call');
});

test('a save from an older revision is refused and writes nothing, even when both start together', async () => {
  const f = fixture(); const { uid } = await addOpportunity(f.env, 7, USER, { name: 'Pell' }, NOW);
  await updateOpportunity(f.env, 7, USER, uid, { revision: 1, next_action: 'First' }, NOW);
  await assert.rejects(updateOpportunity(f.env, 7, USER, uid, { revision: 1, next_action: 'Late' }, NOW), (e: any) => e.status === 409 && e.extra.code === 'opportunity_changed');
  await assert.rejects(updateOpportunity(f.env, 7, USER, uid, { next_action: 'x' }, NOW), refused(400, 'revision'));
  let raced = false; const real = f.env.DB; const env = { ...f.env, DB: { prepare: (s: string) => real.prepare(s), batch: async (s: any) => {
    if (!raced) { raced = true; await updateOpportunity(f.env, 7, USER, uid, { revision: 2, next_action: 'Winner' }, NOW); }
    return real.batch(s);
  } } };
  await assert.rejects(updateOpportunity(env as any, 7, USER, uid, { revision: 2, next_action: 'Loser' }, NOW), (e: any) => e.extra?.code === 'opportunity_changed');
  assert.deepEqual(f.one('SELECT next_action, revision FROM grow_opportunities'), { next_action: 'Winner', revision: 3 });
  assert.equal(f.count('grow_opportunity_events'), 3);
  assert.equal((await updateOpportunity(f.env, 7, USER, uid, { revision: 3, next_action: 'Winner' }, NOW)).revision, 3, 'a save that changes nothing is not a revision');
});

test('adding a customer who is already there names the opportunity to open; a changed email still finds it and a cleared one does not', async () => {
  const f = fixture(); const { uid } = await addOpportunity(f.env, 7, USER, { name: 'Halden', contact_email: 'old@halden.test' }, NOW);
  const again = await f.call(FOUNDER, 'POST', '', { project: 7, name: 'halden' });
  assert.deepEqual([again.status, again.body.code, again.body.uid], [409, 'opportunity_exists', uid]);
  await updateOpportunity(f.env, 7, USER, uid, { revision: 1, contact_email: 'new@halden.test' }, NOW);
  const find = async (email: string) => (await importOpportunities(f.env, 7, USER, { rows: [{ name: 'Z ' + email, contact_email: email }] }, NOW)).rows[0].uid;
  assert.equal(await find('old@halden.test'), uid); assert.equal(await find('new@halden.test'), uid);
  const { uid: named } = await addOpportunity(f.env, 7, USER, { name: 'Kite' }, NOW); await updateOpportunity(f.env, 7, USER, named, { revision: 1, name: 'Kite Ltd' }, NOW);
  assert.deepEqual((await importOpportunities(f.env, 7, USER, { rows: [{ name: 'Kite' }, { name: 'kite ltd' }] }, NOW)).rows.map((r) => r.uid), [named, named], 'the old and the new name both find it');
  await addOpportunity(f.env, 7, USER, { name: 'Orrin', contact_email: 'x@orrin.test' }, NOW);
  await assert.rejects(updateOpportunity(f.env, 7, USER, uid, { revision: 2, contact_email: 'x@orrin.test' }, NOW), refused(409, 'contact_email'));
  await updateOpportunity(f.env, 7, USER, uid, { revision: 2, contact_email: null }, NOW);
  assert.equal(f.one("SELECT COUNT(*) AS n FROM grow_opportunity_keys WHERE key LIKE '%halden.test'").n, 0, 'no copy of the address stays');
});

test('only this venture\'s people read it, an advisor cannot change it or see the contact, and another venture\'s id is not found', async () => {
  const f = fixture(); const { uid } = await addOpportunity(f.env, 7, USER, { name: 'Halden', contact_name: 'Rae Buyer', contact_email: 'rae@halden.test' }, NOW);
  assert.equal((await f.call(null, 'GET', '?project=7')).status, 401);
  const writes: [string, string, any][] = [['POST', '', { name: 'X' }], ['POST', '/import', { rows: [{ name: 'X' }] }], ['PATCH', `/${uid}`, { revision: 1, name: 'X' }]];
  for (const [method, path, b] of writes) for (const who of [ADVISOR, OTHER]) assert.equal((await f.call(who, method, path, { project: 7, ...b })).status, 403, `${method} ${path} ${who}`);
  for (const path of ['?project=7', `/${uid}?project=7`]) assert.equal((await f.call(OTHER, 'GET', path)).status, 403);
  const seen = await f.call(ADVISOR, 'GET', `/${uid}?project=7`); const list = await f.call(ADVISOR, 'GET', '?project=7');
  assert.deepEqual([seen.status, seen.body.can_write, seen.body.opportunity.contact], [200, false, null]);
  assert.doesNotMatch(JSON.stringify([seen.body, list.body]), /rae@halden|Rae Buyer/);
  assert.equal((await f.call(OTHER, 'GET', `/${uid}?project=8`)).status, 404); assert.equal((await f.call(OTHER, 'PATCH', `/${uid}`, { project: 8, revision: 1, name: 'X' })).status, 404);
  assert.equal((await f.call(FOUNDER, 'POST', '', { project: 7, name: 'Y', owner_user_id: OTHER })).body.field, 'owner_user_id');
  assert.equal((await f.call(FOUNDER, 'GET', '?project=99')).status, 404); assert.equal((await f.call(FOUNDER, 'GET', '')).status, 400);
  assert.equal(f.one('SELECT name, revision FROM grow_opportunities').name, 'Halden');
  f.db.exec("UPDATE projects SET deleted_at = '2026-12-01' WHERE id = 7");
  assert.equal((await f.call(FOUNDER, 'GET', '?project=7')).status, 404, 'a venture in Trash is not read');
});

test('the list is by next action date, then undated, then lost, and pages without losing one', async () => {
  const f = fixture();
  await addOpportunity(f.env, 7, USER, { name: 'Lost', stage: 'lost', lost_reason: 'x', next_action_on: '2026-01-01' }, NOW);
  await addOpportunity(f.env, 7, USER, { name: 'Undated' }, NOW);
  await addOpportunity(f.env, 7, USER, { name: 'Later', next_action_on: '2027-01-08' }, NOW); await addOpportunity(f.env, 7, USER, { name: 'Soon', next_action_on: '2026-12-19' }, NOW);
  assert.deepEqual((await f.call(FOUNDER, 'GET', '?project=7')).body.items.map((i: any) => i.name), ['Soon', 'Later', 'Undated', 'Lost']);
  await importOpportunities(f.env, 7, USER, { rows: Array.from({ length: 100 }, (_, i) => ({ name: `Row ${i}` })) }, NOW);
  const a = (await f.call(FOUNDER, 'GET', '?project=7')).body, b = (await f.call(FOUNDER, 'GET', `?project=7&offset=${a.next_offset}`)).body;
  assert.deepEqual([a.total, a.items.length, a.next_offset, b.items.length, b.next_offset], [104, 100, 100, 4, null]);
  assert.equal(new Set([...a.items, ...b.items].map((i: any) => i.uid)).size, 104);
  assert.equal((await f.call(FOUNDER, 'GET', '?project=7&offset=-1')).status, 400);
});

test('the history cannot be rewritten, and an unreadable store is a refusal, not an empty list', async () => {
  const f = fixture(); await addOpportunity(f.env, 7, USER, { name: 'Halden' }, NOW);
  for (const set of ["kind = 'merged'", "changes_json = '{}'", "at = 'x'", 'revision = 9', 'by_user_id = 2']) assert.throws(() => f.db.exec(`UPDATE grow_opportunity_events SET by_user_id = NULL, ${set}`.replace('by_user_id = NULL, by', 'by')), /append_only/, set);
  assert.throws(() => f.db.exec("UPDATE grow_opportunities SET stage = 'customer'"), /CHECK/);
  const broken = { ...f.env, DB: { ...f.env.DB, prepare: (sql: string) => { if (/grow_opportunities/.test(sql)) throw new Error('private diagnostic'); return f.env.DB.prepare(sql); } } };
  const token = await new SignJWT({ user_id: 1, role: 'founder' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
  const res = await app.request('/api/grow/opportunities?project=7', { headers: { Authorization: `Bearer ${token}` } }, broken);
  assert.equal(res.status, 503); assert.doesNotMatch(await res.text(), /private diagnostic/);
});
