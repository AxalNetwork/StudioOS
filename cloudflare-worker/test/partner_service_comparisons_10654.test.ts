/**
 * D10654 part 2 (#10654): service comparisons. The arithmetic against the board's worked example, then the real routes
 * on the migrated schema: who may read, decide and write, what a buyer would see, and the four commercial records.
 * Every firm, buyer, person and amount is made up.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { SignJWT } from 'jose';
import { openSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import router from '../src/routes/partner_service_comparisons.ts';
import { atCaseCounts, evaluate } from '../src/services/serviceQualification.ts';
import { recordEvent, saveVersion } from '../src/services/serviceComparisons.ts';

const BASE = '/api/partner/service-comparisons';
const app = new Hono().route(BASE, router);
const SECRET = ['unit', 'test', '10654', 'synthetic', 'seed'].join('-');
const SELLER = 801, APPROVER = 802, COLLEAGUE = 803, OTHER_FIRM = 804, FOUNDER = 805, GONE = 806, NO_FIRM = 807;
const COST_MARK = 'PRIVATE_COST_MARK', DAY = '2026-10-28';

const usd = (cents: number | null, over = {}) => ({ cents, currency: cents === null ? null : 'USD', source: 'Interview', date: DAY, ...over });
const hrs = (hours: number | null, over = {}) => ({ hours, source: 'Interview', date: DAY, ...over });
const scope = (over = {}): any => ({ baseline_hours: hrs(10), setup_hours: hrs(24), external_cash_now: usd(15000), external_cash_assisted: usd(0), one_time_cash: usd(120000),
  retained: [{ step: 'Read the draft', who: 'Finance lead', ...hrs(2) }, { step: 'Sign off', who: null, ...hrs(1) }], ...over });
const costLines = (cents = [22000, 6000, 2500, 4000, 3500], over = {}): any => ({ delivery: usd(cents[0], { source: COST_MARK }), acquisition_losses: usd(cents[1]),
  infrastructure: usd(cents[2]), support: usd(cents[3]), follow_up: usd(cents[4]), ...over });
const inputs = (over = {}): any => ({ case_count: { cases: 12, window: '12 months', source: 'Interview', date: DAY }, hourly_value: usd(9000), full: scope(), narrow: null,
  second_purchase: { criterion: 'At least 4.0 h released per case across 10 cases.', hours_per_case: 4, cases: 10 }, ...over });
let created = 0;
const body = (i: any = {}, costs: any = { full: costLines(), narrow: null }) => ({ request_id: `create-${String(++created).padStart(4, '0')}`, service_name: '[Board-pack review]', buyer_name: '[Client A]', currency: 'USD', inputs: inputs(i), costs });
/** A full scope that costs more than it is worth, and a named smaller one that does not. */
const NARROW = [{ full: scope({ baseline_hours: hrs(6) }), narrow: { ...scope({ setup_hours: hrs(0), one_time_cash: usd(0) }), label: 'Numbers only' } },
  { full: costLines(), narrow: costLines([10000, 0, 0, 0, 0]) }] as const;

/* ------------------------------------------------------------------ arithmetic */

test('the worked example: $500 a case at twelve cases, with time and cash apart', () => {
  const e = evaluate(inputs(), { full: costLines(), narrow: null }, 'USD');
  assert.equal(e.verdict, 'overlap');
  assert.deepEqual(e.figures, { hours_released_per_case: 5, hours_released_total: 60, retained_hours_per_case: 3, setup_hours_per_case: 2, cash_avoided_per_case_cents: 15000,
    one_time_cash_per_case_cents: 10000, cash_saved_per_case_cents: 5000, time_value_per_case_cents: 45000, ceiling_cents: 50000 });
  assert.equal(e.full_cost_cents, 38000);
  assert.deepEqual(e.room, { from_cents: 38000, to_cents: 50000 });
});

test('other case counts move the ceiling and the verdict, and a loss is negative', () => {
  assert.deepEqual(atCaseCounts(inputs(), { full: costLines(), narrow: null }, 'USD', [4, 8, 10, 12, 16]).map((r) => [r.cases, r.hours_released_per_case, r.ceiling_cents, r.verdict]),
    [[4, 1, -6000, 'no_viable_overlap'], [8, 4, 36000, 'no_viable_overlap'], [10, 4.6, 44400, 'overlap'], [12, 5, 50000, 'overlap'], [16, 5.5, 57000, 'overlap']]);
});

test('for a narrow scope the case counts give the smaller scope\'s figures, as the list does', () => {
  const [i, k] = NARROW;
  // The full scope alone is viable at no count here; the smaller one is at every count, with nothing to spread.
  assert.deepEqual(atCaseCounts(inputs(i), k as any, 'USD', [4, 12]).map((r) => [r.verdict, r.scope_label, r.hours_released_per_case, r.ceiling_cents, r.room]),
    [4, 12].map(() => ['narrow_scope', 'Numbers only', 7, 78000, { from_cents: 10000, to_cents: 78000 }]));
});

test('a ceiling that is not a whole cent rounds down, on both sides of zero, and time and cash still add up to it', () => {
  // One hundredth of an hour at $1 over three cases is a third of a cent, and so is a one-time cent.
  const at = (setup: number, oneTime: number) => evaluate(inputs({ case_count: { cases: 3, window: null, source: 'a', date: DAY }, hourly_value: usd(100),
    full: scope({ baseline_hours: hrs(0), retained: [{ step: 'None', who: null, ...hrs(0) }], setup_hours: hrs(setup), external_cash_now: usd(10), one_time_cash: usd(oneTime) }) }),
    { full: costLines([0, 0, 0, 0, 0]), narrow: null }, 'USD').figures!;
  assert.equal(at(0.01, 0).ceiling_cents, 9);
  assert.equal(at(0, 1).ceiling_cents, 9);
  assert.equal(at(0, 31).ceiling_cents, -1);
  for (const f of [at(0.01, 1), at(0.05, 31)]) assert.equal(f.time_value_per_case_cents + f.cash_saved_per_case_cents, f.ceiling_cents);
});

