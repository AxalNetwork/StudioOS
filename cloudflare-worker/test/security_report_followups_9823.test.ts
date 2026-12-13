/** D9823 mounted Worker coverage over a migrated, synthetic database. */
import test, { after } from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';
import worker from '../src/index.ts';
import { fileReport } from '../src/services/securityReports.ts';
import type { Env } from '../src/types.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { memKV } from './_mem_kv.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

const secret = 'security-report-fixture-only-'.repeat(3);
const reporter = 31, neighbour = 32, superAdmin = 41, plainAdmin = 42, staleAdmin = 43, magicAdmin = 44;
const reportPath = '/api/help/security-reports';
const inboxPath = '/api/admin/security/reports';
const observation = 'Synthetic observation about a profile setting.';
const note = 'Synthetic follow-up for the person who filed this.';
const missingUid = `sec_${'f'.repeat(20)}`;
const signFixture = (claims: Record<string, unknown>) => new SignJWT(claims).setProtectedHeader({ alg: 'HS256' })
  .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(secret));

async function fixture(t: TestContext) {
  const db = migratedDatabase();
  t.after(() => db.close());
  const actors = [
    { id: reporter, role: 'founder', name: 'River Fern' },
    { id: neighbour, role: 'investor', name: 'Robin Finch' },
    { id: superAdmin, role: 'admin', name: 'Alex Fern' },
    { id: plainAdmin, role: 'admin', name: 'Emil Park' },
    { id: staleAdmin, role: 'admin', name: 'Terry Moss' },
    { id: magicAdmin, role: 'admin', name: 'Sage Lane' },
  ];
  const user = db.prepare('INSERT INTO users (id, uid, role, name, email, is_active) VALUES (?, ?, ?, ?, ?, 1)');
  const session = db.prepare("INSERT INTO user_sessions (user_id, jti, factor, assurance_level, created_at) VALUES (?, ?, ?, 'totp', datetime('now', ?))");
  const tokens = new Map<number, string>();
  await Promise.all(actors.map(async (actor) => {
    const jti = `security-fixture-${actor.id}`;
    user.run(actor.id, `fixture-${actor.id}`, actor.role, actor.name, `fixture-${actor.id}@example.invalid`);
    session.run(actor.id, jti, actor.id === magicAdmin ? 'magic_link' : 'totp', actor.id === staleAdmin ? '-1 day' : '-1 second');
    tokens.set(actor.id, await signFixture({ user_id: actor.id, jti }));
  }));
  const grant = db.prepare('INSERT INTO super_admins (user_id) VALUES (?)');
  for (const id of [superAdmin, staleAdmin, magicAdmin]) grant.run(id);

  const env = { DB: d1Over(db), JWT_SECRET: secret, ENVIRONMENT: 'development', APP_URL: 'https://unit.test', RATE_LIMITS: memKV(), TOKENS: memKV() } as unknown as Env;
  const outbound = t.mock.method(globalThis, 'fetch', async () => new Response('{}', { status: 599 }));
  async function call(who: number | string | null, method: string, path: string, body?: unknown, bindings = env) {
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil(p: Promise<unknown>) { pending.push(p); }, passThroughOnException() {} } as ExecutionContext;
    const token = typeof who === 'string' ? who : who === null ? undefined : tokens.get(who);
    const headers = { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) };
    const url = new URL(path, bindings.APP_URL ?? 'https://unit.test');
    const res = await worker.fetch(new Request(url, { method, headers, body: JSON.stringify(body) }), bindings, ctx);
    await Promise.all(pending);
    const text = await res.text();
    return { status: res.status, body: JSON.parse(text), text };
  }
  async function file(who = reporter) {
    const filed = await call(who, 'POST', reportPath, { affected: 'Synthetic settings', what_happened: observation });
    assert.equal(filed.status, 201, filed.text);
    return filed.body.uid as string;
  }
  return { db, env, call, file, outbound };
}

after(removeMigratedDatabases);

