/** D7728 (#7728): the owner names a venture teammate on one frozen report version; the teammate reads it and records a verdict. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { openSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import refs from '../src/routes/research_study_refs.ts';
import reports from '../src/routes/research_study_reports.ts';
import questions from '../src/routes/research_study_questions.ts';
import status from '../src/routes/research_study_status.ts';
import { MAX_REVIEWERS_PER_VERSION, studyReviewOwnerRouter, studyReviewerRouter } from '../src/routes/research_study_reviews.ts';

const app = new Hono().route('/api/research/projects', status).route('/api/research/projects', refs).route('/api/research/projects', questions)
  .route('/api/research/projects', reports)
  .route('/api/research/projects', studyReviewOwnerRouter).route('/api/research/reviews', studyReviewerRouter);
app.onError((e, c) => c.json({ error: e.message }, e.message === 'Unauthorized' ? 401 : 500));
const SECRET = 'unit-test-7728-synthetic-signing-key';
// Invented people. 707 shares the venture's founder record; 703 is an accepted co-founder member; 704 an advisor member.
const OWNER = 701, CO = 703, ADVISOR = 704, PARTNER = 705, STRANGER = 706, FOUNDER2 = 707, ADMIN = 708;
const NOTE = 'REVIEW_NOTE_MARK please check the sizing';

function fixture(t: any) {
  const db = openSchema();
  t.after(() => db.close());
  db.exec(`INSERT INTO founders(id,name,email) VALUES(3,'Fixture','owner@example.test'),(5,'Co','co@example.test'),(6,'Stranger','s@example.test');
    INSERT INTO users(id,email,name,role,founder_id,is_active) VALUES
      (701,'a@example.test','[Owner]','founder',3,1),(703,'c@example.test','[Cofounder]','founder',5,1),
      (704,'d@example.test','[Advisor]','founder',5,1),(705,'e@example.test','[Partner]','partner',NULL,1),
      (706,'f@example.test','[Stranger]','founder',6,1),(707,'g@example.test','[Founder two]','founder',3,1),
      (708,'h@example.test','[Admin]','admin',NULL,1),
      (709,'i@example.test','[Admin founder]','admin',3,1),(710,'j@example.test','[Inactive founder]','founder',3,0),
      (711,'k@example.test','[Investor founder]','investor',3,1);
    INSERT INTO account_licences(user_id,licence,source) VALUES(709,'founder','synthetic');
    INSERT INTO projects(id,uid,name,founder_id) VALUES(81,'venture-a','A',3),(82,'venture-b','B',6);
    INSERT INTO project_members(project_id,user_id,role,status) VALUES(81,703,'cofounder','accepted'),(81,704,'advisor','accepted'),(81,705,'cofounder','removed');
    INSERT INTO research_projects(id,uid,owner_user_id,title,question,objective,created_by) VALUES
      (9,'study-one',701,'[Sample study]','LIVE_QUESTION_MARK','Decide entry',701),(11,'study-novent',701,'[No venture]','Q',NULL,701);
    INSERT INTO research_studies(project_id,owner_user_id,product,venture_project_id,created_by) VALUES(9,701,'Ledger tool',81,701),(11,701,'P',NULL,701);
    INSERT INTO customer_segments(id,project_id,name,name_norm) VALUES(4,81,'Segment A','segment a');
    INSERT INTO research_study_segments(id,uid,project_id,name,validate_segment_id,position,created_by) VALUES(7,'segment-one',9,'Small firms',4,1,701);
    INSERT INTO discovery_interviews(id,project_id,kind,interviewee_name,interviewee_company,notes,quote_consent,pains_json,segment_id,stage,interview_date)
      VALUES(1,81,'interview','INTERVIEWEE_NAME_MARK','COMPANY_MARK','INTERVIEW_NOTE_MARK',1,'["CONSENTED_QUOTE_MARK"]',4,'done','2026-05-01');
    INSERT INTO research_study_questions(id,uid,project_id,topic,text,status,answer,position) VALUES
      (1,'question-one',9,'demand','Is there demand?','answered','V1_ANSWER_MARK',1);
    INSERT INTO research_documents(id,uid,owner_user_id,title,r2_key) VALUES(31,'doc-own',701,'LIBRARY_DOC_MARK','k1');`);
  const env = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development' };
  async function req(path: string, opts: { method?: string; body?: any; who?: number; support?: boolean } = {}) {
    const token = await new SignJWT({ user_id: opts.who ?? OWNER, role: 'founder', ...(opts.support ? { impersonated_by: 9000 } : {}) })
      .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const res = await app.request(path, { method: opts.method ?? (opts.body ? 'POST' : 'GET'),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, ...(opts.body ? { body: JSON.stringify(opts.body) } : {}) }, env);
    const text = await res.text();
    let body: any = text; try { body = JSON.parse(text); } catch { /* a file */ }
    return { status: res.status, body, text };
  }
  const study = (project = 'study-one') => `/api/research/projects/${project}/study`;
  const reviewers = (version = 1, project = 'study-one') => `${study(project)}/report/versions/${version}/reviewers`;
  const take = async (project = 'study-one') => {
    const r = await req(`${study(project)}/report/versions`, { method: 'POST', body: {} });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.version as number;
  };
  const name = (who: number, opts: { version?: number; project?: string; support?: boolean } = {}) =>
    req(reviewers(opts.version, opts.project), { body: { reviewer_user_id: who }, support: opts.support });
  const shareOf = (who: number, version = 1) => (db.prepare(`SELECT s.uid FROM research_study_report_shares s JOIN research_study_reports r ON r.id = s.report_id
    WHERE s.reviewer_user_id = ? AND r.version = ? AND s.revoked_at IS NULL`).get(who, version) as any)?.uid as string;
  const seedInterview = async () => {
    const r = await req(`${study()}/refs`, { body: { kind: 'discovery_interview', source_key: '81:1', topic: 'demand' } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
  };
  return { db, env, req, study, reviewers, take, name, shareOf, seedInterview };
}

test('a named co-founder lists the version, reads it and records a verdict, which the owner then reads', async (t) => {
  const f = fixture(t);
  await f.take();
  const cands = await f.req(`${f.reviewers()}/candidates`);
  assert.equal(cands.status, 200);
  // Names only: the venture's other founder account and the accepted co-founder. Not the owner, the advisor member,
  // the removed member, a partner, a stranger or an admin.
  assert.deepEqual(cands.body.candidates, [{ user_id: CO, name: '[Cofounder]', named: false }, { user_id: FOUNDER2, name: '[Founder two]', named: false }]);
  const named = await f.name(CO);
  assert.equal(named.status, 201, JSON.stringify(named.body));
  assert.deepEqual(named.body.shares.map((s: any) => [s.reviewer_user_id, s.live, s.named_by]), [[CO, true, '[Owner]']]);
  // Naming again is a no-op, not a second live share.
  assert.equal((await f.name(CO)).status, 200);
  assert.equal((f.db.prepare('SELECT COUNT(*) AS n FROM research_study_report_shares').get() as any).n, 1);

  const list = await f.req('/api/research/reviews', { who: CO });
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.reviews.map((r: any) => [r.study_title, r.version, r.my_verdict]), [['[Sample study]', 1, null]]);
  const share = list.body.reviews[0].share;
  const read = await f.req(`/api/research/reviews/${share}`, { who: CO });
  assert.equal(read.status, 200, JSON.stringify(read.body));
  assert.equal(read.body.version, 1);
  assert.equal(read.body.later_version_exists, false);
  assert.match(JSON.stringify(read.body.parts), /V1_ANSWER_MARK/);
  assert.equal(read.body.can_record, true);

  const v = await f.req(`/api/research/reviews/${share}/verdict`, { who: CO, body: { verdict: 'changes_requested', note: `  ${NOTE}  ` } });
  assert.equal(v.status, 201, JSON.stringify(v.body));
  assert.deepEqual(v.body.verdicts.map((x: any) => [x.verdict, x.note]), [['changes_requested', NOTE]]);
  const board = await f.req(f.reviewers());
  assert.equal(board.status, 200);
  assert.deepEqual(board.body.reviews.map((r: any) => [r.reviewer_name, r.verdict, r.note, r.share_uid]), [['[Cofounder]', 'changes_requested', NOTE, share]]);
  assert.equal(board.body.limit, MAX_REVIEWERS_PER_VERSION);
  assert.equal((await f.req('/api/research/reviews', { who: CO })).body.reviews[0].my_verdict.verdict, 'changes_requested');
});