test('equal ceiling and cost is not an overlap; one cent more is', () => {
  const at = (delivery: number) => evaluate(inputs(), { full: costLines([delivery, 0, 0, 0, 0]), narrow: null }, 'USD');
  assert.equal(at(50000).verdict, 'no_viable_overlap');
  assert.equal(at(50000).room, null);
  assert.deepEqual(at(49999).room, { from_cents: 49999, to_cents: 50000 });
});

test('the smaller scope counts only when the full one has no overlap', () => {
  const [i, k] = NARROW;
  const e = evaluate(inputs(i), k as any, 'USD');
  assert.equal(e.verdict, 'narrow_scope');
  assert.equal(e.room, null);
  assert.deepEqual([e.narrow!.label, e.narrow!.room], ['Numbers only', { from_cents: 10000, to_cents: 78000 }]);
  assert.deepEqual([evaluate(inputs({ narrow: i.narrow }), k as any, 'USD').verdict, evaluate(inputs({ narrow: i.narrow }), k as any, 'USD').narrow], ['overlap', null]);
  assert.equal(evaluate(inputs(i), { full: costLines(), narrow: costLines([90000, 0, 0, 0, 0]) }, 'USD').verdict, 'no_viable_overlap');
});

test('no figure at all for a blank, zero, undated or mixed-currency input, and each one is named', () => {
  const faults = (i: any, k: any = costLines()) => {
    const e = evaluate(inputs(i), { full: k, narrow: null }, 'USD');
    assert.deepEqual([e.verdict, e.figures, e.full_cost_cents, e.room], ['no_recommendation', null, null, null]);
    return e.faults.map((f) => [f.field, f.problem]);
  };
  const n = (cases: number | null) => ({ case_count: { cases, window: null, source: 'a', date: DAY } });
  assert.deepEqual(faults(n(0)), [['case_count', 'zero']]);
  assert.deepEqual(faults(n(-3)), [['case_count', 'zero']]);
  assert.deepEqual(faults(n(null)), [['case_count', 'not_recorded']]);
  assert.deepEqual(faults({ hourly_value: usd(null) }), [['hourly_value', 'not_recorded']]);
  assert.deepEqual(faults({ full: scope({ setup_hours: hrs(null), one_time_cash: usd(120000, { currency: 'EUR' }) }) }), [['setup_hours', 'not_recorded'], ['one_time_cash', 'currency']]);
  assert.deepEqual(faults({ full: scope({ retained: [] }) }), [['retained', 'not_recorded']]);
  assert.deepEqual(faults({ full: scope({ baseline_hours: hrs(10, { source: null }), external_cash_now: usd(1, { date: null }) }) }), [['baseline_hours', 'source_missing'], ['external_cash_now', 'date_missing']]);
  assert.deepEqual(faults({}, costLines(undefined, { support: usd(null), follow_up: usd(1, { currency: 'GBP' }) })), [['support', 'not_recorded'], ['follow_up', 'currency']]);
});

test('an unfinished smaller scope blocks a verdict only when the full scope needs it', () => {
  const narrow = { ...scope({ setup_hours: hrs(null) }), label: 'Smaller' };
  assert.equal(evaluate(inputs({ narrow }), { full: costLines(), narrow: costLines() }, 'USD').verdict, 'overlap');
  const e = evaluate(inputs({ ...NARROW[0], narrow }), { full: costLines(), narrow: costLines() }, 'USD');
  assert.deepEqual([e.verdict, e.figures, e.faults.map((f) => [f.scope, f.field])], ['no_recommendation', null, [['narrow', 'setup_hours']]]);
});

/* ------------------------------------------------------------------ the routes */