test('HQ projects the answerer name, and severity requires the write bar and an audit', async (t) => {
  const h = await fixture(t);
  const uid = await h.file();
  const suffix = `${inboxPath}/${uid}`;
  const read = async () => (await h.call(superAdmin, 'GET', inboxPath)).body.items[0];
  const initial = await read();
  assert.deepEqual({ answered_by: initial.answered_by, severity: initial.severity }, { answered_by: null, severity: null });
  assert.equal((await h.call(staleAdmin, 'PATCH', `${suffix}/severity`, { severity: 'high' })).body.code, 'step_up_required');
  assert.equal((await h.call(plainAdmin, 'PATCH', `${suffix}/severity`, { severity: 'high' })).status, 403);
  assert.equal((await h.call(magicAdmin, 'PATCH', `${suffix}/severity`, { severity: 'high' })).status, 403);
  assert.equal((await h.call(superAdmin, 'PATCH', `${suffix}/severity`, null)).body.error, 'body_not_object');
  assert.equal((await h.call(superAdmin, 'PATCH', `${suffix}/severity`, { severity: 'Critical' })).body.code, 'bad_severity');
  const absent = await h.call(superAdmin, 'PATCH', `${inboxPath}/${missingUid}/severity`, { severity: 'critical' });
  assert.deepEqual([absent.status, absent.body.code], [404, 'not_found']);
  assert.deepEqual(h.db.prepare("SELECT severity FROM security_reports WHERE uid = ?").get(uid)?.severity, null);
  assert.equal(h.db.prepare("SELECT count(*) AS n FROM admin_audit_log WHERE action = 'security_report.severity_changed'").get()?.n, 0);

  assert.equal((await h.call(superAdmin, 'PATCH', suffix, { status: 'acknowledged' })).status, 200);
  const result = await h.call(superAdmin, 'PATCH', `${suffix}/severity`, { severity: 'critical' });
  assert.deepEqual([result.status, result.body], [200, { ok: true, uid, severity: 'critical' }]);
  const updated = await read();
  assert.deepEqual([updated.answered_by, updated.severity], ['Alex Fern', 'critical']);
  const audit = h.db.prepare("SELECT admin_user_id, filters_json FROM admin_audit_log WHERE action = 'security_report.severity_changed'").all();
  assert.deepEqual(audit.map((row) => [row.admin_user_id, JSON.parse(String(row.filters_json))]), [[superAdmin, { report: uid, severity: 'critical' }]]);
});

test('HQ note stays encrypted, requires the write bar, and only its reporter can read it', async (t) => {
  const h = await fixture(t);
  const uid = await h.file();
  const sibling = await h.file(neighbour);
  const suffix = `${inboxPath}/${uid}/note`;
  assert.equal((await h.call(staleAdmin, 'PATCH', suffix, { note })).body.code, 'step_up_required');
  assert.equal((await h.call(plainAdmin, 'PATCH', suffix, { note })).status, 403);
  assert.equal((await h.call(magicAdmin, 'PATCH', suffix, { note })).status, 403);
  assert.equal((await h.call(superAdmin, 'PATCH', suffix, [])).body.error, 'body_not_object');
  assert.deepEqual(await h.call(superAdmin, 'PATCH', suffix, { note: '  ' }).then((r) => [r.status, r.body.code]), [400, 'bad_note']);
  assert.deepEqual(await h.call(superAdmin, 'PATCH', suffix, { note: 'x'.repeat(2001) }).then((r) => [r.status, r.body.code]), [400, 'bad_note']);
  assert.equal(h.db.prepare('SELECT hq_note_enc FROM security_reports WHERE uid = ?').get(uid)?.hq_note_enc, null);
  const saved = await h.call(superAdmin, 'PATCH', suffix, { note: `  ${note}  ` });
  assert.deepEqual([saved.status, saved.body], [200, { ok: true, uid }]);
  const stored = h.db.prepare('SELECT hq_note_enc, hq_note_at FROM security_reports WHERE uid = ?').get(uid);
  assert.match(String(stored?.hq_note_enc), /^v1\./);
  assert.doesNotMatch(String(stored?.hq_note_enc), /Synthetic follow-up/);
  const mine = await h.call(reporter, 'GET', `${reportPath}/mine`);
  assert.deepEqual(mine.body.items.map((r: any) => [r.uid, r.hq_note, r.hq_note_at, r.hq_note_unreadable]), [[uid, note, stored?.hq_note_at, false]]);
  const other = await h.call(neighbour, 'GET', `${reportPath}/mine?user_id=${reporter}`);
  assert.deepEqual(other.body.items.map((r: any) => [r.uid, r.hq_note, r.hq_note_at, r.hq_note_unreadable]), [[sibling, null, null, false]]);
  const supportToken = await signFixture({ user_id: reporter, impersonated_by: superAdmin });
  const support = await h.call(supportToken, 'GET', `${reportPath}/mine`);
  assert.deepEqual([support.status, support.body.code], [403, 'support_session_refused']);
  const inbox = await h.call(superAdmin, 'GET', inboxPath);
  assert.equal(inbox.body.items.some((item: any) => 'hq_note' in item), false);
  const audit = h.db.prepare("SELECT admin_user_id, filters_json FROM admin_audit_log WHERE action = 'security_report.note_recorded'").all();
  assert.deepEqual(audit.map((row) => [row.admin_user_id, JSON.parse(String(row.filters_json))]), [[superAdmin, { report: uid }]]);

  h.db.prepare("UPDATE security_reports SET hq_note_enc = 'unreadable' WHERE uid = ?").run(uid);
  const damaged = (await h.call(reporter, 'GET', `${reportPath}/mine`)).body.items[0];
  assert.deepEqual([damaged.hq_note, damaged.hq_note_at, damaged.hq_note_unreadable, damaged.unreadable], [null, stored?.hq_note_at, true, false]);
  const branchOrigin = 'https://synthetic-branch.axal.vc';
  const branch = await h.call(reporter, 'GET', `${reportPath}/mine`, undefined, {
    ...h.env, BRANCH_CODE: 'synthetic-branch', APP_URL: branchOrigin, PUBLIC_BASE_URL: branchOrigin,
    OAUTH_CALLBACK_BASE_URL: branchOrigin, PUBLIC_MARKETING_URL: branchOrigin,
  });
  assert.deepEqual([branch.status, branch.body.code], [409, 'hq_only']);
});

