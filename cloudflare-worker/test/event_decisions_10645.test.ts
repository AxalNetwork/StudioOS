// D10645 part 2 (#10645): private event briefs, field notes and follow-ups, on the Worker's own router and the full
// migrated schema. Every person, venture and event is synthetic. The clock is passed in or pinned.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import router, { mount } from '../src/routes/event_decisions.ts';
import { orgKey, readOptions, review } from '../src/services/eventDecisions.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

after(removeMigratedDatabases);
const SECRET = ['d10645', 'fixture', 'only', 'key', 'padding', 'padding'].join('-');
const NOW = Date.parse('2026-11-13T12:00:00Z');
const ANA = 901, BEN = 902, EVE = 903, ADA = 904, ROOT = 905; // Ana founds venture 81; Ben is on its team, Ada advises it; Eve is on neither.
const OPEN = 501, SECRET_EVENT = 502;

function world() {
  const db = migratedDatabase();
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(`INSERT INTO founders (id, name, email) VALUES (71, '[Ana]', 'ana@example.test'), (72, '[Eve]', 'eve@example.test');
    INSERT INTO users (id, uid, name, email, role, founder_id, is_active, email_verified) VALUES (901, 'u901', '[Ana]', 'ana@example.test', 'founder', 71, 1, 1), (902, 'u902', '[Ben]', 'ben@example.test', 'founder', NULL, 1, 1),
      (903, 'u903', '[Eve]', 'eve@example.test', 'founder', 72, 1, 1), (904, 'u904', '[Ada]', 'ada@example.test', 'advisor', NULL, 1, 1), (905, 'u905', '[Root]', 'root@example.test', 'admin', NULL, 1, 1);
    INSERT INTO projects (id, name, founder_id) VALUES (81, '[Venture 81]', 71), (82, '[Venture 82]', 72);
    INSERT INTO project_members (project_id, user_id, role, status) VALUES (81, 902, 'cofounder', 'accepted'), (81, 904, 'advisor', 'accepted');
    INSERT INTO events (id, slug, host_user_id, title, starts_at, ends_at, timezone, visibility, status, admin_published) VALUES (501, 'open', 905, '[Summit]', '2026-12-10 09:00:00', '2026-12-10 18:00:00', 'Europe/Lisbon', 'public', 'published', 1),
      (502, 'closed', 905, '[Closed dinner]', '2026-12-11 18:00:00', NULL, 'UTC', 'private', 'published', 0);`);
  const env = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any;
  const app = new Hono<any>(); app.route('/e', router);
  app.onError((e, c) => c.json({ error: e.message }, (AUTH_ERROR_STATUSES[e.message] ?? 500) as any));
  const call = async (who: number | null, method: string, path: string, body?: unknown) => {
    const real = Date.now; Date.now = () => NOW;
    const err = console.error; console.error = () => {};
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (who) headers.Authorization = 'Bearer ' + await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
      const res = await app.request('/e' + path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, env);
      return { status: res.status, body: await res.json() as any, cache: res.headers.get('cache-control') };
    } finally { Date.now = real; console.error = err; }
  };
  const ok = async (who: number, method: string, path: string, body?: unknown) => { const r = await call(who, method, path, body); assert.ok(r.status < 300, `${method} ${path}: ${JSON.stringify(r.body)}`); return r.body; };
  const refused = async (who: number | null, method: string, path: string, body: unknown, status: number, code: string) => { const r = await call(who, method, path, body); assert.deepEqual([r.status, r.body.error], [status, code], JSON.stringify(r.body)); return r.body; };
  return { db, env, call, ok, refused };
}
const OFFICIAL = { starts_at: '2026-10-08T09:00:00+01:00', ends_at: '2026-10-08T18:00:00+01:00', timezone: 'Europe/Lisbon', date_source_kind: 'official', date_source_url: 'https://organiser.example/summit', date_read_on: '2026-10-02' };
const AT = { happened_at: '2026-10-08T10:42:00+01:00', timezone: 'Europe/Lisbon' };
const DUE = { due_at: '2026-10-15T10:00:00+01:00', timezone: 'Europe/Lisbon' };
async function decided(w: ReturnType<typeof world>, extra: object = {}) {
  const { brief } = await w.ok(ANA, 'POST', '/briefs', { title: '[Cold-chain summit]', ...OFFICIAL, primary_question: '[Q0]', secondary_questions: ['[Q1]', '[Q2]'], currency: 'EUR', options: { in_person: { money_minor: 77000, days: 2.5, resolves: 'likely', access: 'medium' }, remote: { money_minor: 0 } }, ...extra });
  return (await w.ok(ANA, 'POST', `/briefs/${brief.uid}/decision`, { choice: 'in_person', expected_revision: 1 })).brief;
}
const note = (w: ReturnType<typeof world>, uid: string, body: object) => w.ok(ANA, 'POST', `/briefs/${uid}/notes`, { ...AT, ...body }).then((r) => r.note);

test('it mounts at /api/event-decisions, needs a session and is never cached', async () => {
  const w = world();
  assert.equal(mount.path, '/api/event-decisions');
  assert.equal((await w.call(null, 'GET', '/briefs')).status, 401);
  assert.equal((await w.call(ANA, 'GET', '/briefs')).cache, 'private, no-store');
});