function fixture(t: any) {
  const db = openSchema();
  t.after(() => db.close());
  db.exec(`INSERT INTO partners(id,name,email) VALUES(51,'[Firm A]','firm-a@example.test'),(52,'[Firm B]','firm-b@example.test');
    INSERT INTO founders(id,name,email) VALUES(61,'[Client A]','client-a@example.test'),(62,'[Client B]','client-b@example.test');
    INSERT INTO users(id,email,name,role,partner_id,founder_id,is_active) VALUES (801,'s@example.test','[Seller]','partner',51,NULL,1),(802,'a@example.test','[Approver]','partner',51,NULL,1),
      (803,'c@example.test','[Colleague]','partner',51,NULL,1),(804,'o@example.test','[Other firm]','partner',52,NULL,1),(805,'f@example.test','[Client]','founder',NULL,61,1),
      (806,'g@example.test','[Gone]','partner',51,NULL,0),(807,'n@example.test','[No firm]','partner',NULL,NULL,1);
    INSERT INTO projects(id,uid,name,founder_id) VALUES(71,'venture-a','A',61);`);
  const engagement = (id: number, founder = 61, partner = 51, at = '2026-11-06 09:00:00', status = 'accepted', price = 5760) => db.exec(`INSERT INTO engagements(id,uid,need_id,quote_id,partner_id,founder_id,project_id,price,status,created_at)
    VALUES(${id},'eng-${id}',1,${id},${partner},${founder},71,${price},'${status}','${at}')`);
  const env: any = { DB: d1Over(db), JWT_SECRET: SECRET, ENVIRONMENT: 'development' };
  async function req(path: string, opts: { method?: string; body?: any; who?: number; support?: boolean; company?: number } = {}) {
    const token = await new SignJWT({ user_id: opts.who ?? SELLER, role: 'partner', ...(opts.support ? { impersonated_by: 9000 } : {}) })
      .setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
    const res = await app.request(BASE + (path === '/' ? '' : path), { method: opts.method ?? (opts.body ? 'POST' : 'GET'), headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...(opts.company ? { 'X-Company-Id': String(opts.company) } : {}) },
      ...(opts.body ? { body: JSON.stringify(opts.body) } : {}) }, env);
    const text = await res.text();
    return { status: res.status, body: JSON.parse(text), text };
  }
  const ok = async (p: ReturnType<typeof req>, status = 200) => { const r = await p; assert.equal(r.status, status, r.text); return r.body; };
  const create = async (i: any = {}, k?: any) => (await ok(req('/', { body: body(i, k) }), 201)).uid as string;
  let seq = 0;
  const decide = (uid: string, action: string, over: any = {}, who = SELLER) => req(`/${uid}/decisions`, { who, body: { action, version: 1, request_id: `request-${String(++seq).padStart(4, '0')}`, ...over } });
  const ask = (uid: string, over: any = {}) => decide(uid, 'request', { price_cents: 48000, approver_user_id: APPROVER, ...over });
  /** Puts a version's decisions on a fixed day, before the engagements above. They are append-only, so the trigger is lifted for it. */
  const decidedOn = (uid: string, version: number, at: string) => {
    const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'service_comparison_events_append_only'").get() as any;
    db.exec('DROP TRIGGER service_comparison_events_append_only');
    db.prepare(`UPDATE service_comparison_events SET recorded_at = ? WHERE version_id = (SELECT v.id FROM service_comparison_versions v JOIN service_comparisons c ON c.id = v.comparison_id WHERE c.uid = ? AND v.version = ?)`).run(at, uid, version);
    db.exec(sql);
  };
  const approve = async (uid: string, version = 1, at = '2026-11-05 12:00:00') => {
    await ok(ask(uid, { version }), 201); await ok(decide(uid, 'approve', { version }, APPROVER), 201); decidedOn(uid, version, at);
  };
  const approved = async (i: any = {}, k?: any) => { const uid = await create(i, k); await approve(uid); return uid; };
  const sell = (uid: string, kind: string, engagement_id: number, version = 1) => req(`/${uid}/sales`, { body: { kind, version, engagement_id } });
  const report = (uid: string, delivered_cases: number, as_of: string) => req(`/${uid}/progress`, { body: { delivered_cases, measured_cases: 0, source: 'Case log', as_of } });
  const record = async () => (await ok(req('/commercial'))).records[0];
  const revise = (uid: string, expected = 1, i: any = {}) => req(`/${uid}/versions`, { body: { ...body(i), expected_version: expected } });
  const count = (table: string) => Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as any).n);
  return { db, env, req, ok, create, decide, ask, approve, approved, revise, engagement, sell, report, record, count };
}
const code = (r: { status: number; body: any }) => [r.status, r.body.error];

test('a comparison is stored as sent, and the list, the page and the case counts agree', async (t) => {
  const f = fixture(t), uid = await f.create();
  const v = await f.ok(f.req(`/${uid}`));
  assert.deepEqual([v.inputs, v.costs, v.currency, v.saved_by, v.state], [inputs(), { full: costLines(), narrow: null }, 'USD', '[Seller]', 'open']);
  assert.deepEqual(v.at_case_counts.map((r: any) => r.cases), [4, 8, 10, 12, 16]);
  const tried = await f.ok(f.req(`/${uid}?version=1&cases=20`));
  assert.deepEqual([tried.at_case_counts.at(-1), tried.evaluation, tried.inputs.case_count.cases],
    [{ cases: 20, verdict: 'overlap', scope_label: null, hours_released_per_case: 5.8, ceiling_cents: 61200, room: { from_cents: 38000, to_cents: 61200 } }, v.evaluation, 12]);
  for (const cases of ['0', '-1', '1.5', 'x', '1000001']) assert.deepEqual(code(await f.req(`/${uid}?cases=${cases}`)), [400, 'invalid_input']);
  const [row] = (await f.ok(f.req('/'))).comparisons;
  assert.deepEqual([row.uid, row.version, row.cases, row.verdict, row.ceiling_cents, row.full_cost_cents, row.room, row.state], [uid, 1, 12, 'overlap', 50000, 38000, v.evaluation.room, 'open']);
});

