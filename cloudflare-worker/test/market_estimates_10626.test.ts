// D10626 part 2 (#10626): market estimates and peer comparisons through the mounted routes on the full migrated schema,
// and their arithmetic against figures worked out by hand. Every market, peer and source is invented.
import test from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';
import { Hono } from 'hono';
import { d1Over } from './_d1_sqlite.mjs';
import { openSchema } from './_schema_once.mjs';
import estimates, { mount } from '../src/routes/research_study_estimates.ts';
import { calculate, compareBenchmark, FACTS } from '../src/services/marketEstimateMath.ts';
import { readBenchmark, readInputs } from '../src/services/marketEstimates.ts';

const app = new Hono().route('/api/research/projects', estimates);
app.onError((e, c) => c.json({ error: e.message }, e.message === 'Unauthorized' ? 401 : 500));
const KEY = `unit-${crypto.randomUUID()}-${crypto.randomUUID()}`;
const open: { close(): void }[] = [];
test.after(() => { for (const db of open) db.close(); });
const OWNER = 701, OTHER = 702, ADMIN = 703;

function fixture() {
  const db = openSchema(); open.push(db);
  db.exec(`PRAGMA foreign_keys=ON;
    INSERT INTO users (id,email,name,role,is_active) VALUES (701,'one@example.test','[Analyst A]','investor',1), (702,'two@example.test','Two','investor',1), (703,'root@example.test','Root','admin',1);
    INSERT INTO research_projects (id,uid,owner_user_id,title,question,created_by) VALUES (1,'own',701,'T','Q',701), (2,'other',702,'T','Q',702), (3,'no-study',701,'T','Q',701), (4,'archived',701,'T','Q',701);
    INSERT INTO research_studies (project_id,owner_user_id,product,created_by) VALUES (1,701,'P',701), (2,702,'P',702), (4,701,'P',701);`);
  return { db, env: { DB: d1Over(db), JWT_SECRET: KEY, ENVIRONMENT: 'development' } as any };
}
type F = ReturnType<typeof fixture>;
async function raw(f: F, method: string, path: string, body?: unknown, who = OWNER, project = 'own') {
  const token = await new SignJWT({ user_id: who }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(KEY));
  const err = console.error; console.error = () => {};
  try { return await app.request(`/api/research/projects/${project}/study/estimates${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }, f.env); } finally { console.error = err; }
}
const call = async (...a: Parameters<typeof raw>) => { const r = await raw(...a); return { status: r.status, body: await r.json() as any, cache: r.headers.get('cache-control') }; };
const ok = async (...a: Parameters<typeof raw>) => { const r = await call(...a); assert.ok(r.status < 300, JSON.stringify(r.body)); return r.body; };
const refused = async (status: number, code: string, ...a: Parameters<typeof raw>) => { const r = await call(...a); assert.deepEqual([r.status, r.body.error], [status, code], JSON.stringify(r.body)); };

const SRC = { label: '[Registry R1]', url: 'https://registry.example/r1' };
const term = (key: string, values: (string | null)[], more: object = {}) => ({ key, label: `[${key}]`, unit: 'u', grain: 'account', geography: '[Region A]', window: 'FY2026', source: { ...SRC }, read_on: '2026-10-01', rationale: '[why]', values, ...more });
// 12,400 accounts x 18% x $1,250.50 = 2,791,116.00 in FY2026.
const INPUTS = () => ({
  periods: ['FY2024', 'FY2025', 'FY2026'],
  terms: [term('accounts', ['11000', '11800', '12400']), term('adoption', ['12.5', '15', '18'], { percent: true, low: '12', high: '24', source: { label: '[Survey S2] 2025' } }), term('revenue', ['1200', '1225.25', '1250.50'], { low: '1200', high: '1300' })],
  top_down: [{ total: '20000000', share_percent: '8', source: { label: '[Report T1]' }, read_on: '2026-09-01' }, { total: '21000000.50', share_percent: '10.5', source: { label: '[Report T1]' }, read_on: '2026-09-01' }, null] as any[],
});
const NEW = (over: object = {}) => ({ title: '[Market A]', currency: 'USD', unit: 'USD per year', inputs: INPUTS(), ...over });
const CHANGE = (over: object = {}) => ({ term: 'adoption', value: '22', low: '18', high: '26', source: { label: '[Survey S2] 2026' }, read_on: '2026-11-01', rationale: '[newer edition]', ...over });

test('it mounts beside the study routes; another member, an admin and a project without a study get not found', async () => {
  const f = fixture();
  assert.equal(mount.path, '/api/research/projects');
  assert.equal((await call(f, 'GET', '')).cache, 'private, no-store');
  const { estimate_uid: e, scenario_uid: s } = await ok(f, 'POST', '', NEW());
  for (const who of [OTHER, ADMIN]) for (const [m, p, b] of [['GET', '', undefined], ['GET', `/${e}`, undefined], ['GET', `/${e}/scenarios/${s}`, undefined], ['GET', `/${e}/scenarios/${s}/export.csv`, undefined], ['POST', '', NEW()], ['POST', `/${e}/scenarios`, { parent_uid: s, change: CHANGE() }]] as const) await refused(404, 'project_not_found', f, m, p, b, who);
  await refused(404, 'estimate_not_found', f, 'GET', `/${e}`, undefined, OTHER, 'other');
  await refused(404, 'project_not_found', f, 'GET', '', undefined, OWNER, 'no-study');
});

test('three periods from the bottom up and the top down, exactly', async () => {
  const f = fixture();
  const { estimate_uid: e, scenario_uid: s } = await ok(f, 'POST', '', NEW());
  const { scenario: x } = await ok(f, 'GET', `/${e}/scenarios/${s}`);
  assert.deepEqual(x.calculation.periods, [
    { period: 'FY2024', bottom_up: { kind: 'value', value: '1650000' }, top_down: { kind: 'value', value: '1600000' }, gap_percent: '3.1', within_range: null },
    { period: 'FY2025', bottom_up: { kind: 'value', value: '2168692.5' }, top_down: { kind: 'value', value: '2205000.0525' }, gap_percent: '-1.6', within_range: null },
    { period: 'FY2026', bottom_up: { kind: 'value', value: '2791116' }, top_down: { kind: 'not_recorded', value: null }, gap_percent: null, within_range: null },
  ]);
  // Adoption 12 to 24 % moves it further than revenue 1,200 to 1,300, so it names the range.
  assert.deepEqual([x.calculation.sensitivity.driven_by, x.calculation.sensitivity.low, x.calculation.sensitivity.high], ['adoption', '1860744', '3721488']);
  assert.deepEqual([x.number, x.input.version, x.parent, x.change, x.reproduced, x.author], [1, 1, null, null, true, '[Analyst A]']);
});

test('one changed assumption is a new scenario that reproduces; the original keeps its figures and its fingerprint', async () => {
  const f = fixture();
  const { estimate_uid: e, scenario_uid: s1 } = await ok(f, 'POST', '', NEW());
  const before = (await ok(f, 'GET', `/${e}/scenarios/${s1}`)).scenario;
  const { scenario_uid: s2 } = await ok(f, 'POST', `/${e}/scenarios`, { parent_uid: s1, change: CHANGE() });
  const x = (await ok(f, 'GET', `/${e}/scenarios/${s2}`)).scenario;
  assert.deepEqual([x.number, x.parent.number, x.change.term, x.change.old, x.change.value, x.calculation.base.value], [2, 1, 'adoption', '18', '22', '3411364']);
  assert.equal(x.calculation.periods[0].bottom_up.value, '1650000', 'an earlier period keeps its own figure');
  assert.deepEqual((await ok(f, 'GET', `/${e}/scenarios/${s1}`)).scenario, before);
  assert.deepEqual((await ok(f, 'GET', `/${e}/scenarios/${s2}`)).scenario, x, 'the same every time');
  // The same change again is its own scenario with the same fingerprint: the inputs decide the answer, not the row.
  const { scenario_uid: s3 } = await ok(f, 'POST', `/${e}/scenarios`, { parent_uid: s1, change: CHANGE() });
  assert.equal((await ok(f, 'GET', `/${e}/scenarios/${s3}`)).scenario.fingerprint, x.fingerprint);
  for (const t of ['inputs', 'scenarios']) assert.throws(() => f.db.exec(`UPDATE research_estimate_${t} SET fingerprint = fingerprint`), /frozen/);
});

test('a change needs a value, a source, its read date and a rationale, on a term the parent has', async () => {
  const f = fixture();
  const { estimate_uid: e, scenario_uid: s } = await ok(f, 'POST', '', NEW());
  const send = (change: object, parent_uid: unknown = s) => ['POST', `/${e}/scenarios`, { parent_uid, change }] as const;
  for (const k of ['source', 'read_on', 'rationale']) await refused(400, 'change_needs_source', f, ...send(CHANGE({ [k]: undefined })));
  await refused(400, 'invalid_estimate', f, ...send(CHANGE({ value: undefined })));
  await refused(404, 'assumption_not_found', f, ...send(CHANGE({ term: 'price' })));
  await refused(409, 'nothing_changed', f, ...send(CHANGE({ value: '18.00' })));
  await refused(400, 'invalid_estimate', f, ...send(CHANGE({ low: '23' })));
  await refused(400, 'invalid_estimate', f, ...send(CHANGE({ read_on: '2999-01-01' })));
  await refused(404, 'scenario_not_found', f, ...send(CHANGE(), 'nope'));
  assert.equal((await ok(f, 'GET', `/${e}`)).estimate.scenarios.length, 1);
});

test('zero, not recorded and withdrawn are three results, in the report and in the file', async () => {
  const f = fixture();
  const make = async (edit: (i: any) => void) => {
    const inputs: any = INPUTS(); edit(inputs);
    const { estimate_uid: e, scenario_uid: s } = await ok(f, 'POST', '', NEW({ inputs }));
    const x = (await ok(f, 'GET', `/${e}/scenarios/${s}`)).scenario;
    const res = await raw(f, 'GET', `/${e}/scenarios/${s}/export.csv`);
    assert.equal(res.status, 200); assert.match(res.headers.get('content-type')!, /text\/csv/);
    const lines = (await res.text()).trim().split('\r\n').map((l) => l.split(','));
    const row = (m: string) => lines.find((l) => l[3] === m && l[4] === 'FY2026')!;
    // The file is the report's own rows.
    assert.deepEqual(lines.slice(1).map((l) => [l[3], l[5], l[7]]), x.rows.map((r: any) => [r.metric, r.value ?? '', r.result]));
    return { x, base: row('Bottom-up estimate'), row };
  };
  const zero = await make((i) => { i.terms[0].values[2] = '0'; });
  assert.deepEqual([zero.base[5], zero.base[7], zero.row('[accounts]')[5], zero.row('[accounts]')[7]], ['0', 'zero', '0', 'zero']);
  const missing = await make((i) => { i.terms[0].values[2] = null; });
  assert.deepEqual([missing.base[5], missing.base[7], missing.x.calculation.sensitivity], ['', 'not_recorded', null]);
  const gone = await make((i) => { i.terms[1].withdrawn_on = '2026-11-20'; });
  assert.deepEqual([gone.base[5], gone.base[7], gone.row('[adoption]')[5], gone.row('[adoption]')[7], gone.row('[adoption]')[9]], ['', 'withdrawn', '', 'withdrawn', '2026-11-20']);
  assert.deepEqual(gone.x.calculation.report_blocked_by, [{ term: 'adoption', reason: 'withdrawn' }]);
  assert.equal(zero.row('Top-down total')[7], 'not_recorded');
});

test('a withdrawn or disputed assumption blocks the report; replacing it with a sourced value lifts that', async () => {
  const f = fixture();
  const inputs: any = INPUTS(); inputs.terms[1].disputed = true; inputs.terms[2].window = 'FY2025';
  const { estimate_uid: e, scenario_uid: s } = await ok(f, 'POST', '', NEW({ inputs }));
  let x = (await ok(f, 'GET', `/${e}/scenarios/${s}`)).scenario;
  assert.deepEqual(x.calculation.report_blocked_by, [{ term: 'adoption', reason: 'disputed' }]);
  assert.deepEqual(x.calculation.warnings, [{ code: 'windows_differ', windows: ['FY2026', 'FY2025'] }]);
  assert.equal(x.calculation.base.value, '2791116', 'a different window is reported, not converted');
  const { scenario_uid: s2 } = await ok(f, 'POST', `/${e}/scenarios`, { parent_uid: s, change: CHANGE() });
  x = (await ok(f, 'GET', `/${e}/scenarios/${s2}`)).scenario;
  assert.deepEqual(x.calculation.report_blocked_by, []);
});

const PEER = (n: number, over: object = {}) => ({ name: `[Peer ${String(n).padStart(2, '0')}]`, value: String(50 + n), vintage: '2026', region: '[Region A]', basis: '[Basis A]', currency: 'USD', period: 'FY2025', scope: 'net', source: SRC, read_on: '2026-10-01', ...over });
const BENCH = (peers: object[]) => ({ metric: 'Gross margin', unit: '%', terms: { vintage: '2026', region: '[Region A]', basis: '[Basis A]', currency: 'USD', period: 'FY2025', scope: 'net' }, peers });
const TWENTY = () => [...Array.from({ length: 12 }, (_, i) => PEER(i + 1)), PEER(13, { value: '999', disputed: true }), PEER(14, { value: '999', disputed: true }),
  PEER(15, { value: '999', vintage: '2023' }), PEER(16, { value: '999', region: '[Region B]' }), PEER(17, { value: '999', basis: '[Basis B]' }), PEER(18, { value: '999', currency: 'EUR' }), PEER(19, { value: '999', period: 'FY2024' }), PEER(20, { value: '999', scope: 'gross' })];

test('twenty peers: twelve compared, two disputed, six left out, one for each fact; the median is the twelve’s own', async () => {
  const f = fixture();
  const { estimate_uid: e, scenario_uid: s } = await ok(f, 'POST', '', NEW());
  const { benchmark: b } = await ok(f, 'POST', `/${e}/benchmarks`, BENCH(TWENTY()));
  assert.deepEqual(b.counts, { tracked: 20, compared: 12, disputed: 2, excluded: 6 });
  assert.deepEqual(b.excluded_by, { pooled: 0, vintage: 1, region: 1, basis: 1, currency: 1, period: 1, scope: 1, value: 0 });
  assert.deepEqual(b.median, { kind: 'value', value: '56.5' }); // between 56 and 57
  assert.deepEqual(b.peers.slice(14).map((p: any) => p.differs), FACTS.map((x) => [x]));
  assert.deepEqual((await ok(f, 'GET', `/${e}/benchmarks/${b.uid}`)).benchmark, b);
  const row = (await ok(f, 'GET', `/${e}/scenarios/${s}`)).scenario.rows.at(-1);
  assert.deepEqual([row.metric, row.value, row.result, row.tracked, row.compared], ['Gross margin · median of compared peers', '56.5', 'value', 20, 12]);
  assert.throws(() => f.db.exec('UPDATE research_estimate_benchmarks SET fingerprint = fingerprint'), /frozen/);
});

test('the file counts who was left out and says which observations are disputed', async () => {
  const f = fixture();
  const inputs: any = INPUTS(); inputs.terms[1].disputed = true;
  const { estimate_uid: e, scenario_uid: s } = await ok(f, 'POST', '', NEW({ inputs }));
  await ok(f, 'POST', `/${e}/benchmarks`, BENCH(TWENTY()));
  const [head, ...lines] = (await (await raw(f, 'GET', `/${e}/scenarios/${s}/export.csv`)).text()).trim().split('\r\n').map((l) => l.split(','));
  const cell = (metric: string, column: string) => lines.find((l) => l[3] === metric)![head.indexOf(column)];
  const median = 'Gross margin · median of compared peers';
  assert.deepEqual(['tracked', 'compared', 'excluded', 'disputed'].map((k) => cell(median, k)), ['20', '12', '6', '2']);
  assert.deepEqual([cell('[adoption]', 'disputed'), cell('[accounts]', 'disputed'), cell('Bottom-up estimate', 'disputed')], ['1', '0', '']);
});

test('a pooled result is never a peer, and no comparable peer is not a zero', () => {
  const run = (peers: object[]) => compareBenchmark(readBenchmark(BENCH(peers), '2026-12-23'));
  const pooled = run([PEER(1, { pooled: true, value: '40' }), PEER(2, { pooled: true, value: '60' })]);
  assert.deepEqual([pooled.median, pooled.excluded_by.pooled, pooled.counts.compared], [{ kind: 'no_comparable_peers', value: null }, 2, 0]);
  assert.deepEqual(run([]).median.kind, 'no_comparable_peers');
  assert.deepEqual(run([PEER(1, { disputed: true })]).median.kind, 'no_comparable_peers', 'a disputed one is shown, not counted');
  assert.deepEqual(run([PEER(1, { value: '0' })]).median, { kind: 'zero', value: '0' });
  assert.deepEqual(run([PEER(1, { value: '-10' }), PEER(2, { value: '3' }), PEER(3, { value: '-2.5' })]).median, { kind: 'value', value: '-2.5' });
  const unknown = run([PEER(1, { region: null }), PEER(2, { value: null })]);
  assert.deepEqual(unknown.peers.map((p) => p.differs), [['region'], ['value']], 'a fact or a figure nobody recorded does not match');
  const named = { ...BENCH([PEER(1, { region: null })]), terms: { ...BENCH([]).terms, region: 'null' } };
  assert.equal(compareBenchmark(readBenchmark(named, '2026-12-23')).counts.compared, 0, 'nothing recorded is not the word null');
  const many = run([PEER(1, { vintage: '2023', scope: 'gross', disputed: true })]);
  assert.deepEqual([many.peers[0].differs, many.peers[0].result, many.excluded_by.vintage, many.excluded_by.scope], [['vintage', 'scope'], 'not_compared', 1, 0]);
  assert.equal(run([PEER(1, { region: ' [region a] ' })]).counts.compared, 1);
});

test('the inputs are complete or refused, and nothing unknown is dropped in silence', () => {
  const bad = (edit: (i: any) => void) => { const i: any = INPUTS(); edit(i); assert.throws(() => readInputs(i, '2026-12-23'), (e: any) => e.status === 400, edit.toString()); };
  bad((i) => i.periods.pop());
  bad((i) => { i.periods.pop(); i.top_down.pop(); for (const t of i.terms) { t.values.pop(); t.low = t.high = undefined; } }); // two whole periods
  bad((i) => { i.periods[1] = 'FY2024'; }); bad((i) => { i.terms = []; }); bad((i) => { i.terms[1].key = 'accounts'; }); bad((i) => i.terms[0].values.pop());
  for (const k of ['label', 'unit', 'grain', 'geography', 'window', 'source', 'read_on', 'rationale']) bad((i) => { delete i.terms[0][k]; });
  for (const v of ['', '-1', '1,000', '1e5', 12, '0.1234567', 'NaN']) bad((i) => { i.terms[0].values[2] = v; });
  bad((i) => { i.terms[1].low = '19'; }); bad((i) => { i.terms[1].high = undefined; }); bad((i) => { i.terms[0].source.url = 'http://x.example'; }); bad((i) => { i.terms[0].contact = 'x'; });
  bad((i) => { i.top_down[0].share_percent = '100.1'; }); bad((i) => { i.top_down[0].total = null; }); bad((i) => { i.terms[0].read_on = '2026-02-30'; }); bad((i) => { i.terms[0].read_on = '2026-12-24'; });
  assert.doesNotThrow(() => readInputs(INPUTS(), '2026-12-23'));
});

test('gaps round half away from zero; a zero total has no gap; the range judges its own period only', () => {
  const one = (bottom: string, total: string, more: object = {}) => calculate(readInputs({ periods: ['a', 'b', 'c'], terms: [term('x', ['1', '1', bottom], more)], top_down: [null, null, { total, share_percent: '100', source: SRC, read_on: '2026-10-01' }] }, '2026-12-23')).periods[2];
  assert.equal(one('2001', '2000').gap_percent, '0.1'); // 0.05 %
  assert.equal(one('1999', '2000').gap_percent, '-0.1');
  assert.equal(one('2000', '2000').gap_percent, '0');
  assert.deepEqual([one('5', '0').gap_percent, one('5', '0').top_down.kind], [null, 'zero']);
  for (const [total, within] of [['4', true], ['6', true], ['3.99', false], ['6.01', false]] as const) assert.equal(one('5', total, { low: '4', high: '6' }).within_range, within, total);
  assert.equal(one('5', '5').within_range, null, 'no stated range, so nothing to be inside');
});

test('a new input version starts its own original; a row that was altered is withheld, never recalculated', async () => {
  const f = fixture();
  const { estimate_uid: e, scenario_uid: s1 } = await ok(f, 'POST', '', NEW());
  await refused(409, 'nothing_changed', f, 'POST', `/${e}/inputs`, { inputs: INPUTS() });
  const next: any = INPUTS(); next.terms[0].values[2] = '13000';
  const { scenario_uid: s2 } = await ok(f, 'POST', `/${e}/inputs`, { inputs: next });
  const read = (await ok(f, 'GET', `/${e}`)).estimate;
  assert.deepEqual([read.inputs.map((i: any) => i.version), read.scenarios.map((x: any) => [x.number, x.input.version, x.parent])], [[1, 2], [[1, 1, null], [2, 2, null]]]);
  f.db.exec("DROP TRIGGER trg_research_estimate_scenarios_frozen; UPDATE research_estimate_scenarios SET body_json = replace(body_json, '12400', '99999') WHERE number = 1");
  await refused(409, 'fingerprint_mismatch', f, 'GET', `/${e}/scenarios/${s1}`);
  await refused(409, 'fingerprint_mismatch', f, 'GET', `/${e}/scenarios/${s1}/export.csv`);
  // A body and fingerprint that agree with each other but not with the recorded parent and change.
  const { scenario_uid: s3 } = await ok(f, 'POST', `/${e}/scenarios`, { parent_uid: s2, change: CHANGE() });
  f.db.exec('UPDATE research_estimate_scenarios SET (body_json, fingerprint) = (SELECT body_json, fingerprint FROM research_estimate_scenarios WHERE number = 2) WHERE number = 3');
  await refused(409, 'not_reproduced', f, 'GET', `/${e}/scenarios/${s3}`);
});

test('an archived project and a support session read only; a failed read says it is not empty', async () => {
  const f = fixture();
  await ok(f, 'POST', '', NEW(), OWNER, 'archived');
  f.db.exec("UPDATE research_projects SET status = 'archived', archived_at = datetime('now') WHERE uid = 'archived'");
  await refused(409, 'project_archived', f, 'POST', '', NEW(), OWNER, 'archived');
  assert.equal((await ok(f, 'GET', '', undefined, OWNER, 'archived')).estimates.length, 1);
  const DB = f.env.DB;
  f.env.DB = { ...DB, batch: DB.batch.bind(DB), prepare(sql: string) { if (/FROM research_market_estimates/.test(sql)) throw new Error('D1_ERROR: synthetic'); return DB.prepare(sql); } };
  const r = await call(f, 'GET', '');
  assert.deepEqual([r.status, r.body.error], [503, 'estimate_unreadable']);
  assert.match(r.body.message, /not a claim that it is empty/);
});

test('the file neutralises a cell that would open as a formula', async () => {
  const f = fixture();
  const inputs: any = INPUTS(); inputs.terms[0].label = '=SUM(A1)'; inputs.terms[0].source.label = '@cmd, "x"';
  const { estimate_uid: e, scenario_uid: s } = await ok(f, 'POST', '', NEW({ inputs }));
  const csv = await (await raw(f, 'GET', `/${e}/scenarios/${s}/export.csv`)).text();
  assert.match(csv, /,'=SUM\(A1\),/);
  assert.match(csv, /"'@cmd, ""x"""/);
});