test('an announced date stays unconfirmed until an official source, and reminders wait for it', async () => {
  const w = world();
  let { brief } = await w.ok(ANA, 'POST', '/briefs', { title: '[Investor day]', announced_for: '[spring 2027]', date_source_kind: 'announcement', date_source_url: 'https://news.example/letter', date_read_on: '2026-10-09' });
  assert.deepEqual([brief.date.state, brief.reminder], ['unconfirmed', { allowed: false, reason: 'date_not_verified' }]);
  // A date from an announcement is still not confirmed.
  brief = (await w.ok(ANA, 'PUT', `/briefs/${brief.uid}`, { starts_at: '2027-04-08T09:00:00Z', timezone: 'UTC', expected_revision: 1 })).brief;
  assert.equal(brief.date.state, 'unconfirmed');
  for (const missing of ['date_source_url', 'date_read_on', 'timezone', 'starts_at']) await w.refused(ANA, 'PUT', `/briefs/${brief.uid}`, { date_source_kind: 'official', [missing]: null, expected_revision: 2 }, 400, 'date_source_incomplete');
  brief = (await w.ok(ANA, 'PUT', `/briefs/${brief.uid}`, { date_source_kind: 'official', date_source_url: 'https://organiser.example/day', expected_revision: 2 })).brief;
  assert.deepEqual([brief.date.state, brief.reminder], ['verified', { allowed: true, reason: null }]);
  await w.refused(ANA, 'PUT', `/briefs/${brief.uid}`, { date_read_on: '2026-12-01', expected_revision: 3 }, 400, 'invalid_field');
  await w.refused(ANA, 'PUT', `/briefs/${brief.uid}`, { date_source_url: 'http://organiser.example', expected_revision: 3 }, 400, 'invalid_field');
  const gone = (await w.ok(ANA, 'PUT', `/briefs/${brief.uid}`, { cancelled: true, expected_revision: 3 })).brief;
  assert.deepEqual([gone.date.state, gone.reminder.reason], ['cancelled', 'event_cancelled']);
});

test('a StudioOS event is its own source: a new time, zone or a cancellation reaches the brief', async () => {
  const w = world();
  const { brief } = await w.ok(ANA, 'POST', '/briefs', { event_id: OPEN, primary_question: '[Q]' });
  assert.deepEqual([brief.title, brief.date.state, brief.date.timezone, brief.date.source.kind], ['[Summit]', 'verified', 'Europe/Lisbon', 'studioos_event']);
  await w.refused(ANA, 'PUT', `/briefs/${brief.uid}`, { starts_at: '2027-01-01T00:00:00Z', expected_revision: 1 }, 400, 'event_owns_date');
  await w.refused(ANA, 'POST', '/briefs', { event_id: OPEN }, 409, 'brief_exists');
  w.db.exec("UPDATE events SET starts_at = '2026-12-12 08:00:00', timezone = 'Europe/Madrid' WHERE id = 501");
  let read = (await w.ok(ANA, 'GET', `/briefs/${brief.uid}`)).brief;
  assert.deepEqual([read.date.starts_at, read.date.timezone], ['2026-12-12 08:00:00', 'Europe/Madrid']);
  w.db.exec("UPDATE events SET status = 'cancelled' WHERE id = 501");
  read = (await w.ok(ANA, 'GET', `/briefs/${brief.uid}`)).brief;
  assert.deepEqual([read.date.state, read.reminder.reason], ['cancelled', 'event_cancelled']);
  await w.refused(ANA, 'POST', `/briefs/${brief.uid}/decision`, { choice: 'in_person', expected_revision: 1 }, 409, 'event_cancelled');
});

test('an event the member cannot see is not found, and one they can no longer see says nothing about itself', async () => {
  const w = world();
  await w.refused(ANA, 'POST', '/briefs', { event_id: SECRET_EVENT }, 404, 'event_not_found');
  await w.refused(ANA, 'POST', '/briefs', { event_id: 999 }, 404, 'event_not_found');
  const { brief } = await w.ok(ANA, 'POST', '/briefs', { event_id: OPEN });
  w.db.exec("UPDATE events SET visibility = 'private', admin_published = 0, title = '[Renamed in private]' WHERE id = 501");
  const r = await w.ok(ANA, 'GET', `/briefs/${brief.uid}`);
  assert.equal(r.brief.date.state, 'unavailable');
  assert.doesNotMatch(JSON.stringify(r), /Renamed in private|2026-12-10/);
  w.db.exec("UPDATE events SET status = 'cancelled' WHERE id = 501");
  assert.equal((await w.ok(ANA, 'GET', `/briefs/${brief.uid}`)).brief.date.state, 'unavailable', 'nor that a private one was cancelled');
});

test('a brief is its author’s alone: a teammate, an advisor and an admin all get not found', async () => {
  const w = world();
  const brief = await decided(w);
  for (const who of [BEN, EVE, ADA, ROOT]) {
    assert.deepEqual((await w.ok(who, 'GET', '/briefs')).briefs, []);
    for (const [m, p, b] of [['GET', '', undefined], ['GET', '/review', undefined], ['PUT', '', { title: 'x', expected_revision: 2 }], ['POST', '/decision', { choice: 'host', expected_revision: 2 }], ['POST', '/notes', { kind: 'observation', body: 'x', ...AT }], ['POST', '/followups', { organisation: 'x', purpose: 'x', permitted_use: 'x', ...DUE }], ['POST', '/merge', { from: 'a', into: 'b' }]] as const) {
      await w.refused(who, m, `/briefs/${brief.uid}${p}`, b, 404, 'brief_not_found');
    }
  }
});

