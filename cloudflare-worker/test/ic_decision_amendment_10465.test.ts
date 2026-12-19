/**
 * D10465 (#10465) — a recorded committee decision is never overwritten.
 *
 * `PUT /api/ic/:uid` used to change `decision` and `outcome` in place and keep
 * the first `decided_at`, so a reversal read as if it had always been the
 * decision. A different decision on a decided record is now an amendment: it
 * needs a reason, closes the current version with its date, outcome, ballots
 * and meeting, and opens a new version awaiting review with its own date, no
 * outcome and no ballots. Only the author or an Admin may amend.
 *
 * The schema is the real one (`_schema_once.mjs`), migration included. Every
 * name is invented; addresses are on synthetic.invalid.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/ic_decision_amendment_10465.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';

import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import ic, { IC_REFUSALS } from '../src/routes/ic.ts';
import { AMEND_REFUSALS } from '../../frontend/src/pages/icDecisionModel.js';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const AUTHOR = 81;
const COLLEAGUE = 82;
const ADMIN = 83;
const VOTER = 84;
const FIRM = 91;
const PROJECT = 92;
const DEAL = 93;
const DEC = 'dec-amend';
const MEETING = 'mtg-amend';

function coerce(a: any[]): any[] {
  return a.map((v) => (v === undefined ? null : v === true ? 1 : v === false ? 0 : v));
}
/** D1 over node:sqlite; `batch` runs its statements in one transaction, as D1 does. */
function makeD1(db: InstanceType<typeof DatabaseSync>) {
  return {
    prepare(sql: string) {
      let b: any[] = [];
      const api: any = {
        bind: (...x: any[]) => { b = coerce(x); return api; },
        async first() { return db.prepare(sql).get(...b) ?? null; },
        async all() { return { results: db.prepare(sql).all(...b) }; },
        runSync() {
          const r = db.prepare(sql).run(...b);
          return { meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) } };
        },
        async run() { return api.runSync(); },
      };
      return api;
    },
    async exec(sql: string) { db.exec(sql); return { count: 0, duration: 0 }; },
    async batch(stmts: any[]) {
      db.exec('BEGIN');
      try { const out = stmts.map((s) => s.runSync()); db.exec('COMMIT'); return out; }
      catch (e) { db.exec('ROLLBACK'); throw e; }
    },
  };
}

function world() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  const u = db.prepare('INSERT INTO users (id, role, name, email) VALUES (?, ?, ?, ?)');
  u.run(AUTHOR, 'investor', 'Ann Author', 'ann@synthetic.invalid');
  u.run(COLLEAGUE, 'investor', 'Col League', 'col@synthetic.invalid');
  u.run(ADMIN, 'admin', 'Ada Admin', 'ada@synthetic.invalid');
  u.run(VOTER, 'investor', 'Vic Voter', 'vic@synthetic.invalid');
  const link = db.prepare('INSERT INTO user_company_links (uid, company_id, user_id) VALUES (?, ?, ?)');
  for (const id of [AUTHOR, COLLEAGUE, VOTER]) link.run(`ucl-${id}`, FIRM, id);
  db.prepare('INSERT INTO projects (id, uid, name) VALUES (?, ?, ?)').run(PROJECT, 'p-amend', 'Synthetic Robotics');
  db.prepare('INSERT INTO deals (id, uid, project_id) VALUES (?, ?, ?)').run(DEAL, 'deal-amend', PROJECT);
  db.prepare(
    `INSERT INTO ic_meetings (uid, title, start_at, deal_id, organizer_user_id)
     VALUES (?, 'Synthetic IC', '2026-11-10T14:00:00Z', ?, ?)`,
  ).run(MEETING, DEAL, AUTHOR);
  db.prepare(
    `INSERT INTO ic_decisions (uid, project_id, deal_id, title, status, created_by, company_id, created_at, updated_at)
     VALUES (?, ?, ?, 'Synthetic Robotics · Seed', 'voting', ?, ?, '2026-11-05T09:00:00Z', '2026-11-05T09:00:00Z')`,
  ).run(DEC, PROJECT, DEAL, AUTHOR, FIRM);

  const env: any = { JWT_SECRET, ENVIRONMENT: 'development', DB: makeD1(db) };
  async function call(user: number, method: string, path: string, body?: unknown) {
    const tok = await new SignJWT({ user_id: user, role: user === ADMIN ? 'admin' : 'investor' })
      .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
      .sign(new TextEncoder().encode(JWT_SECRET));
    const res = await ic.request(path, {
      method,
      headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }, env);
    return { status: res.status, body: await res.json() as any };
  }
  const vote = (user: number, choice: string) => call(user, 'POST', `/${DEC}/vote`, { vote: choice, rationale: `${choice} because synthetic` });
  const put = (user: number, body: unknown) => call(user, 'PUT', `/${DEC}`, body);
  const state = () => ({
    decision: { ...(db.prepare('SELECT * FROM ic_decisions WHERE uid = ?').get(DEC) as any) },
    votes: db.prepare('SELECT * FROM ic_votes ORDER BY id').all().map((r) => ({ ...r })),
    versions: db.prepare('SELECT * FROM ic_decision_versions ORDER BY version').all().map((r) => ({ ...r })),
    journal: db.prepare('SELECT * FROM decision_journal_entries ORDER BY id').all().map((r) => ({ ...r })),
  });
  return { db, call, vote, put, state };
}