test('who can be named: the founder and accepted co-founders only, never the owner, an advisor member or anyone else', async (t) => {
  const f = fixture(t);
  await f.take();
  const self = await f.name(OWNER);
  assert.deepEqual([self.status, self.body.error], [400, 'cannot_name_self']);
  // An admin, an inactive account and an account without the founder licence never count, even on the venture's founder record.
  const names = (await f.req(`${f.reviewers()}/candidates`)).body.candidates.map((c: any) => c.user_id);
  for (const who of [709, 710, 711]) assert.ok(!names.includes(who), String(who));
  for (const who of [ADVISOR, PARTNER, STRANGER, ADMIN, 709, 710, 711, 9999]) {
    const r = await f.name(who);
    assert.deepEqual([r.status, r.body.error], [403, 'not_a_teammate'], String(who));
  }
  for (const bad of [null, 0, -1, 1.5, '703']) {
    const r = await f.req(f.reviewers(), { body: { reviewer_user_id: bad } });
    assert.deepEqual([r.status, r.body.error], [400, 'reviewer_required'], String(bad));
  }
  assert.equal((await f.name(FOUNDER2)).status, 201);
  assert.equal((f.db.prepare('SELECT COUNT(*) AS n FROM research_study_report_shares').get() as any).n, 1);
  // Another person's project, and a version that does not exist, read as not found.
  assert.equal((await f.req(f.reviewers(), { who: CO })).status, 404);
  assert.equal((await f.req(f.reviewers(2))).status, 404);
});