test('only the firm reads or writes its comparisons, and a support session never writes', async (t) => {
  const f = fixture(t), uid = await f.create();
  for (const path of [`/${uid}`, `/${uid}/preview`]) assert.deepEqual(code(await f.req(path, { who: OTHER_FIRM })), [404, 'comparison_not_found']);
  for (const [path, b] of [['versions', { ...body(), expected_version: 1 }], ['decisions', { action: 'decline', version: 1, reason: 'x', request_id: 'request-other' }],
    ['sales', { kind: 'pilot', version: 1, engagement_id: 1 }], ['progress', { delivered_cases: 1, measured_cases: 0, source: 'x', as_of: DAY }]] as const) {
    assert.deepEqual(code(await f.req(`/${uid}/${path}`, { who: OTHER_FIRM, body: b })), [404, 'comparison_not_found'], path);
    assert.deepEqual(code(await f.req(`/${uid}/${path}`, { support: true, body: b })), [403, 'support_read_only'], path);
  }
  assert.deepEqual((await f.ok(f.req('/', { who: OTHER_FIRM }))).comparisons, []);
  for (const path of ['/', '/commercial', '/approvers', `/${uid}`]) assert.equal((await f.req(path, { who: FOUNDER })).status, 403, path);
  for (const [path, b] of [[`/${uid}`], [`/${uid}/preview`], [`/${uid}/versions`, { ...body(), expected_version: 1 }], [`/${uid}/decisions`, { action: 'decline', version: 1, reason: 'x', request_id: 'request-other' }],
    [`/${uid}/sales`, { kind: 'pilot', version: 1, engagement_id: 1 }], [`/${uid}/progress`, { delivered_cases: 1, measured_cases: 0, source: 'x', as_of: DAY }]] as [string, any?][]) {
    assert.deepEqual([(await f.req(path, { who: FOUNDER, body: b })).status, (await f.req(path, { who: NO_FIRM, body: b })).status, (await f.req(path, { who: GONE, body: b })).status], [403, 400, 401], path);
    assert.equal((await app.request(BASE + path, { method: b ? 'POST' : 'GET' }, f.env)).status, 401, path);
  }
  assert.deepEqual([f.count('service_comparison_events'), f.count('service_comparison_sales')], [0, 0]);
  assert.equal((await f.ok(f.req(`/${uid}`, { support: true }))).uid, uid);
  assert.equal(f.count('service_comparison_versions'), 1);
});

test('the buyer preview holds no cost, verdict, margin, ceiling or approver', async (t) => {
  const f = fixture(t), uid = await f.create();
  await f.ok(f.ask(uid), 201);
  const p = await f.req(`/${uid}/preview`);
  assert.deepEqual(Object.keys(p.body).sort(), ['assumptions', 'buyer_name', 'cash', 'currency', 'price', 'saved_at', 'scope_label', 'second_purchase', 'service_name', 'time', 'version']);
  assert.doesNotMatch(p.text, new RegExp(`${COST_MARK}|38000|50000|45000|verdict|overlap|margin|ceiling|delivery|acquisition|infrastructure|support|follow_up|Approver|Seller`, 'i'));
  // The firm's own targets stay with the firm; the buyer reads the sentence.
  assert.deepEqual(p.body.second_purchase, { criterion: 'At least 4.0 h released per case across 10 cases.' });
  assert.deepEqual(p.body.price, { per_case_cents: 48000, total_cents: 576000, approved: false });
  assert.deepEqual([p.body.time.released_per_case, p.body.time.released_total, p.body.cash.saved_per_case_cents], [5, 60, 5000]);
  await f.ok(f.decide(uid, 'approve', {}, APPROVER), 201);
  assert.equal((await f.ok(f.req(`/${uid}/preview`))).price.approved, true);
});

test('a narrow scope previews the smaller scope, and nothing viable previews nothing', async (t) => {
  const f = fixture(t), uid = await f.create(...NARROW);
  const p = await f.ok(f.req(`/${uid}/preview`));
  assert.deepEqual([p.scope_label, p.time.baseline_hours, p.price], ['Numbers only', 10, null]);
  for (const i of [{ case_count: { cases: 0, window: null, source: 'a', date: DAY } }, { full: scope({ baseline_hours: hrs(3) }) }]) {
    const none = await f.create(i);
    assert.deepEqual(code(await f.req(`/${none}/preview`)), [409, 'nothing_to_offer']);
    assert.deepEqual(code(await f.ask(none)), [409, 'no_verdict_to_approve']);
    await f.ok(f.decide(none, 'decline', { reason: 'Too few cases' }), 201);
  }
});

test('a request locks the version until it is withdrawn or answered, and only the named approver answers', async (t) => {
  const f = fixture(t), uid = await f.create();
  const asked = await f.ok(f.ask(uid), 201);
  assert.deepEqual([asked.state, asked.approver, asked.price_cents, asked.you_approve], ['requested', '[Approver]', 48000, false]);
  assert.equal((await f.ok(f.req(`/${uid}`, { who: APPROVER }))).you_approve, true);
  assert.deepEqual([(await f.ok(f.req('/', { who: APPROVER }))).comparisons[0].awaiting_you, (await f.ok(f.req('/'))).comparisons[0].awaiting_you], [true, false]);
  assert.deepEqual(code(await f.revise(uid)), [409, 'version_locked']);
  assert.deepEqual(code(await f.decide(uid, 'decline', { reason: 'x' })), [409, 'version_locked']);
  for (const who of [SELLER, COLLEAGUE]) for (const a of ['approve', 'refuse']) assert.deepEqual(code(await f.decide(uid, a, { reason: 'x' }, who)), [403, 'not_the_approver']);
  assert.equal((await f.ok(f.decide(uid, 'withdraw'), 201)).state, 'open');
  assert.deepEqual(code(await f.decide(uid, 'approve', {}, APPROVER)), [409, 'nothing_waiting']);
  await f.ok(f.ask(uid, { price_cents: 40000 }), 201);
  const done = await f.ok(f.decide(uid, 'approve', {}, APPROVER), 201);
  assert.deepEqual([done.state, done.price_cents], ['approved', 40000]);
  assert.deepEqual(done.history.map((h: any) => [h.kind, h.by, h.price_cents]).reverse(),
    [['requested', '[Seller]', 48000], ['withdrawn', '[Seller]', null], ['requested', '[Seller]', 40000], ['approved', '[Approver]', 40000]]);
  assert.deepEqual(code(await f.ask(uid)), [409, 'already_decided']);
});

