/**
 * D10464 (#10464) — roster eligibility is decided across the whole firm, then cut.
 *
 * `rosterCandidates` used to read the first 200 active members of the firm by
 * name and only then ask each one's Investor licence, and `checkRoster`
 * validated a submitted voter against that same 200. An eligible member who
 * sorted 201st could be neither offered nor accepted. Now:
 *
 *   · a roster write checks each id by id: active member of the decision's
 *     firm, then `heldLicences` for the Investor licence;
 *   · the offered list decides the licence in SQL across every member before
 *     it is cut, and says how many are eligible and whether it was cut;
 *   · the SQL clause and `heldLicences` give the same answer for a live grant,
 *     a revoked grant, a primary licence in force and a suspended one.
 *
 * The schema is the real one (`_schema_once.mjs`). Every name is invented;
 * addresses are on synthetic.invalid.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/ic_roster_eligibility_beyond_200.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';

import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import ic from '../src/routes/ic.ts';
import { heldLicences } from '../src/services/accountLicences.ts';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const FIRM = 41;
const OTHER_FIRM = 42;
const AUTHOR = 1000;      // 'Member 000': sorts first, holds the Investor licence
const OUTSIDER = 3000;    // another firm's Investor licence holder
const DEC = 'dec-10464-roster';
const pad = (n: number) => String(n).padStart(3, '0');
const memberId = (n: number) => AUTHOR + n; // 'Member 001' .. 'Member 2xx'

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

/**
 * A firm of `members` + 1 active members. The author is 'Member 000'; member
 * n is 'Member <n>', so 'Member 200' sorts 201st. `roleOf(n)` gives each
 * member's primary licence.
 */
function firmDb(members: number, roleOf: (n: number) => string) {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  const u = db.prepare('INSERT INTO users (id, role, name, email, is_active) VALUES (?, ?, ?, ?, 1)');
  const link = db.prepare('INSERT INTO user_company_links (uid, company_id, user_id) VALUES (?, ?, ?)');
  u.run(AUTHOR, 'investor', 'Member 000', 'm000@synthetic.invalid');
  link.run(`ucl-${AUTHOR}`, FIRM, AUTHOR);
  for (let n = 1; n <= members; n += 1) {
    u.run(memberId(n), roleOf(n), `Member ${pad(n)}`, `m${pad(n)}@synthetic.invalid`);
    link.run(`ucl-${memberId(n)}`, FIRM, memberId(n));
  }
  u.run(OUTSIDER, 'investor', 'Aaa Outsider', 'out@synthetic.invalid');
  link.run(`ucl-${OUTSIDER}`, OTHER_FIRM, OUTSIDER);
  db.prepare(
    `INSERT INTO ic_decisions (uid, title, status, created_by, company_id, created_at, updated_at)
     VALUES (?, 'Roster decision', 'draft', ?, ?, '2026-12-01T10:00:00Z', '2026-12-01T10:00:00Z')`,
  ).run(DEC, AUTHOR, FIRM);
  return db;
}

async function call(db: any, path: string, init: { method?: string; body?: any } = {}) {
  const tok = await new SignJWT({ user_id: AUTHOR, role: 'investor' })
    .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
    .sign(new TextEncoder().encode(JWT_SECRET));
  const res = await ic.request(path, {
    method: init.method || 'GET',
    headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  }, { JWT_SECRET, ENVIRONMENT: 'development', DB: makeD1(db) } as any);
  return { status: res.status, body: await res.json().catch(() => null) as any };
}
const putRoster = (db: any, ids: number[]) => call(db, `/${DEC}/roster`, { method: 'PUT', body: { user_ids: ids } });

// 204 members besides the author: only 'Member 200' (201st by name) holds the Investor licence.
const ELIGIBLE_201ST = memberId(200);
const INELIGIBLE = memberId(202);
const sparse = () => firmDb(204, (n) => (n === 200 ? 'investor' : 'founder'));

test('the eligible member who sorts 201st by name is accepted by a roster write', async () => {
  const db = sparse();
  const ordered = db.prepare(
    `SELECT u.id FROM user_company_links ucl JOIN users u ON u.id = ucl.user_id
      WHERE ucl.company_id = ? ORDER BY u.name ASC, u.id ASC`,
  ).all(FIRM).map((r: any) => Number(r.id));
  assert.ok(ordered.length > 200, 'the firm has more than 200 active members');
  assert.equal(ordered.indexOf(ELIGIBLE_201ST), 200, 'the eligible member sorts 201st');
  const res = await putRoster(db, [AUTHOR, ELIGIBLE_201ST]);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.deepEqual(res.body.roster.members.map((m: any) => m.user_id).sort((a: number, b: number) => a - b),
    [AUTHOR, ELIGIBLE_201ST]);
});

