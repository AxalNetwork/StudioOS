/**
 * D9748 (#9748) — a branch's usage report carries the period's AI billed, cost and margin for its own licence, per
 * currency; HQ files them under the licence it authenticated, a re-report replaces only that licence's rows, and the
 * Revenue read model's per-licence AI metric reads them.
 *
 * Every database is a real SQLite one, built from the migrations, and every secret is generated per run. No network.
 *
 * Run with:
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs --test cloudflare-worker/test/branch_ai_report_9748.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Env } from '../src/types.ts';
import { reportUsage, validateAiReport, AI_REPORT_MAX_LINES, type AiUsageReport } from '../src/rpc/hqOps.ts';
import { branchAiReport } from '../src/rpc/branchOps.ts';
import { pushUsageReport } from '../src/services/usageReport.ts';
import { quarterFromKey } from '../src/routes/admin_revenue.ts';
import { aiMarginPerLicenceMetric } from '../src/services/revenueReadModel.ts';
import { aiBudgetFixture } from './_ai_budget_fixture.mjs';

const mig = (name: string) => readFileSync(resolve(process.cwd(), `cloudflare-worker/sql/migrations/${name}.sql`), 'utf8');
const AI_MIGRATION = mig('202611150131_5948_ai_licence_uid');
const AI_REPORTS = mig('202612041046_9748_subsidiary_ai_reports');
const Q4 = quarterFromKey('2026-Q4')!;

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** HQ with two provisioned branches, fr and de, each with its own generated secret. */
async function hq() {
  const f = aiBudgetFixture();
  f.db.exec(AI_MIGRATION);
  f.db.exec(`
    CREATE TABLE territory_licences (uid TEXT PRIMARY KEY, licence_ref TEXT, brand_name TEXT, status TEXT NOT NULL DEFAULT 'active');
    CREATE TABLE licence_deployments (id INTEGER PRIMARY KEY AUTOINCREMENT, licence_uid TEXT NOT NULL UNIQUE,
      code TEXT NOT NULL UNIQUE, hostname TEXT NOT NULL, worker_name TEXT NOT NULL, d1_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'live', rpc_secret_hash TEXT);
  `);
  f.db.exec(mig('260_subsidiary_statements'));
  f.db.exec(mig('202611161359_5947_usage_report_source'));
  f.db.exec(AI_REPORTS);
  const secrets = { fr: crypto.randomUUID(), de: crypto.randomUUID() };
  for (const [code, uid, name] of [['fr', 'lic_fr', 'France'], ['de', 'lic_de', 'DACH']] as const) {
    f.db.prepare('INSERT INTO territory_licences (uid, licence_ref, brand_name) VALUES (?, ?, ?)').run(uid, `AXL-${code}`, name);
    f.db.prepare(`INSERT INTO licence_deployments (licence_uid, code, hostname, worker_name, d1_name, rpc_secret_hash)
      VALUES (?, ?, ?, ?, ?, ?)`).run(uid, code, `${code}.axal.vc`, `studioos-${code}`, `studioos-${code}`, await sha256Hex(secrets[code]));
  }
  return { db: f.db, env: { DB: f.DB } as Env, secrets };
}

const rows = (db: any) => db.prepare(
  `SELECT licence_uid, branch_code, period, currency, runs, billed_micro, cost_micro, margin_micro, state
     FROM subsidiary_ai_reports ORDER BY licence_uid, period, currency`,
).all().map((r: any) => ({ ...r }));

function line(o: Record<string, unknown> = {}) {
  return {
    currency: 'USD', runs: 2, runs_not_recorded: 0, included_micro: 1_000_000,
    billed_micro: 4_000_000, cost_micro: 1_500_000, margin_micro: 2_500_000, state: 'complete', reason: null, ...o,
  };
}
function ai(lines: any[], o: Record<string, unknown> = {}): AiUsageReport {
  return {
    state: 'complete', source: 'licenceAiPeriod', source_as_of: '2026-11-20T05:10:00Z',
    attribution_started_at: '2026-09-01 00:00:00', unattributed_runs: 0, pre_migration_runs: 0, lines, ...o,
  } as AiUsageReport;
}

// ── HQ: filing and replacing ──────────────────────────────────────────────────