test('a study with no venture cannot be shared, and an owner who cannot read the venture names nobody', async (t) => {
  const f = fixture(t);
  await f.take('study-novent');
  const r = await f.name(CO, { project: 'study-novent' });
  assert.deepEqual([r.status, r.body.error], [409, 'study_has_no_venture']);
  assert.equal((await f.req(`${f.reviewers(1, 'study-novent')}/candidates`)).body.error, 'study_has_no_venture');
  await f.take();
  f.db.exec('UPDATE projects SET founder_id = 6 WHERE id = 81');
  const lost = await f.name(CO);
  assert.deepEqual([lost.status, lost.body.error], [403, 'venture_not_readable']);
});

test('removed, departed, unshared and missing all get the same answer; nothing else of the project is reachable', async (t) => {
  const f = fixture(t);
  await f.take();
  await f.name(CO);
  await f.name(FOUNDER2);
  const coShare = f.shareOf(CO), f2Share = f.shareOf(FOUNDER2);
  const missing = await f.req('/api/research/reviews/' + 'f'.repeat(32), { who: CO });
  assert.deepEqual([missing.status, missing.body.error], [404, 'review_not_found']);
  // Another reviewer's share is not mine.
  const notMine = await f.req(`/api/research/reviews/${f2Share}`, { who: CO });
  assert.deepEqual(notMine.body, missing.body);
  assert.equal(notMine.status, 404);
  const readable = async () => Object.fromEntries((await f.req(f.reviewers())).body.shares.map((s: any) => [s.reviewer_user_id, [s.live, s.can_read]]));
  assert.deepEqual(await readable(), { [CO]: [true, true], [FOUNDER2]: [true, true] });
  // The co-founder leaves the venture: refused at once, with the same body, and the list drops it.
  f.db.exec(`UPDATE project_members SET status = 'removed' WHERE project_id = 81 AND user_id = 703`);
  // The owner's board keeps the grant but says that person cannot open it now.
  assert.deepEqual(await readable(), { [CO]: [true, false], [FOUNDER2]: [true, true] });
  const departed = await f.req(`/api/research/reviews/${coShare}`, { who: CO });
  assert.deepEqual([departed.status, departed.body], [404, missing.body]);
  assert.equal((await f.req(`/api/research/reviews/${coShare}/verdict`, { who: CO, body: { verdict: 'approved' } })).status, 404);
  assert.deepEqual((await f.req('/api/research/reviews', { who: CO })).body.reviews, []);
  // The owner removes the other reviewer: the same answer again.
  const removed = await f.req(`${f.reviewers()}/${f2Share}/remove`, { method: 'POST' });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.shares.find((s: any) => s.uid === f2Share).live, false);
  assert.equal((await f.req(`${f.reviewers()}/${f2Share}/remove`, { method: 'POST' })).body.error, 'reviewer_removed');
  assert.deepEqual((await readable())[FOUNDER2], [false, false]);
  const revoked = await f.req(`/api/research/reviews/${f2Share}`, { who: FOUNDER2 });
  assert.deepEqual([revoked.status, revoked.body], [404, missing.body]);
  // A reviewer never reaches the live project, its documents, another version or either file.
  for (const p of ['', '/report', '/report/versions', '/report/versions/1', '/report/versions/1/export.md', '/report/versions/1/evidence.csv', '/refs'])
    assert.equal((await f.req(`${f.study()}${p}`, { who: FOUNDER2 })).status, 404, p);
  assert.equal((await f.req(`/api/research/reviews/${coShare}/export.md`, { who: FOUNDER2 })).status, 404);
  // Naming again after a removal writes a new row; the old one is kept.
  assert.equal((await f.name(FOUNDER2)).status, 201);
  assert.equal((f.db.prepare('SELECT COUNT(*) AS n FROM research_study_report_shares WHERE reviewer_user_id = ?').get(FOUNDER2) as any).n, 2);
  // Only the new grant reads as openable; the removed one stays removed.
  const rows = (await f.req(f.reviewers())).body.shares.filter((s: any) => s.reviewer_user_id === FOUNDER2);
  assert.deepEqual(rows.map((s: any) => [s.uid === f2Share, s.live, s.can_read]), [[false, true, true], [true, false, false]]);
});