test('an ineligible member of the firm is still refused with roster_voter_not_eligible', async () => {
  const db = sparse();
  const res = await putRoster(db, [ELIGIBLE_201ST, INELIGIBLE]);
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'roster_voter_not_eligible');
  assert.deepEqual(res.body.user_ids, [INELIGIBLE]);
});

test('a member of another firm who holds the Investor licence is refused', async () => {
  const db = sparse();
  assert.ok((await heldLicences(makeD1(db) as any, { id: OUTSIDER, role: 'investor' })).includes('investor'));
  const res = await putRoster(db, [AUTHOR, OUTSIDER]);
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'roster_voter_not_eligible');
  assert.deepEqual(res.body.user_ids, [OUTSIDER]);
});

test('an inactive member who holds the licence is refused', async () => {
  const db = sparse();
  db.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(ELIGIBLE_201ST);
  const res = await putRoster(db, [ELIGIBLE_201ST]);
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'roster_voter_not_eligible');
});

test('the offer decides eligibility before the cut: the 201st member is offered, and the list is not cut', async () => {
  const db = sparse();
  const res = await call(db, `/${DEC}/roster`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.candidates.map((m: any) => m.user_id), [AUTHOR, ELIGIBLE_201ST]);
  assert.equal(res.body.candidates_total, 2);
  assert.equal(res.body.candidates_cut, false);
});

test('a firm with more than 200 eligible members is offered 200 and the payload says it was cut', async () => {
  const db = firmDb(204, () => 'investor');
  const res = await call(db, `/${DEC}/roster`);
  assert.equal(res.status, 200);
  assert.equal(res.body.candidates.length, 200);
  assert.equal(res.body.candidates_total, 205);
  assert.equal(res.body.candidates_cut, true);
  // The last one offered is 'Member 199'; 'Member 200' was cut from the offer but is still accepted by id.
  assert.equal(res.body.candidates[199].user_id, memberId(199));
  const put = await putRoster(db, [memberId(204)]);
  assert.equal(put.status, 200, JSON.stringify(put.body));
});

// ── The SQL offer agrees with `heldLicences` ────────────────────────────────

test('the offer and heldLicences agree on a live grant, a revoked grant, a primary in force and a suspended primary', async () => {
  const LIVE_GRANT = memberId(1);
  const REVOKED_GRANT = memberId(2);
  const PRIMARY_IN_FORCE = memberId(3);
  const PRIMARY_SUSPENDED = memberId(4);
  const db = firmDb(4, (n) => (n <= 2 ? 'founder' : 'investor'));
  const grant = db.prepare(
    `INSERT INTO account_licences (user_id, licence, source, granted_by, revoked_at) VALUES (?, 'investor', 'test', ?, ?)`,
  );
  grant.run(LIVE_GRANT, AUTHOR, null);
  grant.run(REVOKED_GRANT, AUTHOR, '2026-12-01 10:00:00');
  const licence = db.prepare(
    `INSERT INTO licences (uid, licence_ref, licence_family, licence_type, holder_type, holder_id, status, created_at)
     VALUES (?, ?, 'user', 'investor', 'user', ?, ?, '2026-12-01T10:00:00Z')`,
  );
  db.prepare('DELETE FROM licences WHERE holder_id IN (?, ?)').run(String(PRIMARY_IN_FORCE), String(PRIMARY_SUSPENDED));
  licence.run('lic-10464-a', 'LIC-10464-A', String(PRIMARY_IN_FORCE), 'active');
  licence.run('lic-10464-b', 'LIC-10464-B', String(PRIMARY_SUSPENDED), 'suspended');

  const res = await call(db, `/${DEC}/roster`);
  assert.equal(res.status, 200);
  const offered = new Set(res.body.candidates.map((m: any) => m.user_id));
  const cases: Array<[string, number, string, boolean]> = [
    ['live grant', LIVE_GRANT, 'founder', true],
    ['revoked grant', REVOKED_GRANT, 'founder', false],
    ['primary in force', PRIMARY_IN_FORCE, 'investor', true],
    ['suspended primary', PRIMARY_SUSPENDED, 'investor', false],
  ];
  for (const [label, id, role, expected] of cases) {
    const held = (await heldLicences(makeD1(db) as any, { id, role })).includes('investor');
    assert.equal(held, expected, `heldLicences on the ${label}`);
    assert.equal(offered.has(id), held, `the offer disagrees with heldLicences on the ${label}`);
    const put = await putRoster(db, [id]);
    assert.equal(put.status, expected ? 200 : 400, `the roster write on the ${label}`);
  }
});
