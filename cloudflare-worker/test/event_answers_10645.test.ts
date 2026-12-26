// D10645 part 4 (#10645): a question on an event brief is linked to the member's own frozen decision packet (#10613), and
// the 30-day review counts what its reviewer accepted. The Worker's own router on the full migrated schema; all synthetic.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import router from '../src/routes/event_decisions.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { migratedDatabase, removeMigratedDatabases } from './_storage_schema.ts';

after(removeMigratedDatabases);
const SECRET = ['d10645p4', 'fixture', 'only', 'key', 'padding', 'padding'].join('-');
const NOW = Date.parse('2026-11-13T12:00:00Z');
const ANA = 901, BEN = 902, EVE = 903; // Ana owns study 9 and its packets; Ben reviews them; Eve owns study 10.
const uid = (n: number) => String(n).padStart(32, 'a');
const PACKET = uid(1), OTHER = uid(2), EVES = uid(3), DRAFT_ONLY = uid(4);

function world(t: any) {
  const db = migratedDatabase();
  t.after(() => db.close());
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(`INSERT INTO users (id, uid, name, email, role, is_active, email_verified) VALUES (901, 'u901', '[Ana]', 'ana@example.test', 'founder', 1, 1), (902, 'u902', '[Ben]', 'ben@example.test', 'founder', 1, 1), (903, 'u903', '[Eve]', 'eve@example.test', 'founder', 1, 1);
    INSERT INTO research_projects (id, uid, owner_user_id, title, question, objective, created_by) VALUES (9, 'study-ana', 901, '[Study]', 'Q', 'O', 901), (10, 'study-eve', 903, '[Eve study]', 'Q', 'O', 903);
    INSERT INTO research_studies (project_id, owner_user_id, product, created_by) VALUES (9, 901, 'Tool', 901), (10, 903, 'Tool', 903);
    INSERT INTO research_study_reports (id, uid, project_id, version, part_count, bytes, taken_by) VALUES (1, 'report-ana', 9, 1, 1, 2, 901), (2, 'report-eve', 10, 1, 1, 2, 903);
    INSERT INTO research_packets (id, uid, project_id, title, purpose, rubric_json, created_by) VALUES (1, '${PACKET}', 9, '[Packet]', 'p', '["c"]', 901), (2, '${OTHER}', 9, '[Second packet]', 'p', '["c"]', 901),
      (3, '${EVES}', 10, '[Eve packet]', 'p', '["c"]', 903), (4, '${DRAFT_ONLY}', 9, '[Never frozen]', 'p', '["c"]', 901);`);
  const freeze = (id: number, packet: number, version: number) => db.exec(`INSERT INTO research_packet_versions (id, uid, packet_id, version, report_id, title, purpose, rubric_json, rendition_key, rendition_sha256) VALUES (${id}, 'version-${id}', ${packet}, ${version}, ${packet === 3 ? 2 : 1}, '[Packet ${packet}]', 'p', '["c"]', 'k${id}', '${'0'.repeat(64)}');
    INSERT INTO research_packet_items (version_id, position, item_key, kind, title, body) VALUES (${id}, 1, 'a', 'evidence', '[Evidence v${id}]', 'b'), (${id}, 2, 'b', 'assumption', '[Assumption]', 'b'), (${id}, 3, 'c', 'question', '[Open question]', 'b');`);
  freeze(11, 1, 1); freeze(21, 2, 1); freeze(31, 3, 1);
  let n = 0;
  const decide = (version: number, kind: 'accept' | 'return' | 'decline') => { n += 1; db.exec(`INSERT INTO research_packet_decisions (id, uid, packet_id, version_id, reviewer_user_id, kind, item_key, reason, rubric_met_json, request_id, request_sha256, recorded_at)
    SELECT ${n}, 'decision-${n}', packet_id, id, 902, '${kind}', ${kind === 'return' ? "'a'" : 'NULL'}, '[Reason]', '[0]', 'request-${n}', '${'0'.repeat(64)}', '2026-11-0${n} 09:00:00' FROM research_packet_versions WHERE id = ${version}`); return n; };
  const reopen = (decision: number) => db.exec(`INSERT INTO research_packet_reopenings (packet_id, decision_id, reason, reopened_by) SELECT packet_id, id, '[Why]', 901 FROM research_packet_decisions WHERE id = ${decision}`);
  const env = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development' } as any;
  const app = new Hono<any>(); app.route('/e', router);
  app.onError((e, c) => c.json({ error: e.message }, (AUTH_ERROR_STATUSES[e.message] ?? 500) as any));
  const call = async (who: number | null, method: string, path: string, body?: unknown, support = false) => {
    const real = Date.now, err = console.error; Date.now = () => NOW; console.error = () => {};
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (who) headers.Authorization = 'Bearer ' + await new SignJWT({ user_id: who, ...(support ? { impersonated_by: 9000 } : {}) }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
      const res = await app.request('/e' + path, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, env);
      return { status: res.status, body: await res.json() as any };
    } finally { Date.now = real; console.error = err; }
  };
  const ok = async (method: string, path: string, body?: unknown, who = ANA) => { const r = await call(who, method, path, body); assert.ok(r.status < 300, `${method} ${path}: ${JSON.stringify(r.body)}`); return r.body; };
  const refused = async (method: string, path: string, body: unknown, status: number, code: string, who: number | null = ANA) => { const r = await call(who, method, path, body); assert.deepEqual([r.status, r.body.error], [status, code], JSON.stringify(r.body)); };
  const brief = async (choice: string | null = 'in_person', who = ANA) => {
    const made = (await ok('POST', '/briefs', { title: '[Summit]', starts_at: '2026-10-08T09:00:00Z', timezone: 'UTC', date_source_kind: 'official', date_source_url: 'https://organiser.example/s', date_read_on: '2026-10-02', primary_question: '[Q0]', secondary_questions: ['[Q1]', '[Q2]'], alternative: '[A]' }, who)).brief;
    if (choice) await ok('POST', `/briefs/${made.uid}/decision`, { choice, expected_revision: 1 }, who);
    return made.uid as string;
  };
  const research = async (b: string) => (await ok('GET', `/briefs/${b}/review`)).review.research;
  const links = () => Number((db.prepare('SELECT COUNT(*) AS n FROM event_answer_links').get() as any).n);
  return { db, call, ok, refused, brief, research, links, freeze, decide, reopen };
}