test('an approver is an active colleague, and the price stays between cost and ceiling', async (t) => {
  const f = fixture(t), uid = await f.create();
  assert.deepEqual((await f.ok(f.req('/approvers'))).approvers.map((p: any) => p.id), [APPROVER, COLLEAGUE]);
  assert.deepEqual(code(await f.ask(uid, { approver_user_id: SELLER })), [403, 'cannot_approve_own']);
  for (const who of [OTHER_FIRM, FOUNDER, GONE, 99999]) assert.deepEqual(code(await f.ask(uid, { approver_user_id: who })), [403, 'approver_not_in_firm']);
  for (const price of [37999, 50001]) assert.deepEqual(code(await f.ask(uid, { price_cents: price })), [409, 'price_outside_room']);
  for (const price of [38000, 50000]) { await f.ok(f.ask(uid, { price_cents: price }), 201); await f.ok(f.decide(uid, 'withdraw'), 201); }
  assert.deepEqual(code(await f.ask(uid, { price_cents: null })), [400, 'invalid_input']);
  const narrow = await f.create(...NARROW);
  assert.deepEqual(code(await f.ask(narrow, { price_cents: 9999 })), [409, 'price_outside_room']);
  await f.ok(f.ask(narrow, { price_cents: 60000 }), 201);
});

test('a new version keeps the old one readable and carries no approval over', async (t) => {
  const f = fixture(t), uid = await f.approved();
  const v2 = await f.ok(f.revise(uid, 1, { full: scope({ setup_hours: hrs(12) }) }), 201);
  assert.deepEqual([v2.version, v2.state, v2.price_cents, v2.versions.map((v: any) => [v.version, v.state])], [2, 'open', null, [[2, 'open'], [1, 'approved']]]);
  const v1 = await f.ok(f.req(`/${uid}?version=1`));
  assert.deepEqual([v1.inputs.full.setup_hours.hours, v1.state, v1.evaluation.figures.ceiling_cents], [24, 'approved', 50000]);
  assert.deepEqual(code(await f.revise(uid, 1)), [409, 'comparison_changed']);
  assert.deepEqual(code(await f.ask(uid, { version: 1 })), [409, 'comparison_changed']);
  for (const v of ['3', '0', 'x']) assert.deepEqual(code(await f.req(`/${uid}?version=${v}`)), [404, 'version_not_found']);
  assert.throws(() => f.db.exec("UPDATE service_comparison_versions SET inputs_json = '{}'"), /frozen/);
  assert.throws(() => f.db.exec("UPDATE service_comparison_costs SET costs_json = '{}'"), /frozen/);
  assert.throws(() => f.db.exec("UPDATE service_comparison_events SET reason = 'x'"), /append_only/);
});

test('a write that lost the race changes nothing', async (t) => {
  const f = fixture(t), uid = await f.create();
  const { id, vid } = f.db.prepare('SELECT c.id, v.id AS vid FROM service_comparisons c JOIN service_comparison_versions v ON v.comparison_id = c.id').get() as any;
  await f.ok(f.ask(uid), 201);
  const seen = { comparisonId: id, latest: 1, lastEventId: 0 };
  const { service_name, buyer_name, ...v } = body();
  const event = { versionId: vid, kind: 'declined' as const, price_cents: null, reason: 'late', approver_user_id: null, actor_user_id: SELLER, request_id: 'request-late', request_sha256: 'a'.repeat(64) };
  assert.equal(await recordEvent(f.env, seen, event), false);
  assert.equal(await saveVersion(f.env, seen, SELLER, v), false);
  const last = Number((f.db.prepare('SELECT MAX(id) AS id FROM service_comparison_events').get() as any).id);
  await f.ok(f.decide(uid, 'withdraw'), 201);
  await f.ok(f.revise(uid), 201);
  assert.equal(await recordEvent(f.env, { ...seen, lastEventId: last + 1 }, event), false, 'a decision on an old version');
  assert.equal(await saveVersion(f.env, { ...seen, lastEventId: last + 1 }, SELLER, v), false, 'a version after an old one');
  assert.deepEqual([f.count('service_comparison_events'), f.count('service_comparison_versions'), f.count('service_comparison_costs')], [2, 2, 2]);
});

test('sending one decision twice records it once, and a request id is not reused', async (t) => {
  const f = fixture(t), uid = await f.create(), other = await f.create();
  await f.ok(f.ask(uid, { request_id: 'request-same' }), 201);
  assert.equal((await f.ok(f.ask(uid, { request_id: 'request-same' }))).state, 'requested');
  // The twin arrives and finishes just before the first one writes.
  const approve = () => f.decide(uid, 'approve', { request_id: 'request-twin' }, APPROVER);
  const prepare = f.env.DB.prepare.bind(f.env.DB);
  let twin: any = null;
  f.env.DB.prepare = (sql: string) => {
    const stmt = prepare(sql);
    if (twin || !sql.startsWith('INSERT INTO service_comparison_events')) return stmt;
    return { bind: (...v: any[]) => { const bound = stmt.bind(...v); return { run: async () => { twin = {}; twin = await approve(); return bound.run(); } }; } };
  };
  const first = await approve();
  assert.deepEqual([[twin.status, twin.body.state], [first.status, first.body.state]], [[201, 'approved'], [200, 'approved']]);
  assert.equal(f.count('service_comparison_events'), 2);
  assert.deepEqual(code(await f.ask(uid, { request_id: 'request-same', price_cents: 41000 })), [409, 'request_id_reused']);
  assert.deepEqual(code(await f.ask(other, { request_id: 'request-same' })), [409, 'request_id_reused']);
});