test('an audit refusal rolls back the report write', async (t) => {
  const h = await fixture(t);
  const uid = await h.file();
  h.db.exec(`CREATE TRIGGER fixture_refuse_severity_audit BEFORE INSERT ON admin_audit_log
    WHEN NEW.action = 'security_report.severity_changed' BEGIN SELECT RAISE(ABORT, 'test audit refusal'); END;`);
  const result = await h.call(superAdmin, 'PATCH', `${inboxPath}/${uid}/severity`, { severity: 'high' });
  assert.notEqual(result.status, 200);
  assert.equal(h.db.prepare('SELECT severity FROM security_reports WHERE uid = ?').get(uid)?.severity, null);
});

test('#9820: a status move whose audit is refused leaves the report and its dates unchanged', async (t) => {
  const h = await fixture(t);
  const uid = await h.file();
  const before = h.db.prepare('SELECT status, answered_by, acknowledged_at, updated_at FROM security_reports WHERE uid = ?').get(uid);
  h.db.exec(`CREATE TRIGGER fixture_refuse_status_audit BEFORE INSERT ON admin_audit_log
    WHEN NEW.action = 'security_report.status_changed' BEGIN SELECT RAISE(ABORT, 'test audit refusal'); END;`);
  const refused = await h.call(superAdmin, 'PATCH', `${inboxPath}/${uid}`, { status: 'acknowledged' });
  assert.notEqual(refused.status, 200, refused.text);
  assert.deepEqual(h.db.prepare('SELECT status, answered_by, acknowledged_at, updated_at FROM security_reports WHERE uid = ?').get(uid), before);
  h.db.exec('DROP TRIGGER fixture_refuse_status_audit');
  const moved = await h.call(superAdmin, 'PATCH', `${inboxPath}/${uid}`, { status: 'acknowledged' });
  assert.equal(moved.status, 200, moved.text);
  assert.deepEqual(moved.body, { ok: true, uid, status: 'acknowledged' });
  const audit = h.db.prepare("SELECT admin_user_id, filters_json FROM admin_audit_log WHERE action = 'security_report.status_changed'").all();
  assert.deepEqual(audit.map((row) => [row.admin_user_id, JSON.parse(String(row.filters_json))]), [[superAdmin, { report: uid, status: 'acknowledged' }]]);
  const missing = await h.call(superAdmin, 'PATCH', `${inboxPath}/${missingUid}`, { status: 'acknowledged' });
  assert.equal(missing.status, 404, missing.text);
  assert.equal(h.db.prepare("SELECT count(*) AS n FROM admin_audit_log WHERE action = 'security_report.status_changed'").get()?.n, 1);
});

function pinSqlClock(db: DatabaseSync, t: TestContext) {
  const clock = new DatabaseSync(':memory:');
  t.after(() => clock.close());
  const now = String(clock.prepare("SELECT datetime('now') AS at").get()?.at);
  db.function('datetime', { varargs: true, deterministic: true }, (...args) => {
    const values = args.length ? args.map((a) => a === 'now' ? now : a) : [now];
    return clock.prepare(`SELECT datetime(${values.map(() => '?').join(', ')}) AS at`).get(...values)?.at ?? null;
  });
}