test('one primary question, up to two more; a decision needs the question, and declining needs an alternative', async () => {
  const w = world();
  await w.refused(ANA, 'POST', '/briefs', { title: 'x', secondary_questions: ['a', 'b', 'c'] }, 400, 'too_many_questions');
  await w.refused(ANA, 'POST', '/briefs', {}, 400, 'invalid_field');
  const { brief } = await w.ok(ANA, 'POST', '/briefs', { title: '[x]' });
  const at = `/briefs/${brief.uid}`;
  await w.refused(ANA, 'POST', `${at}/decision`, { choice: 'remote', expected_revision: 1 }, 409, 'question_required');
  await w.ok(ANA, 'PUT', at, { primary_question: '[Q]', expected_revision: 1 });
  await w.refused(ANA, 'POST', `${at}/decision`, { choice: 'decline', expected_revision: 2 }, 409, 'alternative_required');
  await w.refused(ANA, 'POST', `${at}/decision`, { choice: 'maybe', expected_revision: 2 }, 400, 'invalid_field');
  await w.refused(ANA, 'POST', `${at}/decision`, { choice: 'remote', expected_revision: 1 }, 409, 'brief_changed');
  const done = (await w.ok(ANA, 'POST', `${at}/decision`, { choice: 'remote', expected_revision: 2 })).brief;
  assert.equal(done.decision.choice, 'remote');
  await w.refused(ANA, 'POST', `${at}/decision`, { choice: 'host', expected_revision: 3 }, 409, 'decision_recorded');
  await w.refused(ANA, 'PUT', at, { primary_question: '[another]', expected_revision: 3 }, 409, 'decision_recorded');
  assert.equal((await w.ok(ANA, 'PUT', at, { cancelled: true, expected_revision: 3 })).brief.date.state, 'cancelled', 'the date can still move');
  await w.refused(ANA, 'PUT', at, { cancelled: false, expected_revision: 3 }, 409, 'brief_changed');
});

test('costs keep zero apart from not recorded, in a named currency and quarter days', () => {
  const o = readOptions({ remote: { money_minor: 0, days: 0.25 } });
  assert.deepEqual([o.remote.money_minor, o.remote.days, o.host.money_minor], [0, 0.25, null]);
  for (const bad of [{ remote: { money_minor: -1 } }, { remote: { money_minor: 1.5 } }, { remote: { days: 0.1 } }, { remote: { days: 366 } }, { online: {} }, { remote: { contact: 'x' } }, [], { remote: { access: 'huge' } }]) assert.throws(() => readOptions(bad), JSON.stringify(bad));
});
test('a cost without a currency is refused', async () => {
  const w = world();
  await w.refused(ANA, 'POST', '/briefs', { title: 'x', options: { remote: { money_minor: 100 } } }, 400, 'invalid_field');
  await w.refused(ANA, 'POST', '/briefs', { title: 'x', starts_at: '2026-10-08T09:00:00Z', ends_at: '2026-10-08T09:00:00Z' }, 400, 'invalid_field');
});

test('a note is private by default; a badge scan keeps the organisation only and is not permission', async () => {
  const w = world();
  const { uid } = await decided(w);
  const seen = await note(w, uid, { kind: 'observation', body: '[Seen]', question: 0, organisation: '[Operator X]' });
  assert.deepEqual([seen.sharing, seen.happened_at], [{ state: 'private' }, '2026-10-08 09:42:00']);
  for (const extra of [{ person: '[Name]' }, { email: 'p@example.test' }, { body: '[Name], phone' }, { question: 0 }, { permitted_how: 'x' }]) {
    await w.refused(ANA, 'POST', `/briefs/${uid}/notes`, { kind: 'badge_scan', organisation: '[Operator Y]', ...AT, ...extra }, 400, 'unknown_field');
  }
  await note(w, uid, { kind: 'badge_scan', organisation: '[Operator Y]' });
  await w.refused(ANA, 'POST', `/briefs/${uid}/notes`, { kind: 'next_step', body: '[Call]', organisation: '[Operator X]', ...AT }, 400, 'invalid_field');
  await note(w, uid, { kind: 'next_step', body: '[Call]', organisation: 'operator x', permitted_how: '[said so]', permitted_for: '[one call]' });
  await w.refused(ANA, 'POST', `/briefs/${uid}/notes`, { kind: 'observation', body: 'x', timezone: 'UTC', happened_at: '2027-01-01T00:00:00Z' }, 400, 'invalid_field');
  await w.refused(ANA, 'POST', `/briefs/${uid}/notes`, { kind: 'observation', body: 'x', ...AT, timezone: 'Mars/One' }, 400, 'invalid_field');
  const b = (await w.ok(ANA, 'GET', `/briefs/${uid}`)).brief;
  assert.deepEqual(b.organisations, [{ key: 'operator x', spellings: ['[Operator X]', 'operator x'], permission: 'recorded' }, { key: 'operator y', spellings: ['[Operator Y]'], permission: 'not_recorded' }]);
  assert.deepEqual(b.notes_per_question.map((q: any) => q.count), [1, 0, 0]);
  assert.throws(() => w.db.exec(`INSERT INTO event_notes (uid, brief_id, user_id, kind, body, organisation, org_key, happened_at, timezone) SELECT 'z', id, user_id, 'badge_scan', 'a name', 'O', 'o', '2026-10-08', 'UTC' FROM event_briefs`), /CHECK/);
});