test('a pilot, delivered work, cash and a repeat purchase are four records', async (t) => {
  const f = fixture(t), uid = await f.approved();
  f.engagement(1); f.engagement(2, 61, 51, '2026-12-20 09:00:00'); f.engagement(3, 62, 51, '2026-12-20 09:00:00');
  const sell = (b: any) => f.req(`/${uid}/sales`, { body: { version: 1, ...b } });
  assert.deepEqual(code(await f.req(`/${uid}/progress`, { body: { delivered_cases: 1, measured_cases: 0, source: 'Log', as_of: DAY } })), [409, 'no_pilot']);
  assert.deepEqual(code(await sell({ kind: 'repeat', engagement_id: 2 })), [409, 'sale_not_linked']);
  let r = (await f.ok(sell({ kind: 'pilot', engagement_id: 1 }), 201)).commercial;
  assert.deepEqual(r.signed_pilot, { state: 'signed', at: '2026-11-06 09:00:00', client: '[Client A]', total_cents: 576000, currency: 'USD',
    cases: 12, approved_per_case_cents: 48000, approved_total_cents: 576000, differs_from_approved: false });
  const none = { state: 'not_recorded' };
  assert.deepEqual([r.delivered_work, r.collected_cash, r.repeat_purchase, r.recurring_from, r.buyer_acceptance], [none, none, none, null, none]);

  r = (await f.ok(f.req(`/${uid}/progress`, { body: { delivered_cases: 8, measured_cases: 8, hours_released_per_case: 4.6, source: 'Case log', as_of: '2026-12-16' } }), 201)).commercial;
  assert.deepEqual([r.delivered_work.state, r.delivered_work.cases_delivered, r.collected_cash, r.second_purchase.met, r.second_purchase.cases_to_go], ['in_progress', 8, none, false, 2]);

  f.db.exec("INSERT INTO engagement_invoices(uid,invoice_number,engagement_id,total_cents,currency,status) VALUES('inv-1','AX-1',1,576000,'USD','issued')");
  const cash = async () => (await f.ok(f.req('/commercial'))).records[0].collected_cash;
  assert.deepEqual(await cash(), { state: 'outstanding', cents: 0, outstanding_cents: 576000, currency: 'USD', at: null });
  f.db.exec("UPDATE engagement_invoices SET status = 'paid', paid_at = '2026-12-18'");
  assert.deepEqual(await cash(), { state: 'collected', cents: 576000, outstanding_cents: 0, currency: 'USD', at: '2026-12-18' });
  f.db.exec("UPDATE engagement_invoices SET status = 'void'");
  assert.deepEqual(await cash(), { state: 'void' }, 'neither cash nor the absence of an invoice');

  const progress = (over: any) => f.req(`/${uid}/progress`, { body: { delivered_cases: 10, measured_cases: 10, hours_released_per_case: 3.99, source: 'Case log', as_of: '2026-12-20', ...over } });
  for (const over of [{ measured_cases: 11 }, { measured_cases: 0 }, { hours_released_per_case: null }, { source: '' }, { as_of: null }]) assert.deepEqual(code(await progress(over)), [400, 'invalid_input']);
  assert.equal((await f.ok(progress({}), 201)).commercial.second_purchase.met, false, 'enough cases, too few hours');
  await f.ok(f.req(`/${uid}/progress`, { body: { delivered_cases: 10, measured_cases: 10, hours_released_per_case: 4, source: 'Case log', as_of: '2026-12-20' } }), 201);
  f.engagement(6, 61, 51, '2026-11-01 09:00:00');
  assert.deepEqual(code(await sell({ kind: 'repeat', engagement_id: 6 })), [409, 'sale_not_linked'], 'bought before the pilot');
  assert.deepEqual(code(await sell({ kind: 'repeat', engagement_id: 3 })), [409, 'sale_not_linked'], 'another buyer');
  assert.deepEqual(code(await sell({ kind: 'pilot', engagement_id: 2 })), [409, 'sale_not_linked'], 'a second pilot');
  r = (await f.ok(sell({ kind: 'repeat', engagement_id: 2 }), 201)).commercial;
  assert.deepEqual([r.repeat_purchase, r.recurring_from, r.second_purchase.met, r.second_purchase.cases_to_go], [{ state: 'recorded', count: 1, first_at: '2026-12-20 09:00:00' }, '2026-12-20 09:00:00', true, 0]);
  f.db.exec("UPDATE engagements SET status = 'cancelled' WHERE id = 2");
  assert.deepEqual([(await f.ok(f.req('/commercial'))).records[0].recurring_from], [null]);
  assert.deepEqual((await f.ok(f.req('/commercial', { who: OTHER_FIRM }))).records, []);
});

test('the signed amount is the engagement\'s own price, beside the approved one', async (t) => {
  const f = fixture(t), uid = await f.approved();
  f.engagement(1, 61, 51, '2026-11-06 09:00:00', 'accepted', 2999.99);
  const s = (await f.ok(f.sell(uid, 'pilot', 1), 201)).commercial.signed_pilot;
  assert.deepEqual([s.total_cents, s.currency, s.approved_per_case_cents, s.approved_total_cents, s.differs_from_approved], [299999, 'USD', 48000, 576000, true]);
  // An engagement is priced in dollars, so an approval in euros is shown and not compared.
  const eur = (v: any): any => JSON.parse(JSON.stringify(v).replaceAll('"USD"', '"EUR"'));
  const other = (await f.ok(f.req('/', { body: eur(body()) }), 201)).uid;
  await f.approve(other); f.engagement(2);
  const e = (await f.ok(f.sell(other, 'pilot', 2), 201)).commercial;
  assert.deepEqual([e.currency, e.signed_pilot.currency, e.signed_pilot.total_cents, e.signed_pilot.approved_total_cents, e.signed_pilot.differs_from_approved], ['EUR', 'USD', 576000, 576000, null]);
});