/** A decision recorded Invest with two ballots, a recusal and an outcome. */
async function recorded() {
  const w = world();
  assert.equal((await w.vote(AUTHOR, 'yes')).status, 200);
  assert.equal((await w.vote(COLLEAGUE, 'abstain')).status, 200);
  assert.equal((await w.vote(VOTER, 'recused')).status, 200);
  const rec = await w.put(AUTHOR, { decision: 'invest' });
  assert.equal(rec.status, 200, JSON.stringify(rec.body));
  assert.equal((await w.put(AUTHOR, { outcome: 'open' })).status, 200);
  // A known decided date, so the closed version can be held to it.
  w.db.prepare("UPDATE ic_decisions SET decided_at = '2026-11-14T10:00:00.000Z' WHERE uid = ?").run(DEC);
  return w;
}

test('an amendment without a reason is refused with its code and changes nothing', async () => {
  const w = await recorded();
  const before = w.state();
  for (const reason of [undefined, '', '   ']) {
    const r = await w.put(AUTHOR, { decision: 'defer', reason });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, 'amendment_reason_required');
    assert.equal(r.body.message, 'An amendment needs a reason. Nothing was changed.');
    assert.deepEqual(w.state(), before, 'the record, its ballots and its history are as they were');
  }
});

test('clearing a recorded decision is refused: an amendment names the new decision', async () => {
  const w = await recorded();
  const before = w.state();
  const r = await w.put(AUTHOR, { decision: null, reason: 'Synthetic reason' });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'amendment_decision_invalid');
  assert.deepEqual(w.state(), before);
});

test('a colleague who did not open the record may not amend it', async () => {
  const w = await recorded();
  const before = w.state();
  const r = await w.put(COLLEAGUE, { decision: 'pass', reason: 'Synthetic reason' });
  assert.equal(r.status, 403);
  assert.deepEqual(w.state(), before);
});

test('amending closes version 1 as it stood and opens version 2 awaiting review', async () => {
  const w = await recorded();
  const journalBefore = w.state().journal;
  const reason = 'The founder disclosed a synthetic dispute; we defer until counsel reports.';
  const r = await w.put(AUTHOR, { decision: 'defer', reason });
  assert.equal(r.status, 200, JSON.stringify(r.body));

  // The original is still readable: its date, decision, outcome, ballots and meeting.
  const rows = r.body.versions.rows;
  assert.equal(r.body.versions.available, true);
  assert.deepEqual(rows.map((v: any) => [v.version, v.status]), [[1, 'closed'], [2, 'current']]);
  const [v1, v2] = rows;
  assert.equal(v1.decision, 'invest');
  assert.equal(v1.outcome, 'open');
  assert.equal(v1.decided_at, '2026-11-14T10:00:00.000Z');
  assert.equal(v1.meeting?.uid, MEETING, 'the meeting it was taken in stays with it');
  assert.deepEqual(
    v1.ballots.map((b: any) => [b.user_id, b.user_name, b.vote, b.rationale]),
    [
      [AUTHOR, 'Ann Author', 'yes', 'yes because synthetic'],
      [COLLEAGUE, 'Col League', 'abstain', 'abstain because synthetic'],
      [VOTER, 'Vic Voter', 'recused', 'recused because synthetic'],
    ],
  );
  assert.deepEqual(v1.tally, { yes: 1, no: 0, abstain: 1, recused: 1 });
  assert.equal(v1.closed_by?.id, AUTHOR);
  assert.ok(v1.closed_at, 'when it closed is recorded');

  // The new version has its own date, no outcome and no ballots.
  assert.equal(v2.decision, 'defer');
  assert.equal(v2.outcome, null);
  assert.equal(v2.decided_at, null, 'not decided until it is recorded again');
  assert.ok(v2.opened_at && v2.opened_at !== v1.decided_at, 'version 2 is dated by its amendment');
  assert.deepEqual(v2.amended_by, { id: AUTHOR, name: 'Ann Author' }, 'who amended');
  assert.equal(v2.reason, reason, 'and why');
  assert.equal(r.body.status, 'voting');
  assert.equal(r.body.decision, 'defer');
  assert.equal(r.body.outcome, null);
  assert.deepEqual(r.body.votes, []);
  assert.deepEqual(r.body.tally, { yes: 0, no: 0, abstain: 0, recused: 0 });
  assert.equal(r.body.meeting.source, 'deal', 'version 2 stores its meeting when it is recorded');

  const after = w.state();
  assert.equal(after.votes.length, 0, 'the ballots stay with version 1, not the new version');
  assert.equal(after.decision.meeting_id, null);
  assert.deepEqual(after.journal, journalBefore, 'the decision-journal entries are left as written');

  // The detail read serves the same history.
  const detail = await w.call(COLLEAGUE, 'GET', `/${DEC}`);
  assert.deepEqual(detail.body.versions.rows.map((v: any) => v.version), [1, 2]);
  assert.equal(detail.body.versions.current_version, 2);
});