test('the caller count and atomic cap share the exact rolling window', async (t) => {
  const h = await fixture(t);
  pinSqlClock(h.db, t);
  const read = async (who = reporter) => (await h.call(who, 'GET', `${reportPath}/mine`)).body;
  const count = async (who = reporter) => { const r = await read(who); return [r.submitted_last_24h, r.submission_limit]; };
  assert.deepEqual(await count(), [0, 5]);
  const seed = h.db.prepare("INSERT INTO security_reports (uid,user_id,affected,what_enc,created_at) VALUES (?,?,'Synthetic','v1.fixture',datetime('now', ?))");
  const boundary = [
    [reporter, '-1 day'], [reporter, '-86401 seconds'], [reporter, '+1 second'],
    [reporter, '-86399 seconds'], [reporter, '-2 hours'], [reporter, '-1 hour'], [reporter, '-1 second'], [neighbour, '-1 second'],
  ] as const;
  for (const [i, [owner, at]] of boundary.entries()) seed.run(`sec_${String(i).padStart(20, '0')}`, owner, at);
  assert.deepEqual(await count(), [4, 5]);
  const data = { affected: 'Synthetic settings', what: observation, how: null };
  const concurrent = await Promise.all([fileReport(h.env, reporter, data), fileReport(h.env, reporter, data)]);
  assert.deepEqual(concurrent.map((r) => r.ok).sort(), [false, true]);
  assert.deepEqual(await count(), [5, 5]);
  const refused = await h.call(reporter, 'POST', reportPath, { affected: 'Synthetic settings', what_happened: observation });
  assert.deepEqual([refused.status, refused.body.code], [429, 'too_many']);
  assert.deepEqual(await count(neighbour), [1, 5]);
});

test('report Events admit an HQ Super Admin and carry only this reference’s audit metadata', async (t) => {
  const h = await fixture(t);
  const uid = await h.file();
  const sibling = await h.file(neighbour);
  const url = `${inboxPath}/${uid}/events`;
  assert.deepEqual((await h.call(staleAdmin, 'GET', url)).body, { items: [], complete: true });
  assert.equal((await h.call(plainAdmin, 'GET', url)).status, 403);
  assert.equal((await h.call(reporter, 'GET', url)).status, 403);
  assert.equal((await h.call(superAdmin, 'GET', `${inboxPath}/${missingUid}/events`)).status, 404);
  const unrelated = 'other_00000000000000000000';
  h.db.prepare("INSERT INTO security_reports (uid,user_id,affected,what_enc) VALUES (?,?,'Synthetic','v1.fixture')").run(unrelated, reporter);
  assert.equal((await h.call(superAdmin, 'GET', `${inboxPath}/${unrelated}/events`)).status, 404);
  await h.call(superAdmin, 'PATCH', `${inboxPath}/${uid}`, { status: 'acknowledged' });
  await h.call(superAdmin, 'PATCH', `${inboxPath}/${uid}/severity`, { severity: 'medium' });
  await h.call(superAdmin, 'PATCH', `${inboxPath}/${uid}/note`, { note });
  await h.call(superAdmin, 'PATCH', `${inboxPath}/${sibling}`, { status: 'resolved' });
  const audit = h.db.prepare('INSERT INTO admin_audit_log (admin_user_id,action,filters_json) VALUES (?,?,?)');
  audit.run(superAdmin, 'fixture_unrelated', JSON.stringify({ report: uid, note }));
  audit.run(superAdmin, 'security_report.status_changed', '{invalid');
  const events = await h.call(staleAdmin, 'GET', url);
  assert.deepEqual(events.body.items.map((r: any) => [r.action, r.actor_name, r.status, r.severity]), [
    ['security_report.note_recorded', 'Alex Fern', null, null],
    ['security_report.severity_changed', 'Alex Fern', null, 'medium'],
    ['security_report.status_changed', 'Alex Fern', 'acknowledged', null],
  ]);
  assert.equal(events.body.items.every((r: any) => typeof r.at === 'string' && typeof r.id === 'number'), true);
  assert.equal(events.body.complete, true);
  assert.doesNotMatch(events.text, /Synthetic observation|Synthetic follow-up/);
});

test('filing and HQ changes keep report content out of support and send no move notifications', async (t) => {
  const h = await fixture(t);
  const uid = await h.file();
  const bells = h.db.prepare('SELECT user_id,kind,title,body,link FROM notifications ORDER BY id');
  const filed = bells.all();
  const first = await h.call(superAdmin, 'PATCH', `${inboxPath}/${uid}/severity`, { severity: 'low' });
  const second = await h.call(superAdmin, 'PATCH', `${inboxPath}/${uid}/note`, { note });
  const third = await h.call(superAdmin, 'PATCH', `${inboxPath}/${uid}`, { status: 'closed' });
  assert.deepEqual([first.status, second.status, third.status], [200, 200, 200]);
  const ticket = await h.call(reporter, 'POST', '/api/tickets', {
    title: 'Synthetic security concern', description: observation, type: 'bug', category: 'security',
  });
  assert.equal(ticket.status, 400);
  assert.match(String(ticket.body.error), /security/i);
  assert.equal(h.db.prepare('SELECT count(*) AS n FROM tickets').get()?.n, 0);
  assert.equal(h.outbound.mock.callCount(), 0);
  assert.deepEqual(bells.all(), filed);
  assert.doesNotMatch(JSON.stringify(filed), /Synthetic observation|Synthetic follow-up/);
});
