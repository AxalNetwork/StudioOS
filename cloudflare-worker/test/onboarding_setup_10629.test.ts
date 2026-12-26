/**
 * #10629 (D10629 part 2): the per-role setup checklist and the per-role saved drafts.
 *
 * The real routers run over node:sqlite with the full migrated schema. Every person, venture and answer is
 * synthetic. Each role has its own fixture member, so no case passes on another role's rows.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/onboarding_setup_10629.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';

import onboarding from '../src/routes/onboarding.ts';
import setup, { mount } from '../src/routes/onboarding_setup.ts';
import adminExploring from '../src/routes/admin_exploring.ts';
import { memberShell } from '../src/services/memberShell.ts';
import { briefStarted } from '../../frontend/src/lib/onboarding.js';
import { executeTool, TOOL_SCHEMAS } from '../src/services/advisor/tools.ts';
import { gateToolCall } from '../src/services/advisor/guardrails.ts';
import { setupNote } from '../src/services/advisor/setupNote.ts';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';

const JWT_SECRET = ['unit', 'test', '10629', 'setup', 'fixture'].join('-');
const FRAN = 20, LEE = 21, GIL = 22, PIA = 23, ADA = 24, EVE = 25, ROOT = 40;
const MINE = 700, THEIRS = 701;
const ROLE: Record<number, string> = { [FRAN]: 'founder', [LEE]: 'investor', [GIL]: 'investor', [PIA]: 'partner', [ADA]: 'advisor', [EVE]: 'exploring', [ROOT]: 'admin' };

function fixture() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.exec("INSERT INTO founders (id, name, email) VALUES (200, 'Fran Founder', 'fran@example.invalid'), (201, 'Olu Owner', 'olu@example.invalid')");
  db.exec("INSERT INTO partners (id, name, email) VALUES (300, 'Pia Partner', 'pia@example.invalid')");
  const u = db.prepare('INSERT INTO users (id, role, name, email, is_active, founder_id, partner_id) VALUES (?, ?, ?, ?, 1, ?, ?)');
  for (const [id, role] of Object.entries(ROLE)) u.run(Number(id), role, `Member ${id}`, `m${id}@example.invalid`, Number(id) === FRAN ? 200 : null, Number(id) === PIA ? 300 : null);
  db.prepare("UPDATE users SET investor_tier = 'institutional', investor_subscription_status = 'active' WHERE id = ?").run(GIL);
  db.prepare("INSERT INTO advisors (id, uid, user_id, display_name, bio, expertise_json) VALUES (400, 'adv-ada', ?, 'Ada Advisor', 'Pricing.', '[\"pricing\"]')").run(ADA);
  db.prepare("INSERT INTO projects (id, name, founder_id) VALUES (?, 'Venture A', 200), (?, 'Venture B', 201)").run(MINE, THEIRS);
  const hook: { fail: RegExp | null } = { fail: null };
  const base = d1Over(db) as any;
  const DB = { ...base, batch: base.batch.bind(base), prepare(sql: string) { if (hook.fail?.test(sql)) throw new Error('D1_ERROR: synthetic read failure'); return base.prepare(sql); } };
  return { db, hook, env: { JWT_SECRET, ENVIRONMENT: 'development', DB } as any };
}

const app = new Hono<any>();
app.route('/api/onboarding', onboarding);
app.route('/api/onboarding', setup);
app.onError((err: any, c) => c.json({ detail: String(err?.message || '') }, (AUTH_ERROR_STATUSES[err?.message] || 500) as any));

async function call(env: any, who: number, path: string, method = 'GET', body?: unknown) {
  const token = await new SignJWT({ user_id: who, role: ROLE[who] }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt()
    .setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const e = console.error, w = console.warn; console.error = () => {}; console.warn = () => {};
  try {
    const res = await app.request(`/api/onboarding${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, env);
    return { status: res.status, body: await res.json().catch(() => null) as any };
  } finally { console.error = e; console.warn = w; }
}
const read = async (env: any, who: number, q = '') => {
  const r = await call(env, who, `/setup${q}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.setup;
};
const check = (s: any, key: string) => s.checks.find((c: any) => c.key === key);
const save = (env: any, who: number, flow: string, data: any, more: any = {}) =>
  call(env, who, '/progress', 'PUT', { flow, step: 2, total_steps: 3, data, ...more });
const licence = (db: DatabaseSync, who: number, type: string, status: string, ends: string | null = null) =>
  db.prepare("INSERT INTO licences (uid, licence_ref, licence_family, licence_type, holder_type, holder_id, status, ends_on, created_at) VALUES (?, ?, 'user', ?, 'user', ?, ?, ?, '2026-01-01')")
    .run(`lic-${who}-${type}`, `REF-${who}-${type}`, type, String(who), status, ends);

const BRIEF = { stage: 'not_formed', origin: 'independent', company_name: 'Venture A', primary_need: 'Capital' };

test('the route mounts itself beside the onboarding routes', () => assert.equal(mount.path, '/api/onboarding'));

test('founder: a part-done brief resumes at its step, and names what is missing without any answer', async () => {
  const { env } = fixture();
  let s = await read(env, FRAN);
  assert.equal(s.draft.state, 'none');
  assert.deepEqual(s.first_task, { key: 'start_founder', label: 'Start your brief', route: '/onboarding/founder' });

  await save(env, FRAN, 'founder', { stage: 'not_formed', origin: 'independent', stage_detail: 'Revenue', problem: 'SECRET-ANSWER' });
  s = await read(env, FRAN);
  assert.equal(s.draft.state, 'saved');
  assert.equal(s.first_task.key, 'resume_founder');
  assert.equal(s.first_task.step, 2);
  const a = check(s, 'required_answers');
  assert.equal(a.state, 'needs_you');
  assert.deepEqual(a.missing.map((m: any) => m.key), ['company_name', 'primary_need']);
  assert.deepEqual(a.contradictions.map((x: any) => [x.key, x.with_key]), [['stage_detail', 'stage']]);
  assert.ok(!JSON.stringify(s).includes('SECRET-ANSWER'));
  assert.equal(s.complete, false);
});

test('founder: a formed company is not asked its origin, and a spin-out is asked its institution', async () => {
  const { env } = fixture();
  await save(env, FRAN, 'founder', { stage: 'formed', stage_detail: 'Revenue', company_name: '   ' });
  let a = check(await read(env, FRAN), 'required_answers');
  assert.deepEqual(a.missing.map((m: any) => m.key), ['company_name', 'primary_need']);
  assert.deepEqual(a.contradictions, []);
  await save(env, FRAN, 'founder', { ...BRIEF, origin: 'university' });
  a = check(await read(env, FRAN), 'required_answers');
  assert.deepEqual(a.missing.map((m: any) => m.key), ['institution']);
  await save(env, FRAN, 'founder', BRIEF);
  a = check(await read(env, FRAN), 'required_answers');
  assert.equal(a.ready_to_finish, true);
  assert.equal(a.passes, false, 'answered but not sent is not done');
});

test('founder: finishing the brief completes setup, and is not a reviewed outcome', async () => {
  const { db, env } = fixture();
  await save(env, FRAN, 'founder', BRIEF);
  assert.equal((await call(env, FRAN, '/complete', 'POST', { flow: 'founder' })).status, 200);
  let s = await read(env, FRAN);
  assert.equal(s.complete, true, JSON.stringify(s.checks));
  assert.equal(s.first_task.route, '/validate');
  assert.deepEqual(s.first_outcome, { state: 'not_yet' });

  const snap = db.prepare("INSERT INTO score_snapshots (project_id, total_score, tier, is_sandbox, admin_reviewed_by, admin_reviewed_at) VALUES (?, 60, 'B', ?, ?, ?)");
  snap.run(MINE, 0, null, '2026-12-01 09:00:00'); // automatic: dated, but nobody looked
  snap.run(MINE, 1, ROOT, '2026-12-01 09:00:00'); // sandbox
  snap.run(MINE, 0, FRAN, '2026-12-01 09:00:00'); // their own
  snap.run(THEIRS, 0, ROOT, '2026-12-01 09:00:00'); // another venture
  assert.equal((await read(env, FRAN)).first_outcome.state, 'not_yet');
  snap.run(MINE, 0, ROOT, '2026-12-05 09:00:00');
  s = await read(env, FRAN);
  assert.deepEqual(s.first_outcome, { state: 'recorded', at: '2026-12-05 09:00:00', kind: 'venture_reviewed' });
});

test('founder: an expired licence blocks the task and says when it ended and who renews it', async () => {
  const { db, env } = fixture();
  await save(env, FRAN, 'founder', BRIEF);
  licence(db, FRAN, 'founder', 'expired', '2026-12-01');
  const s = await read(env, FRAN);
  const p = check(s, 'permission');
  assert.equal(p.state, 'expired');
  assert.equal(p.ended_on, '2026-12-01');
  assert.deepEqual(p.renewed_by, { kind: 'axal_team' });
  assert.equal(s.first_task, null);
  assert.deepEqual(s.blocked, { reason: 'expired', check: 'permission', other_contexts: [] });
  assert.equal(s.complete, false);
});

test('founder: the selected venture comes back; one they left says so; one they never had is not confirmed', async () => {
  const { db, env } = fixture();
  assert.equal((await save(env, FRAN, 'founder', BRIEF, { project_id: MINE })).status, 200);
  let s = await read(env, FRAN);
  assert.deepEqual(s.venture, { state: 'selected', id: MINE, name: 'Venture A' });
  await save(env, FRAN, 'founder', BRIEF); // a save that does not name a venture keeps the one selected
  assert.equal((await read(env, FRAN)).venture.id, MINE);

  s = await read(env, FRAN, `?venture=${THEIRS}`);
  assert.deepEqual(s.venture, { state: 'none', id: null, name: null });
  assert.ok(!JSON.stringify(s).includes('Venture B'));
  const refused = await save(env, FRAN, 'founder', BRIEF, { project_id: THEIRS });
  assert.equal(refused.status, 404);
  assert.equal(refused.body.error, 'venture_not_found');

  db.prepare("INSERT INTO project_members (project_id, user_id, role, status, removed_at) VALUES (?, ?, 'cofounder', 'removed', '2026-12-02 10:00:00')").run(THEIRS, FRAN);
  s = await read(env, FRAN, `?venture=${THEIRS}`);
  assert.equal(s.venture.state, 'ended');
  const p = check(s, 'permission');
  assert.deepEqual([p.state, p.scope, p.ended_on, p.renewed_by.name], ['ended', 'venture', '2026-12-02 10:00:00', 'Olu Owner']);
  assert.equal(s.blocked.check, 'permission');

  // Deleting the venture for good clears the selection and keeps the answers. D1 enforces foreign keys; this fixture does not until asked.
  db.exec('PRAGMA foreign_keys = ON');
  db.prepare('DELETE FROM projects WHERE id = ?').run(MINE);
  const kept = (await call(env, FRAN, '/progress?flow=founder')).body;
  assert.deepEqual([kept.project_id, kept.data.company_name], [null, 'Venture A']);
});

test('LP relationship: the application is reviewed apart from the answers, and accreditation never leaves the store', async () => {
  const { db, env } = fixture();
  await save(env, LEE, 'investor', { investor_type: 'institutional', accreditation_status: 'SECRET-STATUS', country: 'NL' });
  let s = await read(env, LEE);
  assert.deepEqual(s.contexts, ['investor_lp', 'investor_fund']);
  assert.equal(s.context, 'investor_lp');
  assert.deepEqual(check(s, 'required_answers').missing.map((m: any) => m.key), ['check_size', 'stages', 'sectors', 'geos']);
  assert.ok(!JSON.stringify(s).includes('SECRET-STATUS'));
  assert.equal(check(s, 'review').state, 'not_yet');

  const app = db.prepare("INSERT INTO lp_applications (user_id, investor_type, status, reviewed_by, reviewed_at, review_note) VALUES (?, 'family_office', ?, ?, ?, 'PRIVATE-NOTE')");
  app.run(LEE, 'needs_follow_up', ROOT, '2026-12-05 09:00:00'); // looked at, not decided
  s = await read(env, LEE);
  assert.equal(check(s, 'review').state, 'in_review');
  assert.equal(s.first_outcome.state, 'not_yet');
  db.prepare("UPDATE lp_applications SET status = 'declined', reviewed_by = ?, reviewed_at = '2026-12-06 09:00:00' WHERE user_id = ?").run(ROOT, LEE);
  s = await read(env, LEE);
  assert.deepEqual([check(s, 'review').state, check(s, 'review').passes], ['declined', false]);
  assert.equal(s.first_outcome.state, 'recorded');
  assert.ok(!JSON.stringify(s).includes('PRIVATE-NOTE'));
});

test('fund manager: no Institutional plan is no available licence; with one the task opens and own seats are counted', async () => {
  const { db, env } = fixture();
  const s = await read(env, LEE, '?context=investor_fund');
  assert.deepEqual([check(s, 'permission').state, check(s, 'permission').reason], ['no_licence', 'institutional_required']);
  assert.equal(s.first_task, null);
  assert.deepEqual(s.blocked.other_contexts, ['investor_lp']);

  db.prepare("INSERT INTO onboarding_progress (user_id, flow, completed_at) VALUES (?, 'investor', '2026-12-01')").run(GIL);
  db.prepare("INSERT INTO investor_seats (primary_user_id, seat_email, revoked_at) VALUES (?, 'a@example.invalid', NULL), (?, 'b@example.invalid', '2026-12-01')").run(GIL, GIL);
  const g = await read(env, GIL, '?context=investor_fund');
  assert.equal(check(g, 'permission').state, 'granted');
  assert.equal(check(g, 'permission').seats.used, 1);
  assert.equal(g.first_task.route, '/funds');
  assert.deepEqual(g.first_outcome, { state: 'not_recorded' });
  // A colleague on a seat holds the plan, and does not read the account's seat count.
  db.prepare('UPDATE users SET investor_seat_primary_user_id = ? WHERE id = ?').run(LEE, GIL);
  assert.equal(check(await read(env, GIL, '?context=investor_fund'), 'permission').seats, undefined);
});

test('operating partner: catalogue, then leads, then the delivery board, and a sign-off is the first outcome', async () => {
  const { db, env } = fixture();
  db.prepare("INSERT INTO onboarding_progress (user_id, flow, completed_at) VALUES (?, 'partner', '2026-12-01')").run(PIA);
  let s = await read(env, PIA);
  assert.equal(check(s, 'services').state, 'needs_you');
  assert.equal(s.first_task.route, '/offers/catalog');
  db.prepare("INSERT INTO service_offerings (owner_user_id, title) VALUES (?, 'Legal set-up')").run(PIA);
  s = await read(env, PIA);
  assert.equal(s.first_task.route, '/pipeline/leads');
  assert.equal(s.complete, true);
  db.exec("INSERT INTO engagements (id, uid, need_id, quote_id, partner_id, founder_id, project_id, price) VALUES (900, 'eng', 1, 1, 300, 201, 701, 10)");
  db.exec("INSERT INTO engagement_deliverables (uid, engagement_id, title, sent_at) VALUES ('d1', 900, 'Draft', '2026-12-03')");
  s = await read(env, PIA);
  assert.equal(s.first_task.route, '/delivery/board');
  assert.equal(s.first_outcome.state, 'not_yet', 'sent is not signed off');
  db.exec("UPDATE engagement_deliverables SET signed_off_at = '2026-12-04 09:00:00'");
  assert.deepEqual((await read(env, PIA)).first_outcome, { state: 'recorded', at: '2026-12-04 09:00:00', kind: 'delivery_signed_off' });
});

test('advisor: the oldest request is the task, no open slots is a zero that blocks nothing, and only a held session counts', async () => {
  const { db, env } = fixture();
  let s = await read(env, ADA);
  assert.equal(s.draft.state, 'unavailable');
  assert.deepEqual([check(s, 'availability').state, check(s, 'availability').count, check(s, 'availability').passes], ['none', 0, true]);
  assert.equal(s.first_task.route, '/practice/sessions');
  db.exec("INSERT INTO advisor_office_hour_slots (id, uid, advisor_id, starts_at, ends_at) VALUES (1, 's1', 400, '2026-11-01T10:00:00Z', '2026-11-01T11:00:00Z')");
  const b = db.prepare("INSERT INTO advisor_bookings (id, uid, slot_id, advisor_id, founder_user_id, status, created_at) VALUES (?, ?, 1, 400, ?, ?, ?)");
  b.run(501, 'b1', FRAN, 'pending', '2026-12-02'); b.run(502, 'b2', LEE, 'pending', '2026-12-01');
  s = await read(env, ADA);
  assert.equal(s.first_task.route, '/calendar/item/advisor_booking/502');
  assert.equal(s.first_outcome.state, 'not_yet');
  db.exec("UPDATE advisor_bookings SET status = 'completed' WHERE id = 502");
  assert.equal((await read(env, ADA)).first_outcome.kind, 'session_held');
  db.exec("UPDATE advisors SET bio = ' '");
  assert.deepEqual(check(await read(env, ADA), 'required_answers').missing.map((m: any) => m.key), ['bio']);
});

test('review pending: the brief stays open while Axal reviews, and a finished one waits', async () => {
  const { db, env } = fixture();
  db.prepare("INSERT INTO user_role_review (user_id, suggested_role, onboarded_at) VALUES (?, 'founder', '2026-12-01 08:00:00')").run(EVE);
  await save(env, EVE, 'founder', { stage: 'formed' });
  let s = await read(env, EVE);
  assert.deepEqual([check(s, 'review').state, check(s, 'review').submitted_at], ['in_review', '2026-12-01 08:00:00']);
  assert.equal(s.first_task.key, 'resume_founder');
  await call(env, EVE, '/complete', 'POST', { flow: 'founder' });
  s = await read(env, EVE);
  assert.equal(s.first_task, null);
  assert.equal(s.blocked.reason, 'review_pending');
  assert.equal(s.complete, false);
});

test('one failed read says unreadable, keeps setup open and offers no task that depends on it', async () => {
  const cases: [RegExp, string, boolean][] = [
    [/FROM onboarding_role_drafts WHERE/, 'required_answers', true],
    [/FROM user_role_review/, 'review', false],
    [/FROM licences WHERE licence_family = 'user' AND holder_type = 'user' AND holder_id = \? AND licence_type/, 'permission', true],
    [/FROM ai_topup_accounts a JOIN/, 'ai_budget', false],
  ];
  for (const [fail, key, blocks] of cases) {
    const { env, hook } = fixture();
    await save(env, FRAN, 'founder', BRIEF);
    await call(env, FRAN, '/complete', 'POST', { flow: 'founder' });
    assert.equal((await read(env, FRAN)).complete, true);
    hook.fail = fail;
    const s = await read(env, FRAN);
    assert.deepEqual([check(s, key).state, check(s, key).passes], ['unreadable', false], key);
    assert.equal(s.complete, false, key);
    assert.equal(s.checks.filter((c: any) => c.state === 'unreadable').length, 1, `${key} fails alone`);
    assert.equal(s.first_task === null, blocks, key);
    if (blocks) assert.deepEqual([s.blocked.reason, s.blocked.check], ['unreadable', key]);
  }
  const { env, hook } = fixture();
  hook.fail = /FROM score_snapshots/;
  assert.deepEqual((await read(env, FRAN)).first_outcome, { state: 'unreadable' });
});

test('answers that are stored but cannot be parsed are unreadable, never an empty brief', async () => {
  const { db, env } = fixture();
  db.prepare("INSERT INTO onboarding_progress (user_id, flow, step, data) VALUES (?, 'founder', 2, '{broken')").run(FRAN);
  const s = await read(env, FRAN);
  assert.equal(s.draft.state, 'unreadable');
  assert.equal(check(s, 'required_answers').state, 'unreadable');
  assert.equal(s.first_task, null);
  const d = await call(env, FRAN, '/progress?flow=founder');
  assert.deepEqual([d.status, d.body.error], [503, 'draft_unreadable']);
});

test('AI budget: a plan with none on record, a spent one and a paused account all read differently', async () => {
  const { db, env } = fixture();
  assert.equal(check(await read(env, FRAN), 'ai_budget').state, 'not_recorded');
  db.prepare('UPDATE ai_topup_accounts SET balance_microusd = 5000000 WHERE user_id = ?').run(FRAN);
  const b = check(await read(env, FRAN), 'ai_budget');
  assert.deepEqual([b.state, b.remaining_microusd], ['available', 5000000]);

  // A plan with an allowance, then the whole month spent: a real zero, never "not recorded" or a negative.
  db.prepare('UPDATE ai_topup_accounts SET balance_microusd = 0 WHERE user_id = ?').run(FRAN);
  db.prepare("INSERT INTO member_subscription_amounts (subscription_id, user_id, plan_family, amount_cents, currency, interval, status) VALUES ('sub', ?, 'founder', 4000, 'usd', 'month', 'active')").run(FRAN);
  const full = check(await read(env, FRAN), 'ai_budget');
  assert.deepEqual([full.state, full.remaining_microusd, full.allowance_microusd], ['available', 10000000, 10000000]);
  db.prepare("UPDATE ai_included_spend SET spend_microusd = 11000000 WHERE user_id = ? AND period_kind = 'month'").run(FRAN);
  const spent = check(await read(env, FRAN), 'ai_budget');
  assert.deepEqual([spent.state, spent.remaining_microusd, spent.passes], ['none_left', 0, true]);

  db.prepare('INSERT INTO member_ai_pauses (user_id, reason, paused_by) VALUES (?, ?, ?)').run(FRAN, 'Synthetic pause', ROOT);
  assert.equal(check(await read(env, FRAN), 'ai_budget').state, 'paused');
});

test('a role you do not hold is refused, and HQ is not a member role', async () => {
  const { env } = fixture();
  const other = await call(env, FRAN, '/setup?context=partner');
  assert.deepEqual([other.status, other.body.error], [403, 'context_not_held']);
  assert.equal((await call(env, FRAN, '/setup?context=nobody')).status, 400);
  assert.equal((await call(env, FRAN, '/setup?venture=x')).status, 400);
  const hq = await call(env, ROOT, '/setup');
  assert.deepEqual(hq.body, { setup: null, contexts: [], reason: 'no_member_role' });
});

test('switching role keeps every draft, and a second licence never becomes the flow the app resumes', async () => {
  const { db, env } = fixture();
  db.prepare("INSERT INTO account_licences (user_id, licence, source, granted_by) VALUES (?, 'investor', 'test', ?)").run(FRAN, ROOT);
  await save(env, FRAN, 'founder', BRIEF);
  assert.equal((await save(env, FRAN, 'investor', { investor_type: 'angel' })).status, 200);
  assert.equal((await call(env, FRAN, '/progress')).body.flow, 'founder');
  assert.equal((await call(env, FRAN, '/progress?flow=founder')).body.data.company_name, 'Venture A');
  assert.equal((await call(env, FRAN, '/progress?flow=investor')).body.data.investor_type, 'angel');
  assert.deepEqual((await read(env, FRAN)).contexts, ['founder', 'investor_lp', 'investor_fund']);
  assert.equal((await save(env, FRAN, 'partner', {})).status, 403, 'a licence not held is still refused');

  // An exploring member who changes their mind on the licence picker and comes back.
  await call(env, EVE, '/licence', 'POST', { licence: 'founder', accepted_terms: true });
  await save(env, EVE, 'founder', { company_name: 'Kept' });
  await call(env, EVE, '/licence', 'POST', { licence: 'partner', accepted_terms: true });
  assert.deepEqual((await call(env, EVE, '/progress')).body.data, {});
  await call(env, EVE, '/licence', 'POST', { licence: 'founder', accepted_terms: true });
  const back = (await call(env, EVE, '/progress')).body;
  assert.deepEqual([back.flow, back.step, back.data], ['founder', 2, { company_name: 'Kept' }]);
  // Answers that only the active row holds (another writer, or an older Worker) are kept too.
  db.prepare("UPDATE onboarding_progress SET data = '{\"company_name\":\"Newer\"}' WHERE user_id = ?").run(EVE);
  await call(env, EVE, '/licence', 'POST', { licence: 'advisor', accepted_terms: true });
  assert.equal((await call(env, EVE, '/progress?flow=founder')).body.data.company_name, 'Newer');
  db.prepare("UPDATE onboarding_progress SET flow = 'founder', data = '{\"company_name\":\"Newest\"}' WHERE user_id = ?").run(EVE);
  await call(env, EVE, '/licence', 'POST', { licence: 'partner', accepted_terms: true });
  assert.equal((await call(env, EVE, '/progress?flow=founder')).body.data.company_name, 'Newest');
});

test('finishing a second role leaves the first one alone', async () => {
  const { db, env } = fixture();
  db.prepare("INSERT INTO account_licences (user_id, licence, source, granted_by) VALUES (?, 'partner', 'test', ?)").run(FRAN, ROOT);
  await save(env, FRAN, 'founder', BRIEF);
  await save(env, FRAN, 'partner', { firm_name: 'Firm C', services: ['Legal'] });
  assert.equal((await call(env, FRAN, '/complete', 'POST', { flow: 'partner' })).status, 200);
  const active = (await call(env, FRAN, '/progress')).body;
  assert.deepEqual([active.flow, active.completed_at], ['founder', null]);
  const partner = (await call(env, FRAN, '/progress?flow=partner')).body;
  assert.ok(partner.completed_at);
  assert.equal(partner.data.firm_name, 'Firm C');
});

test('a stale tab cannot overwrite a newer draft, and a page that names no revision saves as before', async () => {
  const { env } = fixture();
  const first = await save(env, FRAN, 'founder', { company_name: 'One' }, { revision: 0 });
  assert.deepEqual([first.status, first.body.revision], [200, 1]);
  assert.equal((await save(env, FRAN, 'founder', { company_name: 'Two' }, { revision: 1 })).body.revision, 2);
  const stale = await save(env, FRAN, 'founder', { company_name: 'Old tab' }, { revision: 1 });
  assert.deepEqual([stale.status, stale.body.error], [409, 'draft_changed']);
  assert.equal((await call(env, FRAN, '/progress')).body.data.company_name, 'Two', 'the active row is not written either');
  assert.equal((await call(env, FRAN, '/progress?flow=founder')).body.data.company_name, 'Two');
  assert.equal((await save(env, FRAN, 'founder', { company_name: 'Three' })).status, 200);
  assert.equal((await save(env, FRAN, 'founder', {}, { revision: -1 })).status, 400);
  assert.equal((await call(env, FRAN, '/progress?flow=advisor')).status, 400);
});

test('a role assigned after another role’s setup opens that role’s own answers, never the other role’s', async () => {
  const { db, env } = fixture();
  // Eve first set up as a founder, then as an investor, and Axal assigns founder once the agreement is signed.
  await call(env, EVE, '/licence', 'POST', { licence: 'founder', accepted_terms: true });
  await save(env, EVE, 'founder', { company_name: 'Kept' });
  await call(env, EVE, '/licence', 'POST', { licence: 'investor', accepted_terms: true });
  await save(env, EVE, 'investor', { investor_type: 'axal_lp', accreditation_status: 'accredited' });
  db.prepare("INSERT INTO esign_envelopes (id, envelope_uuid, user_id, document_type, document_title, document_body, body_sha256, status, created_by) VALUES (900, 'env-eve', ?, 'membership', 'Membership', 'x', 'x', 'completed', 40)").run(EVE);
  db.prepare("INSERT INTO user_role_review (user_id, binding_envelope_id) VALUES (?, 900) ON CONFLICT(user_id) DO UPDATE SET binding_envelope_id = 900").run(EVE);
  const token = await new SignJWT({ user_id: ROOT, role: 'admin' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const hq = new Hono<any>(); hq.route('/x', adminExploring);
  const r = await hq.request(`/x/users/${EVE}/assign-role`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: '{"role":"founder"}' }, env);
  assert.equal(r.status, 200, await r.text());
  const founder = (await call(env, EVE, '/progress?flow=founder')).body;
  assert.deepEqual(founder.data, { company_name: 'Kept' });
  assert.deepEqual((await call(env, EVE, '/progress?flow=investor')).body.data, { investor_type: 'axal_lp', accreditation_status: 'accredited' });
  assert.deepEqual((await call(env, EVE, '/progress')).body.data, { company_name: 'Kept' });
});

test('a member who finished the older chat setup is not sent back to start again', async () => {
  const { db, env } = fixture();
  db.prepare("INSERT INTO onboarding_progress (user_id, flow, step, total_steps, completed_at) VALUES (?, 'chat', 0, 0, '2026-03-01 09:00:00')").run(FRAN);
  const s = await read(env, FRAN);
  assert.equal(check(s, 'required_answers').state, 'done');
  assert.equal(s.first_task.key, 'open_validate');
  // It says nothing about a second licence they have not set up.
  db.prepare("INSERT INTO account_licences (user_id, licence, source, granted_by) VALUES (?, 'partner', 'test', ?)").run(FRAN, ROOT);
  assert.equal(check(await read(env, FRAN, '?context=partner'), 'required_answers').state, 'needs_you');
});

test('a brief saved before its first answer has been started, so the founder is not sent back into it', async () => {
  const { db, env } = fixture();
  db.prepare("INSERT INTO onboarding_progress (user_id, flow, step, data) VALUES (?, 'founder', 0, '{}')").run(FRAN);
  const begun = async () => [(await memberShell(env, FRAN, 'founder')).progress?.started, briefStarted((await call(env, FRAN, '/progress')).body)];
  assert.deepEqual(await begun(), [false, false], 'choosing the licence is not starting the brief');
  assert.equal((await call(env, FRAN, '/progress', 'PUT', { flow: 'founder', step: 0, total_steps: 3, data: {}, revision: 0 })).status, 200);
  assert.deepEqual(await begun(), [true, true]);
});

/* part 6: Eadwyn reads the same checklist */

