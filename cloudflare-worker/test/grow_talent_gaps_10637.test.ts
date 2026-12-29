/**
 * D10637-p1 (#10637) — Grow › Talent's uncovered responsibilities and Defer
 * (routes/grow_talent_gaps.ts, services/talentGaps.ts), on the full migrated
 * schema:
 *   - gaps first, then thin; no coverage list is not "all covered"; no company says so;
 *   - a deferral outlives a re-saved coverage list, stays a gap, and ends on its day;
 *   - two companies' functions of the same name stay apart;
 *   - a decision over a newer one is refused; the same one twice is one row; earlier ones are kept;
 *   - a covered, unlisted or other company's function cannot be deferred;
 *   - who reads and who decides: members read, editors decide, never a stranger, a project-only
 *     collaborator, HQ without a seat, a support session or an archived company.
 * Every person and company is made up.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/grow_talent_gaps_10637.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import companyRoutes from '../src/routes/company.ts';
import talentGaps, { mount } from '../src/routes/grow_talent_gaps.ts';
import { ARCHIVED_MESSAGE } from '../src/services/companyAccess.ts';
import { calendarDay, deferGap, readTalentGaps } from '../src/services/talentGaps.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';

const JWT_SECRET = 'fixture-only-talent-gaps-10637-key-000000';
const LEAD = 1, MEMBER = 2, STRANGER = 3, GUEST = 4, HQ = 5, COLEAD = 6;
const app = new Hono<any>();
app.route(mount.path, talentGaps);
app.route('/api', companyRoutes);
app.onError((e, c) => c.json({ error: e.message }, (AUTH_ERROR_STATUSES[e.message] || 500) as any));

function fixture() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  const u = db.prepare('INSERT INTO users (id, role, name, email, is_active, founder_id) VALUES (?, ?, ?, ?, 1, ?)');
  u.run(LEAD, 'founder', 'Lead Made-up', 'lead@example.test', 100);
  u.run(COLEAD, 'founder', 'Colead Made-up', 'colead@example.test', 100);
  u.run(MEMBER, 'founder', 'Member Made-up', 'member@example.test', 100);
  u.run(STRANGER, 'founder', 'Stranger Made-up', 'stranger@example.test', 300);
  u.run(GUEST, 'founder', 'Guest Made-up', 'guest@example.test', 100);
  u.run(HQ, 'admin', 'HQ Made-up', 'hq@example.test', null);
  db.exec(`INSERT INTO company_profiles (id, uid, company_name) VALUES (1, 'co-a', 'Company A'), (2, 'co-b', 'Company B'), (3, 'co-c', 'Company C');
    INSERT INTO user_company_links (uid, company_id, user_id, role_in_company, is_primary_admin) VALUES
      ('l1', 1, ${LEAD}, 'Owner', 1), ('l2', 1, ${MEMBER}, 'Member', 0), ('l3', 1, ${COLEAD}, 'Founder', 0), ('l4', 3, ${LEAD}, 'Owner', 1);
    INSERT INTO projects (id, name, founder_id, company_id) VALUES (10, 'Venture A', 100, 1), (11, 'No company', 100, NULL), (12, 'Venture C', 100, 3);
    INSERT INTO company_function_coverage (uid, company_id, function_name, state, owner_note, updated_by, updated_at) VALUES
      ('a1', 1, 'Finance', 'covered', 'Person A', ${LEAD}, '2026-12-01 10:00:00'), ('a2', 1, 'Onboarding', 'thin', 'Person B', ${LEAD}, '2026-12-01 10:00:00'),
      ('a3', 1, 'Security review', 'gap', NULL, ${LEAD}, '2026-12-02 10:00:00'), ('b1', 2, 'Legal', 'gap', NULL, ${LEAD}, '2026-12-01 10:00:00');`);
  const env = { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development' } as any;
  async function call(method: string, path: string, who: number, body?: unknown, claims: Record<string, unknown> = {}) {
    const token = await new SignJWT({ user_id: who, ...claims }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
    const res = await app.request('/api' + path, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }, env);
    return { status: res.status, body: await res.json() as any };
  }
  const read = (who = LEAD, project: unknown = 10, claims = {}) => call('GET', `/grow/talent-gaps?project=${project}`, who, undefined, claims);
  const defer = (b: Record<string, unknown> = {}, who = LEAD, claims = {}) => call('POST', '/grow/talent-gaps/defer', who,
    { project: 10, function_name: 'Security review', until: '2099-03-01', reason: 'After the pilot.', replaces: null, ...b }, claims);
  const rows = () => Number((db.prepare('SELECT COUNT(*) n FROM company_function_deferrals').get() as any).n);
  return { db, env, call, read, defer, rows };
}
const ok = (r: { status: number; body: any }) => { assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
const refused = (r: { status: number; body: any }, status: number, code: string) => {
  assert.deepEqual([r.status, r.body.error], [status, code], JSON.stringify(r.body));
  assert.ok(String(r.body.message).length > 10);
};

test('the read lists gaps first, then thin, with counts; it never calls an unrecorded list covered', async () => {
  const f = fixture();
  const a = ok(await f.read());
  assert.deepEqual(a.gaps, [
    { function_name: 'Security review', state: 'gap', covered_by: null, deferral: null },
    { function_name: 'Onboarding', state: 'thin', covered_by: 'Person B', deferral: null }]);
  assert.deepEqual([a.tracked, a.covered, a.coverage_saved_at, a.company, a.can_defer, a.defer_blocked],
    [3, 1, '2026-12-02 10:00:00', { uid: 'co-a', name: 'Company A' }, true, null]);
  assert.ok(!JSON.stringify(a).includes('since'));
  const none = ok(await f.read(LEAD, 12));
  assert.deepEqual([none.tracked, none.gaps, none.company.uid], [null, [], 'co-c']);
  const alone = ok(await f.read(LEAD, 11));
  assert.deepEqual([alone.company, alone.tracked, alone.can_defer, alone.gaps], [null, null, false, []]);
  refused(await f.defer({ project: 11 }), 409, 'no_company');
});

test('a deferral keeps the gap listed and outlives a re-saved coverage list, whatever the case of its name', async () => {
  const f = fixture();
  const after = ok(await f.defer());
  const d = after.gaps[0].deferral;
  assert.deepEqual([after.gaps[0].state, d.until, d.reason, d.decided_by, d.ended], ['gap', '2099-03-01', 'After the pilot.', 'Lead Made-up', false]);
  const saved = await f.call('PUT', '/company/co-a/team/coverage', LEAD, { rows: [
    { function_name: 'security REVIEW', state: 'gap' }, { function_name: 'Onboarding', state: 'covered', owner_note: 'Person B' }] });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const again = ok(await f.read());
  assert.deepEqual(again.gaps.map((g: any) => [g.function_name, g.deferral?.uid]), [['security REVIEW', d.uid]]);
  // Covered: off the list, and its deferral does not bring it back.
  await f.call('PUT', '/company/co-a/team/coverage', LEAD, { rows: [{ function_name: 'Security review', state: 'covered' }] });
  const covered = ok(await f.read());
  assert.deepEqual([covered.gaps, covered.tracked, covered.covered], [[], 1, 1]);
  refused(await f.defer({ replaces: d.uid }), 404, 'gap_not_found');
});

test('a deferral ends when its function is covered or taken off the list; a gap that opens again starts with none', async () => {
  const cover = (f: ReturnType<typeof fixture>, rows: object[]) => f.call('PUT', '/company/co-a/team/coverage', LEAD, { rows });
  const gap = { function_name: 'security REVIEW', state: 'gap' }, thin = { function_name: 'Onboarding', state: 'thin' };
  for (const closing of [[{ ...gap, state: 'covered', owner_note: 'Person C' }, thin], [thin]]) {
    const f = fixture();
    f.db.exec(`INSERT INTO company_function_coverage (uid, company_id, function_name, state, updated_by) VALUES ('c1', 3, 'Security review', 'gap', ${LEAD})`);
    ok(await f.defer());
    ok(await f.defer({ project: 12 }));
    ok(await f.defer({ function_name: 'Onboarding' }));
    // From gap to thin is still the same open responsibility.
    ok(await cover(f, [{ ...gap, state: 'thin' }, thin]));
    assert.equal(ok(await f.read()).gaps.filter((g: any) => g.deferral).length, 2);
    ok(await cover(f, closing));
    ok(await cover(f, [gap, thin]));
    const [again, other] = ok(await f.read()).gaps;
    assert.deepEqual([again.function_name, again.deferral], ['security REVIEW', null]);
    assert.equal(other.deferral.reason, 'After the pilot.', 'the gap that stayed open keeps its deferral');
    assert.ok(ok(await f.read(LEAD, 12)).gaps[0].deferral, 'another company keeps its own');
    // The old decision stays on record, and the reopened gap can be deferred afresh.
    ok(await f.defer({ until: '2099-06-01', reason: 'New reason.' }));
    assert.equal(ok(await f.read()).gaps[0].deferral.until, '2099-06-01');
    assert.equal(f.rows(), 4);
  }
});

test('two companies that name a function the same never see each other\'s deferral', async () => {
  const f = fixture();
  f.db.exec("UPDATE company_function_coverage SET function_name = 'Security review' WHERE uid = 'b1'");
  const other = await deferGap(f.env, 2, STRANGER, { function_name: 'Security review', until: '2099-05-01', reason: 'Theirs.' });
  assert.deepEqual(other, { ok: true });
  assert.equal(ok(await f.read()).gaps[0].deferral, null);
  assert.equal(ok(await f.defer()).gaps[0].deferral.reason, 'After the pilot.');
  assert.equal((await readTalentGaps(f.env, 2)).gaps[0].deferral!.reason, 'Theirs.');
});

test('a deferral ends on its day', async () => {
  const f = fixture();
  ok(await f.defer());
  const ended = async (now: string) => (await readTalentGaps(f.env, 1, new Date(now))).gaps[0].deferral!.ended;
  assert.deepEqual([await ended('2099-02-28T23:59:59Z'), await ended('2099-03-01T00:00:00Z')], [false, true]);
});

test('two leads: the later decision over an unseen one is refused; a repeat is one row; earlier decisions stay', async () => {
  const f = fixture();
  const [one, two] = await Promise.all([f.defer(), f.defer({ until: '2099-06-01', reason: 'Later still.' }, COLEAD)]);
  assert.deepEqual([one.status, two.status].sort(), [200, 409]);
  refused(one.status === 409 ? one : two, 409, 'deferral_changed');
  assert.equal(f.rows(), 1);
  const now = ok(await f.read()).gaps[0].deferral;
  // The same decision again, by the same person, after a lost answer.
  const who = one.status === 200 ? LEAD : COLEAD;
  const same = { until: now.until, reason: now.reason };
  ok(await f.defer(same, who));
  assert.equal(f.rows(), 1);
  refused(await f.defer(same, who === LEAD ? COLEAD : LEAD), 409, 'deferral_changed');
  const changed = ok(await f.defer({ until: '2099-09-01', reason: 'New date.', replaces: now.uid }));
  assert.deepEqual([changed.gaps[0].deferral.until, f.rows()], ['2099-09-01', 2]);
  assert.equal((f.db.prepare('SELECT deferred_until d FROM company_function_deferrals ORDER BY id LIMIT 1').get() as any).d, now.until);
});

test('what is refused: no name, a day that is not one or not after today, no or a long reason, another company\'s function', async () => {
  const f = fixture();
  for (const [b, status, code] of [
    [{ function_name: ' ' }, 400, 'function_required'], [{ function_name: 'x'.repeat(81) }, 400, 'function_required'],
    [{ until: undefined }, 400, 'date_invalid'], [{ until: '2099-02-30' }, 400, 'date_invalid'], [{ until: '2099-3-1' }, 400, 'date_invalid'],
    [{ until: '2020-01-01' }, 400, 'date_not_future'],
    [{ reason: '  ' }, 400, 'reason_required'], [{ reason: 'x'.repeat(501) }, 400, 'reason_too_long'], [{ replaces: 3 }, 400, 'replaces_invalid'],
    [{ function_name: 'Legal' }, 404, 'gap_not_found'], [{ function_name: 'Finance' }, 404, 'gap_not_found'], [{ function_name: 'Unlisted' }, 404, 'gap_not_found'],
    [{ project: 'x' }, 400, 'project_required'], [{ project: 999 }, 404, 'venture_not_found'],
  ] as const) refused(await f.defer(b as any), status, code);
  // Today is too soon, tomorrow is not, on a fixed clock.
  const on = (until: string) => deferGap(f.env, 1, LEAD, { function_name: 'Onboarding', until, reason: 'Later.' }, new Date('2026-12-25T23:30:00Z'));
  assert.deepEqual(await on('2026-12-25'), { ok: false, status: 400, error: 'date_not_future' });
  assert.equal(f.rows(), 0);
  assert.deepEqual(await on('2026-12-26'), { ok: true });
  ok(await f.defer({ reason: 'x'.repeat(500) }));
  assert.equal(calendarDay('2028-02-29'), '2028-02-29');
});

test('members read, editors decide; nobody else does', async () => {
  const f = fixture();
  const m = ok(await f.read(MEMBER));
  assert.deepEqual([m.gaps.length, m.can_defer], [2, false]);
  assert.match(m.defer_blocked, /Owner, Admin, Founder/);
  refused(await f.defer({}, MEMBER), 403, 'not_an_editor');
  // On the venture but not in its company: who covers what is the company's.
  refused(await f.read(GUEST), 403, 'not_a_member');
  refused(await f.defer({}, GUEST), 403, 'not_a_member');
  refused(await f.read(STRANGER), 404, 'venture_not_found');
  refused(await f.defer({}, STRANGER), 404, 'venture_not_found');
  // HQ reads without a seat and does not decide; nor does a support session.
  assert.equal(ok(await f.read(HQ)).can_defer, false);
  refused(await f.defer({}, HQ), 403, 'company_read_only');
  assert.equal(ok(await f.read(LEAD, 10, { impersonated_by: HQ })).can_defer, false);
  refused(await f.defer({}, LEAD, { impersonated_by: HQ }), 403, 'support_session_refused');
  f.db.exec("UPDATE company_profiles SET archived_at = '2026-12-01' WHERE id = 1");
  assert.deepEqual([ok(await f.read()).can_defer, ok(await f.read()).defer_blocked], [false, ARCHIVED_MESSAGE]);
  refused(await f.defer(), 409, 'archived');
  assert.equal(f.rows(), 0);
  assert.equal((await app.request('/api/grow/talent-gaps?project=10', {}, f.env)).status, 401);
});

test('a read that fails says so and invents nothing', async () => {
  const f = fixture();
  f.db.exec('DROP TABLE company_function_coverage');
  refused(await f.read(), 503, 'coverage_unreadable');
});
