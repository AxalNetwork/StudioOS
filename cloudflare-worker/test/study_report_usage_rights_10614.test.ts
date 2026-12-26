/** D10614 part 6 (#10614): a report version's files follow each source's export right, narrowed or widened, wherever its figures are printed. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { openSchema } from './_schema_once.mjs';
import { d1Over } from './_d1_sqlite.mjs';
import { assembleStudyReport, evidenceRows, exportRights, reportMarkdown, type StoredPart } from '../src/services/studyReport.ts';

const viewer = { id: 701, role: 'founder', founder_id: 3, email: 'a@example.test' } as any;
const project = { id: 9, uid: 'study-one', title: 'Study', question: 'Q', status: 'active', owner_user_id: 701 } as any;
const HEAD = { project_title: 'Study', version: 1, taken_at: '2026-12-01 00:00:00', taken_by: null };
const estimate = (id: number, scenario: string, key: string, value: number, over: { obs?: number | null; conversion?: number; adjustment?: number; used?: number } = {}) => {
  const via = (obs?: number) => (obs == null ? 'NULL' : `'${JSON.stringify({ source: { observation_id: obs } })}'`);
  return `(${id},1,'${scenario}','${key}',${over.used === 0 ? 2 : 1},${over.used ?? 1},${value},${value},'unit','${over.obs ? 'observation' : 'assumption'}','NOTE_${value}',${over.obs ?? 'NULL'},'TITLE_${key}',${via(over.conversion)},${via(over.adjustment)})`;
};
const KEYS = ['acv', 'accounts', 'capacity'] as const;

function fixture(t: any, estimates: string[]) {
  const db = openSchema();
  t.after(() => db.close());
  db.exec(`INSERT INTO founders(id,name,email) VALUES(3,'Fixture','owner@example.test');
    INSERT INTO users(id,email,name,role,founder_id,is_active) VALUES(701,'a@example.test','Owner','founder',3,1);
    INSERT INTO projects(id,uid,name,founder_id) VALUES(81,'venture-a','A',3);
    INSERT INTO research_projects(id,uid,owner_user_id,title,question,created_by) VALUES(9,'study-one',701,'Study','Q',701);
    INSERT INTO research_studies(project_id,owner_user_id,product,venture_project_id,created_by) VALUES(9,701,'P',81,701);
    UPDATE research_market_sources SET export_allowed = 1 WHERE id IN ('world-bank','eurostat-sbs');
    INSERT INTO research_market_observations (id,source_id,metric_key,metric_label,geography_type,geography_code,period,value,unit,observation_status,retrieved_at,source_observation_key,vintage) VALUES
      (1,'world-bank','population','Population','country','FRA','2024',68000001,'people','actual','2026-10-01T00:00:00Z','a','v1'),
      (2,'eurostat-sbs','firms','Firms','country','FRA','2024',4100002,'firms','actual','2026-10-01T00:00:00Z','b','v1');
    INSERT INTO market_sizing_versions(id,uid,project_id,version_number,formula_version,tam,sam,som,som_limit,horizon_months)
      VALUES(1,'sizing-one',81,1,2,9100001,8100001,7100001,'capacity',24);
    INSERT INTO market_sizing_scenarios(version_id,scenario,tam,sam,som,som_limit,horizon_months) VALUES(1,'low',9100002,8100002,7100002,'capacity',24);
    INSERT INTO research_study_refs(id,uid,project_id,owner_user_id,kind,source_key,venture_project_id,pinned_version,label,topic,added_by) VALUES
      (1,'ref-world-bank',9,701,'market_observation','1',NULL,'1','WB','size',701),(2,'ref-eurostat',9,701,'market_observation','2',NULL,'2','EU','size',701),
      (3,'ref-sizing',9,701,'sizing_version','sizing-one',81,'1','Sizing','size',701);`);
  if (estimates.length) db.exec(`INSERT INTO market_sizing_input_estimates (id,version_id,scenario,input_key,estimate_no,used,value,original_value,unit,source_kind,note,observation_id,source_title,conversion_json,adjustment_json) VALUES ${estimates.join(',')}`);
  const env = { DB: d1Over(db), JWT_SECRET: 'x', ENVIRONMENT: 'development' } as any;
  /** What a version stores: the assembled parts as JSON, read back. */
  const take = async (): Promise<StoredPart[]> => JSON.parse(JSON.stringify(await assembleStudyReport(env, viewer, project)));
  const files = async (parts: StoredPart[]) => {
    const rights = await exportRights(env, parts);
    return { md: reportMarkdown(HEAD, parts, rights), rows: evidenceRows(1, parts, rights) };
  };
  const right = (id: string, v: 0 | 1 | null) => db.prepare('UPDATE research_market_sources SET export_allowed = ? WHERE id = ?').run(v, id);
  return { db, env, take, files, right };
}
const flat = (f: { md: string; rows: unknown[][] }) => f.md + '\n' + f.rows.map((r) => r.join('|')).join('\n');
const has = (f: { md: string; rows: unknown[][] }, ...values: (string | number)[]) => values.filter((v) => flat(f).includes(String(v)));
const state = (f: { rows: unknown[][] }, item: string, label?: string) => f.rows.filter((r) => r[2] === item && (label == null || r[6] === label)).map((r) => r[5]);
/** Base and low each hold their own three inputs. `obs` puts one of them on an observation. */
const estimates = (over: Record<string, Parameters<typeof estimate>[4]> = {}) => (['base', 'low'] as const).flatMap((s, si) =>
  KEYS.map((k, i) => estimate(si * 3 + i + 1, s, k, (si + 1) * 1000 + 111 * (i + 1), over[`${s}|${k}`])));