test('two licences in the same period and currency each file and see only their own figures', async () => {
  const { db, env, secrets } = await hq();
  await reportUsage(env, 'fr', secrets.fr, '2026-Q4', [], ai([line()]));
  await reportUsage(env, 'de', secrets.de, '2026-Q4', [], ai([line({ runs: 5, billed_micro: 9_000_000, cost_micro: 3_000_000, margin_micro: 6_000_000 })]));
  assert.deepEqual(rows(db), [
    { licence_uid: 'lic_de', branch_code: 'de', period: '2026-Q4', currency: 'USD', runs: 5, billed_micro: 9_000_000, cost_micro: 3_000_000, margin_micro: 6_000_000, state: 'complete' },
    { licence_uid: 'lic_fr', branch_code: 'fr', period: '2026-Q4', currency: 'USD', runs: 2, billed_micro: 4_000_000, cost_micro: 1_500_000, margin_micro: 2_500_000, state: 'complete' },
  ]);
  const m = await aiMarginPerLicenceMetric(env, Q4);
  const by = Object.fromEntries(m.values!.by_licence.map((l) => [l.licence_uid, [l.currency, l.billed_micro, l.cost_micro, l.margin_micro, l.billed_microusd]]));
  assert.deepEqual(by, {
    lic_fr: ['USD', 4_000_000, 1_500_000, 2_500_000, 4_000_000],
    lic_de: ['USD', 9_000_000, 3_000_000, 6_000_000, 9_000_000],
  });
  assert.equal(m.state, 'complete');
  assert.deepEqual(m.currencies, ['USD']);
  // No figure in the metric is the two licences added together.
  const flat = JSON.stringify(m.values);
  for (const total of [13_000_000, 4_500_000, 8_500_000]) assert.ok(!flat.includes(String(total)), `a cross-licence total ${total} appeared`);
});

test('a re-report replaces only its own licence\'s rows for that period', async () => {
  const { db, env, secrets } = await hq();
  await reportUsage(env, 'fr', secrets.fr, '2026-Q4', [], ai([line(), line({ currency: 'EUR' })]));
  await reportUsage(env, 'fr', secrets.fr, '2026-Q3', [], ai([line({ runs: 1 })]));
  await reportUsage(env, 'de', secrets.de, '2026-Q4', [], ai([line({ runs: 7 })]));
  const r = await reportUsage(env, 'fr', secrets.fr, '2026-Q4', [], ai([line({ runs: 3, billed_micro: 5_000_000, margin_micro: 3_500_000 })]));
  assert.equal(r.ai_lines, 1);
  assert.deepEqual(rows(db).map((x: any) => [x.licence_uid, x.period, x.currency, x.runs, x.billed_micro]), [
    ['lic_de', '2026-Q4', 'USD', 7, 4_000_000],
    ['lic_fr', '2026-Q3', 'USD', 1, 4_000_000],
    ['lic_fr', '2026-Q4', 'USD', 3, 5_000_000],
  ], 'the re-report kept a dropped currency, added a second row, or touched another licence or period');

  // A branch whose AI read failed keeps what HQ holds rather than erasing it.
  const kept = await reportUsage(env, 'fr', secrets.fr, '2026-Q4', [], ai([], { state: 'unreadable' }));
  assert.equal(kept.ai_kept, true);
  assert.equal(rows(db).filter((x: any) => x.licence_uid === 'lic_fr' && x.period === '2026-Q4').length, 1);
  // A build before D9748 sends no AI section, and HQ's rows stay.
  await reportUsage(env, 'fr', secrets.fr, '2026-Q4', []);
  assert.equal(rows(db).length, 3);
  // A report that measured nothing for the period replaces the licence's rows with none.
  await reportUsage(env, 'fr', secrets.fr, '2026-Q4', [], ai([], { state: 'not_recorded' }));
  assert.deepEqual(rows(db).map((x: any) => [x.licence_uid, x.period]), [['lic_de', '2026-Q4'], ['lic_fr', '2026-Q3']]);
});

