/**
 * D10171 (#10171) — HQ sends a recorded deletion or return request to a partner firm, once
 * (services/formationPartnerNoticeSend.ts and its three routes), on the full migrated schema.
 *
 * Every firm, person and wording is made up, and the delivery provider is a fake. The route tests run on main's real
 * PARTNER_NOTICE_WORDING, which is null; approved wording exists only in the service calls below.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/formation_notice_send_10171.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import cases from '../src/routes/admin_formation_cases.ts';
import partnerFormation from '../src/routes/partner_formation.ts';
import { listCaseNotices, previewCaseNotice, sendCaseNotice } from '../src/services/formationPartnerNoticeSend.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { grantWriteBar } from './_write_bar_session.mjs';

const SECRET = 'fixture-only-notice-send-key-10171';
const OWNER = 1, OTHER_ADMIN = 2, SUPER = 3, FOUNDER = 10, MEMBER_A = 21, MEMBER_B = 22;
const app = new Hono<any>();
app.route('/cases', cases);
app.route('/p', partnerFormation);
app.onError((e, c) => c.json({ error: e.message }, (AUTH_ERROR_STATUSES[e.message] || 500) as any));

const wording = (kind: string, name: string) => `[Made-up ${kind} for ${name}]`;
const refOf = (text: string) => createHash('sha256').update(text).digest('hex');
const REF = refOf(wording('deletion_request', 'Firm A'));

function fixture() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  const user = db.prepare('INSERT INTO users (id, role, name, email, is_active, founder_id) VALUES (?, ?, ?, ?, 1, NULL)');
  for (const [id, role, name] of [[OWNER, 'admin', 'Owner'], [OTHER_ADMIN, 'admin', 'Other'], [SUPER, 'admin', 'Super'],
    [FOUNDER, 'founder', 'Founder'], [MEMBER_A, 'partner', 'Staff A'], [MEMBER_B, 'partner', 'Staff B']] as const) {
    user.run(id, role, name, `u${id}@example.invalid`);
  }
  db.exec(`DELETE FROM super_admins;
    INSERT INTO formation_cases (id, uid, user_id, intent, track, stage, waiting_on, hq_owner_user_id)
      VALUES (1, 'fc', ${FOUNDER}, 'new_company', 'v2', 'details', 'founder', ${OWNER}), (2, 'fc2', ${FOUNDER}, 'new_company', 'v2', 'details', 'founder', ${OWNER});
    INSERT INTO partners (id, name, email) VALUES (101, 'Firm A', 'a@example.invalid'), (102, 'Firm B', 'b@example.invalid');
    INSERT INTO formation_partners (id, uid, partner_id, status) VALUES (1, 'fp_a', 101, 'verified'), (2, 'fp_b', 102, 'verified');
    INSERT INTO formation_partner_members (formation_partner_id, user_id, role) VALUES (1, ${MEMBER_A}, 'staff'), (2, ${MEMBER_B}, 'staff');
    INSERT INTO formation_case_assignments (id, case_id, formation_partner_id, partner_id, service, state, offered_by, expires_at)
      VALUES (1, 1, 1, 101, 'formation', 'withdrawn', ${OWNER}, '2099-01-01 00:00:00'), (2, 2, 2, 102, 'formation', 'withdrawn', ${OWNER}, '2099-01-01 00:00:00');
    INSERT INTO formation_partner_notices (uid, case_id, assignment_id, formation_partner_id, kind, requested_by, requested_at)
      VALUES ('n1', 1, 1, 1, 'deletion_request', ${OWNER}, '2026-12-01 09:00:00'), ('n2', 2, 2, 2, 'return_request', ${OWNER}, '2026-12-02 09:00:00');`);
  const env = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', FORMATION_PARTNER_ACCESS_ENABLED: 'true' } as any;
  const jti: Record<number, string> = { [OWNER]: grantWriteBar(db, OWNER), [OTHER_ADMIN]: grantWriteBar(db, OTHER_ADMIN) };
  db.exec('DELETE FROM super_admins');
  async function call(method: string, path: string, who: number, body?: any, stepUp = true) {
    const token = await new SignJWT({ user_id: who, ...(stepUp && jti[who] ? { jti: jti[who] } : {}) }).setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const res = await app.request(path, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : JSON.stringify(body) }, env);
    return { status: res.status, body: await res.json() as any };
  }
  /** Everything a send may write. A refusal leaves it as it was. */
  const state = () => JSON.stringify([
    db.prepare('SELECT * FROM formation_partner_notices ORDER BY id').all(), db.prepare('SELECT * FROM formation_case_events ORDER BY id').all(),
    db.prepare('SELECT * FROM formation_cases ORDER BY id').all(),
    db.prepare("SELECT action, filters_json FROM admin_audit_log WHERE action LIKE 'formation_case.%' ORDER BY id").all(),
  ]);
  const audits = (action: string) => db.prepare('SELECT admin_user_id, filters_json FROM admin_audit_log WHERE action = ? ORDER BY id').all(action)
    .map((r: any) => ({ by: r.admin_user_id, ...JSON.parse(r.filters_json) }));
  const row = (uid = 'n1') => ({ ...db.prepare('SELECT delivery, sent_at, acknowledged_at FROM formation_partner_notices WHERE uid = ?').get(uid) }) as any;
  const owner = { id: OWNER, role: 'admin', email: 'u1@example.invalid' } as any;
  return { db, env, call, state, audits, row, owner };
}