const BASE = [1111, 1222, 1333], LOW = [2111, 2222, 2333], BASE_TOTALS = [9100001, 8100001, 7100001], LOW_TOTALS = [9100002, 8100002, 7100002];

test('every figure is in both files while its source allows export', async (t) => {
  const f = fixture(t, estimates({ 'base|accounts': { obs: 1 } }));
  const out = await f.files(await f.take());
  assert.deepEqual(has(out, 68000001, 4100002, ...BASE, ...LOW, ...BASE_TOTALS, ...LOW_TOTALS), [68000001, 4100002, ...BASE, ...LOW, ...BASE_TOTALS, ...LOW_TOTALS]);
  assert.doesNotMatch(flat(out), /withheld/i);
});

for (const [name, over] of [['its own observation', { obs: 1 }], ['its currency conversion', { conversion: 1 }], ['its price adjustment', { adjustment: 1 }]] as const) {
  test(`a right narrowed after the version was taken withholds a sizing input resting on it through ${name}, and what is computed from it`, async (t) => {
    const f = fixture(t, estimates({ 'base|accounts': over }));
    const parts = await f.take(), frozen = JSON.stringify(parts);
    f.right('world-bank', 0);
    const out = await f.files(parts);
    assert.deepEqual(has(out, 68000001, 1222, 'NOTE_1222', 'TITLE_accounts', ...BASE_TOTALS), [], 'withheld in both files');
    assert.deepEqual(has(out, 4100002, 1111, 1333, ...LOW, ...LOW_TOTALS), [4100002, 1111, 1333, ...LOW, ...LOW_TOTALS], 'the other source and the low scenario are intact');
    assert.match(out.md, /source World Bank Indicators API no longer allows export|source World Bank.* no longer allows export/);
    assert.match(out.md, /base accounts: withheld from export — source World Bank/);
    assert.match(out.md, /base: withheld from export — computed from World Bank/);
    assert.match(out.md, /Formula in words:\n- computed from World Bank.*, withheld from export/);
    assert.match(out.md, /Sensitivity: withheld from export/);
    assert.deepEqual([state(out, 'ref-world-bank'), state(out, 'ref-eurostat'), state(out, 'ref-sizing', 'base accounts'), state(out, 'ref-sizing', 'base acv')],
      [['withheld_source_bars_export'], ['ok'], ['withheld_source_bars_export'], ['ok']]);
    assert.equal(JSON.stringify(parts), frozen, 'the stored version is not rewritten');
    f.right('world-bank', 1);
    assert.deepEqual(has(await f.files(parts), 68000001, 1222), [68000001, 1222], 'a right given back serves what it served when taken');
  });
}

test('a low scenario resting on a barred source is withheld alone', async (t) => {
  const f = fixture(t, estimates({ 'low|acv': { obs: 2 } }));
  const parts = await f.take(); f.right('eurostat-sbs', null);
  const out = await f.files(parts);
  assert.deepEqual(has(out, 2111, ...LOW_TOTALS), []);
  assert.deepEqual(has(out, ...BASE, ...BASE_TOTALS, 2222, 2333), [...BASE, ...BASE_TOTALS, 2222, 2333]);
  assert.match(out.md, /Sensitivity: withheld/);
});

test('a right widened later changes nothing already issued; a new version follows it', async (t) => {
  const f = fixture(t, estimates({ 'base|accounts': { obs: 1 } }));
  f.right('world-bank', null);
  const before = await f.take();
  assert.match((await f.files(before)).md, /World Bank.* does not allow export/);
  f.right('world-bank', 1);
  const old = await f.files(before);
  assert.deepEqual(has(old, 68000001, 1222, ...BASE_TOTALS), []);
  assert.match(old.md, /World Bank.* did not allow export when this version was taken/);
  assert.deepEqual([state(old, 'ref-world-bank'), state(old, 'ref-sizing', 'base accounts')], [['withheld_source_barred_export_at_issue'], ['withheld_source_barred_export_at_issue']]);
  assert.deepEqual(has(await f.files(await f.take()), 68000001, 1222), [68000001, 1222]);
});

