/**
 * D10464 (#10464) — 'mine to vote' is decided in SQL before any limit.
 *
 * The commit room served the 100 most recently updated decisions and the page
 * worked out 'Mine to vote' from that page, so an older open decision past
 * the limit dropped off the member's list. `GET /api/ic/commit-room` now
 * serves `mine_to_vote`, its own list with its own count: not decided, the
 * caller on the roster, no vote of theirs, under `icDecisionScope`. The
 * history list keeps its limit and says how many decisions it was cut from.
 *
 * The schema is the real one (`_schema_once.mjs`). Every name is invented;
 * addresses are on synthetic.invalid.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/ic_mine_to_vote_limit.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';

import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import ic from '../src/routes/ic.ts';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const CALLER = 50;
const AUTHOR = 51;
const OUTSIDE_AUTHOR = 60;
const FIRM = 71;
const OTHER_FIRM = 72;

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
    async batch(stmts: any[]) {
      db.exec('BEGIN');
      try { const out = stmts.map((s) => s.runSync()); db.exec('COMMIT'); return out; }
      catch (e) { db.exec('ROLLBACK'); throw e; }
    },
  };
}

function baseDb() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  const u = db.prepare('INSERT INTO users (id, role, name, email) VALUES (?, ?, ?, ?)');
  u.run(CALLER, 'investor', 'Cal Caller', 'cal@synthetic.invalid');
  u.run(AUTHOR, 'investor', 'Ann Author', 'ann@synthetic.invalid');
  u.run(OUTSIDE_AUTHOR, 'investor', 'Oz Outside', 'oz@synthetic.invalid');
  const link = db.prepare('INSERT INTO user_company_links (uid, company_id, user_id) VALUES (?, ?, ?)');
  link.run(`ucl-${CALLER}`, FIRM, CALLER);
  link.run(`ucl-${AUTHOR}`, FIRM, AUTHOR);
  link.run(`ucl-${OUTSIDE_AUTHOR}`, OTHER_FIRM, OUTSIDE_AUTHOR);
  return db;
}

/** A decision updated `day` days into December; returns its id. */
function decision(db: any, uid: string, opts: { day: number; status?: string; company?: number; author?: number }): number {
  const at = `2026-12-${String(opts.day).padStart(2, '0')}T10:00:00Z`;
  const r = db.prepare(
    `INSERT INTO ic_decisions (uid, title, status, created_by, company_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(uid, `Decision ${uid}`, opts.status ?? 'voting', opts.author ?? AUTHOR, opts.company ?? FIRM, at, at);
  return Number(r.lastInsertRowid);
}
const onRoster = (db: any, id: number, userId: number) => db.prepare(
  `INSERT INTO ic_decision_voters (ic_decision_id, user_id, added_by, added_at) VALUES (?, ?, ?, '2026-12-01T10:00:00Z')`,
).run(id, userId, AUTHOR);
const voted = (db: any, id: number, userId: number, vote = 'yes') => db.prepare(
  `INSERT INTO ic_votes (ic_decision_id, user_id, vote, rationale, created_at) VALUES (?, ?, ?, 'A reason', '2026-12-02T10:00:00Z')`,
).run(id, userId, vote);

async function commitRoom(db: any) {
  const tok = await new SignJWT({ user_id: CALLER, role: 'investor' })
    .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(JWT_SECRET));
  const res = await ic.request('/commit-room', { headers: { Authorization: `Bearer ${tok}` } },
    { JWT_SECRET, ENVIRONMENT: 'development', DB: makeD1(db) } as any);
  return { status: res.status, body: await res.json() as any };
}

for (const n of [99, 100, 101]) {
  test(`with ${n} decisions in scope, the oldest one waiting for the caller's vote is in 'mine to vote'`, async () => {
    const db = baseDb();
    // The oldest: open, the caller on its roster, no vote of theirs.
    const oldest = decision(db, 'oldest-mine', { day: 1 });
    onRoster(db, oldest, CALLER);
    onRoster(db, oldest, AUTHOR);
    // n - 1 newer ones in the caller's firm, none waiting for the caller.
    for (let i = 1; i < n; i += 1) {
      const at = `2026-12-10T${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}:00Z`;
      db.prepare(
        `INSERT INTO ic_decisions (uid, title, status, created_by, company_id, created_at, updated_at)
         VALUES (?, 'Newer', 'draft', ?, ?, ?, ?)`,
      ).run(`newer-${i}`, AUTHOR, FIRM, at, at);
    }
    const { status, body } = await commitRoom(db);
    assert.equal(status, 200);
    const mine = body.mine_to_vote;
    assert.equal(mine.available, true);
    assert.deepEqual(mine.rows.map((r: any) => r.uid), ['oldest-mine']);
    assert.equal(mine.total, mine.rows.length, 'the list’s count equals its length');
    // The row carries the summary the page draws, with the caller among those still to vote.
    assert.ok(mine.rows[0].roster.not_voted.some((v: any) => v.user_id === CALLER));
    // The history list keeps its limit and says what it was cut from.
    assert.equal(body.decisions.in_scope, n);
    assert.equal(body.decisions.limit, 100);
    assert.equal(body.decisions.rows.length, Math.min(n, 100));
    assert.equal(body.decisions.total, body.decisions.rows.length);
    assert.equal(body.decisions.rows.some((r: any) => r.uid === 'oldest-mine'), n <= 100,
      'the history list is still cut at 100, newest first');
  });
}