const ask = async (f: any, who: number, args: object = {}) => {
  const user = { ...(f.db.prepare('SELECT * FROM users WHERE id = ?').get(who) as any) };
  const e = console.error, w = console.warn; console.error = () => {}; console.warn = () => {};
  try { return await executeTool({ env: f.env, user, persona: ROLE[who], tiers: new Set(), conversationId: 1 }, 'readSetup', args) as any; } finally { console.error = e; console.warn = w; }
};
const LEAK = 'SECRET-ANSWER';

test('Eadwyn says what the checklist says, and never an answer, a name or an amount', async () => {
  const f = fixture();
  await save(f.env, FRAN, 'founder', { stage: 'not_formed', origin: 'independent', stage_detail: 'Revenue', problem: LEAK, founder_name: LEAK }, { project_id: MINE });
  const s = await read(f.env, FRAN), r = await ask(f, FRAN);
  assert.deepEqual(r.result, { context: 'founder', complete: false, lines: ['Next: Resume your brief.', '2 required answers are missing: Company name and Primary need.', 'Two of your answers disagree. The form shows which.'] });
  assert.deepEqual(r.result.lines, setupNote(s).lines, 'the page and the tool say the same');
  assert.deepEqual([r.cta.route, r.cta.primary], ['/onboarding/founder', { label: 'Resume your brief', route: '/onboarding/founder' }]);
  assert.doesNotMatch(JSON.stringify(r), /SECRET-ANSWER|Revenue|Not formed|Venture A|microusd|Fran|\$/);
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM onboarding_role_drafts').get()!.n, 1, 'it writes nothing');
});