test('a version from before the right was kept follows the right as it stands now', async (t) => {
  const f = fixture(t, estimates({ 'base|accounts': { obs: 1 } }));
  f.right('world-bank', null);
  const old = await f.take();
  for (const p of old) delete p.body.export_at_issue;
  assert.deepEqual(has(await f.files(old), 68000001, 1222), []);
  f.right('world-bank', 1);
  assert.deepEqual(has(await f.files(old), 68000001, 1222), [68000001, 1222]);
});

test('an estimate the version did not use withholds nothing, and neither does the independent top-down total', async (t) => {
  const f = fixture(t, [...estimates(), estimate(20, 'base', 'acv', 5555, { obs: 1, used: 0 }), estimate(21, 'base', 'topDownTotal', 6666, { obs: 1 })]);
  const parts = await f.take(); f.right('world-bank', 0);
  const out = await f.files(parts);
  assert.deepEqual(has(out, ...BASE, ...BASE_TOTALS), [...BASE, ...BASE_TOTALS]);
  assert.deepEqual(has(out, 5555, 6666), []);
});

test('a payback computed from a withheld revenue per account is withheld, and only then', async (t) => {
  for (const [key, shown] of [['acv', false], ['accounts', true]] as const) {
    const f = fixture(t, estimates({ [`base|${key}`]: { obs: 1 } }));
    const parts = await f.take();
    Object.assign(parts.find((p) => p.part === 'entry_plan')!.body, { state: 'recorded', channels: [{ state: 'ok', label: 'Search', current: { month: '2026-11', cac_cents: 100 }, payback: { state: 'recorded', months: 7.7 } }] });
    f.right('world-bank', 0);
    const out = await f.files(parts);
    assert.equal(/payback 7\\\.7 months/.test(out.md), shown); assert.equal(/payback withheld from export/.test(out.md), !shown);
  }
});

test('acknowledging a newer sizing changes no report already issued, whichever of the two rests on a barred source', async (t) => {
  for (const oldBarred of [true, false]) {
    const f = fixture(t, estimates(oldBarred ? { 'base|accounts': { obs: 1 } } : {}));
    // Another venture's version 1, on the barred source: it says nothing about this report.
    f.db.exec(`INSERT INTO projects(id,uid,name,founder_id) VALUES(82,'venture-b','B',3);
      INSERT INTO market_sizing_versions(id,uid,project_id,version_number,formula_version,tam,sam,som,som_limit,horizon_months) VALUES
        (2,'sizing-two',81,2,2,5,4,3,'capacity',24),(3,'sizing-other',82,1,2,5,4,3,'capacity',24);
      INSERT INTO market_sizing_input_estimates (id,version_id,scenario,input_key,estimate_no,used,value,original_value,unit,source_kind,note,observation_id)
        VALUES (60,3,'base','acv',1,1,9,9,'unit','observation','n',1);
      INSERT INTO market_sizing_input_estimates (id,version_id,scenario,input_key,estimate_no,used,value,original_value,unit,source_kind,note,observation_id)
        VALUES (50,2,'base','accounts',1,1,1222,1222,'unit','${oldBarred ? 'assumption' : 'observation'}','n',${oldBarred ? 'NULL' : 1})`);
    const parts = await f.take(); f.right('world-bank', 0);
    // What `POST /:uid/study/refs/:refUid/acknowledge` writes when it re-pins.
    f.db.exec("UPDATE research_study_refs SET source_key = 'sizing-two', pinned_version = '2' WHERE uid = 'ref-sizing'");
    assert.deepEqual(has(await f.files(parts), 1222, ...BASE_TOTALS), oldBarred ? [] : [1222, ...BASE_TOTALS]);
  }
});

test('stored inputs or an observation that are gone cannot be shown to allow export, so they are withheld', async (t) => {
  const f = fixture(t, estimates({ 'base|accounts': { conversion: 999 } }));
  const parts = await f.take();
  assert.deepEqual(has(await f.files(parts), 1222, ...BASE_TOTALS), []);
  f.db.exec('DELETE FROM market_sizing_versions WHERE id = 1');
  const gone = await f.files(parts);
  assert.deepEqual(has(gone, ...BASE, ...LOW, ...BASE_TOTALS, ...LOW_TOTALS), []);
  assert.match(gone.md, /its stored inputs are gone/); assert.deepEqual(state(gone, 'ref-sizing'), ['withheld_source_unconfirmed']);
});

test('a sizing version saved before inputs named observations is exported as it was', async (t) => {
  const f = fixture(t, []);
  f.db.exec("INSERT INTO market_sizing_version_inputs(version_id,input_key,value,unit,label,source_title) VALUES(1,'acv',1357,'USD per year','entered','A source')");
  const parts = await f.take(); f.right('world-bank', 0);
  assert.deepEqual(has(await f.files(parts), 1357, ...BASE_TOTALS), [1357, ...BASE_TOTALS]);
});