test('a later version is announced and never shown; a verdict belongs to its own version', async (t) => {
  const f = fixture(t);
  await f.take();
  await f.name(FOUNDER2);
  const share = f.shareOf(FOUNDER2);
  f.db.exec(`UPDATE research_study_questions SET answer = 'V2_ANSWER_MARK' WHERE id = 1`);
  f.db.exec(`UPDATE research_projects SET question = 'LATER_QUESTION_MARK' WHERE id = 9`);
  await f.take();
  const read = await f.req(`/api/research/reviews/${share}`, { who: FOUNDER2 });
  assert.equal(read.body.later_version_exists, true);
  assert.equal(read.body.latest_version, undefined);
  assert.match(JSON.stringify(read.body), /V1_ANSWER_MARK/);
  assert.match(JSON.stringify(read.body.parts.scope), /LIVE_QUESTION_MARK/);
  assert.doesNotMatch(JSON.stringify(read.body), /V2_ANSWER_MARK|LATER_QUESTION_MARK|LIBRARY_DOC_MARK/);
  await f.req(`/api/research/reviews/${share}/verdict`, { who: FOUNDER2, body: { verdict: 'approved' } });
  assert.deepEqual((await f.req(f.reviewers(2))).body.reviews, []);
  assert.equal((await f.req(f.reviewers(1))).body.reviews.length, 1);
});

test('the reviewer reads as themselves today: a withdrawn quote is withheld, and a co-founder without board access sees no evidence', async (t) => {
  const f = fixture(t);
  await f.seedInterview();
  await f.take();
  await f.name(FOUNDER2);
  await f.name(CO);
  const founder = (await f.req(`/api/research/reviews/${f.shareOf(FOUNDER2)}`, { who: FOUNDER2 })).body.parts.customer_evidence;
  assert.match(JSON.stringify(founder), /CONSENTED_QUOTE_MARK/);
  f.db.exec('UPDATE discovery_interviews SET quote_consent = 0 WHERE id = 1');
  const after = (await f.req(`/api/research/reviews/${f.shareOf(FOUNDER2)}`, { who: FOUNDER2 })).body.parts.customer_evidence;
  assert.doesNotMatch(JSON.stringify(after), /CONSENTED_QUOTE_MARK/);
  assert.equal(after.groups[0].quotes[0].state, 'withheld');
  // The co-founder member's own access to the venture's board is checked, not the owner's.
  const co = (await f.req(`/api/research/reviews/${f.shareOf(CO)}`, { who: CO })).body.parts.customer_evidence;
  assert.deepEqual([co.state, co.reason], ['withheld', 'venture_not_readable']);
  for (const m of ['INTERVIEWEE_NAME_MARK', 'INTERVIEW_NOTE_MARK', 'COMPANY_MARK'])
    assert.doesNotMatch(JSON.stringify([founder, after, co]), new RegExp(m));
});