/** A fake provider that delivers a key once, however often it is called with it. */
function provider(failures = 0) {
  const calls: string[] = [], delivered = new Map<string, string>();
  return { calls, delivered, deliver: async (d: any) => {
    calls.push(d.idempotency_key);
    if (failures-- > 0) throw new Error('fixture provider down');
    if (!delivered.has(d.idempotency_key)) delivered.set(d.idempotency_key, d.text);
  } };
}

test('today, with no approved wording: requests are listed, no text is shown and every send refuses and writes nothing', async () => {
  const f = fixture();
  const list = await f.call('GET', '/cases/fc/notices', OWNER);
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.equal(list.body.wording, 'pending');
  assert.deepEqual(list.body.notices, [{ uid: 'n1', kind: 'deletion_request', partner: { uid: 'fp_a', name: 'Firm A' }, delivery: 'awaiting_counsel',
    requested_at: '2026-12-01 09:00:00', sent_at: null, acknowledged_at: null }], "this case's request only");
  const preview = await f.call('GET', '/cases/fc/notices/n1/preview', OWNER);
  assert.equal(preview.body.wording, 'pending');
  assert.equal('text' in preview.body || 'wording_ref' in preview.body, false);
  const before = f.state();
  const sent = await f.call('POST', '/cases/fc/notices/n1/send', OWNER, { wording_ref: REF });
  assert.deepEqual([sent.status, sent.body.error], [409, 'notice_wording_pending']);
  // Wording that comes out blank is not wording.
  assert.equal((await sendCaseNotice(f.env, f.owner, 'fc', 'n1', refOf('  '), { wording: () => '  ' }) as any).error, 'notice_wording_pending');
  assert.equal(f.state(), before);
});

test('only the case owner or a Super Admin, after a step-up, and only for a request on that case', async () => {
  const f = fixture();
  const before = f.state();
  const got = async (method: string, path: string, who: number, stepUp = true) => {
    const r = await f.call(method, path, who, method === 'POST' ? { wording_ref: REF } : undefined, stepUp);
    return [r.status, r.body.error];
  };
  for (const [method, path] of [['GET', '/cases/fc/notices'], ['GET', '/cases/fc/notices/n1/preview'], ['POST', '/cases/fc/notices/n1/send']]) {
    assert.deepEqual(await got(method, path, OTHER_ADMIN), [403, 'case_owner_required'], `${method} ${path}`);
    assert.equal((await got(method, path, MEMBER_A))[0], 403, `a partner on ${method} ${path}`);
  }
  assert.deepEqual(await got('POST', '/cases/fc/notices/n1/send', OWNER, false), [403, 'step_up_required']);
  assert.deepEqual(await got('POST', '/cases/fc/notices/n2/send', OWNER), [404, 'notice_not_found'], "another case's request");
  assert.deepEqual([(await f.call('POST', '/cases/fc/notices/n1/send', OWNER)).body.error, (await f.call('POST', '/cases/fc/notices/n1/send', OWNER, [])).body.error], ['invalid_json', 'body_not_object']);
  assert.deepEqual(await got('GET', '/cases/fc/notices/n2/preview', OWNER), [404, 'notice_not_found']);
  assert.deepEqual(await got('GET', '/cases/none/notices', OWNER), [404, 'case_not_found']);
  assert.equal(f.state(), before);
  // Super Admin status is the super_admins row, so a Super Admin who does not own the case may read it.
  f.db.prepare('INSERT INTO super_admins (user_id) VALUES (?)').run(SUPER);
  assert.equal((await got('GET', '/cases/fc/notices', SUPER))[0], 200);
});

