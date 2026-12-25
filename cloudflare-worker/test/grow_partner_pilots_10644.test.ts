/** D10644 part 2 (#10644) — a draft pilot on one Grow partner, on the migrated schema and the mounted route. Synthetic people, partners and figures. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import router, { mount } from '../src/routes/grow_partner_pilots.ts';
import { withThrownResponses } from '../src/util/thrownResponse.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';

const SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const FOUNDER = 1, COFOUNDER = 2, ADVISOR = 3, PARTNER = 4, INVESTOR = 5, OTHER = 6, PARTNER_MEMBER = 9;
const app = new Hono<any>().route(mount.path, router);

const pristine = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
loadSchema(pristine);
pristine.exec(`PRAGMA foreign_keys = ON;
  INSERT INTO founders (id, name, email) VALUES (10, 'Founder A', 'fa@example.test'), (20, 'Founder B', 'fb@example.test');
  INSERT INTO users (id, email, name, role, founder_id) VALUES (1, 'f@example.test', 'Fay Founder', 'founder', 10), (2, 'c@example.test', 'Cal Cofounder', 'founder', NULL),
    (3, 'a@example.test', 'Ada Advisor', 'founder', NULL), (4, 'p@example.test', 'Pat Partner', 'partner', NULL), (5, 'i@example.test', 'Ivy Investor', 'investor', NULL),
    (6, 'o@example.test', 'Oli Other', 'founder', 20), (9, 'q@example.test', 'Quin Partner', 'partner', NULL);
  INSERT INTO projects (id, name, founder_id) VALUES (7, 'Kestrel', 10), (8, 'Heron', 20);
  INSERT INTO project_members (project_id, user_id, role, status) VALUES (7, 2, 'cofounder', 'accepted'), (7, 3, 'advisor', 'accepted'), (7, 9, 'advisor', 'accepted');
  INSERT INTO growth_partners (id, uid, project_id, name, type, stage, contact_email) VALUES (1, 'pta', 7, 'Harbour Agency', 'agency', 'talking', 'lead@example.test'),
    (2, 'pte', 7, 'Old Mill', 'integration', 'ended', NULL), (3, 'ptx', 8, 'Foreign Partner', 'reseller', 'signed', NULL);
  SAVEPOINT clean;`);

function fixture() {
  pristine.exec('ROLLBACK TO clean');
  let hook: ((sql: string) => void) | null = null;
  const d1: any = d1Over(pristine);
  // A hook that runs just before a batch, to place another person's save between this one's read and its write.
  const DB = new Proxy(d1, { get: (t, k) => (k === 'batch' ? async (s: any[]) => { const h = hook; hook = null; h?.('batch'); return t.batch(s); } : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) });
  const env = { DB, JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any;
  const call = async (who: number | null, method: string, path: string, body?: unknown) => {
    const token = who && await new SignJWT({ user_id: who, role: 'founder' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const saved = [console.warn, console.error]; console.warn = () => {}; console.error = () => {};
    try {
      const res = await withThrownResponses(() => app.request(`${mount.path}${path}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) }, env));
      return { status: res.status, body: await res.json().catch(() => null) as any };
    } finally { [console.warn, console.error] = saved; }
  };
  const count = (table: string) => Number((pristine.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as any).n);
  const read = async (who = FOUNDER) => (await call(who, 'GET', '/pta?project=7')).body;
  return { db: pristine, env, call, count, read, before: (h: () => void) => { hook = h; } };
}
const FULL = {
  exchange_type: 'service_distribution', scope: 'Growth diagnostic brief for teams the partner refers', cohort: '8 teams', accepted_work_rule: 'One brief per team, accepted by that team at review',
  rights: { read_pilot: true, status_reports: true, contact_referred: true, use_name: false }, partner_capacity_teams: 8, venture_review_minutes: 360,
  baseline: 'Direct delivery, last 8 teams, same brief', baseline_read_on: '2026-12-10', follow_up_days: 30,
  responsibilities: [{ work: 'Refer and qualify', venture_user_id: FOUNDER, partner_person: 'Lee Lead', deliverable: 'Referral list' }, { work: 'Review the brief', venture_user_id: COFOUNDER }],
};
const ALL_FIELDS = ['exchange_type', 'scope', 'cohort', 'accepted_work_rule', 'responsibilities', 'rights.read_pilot', 'rights.status_reports', 'rights.contact_referred', 'rights.use_name',
  'partner_capacity_teams', 'venture_review_minutes', 'baseline', 'baseline_read_on', 'follow_up_days'];

test('no pilot reads as Not recorded; an empty draft names every blank and fills in no figure', async () => {
  const f = fixture();
  const none = await f.read();
  assert.deepEqual([none.pilot, none.pilot_reason, none.partner], [null, 'Not recorded', { uid: 'pta', name: 'Harbour Agency', type: 'agency', stage: 'talking' }]);
  assert.equal((await f.call(FOUNDER, 'POST', '/pta', { project: 7 })).status, 201);
  const { pilot } = await f.read();
  assert.deepEqual([pilot.state, pilot.revision, pilot.responsibilities, pilot.baseline_source], ['draft', 1, [], null]);
  assert.deepEqual(pilot.not_recorded, Object.fromEntries(ALL_FIELDS.map((k) => [k, 'Not recorded'])));
  for (const k of ALL_FIELDS.filter((x) => !x.includes('.') && x !== 'responsibilities')) assert.equal(pilot[k], null, k);
  assert.deepEqual(pilot.rights, { read_pilot: null, status_reports: null, contact_referred: null, use_name: null });
});

test('a full draft holds every field, keeps an explicit no and an explicit zero apart from a blank, and is still a draft', async () => {
  const f = fixture();
  const made = await f.call(FOUNDER, 'POST', '/pta', { project: 7, ...FULL, partner_capacity_teams: 0, state: 'active', activated_at: '2026-12-25' });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const { pilot } = await f.read();
  for (const k of ['exchange_type', 'scope', 'cohort', 'accepted_work_rule', 'rights', 'venture_review_minutes', 'baseline', 'baseline_read_on', 'follow_up_days'] as const) assert.deepEqual(pilot[k], FULL[k], k);
  assert.equal(pilot.partner_capacity_teams, 0, 'a recorded zero is not a blank');
  assert.deepEqual(pilot.not_recorded, {});
  assert.deepEqual([pilot.state, pilot.baseline_source, pilot.never_shared], ['draft', 'typed', ['direct_baseline', 'internal_hours', 'costs', 'collections']]);
  assert.deepEqual(pilot.responsibilities, [
    { work: 'Refer and qualify', deliverable: 'Referral list', venture_person: { user_id: 1, name: 'Fay Founder' }, partner_person: 'Lee Lead' },
    { work: 'Review the brief', deliverable: null, venture_person: { user_id: 2, name: 'Cal Cofounder' }, partner_person: null }]);
  const logged = f.db.prepare("SELECT entity_type, entity_id, user_id FROM activity_logs WHERE action = 'grow_partner_pilot_drafted'").get() as any;
  assert.deepEqual([logged?.entity_id, logged?.user_id], ['pta', FOUNDER]);
});

test('activating always refuses for want of the partner’s confirmation, complete or blank, and changes nothing', async () => {
  const f = fixture();
  assert.deepEqual([(await f.call(FOUNDER, 'POST', '/pta/activate', { project: 7 })).body.error], ['pilot_not_found']);
  await f.call(FOUNDER, 'POST', '/pta', { project: 7, scope: 'Briefs' });
  const blank = await f.call(FOUNDER, 'POST', '/pta/activate', { project: 7 });
  assert.deepEqual([blank.status, blank.body.error], [409, 'partner_confirmation_missing']);
  assert.match(blank.body.detail, /partner’s confirmation is missing/);
  assert.deepEqual(blank.body.not_recorded, [
    { part: 'exchange_brief', missing: ['exchange_type', 'cohort', 'accepted_work_rule'] }, { part: 'responsibilities', missing: ['responsibilities'] },
    { part: 'rights', missing: ['rights.read_pilot', 'rights.status_reports', 'rights.contact_referred', 'rights.use_name'] },
    { part: 'capacity', missing: ['partner_capacity_teams', 'venture_review_minutes'] }, { part: 'baseline', missing: ['baseline', 'baseline_read_on'] }, { part: 'follow_up', missing: ['follow_up_days'] }]);
  await f.call(FOUNDER, 'PATCH', '/pta', { project: 7, revision: 1, ...FULL });
  const before = f.db.prepare('SELECT * FROM growth_partner_pilots').all();
  const full = await f.call(FOUNDER, 'POST', '/pta/activate', { project: 7, confirmed: true, partner_confirmed: true });
  assert.deepEqual([full.status, full.body.error, full.body.not_recorded], [409, 'partner_confirmation_missing', []], 'the venture cannot confirm for the partner');
  assert.deepEqual(f.db.prepare('SELECT * FROM growth_partner_pilots').all(), before);
  const { pilot } = await f.read();
  assert.deepEqual([pilot.state, pilot.activation.allowed, pilot.activation.code], ['draft', false, 'partner_confirmation_missing']);
});

test('each bad value is refused by its field and nothing is written', async () => {
  const f = fixture();
  const cases: Array<[Record<string, unknown>, string, string?]> = [
    [{ exchange_type: 'logo' }, 'exchange_type'], [{ exchange_type: ['sponsorship'] }, 'exchange_type'], [{ scope: 'x'.repeat(1001) }, 'scope'], [{ cohort: 8 }, 'cohort'], [{ accepted_work_rule: {} }, 'accepted_work_rule'],
    [{ partner_capacity_teams: -1 }, 'partner_capacity_teams'], [{ partner_capacity_teams: '8' }, 'partner_capacity_teams'], [{ venture_review_minutes: 1.5 }, 'venture_review_minutes'],
    [{ venture_review_minutes: 10081 }, 'venture_review_minutes'], [{ follow_up_days: 0 }, 'follow_up_days'], [{ follow_up_days: 366 }, 'follow_up_days'], [{ baseline_read_on: '2026-02-30' }, 'baseline_read_on'],
    [{ rights: [] }, 'rights'], [{ rights: { use_name: 1 } }, 'rights.use_name'], [{ rights: { everything: true } }, 'rights.everything'], [{ rights: { costs: true } }, 'rights.costs', 'never_shared'],
    [{ responsibilities: {} }, 'responsibilities'], [{ responsibilities: Array(31).fill({ work: 'x', partner_person: 'y' }) }, 'responsibilities'], [{ responsibilities: [{ partner_person: 'Lee' }] }, 'responsibilities.0.work'],
    [{ responsibilities: [{ work: 'Refer' }] }, 'responsibilities.0'], [{ responsibilities: [{ work: 'Refer', venture_user_id: OTHER }] }, 'responsibilities.0.venture_user_id'],
    [{ responsibilities: [{ work: 'Refer', venture_user_id: '1' }] }, 'responsibilities.0.venture_user_id'],
  ];
  for (const [body, field, code] of cases) {
    const r = await f.call(FOUNDER, 'POST', '/pta', { project: 7, ...body });
    assert.deepEqual([r.status, r.body.error, r.body.field], [400, code ?? 'invalid_field', field], JSON.stringify(body).slice(0, 80));
  }
  assert.deepEqual([f.count('growth_partner_pilots'), f.count('growth_partner_pilot_responsibilities')], [0, 0]);
});

test('a change keeps what it leaves out, clears what it nulls and replaces the responsibility table whole', async () => {
  const f = fixture(); await f.call(FOUNDER, 'POST', '/pta', { project: 7, ...FULL });
  const r = await f.call(COFOUNDER, 'PATCH', '/pta', { project: 7, revision: 1, scope: null, rights: { use_name: true, status_reports: null } });
  assert.deepEqual([r.status, r.body.revision], [200, 2]);
  let { pilot } = await f.read();
  assert.deepEqual([pilot.scope, pilot.cohort, pilot.follow_up_days, pilot.responsibilities.length], [null, '8 teams', 30, 2]);
  assert.deepEqual(pilot.rights, { read_pilot: true, status_reports: null, contact_referred: true, use_name: true });
  assert.deepEqual(Object.keys(pilot.not_recorded), ['scope', 'rights.status_reports']);
  assert.equal((await f.call(FOUNDER, 'PATCH', '/pta', { project: 7, revision: 2, responsibilities: [{ work: 'Write the brief', partner_person: 'Lee Lead' }] })).status, 200);
  ({ pilot } = await f.read());
  assert.deepEqual(pilot.responsibilities.map((x: any) => x.work), ['Write the brief']);
  assert.equal((await f.call(FOUNDER, 'PATCH', '/pta', { project: 7, revision: 3 })).body.error, 'nothing_to_change');
  assert.equal((await f.call(FOUNDER, 'PATCH', '/pta', { project: 7, scope: 'x' })).body.error, 'revision_required');
});

test('a stale save, and one overtaken between its read and its write, is refused and writes no part', async () => {
  const f = fixture(); await f.call(FOUNDER, 'POST', '/pta', { project: 7, ...FULL });
  await f.call(COFOUNDER, 'PATCH', '/pta', { project: 7, revision: 1, cohort: '9 teams' });
  const body = { project: 7, cohort: '4 teams', responsibilities: [{ work: 'Stale row', partner_person: 'Lee Lead' }] };
  const stale = await f.call(FOUNDER, 'PATCH', '/pta', { ...body, revision: 1 });
  assert.deepEqual([stale.status, stale.body.error], [409, 'stale_revision']);
  f.before(() => f.db.exec("UPDATE growth_partner_pilots SET cohort = '10 teams', revision = revision + 1"));
  const raced = await f.call(FOUNDER, 'PATCH', '/pta', { ...body, revision: 2 });
  assert.deepEqual([raced.status, raced.body.error], [409, 'stale_revision']);
  // A save that names the revision another person is just reaching would carry the older read's other fields over theirs.
  f.before(() => f.db.exec("UPDATE growth_partner_pilots SET scope = 'Their scope', revision = revision + 1"));
  const ahead = await f.call(FOUNDER, 'PATCH', '/pta', { project: 7, revision: 4, follow_up_days: 45 });
  assert.deepEqual([ahead.status, ahead.body.error], [409, 'stale_revision']);
  const { pilot } = await f.read();
  assert.deepEqual([pilot.cohort, pilot.revision, pilot.responsibilities.map((x: any) => x.work)], ['10 teams', 3, ['Refer and qualify', 'Review the brief']]);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM activity_logs WHERE action = 'grow_partner_pilot_changed'").get()!.n, 1, 'only the save that happened is logged');
});

test('a partner has one pilot, even when two people start it at once; an ended partner has none', async () => {
  const f = fixture();
  const both = await Promise.all([f.call(FOUNDER, 'POST', '/pta', { project: 7, ...FULL }), f.call(COFOUNDER, 'POST', '/pta', { project: 7, ...FULL })]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  assert.equal(both.find((r) => r.status === 409)!.body.error, 'pilot_exists');
  assert.deepEqual([f.count('growth_partner_pilots'), f.count('growth_partner_pilot_responsibilities')], [1, 2]);
  assert.deepEqual([(await f.call(FOUNDER, 'POST', '/pte', { project: 7 })).body.error], ['partner_ended']);
  f.db.exec("UPDATE growth_partners SET stage = 'ended' WHERE id = 1");
  assert.equal((await f.call(FOUNDER, 'PATCH', '/pta', { project: 7, revision: 1, cohort: '4 teams' })).body.error, 'partner_ended');
  assert.equal((await f.read()).pilot.cohort, '8 teams', 'the draft stays readable');
  const g = fixture();
  g.before(() => g.db.exec("UPDATE growth_partners SET stage = 'ended' WHERE id = 1"));
  assert.equal((await g.call(FOUNDER, 'POST', '/pta', { project: 7 })).body.error, 'partner_ended', 'ended between the read and the write');
  assert.equal(g.count('growth_partner_pilots'), 0);
});

test('only the venture’s people read it, only its writers change it, and nobody else learns anything', async () => {
  const f = fixture(); await f.call(FOUNDER, 'POST', '/pta', { project: 7, ...FULL });
  const writes: Array<[string, string, Record<string, unknown>]> = [['POST', '/pta', {}], ['PATCH', '/pta', { revision: 1, cohort: 'x' }], ['POST', '/pta/activate', {}]];
  for (const [who, status, error] of [[null, 401, 'unauthorized'], [OTHER, 403, 'forbidden'], [PARTNER, 403, 'forbidden'], [INVESTOR, 403, 'forbidden']] as const) {
    const all = [await f.call(who, 'GET', '/pta?project=7')];
    for (const [m, p, b] of writes) all.push(await f.call(who, m, p, { project: 7, ...b }));
    for (const r of all) {
      assert.deepEqual([r.status, r.body.error], [status, error], `user ${who}`);
      assert.doesNotMatch(JSON.stringify(r.body), /Harbour|Lee Lead|8 teams|diagnostic/);
    }
  }
  for (const reader of [ADVISOR, PARTNER_MEMBER]) {
    const seen = await f.read(reader);
    assert.deepEqual([seen.can_write, seen.pilot.cohort, seen.pilot.responsibilities[0].partner_person_hidden, 'partner_person' in seen.pilot.responsibilities[0]], [false, '8 teams', true, false]);
    assert.doesNotMatch(JSON.stringify(seen), /Lee Lead/);
    for (const [m, p, b] of writes) assert.equal((await f.call(reader, m, p, { project: 7, ...b })).body.error, 'forbidden');
  }
  // Another venture's partner is the same 404 as one that does not exist, on every verb.
  for (const uid of ['/ptx', '/nobody']) for (const r of [await f.call(FOUNDER, 'GET', `${uid}?project=7`), await f.call(FOUNDER, 'POST', uid, { project: 7 }), await f.call(FOUNDER, 'PATCH', uid, { project: 7, revision: 1, cohort: 'x' }), await f.call(FOUNDER, 'POST', `${uid}/activate`, { project: 7 })]) {
    assert.deepEqual([r.status, r.body.error, r.body.detail], [404, 'partner_not_found', 'No such partner on this venture.']);
  }
  assert.equal((await f.call(OTHER, 'GET', '/pta?project=8')).status, 404);
  assert.equal((await f.call(FOUNDER, 'GET', '/pta')).body.error, 'venture_required');
  f.db.exec("UPDATE projects SET deleted_at = '2026-12-20' WHERE id = 7");
  assert.equal((await f.call(FOUNDER, 'GET', '/pta?project=7')).body.error, 'venture_not_found');
});

test('a failed read says it could not be read; removing the partner removes its draft; a departed person leaves the row', async () => {
  const f = fixture(); await f.call(FOUNDER, 'POST', '/pta', { project: 7, ...FULL });
  f.db.exec('DELETE FROM project_members WHERE user_id = 2; DELETE FROM users WHERE id = 2');
  assert.deepEqual((await f.read()).pilot.responsibilities[1].venture_person, null);
  f.db.exec('DELETE FROM growth_partners WHERE id = 1');
  assert.deepEqual([f.count('growth_partner_pilots'), f.count('growth_partner_pilot_responsibilities')], [0, 0]);
  f.db.exec('DROP TABLE growth_partner_pilot_responsibilities; DROP TABLE growth_partner_pilots');
  f.db.exec("INSERT INTO growth_partners (id, uid, project_id, name, type) VALUES (1, 'pta', 7, 'Harbour Agency', 'agency')");
  const r = await f.call(FOUNDER, 'GET', '/pta?project=7');
  assert.deepEqual([r.status, r.body.error], [503, 'pilot_unreadable']);
  assert.doesNotMatch(JSON.stringify(r.body), /no such table/);
});
