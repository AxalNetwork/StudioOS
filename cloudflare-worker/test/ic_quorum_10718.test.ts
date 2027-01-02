/**
 * D10718 (#10718) — the investment committee's quorum rule (the owner's rule,
 * D10400): copied onto a decision when its voting opens, checked when the
 * decision is recorded, and stated on the decision and commit-room reads.
 *
 * The schema is the real one (`_schema_once.mjs`), migration included. Every
 * name is invented; addresses are on synthetic.invalid.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/ic_quorum_10718.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SignJWT } from 'jose';

import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import ic, { quorumSummary } from '../src/routes/ic.ts';

const JWT_SECRET = 'unit-test-jwt-secret-0123456789-abcdef';
const FIRM = 71;
const [A, B, C, D, E] = [61, 62, 63, 64, 65];
const HALF = { num: 1, den: 2, is_default: true, copied_at: '2026-12-22T10:00:00Z' };

function makeD1(db: InstanceType<typeof DatabaseSync>, hooks: { beforeRecord?: () => void; failOn?: string }) {
  return {
    prepare(sql: string) {
      let b: any[] = [];
      const guard = () => { if (hooks.failOn && sql.includes(hooks.failOn)) throw new Error('synthetic read failure'); };
      const api: any = {
        sql,
        bind: (...x: any[]) => { b = x.map((v) => (v === undefined ? null : v)); return api; },
        async first() { guard(); return db.prepare(sql).get(...b) ?? null; },
        async all() { guard(); return { results: db.prepare(sql).all(...b) }; },
        runSync() {
          if (hooks.beforeRecord && /^UPDATE ic_decisions SET title/.test(sql.trim())) {
            const f = hooks.beforeRecord; hooks.beforeRecord = undefined; f();
          }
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

function world(roster: number[] = [], opts: { status?: string; firm?: number | null } = {}) {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  for (const id of [A, B, C, D, E]) {
    db.prepare("INSERT INTO users (id, role, name, email) VALUES (?, 'investor', ?, ?)").run(id, `Member ${id}`, `m${id}@synthetic.invalid`);
    db.prepare('INSERT INTO user_company_links (uid, company_id, user_id) VALUES (?, ?, ?)').run(`ucl-${id}`, FIRM, id);
  }
  db.prepare(
    `INSERT INTO ic_decisions (uid, title, status, created_by, company_id, created_at, updated_at)
     VALUES ('dec', 'Synthetic decision', ?, ?, ?, '2026-12-01T10:00:00Z', '2026-12-01T10:00:00Z')`,
  ).run(opts.status ?? 'draft', A, opts.firm === undefined ? FIRM : opts.firm);
  const id = Number((db.prepare("SELECT id FROM ic_decisions WHERE uid = 'dec'").get() as any).id);
  const seat = (user: number) => db.prepare(
    "INSERT INTO ic_decision_voters (ic_decision_id, user_id, added_by, added_at) VALUES (?, ?, ?, '2026-12-01T10:00:00Z')",
  ).run(id, user, A);
  roster.forEach(seat);
  const hooks: { beforeRecord?: () => void; failOn?: string } = {};
  const env: any = { JWT_SECRET, ENVIRONMENT: 'development', DB: makeD1(db, hooks) };
  async function call(user: number, method: string, path: string, body?: unknown) {
    const tok = await new SignJWT({ user_id: user, role: 'investor' })
      .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h')
      .sign(new TextEncoder().encode(JWT_SECRET));
    const res = await ic.request(path, {
      method, headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }, env);
    return { status: res.status, body: await res.json() as any };
  }
  const vote = (user: number, choice: string) => call(user, 'POST', '/dec/vote', { vote: choice, rationale: `${choice}, synthetic` });
  const votes = async (...cast: Array<[number, string]>) => {
    for (const [u, v] of cast) { const r = await vote(u, v); assert.equal(r.status, 200, JSON.stringify(r.body)); }
  };
  const put = (body: unknown) => call(A, 'PUT', '/dec', body);
  const row = () => ({ ...(db.prepare("SELECT * FROM ic_decisions WHERE uid = 'dec'").get() as any) });
  const copy = () => { const r = db.prepare('SELECT * FROM ic_decision_quorum_rules').get() as any; return r ? { ...r } : null; };
  const firmRule = (num: number, den: number) => db.prepare(
    `INSERT INTO ic_quorum_rules (company_id, threshold_num, threshold_den, updated_at) VALUES (?, ?, ?, '2026-12-02T10:00:00Z')
     ON CONFLICT(company_id) DO UPDATE SET threshold_num = excluded.threshold_num, threshold_den = excluded.threshold_den`,
  ).run(FIRM, num, den);
  return { db, id, hooks, call, vote, votes, put, row, copy, firmRule };
}
type World = ReturnType<typeof world>;
async function refused(w: World, body: unknown, code: string) {
  const before = w.row();
  const r = await w.put(body);
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.error, code);
  assert.deepEqual(w.row(), before, 'a refusal changes nothing');
  return r.body;
}

test('D10400’s worked example: the arithmetic of present, needed and votes cast', () => {
  const seats = [A, B, C, D, E].map((user_id) => ({ user_id }));
  const cast = (...v: Array<[number, string]>) => v.map(([user_id, vote]) => ({ user_id, vote }));
  const q = quorumSummary(HALF, seats, cast([A, 'yes'], [B, 'yes'], [C, 'abstain'], [D, 'recused']));
  assert.deepEqual([q.state, q.roster, q.present, q.needed, q.met], ['met', 5, 3, 3, true]);
  assert.deepEqual(q.approval, { yes: 2, no: 0, votes_cast: 2, majority: true });
  assert.equal(quorumSummary(HALF, seats, cast([A, 'yes'], [B, 'no'], [C, 'abstain'])).approval.majority, false, 'a tie fails');
  // Exactly half is not more than half; a recusal stays in the roster and is not present.
  assert.deepEqual([2, 3].map((n) => quorumSummary(HALF, seats.slice(0, 4), cast([A, 'yes'], [B, 'yes'], [C, 'yes']).slice(0, n)).met), [false, true]);
  assert.equal(quorumSummary(HALF, seats.slice(0, 4), cast([A, 'yes'], [B, 'yes'], [C, 'recused'])).met, false);
});

test('an off-roster vote is neither present nor a vote cast, and stays reported as off_roster', async () => {
  const w = world([A, B, C, D]);
  await w.votes([A, 'yes'], [B, 'no']);
  w.db.prepare("INSERT INTO ic_votes (ic_decision_id, user_id, vote, rationale, created_at) VALUES (?, ?, 'yes', 'x', '2026-12-03T10:00:00Z')").run(w.id, E);
  const { body } = await w.call(A, 'GET', '/dec');
  assert.equal(body.roster.off_roster, 1);
  assert.deepEqual([body.quorum.present, body.quorum.approval.yes, body.quorum.met], [2, 1, false]);
  await refused(w, { decision: 'pass' }, 'quorum_not_met');
});

test('no decision is recorded below quorum: 2 present of a roster of 4', async () => {
  const w = world([A, B, C, D]);
  await w.votes([A, 'yes'], [B, 'yes'], [C, 'recused']);
  for (const decision of ['invest', 'pass', 'defer']) {
    const body = await refused(w, { decision }, 'quorum_not_met');
    assert.match(body.message, /2 of 4 present, 3 needed/);
  }
  // `status` alone reaches `decided` too, and is held to the same rule.
  await refused(w, { status: 'decided' }, 'quorum_not_met');
  await w.votes([D, 'abstain']);
  const r = await w.put({ decision: 'invest' });
  assert.equal(r.status, 200, 'an abstention counts as present');
  assert.deepEqual([r.body.status, r.body.decision, r.body.quorum.met], ['decided', 'invest', true]);
});

test('invest fails on a tie or a minority; pass and defer need quorum only', async () => {
  for (const cast of [[[A, 'yes'], [B, 'no'], [C, 'abstain']], [[A, 'yes'], [B, 'no'], [C, 'no']], [[A, 'abstain'], [B, 'abstain'], [C, 'abstain']]] as Array<Array<[number, string]>>) {
    const w = world([A, B, C]);
    await w.votes(...cast);
    await refused(w, { decision: 'invest' }, 'approval_not_reached');
  }
  for (const decision of ['pass', 'defer']) {
    const w = world([A, B, C]);
    await w.votes([A, 'yes'], [B, 'no'], [C, 'abstain']);
    const r = await w.put({ decision });
    assert.deepEqual([r.status, r.body.decision], [200, decision]);
  }
});

test('opening voting needs a roster, by a vote, by status or by a decision', async () => {
  const w = world();
  const v = await w.vote(A, 'yes');
  assert.deepEqual([v.status, v.body.error], [409, 'roster_required']);
  assert.equal((w.db.prepare('SELECT COUNT(*) AS n FROM ic_votes').get() as any).n, 0, 'the vote is not stored');
  for (const body of [{ status: 'voting' }, { status: 'decided' }, { decision: 'pass' }]) await refused(w, body, 'roster_required');
  assert.equal(w.copy(), null);
  assert.equal((await w.put({ title: 'Still a draft' })).status, 200, 'editing a draft needs no roster');
  const { body } = await w.call(A, 'GET', '/dec');
  assert.equal(body.quorum.state, 'no_rule');
  assert.match(body.quorum.statement, /no roster, quorum not checkable/);
  assert.deepEqual([body.quorum.present, body.quorum.needed, body.quorum.met], [null, null, null]);
});

test('a draft with a roster cannot be recorded without votes, and no rule is copied by the refusal', async () => {
  const w = world([A, B, C]);
  await refused(w, { decision: 'pass' }, 'quorum_not_met');
  assert.equal(w.copy(), null);
});

test('a firm with no rule gets the default, named as the default, on both ways in', async () => {
  for (const open of [(w: World) => w.vote(A, 'yes'), (w: World) => w.put({ status: 'voting' })]) {
    const w = world([A, B, C]);
    assert.equal((await open(w)).status, 200);
    const c = w.copy();
    assert.deepEqual([c.ic_decision_id, c.threshold_num, c.threshold_den, c.is_default], [w.id, 1, 2, 1]);
    const { body } = await w.call(A, 'GET', '/dec');
    assert.deepEqual(body.quorum.rule, {
      threshold: { num: 1, den: 2 }, text: 'More than half of the roster present', source: 'default', copied_at: c.copied_at,
    });
    assert.match(body.quorum.statement, /the default: the firm had set none/);
  }
});

test('changing the firm’s rule after voting opens leaves the decision’s copy and result unchanged', async () => {
  const w = world([A, B, C, D]);
  w.firmRule(1, 4);
  await w.votes([A, 'yes'], [B, 'yes']);
  const before = w.copy();
  assert.deepEqual([before.threshold_num, before.threshold_den, before.is_default], [1, 4, 0]);
  w.firmRule(3, 4);
  await w.votes([A, 'yes']);
  assert.equal((await w.put({ status: 'draft' })).status, 200);
  assert.equal((await w.put({ status: 'voting' })).status, 200, 'opening again keeps the first copy');
  assert.deepEqual(w.copy(), before);
  const r = await w.put({ decision: 'invest' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.quorum.rule.source, r.body.quorum.needed, r.body.quorum.met], ['firm', 2, true]);
  assert.throws(() => w.db.exec('UPDATE ic_decision_quorum_rules SET threshold_num = 0'), /never changed/);
});

test('the roster of a decision recorded under a rule is closed, so its result stands', async () => {
  const w = world([A, B, C]);
  await w.votes([A, 'yes'], [B, 'yes']);
  assert.equal((await w.call(A, 'PUT', '/dec/roster', { user_ids: [A, B, C, D] })).status, 200, 'open until it is recorded');
  await w.votes([C, 'yes']);
  assert.equal((await w.put({ decision: 'invest' })).status, 200);
  const r = await w.call(A, 'PUT', '/dec/roster', { user_ids: [A, B, C, D, E] });
  assert.deepEqual([r.status, r.body.error], [409, 'roster_closed']);
  assert.equal((await w.call(A, 'GET', '/dec')).body.quorum.roster, 4);
});

test('a decision whose voting opened before the rule reads no quorum rule recorded and is still recorded', async () => {
  const w = world([A, B, C], { status: 'voting' });
  await w.votes([A, 'yes']);
  const { body } = await w.call(A, 'GET', '/dec');
  assert.deepEqual([body.quorum.state, body.quorum.statement, body.quorum.rule, body.quorum.met], ['no_rule', 'no quorum rule recorded', null, null]);
  assert.equal((await w.put({ decision: 'invest' })).status, 200);
  assert.equal(w.copy(), null, 'none is guessed for it');
});

test('a decision with no firm keeps voting without a roster: there is no firm rule to copy', async () => {
  const w = world([], { firm: null });
  assert.equal((await w.vote(A, 'yes')).status, 200);
  assert.equal(w.copy(), null);
  const r = await w.put({ decision: 'invest' });
  assert.equal(r.status, 200);
  assert.equal(r.body.quorum.statement, 'no quorum rule recorded; no roster, quorum not checkable');
  const direct = await world([], { firm: null }).put({ status: 'voting' });
  assert.deepEqual([direct.status, direct.body.status], [200, 'voting'], 'by status too');
});

test('an amended decision needs quorum again under its own copy', async () => {
  const w = world([A, B, C]);
  await w.votes([A, 'yes'], [B, 'yes']);
  assert.equal((await w.put({ decision: 'invest' })).status, 200);
  const before = w.copy();
  assert.equal((await w.put({ decision: 'pass', reason: 'Synthetic reason' })).body.status, 'voting');
  await refused(w, { decision: 'pass' }, 'quorum_not_met');
  await refused(w, { status: 'decided' }, 'quorum_not_met');
  assert.deepEqual(w.copy(), before);
});

test('a vote or roster change between the check and the write stops the recording', async () => {
  const changes: Array<(w: World) => void> = [
    (w) => w.db.exec("UPDATE ic_votes SET vote = 'no' WHERE user_id = 62"),
    (w) => w.db.exec("UPDATE ic_votes SET vote = 'abstain' WHERE user_id = 61"),
    (w) => w.db.exec("UPDATE ic_votes SET vote = 'recused' WHERE user_id = 63"),
    // Presence and the yes count stay as they were; only this makes it a tie.
    (w) => w.db.exec("UPDATE ic_votes SET vote = 'no' WHERE user_id = 63"),
    (w) => w.db.exec(`INSERT INTO ic_decision_voters (ic_decision_id, user_id, added_by, added_at) VALUES (${w.id}, 65, 61, '2026-12-04')`),
  ];
  for (const change of changes) {
    const w = world([A, B, C, D]);
    await w.votes([A, 'yes'], [B, 'yes'], [C, 'abstain'], [D, 'no']);
    w.hooks.beforeRecord = () => change(w);
    const r = await w.put({ decision: 'invest' });
    assert.deepEqual([r.status, r.body.error], [409, 'quorum_changed']);
    assert.deepEqual([w.row().status, w.row().decision], ['voting', null]);
  }
});

test('the commit room states each decision’s quorum, and the current one’s at the top', async () => {
  const w = world([A, B, C]);
  await w.votes([A, 'yes'], [B, 'no']);
  const { body } = await w.call(A, 'GET', '/commit-room');
  const q = body.decisions.rows[0].quorum;
  assert.deepEqual([q.state, q.present, q.needed, q.roster, q.rule.source], ['met', 2, 2, 3, 'default']);
  assert.deepEqual(body.quorum, q);
  w.db.exec('DELETE FROM ic_votes; DELETE FROM ic_decision_voters; DELETE FROM ic_decision_quorum_rules; DELETE FROM ic_decisions;');
  assert.equal((await w.call(A, 'GET', '/commit-room')).body.quorum.available, false);
});

test('an unreadable rule is said to be unreadable, and nothing is recorded past it', async () => {
  const w = world([A, B, C]);
  await w.votes([A, 'yes'], [B, 'yes']);
  w.hooks.failOn = 'FROM ic_decision_quorum_rules';
  const { body } = await w.call(A, 'GET', '/dec');
  assert.equal(body.quorum.available, false);
  assert.match(body.quorum.reason, /could not be read/);
  assert.notEqual((await w.put({ decision: 'invest' })).status, 200);
  assert.equal(w.row().status, 'voting');
});