test('a support session and an archived project cannot name, remove or record a verdict', async (t) => {
  const f = fixture(t);
  await f.take();
  const sup = await f.name(CO, { support: true });
  assert.deepEqual([sup.status, sup.body.error], [403, 'support_read_only']);
  await f.name(CO);
  const share = f.shareOf(CO);
  assert.equal((await f.req(`${f.reviewers()}/${share}/remove`, { method: 'POST', support: true })).body.error, 'support_read_only');
  const supVerdict = await f.req(`/api/research/reviews/${share}/verdict`, { who: CO, support: true, body: { verdict: 'approved' } });
  assert.deepEqual([supVerdict.status, supVerdict.body.error], [403, 'support_read_only']);
  assert.equal((await f.req(`/api/research/reviews/${share}`, { who: CO, support: true })).body.can_record, false);
  f.db.exec(`UPDATE research_projects SET status = 'archived', archived_at = datetime('now') WHERE id = 9`);
  assert.equal((await f.name(FOUNDER2)).body.error, 'project_archived');
  assert.equal((await f.req(`${f.reviewers()}/${share}/remove`, { method: 'POST' })).body.error, 'project_archived');
  const arch = await f.req(`/api/research/reviews/${share}/verdict`, { who: CO, body: { verdict: 'approved' } });
  assert.deepEqual([arch.status, arch.body.error], [409, 'project_archived']);
  assert.equal((await f.req(`/api/research/reviews/${share}`, { who: CO })).body.can_record, false);
  assert.equal((f.db.prepare('SELECT COUNT(*) AS n FROM research_study_report_reviews').get() as any).n, 0);
});

test('verdicts are append-only with their history kept; bad verdicts and notes are refused', async (t) => {
  const f = fixture(t);
  await f.take();
  await f.name(CO);
  const share = f.shareOf(CO);
  const path = `/api/research/reviews/${share}/verdict`;
  for (const [body, code] of [[{ verdict: 'maybe' }, 'verdict_invalid'], [{}, 'verdict_invalid'], [{ verdict: 'approved', note: 5 }, 'note_invalid'],
    [{ verdict: 'approved', note: 'x'.repeat(2001) }, 'note_too_long']] as const) {
    const r = await f.req(path, { who: CO, body });
    assert.deepEqual([r.status, r.body.error], [400, code], JSON.stringify(body));
  }
  await f.req(path, { who: CO, body: { verdict: 'changes_requested', note: NOTE } });
  const second = await f.req(path, { who: CO, body: { verdict: 'approved', note: '   ' } });
  assert.deepEqual(second.body.verdicts.map((v: any) => [v.verdict, v.note]), [['approved', null], ['changes_requested', NOTE]]);
  assert.throws(() => f.db.prepare(`UPDATE research_study_report_reviews SET verdict = 'approved'`).run(), /append_only/);
  assert.throws(() => f.db.prepare(`UPDATE research_study_report_shares SET reviewer_user_id = 704`).run(), /immutable/);
  // A share takes one revocation and nothing after it.
  f.db.prepare(`UPDATE research_study_report_shares SET revoked_at = datetime('now'), revoked_by = 701`).run();
  assert.throws(() => f.db.prepare(`UPDATE research_study_report_shares SET revoked_at = '2030-01-01'`).run(), /immutable/);
  assert.throws(() => f.db.prepare(`UPDATE research_study_report_shares SET revoked_by = 703`).run(), /immutable/);
  assert.equal((f.db.prepare('SELECT COUNT(*) AS n FROM research_study_report_reviews').get() as any).n, 2);
});

test('at most twenty live reviewers per version', async (t) => {
  const f = fixture(t);
  await f.take();
  const rows = Array.from({ length: MAX_REVIEWERS_PER_VERSION }, (_, i) => 800 + i);
  f.db.exec(rows.map((id) => `INSERT INTO users(id,email,name,role,founder_id,is_active) VALUES(${id},'u${id}@example.test','[M${id}]','founder',NULL,1);
    INSERT INTO project_members(project_id,user_id,role,status) VALUES(81,${id},'cofounder','accepted');`).join('\n'));
  for (const id of rows) assert.equal((await f.name(id)).status, 201, String(id));
  const over = await f.name(CO);
  assert.deepEqual([over.status, over.body.error], [409, 'reviewer_limit']);
  await f.req(`${f.reviewers()}/${f.shareOf(800)}/remove`, { method: 'POST' });
  assert.equal((await f.name(CO)).status, 201);
});

