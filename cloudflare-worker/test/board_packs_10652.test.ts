/**
 * D10652 part 2 (#10652) — the founders' pack for one board meeting, over the migrated schema with signed requests.
 * Every venture, person and figure here is made up.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/board_packs_10652.test.ts
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { loadSchema, SCHEMA_OPTIONS } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { mount } from '../src/routes/board_packs.ts';
import { writeSnapshot } from '../src/services/financialStatements/store.ts';
import { monthEnd } from '../src/services/runwayBridge/dates.ts';
import { choosePack, saveRevision } from '../src/services/runwayBridge/store.ts';

const JWT_SECRET = 'synthetic-10652-only-not-a-real-credential'.repeat(2);
const FOUNDER = 1, COFOUNDER = 2, ADVISOR = 3, STRANGER = 4, INVESTOR = 5, ADMIN = 6, PROJECT = 50, OTHER = 51, MEETING = 70, OTHER_MEETING = 71;
const TODAY = '2026-12-17', INC = 'quickbooks:inc-1:USD';
const asUser = (id: number, founder_id: number | null, role = 'founder') => ({ id, role, founder_id, licences: [role] } as any);
const FAY = { user: asUser(FOUNDER, 10), projectId: PROJECT };

type Flow = { basis?: 'cash' | 'accrual'; income: unknown; expenses: unknown };
const bs = (as_of: string, cash: unknown, o: any = {}) => ({ provider: 'quickbooks', entity_key: 'inc-1', report: 'balance_sheet', basis: 'accrual', currency: 'USD',
  requested: { as_of }, returned: { as_of }, lines: [{ source_key: 'total:BankAccounts', label: 'Total Bank Accounts', section: null, kind: 'cash_total', amount: cash }], ...o } as any);
const pl = (month: string, f: Flow, o: any = {}) => ({ provider: 'quickbooks', entity_key: 'inc-1', report: 'profit_and_loss', basis: f.basis ?? 'cash', currency: 'USD',
  requested: { start: `${month}-01`, end: monthEnd(month) }, returned: { start: `${month}-01`, end: monthEnd(month) }, lines: [
    { source_key: 'total:Income', label: 'Total Income', section: null, kind: 'revenue_total', amount: f.income },
    { source_key: 'total:Expenses', label: 'Total Expenses', section: null, kind: 'expense_total', amount: f.expenses }], ...o } as any);
/** Aug 31 to Nov 30: 1,000,000 → 950,000 → 900,000 → 850,000 less collections on the way. All three reconcile. */
const RECONCILED = [
  bs('2026-08-31', '1000000.00'), pl('2026-09', { income: '60000.00', expenses: '110000.00' }),
  bs('2026-09-30', '950000.00'), pl('2026-10', { income: '70000.00', expenses: '120000.00' }),
  bs('2026-10-31', '900000.00'), pl('2026-11', { income: '67000.00', expenses: '152000.00' }), bs('2026-11-30', '815000.00'),
];

async function world(statements: any[] = RECONCILED) {
  const db = new DatabaseSync(':memory:', { ...SCHEMA_OPTIONS });
  loadSchema(db);
  const u = db.prepare('INSERT INTO users (id, role, name, email, founder_id, is_active) VALUES (?, ?, ?, ?, ?, 1)');
  u.run(FOUNDER, 'founder', 'Fay', 'fay@example.test', 10); u.run(COFOUNDER, 'founder', 'Cid', 'cid@example.test', 20);
  u.run(ADVISOR, 'advisor', 'Ava', 'ava@example.test', null); u.run(STRANGER, 'founder', 'Sol', 'sol@example.test', 40);
  u.run(INVESTOR, 'investor', 'Ivy', 'ivy@example.test', null); u.run(ADMIN, 'admin', 'Ada', 'ada@example.test', null);
  const p = db.prepare('INSERT INTO projects (id, name, founder_id) VALUES (?, ?, ?)');
  p.run(PROJECT, 'Venture', 10); p.run(OTHER, 'Other', 40);
  const m = db.prepare("INSERT INTO project_members (project_id, user_id, role, status) VALUES (?, ?, ?, 'accepted')");
  m.run(PROJECT, COFOUNDER, 'cofounder'); m.run(PROJECT, ADVISOR, 'advisor'); m.run(PROJECT, INVESTOR, 'investor');
  const i = db.prepare("INSERT INTO integrations (id, uid, user_id, provider_key, status, auth_type) VALUES (?, ?, ?, 'quickbooks', 'active', 'oauth2')");
  i.run(1, 'int-1', FOUNDER); i.run(4, 'int-4', STRANGER);
  const e = db.prepare("INSERT INTO compliance_events (id, project_id, jurisdiction, event_type, title, due_date) VALUES (?, ?, 'US-DE', ?, ?, ?)");
  e.run(MEETING, PROJECT, 'board_meeting', 'December board meeting', '2026-12-29'); e.run(OTHER_MEETING, OTHER, 'board_meeting', 'Their meeting', '2026-12-29');
  e.run(72, PROJECT, 'board_meeting', 'November board meeting', '2026-11-20'); e.run(73, PROJECT, 'annual_report', 'Annual report', '2026-12-20');
  const env: any = { DB: d1Over(db), JWT_SECRET, ENVIRONMENT: 'development' };
  for (const s of statements) await writeSnapshot(env, FAY, 1, s);
  return { db, env };
}