test('a missing value is stored and read as null, never 0', async () => {
  const { db, env, secrets } = await hq();
  await reportUsage(env, 'fr', secrets.fr, '2026-Q4', [], ai([
    line({ billed_micro: undefined, cost_micro: 'n/a', margin_micro: 0 }),
  ]));
  await reportUsage(env, 'de', secrets.de, '2026-Q4', [], ai([
    // A not_recorded line keeps no figure, whatever came with it.
    line({ state: 'not_recorded', billed_micro: 0, cost_micro: 0, margin_micro: 0 }),
  ]));
  assert.deepEqual(rows(db).map((x: any) => [x.licence_uid, x.billed_micro, x.cost_micro, x.margin_micro, x.state]), [
    ['lic_de', null, null, null, 'not_recorded'],
    ['lic_fr', null, null, null, 'not_recorded'],
  ]);
  // Every line uncosted: no currency carries a figure, so the metric names none and states no amount.
  const none = await aiMarginPerLicenceMetric(env, Q4);
  assert.deepEqual([none.state, none.currencies], ['not_recorded', []]);
  // One of two figures: the other stays null, the margin cannot be formed, and the line is not complete.
  await reportUsage(env, 'fr', secrets.fr, '2026-Q4', [], ai([line({ cost_micro: null, margin_micro: 4_000_000 })]));
  assert.deepEqual(rows(db).find((x: any) => x.licence_uid === 'lic_fr'),
    { licence_uid: 'lic_fr', branch_code: 'fr', period: '2026-Q4', currency: 'USD', runs: 2, billed_micro: 4_000_000, cost_micro: null, margin_micro: null, state: 'incomplete' });

  // The read model keeps null as null; a stored not_recorded figure is never shown.
  db.prepare("UPDATE subsidiary_ai_reports SET billed_micro = 0 WHERE licence_uid = 'lic_de'").run();
  const m = await aiMarginPerLicenceMetric(env, Q4);
  const de = m.values!.by_licence.find((l) => l.licence_uid === 'lic_de')!;
  assert.deepEqual([de.billed_micro, de.cost_micro, de.margin_micro, de.billed_microusd], [null, null, null, null]);
  const fr = m.values!.by_licence.find((l) => l.licence_uid === 'lic_fr')!;
  assert.deepEqual([fr.billed_micro, fr.cost_micro, fr.margin_micro], [4_000_000, null, null]);
});

test('nothing is summed across currencies', async () => {
  const { db, env, secrets } = await hq();
  await reportUsage(env, 'fr', secrets.fr, '2026-Q4', [], ai([
    line({ currency: 'usd', billed_micro: 1_000_000, cost_micro: 400_000, margin_micro: 600_000 }),
    line({ currency: 'EUR', billed_micro: 2_000_000, cost_micro: 500_000, margin_micro: 1_500_000 }),
  ]));
  assert.deepEqual(rows(db).map((x: any) => [x.currency, x.billed_micro]), [['EUR', 2_000_000], ['USD', 1_000_000]]);
  const m = await aiMarginPerLicenceMetric(env, Q4);
  assert.deepEqual(m.currencies, ['EUR', 'USD']);
  const fr = m.values!.by_licence.filter((l) => l.licence_uid === 'lic_fr');
  assert.deepEqual(fr.map((l) => [l.currency, l.billed_micro, l.margin_micro, l.billed_microusd]), [
    ['EUR', 2_000_000, 1_500_000, null],
    ['USD', 1_000_000, 600_000, 1_000_000],
  ], 'a EUR figure was read as USD, or the two were merged');
  const flat = JSON.stringify(m.values);
  for (const total of [3_000_000, 900_000, 2_100_000]) assert.ok(!flat.includes(String(total)), `a cross-currency total ${total} appeared`);
});

test('one branch\'s secret cannot file under another\'s code, and the report names no licence HQ would take', async () => {
  const { db, env, secrets } = await hq();
  await assert.rejects(() => reportUsage(env, 'de', secrets.fr, '2026-Q4', [], ai([line()])), /wrong secret/);
  await assert.rejects(() => reportUsage(env, 'fr', secrets.de, '2026-Q4', [], ai([line()])), /wrong secret/);
  assert.deepEqual(rows(db), [], 'a refused report wrote a row');
  // A licence named in the payload is ignored: the row is filed under the authenticated caller's.
  await reportUsage(env, 'fr', secrets.fr, '2026-Q4', [], { ...ai([{ ...line(), licence_uid: 'lic_de' }]), licence_uid: 'lic_de' } as any);
  assert.deepEqual(rows(db).map((x: any) => [x.licence_uid, x.branch_code]), [['lic_fr', 'fr']]);
});