test('an engagement accepted before the version was approved is refused, as a pilot and as a repeat', async (t) => {
  const f = fixture(t), uid = await f.approved();
  f.engagement(1, 61, 51, '2026-11-05 11:59:59');
  // The same day, before noon and after it, in the form the acceptance route writes.
  f.engagement(2, 61, 51, '2026-11-05T11:59:59.000Z'); f.engagement(3, 61, 51, '2026-11-05T12:00:00.000Z');
  for (const id of [1, 2]) assert.deepEqual(code(await f.sell(uid, 'pilot', id)), [409, 'sale_not_linked'], `engagement ${id}`);
  await f.ok(f.revise(uid), 201);
  await f.approve(uid, 2, '2026-11-20 12:00:00');
  assert.deepEqual(code(await f.sell(uid, 'pilot', 3, 2)), [409, 'sale_not_linked'], 'accepted for v1, not for v2');
  await f.ok(f.sell(uid, 'pilot', 3), 201);
  f.engagement(4, 61, 51, '2026-11-10 09:00:00'); f.engagement(5, 61, 51, '2026-11-21 09:00:00');
  assert.deepEqual(code(await f.sell(uid, 'repeat', 4, 2)), [409, 'sale_not_linked'], 'a repeat of v2 from before v2');
  assert.equal((await f.ok(f.sell(uid, 'repeat', 5, 2), 201)).commercial.repeat_purchase.count, 1);
});

test('nothing repeats a cancelled pilot, and a new engagement replaces it as the pilot', async (t) => {
  const f = fixture(t), uid = await f.approved();
  f.engagement(1); f.engagement(2, 61, 51, '2026-11-20 09:00:00'); f.engagement(3, 61, 51, '2026-12-01 09:00:00'); f.engagement(4, 61, 51, '2026-12-10 09:00:00');
  await f.ok(f.sell(uid, 'pilot', 1), 201);
  await f.ok(f.sell(uid, 'repeat', 2), 201);
  f.db.exec("UPDATE engagements SET status = 'cancelled' WHERE id = 1");
  const r = await f.record();
  assert.deepEqual([r.engagement_id, r.signed_pilot.state, r.repeat_purchase, r.recurring_from, r.replaced_pilots], [1, 'cancelled', { state: 'not_recorded' }, null, []]);
  assert.deepEqual(code(await f.sell(uid, 'repeat', 3)), [409, 'sale_not_linked']);
  await f.ok(f.sell(uid, 'pilot', 3), 201);
  const n = await f.record();
  assert.deepEqual([n.engagement_id, n.signed_pilot.state, n.repeat_purchase, n.recurring_from], [3, 'signed', { state: 'not_recorded' }, null], 'a purchase from before the new pilot does not repeat it');
  assert.deepEqual(n.replaced_pilots, [{ version: 1, at: '2026-11-06 09:00:00', client: '[Client A]' }], 'the cancelled one is still told');
  assert.deepEqual(code(await f.sell(uid, 'pilot', 4)), [409, 'sale_not_linked'], 'one live pilot');
  await f.ok(f.report(uid, 2, '2026-12-05'), 201);
  assert.equal((await f.record()).delivered_work.cases_delivered, 2, 'progress is on the pilot that counts');
  assert.equal((await f.ok(f.sell(uid, 'repeat', 4), 201)).commercial.recurring_from, '2026-12-10 09:00:00');
  f.db.exec("UPDATE engagements SET status = 'cancelled' WHERE id = 3");
  assert.deepEqual([(await f.record()).engagement_id, (await f.record()).recurring_from], [3, null], 'the last cancelled pilot is the one shown');
});

test('a purchase by the first buyer does not repeat a replacement pilot of another', async (t) => {
  const f = fixture(t), uid = await f.approved();
  f.engagement(1); f.engagement(2, 61, 51, '2026-12-10 09:00:00'); f.engagement(3, 62, 51, '2026-12-01 09:00:00');
  await f.ok(f.sell(uid, 'pilot', 1), 201);
  await f.ok(f.sell(uid, 'repeat', 2), 201);
  f.db.exec("UPDATE engagements SET status = 'cancelled' WHERE id = 1");
  await f.ok(f.sell(uid, 'pilot', 3), 201);
  const r = await f.record();
  assert.deepEqual([r.signed_pilot.client, r.repeat_purchase, r.recurring_from], ['[Client B]', { state: 'not_recorded' }, null]);
});

test('recurring starts at the earliest repeat purchase, whichever was linked first', async (t) => {
  const f = fixture(t), uid = await f.approved();
  // Later on the pilot's own day, in the other form a time is stored in.
  f.engagement(1, 61, 51, '2026-11-06T09:00:00.000Z'); f.engagement(2, 61, 51, '2026-12-10 09:00:00'); f.engagement(3, 61, 51, '2026-11-06 10:00:00');
  for (const [kind, id] of [['pilot', 1], ['repeat', 2], ['repeat', 3]] as const) await f.ok(f.sell(uid, kind, id), 201);
  const r = await f.record();
  assert.deepEqual([r.repeat_purchase.count, r.recurring_from], [2, '2026-11-06 10:00:00']);
});

