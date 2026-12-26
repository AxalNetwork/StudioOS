/**
 * D10650 part 2 (#10650) — the diligence memo keeps each version a committee was given.
 *
 * Harness: the real router over SQLite built from the production baseline plus the migrations it reads, and a signed
 * JWT per caller. Every person and company here is made up.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/dd_memo_versions_10650.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { makeD1 } from './_d1_sqlite.mjs';
import { tableFromBaseline, stripForeignKeys } from './_baseline.mjs';
import dd from '../src/routes/dd.ts';
import { AUTH_ERROR_STATUSES } from '../src/util/authErrors.ts';
import { HANDOFF_SECONDS, dropUnsentVersion, freezeMemo } from '../src/services/ddMemo.ts';

const SECRET = 'd10650-unit-test-secret-0123456789-abcdef';
const ADMIN = 1, LEAD = 2, REVIEWER = 3, OTHER = 4, ADVISOR = 5, INVESTOR = 6;
const CASE = 'case-d10650';
const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const baseline = read('../sql/schema_baseline.sql').replace(/--[^\n]*/g, '');
const TABLES = ['users', 'user_sessions', 'projects', 'deals', 'user_company_links', 'ic_decisions', 'ic_votes',
  'dd_cases', 'dd_sections', 'dd_findings', 'dd_external_sources', 'dd_attachments', 'dd_reviewers', 'dd_reports',
  'dd_audit_log', 'dd_checklist_items', 'dd_requests', 'notifications_inbox'];

function world() {
  const { DB, db } = makeD1('');
  for (const t of TABLES) db.exec(stripForeignKeys(tableFromBaseline(baseline, t)));
  db.exec(read('../sql/migrations/339_dd_section_signoff.sql'));
  db.exec(read('../sql/migrations/620_dd_case_lifecycle.sql'));
  db.exec(read('../sql/migrations/202612252015_10650_dd_memo_versions.sql'));
  db.exec(read('../sql/migrations/302_push_subscriptions.sql'));
  // D1249: the router also reads migration 623's template store.
  db.exec(read('../sql/migrations/623_dd_team_templates.sql'));
  const u = db.prepare('INSERT INTO users (id, email, name, role, is_active) VALUES (?, ?, ?, ?, 1)');
  for (const [id, role, name] of [[ADMIN, 'admin', 'Ada Admin'], [LEAD, 'partner', 'Lee Lead'], [REVIEWER, 'partner', 'Rae Reviewer'],
    [OTHER, 'partner', 'Otto Other'], [ADVISOR, 'advisor', 'Avi Advisor'], [INVESTOR, 'investor', 'Ivy Investor']] as const) {
    u.run(id, `synthetic${id}@example.test`, name, role);
  }
  db.exec(`INSERT INTO projects (id, name) VALUES (10, 'Company Alpha');`);
  db.prepare(`INSERT INTO dd_cases (uid, subject_type, subject_id, subject_label, owner_user_id, lead_user_id, status)
              VALUES (?, 'project', 10, 'Company Alpha', ?, ?, 'in_review')`).run(CASE, LEAD, LEAD);
  // Section 1 is blocking (Corporate & Legal); section 2 is not (Market & Traction).
  db.exec(`INSERT INTO dd_sections (case_id, section_key, title, weight, blocking) VALUES (1, 'corporate_legal', 'Corporate & Legal Structure', 1.5, 1);
           INSERT INTO dd_sections (case_id, section_key, title, weight, blocking) VALUES (1, 'market_traction', 'Market & Traction', 1, 0);`);
  db.prepare('INSERT INTO dd_reviewers (case_id, section_id, user_id) VALUES (1, 2, ?)').run(REVIEWER);
  const files = new Map<string, Uint8Array>();
  const env: any = {
    DB, JWT_SECRET: SECRET, ENVIRONMENT: 'development',
    FILES: { put: async (k: string, v: any) => { files.set(k, v); }, get: async (k: string) => files.get(k) ? { arrayBuffer: async () => files.get(k) } : null },
  };
  return { db, env };
}

