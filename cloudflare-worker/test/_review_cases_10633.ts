/**
 * #10633: the fixture both review case suites run on. The real routes and services over the migrated schema, with
 * foreign keys on, a held clock and a queue that only collects. Every person, fund and file is made up.
 */
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { openSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { caseClock, reviewCasesRouter } from '../src/routes/review_cases.ts';
import { runReviewNoticeJob, sweepReviewCases } from '../src/services/reviewCaseNotices.ts';

const app = new Hono().route('/api/review-cases', reviewCasesRouter);
app.onError((e, c) => c.json({ error: e.message }, e.message === 'Unauthorized' ? 401 : 500));
const SECRET = ['unit', 'test', '10633', 'synthetic', 'seed'].join('-');
/** 701 owns the venture and the study; 703 and 712 are its co-founders; 704 only advises it; 706 has no part in it; 799 is an admin. */
export const OWNER = 701, REVIEWER = 703, ADVISOR = 704, STRANGER = 706, OTHER = 712, PARTNER = 720, ADMIN = 799;
export const PRIVATE = 'PRIVATE_NOTE_MARK', DETAILS = 'REQUEST_DETAILS_MARK', KEY = 'data-room/venture-a/KEY_MARK', REASON = 'Fund b has closed.';
export const START = '2026-12-01T09:00:00Z', DUE = '2026-12-03T09:00:00Z';

export function fixture(t: any) {
  const db = openSchema();
  db.exec('PRAGMA foreign_keys = ON');
  t.after(() => db.close());
  db.exec(`INSERT INTO founders(id,name,email) VALUES(3,'Fixture','owner@example.test'),(5,'Co','co@example.test'),(6,'Stranger','s@example.test');
    INSERT INTO partners(id,name,email) VALUES(7,'[Partner firm]','p@example.test');
    INSERT INTO users(id,email,name,role,founder_id,is_active) VALUES
      (701,'a@example.test','[Founder A]','founder',3,1),(703,'c@example.test','[Reviewer A]','founder',5,1),(704,'d@example.test','[Advisor]','founder',5,1),
      (706,'f@example.test','[Stranger]','founder',6,1),(712,'l@example.test','[Reviewer B]','founder',5,1),(720,'p@example.test','[Partner]','partner',NULL,1),(799,'z@example.test','[Admin]','admin',NULL,1);
    UPDATE users SET partner_id=7 WHERE id=720;
    INSERT INTO projects(id,uid,name,founder_id) VALUES(81,'venture-a','VENTURE_MARK',3);
    INSERT INTO project_members(project_id,user_id,role,status) VALUES(81,703,'cofounder','accepted'),(81,704,'advisor','accepted'),(81,712,'cofounder','accepted');
    INSERT INTO research_projects(id,uid,owner_user_id,title,question,objective,created_by) VALUES(9,'study-one',701,'TITLE_MARK seed investors','Which?','O',701);
    INSERT INTO research_studies(project_id,owner_user_id,product,venture_project_id,created_by) VALUES(9,701,'Tool',81,701);
    INSERT INTO research_project_subjects(id,project_id,owner_user_id,kind,directory_uid,name,created_by) VALUES
      (1,9,701,'fund','fund-a','Fund A',701),(2,9,701,'fund','fund-b','Fund B',701),(3,9,701,'fund','fund-c','Fund C',701);
    INSERT INTO research_project_subject_notes(subject_id,rationale,private_note,status,next_action) VALUES
      (1,'Leads seed rounds','${PRIVATE}','shortlisted','NEXT_ACTION_MARK'),(2,'First cheque fits','${PRIVATE}','shortlisted',NULL),(3,'Maybe later',NULL,'considering',NULL);
    INSERT INTO dd_cases(id,uid,subject_type,subject_id,subject_label,owner_user_id) VALUES(5,'dd-one','project',81,'A',799);
    INSERT INTO dd_requests(id,case_id,title,details,created_by_user_id) VALUES(51,5,'Customer contracts','${DETAILS}',799);
    INSERT INTO data_room_files(id,uid,project_id,name,r2_key,content_type,size_bytes) VALUES(61,'file-one',81,'contracts.pdf','${KEY}','application/pdf',2048),(62,'file-two',81,'other.pdf','data-room/venture-a/two','application/pdf',10);
    INSERT INTO partner_office_hour_slots(id,uid,partner_id,starts_at,ends_at) VALUES(31,'slot',7,'2026-11-28T10:00:00Z','2026-11-28T10:30:00Z');
    INSERT INTO partner_bookings(id,uid,slot_id,partner_id,founder_user_id,status) VALUES(41,'booking',31,7,701,'completed'),(42,'booking-2',31,7,706,'completed');
    INSERT INTO partner_booking_action_items(id,booking_id,title,created_by_user_id,created_by_role) VALUES(71,41,'Review the shortlist',701,'founder'),(72,42,'Theirs',706,'founder');`);
  const queue: any[] = [];
  const env: any = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development', USE_CF_QUEUE: 'true', JOB_QUEUE: { send: async (m: any) => { queue.push(m); } } };
  let now = new Date(START);
  caseClock.now = () => new Date(now);
  const at = (iso: string) => { now = new Date(iso); };
  const responses: string[] = [];
  async function req(path: string, opts: { method?: string; body?: any; who?: number; support?: boolean } = {}) {
    const who = opts.who ?? OWNER;
    const token = await new SignJWT({ user_id: who, role: who === ADMIN ? 'admin' : who === PARTNER ? 'partner' : 'founder', ...(opts.support ? { impersonated_by: 9000 } : {}) })
      .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const res = await app.request(`/api/review-cases${path}`, { method: opts.method ?? (opts.body ? 'POST' : 'GET'), headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      ...(opts.body ? { body: JSON.stringify(opts.body) } : {}) }, env);
    const text = await res.text();
    responses.push(text);
    return { status: res.status, body: JSON.parse(text), text };
  }
  const ok = async (p: ReturnType<typeof req>, status = 200) => { const r = await p; assert.equal(r.status, status, r.text); return r.body; };
  let n = 0;
  const id = () => `request-${String(++n).padStart(4, '0')}`;
  const live = () => db.prepare(`SELECT c.uid, a.uid AS assignment, a.reviewer_user_id AS reviewer, (SELECT MAX(revision) FROM review_case_revisions WHERE case_id=c.id) AS revision,
      (SELECT d.uid FROM review_case_decisions d WHERE d.case_id=c.id AND d.revision=(SELECT MAX(revision) FROM review_case_revisions WHERE case_id=c.id)) AS decision
    FROM review_cases c LEFT JOIN review_case_assignments a ON a.case_id=c.id AND a.ended_at IS NULL ORDER BY c.id DESC LIMIT 1`).get() as any;
  /** Sends the shortlist, or the diligence answer, from what is there now. */
  const post = (over: any = {}, who = OWNER) => { const l = live(); return req('', { who, body: { kind: 'shortlist', project: 'study-one', reviewer_user_id: REVIEWER, due_at: DUE, expected_revision: l?.revision ?? 0, expected_assignment: l?.assignment ?? null, expected_decision: l?.decision ?? null, request_id: id(), ...over } }); };
  const DD = { kind: 'diligence', project: undefined, venture: 'venture-a', dd_request_id: 51, file_uid: 'file-one' };
  const sent = async (over: any = {}) => { const r = await ok(post(over), 201); return { uid: r.case.uid as string, case: r.case }; };
  const decide = (uid: string, body: any = {}, who = REVIEWER, support = false) => req(`/${uid}/decision`, { who, support, body: { kind: 'accept', revision: live().revision, request_id: id(), ...body } });
  const back = { kind: 'return', reason: REASON };
  const open = (uid: string, who = REVIEWER, rev?: number | string) => req(`/${uid}${rev == null ? '' : `?rev=${rev}`}`, { who });
  const view = async (uid: string, who = REVIEWER, rev?: number | string) => (await ok(open(uid, who, rev))).case;
  const reassign = (uid: string, to: number, who = REVIEWER, expected = live().assignment) => req(`/${uid}/reassign`, { who, body: { reviewer_user_id: to, expected_assignment: expected } });
  const rows = (sql: string, ...p: any[]) => db.prepare(sql).all(...p).map((r: any) => ({ ...r })) as any[];
  const events = (kind: string) => rows('SELECT * FROM review_case_events WHERE kind=? ORDER BY id', kind);
  const inbox = (who = REVIEWER) => rows("SELECT * FROM notifications_inbox WHERE user_id=? AND type='review_case' ORDER BY id", who);
  /** One five-minute tick: the sweep, then every job it queued. */
  const tick = async (iso: string) => {
    at(iso);
    const swept = await sweepReviewCases(env, new Date(iso));
    const jobs = queue.splice(0);
    const outcomes = [];
    for (const m of jobs) outcomes.push(await runReviewNoticeJob(env, m.payload, new Date(iso)));
    return { swept, jobs, outcomes };
  };
  /** Every five minutes from one instant up to, not including, another. */
  const run = async (from: string, to: string) => { for (let ms = Date.parse(from); ms < Date.parse(to); ms += 300_000) await tick(new Date(ms).toISOString()); };
  /** Runs `sql` once, just before the first statement that starts with `start` is prepared. */
  const race = (start: string, sql: string | (() => void)) => {
    const prepare = env.DB.prepare;
    let raced = false;
    env.DB.prepare = (q: string) => {
      if (!raced && q.trimStart().startsWith(start)) { raced = true; if (typeof sql === 'string') db.exec(sql); else sql(); }
      return prepare(q);
    };
    return () => { env.DB.prepare = prepare; assert.ok(raced, `nothing prepared ${start}`); };
  };
  /** Every write starting with `start` fails until the returned function is called. */
  const breakWrites = (start: string) => {
    const prepare = env.DB.prepare;
    env.DB.prepare = (q: string) => (q.trimStart().startsWith(start) ? broken() : prepare(q));
    return () => { env.DB.prepare = prepare; };
  };
  const broken = () => { const fail = () => { throw new Error('store down'); }; const st: any = { bind: () => st, run: async () => fail(), all: async () => fail(), first: async () => fail(), runSync: fail }; return st; };
  return { db, env, queue, at, responses, req, ok, live, post, sent, decide, back, open, view, reassign, rows, events, inbox, tick, run, race, breakWrites, DD, id };
}
export const code = (r: { status: number; body: any }) => [r.status, r.body.error];
