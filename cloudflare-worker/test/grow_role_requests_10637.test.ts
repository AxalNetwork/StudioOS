/**
 * D10637-p2 (#10637, HG02) — a role requested from a gap (routes/grow_role_requests.ts, services/roleRequests.ts), on
 * the full migrated schema:
 *   - a draft may be incomplete, and says what submitting still needs; a blank budget is never zero;
 *   - submitting needs every field, two approvers who can act, and a responsibility that is still a gap;
 *   - AI assistance can be drafted and never submitted; only a staff role may have no end date;
 *   - one open request for a responsibility on a venture, however many times it is asked for;
 *   - a save or decision over a newer revision is refused; the same submission twice is one;
 *   - who reads and who writes: members read, editors write, never a stranger, HQ without a seat, a support session
 *     or an archived company; another venture's request is not found;
 *   - nothing is listed, sent or granted.
 * Every person and company is made up.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/grow_role_requests_10637.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import roleRequests, { mount } from '../src/routes/grow_role_requests.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';

const JWT_SECRET = 'fixture-only-role-requests-10637-key-0000';
const LEAD = 1, MEMBER = 2, STRANGER = 3, HQ = 5, COLEAD = 6, THIRD = 7;
const app = new Hono<any>();
app.route(mount.path, roleRequests);
app.onError((e, c) => c.json({ error: e.message }, (AUTH_ERROR_STATUSES[e.message] || 500) as any));

const FULL = {
  kind: 'advisor', outcome: 'A synthetic review is done.', currency: 'EUR', budget_from_minor: 100000, budget_to_minor: 250000,
  rubric: [{ skill: 'Threat modelling', weight: 'must', judged_by: 'Shown in past work' }, { skill: 'Cloud policy', weight: 'nice', judged_by: 'Interview question' }],
  start_on: '2027-02-01', end_on: '2027-05-01', approver_a: LEAD, approver_b: COLEAD,
};

function fixture() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  const u = db.prepare('INSERT INTO users (id, role, name, email, is_active, founder_id) VALUES (?, ?, ?, ?, 1, ?)');
  u.run(LEAD, 'founder', 'Lead Made-up', 'lead@example.test', 100);
  u.run(COLEAD, 'founder', 'Colead Made-up', 'colead@example.test', 100);
  u.run(THIRD, 'founder', 'Third Made-up', 'third@example.test', 100);
  u.run(MEMBER, 'founder', 'Member Made-up', 'member@example.test', 100);
  u.run(STRANGER, 'founder', 'Stranger Made-up', 'stranger@example.test', 300);
  u.run(HQ, 'admin', 'HQ Made-up', 'hq@example.test', null);
  db.exec(`INSERT INTO company_profiles (id, uid, company_name) VALUES (1, 'co-a', 'Company A'), (3, 'co-c', 'Company C');
    INSERT INTO user_company_links (uid, company_id, user_id, role_in_company, is_primary_admin) VALUES
      ('l1', 1, ${LEAD}, 'Owner', 1), ('l2', 1, ${MEMBER}, 'Member', 0), ('l3', 1, ${COLEAD}, 'Founder', 0), ('l5', 1, ${THIRD}, 'Founder', 0), ('l4', 3, ${LEAD}, 'Owner', 1);
    INSERT INTO projects (id, name, founder_id, company_id) VALUES (10, 'Venture A', 100, 1), (11, 'No company', 100, NULL), (12, 'Venture C', 100, 3), (13, 'Venture A two', 100, 1);
    INSERT INTO company_function_coverage (uid, company_id, function_name, state, owner_note, updated_by, updated_at) VALUES
      ('a1', 1, 'Finance', 'covered', 'Person A', ${LEAD}, '2026-12-01 10:00:00'), ('a2', 1, 'Onboarding', 'thin', 'Person B', ${LEAD}, '2026-12-01 10:00:00'),
      ('a3', 1, 'Security review', 'gap', NULL, ${LEAD}, '2026-12-02 10:00:00'), ('c1', 3, 'Security review', 'gap', NULL, ${LEAD}, '2026-12-02 10:00:00');`);
  const env = { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development' } as any;
  async function call(method: string, path: string, who = LEAD, body?: unknown, claims: Record<string, unknown> = {}) {
    const token = await new SignJWT({ user_id: who, ...claims }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
    const res = await app.request(mount.path + path, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }, env);
    return { status: res.status, body: await res.json() as any };
  }
  const create = (b: Record<string, unknown> = {}, who = LEAD, claims = {}) => call('POST', '', who, { project: 10, function_name: 'Security review', ...FULL, ...b }, claims);
  const act = (r: any, verb: string, b: Record<string, unknown> = {}, who = LEAD, claims = {}) =>
    call(verb ? 'POST' : 'PUT', `/${r.uid}${verb && `/${verb}`}`, who, { project: 10, revision: r.revision, ...(verb ? {} : FULL), ...b }, claims);
  const rows = () => db.prepare('SELECT * FROM role_requests ORDER BY id').all() as any[];
  return { db, call, create, act, rows };
}
const made = (r: { status: number; body: any }) => { assert.ok(r.status === 200 || r.status === 201, JSON.stringify(r.body)); return r.body.request; };
const refused = (r: { status: number; body: any }, status: number, code: string) => {
  assert.deepEqual([r.status, r.body.error], [status, code], JSON.stringify(r.body));
  assert.ok(String(r.body.message).length > 10, code);
  return r.body;
};

test('a complete draft is kept as written, then submitted; nothing else in the platform is written', async () => {
  const f = fixture();
  const others = () => ['job_postings', 'job_applications', 'notifications_inbox', 'user_company_links'].map((t) => { try { return (f.db.prepare(`SELECT COUNT(*) n FROM ${t}`).get() as any).n; } catch { return null; } });
  const before = others();
  const first = await f.create({ function_name: 'security REVIEW' });
  assert.equal(first.status, 201);
  const r = made(first);
  assert.deepEqual([r.function_name, r.status, r.revision, r.missing, r.created_by, r.submitted_by], ['Security review', 'draft', 1, [], 'Lead Made-up', null]);
  for (const [k, v] of Object.entries(FULL)) assert.deepEqual(r[k], v, k);
  assert.deepEqual([r.approver_a_name, r.approver_b_name], ['Lead Made-up', 'Colead Made-up']);
  const sent = made(await f.act(r, 'submit', {}, COLEAD));
  assert.deepEqual([sent.status, sent.revision, sent.submitted_by, sent.missing], ['submitted', 2, 'Colead Made-up', []]);
  assert.match(sent.submitted_at, /^\d{4}-/);
  assert.deepEqual(others(), before);
});

test('an empty draft is allowed and says everything submitting still needs', async () => {
  const f = fixture();
  const r = made(await f.call('POST', '', LEAD, { project: 10, function_name: 'Onboarding' }));
  assert.deepEqual(r.missing, ['outcome', 'skills', 'budget', 'start_on', 'end_on', 'approvers', 'kind']);
  assert.deepEqual([r.budget_from_minor, r.budget_to_minor, r.currency], [null, null, null], 'a blank budget is not zero');
  assert.deepEqual(refused(await f.act(r, 'submit'), 409, 'request_incomplete').missing, r.missing);
  assert.equal(f.rows()[0].status, 'draft');
});

test('each blank field blocks submitting by its own name; only a staff role may have no end date', async () => {
  const f = fixture();
  let r = made(await f.create());
  const cases: Array<[Record<string, unknown>, string[]]> = [
    [{ outcome: '  ' }, ['outcome']], [{ rubric: [{ skill: 'Only nice', weight: 'nice', judged_by: 'x' }] }, ['skills']],
    [{ rubric: [{ skill: 'S', weight: 'must' }] }, ['judged_by']], [{ budget_from_minor: null, budget_to_minor: null }, ['budget']],
    [{ start_on: null }, ['start_on']], [{ end_on: null }, ['end_on']], [{ kind: 'contractor', end_on: null }, ['end_on']], [{ kind: 'staff', end_on: null }, []],
    [{ approver_b: null }, ['approvers']], [{ kind: null }, ['kind']], [{ kind: 'ai' }, ['supervisor']],
  ];
  for (const [change, missing] of cases) {
    r = made(await f.act(r, '', change));
    assert.deepEqual(r.missing, missing, JSON.stringify(change));
    if (missing.length) refused(await f.act(r, 'submit'), 409, 'request_incomplete');
  }
  assert.equal(f.rows().length, 1);
});

test('a field that is not one is refused by name and nothing is written', async () => {
  const f = fixture();
  const S = { skill: 'S', weight: 'must', judged_by: 'x' };
  for (const [change, code] of [
    [{ kind: 'intern' }, 'kind_invalid'], [{ outcome: 'x'.repeat(1001) }, 'outcome_invalid'], [{ outcome: 5 }, 'outcome_invalid'],
    [{ rubric: 'S' }, 'rubric_invalid'], [{ rubric: [S, { ...S, skill: 's' }] }, 'rubric_invalid'], [{ rubric: [{ ...S, weight: 'maybe' }] }, 'rubric_invalid'],
    [{ rubric: Array.from({ length: 13 }, (_, i) => ({ ...S, skill: `S${i}` })) }, 'rubric_invalid'], [{ rubric: [null] }, 'rubric_invalid'],
    [{ budget_from_minor: 5, budget_to_minor: 4 }, 'budget_invalid'], [{ budget_to_minor: null }, 'budget_invalid'], [{ budget_from_minor: -1 }, 'budget_invalid'],
    [{ budget_from_minor: 1.5 }, 'budget_invalid'], [{ currency: 'euro' }, 'currency_invalid'], [{ currency: null }, 'currency_invalid'],
    [{ start_on: '2027-02-30' }, 'dates_invalid'], [{ end_on: '2027-02-01' }, 'dates_invalid'],
    [{ approver_b: LEAD }, 'approvers_invalid'], [{ approver_a: 'one' }, 'approvers_invalid'],
    [{ approver_b: MEMBER }, 'approvers_unavailable'], [{ approver_b: STRANGER }, 'approvers_unavailable'], [{ approver_b: HQ }, 'approvers_unavailable'], [{ approver_b: 999 }, 'approvers_unavailable'],
    [{ function_name: '' }, 'function_required'],
  ] as Array<[Record<string, unknown>, string]>) refused(await f.create(change), 400, code);
  refused(await f.create({ function_name: 'Finance' }), 404, 'gap_not_found');
  refused(await f.create({ function_name: 'Never listed' }), 404, 'gap_not_found');
  refused(await f.create({ project: 11 }), 409, 'no_company');
  assert.equal(f.rows().length, 0);
});

test('one open request for a responsibility on a venture; a withdrawn one frees it, and another venture has its own', async () => {
  const f = fixture();
  const [a, b] = await Promise.all([f.create(), f.create({}, COLEAD)]);
  const won = made([a, b].find((x) => x.status === 201)!);
  assert.equal(refused([a, b].find((x) => x.status !== 201)!, 409, 'request_exists').uid, won.uid);
  made(await f.create({ project: 13 }));
  const gone = made(await f.act(won, 'withdraw'));
  assert.deepEqual([gone.status, gone.missing], ['withdrawn', []]);
  assert.notEqual(made(await f.create()).uid, won.uid);
  assert.equal(f.rows().length, 3, 'the withdrawn request stays on record');
});

test('a change over a newer one is refused, a submitted request is fixed, and the same submission twice is one', async () => {
  const f = fixture();
  const r = made(await f.create());
  const newer = made(await f.act(r, '', { outcome: 'Newer.' }, COLEAD));
  for (const verb of ['', 'submit', 'withdraw']) refused(await f.act(r, verb), 409, 'request_changed');
  assert.equal(f.rows()[0].outcome, 'Newer.');
  const sent = made(await f.act(newer, 'submit'));
  assert.deepEqual(made(await f.act(newer, 'submit')), sent, 'a retry after a lost answer');
  refused(await f.act(newer, 'submit', {}, COLEAD), 409, 'request_changed');
  refused(await f.act(sent, ''), 409, 'request_fixed');
  refused(await f.act(sent, 'submit'), 409, 'request_fixed');
  const back = made(await f.act(sent, 'withdraw'));
  refused(await f.act(back, 'withdraw'), 409, 'request_fixed');
  refused(await f.act({ uid: r.uid }, ''), 400, 'revision_required');
  refused(await f.act({ uid: 'nope', revision: 1 }, 'submit'), 404, 'request_not_found');
});

test('submitting checks today: the responsibility is still a gap, and both approvers can still act', async () => {
  const f = fixture();
  const r = made(await f.create({ approver_b: THIRD }));
  f.db.exec("UPDATE company_function_coverage SET state = 'covered' WHERE uid = 'a3'");
  refused(await f.act(r, 'submit'), 409, 'gap_closed');
  f.db.exec("UPDATE company_function_coverage SET state = 'thin' WHERE uid = 'a3'");
  f.db.exec(`UPDATE users SET is_active = 0 WHERE id = ${THIRD}`);
  refused(await f.act(r, 'submit'), 409, 'approvers_unavailable');
  f.db.exec(`UPDATE users SET is_active = 1 WHERE id = ${THIRD}`);
  assert.equal(made(await f.act(r, 'submit')).status, 'submitted');
});

test('an approver must be able to open the venture, when a draft is saved and when it is sent', async () => {
  const f = fixture();
  // Edits the company, but is on another founder's profile and is not a member of this venture.
  f.db.exec(`INSERT INTO user_company_links (uid, company_id, user_id, role_in_company) VALUES ('l8', 1, ${STRANGER}, 'Admin')`);
  assert.equal((await f.call('GET', '?project=10', STRANGER)).status, 404);
  refused(await f.create({ approver_b: STRANGER }), 400, 'approvers_unavailable');
  assert.equal(f.rows().length, 0);
  const r = made(await f.create());
  refused(await f.act(r, '', { approver_b: STRANGER }), 400, 'approvers_unavailable');
  // A member of the venture may be named, and is checked again on the day it is sent.
  f.db.exec(`INSERT INTO project_members (project_id, user_id, role, status) VALUES (10, ${STRANGER}, 'cofounder', 'accepted')`);
  const named = made(await f.act(r, '', { approver_b: STRANGER }));
  f.db.exec(`DELETE FROM project_members WHERE user_id = ${STRANGER}`);
  refused(await f.act(named, 'submit'), 409, 'approvers_unavailable');
  assert.equal(f.rows()[0].status, 'draft');
  f.db.exec(`INSERT INTO project_members (project_id, user_id, role, status) VALUES (10, ${STRANGER}, 'cofounder', 'accepted')`);
  assert.equal(made(await f.act(named, 'submit')).status, 'submitted');
});

test('members read, editors write; nobody else does either, and one venture never sees another\'s', async () => {
  const f = fixture();
  const r = made(await f.create());
  const list = await f.call('GET', '?project=10', MEMBER);
  assert.deepEqual([list.status, list.body.can_write, list.body.requests.map((x: any) => x.uid)], [200, false, [r.uid]]);
  const one = await f.call('GET', `/${r.uid}?project=10`, LEAD);
  assert.deepEqual([one.body.can_write, one.body.request], [true, r]);
  refused(await f.call('GET', `/${r.uid}?project=12`), 404, 'request_not_found');
  refused(await f.call('GET', `/${r.uid}?project=13`), 404, 'request_not_found');
  refused(await f.act(r, 'withdraw', { project: 12 }), 404, 'request_not_found');
  refused(await f.act(r, '', { project: 13 }), 404, 'request_not_found');
  for (const path of ['?project=10', `/${r.uid}?project=10`]) refused(await f.call('GET', path, STRANGER), 404, 'venture_not_found');
  for (const [who, claims, code] of [[MEMBER, {}, 'not_an_editor'], [HQ, {}, 'company_read_only'], [LEAD, { impersonated_by: HQ }, 'support_session_refused']] as const) {
    for (const go of [() => f.create({}, who, claims), ...['', 'submit', 'withdraw'].map((v) => () => f.act(r, v, {}, who, claims))]) refused(await go(), 403, code);
  }
  f.db.exec("UPDATE company_profiles SET archived_at = '2026-12-01 00:00:00' WHERE id = 1");
  refused(await f.act(r, 'withdraw'), 409, 'archived');
  assert.equal((await f.call('GET', '?project=10')).body.can_write, false);
  assert.deepEqual(f.rows().map((x) => [x.status, x.revision]), [['draft', 1]]);
  assert.equal((await f.call('GET', '?project=11')).body.requests, null, 'no company is not an empty list');
});

test('a venture that moves takes its requests, and submitting then asks the new company', async () => {
  const f = fixture();
  const r = made(await f.create());
  f.db.exec("UPDATE projects SET company_id = 3 WHERE id = 10; UPDATE company_function_coverage SET state = 'covered' WHERE uid = 'c1'");
  assert.deepEqual((await f.call('GET', '?project=10')).body.requests.map((x: any) => x.uid), [r.uid]);
  refused(await f.act(r, 'submit'), 409, 'approvers_unavailable');
  f.db.exec("INSERT INTO user_company_links (uid, company_id, user_id, role_in_company) VALUES ('l9', 3, 6, 'Founder')");
  refused(await f.act(r, 'submit'), 409, 'gap_closed');
  f.db.exec("UPDATE company_function_coverage SET state = 'gap' WHERE uid = 'c1'; UPDATE company_function_coverage SET state = 'covered' WHERE uid = 'a3'");
  assert.equal(made(await f.act(r, 'submit')).status, 'submitted');
});

test('a request saved in an unknown shape is unreadable, never empty, and nothing is recorded on it', async () => {
  const f = fixture();
  const r = made(await f.create());
  for (const bad of ['{', '{"a":1}', '[{"skill":"S"}]']) {
    f.db.prepare('UPDATE role_requests SET rubric = ?').run(bad);
    const shown = (await f.call('GET', '?project=10')).body.requests;
    assert.deepEqual(shown, [{ uid: r.uid, function_name: 'Security review', status: 'draft', revision: 1, unreadable: true }]);
    refused(await f.act(r, 'submit'), 409, 'request_unreadable');
  }
});

test('a failed read is unavailable, and a deleted venture takes its requests with it', async () => {
  const f = fixture();
  made(await f.create());
  f.db.exec('PRAGMA foreign_keys = ON; DELETE FROM projects WHERE id = 10');
  assert.equal(f.rows().length, 0);
  f.db.exec('DROP TABLE role_requests');
  refused(await f.call('GET', '?project=13'), 503, 'role_requests_unreadable');
});