const app = new Hono<any>();
app.route(mount.path, mount.router as any);
app.onError((err, c) => c.json({ detail: err.message }, (AUTH_ERROR_STATUSES[err.message] || 500) as any));
async function call(env: any, method: string, path: string, who: number | null, body?: unknown, claims: object = {}) {
  const headers: Record<string, string> = body === undefined ? {} : { 'content-type': 'application/json' };
  if (who != null) headers.Authorization = `Bearer ${await new SignJWT({ user_id: who, ...claims }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET))}`;
  const res = await app.request(`/api/board-packs${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, env);
  const text = await res.text();
  let json: any = null; try { json = JSON.parse(text); } catch { /* a file */ }
  return { status: res.status, body: json, text, cache: res.headers.get('cache-control') };
}
async function at(day: string, run: () => Promise<void>) {
  mock.timers.enable({ apis: ['Date'], now: Date.parse(`${day}T12:00:00Z`) });
  try { await run(); } finally { mock.timers.reset(); }
}

const ON = '2026-12-29';
const section = (kind: string, title: string, o: object = {}) => ({ kind, title, owner_user_id: FOUNDER, state: 'draft', ...o });
const BODY = {
  expected_revision: 0, period_start: '2026-09-01', as_of: '2026-11-30', currency: 'USD',
  sections: [section('ceo_summary', 'CEO summary'), section('runway_cash', 'Runway and cash', { owner_user_id: COFOUNDER, state: 'in_review' }),
    section('hiring_plan', 'Hiring plan', { state: 'withheld', withheld_reason: 'Two offers are open.' })],
  questions: [{ text: 'Should we open the pilot?' }, { text: 'Which two hires matter most?' }],
};
const put = (env: any, body: any = BODY, who: number | null = FOUNDER, event: unknown = MEETING, claims?: object) => call(env, 'PUT', `/${PROJECT}/${event}`, who, body, claims);
const get = (env: any, who: number | null = FOUNDER, on = ON, event: unknown = MEETING) => call(env, 'GET', `/${PROJECT}/${event}/${on}`, who);
const list = (env: any, who: number | null = FOUNDER) => call(env, 'GET', `/${PROJECT}`, who);
const n = (db: any, t: string) => Number(db.prepare({ packs: 'SELECT COUNT(*) AS n FROM board_packs', sections: 'SELECT COUNT(*) AS n FROM board_pack_sections', questions: 'SELECT COUNT(*) AS n FROM board_pack_questions', logs: "SELECT COUNT(*) AS n FROM activity_logs WHERE action = 'board_pack_saved'" }[t]!).get().n);
const day = (name: string, run: () => Promise<void>) => test(name, () => at(TODAY, run));

day('a pack saves whole and reads back in order', async () => {
  const { db, env } = await world([]);
  assert.deepEqual((await list(env)).body.next_meeting, { event_id: MEETING, title: 'December board meeting', meeting_on: ON });
  const r = await put(env);
  assert.equal(r.status, 200, r.text);
  const got = await get(env), p = got.body.pack;
  assert.deepEqual(got.body, r.body);
  assert.equal(got.cache, 'private, no-store');
  assert.deepEqual([p.revision, p.meeting_on, p.meeting_title, p.period_start, p.as_of, p.currency, p.updated_by_name], [1, ON, 'December board meeting', '2026-09-01', '2026-11-30', 'USD', 'Fay']);
  assert.deepEqual(p.sections.map((s: any) => [s.kind, s.title, s.owner_name, s.owner_on_team, s.state, s.withheld_reason]), [
    ['ceo_summary', 'CEO summary', 'Fay', true, 'draft', null], ['runway_cash', 'Runway and cash', 'Cid', true, 'in_review', null],
    ['hiring_plan', 'Hiring plan', 'Fay', true, 'withheld', 'Two offers are open.']]);
  assert.deepEqual(p.questions.map((q: any) => q.text), ['Should we open the pilot?', 'Which two hires matter most?']);
  assert.deepEqual([p.id, n(db, 'logs')], [undefined, 1]);
  const all = (await list(env)).body;
  assert.deepEqual(all.packs.map((x: any) => [x.event_id, x.revision, x.id]), [[MEETING, 1, undefined]]);
  assert.deepEqual(all.owners, [{ user_id: COFOUNDER, name: 'Cid' }, { user_id: FOUNDER, name: 'Fay' }]);
});

day('the founder and co-founder edit; an admin and a support session only read; nobody else learns it exists', async () => {
  const { db, env } = await world([]);
  assert.equal((await put(env, BODY, COFOUNDER)).status, 200);
  for (const who of [ADVISOR, STRANGER, INVESTOR]) {
    for (const r of [await list(env, who), await get(env, who), await put(env, BODY, who)]) assert.deepEqual([r.status, r.body.error], [404, 'project_not_found']);
  }
  const seen = await get(env, ADMIN);
  assert.deepEqual([seen.status, seen.body.viewer.can_edit], [200, false]);
  assert.deepEqual([(await put(env, { ...BODY, expected_revision: 1 }, ADMIN)).body.error, n(db, 'packs')], ['team_only', 1]);
  const support = await put(env, { ...BODY, expected_revision: 1 }, FOUNDER, MEETING, { impersonated_by: ADMIN });
  assert.deepEqual([support.status, support.body.error], [403, 'team_only']);
  assert.equal((await get(env, null)).status, 401);
  db.prepare("UPDATE projects SET deleted_at = '2026-12-01' WHERE id = ?").run(PROJECT);
  assert.equal((await get(env)).status, 404);
});

day('only this venture\'s open board meetings take a pack', async () => {
  const { db, env } = await world([]);
  for (const [event, status, code] of [[OTHER_MEETING, 404, 'meeting_not_found'], [73, 404, 'meeting_not_found'], ['x', 404, 'meeting_not_found'], [72, 409, 'meeting_held']] as const) {
    const r = await put(env, BODY, FOUNDER, event);
    assert.deepEqual([r.status, r.body.error], [status, code]);
  }
  await put(env);
  db.prepare("UPDATE compliance_events SET completion_status = 'completed' WHERE id = ?").run(MEETING);
  assert.equal((await put(env, { ...BODY, expected_revision: 1 })).body.error, 'meeting_held');
  assert.equal((await get(env)).status, 200, 'a held meeting keeps its pack');
  assert.equal((await list(env)).body.next_meeting, null);
  for (const on of ['2026-12-30', 'soon']) assert.equal((await get(env, FOUNDER, on)).body.error, 'pack_not_found');
});

day('a pack that does not hold together is refused and nothing is written', async () => {
  const { db, env } = await world([]);
  const s = (o: object) => ({ sections: [{ ...BODY.sections[0], ...o }] });
  for (const [change, code] of [
    [{ expected_revision: undefined }, 'expected_revision_required'], [{ expected_revision: -1 }, 'expected_revision_required'],
    [{ period_start: '2026-12-01' }, 'period_invalid'], [{ as_of: '2026-02-30' }, 'period_invalid'], [{ as_of: '2026-12-30' }, 'period_after_meeting'],
    [{ currency: 'usd' }, 'currency_invalid'], [{ sections: undefined }, 'agenda_required'], [{ questions: undefined }, 'agenda_required'],
    [{ sections: Array.from({ length: 31 }, () => section('custom', 'More')) }, 'too_many_sections'],
    [{ questions: Array.from({ length: 31 }, () => ({ text: 'Why?' })) }, 'too_many_questions'],
    [s({ kind: 'gossip' }), 'section_kind_invalid'], [{ sections: [BODY.sections[0], BODY.sections[0]] }, 'section_kind_twice'],
    [s({ title: ' ' }), 'section_title_invalid'], [s({ title: 'x'.repeat(121) }), 'section_title_invalid'],
    [s({ owner_user_id: ADVISOR }), 'section_owner_invalid'], [s({ owner_user_id: STRANGER }), 'section_owner_invalid'], [s({ owner_user_id: undefined }), 'section_owner_invalid'],
    [s({ state: 'approved' }), 'verdict_needs_reviewer'], [s({ state: 'done' }), 'section_state_invalid'],
    [s({ state: 'withheld' }), 'withheld_reason_required'], [{ questions: [{ text: '' }] }, 'question_invalid'],
  ] as const) {
    const r = await put(env, { ...BODY, ...change });
    assert.deepEqual([r.status, r.body.error], [400, code]);
    assert.match(r.body.message, /^[A-Z].*\.$/);
  }
  assert.deepEqual([n(db, 'packs'), n(db, 'sections'), n(db, 'logs')], [0, 0, 0]);
  assert.equal((await put(env, { ...BODY, sections: [section('custom', 'One'), section('custom', 'Two')] })).status, 200, 'custom sections repeat');
});

day('a section and a question keep their ids when they move; one that is not this pack\'s gets a new id', async () => {
  const { env } = await world([]);
  const [a, b, c] = (await put(env)).body.pack.sections, q = (await get(env)).body.pack.questions;
  const r = await put(env, { ...BODY, expected_revision: 1,
    sections: [{ ...b, kind: 'ceo_summary' }, { ...a, kind: 'runway_cash', state: 'draft', withheld_reason: 'ignored' }, { ...section('goals', 'Goals'), uid: 'theirs' }], questions: [q[1], q[0]] });
  assert.equal(r.status, 200, r.text);
  const p = r.body.pack;
  assert.deepEqual([p.revision, p.sections.slice(0, 2).map((x: any) => [x.uid, x.kind, x.withheld_reason]), p.questions], [2, [[b.uid, 'ceo_summary', null], [a.uid, 'runway_cash', null]], [q[1], q[0]]]);
  assert.ok(![c.uid, 'theirs'].includes(p.sections[2].uid));
  assert.equal((await put(env, { ...BODY, expected_revision: 2, sections: [a, { ...b, uid: a.uid }] })).body.error, 'item_twice');
});

day('someone who left keeps the section they own, marked, and is given no other', async () => {
  const { db, env } = await world([]);
  const s = (await put(env)).body.pack.sections;
  db.prepare("DELETE FROM project_members WHERE user_id = ?").run(COFOUNDER);
  assert.deepEqual((await get(env)).body.pack.sections.map((x: any) => x.owner_on_team), [true, false, true]);
  assert.equal((await put(env, { ...BODY, expected_revision: 1, sections: s })).status, 200);
  assert.equal((await put(env, { ...BODY, expected_revision: 2, sections: [{ ...s[0], owner_user_id: COFOUNDER }] })).body.error, 'section_owner_invalid');
});

day('two saves from one read: one is kept whole, the other writes nothing', async () => {
  const { db, env } = await world([]);
  for (const expected_revision of [0, 1]) {
    const both = await Promise.all(['A', 'B'].map((t) => put(env, { ...BODY, expected_revision, sections: [section('custom', t)], questions: [{ text: t }] })));
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
    assert.equal(both.find((r) => r.status === 409)!.body.error, 'pack_changed');
    const p = (await get(env)).body.pack;
    assert.deepEqual([p.revision, p.sections.length, p.sections[0].title], [expected_revision + 1, 1, p.questions[0].text]);
    assert.deepEqual([n(db, 'packs'), n(db, 'sections'), n(db, 'questions'), n(db, 'logs')], [1, 1, 1, expected_revision + 1]);
  }
  assert.equal((await put(env, { ...BODY, expected_revision: 9 })).status, 409);
});

day('a meeting held or moved while the pack is being saved takes no pack', async () => {
  for (const change of ["completion_status = 'completed'", "due_date = '2027-01-20'"]) {
    for (const expected_revision of [0, 1]) {
      const { db, env } = await world([]);
      if (expected_revision) await put(env);
      const real = env.DB;
      const DB = new Proxy(real, { get: (t: any, k) => k === 'batch' ? async (x: any) => { db.exec(`UPDATE compliance_events SET ${change} WHERE id = ${MEETING}`); return t.batch(x); } : typeof t[k] === 'function' ? t[k].bind(t) : t[k] });
      assert.equal((await put({ ...env, DB }, { ...BODY, expected_revision, questions: [] })).body.error, 'pack_changed');
      assert.deepEqual([n(db, 'packs'), n(db, 'questions')], expected_revision ? [1, 2] : [0, 0]);
    }
  }
});

day('the runway section reads the revision chosen for this meeting and says when it does not fit', async () => {
  const { db, env } = await world();
  const runway = async () => (await get(env)).body.pack.inputs.runway;
  await put(env);
  assert.deepEqual(await runway(), { state: 'not_recorded' });
  const r = await saveRevision(env, FAY, { entity: INC }, TODAY) as any;
  const uid = r.uid ?? r.revision?.uid ?? (db.prepare('SELECT uid FROM runway_revisions').get() as any).uid;
  await choosePack(env, FAY, MEETING, { revision_uid: uid, expected_seq: 0 }, TODAY);
  assert.deepEqual(await runway(), { state: 'current', revision: 1, revision_uid: uid, as_of: '2026-11-30', currency: 'USD', same_currency: true });
  await put(env, { ...BODY, expected_revision: 1, as_of: '2026-12-15', currency: 'EUR' });
  assert.deepEqual([(await runway()).state, (await runway()).same_currency], ['stale', false]);
  await put(env, { ...BODY, expected_revision: 2, as_of: '2026-10-31' });
  assert.equal((await runway()).state, 'after_period');
  db.exec("DROP TRIGGER trg_runway_revision_immutable; UPDATE runway_revisions SET fingerprint = '" + '0'.repeat(64) + "'");
  assert.deepEqual(await runway(), { state: 'unreadable' });
});

day('the MRR definition and the resolutions are read, and a failed read is never an empty one', async () => {
  const { db, env } = await world([]);
  const inputs = async () => (await get(env)).body.pack.inputs;
  await put(env);
  assert.deepEqual([(await inputs()).mrr_definition, (await inputs()).resolutions], [{ state: 'not_recorded' }, { state: 'read', items: [] }]);
  db.prepare("INSERT INTO metric_definitions (project_id, metric_key, definition, source_kind, created_at) VALUES (?, ?, ?, 'manual', '2026-07-01 00:00:00')").run(PROJECT, 'mrr', 'Active subscriptions.');
  db.prepare("INSERT INTO metric_definitions (project_id, metric_key, definition) VALUES (?, 'mrr', 'Theirs.')").run(OTHER);
  db.exec('PRAGMA foreign_keys = OFF');
  const res = db.prepare("INSERT INTO board_resolutions (uid, event_id, occurrence_uid, held_on, text, passed_on, recorded_by) VALUES (?, ?, 'occ', ?, ?, ?, 1)");
  res.run('r1', MEETING, ON, 'Approve the budget.', ON); res.run('r2', MEETING, '2026-06-29', 'An earlier meeting.', '2026-06-29'); res.run('r3', OTHER_MEETING, ON, 'Theirs.', ON);
  const got = await inputs();
  assert.deepEqual(got.mrr_definition, { state: 'recorded', definition: 'Active subscriptions.', source_kind: 'manual', dated: '2026-07-01 00:00:00' });
  assert.deepEqual(got.resolutions, { state: 'read', items: [{ uid: 'r1', text: 'Approve the budget.', passed_on: ON }] });
  db.exec('ALTER TABLE metric_definitions RENAME TO gone_a; ALTER TABLE board_resolutions RENAME TO gone_b');
  assert.deepEqual([(await inputs()).mrr_definition, (await inputs()).resolutions], [{ state: 'unreadable' }, { state: 'unreadable' }]);
  db.exec('ALTER TABLE board_packs RENAME TO gone_c');
  const r = await get(env);
  assert.deepEqual([r.status, r.body.error, /no such table/.test(r.text)], [503, 'board_pack_unreadable', false]);
});
