/**
 * D6000 (#6000, V3): the Customer research index. Its labelled counts over
 * the whole venture, each row's review state, segment and what it informed,
 * the `review` filter that is the venture's review queue, and a failed
 * transcription retried through the existing `POST /sessions/:id/process`
 * until the row reads again in its new state. The counts, the filters' totals
 * and the rows are checked against each other. Invented interviews only.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/validate_research_index_6000.test.ts
 */
import test, { after, before, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import cycleValidate from '../src/routes/cycle_validate.ts';
import sessions from '../src/routes/founder_validate_sessions.ts';
import { daysBefore } from '../src/services/cycleValidate.ts';
import { tableFromBaseline } from './_baseline.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { applySessionTranslationColumns } from './_session_translation_columns.mjs';

const KEY = ['fixture', 'key', 'for', 'd6000', 'index'].join('-');
const BASELINE = readFileSync(resolve(process.cwd(), 'cloudflare-worker/sql/schema_baseline.sql'), 'utf8');
const sqlOf = (file: string) => readFileSync(resolve(process.cwd(), `cloudflare-worker/sql/migrations/${file}`), 'utf8');
// The route takes today from the clock; pin it for the whole file, so the windows never straddle a midnight.
const NOW = new Date('2026-12-05T10:00:00Z');
before(() => { mock.timers.enable({ apis: ['Date'], now: NOW }); });
after(() => { mock.timers.reset(); });
const TODAY = NOW.toISOString().slice(0, 10);
const ago = (n: number) => daysBefore(TODAY, n);
const MONTH_FROM = `${TODAY.slice(0, 7)}-01`;
const FOUNDER = 10, PARTNER = 40, OTHER_FOUNDER = 11;
const P = 1, P_OTHER = 2;
const roles: Record<number, string> = { [FOUNDER]: 'founder', [PARTNER]: 'partner', [OTHER_FOUNDER]: 'founder' };

function fixture() {
  const db = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
  for (const t of [
    'users', 'projects', 'activity_logs', 'discovery_interviews', 'interview_pain_severities', 'pain_groups',
    'pain_group_aliases', 'hypotheses', 'hypothesis_pain_links', 'waitlist_signups', 'metric_targets',
    'competitor_analyses', 'competitor_candidates', 'competitor_sources', 'competitor_signals', 'validate_proposals',
    'mvp_features', 'roadmap_okrs',
  ]) db.exec(tableFromBaseline(BASELINE, t));
  db.exec('ALTER TABLE projects ADD COLUMN icp_definition_meta TEXT');
  db.exec(sqlOf('255_hypothesis_verdict_history.sql'));
  db.exec(sqlOf('311_revenue_entries.sql').replace(/REFERENCES documents\(id\)/, ''));
  for (const m of ['440_validate_cycle_stores.sql', '438_interview_sessions.sql', '447_assistant_interviews.sql',
    '453_interview_processing.sql', '459_cycle_activity_convention.sql', '460_validate_record_stores.sql',
    '202611220319_6007_segment_primary_profile.sql', '489_interview_findings.sql', '452_record_session_setup.sql',
    '202611071550_session_setup_complete.sql']) db.exec(sqlOf(m));
  // The two channel tables of 449 that 488 and the session routes read, as `_call_audio_fixture` takes them.
  db.exec(sqlOf('449_interview_channels.sql').split(';').filter((q) => /interview_channel_refs|channel_threads \(/.test(q) && /CREATE TABLE/.test(q)).map((q) => `${q};`).join('\n'));
  db.exec(sqlOf('488_channel_consents.sql'));
  db.exec(sqlOf('760_interview_processing_failed_stage.sql')); // the failed step a retry clears (D1456)
  applySessionTranslationColumns(db);
  const u = db.prepare('INSERT INTO users (id, role, name, email, is_active, founder_id, spinout_lab_active) VALUES (?, ?, ?, ?, 1, ?, 0)');
  u.run(FOUNDER, 'founder', 'Fern Founder', 'fern@example.invalid', 1001);
  u.run(OTHER_FOUNDER, 'founder', 'Odo Other', 'odo@example.invalid', 1002);
  u.run(PARTNER, 'partner', 'Pim Partner', 'pim@example.invalid', null);
  db.exec(`INSERT INTO projects (id, name, founder_id) VALUES (${P}, 'Tidewater', 1001), (${P_OTHER}, 'Elsewhere', 1002)`);
  return db;
}

const queue: unknown[] = [];
const env = (db: DatabaseSync) => ({
  DB: d1Over(db), JWT_SECRET: KEY, ENVIRONMENT: 'development',
  USE_CF_QUEUE: 'true', JOB_QUEUE: { async send(body: unknown) { queue.push(body); } },
}) as any;

async function call(db: DatabaseSync, method: string, path: string, who = FOUNDER) {
  const app = new Hono<any>();
  app.route('/api/cycles/validate', cycleValidate);
  app.route('/api/founder/validate', sessions);
  app.onError((err: any, c) => c.json({ detail: String(err?.message || '') }, 500));
  const token = await new SignJWT({ user_id: who, role: roles[who] }).setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(KEY));
  const saved = [console.warn, console.error]; console.warn = () => {}; console.error = () => {};
  try {
    const res = await app.request(path, {
      method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(method === 'GET' ? {} : { body: '{}' }),
    }, env(db));
    return { status: res.status, body: await res.json().catch(() => null) as any };
  } finally { [console.warn, console.error] = saved; }
}
const research = (db: DatabaseSync, query = '', who = FOUNDER, project = P) => call(db, 'GET', `/api/cycles/validate/modules/customer-research?project=${project}${query}`, who);

let n = 0;
function interview(db: DatabaseSync, o: { name: string; date?: string; stage?: string | null; pains?: string[]; segment?: number | null; project?: number }) {
  const r = db.prepare(
    `INSERT INTO discovery_interviews (project_id, interviewee_name, interview_date, pains_json, stage, segment_id)
     VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
  ).get(o.project ?? P, o.name, o.date ?? TODAY, JSON.stringify(o.pains ?? []), o.stage ?? null, o.segment ?? null) as any;
  return Number(r.id);
}
function session(db: DatabaseSync, interviewId: number, status: string, processing: string | null = null, project = P) {
  n += 1;
  const r = db.prepare(
    `INSERT INTO interview_sessions (uid, interview_id, project_id, created_by_user_id, channel, status, processing_stage, consent_status, consent_method, expected_last_seq)
     VALUES (?, ?, ?, ?, 'in_person', ?, ?, 'given', 'verbal', 0) RETURNING id`,
  ).get(`d6000-${n}`, interviewId, project, project === P ? FOUNDER : OTHER_FOUNDER, status, processing) as any;
  const id = Number(r.id);
  db.prepare("INSERT INTO interview_session_chunks (session_id, seq, r2_key, mime, size_bytes) VALUES (?, 0, ?, 'audio/wav', 3)")
    .run(id, `validate-audio/${FOUNDER}/d6000-${n}/0.wav`);
  return id;
}
function segment(db: DatabaseSync, id: number, name: string, archived = false) {
  db.prepare('INSERT INTO customer_segments (id, project_id, name, name_norm, archived_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, P, name, name.toLowerCase(), archived ? TODAY : null);
}
function claim(db: DatabaseSync, id: number, code: string, retired = false) {
  db.prepare('INSERT INTO hypotheses (id, project_id, code, claim, sort_order, retired_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, P, code, `Invented claim ${code}`, id, retired ? TODAY : null);
}

/**
 * The venture: four interviews with a session (two ready, one reviewed, one
 * whose transcription failed), one logged by hand, a booking and a lead. The
 * other venture has a ready interview of its own, which no count here may see.
 */
function venture() {
  const db = fixture();
  segment(db, 301, 'Mid-size carriers');
  segment(db, 302, 'Retired segment', true);
  db.prepare('INSERT INTO pain_groups (id, project_id, title) VALUES (501, ?, ?)').run(P, 'Carrier invoices');
  db.prepare("INSERT INTO pain_group_aliases (project_id, group_id, phrase_norm, display_phrase) VALUES (?, 501, 'matching invoices by hand', 'Matching invoices by hand')").run(P);
  claim(db, 601, 'H1'); claim(db, 602, 'H2'); claim(db, 603, 'H3', true);
  db.prepare("INSERT INTO hypothesis_pain_links (hypothesis_id, pain_group_id, direction) VALUES (601, 501, 'supports')").run();
  const ids = {
    ada: interview(db, { name: 'Ada Ready', date: TODAY, pains: ['Matching invoices by hand'], segment: 301 }),
    bo: interview(db, { name: 'Bo Structured', date: ago(10) }),
    cy: interview(db, { name: 'Cy Reviewed', date: ago(40), segment: 301 }),
    di: interview(db, { name: 'Di Failed', date: ago(5) }),
    ed: interview(db, { name: 'Ed Booked', stage: 'booked', date: ago(1) }),
    fa: interview(db, { name: 'Fa Lead', stage: 'lead', date: ago(1) }),
    gi: interview(db, { name: 'Gi Logged', date: ago(2), segment: 302 }),
  };
  session(db, ids.ada, 'transcribed');
  session(db, ids.bo, 'structured');
  session(db, ids.cy, 'reviewed');
  const failed = session(db, ids.di, 'stopped', 'failed');
  const link = db.prepare("INSERT INTO hypothesis_evidence_links (uid, project_id, hypothesis_id, kind, ref_id, direction) VALUES (?, ?, ?, 'interview', ?, 'supports')");
  link.run('d6000-l1', P, 602, String(ids.bo));
  link.run('d6000-l2', P, 603, String(ids.bo)); // retired: informs nothing now
  const finding = db.prepare("INSERT INTO interview_findings (uid, project_id, interview_id, module, kind, key_norm, payload_json) VALUES (?, ?, ?, 'customer-research', 'pain', ?, '{}')");
  finding.run('d6000-f1', P, ids.ada, 'one'); finding.run('d6000-f2', P, ids.ada, 'two');
  const elsewhere = interview(db, { name: 'Elsewhere Ready', project: P_OTHER });
  session(db, elsewhere, 'transcribed', null, P_OTHER);
  return { db, ids, failed };
}

const byName = (rows: any[]) => Object.fromEntries(rows.map((r) => [r.interviewee, r]));
const names = (r: any) => r.body.records.rows.map((x: any) => x.interviewee).sort();

test('D6000: the labelled counts name their window and count the whole venture, never another', async () => {
  const { db } = venture();
  const r = await research(db);
  assert.equal(r.status, 200);
  const s = r.body.parts.stats;
  const heldDates = [TODAY, ago(10), ago(40), ago(5), ago(2)];
  assert.deepEqual(s.held_this_month, { value: heldDates.filter((d) => d >= MONTH_FROM).length, from: MONTH_FROM, to: TODAY });
  assert.deepEqual(s.held_last_30d, { value: 4, from: ago(29), to: TODAY }, 'all but the 40-day-old interview; the booking and the lead are not held');
  assert.equal(s.held_undated, 0);
  assert.equal(s.awaiting_review, 2, 'two ready, and the other venture\'s ready interview is not counted');
  assert.equal(s.failed, 1);
  assert.equal(s.booked, 1);
  assert.deepEqual(s.segment, { assigned: 2, held: 5 }, 'an archived segment is no segment');
  // The page and its filter do not change them.
  for (const q of ['&filter=review:failed', '&page=2', '&q=ada']) assert.deepEqual((await research(db, q)).body.parts.stats, s, q);
});

test('D6000: the Needs review, Failed and Booked queues agree with their counts, over the whole venture', async () => {
  const { db } = venture();
  const s = (await research(db)).body.parts.stats;
  const review = await research(db, '&filter=review:needs_review');
  assert.equal(review.body.records.total, s.awaiting_review);
  assert.deepEqual(names(review), ['Ada Ready', 'Bo Structured']);
  assert.ok(review.body.records.rows.every((x: any) => x.state === 'ready' && x.review === 'needs_review'));
  const failed = await research(db, '&filter=review:failed');
  assert.equal(failed.body.records.total, s.failed);
  assert.deepEqual(names(failed), ['Di Failed']);
  const booked = await research(db, '&filter=stage:booked');
  assert.equal(booked.body.records.total, s.booked);
  // An unknown value switches the filter off rather than emptying the list.
  assert.equal((await research(db, '&filter=review:everything')).body.records.total, 7);
  const listed = (await research(db)).body.records.filters.find((f: any) => f.key === 'review');
  assert.deepEqual(listed.options.map((o: any) => o.value), ['needs_review', 'failed']);
});

test('D6000: each row carries its review state, its segment, and the themes and hypotheses it informed', async () => {
  const { db } = venture();
  const rows = byName((await research(db)).body.records.rows);
  const view = (x: any) => ({ review: x.review, segment: x.segment, themes: x.themes, hypotheses: x.hypotheses, findings: x.findings });
  assert.deepEqual(view(rows['Ada Ready']), { review: 'needs_review', segment: { id: 301, name: 'Mid-size carriers' },
    themes: [{ id: 501, title: 'Carrier invoices' }], hypotheses: [{ id: 601, code: 'H1' }], findings: 2 }, 'H1 through the theme it supports');
  assert.deepEqual(view(rows['Bo Structured']), { review: 'needs_review', segment: null, themes: [], hypotheses: [{ id: 602, code: 'H2' }], findings: 0 },
    'H2 by a direct link; the retired H3 informs nothing');
  assert.equal(rows['Cy Reviewed'].review, 'reviewed');
  assert.equal(rows['Di Failed'].review, 'not_expected');
  assert.equal(rows['Ed Booked'].review, 'not_expected');
  assert.equal(rows['Fa Lead'].review, 'not_expected');
  assert.deepEqual(view(rows['Gi Logged']), { review: 'no_session', segment: null, themes: [], hypotheses: [], findings: 0 });
});

test('D6000: a reader sees the states and counts but no session id, so no Retry; and cannot retry by hand', async () => {
  const { db, failed } = venture();
  const founder = byName((await research(db)).body.records.rows);
  assert.equal(founder['Di Failed'].session_id, failed);
  const reader = await research(db, '', PARTNER);
  assert.equal(reader.status, 200);
  assert.equal(reader.body.parts.can_write, false);
  assert.equal(reader.body.parts.stats.failed, 1);
  for (const row of reader.body.records.rows) assert.equal(row.session_id, null, row.interviewee);
  assert.equal(byName(reader.body.records.rows)['Di Failed'].review, 'not_expected');
  const outsider = await call(db, 'POST', `/api/founder/validate/sessions/${failed}/process`, OTHER_FOUNDER);
  assert.ok([403, 404].includes(outsider.status), `another venture's founder is refused (${outsider.status})`);
  assert.equal((await research(db)).body.parts.stats.failed, 1, 'and nothing changed');
});

test('D6000: failed transcription → Retry through POST /sessions/:id/process → the row reads its new state', async () => {
  const { db, failed } = venture();
  queue.length = 0;
  const before = byName((await research(db)).body.records.rows)['Di Failed'];
  assert.equal(before.state, 'failed');
  const retry = await call(db, 'POST', `/api/founder/validate/sessions/${before.session_id}/process`);
  assert.equal(retry.status, 202, JSON.stringify(retry.body));
  assert.equal(retry.body.processing.stage, 'transcribing');
  assert.equal(queue.length, 1, 'one processing job queued');
  const after = await research(db);
  const row = byName(after.body.records.rows)['Di Failed'];
  assert.deepEqual({ state: row.state, review: row.review, session_id: row.session_id }, { state: 'processing', review: 'not_expected', session_id: failed });
  assert.equal(after.body.parts.stats.failed, 0);
  assert.equal((await research(db, '&filter=review:failed')).body.records.total, 0, 'the Failed queue and its count move together');
  // A second press while it runs is refused and queues nothing more.
  const again = await call(db, 'POST', `/api/founder/validate/sessions/${failed}/process`);
  assert.equal(again.status, 409);
  assert.equal(again.body.detail, 'not_retryable');
  assert.equal(queue.length, 1);
});

test('D6000: an empty venture counts zeros it can stand behind, with its windows', async () => {
  const db = fixture();
  const r = await research(db);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.records.rows, []);
  assert.equal(r.body.records.total, 0);
  const { logged, ...v3 } = r.body.parts.stats;
  assert.equal(logged, 0);
  assert.deepEqual(pickV3(v3), {
    held_this_month: { value: 0, from: MONTH_FROM, to: TODAY }, held_last_30d: { value: 0, from: ago(29), to: TODAY },
    held_undated: 0, awaiting_review: 0, failed: 0, booked: 0, segment: { assigned: 0, held: 0 },
  });
});

test('D6000: a store the index reads failing makes the table Unreadable, with no counts at all (never zeros)', async () => {
  const { db } = venture();
  db.exec('DROP TABLE interview_findings');
  const r = await research(db);
  assert.equal(r.status, 200, 'the card still reads');
  assert.equal(r.body.records.state, 'unreadable');
  assert.equal(r.body.records.total, null);
  assert.equal(r.body.parts.stats, undefined, 'no stats rather than zeros');
});

function pickV3(s: any) {
  const keys = ['held_this_month', 'held_last_30d', 'held_undated', 'awaiting_review', 'failed', 'booked', 'segment'];
  return Object.fromEntries(keys.map((k) => [k, s[k]]));
}
