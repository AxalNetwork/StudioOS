/** D9069-p2 (#9664): the operator and readiness reviewer reads name each person beside their id, in one lookup per response, on synthetic records only. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import router, { mount } from '../src/routes/intro_requests.ts';
import { peopleNames } from '../src/services/introductionRequests.ts';

const SECRET = 'intro-names-9664-synthetic-test-key';
// Every person and account here is invented; addresses use the reserved example.test domain.
const MEMBER = 966401, OPERATOR = 966410, REVIEWER = 966411, GONE = 966499;
const NAME_LOOKUP = /FROM users WHERE id IN \(SELECT value FROM json_each\(\?\)\)/;

function fixture() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.exec(`INSERT INTO users(id,email,name,display_name,role,is_active) VALUES
      (${MEMBER},'9664-member@example.test','Account Member','Ada Requester','founder',1),
      (${OPERATOR},'9664-op@example.test','Olu Operator',NULL,'admin',1),
      (${REVIEWER},'9664-rev@example.test','Rae Reviewer','  ','admin',1);
    INSERT INTO network_intro_staff_grants(uid,user_id,kind,granted_by,reason) VALUES
      ('g9664-op',${OPERATOR},'operator',${OPERATOR},'Synthetic grant'), ('g9664-rev',${OPERATOR},'reviewer',${OPERATOR},'Synthetic grant');
    INSERT INTO network_directory_sources(uid,name,url) VALUES ('src-9664','Synthetic source','https://directory.example.test');
    INSERT INTO network_directory_entries(uid,kind,source_uid,source_external_id,display_name,publication_status,observed_at) VALUES
      ('p-9664','person','src-9664','r1','Target Example','published','2026-11-01 00:00:00');
    PRAGMA foreign_keys=ON;`);
  const app = new Hono().route(mount.path, router);
  app.onError((e, c) => c.json({ detail: e.message }, 500));
  const lookups: string[] = [];
  const inner = d1Over(db) as any;
  const DB = { ...inner, prepare: (sql: string) => { if (NAME_LOOKUP.test(sql)) lookups.push(sql); return inner.prepare(sql); }, batch: inner.batch.bind(inner) };
  return { db, app, lookups, env: { DB, JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any };
}
type F = ReturnType<typeof fixture>;

async function call(f: F, method: string, path: string, body?: any, who = MEMBER) {
  const token = await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
  const r = await f.app.request(`/api/intro-requests${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, f.env);
  const text = await r.text();
  return { status: r.status, text, body: JSON.parse(text) as any };
}
const rev = (f: F, uid: string) => (f.db.prepare('SELECT revision FROM network_intro_requests WHERE uid=?').get(uid) as any).revision;

/** A member made ready, a request submitted, assigned, given a recipient and contacted once. */
async function contactedCase(f: F) {
  for (const [key, value] of [['professional_profile', { headline: 'Synthetic headline' }], ['capacity', { capacity: 'Synthetic capacity' }]] as const) {
    assert.equal((await call(f, 'PUT', `/readiness/${key}`, { value })).status, 200);
    assert.equal((await call(f, 'POST', `/operator/readiness/${MEMBER}/${key}`, { decision: 'approved' }, OPERATOR)).status, 200);
  }
  const created = await call(f, 'POST', '', { idempotency_key: 'key-9664-a', target_entry_uid: 'p-9664', purpose: 'Synthetic purpose', shareable_brief: 'Synthetic brief', private_notes: 'Synthetic private note' });
  assert.equal(created.status, 201);
  const d = created.body.request;
  assert.equal((await call(f, 'POST', `/${d.uid}/submit`, { expected_revision: d.revision })).status, 200);
  for (const [path, extra] of [['assign', {}], ['recipient', { entry_uid: 'p-9664' }], ['move', { to: 'outreach_ready' }]] as const)
    assert.equal((await call(f, 'POST', `/operator/requests/${d.uid}/${path}`, { expected_revision: rev(f, d.uid), ...extra }, OPERATOR)).status, 200, path);
  const c = await call(f, 'POST', `/operator/requests/${d.uid}/contact-attempts`, { expected_revision: rev(f, d.uid), idempotency_key: 'contact-9664', channel: 'email' }, OPERATOR);
  assert.equal(c.status, 201);
  return d.uid as string;
}

const VIEW_KEYS = [
  'closed_at', 'consent_status', 'contact_attempts', 'created_at', 'events', 'links', 'next_actor', 'operator_assigned', 'operator_name',
  'operator_user_id', 'outcome_note', 'policy_snapshot', 'policy_version', 'purpose', 'requester_name', 'requester_user_id', 'revision',
  'service_type', 'shareable_brief', 'state', 'submitted_at', 'target', 'uid', 'updated_at',
];
const EVENT_KEYS = ['actor_name', 'actor_user_id', 'at', 'by', 'detail', 'from_state', 'to_state', 'type', 'visibility'];
const ATTEMPT_KEYS = ['attempted_at', 'channel', 'delivery_state', 'operator_name', 'operator_user_id', 'reconciled_at', 'uid'];

