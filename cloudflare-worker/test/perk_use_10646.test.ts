/**
 * D10646 part 3 (#10646) — reported, corrected and verified use of a perk, through the shipped routes and tables.
 *
 * Every offer, venture and figure here is synthetic. What must hold: only a verified figure counts; unknown, not
 * verified and not recorded are never zero; nobody reaches another person's claim; one venture's use of an offer is
 * verified once; and of two decisions made at once, one happens and the other changes nothing.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN, FOUNDER, FOUNDER_B, FREE_FOUNDER, INVESTOR, PARTNER, addPerk, day, harness } from './_perks_harness.ts';

const ADMIN_B = 24;
const VENTURE = 100, OTHER_VENTURE = 101, FOREIGN = 200;
const USED = { used_cents: 60_000, used_from: day(-20), used_to: day(-1), avoided_cents: 45_000, credits_expire_on: day(60) };

/** FOUNDER and FOUNDER_B run VENTURE. Claim `c-terms` was made under terms with a cap; `c-old` before ventures were recorded. */
function setup() {
  const h = harness();
  h.db.exec(`ALTER TABLE users ADD COLUMN founder_id INTEGER;
    CREATE TABLE projects (id INTEGER PRIMARY KEY, name TEXT, founder_id INTEGER, company_id INTEGER, deleted_at TEXT);
    UPDATE users SET founder_id = id + 500 WHERE role = 'founder';
    INSERT INTO users (id, role, email) VALUES (${ADMIN_B}, 'admin', 'u24@example.test');
    INSERT INTO projects (id, name, founder_id, company_id) VALUES (${VENTURE}, 'Venture A', ${FOUNDER + 500}, 1), (${OTHER_VENTURE}, 'Venture B', ${FOUNDER + 500}, 1),
      (${FOREIGN}, 'Venture C', ${FREE_FOUNDER + 500}, 2);
    CREATE TABLE project_members (id INTEGER PRIMARY KEY AUTOINCREMENT, project_id INTEGER NOT NULL, user_id INTEGER, role TEXT NOT NULL DEFAULT 'advisor',
      status TEXT NOT NULL DEFAULT 'pending', email TEXT, invited_by INTEGER, created_at TEXT, updated_at TEXT);
    INSERT INTO project_members (project_id, user_id, role, status) VALUES (${VENTURE}, ${FOUNDER_B}, 'co_founder', 'accepted');`);
  addPerk(h.db, 'cloud', { value_cents: 500_000 });
  addPerk(h.db, 'seats', { value_cents: null });
  h.db.exec("INSERT INTO perk_terms_versions (id, uid, perk_id, version, cap_cents, status) VALUES (7, 't3', 1, 3, 300000, 'verified')");
  addClaim(h.db, 'c-terms', { project_id: VENTURE, terms_version_id: 7, usage_ends_on: day(30) });
  addClaim(h.db, 'c-old', { perk_id: 2 });
  const usage = (claim = 'c-terms', body: any = USED, who = FOUNDER) => h.call('POST', `/mine/${claim}/usage`, who, body);
  const correct = (body: any, who = FOUNDER, claim = 'c-terms') => h.call('POST', `/mine/${claim}/corrections`, who, body);
  const decide = (uid: string, body: any = { decision: 'verify' }, who = ADMIN) => h.call('POST', `/admin/use-reports/${uid}/decide`, who, body);
  const queue = async () => (await h.call('GET', '/admin/use-reports', ADMIN)).body.items;
  const value = async (who = FOUNDER) => (await h.call('GET', '/mine/value', who)).body;
  const row = async (claim = 'c-terms') => (await value()).items.find((x: any) => x.claim_uid === claim);
  const verified = async (claim = 'c-terms', body: any = USED) => {
    const sent = await usage(claim, body); assert.equal(sent.status, 201, JSON.stringify(sent.body));
    const done = await decide(sent.body.report.uid); assert.equal(done.status, 200, JSON.stringify(done.body));
    return sent.body.report;
  };
  return { ...h, usage, correct, decide, queue, value, row, verified };
}
function addClaim(db: any, uid: string, o: any = {}) {
  const x = { perk_id: 1, user_id: FOUNDER, project_id: null, terms_version_id: null, usage_ends_on: null, status: 'issued', created_at: `${day(-30)}T09:00:00.000Z`, ...o };
  db.prepare('INSERT INTO perk_claims (uid, perk_id, user_id, project_id, terms_version_id, usage_ends_on, status, created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(uid, x.perk_id, x.user_id, x.project_id, x.terms_version_id, x.usage_ends_on, x.status, x.created_at);
}
const is = (r: any, status: number, code: string) => assert.deepEqual([r.status, r.body.error], [status, code], JSON.stringify(r.body));
const states = (db: any) => db.prepare('SELECT kind, status FROM perk_use_reports ORDER BY id').all().map((x: any) => `${x.kind}:${x.status}`);
const stored = (db: any) => JSON.stringify([db.prepare('SELECT * FROM perk_use_reports ORDER BY id').all(), db.prepare('SELECT * FROM perk_claims ORDER BY id').all()]);

test('the four figures each say what they are, and only a verified one counts', async () => {
  const h = setup();
  assert.deepEqual([(await h.row()).nominal, (await h.row()).eligible, (await h.row()).verified_use, (await h.row()).avoided_expense], [
    { cents: 500_000, state: 'recorded' }, { cents: 300_000, state: 'recorded' },
    { cents: null, state: 'not_recorded' }, { cents: null, state: 'not_recorded' }]);
  const old = await h.row('c-old');
  assert.deepEqual([old.nominal.state, old.eligible.state, old.terms_version], ['not_recorded', 'not_recorded', null], 'no value and no terms are not a zero');

  const sent = await h.usage();
  assert.deepEqual([(await h.row()).verified_use, (await h.row()).avoided_expense], [
    { cents: null, state: 'not_verified', reported_cents: 60_000 }, { cents: null, state: 'not_verified', reported_cents: 45_000 }]);
  assert.equal((await h.decide(sent.body.report.uid)).status, 200);
  assert.deepEqual([(await h.row()).verified_use, (await h.row()).avoided_expense], [{ cents: 60_000, state: 'verified' }, { cents: 45_000, state: 'verified' }]);
  assert.equal((await h.row()).waiting, null);
  const noted = await h.usage();
  await h.decide(noted.body.report.uid, { decision: 'verify', note: ' Checked against the statement ' });
  assert.equal((await h.row()).verified.decision_note, 'Checked against the statement');
});

test('a cost or an expiry nobody knows is kept as unknown, and has to be said', async () => {
  const h = setup();
  for (const field of ['avoided_cents', 'credits_expire_on']) {
    for (const v of [undefined, null, '', 'later']) {
      const r = await h.usage('c-terms', { ...USED, [field]: v });
      assert.deepEqual([r.status, r.body.error, r.body.field], [400, 'report_invalid', field]);
    }
  }
  await h.verified('c-terms', { ...USED, avoided_cents: 'unknown', credits_expire_on: 'unknown' });
  const x = await h.row();
  assert.deepEqual([x.verified_use.cents, x.avoided_expense], [60_000, { cents: null, state: 'unknown' }]);
  assert.deepEqual([x.verified.avoided_cents, x.verified.avoided_unknown, x.verified.credits_expire_on, x.verified.expiry_unknown], [null, true, null, true]);
  const zero = setup();
  await zero.verified('c-terms', { ...USED, used_cents: 0, avoided_cents: 0 });
  assert.deepEqual([(await zero.row()).verified_use, (await zero.row()).avoided_expense], [{ cents: 0, state: 'verified' }, { cents: 0, state: 'verified' }], 'a real zero stays a zero');
  assert.deepEqual([(await zero.value()).totals.verified_use.cents, (await zero.value()).totals.verified_use.counted], [0, 1]);
  const waiting = setup();
  await waiting.usage('c-terms', { ...USED, avoided_cents: 'unknown' });
  assert.deepEqual((await waiting.row()).avoided_expense, { cents: null, state: 'unknown' });
});

test('each column has its own total and says what it leaves out', async () => {
  const h = setup();
  addPerk(h.db, 'design', { value_cents: 200_000 }); addClaim(h.db, 'c-design', { perk_id: 3, project_id: VENTURE });
  addPerk(h.db, 'gone', { value_cents: 900_000 }); addClaim(h.db, 'c-gone', { perk_id: 4, status: 'revoked' });
  await h.verified('c-terms', { ...USED, avoided_cents: 'unknown' });
  await h.usage('c-old', { ...USED, project_id: VENTURE });
  const { totals, items, truncated } = await h.value();
  assert.deepEqual([items.map((x: any) => x.claim_uid), truncated], [['c-design', 'c-old', 'c-terms'], false], 'a revoked claim is not value');
  assert.deepEqual(totals, {
    nominal: { cents: 700_000, counted: 2, not_verified: 0, unknown: 0, not_recorded: 1 },
    eligible: { cents: 300_000, counted: 1, not_verified: 0, unknown: 0, not_recorded: 2 },
    verified_use: { cents: 60_000, counted: 1, not_verified: 1, unknown: 0, not_recorded: 1 },
    avoided_expense: { cents: null, counted: 0, not_verified: 1, unknown: 1, not_recorded: 1 },
  });
});

test('a report outside the claim’s own terms and days is refused, and names the field', async () => {
  const h = setup();
  const cases: [any, string][] = [
    [{ used_cents: -1 }, 'used_cents'], [{ used_cents: 1.5 }, 'used_cents'], [{ used_cents: '60000' }, 'used_cents'],
    [{ used_cents: 300_001 }, 'used_cents'], [{ used_from: '2026-02-30' }, 'used_from'], [{ used_to: null }, 'used_to'],
    [{ used_from: day(-1), used_to: day(-2) }, 'used_from'], [{ used_to: day(1) }, 'used_to'], [{ used_from: day(-31) }, 'used_from'],
    [{ used_cents: 0, avoided_cents: 1 }, 'avoided_cents'], [{ avoided_cents: -1 }, 'avoided_cents'],
    [{ evidence_url: 'http://provider.example/x' }, 'evidence_url'], [{ evidence_url: 'https://u:p@provider.example/' }, 'evidence_url'],
    [{ evidence_url: 'https://u@provider.example/' }, 'evidence_url'], [{ evidence_url: 'javascript:alert(1)' }, 'evidence_url'],
  ];
  for (const [change, field] of cases) {
    const r = await h.usage('c-terms', { ...USED, ...change });
    assert.deepEqual([r.status, r.body.error, r.body.field], [400, 'report_invalid', field], JSON.stringify(change));
  }
  h.db.prepare('UPDATE perk_claims SET usage_ends_on = ? WHERE uid = ?').run(day(-5), 'c-terms');
  assert.equal((await h.usage()).body.field, 'used_to', 'after the usage window');
  assert.equal(states(h.db).length, 0);
  h.db.prepare('UPDATE perk_claims SET usage_ends_on = ? WHERE uid = ?').run(day(-1), 'c-terms');
  const edge = await h.usage('c-terms', { ...USED, used_cents: 300_000, used_from: day(-30), evidence_url: ' https://provider.example/statement ' });
  assert.deepEqual([edge.status, edge.body.report.evidence_url], [201, 'https://provider.example/statement'], 'the last day, the whole cap and the claim day are all allowed');
});

test('the eligible amount is the lower of the cap and the stated value', async () => {
  const h = setup();
  h.db.exec('UPDATE perks SET value_cents = 100000 WHERE id = 1');
  assert.equal((await h.row()).eligible.cents, 100_000);
  h.db.exec('UPDATE perks SET value_cents = NULL WHERE id = 1');
  assert.equal((await h.row()).eligible.cents, 300_000);
});

test('nobody reads, reports on or corrects another person’s claim, and only a reviewer decides', async () => {
  const h = setup();
  const sent = await h.usage();
  // FOUNDER_B is in the same venture; the claim is still FOUNDER's own.
  for (const who of [FOUNDER_B, FREE_FOUNDER, PARTNER, INVESTOR]) {
    is(await h.usage('c-terms', USED, who), 404, 'claim_not_found');
    is(await h.correct({ field: 'used', value: 1, reason: 'x' }, who), 404, 'claim_not_found');
    assert.deepEqual([(await h.value(who)).items, (await h.value(who)).totals.verified_use.cents], [[], null]);
    assert.equal((await h.call('GET', '/admin/use-reports', who)).status, 403);
    assert.equal((await h.decide(sent.body.report.uid, { decision: 'verify' }, who)).status, 403);
  }
  is(await h.usage('nope'), 404, 'claim_not_found');
  assert.deepEqual(states(h.db), ['usage:waiting']);
});

test('a report names a venture its sender runs, and never another of theirs', async () => {
  const h = setup();
  is(await h.usage('c-old'), 400, 'project_required');
  is(await h.usage('c-old', { ...USED, project_id: FOREIGN }), 404, 'project_not_found');
  is(await h.usage('c-old', { ...USED, project_id: '100' }), 404, 'project_not_found');
  is(await h.usage('c-terms', { ...USED, project_id: OTHER_VENTURE }), 409, 'other_venture');
  assert.equal((await h.usage('c-terms', { ...USED, project_id: VENTURE })).status, 201);
  // Someone who has left the venture no longer reports for it.
  h.db.prepare('UPDATE projects SET founder_id = 999 WHERE id = ?').run(VENTURE);
  h.db.exec('DELETE FROM perk_use_reports');
  is(await h.usage(), 404, 'project_not_found');
});

test('a venture is written on an older claim only when its report is verified', async () => {
  const h = setup();
  const sent = await h.usage('c-old', { ...USED, project_id: OTHER_VENTURE });
  const on = () => h.db.prepare("SELECT project_id FROM perk_claims WHERE uid = 'c-old'").get()!.project_id;
  assert.equal(on(), null);
  await h.decide(sent.body.report.uid, { decision: 'reject', note: 'Wrong period' });
  assert.equal(on(), null);
  await h.verified('c-old', { ...USED, project_id: OTHER_VENTURE });
  assert.equal(on(), OTHER_VENTURE);
  assert.equal(h.db.prepare("SELECT project_id FROM perk_claims WHERE uid = 'c-terms'").get()!.project_id, VENTURE, 'the other claim keeps its own');
});

test('a second claim of one offer for one venture is held and cannot be verified', async () => {
  const h = setup();
  // FOUNDER_B claimed the same offer before ventures were recorded, for the venture both of them run.
  addClaim(h.db, 'c-second', { user_id: FOUNDER_B });
  const sent = await h.usage('c-second', { ...USED, project_id: VENTURE }, FOUNDER_B);
  assert.equal(sent.status, 201);
  assert.deepEqual((await h.queue()).map((x: any) => x.state), ['duplicate']);
  const before = stored(h.db);
  is(await h.decide(sent.body.report.uid), 409, 'duplicate_redemption');
  assert.equal(stored(h.db), before, 'a held report changes nothing');
  assert.equal((await h.decide(sent.body.report.uid, { decision: 'reject', note: 'Second claim' })).status, 200);
  // A revoked claim does not hold the other one, and neither does another offer or another venture.
  h.db.exec("UPDATE perk_claims SET status = 'revoked' WHERE uid = 'c-terms'");
  addClaim(h.db, 'c-seats', { perk_id: 2, user_id: FOUNDER_B, project_id: VENTURE });
  addClaim(h.db, 'c-elsewhere', { user_id: FREE_FOUNDER, project_id: FOREIGN });
  const again = await h.usage('c-second', { ...USED, project_id: VENTURE }, FOUNDER_B);
  assert.deepEqual((await h.queue()).map((x: any) => x.state), ['waiting']);
  assert.equal((await h.decide(again.body.report.uid)).status, 200);
});

test('two older claims naming one venture leave one verified', async () => {
  const h = setup();
  addClaim(h.db, 'c-b', { perk_id: 2, user_id: FOUNDER_B });
  const mine = (await h.usage('c-old', { ...USED, project_id: VENTURE })).body.report.uid;
  const theirs = (await h.usage('c-b', { ...USED, project_id: VENTURE }, FOUNDER_B)).body.report.uid;
  // The first is verified between the second decision's read and its write.
  h.hooks.beforeBatch = (db: any) => {
    db.exec(`UPDATE perk_use_reports SET status = 'verified' WHERE uid = '${mine}'; UPDATE perk_claims SET project_id = ${VENTURE} WHERE uid = 'c-old'`);
  };
  is(await h.decide(theirs), 409, 'duplicate_redemption');
  assert.deepEqual(states(h.db), ['usage:verified', 'usage:waiting']);
  assert.equal(h.db.prepare("SELECT project_id FROM perk_claims WHERE uid = 'c-b'").get()!.project_id, null);
});

test('one report waits at a time, and a rejected one makes room', async () => {
  const h = setup();
  const [a, b] = await Promise.all([h.usage(), h.usage('c-terms', { ...USED, used_cents: 70_000 })]);
  assert.deepEqual([a.status, b.status].sort(), [201, 409]);
  is(a.status === 409 ? a : b, 409, 'report_waiting');
  const uid = (a.status === 201 ? a : b).body.report.uid;
  is(await h.decide(uid, { decision: 'reject' }), 400, 'note_required');
  is(await h.decide(uid, { decision: 'reject', note: 'x'.repeat(1001) }), 400, 'note_required');
  is(await h.decide(uid, { decision: 'approve' }), 400, 'bad_decision');
  is(await h.decide('nope'), 404, 'report_not_found');
  assert.equal((await h.decide(uid, { decision: 'reject', note: 'The statement shows less' })).status, 200);
  assert.deepEqual([(await h.row()).verified_use.state, (await h.usage()).status], ['not_recorded', 201]);
});

test('a newer report replaces the verified figure only when it is verified itself', async () => {
  const h = setup();
  await h.verified();
  const next = await h.usage('c-terms', { ...USED, used_cents: 90_000, avoided_cents: 80_000 });
  const x = await h.row();
  assert.deepEqual([x.verified_use, x.disputed, x.waiting.used_cents], [{ cents: 60_000, state: 'verified' }, false, 90_000]);
  assert.equal((await h.decide(next.body.report.uid)).status, 200);
  assert.deepEqual([states(h.db), (await h.row()).verified_use.cents], [['usage:superseded', 'usage:verified'], 90_000]);
  // Another claim's verified figure is not touched.
  await h.verified('c-old', { ...USED, project_id: VENTURE });
  assert.deepEqual([(await h.row()).verified_use.cents, (await h.row('c-old')).verified_use.cents], [90_000, 60_000]);
});

test('a correction of a figure replaced meanwhile is not sent', async () => {
  const h = setup();
  await h.verified();
  const prepare = h.db.prepare.bind(h.db);
  let landed = false;
  // Between the read of the verified figure and the insert, a newer one is verified in its place.
  (h.db as any).prepare = (sql: string) => {
    if (!landed && sql.startsWith('INSERT INTO perk_use_reports')) { landed = true; h.db.exec("UPDATE perk_use_reports SET status = 'superseded'"); }
    return prepare(sql);
  };
  is(await h.correct({ field: 'used', value: 70_000, reason: 'The statement shows more' }), 409, 'figure_changed');
  assert.deepEqual([landed, states(h.db)], [true, ['usage:superseded']]);
});

test('a correction leaves the figure as it is, marked disputed, until a reviewer decides', async () => {
  const h = setup();
  is(await h.correct({ field: 'used', value: 70_000, reason: 'The statement shows more' }), 409, 'nothing_verified');
  await h.verified();
  for (const [body, field] of [
    [{ field: 'expiry', value: 1, reason: 'x' }, 'field'], [{ field: 'used', value: 70_000, reason: ' ' }, 'reason'],
    [{ field: 'used', value: 70_000, reason: 'x'.repeat(1001) }, 'reason'], [{ field: 'used', value: 'unknown', reason: 'x' }, 'value'],
    [{ field: 'used', value: 60_000, reason: 'x' }, 'value'], [{ field: 'used', value: 300_001, reason: 'x' }, 'value'],
    [{ field: 'used', value: 0, reason: 'x' }, 'avoided_cents'], [{ field: 'avoided', value: -1, reason: 'x' }, 'value'],
    [{ field: 'used', value: 70_000, reason: 'x', evidence_url: 'ftp://x.example' }, 'evidence_url'],
  ] as const) {
    const r = await h.correct(body);
    assert.deepEqual([r.status, r.body.error, r.body.field], [400, 'report_invalid', field], JSON.stringify(body));
  }
  const sent = await h.correct({ field: 'used', value: 70_000, reason: ' The statement shows more ' });
  assert.deepEqual([sent.status, sent.body.report.reason, sent.body.report.asked_field], [201, 'The statement shows more', 'used']);
  const x = await h.row();
  assert.deepEqual([x.verified_use, x.disputed], [{ cents: 60_000, state: 'verified' }, true]);
  is(await h.correct({ field: 'avoided', value: 1, reason: 'x' }), 409, 'report_waiting');
  const [q] = await h.queue();
  assert.deepEqual([q.state, q.recorded, q.used_cents, q.avoided_cents, q.used_from], ['disputed', { used_cents: 60_000, avoided_cents: 45_000, avoided_unknown: false }, 70_000, 45_000, USED.used_from]);
  await h.decide(sent.body.report.uid);
  assert.deepEqual([(await h.row()).verified_use.cents, (await h.row()).avoided_expense.cents, (await h.row()).disputed], [70_000, 45_000, false]);
  const cost = await h.correct({ field: 'avoided', value: 'unknown', reason: 'The quote was withdrawn' });
  await h.decide(cost.body.report.uid);
  assert.deepEqual([(await h.row()).verified_use.cents, (await h.row()).avoided_expense], [70_000, { cents: null, state: 'unknown' }]);
  is(await h.correct({ field: 'avoided', value: 'unknown', reason: 'x' }), 400, 'report_invalid');
});

test('two decisions at once leave one, and the loser changes nothing', async () => {
  const outcomes: [string, any, any][] = [
    ['verified', { decision: 'verify' }, { decision: 'reject', note: 'no' }], ['rejected', { decision: 'reject', note: 'no' }, { decision: 'verify' }],
    ['verified', { decision: 'verify' }, { decision: 'verify' }], ['rejected', { decision: 'reject', note: 'no' }, { decision: 'reject', note: 'no' }],
  ];
  for (const [status, first, second] of outcomes) {
    const h = setup();
    await h.verified();
    const uid = (await h.usage('c-terms', { ...USED, used_cents: 90_000 })).body.report.uid;
    assert.equal((await h.decide(uid, first)).status, 200);
    const before = stored(h.db);
    is(await h.decide(uid, second, ADMIN_B), 409, 'not_open');
    assert.equal(stored(h.db), before);
    assert.equal(states(h.db)[1], `usage:${status}`);
  }
  // The rejection lands between the verifying read and its write: the older figure must stand.
  const h = setup();
  await h.verified();
  const uid = (await h.usage('c-terms', { ...USED, used_cents: 90_000 })).body.report.uid;
  h.hooks.beforeBatch = (db: any) => db.exec(`UPDATE perk_use_reports SET status = 'rejected' WHERE uid = '${uid}'`);
  is(await h.decide(uid), 409, 'not_open');
  assert.deepEqual([states(h.db), (await h.row()).verified_use.cents], [['usage:verified', 'usage:rejected'], 60_000]);
});

test('a claim revoked, or a venture deleted, before the decision is not verified', async () => {
  const h = setup();
  const uid = (await h.usage()).body.report.uid;
  h.hooks.beforeBatch = (db: any) => db.exec("UPDATE perk_claims SET status = 'revoked' WHERE uid = 'c-terms'");
  is(await h.decide(uid), 409, 'claim_revoked');
  is(await h.usage(), 409, 'claim_revoked');
  is(await h.correct({ field: 'used', value: 1, reason: 'x' }), 409, 'claim_revoked');
  const gone = setup();
  const id = (await gone.usage()).body.report.uid;
  gone.db.exec('UPDATE perk_use_reports SET project_id = NULL');
  is(await gone.decide(id), 409, 'project_missing');
  assert.deepEqual([states(h.db), states(gone.db)], [['usage:waiting'], ['usage:waiting']]);
});

test('a reviewer does not decide a report they sent', async () => {
  const h = setup();
  const uid = (await h.usage()).body.report.uid;
  h.db.prepare('UPDATE perk_use_reports SET created_by_user_id = ?').run(ADMIN);
  assert.equal((await h.queue())[0].can_decide, false);
  is(await h.decide(uid), 403, 'own_report');
  assert.equal((await h.decide(uid, { decision: 'verify' }, ADMIN_B)).status, 200);
});

test('the queue shows what is asked beside what is recorded, oldest first', async () => {
  const h = setup();
  await h.usage('c-terms', { ...USED, avoided_cents: 'unknown' });
  await h.usage('c-old', { ...USED, project_id: OTHER_VENTURE });
  const q = await h.queue();
  assert.deepEqual(q.map((x: any) => [x.perk.uid, x.venture.name, x.state, x.eligible_cents, x.claim.terms_version, x.recorded, x.can_decide]), [
    ['cloud', 'Venture A', 'unknown_cost', 300_000, 3, null, true], ['seats', 'Venture B', 'waiting', null, null, null, true]]);
  assert.equal((await h.call('GET', '/admin/use-reports?page=0', ADMIN)).status, 400);
});

test('marking a code redeemed verifies nothing, and verifying redeems nothing', async () => {
  const h = setup();
  h.db.exec("UPDATE perk_claims SET code = 'AXAL-1' WHERE uid = 'c-terms'");
  assert.equal((await h.call('POST', '/partner/cloud/redeem', PARTNER, { code: 'AXAL-1' })).status, 200);
  assert.equal((await h.row()).verified_use.state, 'not_recorded');
  await h.verified('c-old', { ...USED, project_id: VENTURE });
  assert.equal(h.db.prepare("SELECT status FROM perk_claims WHERE uid = 'c-old'").get()!.status, 'issued');
});

test('the founder is told the outcome, with the reason when it was rejected', async () => {
  const h = setup();
  const uid = (await h.usage()).body.report.uid;
  await h.decide(uid, { decision: 'reject', note: 'The statement shows less' });
  await h.verified();
  const told = h.db.prepare("SELECT user_id, title, body FROM notifications_inbox WHERE type = 'perk_use_decided' ORDER BY id").all().map((x: any) => ({ ...x }));
  assert.deepEqual(told, [
    { user_id: FOUNDER, title: 'Your reported use was not accepted', body: 'Offer cloud: The statement shows less' },
    { user_id: FOUNDER, title: 'Your reported use was verified', body: 'Offer cloud' }]);
});