test('receipts hold ids and codes, never report text or the verdict note; a read is logged once per reviewer and version', async (t) => {
  const f = fixture(t);
  await f.seedInterview();
  await f.take();
  await f.name(FOUNDER2);
  const share = f.shareOf(FOUNDER2);
  await f.req(`/api/research/reviews/${share}`, { who: FOUNDER2 });
  await f.req(`/api/research/reviews/${share}`, { who: FOUNDER2 });
  await f.req(`/api/research/reviews/${share}/verdict`, { who: FOUNDER2, body: { verdict: 'approved', note: NOTE } });
  await f.req(`${f.reviewers()}/${share}/remove`, { method: 'POST' });
  const rows = f.db.prepare(`SELECT action, details FROM activity_logs WHERE action LIKE 'research_study_report_re%' OR action LIKE 'research_study_report_verdict%'`).all() as any[];
  assert.deepEqual(rows.map((r) => r.action).sort(), ['research_study_report_review_opened', 'research_study_report_reviewer_named',
    'research_study_report_reviewer_removed', 'research_study_report_verdict_recorded']);
  const text = JSON.stringify(rows);
  for (const m of ['REVIEW_NOTE_MARK', 'V1_ANSWER_MARK', 'CONSENTED_QUOTE_MARK', 'Sample study', 'Ledger tool', 'INTERVIEWEE_NAME_MARK']) assert.ok(!text.includes(m), m);
});

test('cross-venture: a share follows the venture the study links to now, and nobody outside it is named', async (t) => {
  const f = fixture(t);
  // A second venture's accepted co-founder is never a candidate for a study linked to the first.
  f.db.exec(`INSERT INTO users(id,email,name,role,founder_id,is_active) VALUES(712,'l@example.test','[Other cofounder]','founder',6,1);
    INSERT INTO project_members(project_id,user_id,role,status) VALUES(82,712,'cofounder','accepted')`);
  await f.take();
  assert.ok(!(await f.req(`${f.reviewers()}/candidates`)).body.candidates.some((c: any) => c.user_id === 712));
  assert.deepEqual([(await f.name(712)).status, (await f.name(712)).body.error], [403, 'not_a_teammate']);
  await f.name(CO);
  const share = f.shareOf(CO);
  const missing = (await f.req('/api/research/reviews/' + 'e'.repeat(32), { who: CO })).body;
  assert.equal((await f.req(`/api/research/reviews/${share}`, { who: CO })).status, 200);
  // The study is re-linked to the other venture: the first venture's co-founder is refused with the one answer,
  // the other venture's co-founder holds no share, and the owner (who cannot read venture 82) names nobody there.
  f.db.exec('UPDATE research_studies SET venture_project_id = 82 WHERE project_id = 9');
  const moved = await f.req(`/api/research/reviews/${share}`, { who: CO });
  assert.deepEqual([moved.status, moved.body], [404, missing]);
  assert.equal((await f.req(`/api/research/reviews/${share}/verdict`, { who: CO, body: { verdict: 'approved' } })).status, 404);
  assert.deepEqual((await f.req('/api/research/reviews', { who: CO })).body.reviews, []);
  assert.equal((await f.req(`/api/research/reviews/${share}`, { who: 712 })).status, 404);
  assert.deepEqual((await f.req('/api/research/reviews', { who: 712 })).body.reviews, []);
  assert.deepEqual([(await f.name(712)).status, (await f.name(712)).body.error], [403, 'venture_not_readable']);
  // Linked back, the same share reads again; the venture deleted (its link set to NULL by the foreign key) refuses it.
  f.db.exec('UPDATE research_studies SET venture_project_id = 81 WHERE project_id = 9');
  assert.equal((await f.req(`/api/research/reviews/${share}`, { who: CO })).status, 200);
  // The venture's other founder account is named too, and lists the version while the venture exists.
  assert.equal((await f.name(FOUNDER2)).status, 201);
  assert.equal((await f.req('/api/research/reviews', { who: FOUNDER2 })).body.reviews.length, 1);
  // In the trash (soft-deleted), the venture refuses the share the same way.
  f.db.exec(`UPDATE projects SET deleted_at = datetime('now') WHERE id = 81`);
  assert.deepEqual([(await f.req(`/api/research/reviews/${share}`, { who: CO })).status, (await f.req(`/api/research/reviews/${share}`, { who: CO })).body], [404, missing]);
  f.db.exec('UPDATE projects SET deleted_at = NULL WHERE id = 81');
  assert.equal((await f.req(`/api/research/reviews/${share}`, { who: CO })).status, 200);
  f.db.exec('PRAGMA foreign_keys = ON');
  f.db.exec(`DELETE FROM project_members WHERE project_id = 81; DELETE FROM customer_segments WHERE project_id = 81;
    DELETE FROM discovery_interviews WHERE project_id = 81; DELETE FROM projects WHERE id = 81`);
  assert.equal((f.db.prepare('SELECT venture_project_id AS v FROM research_studies WHERE project_id = 9').get() as any).v, null);
  const gone = await f.req(`/api/research/reviews/${share}`, { who: CO });
  assert.deepEqual([gone.status, gone.body], [404, missing]);
  assert.equal((await f.req('/api/research/reviews', { who: FOUNDER2 })).body.reviews.length, 0);
  // The share row itself is kept for the owner's history, as D8530 lists it (`left`).
  assert.equal((f.db.prepare('SELECT COUNT(*) AS n FROM research_study_report_shares').get() as any).n, 2);
});