test('a malformed AI section refuses the whole report before anything is written', async () => {
  const { db, env, secrets } = await hq();
  const bad: [unknown, RegExp][] = [
    ['nope', /not an object/],
    [ai([line()], { state: 'great' }), /not an AI report state/],
    [{ ...ai([]), lines: 'x' }, /no list of lines/],
    [ai(Array.from({ length: AI_REPORT_MAX_LINES + 1 }, (_, i) => line({ currency: `A${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))}` }))), /more than 8 lines/],
    [ai([line({ currency: 'US' })]), /not a currency/],
    [ai([line(), line({ currency: 'usd' })]), /names USD twice/],
    [ai([line({ state: 'estimated' })]), /not an AI line state/],
  ];
  for (const [payload, re] of bad) {
    await assert.rejects(() => reportUsage(env, 'fr', secrets.fr, '2026-Q4',
      [{ stream: 'subscriptions', gross_cents: 100, currency: 'EUR', state: 'complete' }], payload as any), re);
  }
  assert.deepEqual(rows(db), []);
  assert.equal((db.prepare('SELECT COUNT(*) AS n FROM subsidiary_usage_reports').get() as any).n, 0, 'a refused report wrote its streams');
  // Exactly the limit is accepted.
  assert.equal(validateAiReport(ai(Array.from({ length: AI_REPORT_MAX_LINES }, (_, i) => line({ currency: `X${String.fromCharCode(65 + i)}Z` })))).lines.length, AI_REPORT_MAX_LINES);
});

// ── The read model ────────────────────────────────────────────────────────────

test('the read model shows reported figures for one licence and not_recorded for another', async () => {
  const { env, secrets } = await hq();
  await reportUsage(env, 'fr', secrets.fr, '2026-Q4', [], ai([line()]));
  const m = await aiMarginPerLicenceMetric(env, Q4);
  assert.equal(m.state, 'incomplete');
  assert.deepEqual(m.incomplete_detail, { not_reported: 1, unattributed: 0, pre_migration: 0 });
  assert.equal(m.coverage.state, 'unknown');
  assert.equal(m.last_reconciled_at, null);
  const fr = m.values!.by_licence.find((l) => l.licence_uid === 'lic_fr')!;
  const de = m.values!.by_licence.find((l) => l.licence_uid === 'lic_de')!;
  assert.deepEqual([fr.reported, fr.state, fr.billed_micro, fr.source_as_of, de.brand_name ?? null], [true, 'complete', 4_000_000, '2026-11-20T05:10:00.000Z', 'DACH']);
  assert.ok(fr.reported_at, 'a reported line has no stamp');
  assert.deepEqual([de.reported, de.state, de.currency, de.billed_micro, de.cost_micro, de.margin_micro],
    [false, 'not_recorded', null, null, null, null]);
  // No branch has reported Q3: the metric itself is not_recorded, with no figure.
  const q3 = await aiMarginPerLicenceMetric(env, quarterFromKey('2026-Q3')!);
  assert.equal(q3.state, 'not_recorded');
  assert.equal(q3.values, null);
  // A table that cannot be read is unreadable, never an empty list.
  const gone = aiBudgetFixture();
  assert.equal((await aiMarginPerLicenceMetric({ DB: gone.DB } as Env, Q4)).state, 'unreadable');
});

// ── The branch side ───────────────────────────────────────────────────────────

/** A branch database with its licence copy and attribution started before Q4. */
function branch(licence: string | null = 'lic_fr') {
  const f = aiBudgetFixture();
  f.db.exec(AI_MIGRATION);
  f.db.exec('CREATE TABLE branch_licence (id INTEGER PRIMARY KEY CHECK (id = 1), licence_uid TEXT, currency TEXT)');
  if (licence) f.db.prepare('INSERT INTO branch_licence (id, licence_uid) VALUES (1, ?)').run(licence);
  f.db.prepare('UPDATE ai_licence_attribution_start SET started_at = ? WHERE id = 1').run('2026-09-01 00:00:00');
  return { db: f.db, env: { DB: f.DB, BRANCH_CODE: 'fr' } as any };
}
function settled(sql: any, uid: string, o: { licence: string | null; topup: number; cost: number | null; at?: string }) {
  const at = o.at ?? '2026-11-02 10:01:00';
  sql.prepare(`INSERT INTO ai_budget_reservations(uid,user_id,day_key,month_key,included_microusd,topup_microusd,status,settlement_uid,
      actual_included_microusd,actual_topup_microusd,expires_at,created_at,updated_at,licence_uid)
    VALUES(?,2,?,?,0,?,'settled',?,0,?,?,?,?,?)`)
    .run(uid, at.slice(0, 10), at.slice(0, 7), o.topup, `s-${uid}`, o.topup, at, at, at, o.licence);
  if (o.cost !== null) {
    sql.prepare("INSERT INTO ai_usage_logs(user_id,task,model,est_cost_usd,reservation_uid,licence_uid) VALUES(2,'t','m',?,?,?)")
      .run(o.cost, uid, o.licence);
  }
}