test('sharing reaches one venture’s team, without the brief, and ends when it is revoked or someone leaves', async () => {
  const w = world();
  const { uid } = await decided(w);
  const n = await note(w, uid, { kind: 'observation', body: '[Shared note]', question: 1 });
  await note(w, uid, { kind: 'observation', body: '[Kept private]' });
  await w.refused(ANA, 'POST', `/notes/${n.uid}/share`, { project_id: 82 }, 404, 'venture_not_found');
  await w.refused(BEN, 'POST', `/notes/${n.uid}/share`, { project_id: 81 }, 404, 'note_not_found');
  const see = async (who: number) => (await w.ok(who, 'GET', '/shared?project_id=81')).notes;
  assert.deepEqual(await see(BEN), []);
  await w.ok(ANA, 'POST', `/notes/${n.uid}/share`, { project_id: 81 });
  const got = await see(BEN);
  assert.deepEqual(got.map((x: any) => [x.body, x.author, x.mine]), [['[Shared note]', '[Ana]', false]]);
  assert.doesNotMatch(JSON.stringify(got), /Q1|Cold-chain|Kept private|question/);
  for (const who of [EVE, ADA, ROOT]) await w.refused(who, 'GET', '/shared?project_id=81', undefined, 404, 'venture_not_found');
  await w.refused(BEN, 'POST', `/notes/${n.uid}/revoke`, {}, 404, 'note_not_found');
  await w.refused(BEN, 'DELETE', `/notes/${n.uid}`, undefined, 404, 'note_not_found');
  await w.ok(ANA, 'POST', `/notes/${n.uid}/revoke`);
  assert.deepEqual(await see(BEN), []);
  assert.equal((await w.ok(ANA, 'GET', `/briefs/${uid}`)).brief.notes.find((x: any) => x.uid === n.uid).sharing.state, 'revoked');
  await w.ok(ANA, 'POST', `/notes/${n.uid}/share`, { project_id: 81 });
  w.db.exec("UPDATE project_members SET status = 'removed' WHERE user_id = 902");
  await w.refused(BEN, 'GET', '/shared?project_id=81', undefined, 404, 'venture_not_found');
  w.db.exec("UPDATE project_members SET status = 'accepted' WHERE user_id = 902; UPDATE projects SET founder_id = 72 WHERE id = 81");
  assert.deepEqual(await see(BEN), [], 'a note whose author left the team');
  await w.ok(ANA, 'DELETE', `/notes/${n.uid}`);
  assert.equal((w.db.prepare('SELECT COUNT(*) AS n FROM event_notes').get() as any).n, 1);
});