test('one journey: frozen version, reviewer, verdict, changed evidence, needs-review, and a new version the old verdict does not cover', async (t) => {
  const f = fixture(t);
  f.db.exec(`INSERT INTO research_market_observations (id,source_id,metric_key,metric_label,geography_type,geography_code,period,value,unit,
    observation_status,retrieved_at,source_observation_key,vintage,supersedes_observation_id) VALUES
    (1,'world-bank','population','Population','country','FRA','2024',68000000,'people','actual','2026-10-01T00:00:00Z','pop-fra-2024','v1',NULL)`);
  const ref = await f.req(`${f.study()}/refs`, { body: { kind: 'market_observation', source_key: '1', topic: 'demand' } });
  assert.equal(ref.status, 201, JSON.stringify(ref.body));
  const qv = Number((f.db.prepare('SELECT version FROM research_study_questions WHERE id = 1').get() as any).version);
  const linked = await f.req(`${f.study()}/questions/question-one/links`, { body: { target_kind: 'reference', ref_uid: ref.body.ref.uid, direction: 'supports', version: qv } });
  assert.equal(linked.status, 201, JSON.stringify(linked.body));
  // 1. The owner freezes version 1 and names the co-founder; the co-founder asks for changes.
  assert.equal(await f.take(), 1);
  await f.name(CO);
  const share1 = f.shareOf(CO, 1);
  const v1 = await f.req(`/api/research/reviews/${share1}`, { who: CO });
  assert.match(JSON.stringify(v1.body.parts), /68000000/);
  assert.equal((await f.req(`/api/research/reviews/${share1}/verdict`, { who: CO, body: { verdict: 'changes_requested', note: NOTE } })).status, 201);
  assert.deepEqual((await f.req(f.reviewers(1))).body.reviews.map((r: any) => [r.reviewer_user_id, r.verdict]), [[CO, 'changes_requested']]);
  // 2. The evidence changes: a newer row supersedes the pinned observation, and needs-review names the question.
  f.db.exec(`INSERT INTO research_market_observations (id,source_id,metric_key,metric_label,geography_type,geography_code,period,value,unit,
    observation_status,retrieved_at,source_observation_key,vintage,supersedes_observation_id) VALUES
    (2,'world-bank','population','Population','country','FRA','2024',68400000,'people','actual','2026-11-20T00:00:00Z','pop-fra-2024','v2',1)`);
  const needs = await f.req(`${f.study()}/needs-review`);
  assert.equal(needs.status, 200, JSON.stringify(needs.body));
  assert.deepEqual(needs.body.references.map((e: any) => [e.ref_uid, e.reasons, e.questions.map((q: any) => q.uid)]),
    [[ref.body.ref.uid, ['newer_version'], ['question-one']]]);
  // The frozen version and its verdict do not move.
  assert.doesNotMatch(JSON.stringify((await f.req(`/api/research/reviews/${share1}`, { who: CO })).body.parts), /68400000/);
  // 3. The owner acknowledges (re-pins) and freezes version 2 with the new figure.
  assert.equal((await f.req(`${f.study()}/refs/${ref.body.ref.uid}/acknowledge`, { body: { note: 'checked' } })).status, 201);
  assert.equal(await f.take(), 2);
  // 4. The version-1 review no longer covers the report: version 2 has no reviewer and no verdict, and the reviewer
  //    sees that a later version exists without seeing it.
  const board2 = await f.req(f.reviewers(2));
  assert.deepEqual([board2.body.shares, board2.body.reviews], [[], []]);
  const stale = await f.req(`/api/research/reviews/${share1}`, { who: CO });
  assert.equal(stale.body.later_version_exists, true);
  assert.match(JSON.stringify(stale.body.parts), /68000000/);
  assert.doesNotMatch(JSON.stringify(stale.body), /68400000/);
  assert.deepEqual(stale.body.verdicts.map((v: any) => v.verdict), ['changes_requested']);
  // 5. Named again on version 2, the co-founder reads the new figure and approves; version 1 keeps its own history.
  await f.name(CO, { version: 2 });
  const share2 = f.shareOf(CO, 2);
  assert.notEqual(share2, share1);
  assert.match(JSON.stringify((await f.req(`/api/research/reviews/${share2}`, { who: CO })).body.parts), /68400000/);
  assert.equal((await f.req(`/api/research/reviews/${share2}/verdict`, { who: CO, body: { verdict: 'approved' } })).status, 201);
  assert.deepEqual((await f.req(f.reviewers(2))).body.reviews.map((r: any) => r.verdict), ['approved']);
  assert.deepEqual((await f.req(f.reviewers(1))).body.reviews.map((r: any) => r.verdict), ['changes_requested']);
  assert.deepEqual((await f.req('/api/research/reviews', { who: CO })).body.reviews.map((r: any) => [r.version, r.my_verdict?.verdict]),
    [[2, 'approved'], [1, 'changes_requested']]);
});