test('the operator case names the requester, the operator, each event actor and each attempt operator, in one lookup', async () => {
  const f = fixture();
  try {
    const uid = await contactedCase(f);
    f.lookups.length = 0;
    const r = await call(f, 'GET', `/operator/requests/${uid}`, undefined, OPERATOR);
    const v = r.body.request;
    assert.equal(f.lookups.length, 1, 'one name lookup for the whole case');
    assert.equal(v.requester_name, 'Ada Requester', 'the profile display name wins over the account name');
    assert.equal(v.operator_name, 'Olu Operator', 'no display name falls back to the account name');
    const byType = Object.fromEntries(v.events.map((e: any) => [e.type, e]));
    assert.equal(byType.draft_created.actor_name, 'Ada Requester');
    assert.equal(byType.assigned.actor_name, 'Olu Operator');
    assert.equal(v.contact_attempts[0].operator_name, 'Olu Operator');
    // Nothing else about a person is served: the same keys as before plus the names, and no email or private note.
    assert.deepEqual(Object.keys(v).sort(), VIEW_KEYS);
    for (const e of v.events) assert.deepEqual(Object.keys(e).sort(), EVENT_KEYS);
    assert.deepEqual(Object.keys(v.contact_attempts[0]).sort(), ATTEMPT_KEYS);
    assert.ok(!r.text.includes('@example.test'), 'no email in the read');
    assert.ok(!r.text.includes('Synthetic private note'), 'no private note in the read');
    assert.ok(!r.text.includes('Account Member'), 'only the effective display name, not the account name beside it');

    // A write that returns the case reads the names once too.
    f.lookups.length = 0;
    await call(f, 'POST', `/operator/requests/${uid}/move`, { expected_revision: rev(f, uid), to: 'awaiting_target' }, OPERATOR);
    assert.equal(f.lookups.length, 1);

    // The queue: one lookup for the page, each row named.
    f.lookups.length = 0;
    const q = await call(f, 'GET', '/operator/queue', undefined, OPERATOR);
    assert.equal(f.lookups.length, 1, 'one name lookup for the queue page');
    assert.equal(q.body.items[0].requester_name, 'Ada Requester');
    assert.equal(q.body.items[0].operator_name, 'Olu Operator');
    assert.ok(!q.text.includes('@example.test'));

    // A person whose account is gone is null, and the id stays.
    f.db.exec(`PRAGMA foreign_keys=OFF; DELETE FROM users WHERE id = ${MEMBER};`);
    const gone = (await call(f, 'GET', `/operator/requests/${uid}`, undefined, OPERATOR)).body.request;
    assert.equal(gone.requester_name, null);
    assert.equal(gone.requester_user_id, MEMBER);
    assert.equal(gone.events.find((e: any) => e.type === 'draft_created').actor_name, null);
    assert.equal(gone.operator_name, 'Olu Operator');
  } finally {
    f.db.close();
  }
});

test('the readiness reviewer read names the member (and a reviewer, when a row has one) in one lookup, and serves no reviewer id', async () => {
  const f = fixture();
  try {
    assert.equal((await call(f, 'PUT', '/readiness/capacity', { value: { capacity: 'Synthetic capacity' } })).status, 200);
    // A second member waiting, and one whose account is gone.
    f.db.exec(`PRAGMA foreign_keys=OFF;
      INSERT INTO network_intro_readiness(user_id,requirement_key,value_json,status,updated_at) VALUES
        (${OPERATOR},'capacity','{"capacity":"x"}','submitted','2026-12-01 00:00:00'),
        (${GONE},'capacity','{"capacity":"y"}','submitted','2026-12-01 00:00:01');`);
    f.lookups.length = 0;
    const r = await call(f, 'GET', '/operator/readiness', undefined, OPERATOR);
    assert.equal(r.status, 200);
    assert.equal(f.lookups.length, 1, 'one name lookup for the readiness page');
    const by = Object.fromEntries(r.body.items.map((it: any) => [it.user_id, it]));
    assert.equal(by[MEMBER].member_name, 'Ada Requester');
    assert.equal(by[OPERATOR].member_name, 'Olu Operator');
    assert.equal(by[GONE].member_name, null);
    // The table's CHECK keeps a submitted row's reviewer NULL, so a waiting row names no reviewer.
    assert.throws(() => f.db.exec(`UPDATE network_intro_readiness SET reviewer_user_id = ${OPERATOR} WHERE user_id = ${MEMBER}`), /CHECK/);
    for (const it of r.body.items) assert.equal(it.reviewer_name, null);
    for (const it of r.body.items)
      assert.deepEqual(Object.keys(it).sort(), ['has_evidence_ref', 'member_name', 'requirement_key', 'reviewer_name', 'updated_at', 'user_id', 'value']);
    assert.ok(!r.text.includes('@example.test'));
  } finally {
    f.db.close();
  }
});

test('peopleNames: one bound read, a blank or missing name is null, no read for no ids, a failing read names nobody', async () => {
  const f = fixture();
  try {
    f.lookups.length = 0;
    const names = await peopleNames(f.env.DB, [MEMBER, OPERATOR, REVIEWER, GONE, MEMBER, null, 'x', -1]);
    assert.equal(f.lookups.length, 1);
    assert.deepEqual([...names.entries()], [[MEMBER, 'Ada Requester'], [OPERATOR, 'Olu Operator'], [REVIEWER, 'Rae Reviewer'], [GONE, null]]);
    f.db.exec(`UPDATE users SET name = '   ' WHERE id = ${REVIEWER}`);
    assert.equal((await peopleNames(f.env.DB, [REVIEWER])).get(REVIEWER), null, 'a blank name is null');
    f.lookups.length = 0;
    assert.equal((await peopleNames(f.env.DB, [null, undefined])).size, 0);
    assert.equal(f.lookups.length, 0, 'no ids, no read');
    const broken = { prepare: () => { throw new Error('unavailable'); } };
    assert.deepEqual([...(await peopleNames(broken, [MEMBER])).entries()], [[MEMBER, null]]);
  } finally {
    f.db.close();
  }
});