const app = new Hono();
app.onError((err: any, c: any) => {
  const msg = String(err?.message || '');
  const status = (AUTH_ERROR_STATUSES as any)[msg] ?? (msg.startsWith('Forbidden') ? 403 : 500);
  if (status === 500) console.error('[test] unhandled:', err);
  return c.json({ detail: msg, code: msg }, status);
});
app.route('/api/dd', dd);

async function call(w: any, who: number, method: string, path: string, body?: unknown, jti?: string) {
  const role = w.db.prepare('SELECT role FROM users WHERE id = ?').get(who).role;
  const claims: any = { user_id: who, role };
  if (jti) claims.jti = jti;
  const token = await new SignJWT(claims).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
  const res = await app.request(`/api/dd${path}`, {
    method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, w.env, { waitUntil() {}, passThroughOnException() {} } as any);
  return { status: res.status, body: await res.json().catch(() => null) };
}

const MEMO = `/cases/${CASE}/memo`;
const save = (w: any, body: unknown, who = LEAD) => call(w, who, 'PUT', MEMO, body);
const load = async (w: any, who = LEAD) => (await call(w, who, 'GET', MEMO)).body;
const send = (w: any, who = LEAD) => call(w, who, 'POST', `/cases/${CASE}/ic`);
const version = (w: any, n: unknown, who = LEAD) => call(w, who, 'GET', `${MEMO}/versions/${n}`);
const count = (w: any, sql: string) => Number(w.db.prepare(sql).get().n);
const decided = (w: any) => w.db.exec(`UPDATE dd_cases SET decision = 'proceed', status = 'completed' WHERE id = 1`);
const FULL = {
  summary: 'First summary.', verified: 'The cap table.', on_trust: 'The pipeline.', conditions: 'Close the flag.',
  assumptions: [{ text: 'Churn stays under two percent.', material: true }, { text: 'Hiring holds.' }],
  missing_answers: [{ text: 'Is the lease signed?', owner_user_id: REVIEWER }],
};
const withMemo = async () => { const w = world(); decided(w); assert.equal((await save(w, FULL)).status, 200); return w; };

test('the lists save, read back in order and are ciphertext at rest', async () => {
  const w = await withMemo();
  const got = await load(w, ADMIN);
  assert.deepEqual(got.memo.assumptions.map((a: any) => [a.text, a.material]), [['Churn stays under two percent.', true], ['Hiring holds.', false]]);
  assert.deepEqual(got.memo.missing_answers.map((m: any) => [m.text, m.owner_user_id, m.owner_name]), [['Is the lease signed?', REVIEWER, 'Rae Reviewer']]);
  assert.deepEqual([got.versions, got.committee], [[], { sent: false, version: null }]);
  for (const r of w.db.prepare('SELECT body_enc FROM dd_memo_items').all() as any[]) assert.match(r.body_enc, /^v1\./);
  const log = w.db.prepare(`SELECT COUNT(*) AS n FROM dd_audit_log WHERE action = 'memo_saved'`).get() as any;
  assert.equal(log.n, 1);
});

test('a list left out stays; an empty one clears; an item keeps its id through an edit', async () => {
  const w = await withMemo();
  const first = (await load(w)).memo;
  await save(w, { summary: 'Second.' });
  const second = (await load(w)).memo;
  assert.deepEqual([second.summary, second.assumptions, second.missing_answers], ['Second.', first.assumptions, first.missing_answers]);
  await save(w, { assumptions: [{ uid: first.assumptions[1].uid, text: 'Hiring slows.' }, { uid: 'not-mine', text: 'New.' }], missing_answers: [] });
  const third = (await load(w)).memo;
  assert.equal(third.assumptions[0].uid, first.assumptions[1].uid);
  assert.notEqual(third.assumptions[1].uid, 'not-mine');
  assert.deepEqual([third.assumptions.length, third.missing_answers], [2, []]);
});

test('a bad list is refused and nothing is written', async () => {
  const w = await withMemo();
  const before = await load(w);
  const kept = before.memo.assumptions[0].uid;
  for (const [body, code] of [
    [{ assumptions: 'x' }, 'memo_list_invalid'],
    [{ assumptions: Array.from({ length: 51 }, () => ({ text: 'a' })) }, 'memo_list_too_long'],
    [{ assumptions: [{ text: '  ' }] }, 'memo_item_empty'],
    [{ assumptions: [{ text: 'a'.repeat(2001) }] }, 'memo_item_too_long'],
    [{ assumptions: [{ uid: kept, text: 'a' }, { uid: kept, text: 'b' }] }, 'memo_item_twice'],
    [{ missing_answers: [{ text: 'Who?' }] }, 'memo_owner_required'],
    [{ missing_answers: [{ text: 'Who?', owner_user_id: OTHER }] }, 'memo_owner_not_on_case'],
  ] as const) {
    const r = await save(w, body);
    assert.deepEqual([r.status, r.body.code], [400, code]);
  }
  assert.deepEqual(await load(w), before);
});

test('someone who left the case keeps the answer they owe, and is given no new one', async () => {
  const w = await withMemo();
  const owed = (await load(w)).memo.missing_answers[0];
  w.db.exec('DELETE FROM dd_reviewers');
  assert.equal((await save(w, { missing_answers: [{ uid: owed.uid, text: 'Still open?', owner_user_id: REVIEWER }] })).status, 200);
  assert.equal((await save(w, { missing_answers: [{ text: 'Another?', owner_user_id: REVIEWER }] })).body.code, 'memo_owner_not_on_case');
});

test('a save made from an older read is refused whole', async () => {
  const w = await withMemo();
  const read = (await load(w)).memo.revision;
  assert.equal((await save(w, { summary: 'Mine.', revision: read })).status, 200);
  const late = await save(w, { summary: 'Theirs.', assumptions: [{ text: 'Late.' }], revision: read });
  assert.deepEqual([late.status, late.body.code], [409, 'memo_changed']);
  const now = (await load(w)).memo;
  assert.deepEqual([now.summary, now.assumptions.length], ['Mine.', 2]);
});

test('sending to committee keeps the memo as it was sent; later saves leave it alone', async () => {
  const w = await withMemo();
  const items = (await load(w)).memo.assumptions;
  const sent = await send(w);
  assert.deepEqual([sent.status, sent.body.memo_version], [201, 1]);
  const row = w.db.prepare('SELECT v.*, d.dd_case_id FROM dd_memo_versions v JOIN ic_decisions d ON d.id = v.ic_decision_id').get() as any;
  assert.equal(row.dd_case_id, 1);
  const live = w.db.prepare('SELECT * FROM dd_case_memos').get() as any;
  assert.notEqual(row.summary_enc, live.summary_enc);
  assert.equal((await save(w, { summary: 'Rewritten.', assumptions: [], missing_answers: [] })).status, 200);
  const v = (await version(w, 1)).body.version;
  assert.deepEqual([v.summary, v.verified, v.on_trust, v.conditions, v.frozen_by_name, v.unreadable],
    ['First summary.', 'The cap table.', 'The pipeline.', 'Close the flag.', 'Lee Lead', []]);
  assert.deepEqual(v.assumptions, items);
  assert.equal(v.missing_answers[0].owner_user_id, REVIEWER);
  const got = await load(w);
  assert.deepEqual([got.memo.summary, got.committee, got.versions.length], ['Rewritten.', { sent: true, version: 1 }, 1]);
});

test('a version has the memo\'s readers, and one that does not exist is not found', async () => {
  const w = await withMemo();
  await send(w);
  assert.equal((await version(w, 1, ADMIN)).status, 200);
  assert.equal((await version(w, 1, REVIEWER)).status, 403);
  for (const n of [0, 2, 'x', '1.5']) assert.equal((await version(w, n)).body.code, 'memo_version_not_found');
});

test('a case with no memo goes to committee with no version, and says so', async () => {
  const w = world(); decided(w);
  const sent = await send(w);
  assert.deepEqual([sent.status, sent.body.memo_version, count(w, 'SELECT COUNT(*) AS n FROM dd_memo_versions')], [201, null, 0]);
  // A memo written after the case went, or a case that went before versions were kept.
  await save(w, { summary: 'Late.' });
  const got = await load(w);
  assert.deepEqual([got.committee, got.versions], [{ sent: true, version: null }, []]);
});

test('an unreadable part stops the hand-off and is named as unreadable', async () => {
  const w = await withMemo();
  w.db.exec(`UPDATE dd_case_memos SET verified_enc = 'v1.AAAA'`);
  const r = await send(w);
  assert.deepEqual([r.status, r.body.code, count(w, 'SELECT COUNT(*) AS n FROM ic_decisions')], [503, 'memo_unreadable', 0]);
  assert.deepEqual((await load(w)).memo.unreadable, ['verified']);
  await save(w, FULL);
  w.db.exec(`UPDATE dd_memo_items SET body_enc = 'v1.AAAA' WHERE position = 0 AND kind = 'assumption'`);
  assert.equal((await send(w)).body.code, 'memo_unreadable');
  assert.deepEqual((await load(w)).memo.assumptions.map((a: any) => [a.text, a.unreadable]), [[null, true], ['Hiring holds.', undefined]]);
  assert.equal(count(w, 'SELECT COUNT(*) AS n FROM dd_memo_versions'), 0);
});

test('an unreadable part of a version is named, never shown as empty', async () => {
  const w = await withMemo();
  await send(w);
  w.db.exec(`UPDATE dd_memo_versions SET on_trust_enc = 'v1.AAAA'`);
  const v = (await version(w, 1)).body.version;
  assert.deepEqual([v.on_trust, v.unreadable, v.summary], [null, ['on_trust'], 'First summary.']);
});

test('a memo saved with nothing in it makes no version', async () => {
  const w = world(); decided(w);
  await save(w, { summary: ' ' });
  assert.equal((await send(w)).body.memo_version, null);
  assert.equal(count(w, 'SELECT COUNT(*) AS n FROM dd_memo_versions'), 0);
});

test('two hand-offs at once make one record and one version', async () => {
  const w = await withMemo();
  const both = await Promise.all([send(w), send(w)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409]);
  assert.deepEqual([count(w, 'SELECT COUNT(*) AS n FROM ic_decisions'), count(w, 'SELECT COUNT(*) AS n FROM dd_memo_versions'),
    count(w, 'SELECT COUNT(*) AS n FROM dd_memo_items WHERE version_id IS NOT NULL')], [1, 1, 3]);
});

test('a memo saved while the case is being sent refuses the hand-off', async () => {
  const w = await withMemo();
  const real = w.env.DB.batch.bind(w.env.DB);
  const env = { ...w.env, DB: { prepare: w.env.DB.prepare.bind(w.env.DB), batch: async (s: any) => {
    w.db.exec(`UPDATE dd_case_memos SET save_uid = 'someone-else'`); return real(s); } } };
  const r = await freezeMemo(env as any, 1, LEAD) as any;
  assert.deepEqual([r.ok, r.code], [false, 'memo_changed']);
  assert.equal(count(w, 'SELECT COUNT(*) AS n FROM dd_memo_versions'), 0);
  assert.equal(count(w, 'SELECT COUNT(*) AS n FROM dd_memo_items WHERE version_id IS NOT NULL'), 0);
});

test('a hand-off that stopped before the record waits, then is replaced', async () => {
  const w = await withMemo();
  assert.equal((await freezeMemo(w.env, 1, LEAD) as any).ok, true);
  assert.deepEqual([(await version(w, 1)).status, (await load(w)).versions], [404, []]);
  assert.equal((await send(w)).body.code, 'already_sending');
  w.db.prepare(`UPDATE dd_memo_versions SET frozen_at = datetime('now', ?)`).run(`-${HANDOFF_SECONDS + 1} seconds`);
  await save(w, { summary: 'Newer.' });
  assert.equal((await send(w)).body.memo_version, 1);
  assert.equal((await version(w, 1)).body.version.summary, 'Newer.');
  assert.equal(count(w, 'SELECT COUNT(*) AS n FROM dd_memo_items WHERE version_id IS NOT NULL'), 3);
});

test('a memo emptied after a hand-off stopped: the committee is not said to have the abandoned version', async () => {
  const w = await withMemo();
  const empty = { summary: '', verified: '', on_trust: '', conditions: '', assumptions: [], missing_answers: [] };
  await freezeMemo(w.env, 1, LEAD);
  await save(w, empty);
  assert.equal((await send(w)).body.code, 'already_sending');
  w.db.prepare(`UPDATE dd_memo_versions SET frozen_at = datetime('now', ?)`).run(`-${HANDOFF_SECONDS + 1} seconds`);
  const sent = await send(w);
  assert.deepEqual([sent.status, sent.body.memo_version], [201, null]);
  const got = await load(w);
  assert.deepEqual([got.committee, got.versions], [{ sent: true, version: null }, []]);
  assert.equal(count(w, 'SELECT COUNT(*) AS n FROM dd_memo_versions'), 0);
});

test('a record made after the hand-off was given up on does not take its version', async () => {
  const w = await withMemo();
  await freezeMemo(w.env, 1, LEAD);
  w.db.prepare(`UPDATE dd_memo_versions SET frozen_at = datetime('now', ?)`).run(`-${HANDOFF_SECONDS + 1} seconds`);
  // As IC's own page writes it.
  w.db.prepare(`INSERT INTO ic_decisions (uid, dd_case_id, title, status, created_by, created_at) VALUES ('ic-own', 1, 'T', 'draft', ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`).run(LEAD);
  assert.deepEqual((await load(w)).committee, { sent: true, version: null });
  assert.equal((await version(w, 1)).status, 404);
});

test('a hand-off that stopped after the record is finished by the next read, or the next send', async () => {
  for (const finish of [load, send]) {
    const w = await withMemo();
    await freezeMemo(w.env, 1, LEAD);
    w.db.exec(`INSERT INTO ic_decisions (uid, dd_case_id, title, status, created_by) VALUES ('ic-one', 1, 'T', 'draft', ${LEAD})`);
    await finish(w);
    const row = w.db.prepare('SELECT sent_at, ic_decision_id FROM dd_memo_versions').get() as any;
    assert.ok(row.sent_at); assert.ok(row.ic_decision_id);
    assert.equal((await load(w)).committee.version, 1);
  }
});

test('a later hand-off never removes the version a record was made from', async () => {
  const w = await withMemo();
  await freezeMemo(w.env, 1, LEAD);
  w.db.exec(`INSERT INTO ic_decisions (uid, dd_case_id, title, status, created_by) VALUES ('ic-one', 1, 'T', 'draft', ${LEAD})`);
  w.db.exec(`UPDATE dd_memo_versions SET frozen_at = datetime('now', '-1 hour'); UPDATE ic_decisions SET created_at = datetime('now', '-1 hour')`);
  // It read the case before the record was made, and arrives here after it.
  assert.equal((await freezeMemo(w.env, 1, LEAD) as any).code, 'already_sent');
  assert.equal((await load(w)).committee.version, 1);
});

test('a refused committee record leaves no version; a sent one is never dropped', async () => {
  const w = await withMemo();
  w.db.exec('DELETE FROM projects');
  assert.equal((await send(w)).status, 404);
  assert.equal(count(w, 'SELECT COUNT(*) AS n FROM dd_memo_versions'), 0);
  assert.equal(count(w, 'SELECT COUNT(*) AS n FROM dd_memo_items'), 3);
  w.db.exec(`INSERT INTO projects (id, name) VALUES (10, 'Company Alpha')`);
  assert.equal((await send(w)).status, 201);
  await dropUnsentVersion(w.env, (w.db.prepare('SELECT uid FROM dd_memo_versions').get() as any).uid);
  assert.equal(count(w, 'SELECT COUNT(*) AS n FROM dd_memo_items WHERE version_id IS NOT NULL'), 3);
});