test('a check Eadwyn could not read is said as one: nothing is done and no next step is offered', async () => {
  const f = fixture();
  await save(f.env, FRAN, 'founder', BRIEF);
  f.hook.fail = /FROM licences/;
  const r = await ask(f, FRAN);
  assert.equal(r.result.complete, false);
  assert.match(r.result.lines.join(' '), /I couldn’t read your permissions, so your setup stays open\./);
  assert.doesNotMatch(r.result.lines.join(' '), /Next:|passes|can’t open|ended/);
  assert.equal(r.cta.route, '/studio');
});

test('access that ended says when and who can renew it, without naming the venture or its owner', async () => {
  const f = fixture();
  f.db.prepare("INSERT INTO project_members (project_id, user_id, role, status, removed_at) VALUES (?, ?, 'cofounder', 'removed', '2026-11-01 08:00:00')").run(THEIRS, FRAN);
  const s = await read(f.env, FRAN, `?venture=${THEIRS}`);
  assert.equal(check(s, 'permission').state, 'ended');
  const text = setupNote(s).lines.join(' ');
  assert.match(text, /I can’t open this venture for you: your access ended on 1 Nov 2026\. Its owner can renew it\./);
  assert.doesNotMatch(text, /Venture B|Olu/);
});

test('each role asks about its own setup; a role the member does not hold is never read; HQ has none', async () => {
  const f = fixture();
  for (const [who, context] of [[LEE, 'investor_lp'], [PIA, 'partner'], [ADA, 'advisor']] as const) assert.equal((await ask(f, who)).result.context, context);
  assert.equal((await ask(f, GIL, { context: 'investor_fund' })).result.context, 'investor_fund');
  assert.equal((await ask(f, FRAN, { context: 'partner' })).result.context, 'founder');
  assert.match((await ask(f, PIA)).result.lines.join(' '), /required answer|no service yet/);
  assert.deepEqual(await ask(f, ROOT).then((r) => [r.result, r.cta.route]), [{ context: null, complete: null, lines: ['This account has no member setup.'] }, '/dashboard']);
  assert.ok(TOOL_SCHEMAS.some((t) => t.name === 'readSetup'));
  for (const persona of ['unknown', 'founder', 'investor', 'partner', 'advisor', 'admin']) {
    const g = await gateToolCall({} as any, { user: { id: FRAN, role: persona }, persona, tiers: new Set(), conversationId: 1 } as any, 'readSetup', {});
    assert.equal(g.ok, true, `${persona}: ${g.detail}`);
  }
});