test('a read that fails is an error, never an empty list', async () => {
  const f = fixture();
  f.db.exec('ALTER TABLE formation_partner_notices RENAME TO gone');
  const r = await f.call('GET', '/cases/fc/notices', OWNER);
  assert.deepEqual([r.status, r.body.error, 'notices' in r.body], [503, 'formation_notices_unreadable', false]);
});

test('a send goes out once, is audited once, and the firm reads the exact text and acknowledges it as before', async () => {
  const f = fixture();
  const p = provider();
  const deps = { wording, deliver: p.deliver };
  assert.deepEqual((await f.call('GET', '/p/notices', MEMBER_A)).body.notices, [], 'invisible to the firm until it is sent');
  assert.equal((await listCaseNotices(f.env, f.owner, 'fc', deps) as any).wording, 'approved');
  const preview = await previewCaseNotice(f.env, f.owner, 'fc', 'n1', deps) as any;
  assert.deepEqual([preview.text, preview.wording_ref], [wording('deletion_request', 'Firm A'), REF]);

  const before = f.state();
  for (const stale of [undefined, '', REF.slice(0, 8), refOf('older wording')]) {
    assert.equal((await sendCaseNotice(f.env, f.owner, 'fc', 'n1', stale, deps) as any).error, 'notice_wording_changed');
  }
  assert.deepEqual([f.state(), p.calls.length], [before, 0]);

  const sent = await sendCaseNotice(f.env, f.owner, 'fc', 'n1', preview.wording_ref, deps) as any;
  assert.equal(sent.ok, true, JSON.stringify(sent));
  assert.equal(sent.notice.delivery, 'sent');
  assert.match(sent.notice.sent_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  assert.deepEqual([...p.delivered], [['n1', preview.text]]);
  const details = { case_uid: 'fc', notice_uid: 'n1', kind: 'deletion_request', formation_partner_uid: 'fp_a', wording_ref: REF, by_user_id: OWNER };
  assert.deepEqual(f.audits('formation_case.partner_notice_sent'), [{ by: OWNER, ...details }]);
  const events = f.db.prepare("SELECT visibility, actor_user_id, detail_json FROM formation_case_events WHERE kind = 'partner_notice_sent'").all() as any[];
  assert.deepEqual(events.map((e) => [e.visibility, e.actor_user_id, JSON.parse(e.detail_json)]), [['hq_only', OWNER, { ...details, text: preview.text }]]);

  const after = f.state();
  assert.equal((await sendCaseNotice(f.env, f.owner, 'fc', 'n1', REF, deps) as any).error, 'notice_already_sent');
  assert.deepEqual([f.state(), p.calls.length], [after, 1], 'a second send writes nothing and delivers nothing');

  const mine = (await f.call('GET', '/p/notices', MEMBER_A)).body.notices;
  assert.deepEqual(mine.map((n: any) => [n.uid, n.text]), [['n1', preview.text]]);
  assert.deepEqual((await f.call('GET', '/p/notices', MEMBER_B)).body.notices, [], 'only the firm it names');
  assert.equal((await f.call('POST', '/p/notices/n1/acknowledge', MEMBER_A, { note: 'Deleted.' })).status, 200);
  assert.equal((await f.call('POST', '/p/notices/n1/acknowledge', MEMBER_A, {})).body.error, 'notice_acknowledged');
  assert.ok((await listCaseNotices(f.env, f.owner, 'fc', deps) as any).notices[0].acknowledged_at);
});

test('of two sends at once one commits; a case handed to another owner meanwhile is not sent', async () => {
  const f = fixture();
  const p = provider();
  const both = await Promise.all([1, 2].map(() => sendCaseNotice(f.env, f.owner, 'fc', 'n1', REF, { wording, deliver: p.deliver }))) as any[];
  assert.deepEqual(both.map((r) => r.ok ? 'sent' : r.error).sort(), ['notice_already_sent', 'sent']);
  assert.equal(p.delivered.size, 1);
  assert.equal(f.audits('formation_case.partner_notice_sent').length, 1);
  assert.equal(f.db.prepare("SELECT count(*) n FROM formation_case_events WHERE kind = 'partner_notice_sent'").get()!.n, 1);

  // Both sends hold the row before either writes, so only the write's own guard can stop the second.
  const h = fixture();
  let waiting = 0, open: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  const deliver = async () => { if (++waiting === 2) open(); await gate; };
  const raced = await Promise.all([1, 2].map(() => sendCaseNotice(h.env, h.owner, 'fc', 'n1', REF, { wording, deliver }))) as any[];
  assert.deepEqual(raced.map((r) => r.ok ? 'sent' : r.error).sort(), ['notice_already_sent', 'sent']);
  assert.equal(h.audits('formation_case.partner_notice_sent').length, 1);

  const g = fixture();
  const moved = await sendCaseNotice(g.env, g.owner, 'fc', 'n1', REF, { wording, deliver: async () => {
    g.db.exec(`UPDATE formation_cases SET hq_owner_user_id = ${OTHER_ADMIN} WHERE id = 1`);
  } }) as any;
  assert.deepEqual([moved.status, moved.error, g.row().delivery], [409, 'case_moved', 'awaiting_counsel']);
  assert.equal(g.audits('formation_case.partner_notice_sent').length, 0);
});

test('a failed delivery leaves the request unsent, is audited as failed, and a retry delivers once', async () => {
  const f = fixture();
  const p = provider(1);
  const failed = await sendCaseNotice(f.env, f.owner, 'fc', 'n1', REF, { wording, deliver: p.deliver }) as any;
  assert.deepEqual([failed.status, failed.error], [502, 'notice_delivery_failed']);
  assert.deepEqual(f.row(), { delivery: 'awaiting_counsel', sent_at: null, acknowledged_at: null });
  assert.equal(f.audits('formation_case.partner_notice_send_failed').length, 1);
  assert.equal(f.audits('formation_case.partner_notice_sent').length, 0);
  assert.equal((await sendCaseNotice(f.env, f.owner, 'fc', 'n1', REF, { wording, deliver: p.deliver }) as any).ok, true);
  assert.deepEqual([p.calls, p.delivered.size], [['n1', 'n1'], 1]);
});

/** The member's own partner licence row (D5058). */
const licenceRow = (f: any, status: string) => f.db.prepare(`INSERT INTO licences (uid, licence_ref, licence_family, licence_type, holder_type, holder_id, status, created_at)
  VALUES ('lic_a', 'LIC-A', 'user', 'operating_partner', 'user', ?, ?, '2026-01-01')`).run(String(MEMBER_A), status);

test('a member with the partner licence in force, or as a second licence, can read a request, so it is sent', async () => {
  const f = fixture();
  f.db.exec(`UPDATE users SET role = 'founder' WHERE id = ${MEMBER_A}; INSERT INTO account_licences (user_id, licence, source) VALUES (${MEMBER_A}, 'partner', 'admin')`);
  assert.equal((await sendCaseNotice(f.env, f.owner, 'fc', 'n1', REF, { wording }) as any).ok, true);
  assert.deepEqual((await f.call('GET', '/p/notices', MEMBER_A)).body.notices?.map((n: any) => n.uid), ['n1'], 'and the firm really can open it');
  for (const status of ['active', 'renewal_pending']) {
    const g = fixture();
    licenceRow(g, status);
    assert.equal((await sendCaseNotice(g.env, g.owner, 'fc', 'n1', REF, { wording }) as any).ok, true, status);
  }
});

test('a request nobody at the firm could read is not marked sent; a closed case can still send', async () => {
  for (const break_ of [
    (f: any) => { delete f.env.FORMATION_PARTNER_ACCESS_ENABLED; },
    (f: any) => f.db.exec("UPDATE formation_partners SET status = 'suspended' WHERE id = 1"),
    (f: any) => f.db.exec("UPDATE formation_partner_members SET revoked_at = datetime('now') WHERE formation_partner_id = 1"),
    (f: any) => f.db.exec(`UPDATE users SET is_active = 0 WHERE id = ${MEMBER_A}`),
    (f: any) => f.db.exec(`UPDATE users SET role = 'founder' WHERE id = ${MEMBER_A}`),
    (f: any) => f.db.exec(`UPDATE users SET role = 'founder' WHERE id = ${MEMBER_A};
      INSERT INTO account_licences (user_id, licence, source, revoked_at) VALUES (${MEMBER_A}, 'partner', 'admin', datetime('now'))`),
    (f: any) => licenceRow(f, 'suspended'),
  ]) {
    const f = fixture();
    break_(f);
    const before = f.state();
    const p = provider();
    assert.equal((await sendCaseNotice(f.env, f.owner, 'fc', 'n1', REF, { wording, deliver: p.deliver }) as any).error, 'notice_firm_unreachable');
    assert.deepEqual([f.state(), p.calls.length], [before, 0]);
  }
  const f = fixture();
  f.db.exec("UPDATE formation_cases SET closed_at = datetime('now'), close_reason = 'cancelled' WHERE id = 1");
  assert.equal((await sendCaseNotice(f.env, f.owner, 'fc', 'n1', REF, { wording }) as any).ok, true);
});
