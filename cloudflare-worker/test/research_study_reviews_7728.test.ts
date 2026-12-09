/** D7728 (#7728): the owner names a venture teammate on one frozen report version; the teammate reads it and records a verdict. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { openSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import refs from '../src/routes/research_study_refs.ts';
import reports from '../src/routes/research_study_reports.ts';
import { MAX_REVIEWERS_PER_VERSION, studyReviewOwnerRouter, studyReviewerRouter } from '../src/routes/research_study_reviews.ts';

const app = new Hono().route('/api/research/projects', refs).route('/api/research/projects', reports)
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
  return { db, req, study, reviewers, take, name, shareOf, seedInterview };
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
  // The co-founder leaves the venture: refused at once, with the same body, and the list drops it.
  f.db.exec(`UPDATE project_members SET status = 'removed' WHERE project_id = 81 AND user_id = 703`);
  const departed = await f.req(`/api/research/reviews/${coShare}`, { who: CO });
  assert.deepEqual([departed.status, departed.body], [404, missing.body]);
  assert.equal((await f.req(`/api/research/reviews/${coShare}/verdict`, { who: CO, body: { verdict: 'approved' } })).status, 404);
  assert.deepEqual((await f.req('/api/research/reviews', { who: CO })).body.reviews, []);
  // The owner removes the other reviewer: the same answer again.
  const removed = await f.req(`${f.reviewers()}/${f2Share}/remove`, { method: 'POST' });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.shares.find((s: any) => s.uid === f2Share).live, false);
  assert.equal((await f.req(`${f.reviewers()}/${f2Share}/remove`, { method: 'POST' })).body.error, 'reviewer_removed');
  const revoked = await f.req(`/api/research/reviews/${f2Share}`, { who: FOUNDER2 });
  assert.deepEqual([revoked.status, revoked.body], [404, missing.body]);
  // A reviewer never reaches the live project, its documents, another version or either file.
  for (const p of ['', '/report', '/report/versions', '/report/versions/1', '/report/versions/1/export.md', '/report/versions/1/evidence.csv', '/refs'])
    assert.equal((await f.req(`${f.study()}${p}`, { who: FOUNDER2 })).status, 404, p);
  assert.equal((await f.req(`/api/research/reviews/${coShare}/export.md`, { who: FOUNDER2 })).status, 404);
  // Naming again after a removal writes a new row; the old one is kept.
  assert.equal((await f.name(FOUNDER2)).status, 201);
  assert.equal((f.db.prepare('SELECT COUNT(*) AS n FROM research_study_report_shares WHERE reviewer_user_id = ?').get(FOUNDER2) as any).n, 2);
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