test('every other state has its own words, and only a full pass is called one', () => {
  const c = (key: string, state: string, passes: boolean, more = {}) => ({ key, state, passes, ...more });
  const say = (x: any, more = {}) => setupNote({ complete: false, checks: [x], first_task: null, ...more }).lines;
  assert.deepEqual(say(c('permission', 'suspended', false, { scope: 'licence', renewed_by: { kind: 'axal_team' } })), ['I can’t open that workspace for you: your access is suspended. The Axal team can renew it.']);
  assert.match(say(c('permission', 'no_licence', false))[0], /Institutional plan/);
  assert.deepEqual(say(c('permission', 'not_yet', false)), []);
  assert.match(say(c('review', 'in_review', false))[0], /reviewing/); assert.match(say(c('review', 'declined', false))[0], /declined/); assert.match(say(c('review', 'not_yet', false))[0], /Nothing has been sent/);
  assert.match(say(c('required_answers', 'needs_you', false, { missing: [], contradictions: [], ready_to_finish: true }))[0], /Finish the form/);
  assert.match(say(c('required_answers', 'needs_you', false, { missing: [{ label: 'Expertise' }] }))[0], /^1 required answer is missing: Expertise\.$/);
  assert.deepEqual(say(c('review', 'approved', true)), []);
  assert.deepEqual(say(c('review', 'approved', true), { complete: true }), ['Every setup check was read and passes.']);
});