test('a branch reports its own licence\'s figures from licenceAiPeriod, an uncosted licence as null, never 0', async () => {
  const b = branch();
  settled(b.db, 'a1', { licence: 'lic_fr', topup: 2_000_000, cost: 1 });
  // A run on the first day of the quarter, stamped by SQLite's clock, still counts.
  settled(b.db, 'a2', { licence: 'lic_fr', topup: 1_000_000, cost: 0.5, at: '2026-10-01 00:30:00' });
  settled(b.db, 'x1', { licence: 'lic_other', topup: 7_000_000, cost: 1 });
  const r = await branchAiReport(b.env, '2026-Q4');
  assert.equal(r.source_as_of && Number.isFinite(Date.parse(r.source_as_of)), true, 'no freshness');
  assert.match(r.source, /licenceAiPeriod/);
  assert.equal(r.lines.length, 1, 'another licence\'s runs were reported as this branch\'s');
  assert.deepEqual([r.lines[0].currency, r.lines[0].runs, r.lines[0].billed_micro, r.lines[0].cost_micro, r.lines[0].margin_micro],
    ['USD', 2, 3_000_000, 1_500_000, 1_500_000]);
  assert.equal(r.lines[0].state, 'incomplete', 'runs naming another licence left the line complete');
  assert.match(r.lines[0].reason ?? '', /1 runs on this branch name another licence/);
  validateAiReport(r);

  const u = branch();
  settled(u.db, 'b1', { licence: 'lic_fr', topup: 500_000, cost: null });
  const un = await branchAiReport(u.env, '2026-Q4');
  assert.deepEqual([un.lines[0].billed_micro, un.lines[0].cost_micro, un.lines[0].margin_micro, un.lines[0].state], [null, null, null, 'not_recorded']);

  const clean = branch();
  settled(clean.db, 'c1', { licence: 'lic_fr', topup: 2_000_000, cost: 1 });
  assert.equal((await branchAiReport(clean.env, '2026-Q4')).state, 'complete');
  const empty = await branchAiReport(clean.env, '2026-Q3');
  assert.deepEqual([empty.state, empty.lines.length], ['not_recorded', 0]);
});

test('a branch that cannot read its AI store or name its licence reports unreadable, and never throws', async () => {
  const noTables = aiBudgetFixture();
  const r = await branchAiReport({ DB: noTables.DB, BRANCH_CODE: 'fr' } as any, '2026-Q4');
  assert.deepEqual([r.state, r.lines.length], ['unreadable', 0]);
  const noLicence = branch(null);
  settled(noLicence.db, 'a1', { licence: 'lic_fr', topup: 1_000_000, cost: 1 });
  assert.equal((await branchAiReport(noLicence.env, '2026-Q4')).state, 'unreadable');
  assert.equal((await branchAiReport(branch().env, 'nonsense')).state, 'unreadable');
});

test('the daily push carries the AI section to HQ, which files it under the branch\'s licence', async () => {
  const h = await hq();
  const b = branch();
  settled(b.db, 'a1', { licence: 'lic_fr', topup: 2_000_000, cost: 1 });
  const binding = { reportUsage: (code: string, secret: string, period: string, figures: any[], aiReport?: AiUsageReport) =>
    reportUsage(h.env, code, secret, period, figures, aiReport) };
  const res = await pushUsageReport({ ...b.env, RPC_SECRET: h.secrets.fr, HQ: binding }, new Date('2026-11-20T05:10:00Z'));
  assert.equal(res.sent, true, JSON.stringify(res));
  assert.deepEqual(rows(h.db).map((x: any) => [x.licence_uid, x.period, x.currency, x.billed_micro, x.cost_micro, x.margin_micro]),
    [['lic_fr', '2026-Q4', 'USD', 2_000_000, 1_000_000, 1_000_000]], 'Q3 had no run and must leave no row');
});