test('progress never goes back in time, past the pilot, or onto a cancelled one', async (t) => {
  const f = fixture(t), uid = await f.approved();
  f.engagement(1);
  await f.ok(f.sell(uid, 'pilot', 1), 201);
  await f.ok(f.report(uid, 8, '2026-12-16'), 201);
  const older = (await f.ok(f.report(uid, 3, '2026-11-10'), 201)).commercial.delivered_work;
  assert.deepEqual([older.cases_delivered, older.as_of, f.count('service_comparison_progress')], [8, '2026-12-16', 2], 'kept, and not the total so far');
  assert.equal((await f.ok(f.report(uid, 7, '2026-12-16'), 201)).commercial.delivered_work.cases_delivered, 7, 'a correction of the same day');
  const over = await f.report(uid, 13, '2026-12-17');
  assert.deepEqual(code(over), [409, 'more_than_pilot']);
  assert.match(over.body.message, /covers 12 cases/);
  await f.ok(f.report(uid, 12, '2026-12-17'), 201);
  f.db.exec("UPDATE engagements SET status = 'cancelled' WHERE id = 1");
  assert.deepEqual(code(await f.report(uid, 12, '2026-12-18')), [409, 'pilot_cancelled']);
  assert.equal(f.count('service_comparison_progress'), 4);
});

test('sending one create twice makes one comparison, and its request id is not reused', async (t) => {
  const f = fixture(t), sent = { ...body(), request_id: 'create-same' };
  const first = await f.ok(f.req('/', { body: sent }), 201);
  assert.equal((await f.ok(f.req('/', { body: sent }), 200)).uid, first.uid);
  assert.deepEqual([f.count('service_comparisons'), f.count('service_comparison_versions'), f.count('service_comparison_costs')], [1, 1, 1]);
  assert.deepEqual(code(await f.req('/', { body: { ...sent, buyer_name: '[Client B]' } })), [409, 'request_id_reused']);
  const theirs = await f.ok(f.req('/', { body: sent, who: COLLEAGUE }), 201);
  assert.notEqual(theirs.uid, first.uid, 'an id is one person\'s');
  assert.equal((await f.ok(f.req('/', { body: sent, who: COLLEAGUE }))).uid, theirs.uid);
  for (const request_id of [undefined, 'short', 'has a space']) assert.deepEqual(code(await f.req('/', { body: { ...sent, request_id } })), [400, 'invalid_input']);
  assert.equal(f.count('service_comparisons'), 2);
});

test('a sale needs an approved version and a live engagement of this firm', async (t) => {
  const f = fixture(t), open = await f.create(), uid = await f.approved();
  f.engagement(1); f.engagement(4, 61, 52); f.engagement(5, 61, 51, '2026-11-06 09:00:00', 'cancelled');
  const sell = (id: number, on = uid) => f.req(`/${on}/sales`, { body: { kind: 'pilot', version: 1, engagement_id: id } });
  assert.deepEqual(code(await sell(1, open)), [409, 'sale_not_linked']);
  await f.ok(f.ask(open), 201);
  assert.deepEqual(code(await sell(1, open)), [409, 'sale_not_linked'], 'asked for, not approved');
  assert.equal((await sell(4)).status, 404);
  assert.deepEqual(code(await sell(5)), [409, 'sale_not_linked']);
  // An engagement of another company than the one selected is not there.
  f.db.exec("INSERT INTO user_company_links(uid,company_id,user_id) VALUES('link-8',8,801); UPDATE engagements SET company_id = 9 WHERE id = 1");
  assert.equal((await f.req(`/${uid}/sales`, { company: 8, body: { kind: 'pilot', version: 1, engagement_id: 1 } })).status, 404);
  await f.ok(sell(1), 201);
  const second = await f.approved();
  assert.deepEqual(code(await sell(1, second)), [409, 'sale_not_linked'], 'one engagement, one comparison');
});

test('a body that cannot be read is refused by name and nothing is stored', async (t) => {
  const f = fixture(t);
  const bad = async (b: any, says: RegExp) => { const r = await f.req('/', { body: b }); assert.deepEqual(code(r), [400, 'invalid_input'], r.text); assert.match(r.body.message, says); };
  await bad([1], /request is missing/);
  await bad({ ...body(), currency: 'usd' }, /currency/);
  await bad({ ...body(), buyer_name: '  ' }, /buyer/);
  await bad(body({ case_count: { cases: -1 } }), /case count/);
  await bad(body({ case_count: { cases: 1.5 } }), /case count/);
  await bad(body({ hourly_value: usd(90.5) }), /hourly value/);
  await bad(body({ hourly_value: usd(9000, { currency: null }) }), /currency of hourly value/);
  await bad(body({ full: scope({ baseline_hours: hrs(1.234) }) }), /baseline hours/);
  await bad(body({ full: scope({ baseline_hours: hrs(-1) }) }), /baseline hours/);
  await bad(body({ full: scope({ setup_hours: hrs(1, { date: '2026-02-30' }) }) }), /date of setup hours/);
  await bad(body({ full: scope({ setup_hours: hrs(1, { date: '2999-01-01' }) }) }), /date of setup hours/);
  await bad(body({ narrow: { ...scope(), label: 'Small' } }), /smaller scope/);
  await bad(body({}, { full: costLines(), narrow: costLines() }), /smaller scope/);
  await bad(body({}, { full: null, narrow: null }), /costs/);
  assert.equal(f.count('service_comparisons'), 0);
});