test('members vote on the new version, and an Admin may amend it once recorded', async () => {
  const w = await recorded();
  assert.equal((await w.put(AUTHOR, { decision: 'defer', reason: 'Synthetic first reason' })).status, 200);
  assert.equal((await w.vote(COLLEAGUE, 'no')).status, 200, 'voting is open on version 2');
  assert.equal((await w.vote(VOTER, 'yes')).status, 200, 'a recusal on version 1 does not carry over');
  const rec = await w.put(AUTHOR, { decision: 'defer' });
  assert.equal(rec.status, 200);
  assert.equal(rec.body.status, 'decided');
  assert.ok(rec.body.decided_at, 'version 2 gets its own decided date');

  const r = await w.put(ADMIN, { decision: 'pass', reason: 'Synthetic second reason' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const rows = r.body.versions.rows;
  assert.deepEqual(rows.map((v: any) => [v.version, v.status, v.decision]), [[1, 'closed', 'invest'], [2, 'closed', 'defer'], [3, 'current', 'pass']]);
  assert.equal(rows[0].ballots.length, 3, 'version 1 keeps its own ballots');
  assert.deepEqual(rows[1].ballots.map((b: any) => [b.user_id, b.vote]), [[COLLEAGUE, 'no'], [VOTER, 'yes']]);
  assert.equal(rows[1].decided_at, rec.body.decided_at);
  assert.deepEqual(rows[2].amended_by, { id: ADMIN, name: 'Ada Admin' });
  assert.equal(rows[2].reason, 'Synthetic second reason');
});

test('a decision never amended has one version and no rows; the same decision again is not an amendment', async () => {
  const w = await recorded();
  const r = await w.put(AUTHOR, { decision: 'invest' });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.versions, { available: true, current_version: 1, rows: [] });
  assert.equal(w.state().votes.length, 3, 'nothing was closed');
  // Editing the memo of an undecided record is unchanged: in place, no version.
  const open = await recorded();
  assert.equal((await open.put(AUTHOR, { decision: 'pass', reason: 'Synthetic' })).status, 200);
  const memo = await open.put(AUTHOR, { memo: 'Edited in place' });
  assert.equal(memo.status, 200);
  assert.equal(memo.body.memo, 'Edited in place');
  assert.equal(memo.body.versions.rows.length, 2, 'no version for a memo edit');
  assert.equal(memo.body.meeting.source, 'deal', 'an edit stores no meeting: only recording does');
  assert.equal(open.state().decision.meeting_id, null);
});

test('the schema allows one current version per decision', () => {
  const w = world();
  const id = (w.db.prepare('SELECT id FROM ic_decisions WHERE uid = ?').get(DEC) as any).id;
  const ins = w.db.prepare(
    "INSERT INTO ic_decision_versions (uid, ic_decision_id, version, status, opened_at) VALUES (?, ?, ?, 'current', '2026-12-01')",
  );
  ins.run('v-a', id, 1);
  assert.throws(() => ins.run('v-b', id, 2), /UNIQUE/);
  assert.throws(() => w.db.prepare(
    "INSERT INTO ic_decision_versions (uid, ic_decision_id, version, status, opened_at) VALUES ('v-c', ?, 3, 'reopened', '2026-12-01')",
  ).run(id), /CHECK/);
});

test('the page keeps a sentence for every refusal code the Worker sends here', () => {
  assert.deepEqual(Object.keys(AMEND_REFUSALS).sort(), Object.keys(IC_REFUSALS).sort());
  for (const code of Object.keys(IC_REFUSALS)) assert.ok(String((AMEND_REFUSALS as any)[code]).trim(), code);
});