test("a decided decision, one whose roster omits the caller, one they voted on and one outside their firm are not 'mine to vote'", async () => {
  const db = baseDb();
  const waiting = decision(db, 'waiting', { day: 2 });
  onRoster(db, waiting, CALLER);
  const decided = decision(db, 'decided', { day: 3, status: 'decided' });
  onRoster(db, decided, CALLER);
  const omits = decision(db, 'omits-caller', { day: 4 });
  onRoster(db, omits, AUTHOR);
  const alreadyVoted = decision(db, 'already-voted', { day: 5 });
  onRoster(db, alreadyVoted, CALLER);
  voted(db, alreadyVoted, CALLER);
  const recused = decision(db, 'recused', { day: 6 });
  onRoster(db, recused, CALLER);
  voted(db, recused, CALLER, 'recused');
  // Another firm's decision whose roster names the caller: outside the scope.
  const outside = decision(db, 'other-firm', { day: 7, company: OTHER_FIRM, author: OUTSIDE_AUTHOR });
  onRoster(db, outside, CALLER);
  const draftNoRoster = decision(db, 'no-roster', { day: 8, status: 'draft' });
  void draftNoRoster;

  const { status, body } = await commitRoom(db);
  assert.equal(status, 200);
  assert.deepEqual(body.mine_to_vote.rows.map((r: any) => r.uid), ['waiting']);
  assert.equal(body.mine_to_vote.total, 1);
  assert.ok(!body.decisions.rows.some((r: any) => r.uid === 'other-firm'), 'the other firm’s decision is outside the scope');
});

test("'mine to vote' counts every match, and its rows are the newest 100", async () => {
  const db = baseDb();
  for (let i = 0; i < 102; i += 1) {
    const at = `2026-12-10T${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}:00Z`;
    const r = db.prepare(
      `INSERT INTO ic_decisions (uid, title, status, created_by, company_id, created_at, updated_at)
       VALUES (?, 'Waiting', 'voting', ?, ?, ?, ?)`,
    ).run(`wait-${i}`, AUTHOR, FIRM, at, at);
    onRoster(db, Number(r.lastInsertRowid), CALLER);
  }
  const { body } = await commitRoom(db);
  assert.equal(body.mine_to_vote.total, 102);
  assert.equal(body.mine_to_vote.limit, 100);
  assert.equal(body.mine_to_vote.rows.length, 100);
  assert.equal(body.mine_to_vote.rows[0].uid, 'wait-101');
});
