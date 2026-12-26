/**
 * D6143 (#6143) — an IC decision's voting roster, and the condition owner.
 *
 * `ic_decision_voters` (migration 202611180056_6143) holds who may vote on a
 * decision. The author picks the voters, from the firm's Investor licence
 * holders (owner answer Q4 A, D6153-p2). This file proves the issue's
 * acceptance:
 *
 *   · scope: another firm cannot read or edit a roster, or be put on one;
 *   · arithmetic: a recusal leaves the denominator, an abstention stays in it;
 *   · legacy decisions: no roster reads eligible null with a reason, never 0,
 *     and anyone who may see the decision still votes;
 *   · owners: a condition's owner round-trips;
 *   · enforcement: where a roster exists, a member off it is refused a vote.
 *
 * The schema is the real one: the baseline plus every migration, this one
 * included (`_schema_once.mjs`). The D1 stub's batch runs its statements in
 * one SQLite transaction, as D1 does. Every name below is invented; addresses
 * are on synthetic.invalid.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';

import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import ic, { rosterSummary } from '../src/routes/ic.ts';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';

const AUTHOR = 10;
const COLLEAGUE = 11;
const ADMIN = 12;
const PARTNER = 13;   // in the firm, holds the Partner licence only
const MEMBER_C = 14;
const MEMBER_D = 15;
const MEMBER_E = 16;
const OUTSIDER = 30;  // an investor at another firm
const FIRM = 21;
const OTHER_FIRM = 22;
const DEC = 'dec-6143-a';
const LEGACY = 'dec-6143-legacy';
const NO_FIRM = 'dec-6143-nofirm';

function coerce(a: any[]): any[] {
  return a.map((v) => (v === undefined ? null : v === true ? 1 : v === false ? 0 : v));
}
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
    // As D1: the statements run in order inside one transaction, all or none.
    async batch(stmts: any[]) {
      db.exec('BEGIN');
      try {
        const out = stmts.map((s) => s.runSync());
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
  };
}

function freshDb() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  const u = db.prepare('INSERT INTO users (id, role, name, email) VALUES (?, ?, ?, ?)');
  u.run(AUTHOR, 'investor', 'Ann Author', 'ann@synthetic.invalid');
  u.run(COLLEAGUE, 'investor', 'Col Colleague', 'col@synthetic.invalid');
  u.run(ADMIN, 'admin', 'Ada Admin', 'ada@synthetic.invalid');
  u.run(PARTNER, 'partner', 'Pat Partner', 'pat@synthetic.invalid');
  u.run(MEMBER_C, 'investor', 'Cy Member', 'cy@synthetic.invalid');
  u.run(MEMBER_D, 'investor', 'Di Member', 'di@synthetic.invalid');
  u.run(MEMBER_E, 'investor', 'Ed Member', 'ed@synthetic.invalid');
  u.run(OUTSIDER, 'investor', 'Oz Outsider', 'oz@synthetic.invalid');
  const link = db.prepare('INSERT INTO user_company_links (uid, company_id, user_id) VALUES (?, ?, ?)');
  for (const id of [AUTHOR, COLLEAGUE, PARTNER, MEMBER_C, MEMBER_D, MEMBER_E]) link.run(`ucl-${id}`, FIRM, id);
  link.run(`ucl-${OUTSIDER}`, OTHER_FIRM, OUTSIDER);
  const dec = db.prepare(
    `INSERT INTO ic_decisions (uid, title, status, created_by, company_id, created_at, updated_at)
     VALUES (?, ?, 'draft', ?, ?, ?, ?)`,
  );
  dec.run(LEGACY, 'Legacy decision', AUTHOR, FIRM, '2026-11-01T10:00:00Z', '2026-11-01T10:00:00Z');
  dec.run(DEC, 'Rostered decision', AUTHOR, FIRM, '2026-11-02T10:00:00Z', '2026-11-02T10:00:00Z');
  dec.run(NO_FIRM, 'No-firm decision', AUTHOR, null, '2026-10-01T10:00:00Z', '2026-10-01T10:00:00Z');
  return db;
}

async function token(userId: number, role: string): Promise<string> {
  return new SignJWT({ user_id: userId, role })
    .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(JWT_SECRET));
}
const env = (db: any): any => ({ JWT_SECRET, ENVIRONMENT: 'development', DB: makeD1(db) });

type Who = { user: number; role: string };
const author: Who = { user: AUTHOR, role: 'investor' };
const colleague: Who = { user: COLLEAGUE, role: 'investor' };
const admin: Who = { user: ADMIN, role: 'admin' };
const outsider: Who = { user: OUTSIDER, role: 'investor' };
const as = (id: number): Who => ({ user: id, role: 'investor' });

async function call(
  db: InstanceType<typeof DatabaseSync>, who: Who, path: string,
  init: { method?: string; body?: any; headers?: Record<string, string> } = {},
): Promise<{ status: number; body: any }> {
  const res = await ic.request(path, {
    method: init.method || 'GET',
    headers: {
      Authorization: `Bearer ${await token(who.user, who.role)}`,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  }, env(db));
  return { status: res.status, body: await res.json().catch(() => null) };
}
const vote = (db: any, who: Who, uid: string, v: string) =>
  call(db, who, `/${uid}/vote`, { method: 'POST', body: { vote: v, rationale: `Reason for ${v}` } });
const rosterRows = (db: any, uid: string) => db.prepare(
  `SELECT dv.user_id FROM ic_decision_voters dv JOIN ic_decisions d ON d.id = dv.ic_decision_id
    WHERE d.uid = ? ORDER BY dv.user_id`,
).all(uid).map((r: any) => Number(r.user_id));
const roomRow = (body: any, uid: string) => body?.decisions?.rows?.find((r: any) => r.uid === uid);

// ── Migration ──────────────────────────────────────────────────────────────

test('the migration creates ic_decision_voters with the pair unique and added_at defaulted', () => {
  const db = freshDb();
  const cols = Object.fromEntries((db.prepare('PRAGMA table_info(ic_decision_voters)').all() as any[])
    .map((c) => [c.name, { notnull: c.notnull, dflt: c.dflt_value }]));
  assert.deepEqual(Object.keys(cols).sort(), ['added_at', 'added_by', 'ic_decision_id', 'id', 'user_id']);
  assert.equal(cols.ic_decision_id.notnull, 1);
  assert.equal(cols.user_id.notnull, 1);
  assert.equal(cols.added_by.notnull, 1);
  assert.match(String(cols.added_at.dflt), /datetime\('now'\)/);
  const ins = db.prepare('INSERT INTO ic_decision_voters (ic_decision_id, user_id, added_by) VALUES (1, ?, ?)');
  ins.run(AUTHOR, AUTHOR);
  assert.throws(() => ins.run(AUTHOR, ADMIN), /UNIQUE/);
  // The condition owner the issue names came with D6156; nothing re-adds it.
  const condCols = (db.prepare('PRAGMA table_info(ic_conditions)').all() as any[]).map((c) => c.name);
  assert.ok(condCols.includes('owner_user_id') && condCols.includes('owner_label'));
});

// ── Legacy decisions ───────────────────────────────────────────────────────

test('a decision with no roster reads eligible null with a reason, never 0, from both reads', async () => {
  const db = freshDb();
  const detail = await call(db, author, `/${LEGACY}`);
  assert.equal(detail.status, 200);
  const r = detail.body.roster;
  assert.equal(r.available, false);
  for (const k of ['eligible', 'voted', 'recused', 'to_vote', 'counted', 'not_voted']) {
    assert.equal(r[k], null, `${k} must be null without a roster, not ${JSON.stringify(r[k])}`);
  }
  assert.match(String(r.reason), /No voting roster is set/);
  const room = await call(db, author, '/commit-room');
  assert.equal(room.status, 200);
  const row = roomRow(room.body, LEGACY);
  assert.ok(row, 'the legacy decision is in the commit room');
  assert.equal(row.roster.available, false);
  assert.equal(row.roster.eligible, null);
  assert.match(String(row.roster.reason), /No voting roster is set/);
});

test('legacy decisions keep working: with no roster, anyone who may see the decision votes', async () => {
  const db = freshDb();
  const v = await vote(db, colleague, LEGACY, 'yes');
  assert.equal(v.status, 200);
  assert.equal(v.body.tally.yes, 1);
});

// ── Arithmetic ─────────────────────────────────────────────────────────────

test('rosterSummary: a recusal leaves the denominator, an abstention stays in it', () => {
  const voters = [AUTHOR, COLLEAGUE, MEMBER_C, MEMBER_D].map((id) => ({ user_id: id, name: `N${id}`, added_by: AUTHOR, added_at: 't' }));
  const s = rosterSummary(voters, [
    { user_id: AUTHOR, vote: 'yes' },
    { user_id: COLLEAGUE, vote: 'abstain' },
    { user_id: MEMBER_C, vote: 'recused' },
  ]);
  assert.equal(s.eligible, 4);
  assert.equal(s.voted, 2, 'an abstention is a vote cast');
  assert.equal(s.recused, 1);
  assert.equal(s.to_vote, 1);
  assert.equal(s.counted, 3, 'the denominator is eligible less recused, abstention included');
  assert.deepEqual(s.not_voted, [{ user_id: MEMBER_D, name: `N${MEMBER_D}` }]);
  assert.equal(s.off_roster, 0);
});

test('a rostered decision returns eligible, voted, recused, to vote and the not-voted names from /:uid and /commit-room', async () => {
  const db = freshDb();
  const set = await call(db, author, `/${DEC}/roster`, {
    method: 'PUT', body: { user_ids: [AUTHOR, COLLEAGUE, MEMBER_C, MEMBER_D, MEMBER_E] },
  });
  assert.equal(set.status, 200, JSON.stringify(set.body));
  assert.equal((await vote(db, author, DEC, 'yes')).status, 200);
  assert.equal((await vote(db, colleague, DEC, 'abstain')).status, 200);
  assert.equal((await vote(db, as(MEMBER_C), DEC, 'recused')).status, 200);
  assert.equal((await vote(db, as(MEMBER_D), DEC, 'no')).status, 200);

  const detail = await call(db, colleague, `/${DEC}`);
  assert.equal(detail.status, 200);
  const room = await call(db, colleague, '/commit-room');
  for (const r of [detail.body.roster, roomRow(room.body, DEC).roster]) {
    assert.equal(r.available, true);
    assert.equal(r.eligible, 5);
    assert.equal(r.voted, 3, 'yes, abstain and no are votes cast');
    assert.equal(r.recused, 1);
    assert.equal(r.to_vote, 1);
    assert.equal(r.counted, 4, 'a recusal leaves the denominator, an abstention stays');
    assert.deepEqual(r.not_voted, [{ user_id: MEMBER_E, name: 'Ed Member' }]);
    assert.equal(r.members.length, 5);
  }
});

// ── Roster enforcement ─────────────────────────────────────────────────────

test('where a roster exists, a member off it is refused a vote and a recusal, and nothing is written', async () => {
  const db = freshDb();
  assert.equal((await call(db, author, `/${DEC}/roster`, { method: 'PUT', body: { user_ids: [AUTHOR] } })).status, 200);
  for (const v of ['yes', 'recused']) {
    const r = await vote(db, colleague, DEC, v);
    assert.equal(r.status, 403);
    assert.equal(r.body?.error, 'not_on_roster');
  }
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM ic_votes').get() as any).n, 0);
  const ok = await vote(db, author, DEC, 'yes');
  assert.equal(ok.status, 200);
});

test('a roster may be picked when opening the decision', async () => {
  const db = freshDb();
  const r = await call(db, author, '/', {
    method: 'POST', body: { title: 'Opened with voters', voter_user_ids: [AUTHOR, MEMBER_C] },
    headers: { 'X-Company-Id': String(FIRM) },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.roster.eligible, 2);
  assert.deepEqual(rosterRows(db, r.body.uid), [AUTHOR, MEMBER_C]);
  const refused = await vote(db, colleague, r.body.uid, 'yes');
  assert.equal(refused.status, 403);
});

test('only the firm’s Investor licence holders go on a roster, and a voter stays on it', async () => {
  const db = freshDb();
  const partner = await call(db, author, `/${DEC}/roster`, { method: 'PUT', body: { user_ids: [AUTHOR, PARTNER] } });
  assert.equal(partner.status, 400);
  assert.equal(partner.body?.error, 'roster_voter_not_eligible');
  assert.deepEqual(partner.body?.user_ids, [PARTNER]);
  assert.equal((await call(db, author, `/${DEC}/roster`, { method: 'PUT', body: { user_ids: [] } })).body?.error, 'roster_invalid');
  const noFirm = await call(db, author, `/${NO_FIRM}/roster`, { method: 'PUT', body: { user_ids: [AUTHOR] } });
  assert.equal(noFirm.status, 409);
  assert.equal(noFirm.body?.error, 'roster_needs_firm');
  // A refused open writes no decision.
  const before = (db.prepare('SELECT COUNT(*) AS n FROM ic_decisions').get() as any).n;
  const open = await call(db, author, '/', {
    method: 'POST', body: { title: 'Refused', voter_user_ids: [PARTNER] }, headers: { 'X-Company-Id': String(FIRM) },
  });
  assert.equal(open.body?.error, 'roster_voter_not_eligible');
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM ic_decisions').get() as any).n, before);

  assert.equal((await call(db, author, `/${DEC}/roster`, { method: 'PUT', body: { user_ids: [AUTHOR, COLLEAGUE] } })).status, 200);
  assert.equal((await vote(db, colleague, DEC, 'no')).status, 200);
  const drop = await call(db, author, `/${DEC}/roster`, { method: 'PUT', body: { user_ids: [AUTHOR] } });
  assert.equal(drop.status, 409);
  assert.equal(drop.body?.error, 'roster_omits_voter');
  assert.deepEqual(rosterRows(db, DEC), [AUTHOR, COLLEAGUE]);
  // Editing swaps members in and out, keeping the voter.
  const edit = await call(db, author, `/${DEC}/roster`, { method: 'PUT', body: { user_ids: [COLLEAGUE, MEMBER_D] } });
  assert.equal(edit.status, 200);
  assert.deepEqual(rosterRows(db, DEC), [COLLEAGUE, MEMBER_D]);
});

// D10798: a voter who is no longer eligible used to block every save: keeping them was `roster_voter_not_eligible`,
// leaving them out was `roster_omits_voter`.
const LOSES_ELIGIBILITY: Array<[string, (db: any, id: number) => void]> = [
  ['leaves the firm', (db, id) => db.prepare('DELETE FROM user_company_links WHERE user_id = ?').run(id)],
  ['loses the Investor licence', (db, id) => db.prepare("UPDATE users SET role = 'partner' WHERE id = ?").run(id)],
  ['is deactivated', (db, id) => db.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(id)],
];
for (const [what, lose] of LOSES_ELIGIBILITY) for (const cast of ['yes', 'recused']) {
  test(`a voter (${cast}) who ${what} is kept and no longer blocks a save (D10798)`, async () => {
    const db = freshDb();
    const put = (ids: number[]) => call(db, author, `/${DEC}/roster`, { method: 'PUT', body: { user_ids: ids } });
    assert.equal((await put([AUTHOR, COLLEAGUE])).status, 200);
    assert.equal((await vote(db, colleague, DEC, cast)).status, 200);
    assert.deepEqual((await call(db, author, `/${DEC}/roster`)).body.no_longer_eligible, []);
    lose(db, COLLEAGUE);
    assert.deepEqual((await call(db, author, `/${DEC}/roster`)).body.no_longer_eligible, [COLLEAGUE]);
    const saved = await put([AUTHOR, COLLEAGUE, MEMBER_D]);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.deepEqual(saved.body.no_longer_eligible, [COLLEAGUE]);
    assert.deepEqual(rosterRows(db, DEC), [AUTHOR, COLLEAGUE, MEMBER_D]);
    const other = await put([AUTHOR, COLLEAGUE, PARTNER]);
    assert.equal(other.body?.error, 'roster_voter_not_eligible', 'a kept voter lets nobody else in');
    assert.deepEqual(other.body?.user_ids, [PARTNER]);
    const dropped = await put([AUTHOR, MEMBER_D]);
    assert.equal(dropped.body?.error, 'roster_omits_voter', 'they still cannot be left out');
  });
}

test('a vote cast while a save is checking eligibility keeps its member on the roster (D10798)', async () => {
  const db = freshDb();
  assert.equal((await call(db, author, `/${DEC}/roster`, { method: 'PUT', body: { user_ids: [AUTHOR, MEMBER_C] } })).status, 200);
  const real = db.prepare.bind(db);
  let landed = false;
  (db as any).prepare = (sql: string) => {
    if (!landed && sql.includes('json_each')) {
      landed = true;
      real("INSERT INTO ic_votes (ic_decision_id, user_id, vote, rationale) SELECT id, ?, 'yes', 'Reason.' FROM ic_decisions WHERE uid = ?").run(MEMBER_C, DEC);
    }
    return real(sql);
  };
  const r = await call(db, author, `/${DEC}/roster`, { method: 'PUT', body: { user_ids: [AUTHOR] } });
  assert.equal(landed, true);
  assert.deepEqual(rosterRows(db, DEC), [AUTHOR, MEMBER_C]);
  assert.deepEqual([r.body.roster.voted, r.body.roster.off_roster], [1, 0]);
});

test('a first roster keeps an earlier voter who is no longer eligible (D10798)', async () => {
  const db = freshDb();
  assert.equal((await vote(db, colleague, DEC, 'no')).status, 200);
  LOSES_ELIGIBILITY[0][1](db, COLLEAGUE);
  const r = await call(db, author, `/${DEC}/roster`, { method: 'PUT', body: { user_ids: [AUTHOR, COLLEAGUE] } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(rosterRows(db, DEC), [AUTHOR, COLLEAGUE]);
});

test('the exception is for votes on this decision only: an ineligible member who has not voted on it is refused (D10798)', async () => {
  const db = freshDb();
  assert.equal((await call(db, author, `/${DEC}/roster`, { method: 'PUT', body: { user_ids: [AUTHOR, COLLEAGUE] } })).status, 200);
  assert.equal((await vote(db, colleague, LEGACY, 'yes')).status, 200, 'a vote on another decision does not count');
  LOSES_ELIGIBILITY[0][1](db, COLLEAGUE);
  const r = await call(db, author, `/${DEC}/roster`, { method: 'PUT', body: { user_ids: [AUTHOR, COLLEAGUE] } });
  assert.equal(r.status, 400);
  assert.equal(r.body?.error, 'roster_voter_not_eligible');
  assert.deepEqual(r.body?.user_ids, [COLLEAGUE]);
  assert.equal((await call(db, author, `/${DEC}/roster`, { method: 'PUT', body: { user_ids: [AUTHOR] } })).status, 200, 'so they are unticked');
});

test('who is no longer eligible is told only to whoever may set the roster (D10798)', async () => {
  const db = freshDb();
  assert.equal((await call(db, author, `/${DEC}/roster`, { method: 'PUT', body: { user_ids: [AUTHOR, MEMBER_C] } })).status, 200);
  LOSES_ELIGIBILITY[1][1](db, MEMBER_C);
  assert.equal((await call(db, colleague, `/${DEC}/roster`)).body.no_longer_eligible, null);
  assert.deepEqual((await call(db, admin, `/${DEC}/roster`)).body.no_longer_eligible, [MEMBER_C]);
  assert.equal((await call(db, author, `/${NO_FIRM}/roster`)).body.no_longer_eligible, null);
});

test('only the author or an Admin sets the roster; a colleague reads it without the candidates', async () => {
  const db = freshDb();
  const r = await call(db, colleague, `/${DEC}/roster`, { method: 'PUT', body: { user_ids: [COLLEAGUE] } });
  assert.equal(r.status, 403);
  assert.deepEqual(rosterRows(db, DEC), []);
  const read = await call(db, colleague, `/${DEC}/roster`);
  assert.equal(read.status, 200);
  assert.equal(read.body.may_edit, false);
  assert.equal(read.body.candidates, null);
  const mine = await call(db, author, `/${DEC}/roster`);
  assert.deepEqual(mine.body.candidates.map((m: any) => m.user_id).sort(), [AUTHOR, COLLEAGUE, MEMBER_C, MEMBER_D, MEMBER_E]);
  const byAdmin = await call(db, admin, `/${DEC}/roster`, { method: 'PUT', body: { user_ids: [MEMBER_C] } });
  assert.equal(byAdmin.status, 200);
  assert.deepEqual(rosterRows(db, DEC), [MEMBER_C]);
});

// ── Scope ──────────────────────────────────────────────────────────────────

test('another firm cannot read or edit a roster, or be put on one', async () => {
  const db = freshDb();
  assert.equal((await call(db, author, `/${DEC}/roster`, { method: 'PUT', body: { user_ids: [AUTHOR] } })).status, 200);
  const read = await call(db, outsider, `/${DEC}/roster`);
  assert.equal(read.status, 404);
  assert.equal(read.body?.roster, undefined);
  const edit = await call(db, outsider, `/${DEC}/roster`, { method: 'PUT', body: { user_ids: [OUTSIDER] } });
  assert.equal(edit.status, 404);
  assert.deepEqual(rosterRows(db, DEC), [AUTHOR]);
  const room = await call(db, outsider, '/commit-room');
  assert.equal(roomRow(room.body, DEC), undefined);
  // And the author cannot put another firm's investor on the roster.
  const inject = await call(db, author, `/${DEC}/roster`, { method: 'PUT', body: { user_ids: [AUTHOR, OUTSIDER] } });
  assert.equal(inject.status, 400);
  assert.equal(inject.body?.error, 'roster_voter_not_eligible');
  assert.deepEqual(rosterRows(db, DEC), [AUTHOR]);
});

// ── Condition owner ────────────────────────────────────────────────────────

test('a condition’s owner round-trips through create, /:uid and /commit-room', async () => {
  const db = freshDb();
  const add = await call(db, colleague, `/${DEC}/conditions`, {
    method: 'POST', body: { body: 'Board seat confirmed', owner_user_id: MEMBER_C, owner_label: 'Founder' },
  });
  assert.equal(add.status, 201);
  assert.equal(add.body.item.owner_user_id, MEMBER_C);
  assert.equal(add.body.item.owner_label, 'Founder');
  const detail = await call(db, author, `/${DEC}`);
  const cond = detail.body.conditions[0];
  assert.equal(cond.owner_user_id, MEMBER_C);
  assert.equal(cond.owner_name, 'Cy Member');
  assert.equal(cond.owner_label, 'Founder');
  const room = await call(db, author, '/commit-room');
  const rc = room.body.conditions.rows.find((r: any) => r.decision_uid === DEC);
  assert.equal(rc.owner_user_id, MEMBER_C);
  assert.equal(rc.owner_label, 'Founder');
});

// ── D10798 part 2 (owner, 2026-12-25): a member who is no longer eligible ──
const loses: Record<string, (db: any, id: number) => void> = {
  'left the firm': (db, id) => db.prepare('DELETE FROM user_company_links WHERE user_id = ?').run(id),
  // They still hold the Partner licence, so the committee is open to them; with no licence left it is not.
  'lost the Investor licence': (db, id) => { db.prepare("INSERT INTO account_licences (user_id, licence, source) VALUES (?, 'partner', 'test')").run(id); db.prepare("INSERT INTO licences (uid, licence_ref, licence_family, licence_type, holder_type, holder_id, status, created_at) VALUES (?, ?, 'user', 'investor', 'user', ?, 'suspended', '2026-12-01')").run(`lic-${id}`, `L-${id}`, String(id)); },
};
const ballots = (db: any) => db.prepare('SELECT user_id, vote, rationale, created_at FROM ic_votes ORDER BY user_id').all();
for (const [why, lose] of Object.entries(loses)) {
  test(`a roster member who ${why}: the recorded vote stands, and they cannot change it, recuse or cast a first one (D10798)`, async () => {
    const db = freshDb();
    assert.equal((await call(db, author, `/${DEC}/roster`, { method: 'PUT', body: { user_ids: [COLLEAGUE, MEMBER_C] } })).status, 200);
    assert.equal((await vote(db, colleague, DEC, 'yes')).status, 200);
    const before = ballots(db); lose(db, COLLEAGUE); lose(db, MEMBER_C);
    for (const v of ['no', 'yes', 'abstain', 'recused']) {
      const res = await vote(db, colleague, DEC, v);
      assert.deepEqual([res.status, res.body.error], [403, 'voter_no_longer_eligible'], v);
      assert.ok([403, 404].includes((await vote(db, as(MEMBER_C), DEC, v)).status), `${v}: a first vote`);
    }
    assert.deepEqual(ballots(db), before, 'nothing was written or changed');
    const roster = (await call(db, author, `/${DEC}/roster`)).body;
    assert.equal(roster.roster.members.find((m: any) => m.user_id === COLLEAGUE).vote, 'yes', 'the vote still counts');
    // Eligible again: the member votes as anyone on the roster does.
    db.exec("UPDATE licences SET status = 'active', revision = revision + 1 WHERE uid LIKE 'lic-%'"); db.prepare("INSERT OR IGNORE INTO user_company_links (uid, company_id, user_id) VALUES ('back', ?, ?)").run(FIRM, COLLEAGUE);
    assert.equal((await vote(db, colleague, DEC, 'no')).status, 200);
  });
}
test('a member who could not vote is not asked to: the list of decisions waiting on them leaves it out (D10798)', async () => {
  const waiting = async (db: any, who: Who) => { const r = await call(db, who, '/commit-room'); assert.equal(r.status, 200); return r.body.mine_to_vote.rows.map((x: any) => x.uid); };
  // The Admin sees every decision, so only this rule can leave it out once they are out of the firm.
  for (const [who, lose] of [[as(MEMBER_C), loses['lost the Investor licence']], [admin, loses['left the firm']]] as const) {
    const db = freshDb();
    db.prepare("INSERT INTO user_company_links (uid, company_id, user_id) VALUES ('ada', ?, ?)").run(FIRM, ADMIN); db.prepare("INSERT INTO account_licences (user_id, licence, source) VALUES (?, 'investor', 'test')").run(ADMIN);
    assert.equal((await call(db, author, `/${DEC}/roster`, { method: 'PUT', body: { user_ids: [ADMIN, MEMBER_C] } })).status, 200);
    assert.deepEqual(await waiting(db, who), [DEC]); lose(db, who.user); assert.deepEqual(await waiting(db, who), []);
  }
});
test('a decision with no roster, and a decided one, answer as before for a member who lost the licence (D10798)', async () => {
  const db = freshDb(); await call(db, author, `/${DEC}/roster`, { method: 'PUT', body: { user_ids: [COLLEAGUE, MEMBER_C] } });
  loses['lost the Investor licence'](db, COLLEAGUE);
  assert.equal((await vote(db, colleague, LEGACY, 'yes')).status, 200);
  db.prepare("UPDATE ic_decisions SET status = 'decided' WHERE uid = ?").run(DEC);
  assert.equal((await vote(db, colleague, DEC, 'yes')).body.error, 'voting_closed');
});

// ── D10798 part 3 (owner, 2026-12-26): the roster closes when the decision is recorded, and an amendment opens it ──
const setRoster = (db: any, who: Who, ids: number[]) => call(db, who, `/${DEC}/roster`, { method: 'PUT', body: { user_ids: ids } });
const wholeRoster = (db: any) => db.prepare('SELECT user_id, added_by, added_at FROM ic_decision_voters ORDER BY user_id').all();
const statusOf = (db: any) => (db.prepare('SELECT status, decision, decided_at FROM ic_decisions WHERE uid = ?').get(DEC) as any);
test('a recorded decision\'s roster is closed to its author and an Admin, until it is amended (D10798)', async () => {
  const db = freshDb();
  assert.equal((await setRoster(db, author, [COLLEAGUE, MEMBER_C])).body.closed, false);
  assert.equal((await vote(db, colleague, DEC, 'yes')).status, 200);
  assert.equal((await call(db, author, `/${DEC}`, { method: 'PUT', body: { decision: 'invest' } })).status, 200);
  const before = wholeRoster(db);
  for (const who of [author, admin]) for (const ids of [[COLLEAGUE], [COLLEAGUE, MEMBER_C, MEMBER_D], [COLLEAGUE, MEMBER_C]]) {
    const res = await setRoster(db, who, ids);
    assert.deepEqual([res.status, res.body.error], [409, 'roster_closed']);
  }
  assert.deepEqual(wholeRoster(db), before);
  loses['left the firm'](db, MEMBER_C);
  const read = (await call(db, author, `/${DEC}/roster`)).body;
  assert.deepEqual([read.closed, read.may_edit, read.candidates, read.roster.eligible, read.no_longer_eligible], [true, false, null, 2, [MEMBER_C]]);
  assert.equal((await setRoster(db, colleague, [COLLEAGUE])).status, 403, 'someone who never set it is told that, not that it is closed');
  assert.equal((await call(db, author, `/${DEC}`, { method: 'PUT', body: { decision: 'pass', reason: 'New facts.' } })).status, 200);
  const open = (await call(db, author, `/${DEC}/roster`)).body;
  assert.deepEqual([open.closed, open.may_edit, Array.isArray(open.candidates)], [false, true, true]);
  assert.equal((await setRoster(db, author, [COLLEAGUE, MEMBER_D])).status, 200);
  assert.deepEqual(wholeRoster(db).map((r: any) => r.user_id), [COLLEAGUE, MEMBER_D]);
});
test('a decision recorded while a roster is being saved keeps the roster it was recorded with (D10798)', async () => {
  for (const ids of [[COLLEAGUE], [COLLEAGUE, MEMBER_C, MEMBER_D]]) {
    const db = freshDb(); await setRoster(db, author, [COLLEAGUE, MEMBER_C]); const before = wholeRoster(db);
    const e = env(db), batch = e.DB.batch;
    e.DB.batch = async (stmts: any[]) => { db.prepare("UPDATE ic_decisions SET status = 'decided', decision = 'invest' WHERE uid = ?").run(DEC); return batch(stmts); };
    const res = await ic.request(`/${DEC}/roster`, { method: 'PUT', headers: { Authorization: `Bearer ${await token(AUTHOR, 'investor')}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ user_ids: ids }) }, e);
    assert.deepEqual([res.status, ((await res.json()) as any).error], [409, 'roster_closed']);
    assert.deepEqual(wholeRoster(db), before);
  }
});
test('a recorded decision goes back to voting only by an amendment, not by a status alone (D10798)', async () => {
  const db = freshDb(); await call(db, author, `/${DEC}`, { method: 'PUT', body: { decision: 'invest' } }); const before = statusOf(db);
  for (const body of [{ status: 'voting' }, { status: 'draft' }, { status: 'voting', decision: 'invest' }, { status: 'draft', title: 'Other' }]) {
    const res = await call(db, author, `/${DEC}`, { method: 'PUT', body });
    assert.deepEqual([res.status, res.body.error], [409, 'amendment_needed'], JSON.stringify(body));
  }
  assert.deepEqual(statusOf(db), before);
  assert.equal((await call(db, author, `/${DEC}`, { method: 'PUT', body: { status: 'decided', outcome: 'open', title: 'Renamed' } })).status, 200, 'its other fields still save');
});
/** Sends `body` as the author, and runs `during` on the store just before the record's own write. */
async function saveWhile(db: any, body: any, during: () => void) {
  const e = env(db), prepare = e.DB.prepare;
  let ran = false;
  e.DB.prepare = (sql: string) => {
    if (!ran && /^UPDATE ic_decisions SET title=/.test(sql.trim())) { ran = true; during(); }
    return prepare.call(e.DB, sql);
  };
  const res = await ic.request(`/${DEC}`, { method: 'PUT', headers: { Authorization: `Bearer ${await token(AUTHOR, 'investor')}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, e);
  assert.ok(ran, 'the save never reached its write');
  return { status: res.status, body: (await res.json()) as any };
}
const recordIt = (db: any, decision: string) => () => db.prepare("UPDATE ic_decisions SET status = 'decided', decision = ?, decided_at = '2026-12-26T10:00:00Z' WHERE uid = ?").run(decision, DEC);
test('a save that overlaps the recording does not take the decision back or replace it (D10798)', async () => {
  for (const body of [{ memo: 'Later note' }, { status: 'voting' }, { status: 'draft' }, { decision: 'pass' }]) {
    const db = freshDb(); await setRoster(db, author, [COLLEAGUE, MEMBER_C]);
    const res = await saveWhile(db, body, recordIt(db, 'invest'));
    assert.deepEqual([res.status, res.body.error], [409, 'decision_changed'], JSON.stringify(body));
    assert.deepEqual({ ...statusOf(db) }, { status: 'decided', decision: 'invest', decided_at: '2026-12-26T10:00:00Z' }, JSON.stringify(body));
    assert.equal((await setRoster(db, author, [COLLEAGUE])).body.error, 'roster_closed');
  }
});
test('a save that overlaps an amendment does not record the old decision again (D10798)', async () => {
  for (const next of ['pass', 'invest']) {
    const db = freshDb(); recordIt(db, 'invest')();
    const res = await saveWhile(db, { memo: 'Later note' }, () => db.prepare("UPDATE ic_decisions SET status = 'voting', decision = ?, decided_at = NULL WHERE uid = ?").run(next, DEC));
    assert.deepEqual([res.status, res.body.error], [409, 'decision_changed'], next);
    assert.deepEqual({ ...statusOf(db) }, { status: 'voting', decision: next, decided_at: null });
  }
});
test('a save that overlaps an amendment and its recording keeps the new decision (D10798)', async () => {
  const db = freshDb(); recordIt(db, 'invest')();
  const res = await saveWhile(db, { memo: 'Later note' }, recordIt(db, 'pass'));
  assert.deepEqual([res.status, res.body.error, statusOf(db).decision], [409, 'decision_changed', 'pass']);
});
test('a memo saved while the first vote opens voting is kept, and voting stays open (D10798)', async () => {
  const db = freshDb(); db.prepare("UPDATE ic_decisions SET status = 'draft' WHERE uid = ?").run(DEC);
  const res = await saveWhile(db, { memo: 'Later note' }, () => db.prepare("UPDATE ic_decisions SET status = 'voting' WHERE uid = ?").run(DEC));
  assert.equal(res.status, 200);
  assert.deepEqual({ ...(db.prepare('SELECT status, memo FROM ic_decisions WHERE uid = ?').get(DEC) as any) }, { status: 'voting', memo: 'Later note' });
});