test('only an accept that stands counts: waiting, returned, declined and reopened do not', async (t) => {
  const w = world(t), b = await w.brief();
  await w.ok('PUT', `/briefs/${b}/answers/0`, { packet_uid: PACKET, version: 1, item_key: 'a' });
  let r = await w.research(b);
  assert.deepEqual([r.accepted, r.reason, r.questions[0].answer], [0, null, { state: 'not_decided', packet_uid: PACKET, title: '[Packet 1]', version: 1, latest_version: 1, evidence: '[Evidence v11]', decided_at: null, reviewer: null }]);
  assert.deepEqual([r.questions[1].answer, r.questions[2].answer], [null, null], 'the rest are still not recorded');
  const d = w.decide(11, 'accept');
  r = await w.research(b);
  assert.deepEqual([r.accepted, r.questions[0].answer.state, r.questions[0].answer.decided_at, r.questions[0].answer.reviewer], [1, 'accepted', '2026-11-01 09:00:00', '[Ben]']);
  w.reopen(d);
  r = await w.research(b);
  assert.deepEqual([r.accepted, r.questions[0].answer.state, r.questions[0].answer.decided_at], [0, 'not_decided', null], 'a reopened accept is taken back');
  const e = w.decide(11, 'decline');
  assert.deepEqual([(await w.research(b)).accepted, (await w.research(b)).questions[0].answer.state], [0, 'declined']);
  w.reopen(e); w.decide(11, 'return');
  assert.deepEqual([(await w.research(b)).accepted, (await w.research(b)).questions[0].answer.state], [0, 'returned']);
  w.decide(11, 'accept');
  assert.equal((await w.research(b)).accepted, 1, 'the newest decision that stands is the one read, as the packet reads it');
});

test('a decision belongs to its version: a link stays on the version it named, and says when a newer one exists', async (t) => {
  const w = world(t), b = await w.brief();
  await w.ok('PUT', `/briefs/${b}/answers/1`, { packet_uid: PACKET, version: 1 });
  w.freeze(12, 1, 2); w.decide(12, 'accept');
  let a = (await w.research(b)).questions[1].answer;
  assert.deepEqual([a.state, a.version, a.latest_version, a.evidence], ['not_decided', 1, 2, null]);
  await w.ok('PUT', `/briefs/${b}/answers/1`, { packet_uid: PACKET, version: 2, item_key: 'a' });
  a = (await w.research(b)).questions[1].answer;
  assert.deepEqual([a.state, a.version, a.evidence, w.links()], ['accepted', 2, '[Evidence v12]', 1], 'linking again replaces the link');
  await w.ok('PUT', `/briefs/${b}/answers/2`, { packet_uid: OTHER, version: 1 });
  assert.equal((await w.research(b)).accepted, 1);
  await w.ok('DELETE', `/briefs/${b}/answers/1`);
  assert.deepEqual([(await w.research(b)).accepted, (await w.research(b)).questions[1].answer], [0, null]);
  await w.ok('DELETE', `/briefs/${b}/answers/2`);
  assert.deepEqual([(await w.research(b)).accepted, (await w.research(b)).reason], [null, 'no_answer_linked']);
});