test("a reviewer reads each citation's title, page and passage, never the owner's Library document id", async (t) => {
  const f = fixture(t);
  f.db.exec(`INSERT INTO research_project_findings(id,uid,project_id,owner_user_id,kind,text,state,decided_by,created_by)
      VALUES(1,'f-support',9,701,'source_fact','SUPPORT_MARK',NULL,701,701);
    INSERT INTO research_project_finding_citations(finding_id,n,document_id,document_uid,title,passage,page)
      VALUES(1,1,31,'doc-own','Own upload','OWN_PASSAGE_MARK',3);`);
  await f.take();
  await f.name(CO);
  // The owner's own read keeps the id, so their screen can open the Library.
  const own = (await f.req(`${f.study()}/report/versions/1`)).body.parts.findings.source_facts[0].citations;
  assert.equal(own[0].document_uid, 'doc-own');
  const read = await f.req(`/api/research/reviews/${f.shareOf(CO)}`, { who: CO });
  assert.equal(read.status, 200, JSON.stringify(read.body));
  const cites = read.body.parts.findings.source_facts[0].citations;
  assert.deepEqual(cites.map((c: any) => [c.title, c.page, c.passage, c.document_uid]), [['Own upload', 3, 'OWN_PASSAGE_MARK', null]]);
  assert.ok(!read.text.includes('doc-own'), 'no Library document id anywhere in the reviewer read');
});

test('removing a reviewer is idempotent: a remove that lost the race answers reviewer_removed and logs nothing twice', async (t) => {
  const f = fixture(t);
  await f.take();
  await f.name(CO);
  const share = f.shareOf(CO);
  // Another remove lands between this request's read and its write.
  const prepare = f.env.DB.prepare.bind(f.env.DB);
  f.env.DB.prepare = (sql: string) => {
    if (sql.startsWith('UPDATE research_study_report_shares SET revoked_at')) {
      f.db.exec(`UPDATE research_study_report_shares SET revoked_at = datetime('now'), revoked_by = 701 WHERE uid = '${share}'`);
    }
    return prepare(sql);
  };
  const lost = await f.req(`${f.reviewers()}/${share}/remove`, { method: 'POST' });
  f.env.DB.prepare = prepare;
  assert.deepEqual([lost.status, lost.body.error], [409, 'reviewer_removed']);
  const logged = () => (f.db.prepare("SELECT COUNT(*) AS n FROM activity_logs WHERE action = 'research_study_report_reviewer_removed'").get() as any).n;
  assert.equal(logged(), 0);
  // A plain repeat is the same answer, and the one revoked row is unchanged.
  assert.deepEqual((await f.req(`${f.reviewers()}/${share}/remove`, { method: 'POST' })).body.error, 'reviewer_removed');
  assert.equal(logged(), 0);
  assert.equal((f.db.prepare('SELECT COUNT(*) AS n FROM research_study_report_shares WHERE revoked_at IS NOT NULL').get() as any).n, 1);
});