test('a follow-up needs an owner, a purpose and a permitted use, one per organisation', async () => {
  const w = world();
  const { uid } = await decided(w);
  const at = `/briefs/${uid}/followups`;
  for (const missing of ['purpose', 'permitted_use', 'organisation', 'due_at']) await w.refused(ANA, 'POST', at, { organisation: '[X]', purpose: 'p', permitted_use: 'u', ...DUE, [missing]: ' ' }, 400, 'invalid_field');
  const f = (await w.ok(ANA, 'POST', at, { organisation: 'Operator X', purpose: '[Estimate]', permitted_use: '[One call]', ...DUE })).followup;
  assert.deepEqual([f.owner.me, f.due_at, f.status], [true, '2026-10-15 09:00:00', 'open']);
  await w.refused(ANA, 'POST', at, { organisation: 'Operator-X B.V.', purpose: 'p', permitted_use: 'u', ...DUE }, 409, 'followup_exists');
  for (const owner of [EVE, ADA, ROOT]) await w.refused(ANA, 'POST', at, { organisation: 'Y', purpose: 'p', permitted_use: 'u', owner_user_id: owner, project_id: 81, ...DUE }, 400, 'owner_not_on_team');
  await w.refused(ANA, 'POST', at, { organisation: 'Y', purpose: 'p', permitted_use: 'u', owner_user_id: BEN, project_id: 82, ...DUE }, 404, 'venture_not_found');
  const given = (await w.ok(ANA, 'POST', at, { organisation: 'Y', purpose: '[Pilot]', permitted_use: '[Proposal]', owner_user_id: BEN, project_id: 81, ...DUE })).followup;
  const list = (await w.ok(BEN, 'GET', '/followups')).followups;
  assert.deepEqual(list.map((x: any) => x.uid), [given.uid]);
  assert.doesNotMatch(JSON.stringify(list), /Cold-chain|\[Q/);
  await w.refused(BEN, 'POST', `/followups/${f.uid}/close`, { status: 'missed' }, 404, 'followup_not_found');
  await w.refused(BEN, 'POST', `/followups/${given.uid}/close`, { status: 'outcome' }, 400, 'invalid_field');
  await w.refused(BEN, 'POST', `/followups/${given.uid}/close`, { status: 'missed', outcome: 'x' }, 400, 'invalid_field');
  await w.ok(BEN, 'POST', `/followups/${given.uid}/close`, { status: 'outcome', outcome: '[Signed]' });
  await w.refused(ANA, 'POST', `/followups/${given.uid}/close`, { status: 'missed' }, 409, 'followup_closed');
  w.db.exec("UPDATE project_members SET status = 'removed' WHERE user_id = 902");
  assert.deepEqual((await w.ok(BEN, 'GET', '/followups')).followups, []);
  await w.refused(BEN, 'POST', `/followups/${given.uid}/close`, { status: 'missed' }, 404, 'followup_not_found');
});

test('spellings are one organisation; merging two names leaves one reminder and never loses a result', async () => {
  for (const [a, b] of [['Operator X', 'Operator-X BV'], ['OPERATOR X B.V.', 'operator  x'], ['Café Ltd.', 'Cafe'], ['Acme, Inc.', 'acme']]) assert.equal(orgKey(a), orgKey(b), `${a} / ${b}`);
  assert.notEqual(orgKey('Operator X'), orgKey('Operator Y'));
  assert.equal(orgKey('SA'), 'sa', 'a name that is only a legal form keeps it');
  const w = world();
  const { uid } = await decided(w);
  const follow = (organisation: string) => w.ok(ANA, 'POST', `/briefs/${uid}/followups`, { organisation, purpose: 'p', permitted_use: 'u', ...DUE }).then((r) => r.followup);
  await note(w, uid, { kind: 'observation', body: '[n]', organisation: 'OpX' });
  const a = await follow('OpX'); const z = await follow('Operator X');
  assert.deepEqual(await w.ok(ANA, 'POST', `/briefs/${uid}/merge`, { from: 'OpX', into: 'Operator X' }), { org_key: 'operator x', notes_moved: 1, reminders_merged: 2 });
  const b = (await w.ok(ANA, 'GET', `/briefs/${uid}`)).brief;
  assert.deepEqual(b.followups.map((f: any) => f.uid), [z.uid]);
  assert.deepEqual(b.organisations.map((o: any) => [o.key, o.spellings]), [['operator x', ['OpX', 'Operator X']]]);
  await w.refused(ANA, 'POST', `/followups/${a.uid}/close`, { status: 'missed' }, 409, 'followup_closed');
  const c = await follow('Buyer W');
  await w.ok(ANA, 'POST', `/followups/${c.uid}/close`, { status: 'outcome', outcome: '[Signed]' });
  await w.refused(ANA, 'POST', `/briefs/${uid}/merge`, { from: 'Buyer W', into: 'Operator X' }, 409, 'followup_has_result');
  await w.refused(ANA, 'POST', `/briefs/${uid}/merge`, { from: 'Buyer W', into: 'buyer-w' }, 409, 'same_organisation');
  const alone = await w.ok(ANA, 'POST', `/briefs/${uid}/merge`, { from: 'Buyer W', into: 'Wholesale' });
  assert.equal(alone.reminders_merged, 0);
  assert.ok((await w.ok(ANA, 'GET', `/briefs/${uid}`)).brief.followups.some((f: any) => f.org_key === 'wholesale' && f.outcome === '[Signed]'));
});

test('the 30-day review judges research and commerce apart; no eligible meeting is unmeasured, never 0', async () => {
  const w = world();
  const { uid } = await decided(w);
  const read = async () => (await w.ok(ANA, 'GET', `/briefs/${uid}/review`)).review;
  let r = await read();
  assert.deepEqual([r.state, r.commercial.rate, r.commercial.reason, r.research.accepted, r.decision.spent], ['open', null, 'no_followups', null, null]);
  assert.deepEqual(r.decision.planned, { money_minor: 77000, currency: 'EUR', days: 2.5 });
  await note(w, uid, { kind: 'badge_scan', organisation: 'Scanned Co' });
  const f: any = {};
  for (const o of ['Missed', 'Held', 'Won', 'Still open']) f[o] = (await w.ok(ANA, 'POST', `/briefs/${uid}/followups`, { organisation: o, purpose: 'p', permitted_use: 'u', ...DUE })).followup.uid;
  await w.ok(ANA, 'POST', `/followups/${f.Missed}/close`, { status: 'missed' });
  r = await read();
  assert.deepEqual([r.commercial.eligible, r.commercial.rate, r.commercial.reason], [0, null, 'result_not_recorded'], 'a missed or open one is not eligible, and an open one is not a meeting that was not held');
  await w.ok(ANA, 'POST', `/followups/${f.Held}/close`, { status: 'no_outcome' });
  assert.deepEqual([(await read()).commercial.rate, (await read()).commercial.reason], [0, null], 'a held meeting with nothing is a measured 0');
  await w.ok(ANA, 'POST', `/followups/${f.Won}/close`, { status: 'outcome', outcome: '[Signed]' });
  r = await read();
  assert.deepEqual([r.commercial.confirmed, r.commercial.eligible, r.commercial.rate, r.commercial.scanned_only], [1, 2, 0.5, ['Scanned Co']]);
  assert.deepEqual([r.research.reason, r.research.questions.map((q: any) => q.answer)], ['no_answer_linked', [null, null, null]], 'a question nobody linked is not recorded, never 0 accepted');
  assert.ok(!('score' in r));
});

test('the review opens 30 days after the event ends, and says why when it cannot', async () => {
  const w = world();
  const user = { id: ANA, role: 'founder' } as any;
  const { uid } = await decided(w); // ends 2026-10-08 17:00Z
  const at = (t: string) => review(w.env, user, uid, async () => [], Date.parse(t));
  assert.deepEqual(await at('2026-11-07T16:59:59Z'), { state: 'not_yet', opens_on: '2026-11-07' });
  assert.equal((await at('2026-11-07T17:00:00Z')).state, 'open');
  const state = async (b: object, choice: string) => {
    const { brief } = await w.ok(ANA, 'POST', '/briefs', { title: '[x]', primary_question: '[Q]', alternative: '[Calls]', ...b });
    if (choice) await w.ok(ANA, 'POST', `/briefs/${brief.uid}/decision`, { choice, expected_revision: 1 });
    return (await w.ok(ANA, 'GET', `/briefs/${brief.uid}/review`)).review.state;
  };
  assert.equal(await state(OFFICIAL, ''), 'no_decision');
  assert.equal(await state(OFFICIAL, 'decline'), 'not_applicable');
  assert.equal(await state({ announced_for: '[spring]' }, 'remote'), 'date_not_verified');
});

test('nothing outside this feature reads a private note, and a failed read says so', async () => {
  const dir = new URL('../src/', import.meta.url);
  const files = (readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts'));
  const readers = files.filter((f) => /\bevent_(notes|briefs|followups|answer_links)\b/.test(readFileSync(new URL(f, dir), 'utf8')));
  assert.deepEqual(readers.sort(), ['services/eventDecisions.ts'], 'a listing or a directory that named these tables would fail here');
  assert.doesNotMatch(readFileSync(new URL('services/eventDecisions.ts', dir), 'utf8'), /(INSERT INTO|(?<!DO )UPDATE|DELETE FROM) (?!event_(notes|briefs|followups|answer_links)\b)\w+/);
  const w = world();
  w.env.DB = { ...w.env.DB, prepare(sql: string) { if (/FROM event_briefs/.test(sql)) throw new Error('D1_ERROR: synthetic secret'); return d1Over(w.db).prepare(sql); } };
  const r = await w.call(ANA, 'GET', '/briefs');
  assert.deepEqual([r.status, r.body.error], [503, 'event_decisions_unreadable']);
  assert.doesNotMatch(JSON.stringify(r.body.message), /synthetic secret/);
});

test('a public event its host cancels reads as cancelled, though cancelling also takes it off the public feed', async () => {
  const w = world();
  w.db.exec("UPDATE events SET approved_at = '2026-11-01T00:00:00.000Z' WHERE id = 501");
  const { brief } = await w.ok(ANA, 'POST', '/briefs', { event_id: OPEN, primary_question: '[Q]' });
  // Exactly what POST /api/events/:id/cancel writes.
  assert.match(readFileSync(new URL('../src/routes/events.ts', import.meta.url), 'utf8'), /UPDATE events SET status = 'cancelled', admin_published = 0,/);
  w.db.exec("UPDATE events SET status = 'cancelled', admin_published = 0 WHERE id = 501");
  const read = (await w.ok(ANA, 'GET', `/briefs/${brief.uid}`)).brief;
  assert.deepEqual([read.date.state, read.reminder.reason], ['cancelled', 'event_cancelled']);
  await w.refused(ANA, 'POST', `/briefs/${brief.uid}/decision`, { choice: 'in_person', expected_revision: 1 }, 409, 'event_cancelled');
});

test('a support session acting as the member reads and changes nothing here', async () => {
  const w = world();
  const { uid } = await decided(w);
  const n = await note(w, uid, { kind: 'observation', body: '[private words]' });
  const token = await new SignJWT({ user_id: ANA, impersonated_by: ROOT }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
  const app = new Hono<any>(); app.route('/e', router);
  for (const [method, path] of [['GET', '/briefs'], ['GET', `/briefs/${uid}`], ['GET', '/shared?project_id=81'], ['POST', `/notes/${n.uid}/share`], ['DELETE', `/notes/${n.uid}`]]) {
    const r = await app.request('/e' + path, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, ...(method === 'POST' ? { body: '{"project_id":81}' } : {}) }, w.env);
    const said = await r.text();
    assert.equal(r.status, 403, `${method} ${path}: ${said}`);
    assert.match(said, /support_session_refused/); assert.doesNotMatch(said, /private words/);
  }
});

test('a merged name stays merged: typed again it is the same organisation, with the same one follow-up', async () => {
  const w = world();
  const { uid } = await decided(w);
  const at = `/briefs/${uid}/followups`, f = { purpose: 'p', permitted_use: 'u', ...DUE };
  await w.ok(ANA, 'POST', at, { organisation: 'OpX', ...f });
  await w.ok(ANA, 'POST', `/briefs/${uid}/merge`, { from: 'OpX', into: 'Operator X' });
  await w.refused(ANA, 'POST', at, { organisation: 'OpX', ...f }, 409, 'followup_exists');
  await note(w, uid, { kind: 'badge_scan', organisation: 'Opx Ltd' });
  await w.ok(ANA, 'POST', `/briefs/${uid}/merge`, { from: 'Operator X', into: 'Operator Holdings' });
  await w.refused(ANA, 'POST', at, { organisation: 'OpX', ...f }, 409, 'followup_exists');
  await w.refused(ANA, 'POST', `/briefs/${uid}/merge`, { from: 'Operator Holdings', into: 'OpX' }, 409, 'same_organisation');
  const b = (await w.ok(ANA, 'GET', `/briefs/${uid}`)).brief;
  assert.deepEqual([b.organisations.map((o: any) => o.key), b.followups.length], [['operator holdings'], 1]);
});

test('names that differ only by a vowel sign or a voicing mark are two organisations', () => {
  for (const [a, b] of [['मीरा', 'मारा'], ['ガス', 'カス'], ['กา', 'กี']]) assert.notEqual(orgKey(a), orgKey(b), `${a} / ${b}`);
  assert.equal(orgKey('Müller GmbH'), orgKey('muller'));
});

test('the day the review opens is the day where the event is', async () => {
  const w = world();
  const user = { id: ANA, role: 'founder' } as any;
  const opens = async (starts_at: string, ends_at: string, timezone: string) => { const b = await decided(w, { starts_at, ends_at, timezone }); return (await review(w.env, user, b.uid, async () => [], Date.parse('2026-10-20T00:00:00Z')) as any).opens_on; };
  assert.equal(await opens('2026-10-09T01:00:00+09:00', '2026-10-09T05:00:00+09:00', 'Asia/Tokyo'), '2026-11-08');
  assert.equal(await opens('2026-10-08T09:00:00-07:00', '2026-10-08T18:00:00-07:00', 'America/Los_Angeles'), '2026-11-07');
});

test('a merge never discards an open follow-up or a result: with a closed one on either side, nothing changes', async () => {
  const w = world();
  const { uid } = await decided(w);
  const f = { purpose: 'p', permitted_use: 'u', ...DUE };
  const add = (organisation: string) => w.ok(ANA, 'POST', `/briefs/${uid}/followups`, { organisation, ...f }).then((r) => r.followup);
  await add('Aa'); const b = await add('Bb');
  await note(w, uid, { kind: 'observation', body: '[n]', organisation: 'Aa' });
  await w.ok(ANA, 'POST', `/followups/${b.uid}/close`, { status: 'outcome', outcome: '[Signed]' });
  const rows = () => JSON.stringify([w.db.prepare('SELECT org_key, status, outcome FROM event_followups ORDER BY id').all(), w.db.prepare('SELECT org_key FROM event_notes').all(), w.db.prepare('SELECT aliases_json FROM event_briefs').all()]);
  const before = rows();
  const into = await w.refused(ANA, 'POST', `/briefs/${uid}/merge`, { from: 'Aa', into: 'Bb' }, 409, 'followup_has_result');
  const back = await w.refused(ANA, 'POST', `/briefs/${uid}/merge`, { from: 'Bb', into: 'Aa' }, 409, 'followup_has_result');
  for (const r of [into, back]) { assert.match(r.message, /^“?Bb”? already has a recorded result/); assert.doesNotMatch(r.message, /other way round/); }
  assert.equal(rows(), before);
});

test('a note stays with the question it answered when the questions change, and a question with notes is not taken off', async () => {
  const w = world();
  const { brief } = await w.ok(ANA, 'POST', '/briefs', { title: '[x]', primary_question: '[P]', secondary_questions: ['[A]', '[B]'] });
  const at = `/briefs/${brief.uid}`;
  await note(w, brief.uid, { kind: 'observation', body: '[on P]', question: 0 });
  const onA = await note(w, brief.uid, { kind: 'observation', body: '[on A]', question: 1 });
  await note(w, brief.uid, { kind: 'observation', body: '[on B]', question: 2 });
  await note(w, brief.uid, { kind: 'observation', body: '[on none]' });
  let revision = 1;
  const put = async (body: object) => { const b = (await w.ok(ANA, 'PUT', at, { ...body, expected_revision: revision })).brief; revision = b.revision; return b; };
  // Which question's words each note sits under.
  const under = (b: any) => Object.fromEntries(b.notes.map((n: any) => [n.body, b.questions.find((q: any) => q.index === n.question)?.text ?? null]));
  const same = { '[on P]': '[P]', '[on A]': '[A]', '[on B]': '[B]', '[on none]': null };
  // Taking [A] off would leave its note counted under [B].
  const said = await w.refused(ANA, 'PUT', at, { secondary_questions: ['[B]'], title: '[y]', expected_revision: 1 }, 409, 'question_has_notes');
  assert.match(said.message, /\[A\]/);
  await w.refused(ANA, 'PUT', at, { secondary_questions: ['[B]', '[C]'], expected_revision: 1 }, 409, 'question_has_notes');
  await w.refused(ANA, 'PUT', at, { primary_question: null, expected_revision: 1 }, 409, 'question_has_notes');
  let b = (await w.ok(ANA, 'GET', at)).brief;
  assert.deepEqual([b.title, b.revision, under(b)], ['[x]', 1, same], 'a refused save changes nothing');
  // In another order, each note follows its question.
  b = await put({ primary_question: '[B]', secondary_questions: ['[P]', '[A]'] });
  assert.deepEqual([under(b), b.notes_per_question.map((q: any) => q.count)], [same, [1, 1, 1]]);
  // Reworded in place, a question keeps its notes.
  b = await put({ secondary_questions: ['[P, reworded]', '[A]'] });
  assert.deepEqual(under(b), { ...same, '[on P]': '[P, reworded]' });
  // A question with no notes comes off, and the one after it keeps its own.
  b = await put({ secondary_questions: ['[P, reworded]', '[A]'], title: '[z]' });
  await w.ok(ANA, 'DELETE', `/notes/${onA.uid}`);
  b = await put({ primary_question: '[P, reworded]', secondary_questions: ['[A]', '[B]'] });
  b = await put({ secondary_questions: ['[B]'] });
  assert.deepEqual([under(b), b.notes_per_question.map((q: any) => q.count)], [{ '[on P]': '[P, reworded]', '[on B]': '[B]', '[on none]': null }, [1, 1]]);
  // The primary question is its own field, so it can be reworded while another comes off.
  b = await put({ secondary_questions: ['[B]', '[C]'] });
  b = await put({ primary_question: '[P, again]', secondary_questions: ['[B]'] });
  assert.deepEqual(under(b), { '[on P]': '[P, again]', '[on B]': '[B]', '[on none]': null });
  // A save on an old revision moves no note.
  await w.refused(ANA, 'PUT', at, { primary_question: '[B]', secondary_questions: ['[P, again]'], expected_revision: 1 }, 409, 'brief_changed');
  assert.equal(under((await w.ok(ANA, 'GET', at)).brief)['[on B]'], '[B]');
});

test('a save overtaken between its read and its write moves no note, and a note written in between is never put under another question', async () => {
  const w = world();
  const { brief } = await w.ok(ANA, 'POST', '/briefs', { title: '[x]', primary_question: '[P]', secondary_questions: ['[A]', '[B]'] });
  await note(w, brief.uid, { kind: 'observation', body: '[on B]', question: 2 });
  const between = (sql: string) => { const db = w.env.DB; w.env.DB = { ...db, prepare: db.prepare.bind(db), batch: (s: any) => { w.env.DB = db; w.db.exec(sql); return db.batch(s); } }; };
  const at = () => Object.fromEntries((w.db.prepare('SELECT body, question FROM event_notes').all() as any[]).map((n) => [n.body, n.question]));
  between('UPDATE event_briefs SET revision = 2');
  await w.refused(ANA, 'PUT', `/briefs/${brief.uid}`, { secondary_questions: ['[B]'], expected_revision: 1 }, 409, 'brief_changed');
  assert.deepEqual(at(), { '[on B]': 2 });
  between(`INSERT INTO event_notes (uid, brief_id, user_id, kind, body, question, happened_at, timezone) SELECT 'late', id, user_id, 'observation', '[on A]', 1, '2026-10-08 09:00:00', 'UTC' FROM event_briefs`);
  await w.ok(ANA, 'PUT', `/briefs/${brief.uid}`, { secondary_questions: ['[B]'], expected_revision: 2 });
  assert.deepEqual(at(), { '[on B]': 1, '[on A]': null });
});

test('two questions in the same words are two questions: neither takes the other’s notes', async () => {
  const w = world();
  const { brief } = await w.ok(ANA, 'POST', '/briefs', { title: '[x]', primary_question: '[P]', secondary_questions: ['[A]', '[same]'] });
  await note(w, brief.uid, { kind: 'observation', body: '[on A]', question: 1 });
  await note(w, brief.uid, { kind: 'observation', body: '[on same]', question: 2 });
  // [A] is reworded into the words the next one already has.
  const b = (await w.ok(ANA, 'PUT', `/briefs/${brief.uid}`, { secondary_questions: ['[same]', '[same]'], expected_revision: 1 })).brief;
  assert.deepEqual(b.notes.map((n: any) => [n.body, n.question]), [['[on A]', 1], ['[on same]', 2]]);
});

test('with one question taken off and the other reworded, which one is left is not guessed; another brief’s notes never move', async () => {
  const w = world();
  const three = { primary_question: '[P]', secondary_questions: ['[A]', '[B]'] };
  const { brief } = await w.ok(ANA, 'POST', '/briefs', { title: '[x]', ...three });
  const other = (await w.ok(ANA, 'POST', '/briefs', { title: '[other]', ...three })).brief;
  const n = await note(w, brief.uid, { kind: 'observation', body: '[on A]', question: 1 });
  await note(w, other.uid, { kind: 'observation', body: '[on the other’s B]', question: 2 });
  await w.refused(ANA, 'PUT', `/briefs/${brief.uid}`, { secondary_questions: ['[B, reworded]'], expected_revision: 1 }, 409, 'question_has_notes');
  await w.ok(ANA, 'DELETE', `/notes/${n.uid}`);
  await w.ok(ANA, 'PUT', `/briefs/${brief.uid}`, { secondary_questions: ['[B]'], expected_revision: 1 });
  assert.deepEqual((await w.ok(ANA, 'GET', `/briefs/${other.uid}`)).brief.notes.map((x: any) => x.question), [2]);
});

test('with every follow-up missed there was no meeting; the reason says so only then', async () => {
  const w = world();
  const { uid } = await decided(w);
  const one = (await w.ok(ANA, 'POST', `/briefs/${uid}/followups`, { organisation: 'X', purpose: 'p', permitted_use: 'u', ...DUE })).followup;
  const reason = async () => (await w.ok(ANA, 'GET', `/briefs/${uid}/review`)).review.commercial.reason;
  assert.equal(await reason(), 'result_not_recorded');
  await w.ok(ANA, 'POST', `/followups/${one.uid}/close`, { status: 'missed' });
  assert.equal(await reason(), 'no_eligible_meetings');
});

test('a day that does not exist is refused as a field, wherever a date is typed, and never moved to another day', async () => {
  const w = world();
  for (const date_read_on of ['2026-13-01', '2026-02-30', '2026-00-10']) await w.refused(ANA, 'POST', '/briefs', { title: 'x', date_read_on }, 400, 'invalid_field');
  for (const starts_at of ['2026-02-30T09:00:00Z', '2026-02-29T09:00:00+01:00', '2026-04-31T09:00:00Z', '2026-13-01T09:00:00Z']) await w.refused(ANA, 'POST', '/briefs', { title: 'x', starts_at, timezone: 'UTC' }, 400, 'invalid_field');
  const { uid } = await decided(w);
  await w.refused(ANA, 'POST', `/briefs/${uid}/notes`, { kind: 'observation', body: 'x', happened_at: '2026-02-30T09:00:00Z', timezone: 'UTC' }, 400, 'invalid_field');
  await w.refused(ANA, 'POST', `/briefs/${uid}/followups`, { organisation: 'X', purpose: 'p', permitted_use: 'u', due_at: '2027-02-30T09:00:00Z', timezone: 'UTC' }, 400, 'invalid_field');
  // The day is the one written, not the one it is in UTC; a leap day exists.
  const b = (await w.ok(ANA, 'POST', '/briefs', { title: 'x', starts_at: '2028-02-29T00:30:00+02:00', timezone: 'Europe/Helsinki' })).brief;
  assert.equal(b.date.starts_at, '2028-02-28 22:30:00');
});
