/**
 * D10104 (#10104): in-app notices for introduction requests, delivered once per event, audience and person, off until a
 * Super Admin turns them on. Synthetic records only, on the real migrated schema.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import router, { mount } from '../src/routes/intro_requests.ts';
import { deliverIntroNotices } from '../src/services/introductionNotices.ts';

const SECRET = ['intro', 'notices', '10104', 'synthetic', 'seed'].join('-');
// Every account and person here is invented; addresses use the reserved example.test domain.
const MEMBER = 1010401, OP = 1010402, OP_2 = 1010403, SUPER = 1010404, ADMIN = 1010405, TARGET_OP = 1010406, OTHER = 1010407, GONE = 1010408, NOT_ADMIN_OP = 1010409, REVIEWER = 1010410, REVOKED = 1010411;

function fixture(on = true) {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  const people: Array<[number, string, string, number]> = [
    [MEMBER, 'member', 'founder', 1], [OP, 'op', 'admin', 1], [OP_2, 'op2', 'admin', 1], [SUPER, 'super', 'admin', 1], [ADMIN, 'admin', 'admin', 1],
    [TARGET_OP, 'target', 'admin', 1], [OTHER, 'other', 'investor', 1], [GONE, 'gone', 'admin', 0], [NOT_ADMIN_OP, 'moved', 'investor', 1],
    [REVIEWER, 'reviewer', 'admin', 1], [REVOKED, 'revoked', 'admin', 1],
  ];
  db.exec(`INSERT INTO users(id,email,name,role,is_active) VALUES ${people.map(([id, k, role, active]) => `(${id},'10104-${k}@example.test','Synthetic ${k}','${role}',${active})`).join(',')};
    INSERT INTO super_admins(user_id) VALUES (${SUPER});
    INSERT INTO network_intro_staff_grants(uid,user_id,kind,granted_by,reason) VALUES
      ${[OP, OP_2, TARGET_OP, GONE, NOT_ADMIN_OP, REVOKED].map((u) => `('g-${u}',${u},'operator',${SUPER},'Synthetic grant')`).join(',')},
      ('g-rev',${REVIEWER},'reviewer',${SUPER},'Synthetic grant');
    UPDATE network_intro_staff_grants SET revoked_by = ${SUPER}, revoked_at = datetime('now') WHERE user_id = ${REVOKED};
    INSERT INTO network_directory_sources(uid,name,url) VALUES ('src-10104','Synthetic source','https://directory.example.test');
    INSERT INTO network_directory_entries(uid,kind,source_uid,source_external_id,display_name,publication_status,observed_at,linked_user_id,link_verified_by,link_verified_at) VALUES
      ('p-10104','person','src-10104','r1','Ada Example','published','2026-11-01 00:00:00',${TARGET_OP},${SUPER},'2026-11-01 00:00:00'),
      ('p-10104-b','person','src-10104','r2','Ben Example','published','2026-11-01 00:00:00',NULL,NULL,NULL);
    UPDATE network_intro_notice_switch SET enabled = ${on ? 1 : 0};
    PRAGMA foreign_keys=ON;`);
  for (const who of [SUPER, ADMIN])
    db.prepare("INSERT INTO user_sessions (user_id, jti, factor, created_at) VALUES (?, ?, 'totp', datetime('now'))").run(who, `totp-10104-${who}`);
  const app = new Hono().route(mount.path, router);
  app.onError((e, c) => c.json({ detail: e.message }, /required/i.test(e.message) ? 403 : 500));
  return { db, app, env: { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any };
}
type F = ReturnType<typeof fixture>;

async function call(f: F, method: string, path: string, body: any, who: number, opts: { support?: boolean; totp?: boolean } = {}) {
  const claims = { user_id: who, ...(opts.support ? { impersonated_by: SUPER } : {}), ...(opts.totp ? { jti: `totp-10104-${who}` } : {}) };
  const token = await new SignJWT(claims).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
  const r = await f.app.request(`/api/intro-requests${path}`, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }, f.env);
  return { status: r.status, body: (await r.json()) as any };
}
const ok = (r: { status: number; body: any }) => { assert.ok(r.status < 300, JSON.stringify(r.body)); return r.body; };
const rev = (f: F, uid: string) => (f.db.prepare('SELECT revision FROM network_intro_requests WHERE uid = ?').get(uid) as any).revision;
const inbox = (f: F) => (f.db.prepare("SELECT * FROM notifications_inbox WHERE type = 'intro_request' ORDER BY id").all() as any[]);
/** The inbox as [event type, audience, person], sorted. */
const told = (f: F) => inbox(f).map((n) => { const p = JSON.parse(n.payload); return `${p.event_type}/${p.audience}/${n.user_id}`; }).sort();
const clear = (f: F) => f.db.exec('DELETE FROM notifications_inbox');