test('only the member’s own brief and own packet can be linked, and only to evidence', async (t) => {
  const w = world(t), b = await w.brief(), at = `/briefs/${b}/answers/0`, good = { packet_uid: PACKET, version: 1 };
  await w.refused('PUT', at, { packet_uid: EVES, version: 1 }, 404, 'packet_not_found');
  await w.refused('PUT', at, { packet_uid: PACKET, version: 2 }, 404, 'packet_not_found');
  await w.refused('PUT', at, { packet_uid: DRAFT_ONLY, version: 1 }, 404, 'packet_not_found');
  await w.refused('PUT', at, {}, 404, 'packet_not_found');
  for (const item_key of ['b', 'c', 'zz']) await w.refused('PUT', at, { ...good, item_key }, 400, 'item_not_evidence');
  await w.refused('PUT', at, { ...good, accepted: true }, 400, 'unknown_field');
  for (const q of ['3', '-1', '00', 'x']) await w.refused('PUT', `/briefs/${b}/answers/${q}`, good, 404, 'question_not_found');
  // Ben reviews the packet, and Eve has one of her own: neither reaches Ana's brief.
  for (const who of [BEN, EVE]) { await w.refused('PUT', at, { packet_uid: EVES, version: 1 }, 404, 'brief_not_found', who); await w.refused('DELETE', at, undefined, 404, 'brief_not_found', who); }
  assert.equal(w.links(), 0);
  for (const [m, p, body] of [['PUT', at, good], ['DELETE', at, undefined], ['GET', '/packets', undefined]] as const) {
    assert.equal((await w.call(null, m, p, body)).status, 401);
    const s = await w.call(ANA, m, p, body, true);
    assert.deepEqual([s.status, s.body.error], [403, 'support_session_refused']);
  }
});

test('a question is linked only once it can no longer change, and never on a declined event', async (t) => {
  const w = world(t), open = await w.brief(null), no = await w.brief('decline'), good = { packet_uid: PACKET, version: 1 };
  await w.refused('PUT', `/briefs/${open}/answers/0`, good, 409, 'decision_required');
  await w.refused('PUT', `/briefs/${no}/answers/0`, good, 409, 'event_declined');
  const b = await w.brief();
  await w.ok('PUT', `/briefs/${b}/answers/0`, good);
  await w.refused('PUT', `/briefs/${b}`, { primary_question: '[Other]', expected_revision: 2 }, 409, 'decision_recorded');
});

test('the packets offered are the member’s own, at their newest frozen version, with evidence only', async (t) => {
  const w = world(t);
  w.freeze(12, 1, 2);
  assert.deepEqual(await w.ok('GET', '/packets'), { more: false, packets: [
    { uid: OTHER, title: '[Packet 2]', version: 1, study: '[Study]', evidence: [{ key: 'a', label: '[Evidence v21]' }] },
    { uid: PACKET, title: '[Packet 1]', version: 2, study: '[Study]', evidence: [{ key: 'a', label: '[Evidence v12]' }] },
  ] });
  assert.deepEqual(await w.ok('GET', '/packets', undefined, BEN), { more: false, packets: [] });
});

test('over 100 packets, the newest 100 are offered and it says there are more', async (t) => {
  const w = world(t);
  for (let i = 0; i < 99; i += 1) { w.db.exec(`INSERT INTO research_packets (id, uid, project_id, title, purpose, rubric_json, created_by) VALUES (${200 + i}, '${uid(200 + i)}', 9, 'x', 'p', '["c"]', 901)`); w.freeze(1000 + i, 200 + i, 1); }
  const r = await w.ok('GET', '/packets');
  assert.deepEqual([r.more, r.packets.length, r.packets.some((p: any) => p.uid === PACKET)], [true, 100, false]);
});

test('a study that is no longer the member’s says nothing and is not counted; a deleted one leaves the question not recorded', async (t) => {
  const w = world(t), b = await w.brief();
  await w.ok('PUT', `/briefs/${b}/answers/0`, { packet_uid: PACKET, version: 1, item_key: 'a' });
  w.decide(11, 'accept');
  w.db.exec('UPDATE research_projects SET owner_user_id = 903 WHERE id = 9');
  let r = await w.research(b);
  assert.deepEqual([r.accepted, r.reason, r.questions[0].answer], [null, 'answers_unavailable', { state: 'unavailable' }]);
  w.db.exec('DELETE FROM research_projects WHERE id = 9');
  r = await w.research(b);
  assert.deepEqual([r.accepted, r.reason, r.questions[0].answer, w.links()], [null, 'no_answer_linked', null, 0]);
});