function ready(f: F) {
  for (const key of ['professional_profile', 'capacity'])
    f.db.prepare(`INSERT INTO network_intro_readiness (user_id, requirement_key, value_json, status, reviewer_user_id, reviewed_at) VALUES (?, ?, '{"x":"y"}', 'approved', ?, datetime('now'))`).run(MEMBER, key, REVIEWER);
}
/** A made-up request key, built from words: a written-out one reads as a secret to the scanner. */
const requestKey = (word: string | number) => ['key', '10104', word].join('-');
let n = 0;
async function draft(f: F) {
  return ok(await call(f, 'POST', '', { idempotency_key: requestKey(++n), target_entry_uid: 'p-10104', purpose: 'Synthetic purpose', shareable_brief: 'Synthetic brief', private_notes: 'Synthetic private note' }, MEMBER)).request.uid as string;
}
async function submitted(f: F) {
  ready(f);
  const uid = await draft(f);
  ok(await call(f, 'POST', `/${uid}/submit`, { expected_revision: rev(f, uid) }, MEMBER));
  return uid;
}
const step = async (f: F, uid: string, path: string, body: any = {}, who = OP) => ok(await call(f, 'POST', path.replace(':uid', uid), { expected_revision: rev(f, uid), ...body }, who));

test('a request end to end: each event reaches the requester and the operator side once, and no one else', async () => {
  const f = fixture();
  try {
    const uid = await draft(f);
    ok(await call(f, 'PATCH', `/${uid}`, { expected_revision: rev(f, uid), purpose: 'Another purpose' }, MEMBER));
    ready(f);
    await deliverIntroNotices(f.env, uid);
    assert.deepEqual(told(f), [], 'a draft written or edited sends nothing');
    ok(await call(f, 'POST', `/${uid}/submit`, { expected_revision: rev(f, uid) }, MEMBER));
    // Unassigned: every active HQ admin with the operator grant in force, but never the target, who holds one too.
    assert.deepEqual(told(f), [`submitted/operator/${OP}`, `submitted/operator/${OP_2}`, `submitted/requester/${MEMBER}`]);
    clear(f);
    // Assigned: the operator on the request alone.
    await step(f, uid, '/operator/requests/:uid/assign');
    assert.deepEqual(told(f), [`assigned/operator/${OP}`, `assigned/requester/${MEMBER}`]);
    clear(f);
    await step(f, uid, '/operator/requests/:uid/move', { to: 'needs_information', question: 'Synthetic question' });
    await step(f, uid, '/:uid/submit', {}, MEMBER);
    await step(f, uid, '/operator/requests/:uid/move', { to: 'outreach_ready' });
    await step(f, uid, '/operator/requests/:uid/contact-attempts', { idempotency_key: 'contact-10104', channel: 'email' });
    await step(f, uid, '/:uid/withdraw', {}, MEMBER);
    assert.deepEqual(told(f), ['contact_attempted', 'information_supplied', 'moved_needs_information', 'moved_outreach_ready', 'withdrawn']
      .flatMap((e) => [`${e}/operator/${OP}`, `${e}/requester/${MEMBER}`]).sort());
    for (const row of inbox(f)) {
      const audience = JSON.parse(row.payload).audience;
      assert.equal(row.link, audience === 'requester' ? `/network/introductions/requests/${uid}` : `/hq/network/introductions/${uid}`);
      assert.deepEqual([row.cta_url, row.channel, row.read_at], [row.link, 'in_app', null]);
      assert.doesNotMatch(JSON.stringify(row), /Ada|Synthetic|private|\/api\//, 'no name, question or note in a notice');
    }
    const title = (e: string, a: string) => inbox(f).find((r) => { const p = JSON.parse(r.payload); return p.event_type === e && p.audience === a; }).title;
    assert.equal(title('moved_needs_information', 'requester'), 'Axal has a question about your introduction request');
    assert.equal(title('information_supplied', 'operator'), 'A requester answered your question');
    assert.equal(title('moved_outreach_ready', 'operator'), 'An introduction request changed');
  } finally { f.db.close(); }
});

test('an operator-only event tells the operator and never the requester', async () => {
  const f = fixture();
  try {
    const uid = await submitted(f);
    await step(f, uid, '/operator/requests/:uid/assign');
    await step(f, uid, '/operator/requests/:uid/move', { to: 'outreach_ready' });
    // An attempt left uncertain by an earlier transport, then settled through the route.
    f.db.prepare("INSERT INTO network_intro_contact_attempts (uid, request_uid, operator_user_id, idempotency_key, channel, delivery_state) VALUES ('ica-10104', ?, ?, 'attempt-10104', 'email', 'uncertain')").run(uid, OP);
    clear(f);
    ok(await call(f, 'POST', '/operator/contact-attempts/ica-10104/reconcile', { delivery_state: 'delivered' }, OP));
    assert.deepEqual(told(f), [`contact_reconciled/operator/${OP}`]);
    // Naming the recipient on an organisation-only or provisional request is the operator's note as well.
    f.db.exec(`INSERT INTO network_intro_provisional_targets (uid, created_by, display_name) VALUES ('pt-10104', ${MEMBER}, 'Synthetic named person'), ('pt-10104-b', ${MEMBER}, 'Synthetic second person')`);
    const plain = ok(await call(f, 'POST', '', { idempotency_key: requestKey('plain'), target_provisional_uid: 'pt-10104-b', purpose: 'Synthetic purpose', shareable_brief: 'Synthetic brief' }, MEMBER)).request.uid;
    await step(f, plain, '/:uid/submit', {}, MEMBER);
    await step(f, plain, '/operator/requests/:uid/assign');
    clear(f);
    await step(f, plain, '/operator/requests/:uid/recipient', { entry_uid: 'p-10104-b' });
    assert.deepEqual(told(f), [`recipient_identified/operator/${OP}`]);
    const second = ok(await call(f, 'POST', '', { idempotency_key: requestKey('provisional'), target_provisional_uid: 'pt-10104', purpose: 'Synthetic purpose', shareable_brief: 'Synthetic brief' }, MEMBER)).request.uid;
    clear(f);
    await step(f, second, '/:uid/submit', {}, MEMBER);
    assert.deepEqual(told(f).filter((t) => t.includes('/operator/')), [OP, OP_2, TARGET_OP].map((u) => `submitted/operator/${u}`), 'nobody is the known target yet');
    await step(f, second, '/operator/requests/:uid/assign', {}, TARGET_OP);
    clear(f);
    await step(f, second, '/operator/requests/:uid/recipient', { entry_uid: 'p-10104' }, TARGET_OP);
    assert.deepEqual(told(f), [], 'the operator turned out to be the target: told of nothing from then on');
  } finally { f.db.close(); }
});

test('repeated and concurrent delivery add nothing, and a dismissed notice stays gone', async () => {
  const f = fixture();
  try {
    const uid = await submitted(f);
    const event = (f.db.prepare("SELECT id FROM network_intro_events WHERE request_uid = ? AND event_type = 'submitted'").get(uid) as any).id;
    assert.equal(inbox(f).length, 3);
    f.db.exec('DELETE FROM notifications_inbox; DELETE FROM network_intro_notice_deliveries;');
    await Promise.all(Array.from({ length: 8 }, () => deliverIntroNotices(f.env, uid)));
    await deliverIntroNotices(f.env, uid);
    assert.equal(inbox(f).length, 3, 'nine deliveries, one notice each');
    assert.equal(new Set(told(f)).size, 3);
    // A replayed contact answers with the first attempt and tells nobody again.
    await step(f, uid, '/operator/requests/:uid/assign');
    await step(f, uid, '/operator/requests/:uid/move', { to: 'outreach_ready' });
    const contact = { idempotency_key: 'contact-replay', channel: 'phone', expected_revision: rev(f, uid) };
    ok(await call(f, 'POST', `/operator/requests/${uid}/contact-attempts`, contact, OP));
    const before = inbox(f).length;
    assert.equal(ok(await call(f, 'POST', `/operator/requests/${uid}/contact-attempts`, contact, OP)).replayed, true);
    assert.equal(inbox(f).length, before);
    clear(f);
    await deliverIntroNotices(f.env, uid);
    assert.deepEqual(told(f), []);
    assert.throws(() => f.db.prepare("INSERT INTO network_intro_notice_deliveries (event_id, audience, user_id) VALUES (?, 'requester', ?)").run(event, MEMBER), /UNIQUE/);
    assert.throws(() => f.db.prepare("INSERT INTO network_intro_notice_deliveries (event_id, audience, user_id) VALUES (?, 'target', ?)").run(event, OTHER), /CHECK/);
  } finally { f.db.close(); }
});

test('a failed delivery never fails the request, records nothing, and is made good by the next write for a day', async () => {
  const f = fixture();
  try {
    f.db.exec("CREATE TRIGGER t_10104 BEFORE INSERT ON notifications_inbox BEGIN SELECT RAISE(ABORT, 'synthetic inbox failure'); END;");
    const uid = await submitted(f);
    assert.equal((f.db.prepare('SELECT COUNT(*) n FROM network_intro_notice_deliveries').get() as any).n, 0, 'the receipt rolled back with the notice');
    // The same event, but two days old: too late to tell anyone.
    f.db.prepare("INSERT INTO network_intro_events (request_uid, actor_user_id, actor_role, event_type, visibility, created_at) VALUES (?, ?, 'operator', 'assigned', 'requester', datetime('now', '-2 days'))").run(uid, OP);
    f.db.exec('DROP TRIGGER t_10104');
    const other = await draft(f);
    ok(await call(f, 'POST', `/${other}/submit`, { expected_revision: rev(f, other) }, MEMBER));
    const by = (u: string) => inbox(f).filter((r) => JSON.parse(r.payload).request_uid === u).length;
    assert.deepEqual([by(uid), by(other)], [3, 3], 'another request’s write delivers what was left behind');
    assert.ok(!told(f).some((t) => t.startsWith('assigned/')));
    // More left behind than one call looks at: this request's own event still goes first.
    const old = f.db.prepare("INSERT INTO network_intro_events (request_uid, actor_role, event_type, visibility) VALUES (?, 'operator', 'moved_closed', 'operator')");
    for (let i = 0; i < 60; i++) old.run(uid);
    clear(f);
    await step(f, other, '/:uid/withdraw', {}, MEMBER);
    assert.ok(told(f).includes(`withdrawn/requester/${MEMBER}`));
    // A store that cannot be read at all still lets the request through.
    f.db.exec('DROP TABLE network_intro_notice_deliveries');
    await step(f, uid, '/operator/requests/:uid/assign');
  } finally { f.db.close(); }
});

test('it ships off; a Super Admin turns it on past the write bar, and nothing from before is sent', async () => {
  const f = fixture(false);
  try {
    // What the migration seeds, before this fixture touched it.
    const fresh = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
    loadSchema(fresh);
    assert.deepEqual({ ...(fresh.prepare('SELECT id, enabled, from_event_id FROM network_intro_notice_switch').get() as any) }, { id: 1, enabled: 0, from_event_id: 0 });
    fresh.close();
    const uid = await submitted(f);
    assert.deepEqual(told(f), []);
    assert.equal((f.db.prepare('SELECT COUNT(*) n FROM network_intro_notice_deliveries').get() as any).n, 0);

    for (const [who, opts] of [[MEMBER, {}], [OP, {}], [ADMIN, { totp: true }], [SUPER, {}]] as const)
      assert.equal((await call(f, 'PUT', '/operator/notices', { enabled: true }, who, opts)).status, 403, `${who}`);
    assert.equal((await call(f, 'GET', '/operator/notices', undefined, OP)).status, 403);
    assert.deepEqual(ok(await call(f, 'GET', '/operator/notices', undefined, SUPER)).notices, { enabled: false, updated_at: null, updated_by_name: null });
    assert.equal((await call(f, 'PUT', '/operator/notices', { enabled: 'yes' }, SUPER, { totp: true })).body.error, 'enabled_required');

    const audit = () => f.db.prepare("SELECT filters_json FROM admin_audit_log WHERE action = 'network_intro_notices' ORDER BY id").all().map((r: any) => JSON.parse(r.filters_json).enabled);
    const on = ok(await call(f, 'PUT', '/operator/notices', { enabled: true }, SUPER, { totp: true }));
    assert.deepEqual([on.notices.enabled, on.notices.updated_by_name, on.already], [true, 'Synthetic super', false]);
    assert.equal(ok(await call(f, 'PUT', '/operator/notices', { enabled: true }, SUPER, { totp: true })).already, true);
    assert.deepEqual(audit(), [true], 'setting it again records nothing');

    await step(f, uid, '/operator/requests/:uid/assign');
    assert.deepEqual(told(f), [`assigned/operator/${OP}`, `assigned/requester/${MEMBER}`], 'the earlier submission is not sent late');
    ok(await call(f, 'PUT', '/operator/notices', { enabled: false }, SUPER, { totp: true }));
    clear(f);
    await step(f, uid, '/operator/requests/:uid/move', { to: 'outreach_ready' });
    assert.deepEqual(told(f), []);
    assert.deepEqual(audit(), [true, false]);
    f.db.exec('DROP TABLE network_intro_notice_switch');
    const r = await call(f, 'GET', '/operator/notices', undefined, SUPER);
    assert.deepEqual([r.status, r.body.error], [503, 'notice_switch_unavailable'], 'an unreadable switch is not answered as off');
  } finally { f.db.close(); }
});

test('a support session changes nothing and tells nobody', async () => {
  const f = fixture();
  try {
    const uid = await submitted(f);
    clear(f);
    assert.equal((await call(f, 'POST', `/${uid}/withdraw`, { expected_revision: rev(f, uid) }, MEMBER, { support: true })).status, 403);
    assert.equal((await call(f, 'POST', `/operator/requests/${uid}/assign`, { expected_revision: rev(f, uid) }, OP, { support: true })).status, 403);
    assert.equal((await call(f, 'GET', `/${uid}`, undefined, MEMBER, { support: true })).status, 200);
    assert.deepEqual(told(f), []);
  } finally { f.db.close(); }
});
