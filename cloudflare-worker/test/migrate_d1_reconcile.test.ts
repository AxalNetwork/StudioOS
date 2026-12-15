// D10468 (#10468) — after an interrupted run, the runner says per pending file
// whether its objects are absent, all present, partly present or not readable
// from the schema, and `--record` writes a missing ledger row only for a file
// whose every object is present.
//
// Every case runs against a real SQLite file on disk (node:sqlite), through
// the same pure functions scripts/migrate-d1.mjs calls with wrangler-backed
// probes. The CLI wiring is checked from its source, because the CLI reaches
// the database only through `wrangler d1 execute`.
//
// Run:
//   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
//     --test cloudflare-worker/test/migrate_d1_reconcile.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { LEDGER_DDL, LEDGER_TABLE, listMigrationFiles, planActions, applyPlan } from '../../scripts/lib/migrationPlan.mjs';
import {
  STATE,
  RECONCILE_JSON_MARK,
  schemaEffects,
  reconcileFile,
  reconcilePending,
  reconcileLines,
  reconcileRecord,
  recordDecision,
  recordStatement,
  partialWarningLines,
} from '../../scripts/lib/migrationReconcile.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = fs.readFileSync(path.join(HERE, '..', '..', 'scripts', 'migrate-d1.mjs'), 'utf8');

const BASE = 'CREATE TABLE deals (id INTEGER PRIMARY KEY, name TEXT);\n';
const FILES: Record<string, string> = {
  // Applied by an earlier run whose ledger write failed (`record-after-apply`).
  '202612150001_10468_ran_unrecorded.sql':
    'CREATE TABLE IF NOT EXISTS deal_notes (id INTEGER PRIMARY KEY, deal_id INTEGER, body TEXT);\n' +
    'CREATE INDEX IF NOT EXISTS idx_deal_notes_deal ON deal_notes(deal_id);\n' +
    'ALTER TABLE deals ADD COLUMN stage TEXT;\n',
  // Three columns; the Worker's runtime DDL already added one of them.
  '202612150002_10468_partly_there.sql':
    'ALTER TABLE deals ADD COLUMN owner_id INTEGER;\n' +
    'ALTER TABLE deals ADD COLUMN closed_at TEXT;\n' +
    'ALTER TABLE deals ADD COLUMN source TEXT;\n',
  // Data only: the schema cannot show whether it ran.
  '202612150003_10468_seed_stage.sql': "UPDATE deals SET name = 'unnamed' WHERE name IS NULL;\n",
  // Never ran.
  '202612150004_10468_untouched.sql':
    'CREATE TABLE IF NOT EXISTS deal_tags (deal_id INTEGER, tag TEXT);\n' +
    'CREATE UNIQUE INDEX IF NOT EXISTS idx_deal_tags ON deal_tags(deal_id, tag);\n',
};
const [RAN, PARTLY, DATA, UNTOUCHED] = Object.keys(FILES);

type DB = InstanceType<typeof DatabaseSync>;

/** A database file in the state an interrupted run leaves: RAN executed but unrecorded, one column of PARTLY added at runtime. */
function interrupted() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-10468-'));
  const migrations = path.join(dir, 'migrations');
  fs.mkdirSync(migrations);
  for (const [name, sql] of Object.entries(FILES)) fs.writeFileSync(path.join(migrations, name), sql);
  const dbPath = path.join(dir, 'd1.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(BASE);
  db.exec(LEDGER_DDL);
  db.prepare(`INSERT INTO ${LEDGER_TABLE} (filename, checksum, applied_at) VALUES (?, ?, ?)`).run('000_earlier.sql', 'abc', '2026-12-01 00:00:00');
  db.exec(FILES[RAN]);
  db.exec('ALTER TABLE deals ADD COLUMN closed_at TEXT');
  return { dir, dbPath, db, files: listMigrationFiles(migrations) };
}

const probes = (db: DB) => ({
  objectExists: (type: string, name: string) =>
    db.prepare('SELECT 1 FROM sqlite_master WHERE type = ? AND name = ?').get(type, name) !== undefined,
  tableColumns: (t: string) =>
    new Set((db.prepare(`PRAGMA table_info(${t})`).all() as any[]).map((r) => String(r.name).toLowerCase())),
});
const ledger = (db: DB) =>
  db.prepare(`SELECT filename, checksum, applied_at FROM ${LEDGER_TABLE} ORDER BY filename`).all() as any[];
const appliedSet = (db: DB) => new Map(ledger(db).map((r) => [r.filename, r.checksum]));
const byFile = (results: any[]) => Object.fromEntries(results.map((r) => [r.file, r]));

/** What `--record <name>` does, with the CLI's own decision and statement. */
function record(db: DB, files: any[], name: string) {
  const decision = recordDecision(name, files, appliedSet(db), probes(db));
  if (decision.ok) db.exec(recordStatement(decision.file));
  return decision;
}

test('each pending file gets one of the four states from the live schema', () => {
  const { db, files } = interrupted();
  const got = byFile(reconcilePending(files, appliedSet(db), probes(db)));
  assert.deepEqual(Object.keys(got), [RAN, PARTLY, DATA, UNTOUCHED]);
  assert.equal(got[RAN].state, STATE.PRESENT);
  assert.deepEqual(got[RAN].present, ['table deal_notes', 'column deals.stage', 'index idx_deal_notes_deal']);
  assert.equal(got[PARTLY].state, STATE.PARTIAL);
  assert.deepEqual(got[PARTLY].present, ['column deals.closed_at']);
  assert.deepEqual(got[PARTLY].missing, ['column deals.owner_id', 'column deals.source']);
  assert.equal(got[DATA].state, STATE.UNREADABLE);
  assert.match(got[DATA].reason, /UPDATE deals/);
  assert.equal(got[UNTOUCHED].state, STATE.UNAPPLIED);
  assert.deepEqual(got[UNTOUCHED].missing, ['table deal_tags', 'index idx_deal_tags']);
});

test('--record writes exactly one row, with the file checksum, for a present file', () => {
  const { db, files } = interrupted();
  const before = ledger(db);
  const decision = record(db, files, RAN);
  assert.equal(decision.ok, true);
  const after = ledger(db);
  assert.equal(after.length, before.length + 1);
  const row = after.find((r) => r.filename === RAN);
  assert.equal(row.checksum, files.find((f) => f.name === RAN).checksum);
  assert.deepEqual(after.filter((r) => r.filename !== RAN), before, 'an existing ledger row is never updated or deleted');
  // Recorded, it is no longer pending.
  assert.deepEqual(reconcilePending(files, appliedSet(db), probes(db)).map((r) => r.file), [PARTLY, DATA, UNTOUCHED]);
});

test('--record refuses a partial, an unreadable and an untouched file, and writes nothing', () => {
  const { db, files } = interrupted();
  const before = ledger(db);
  const partial = record(db, files, PARTLY);
  assert.equal(partial.ok, false);
  assert.match(partial.reason, /is partial; missing column deals\.owner_id, column deals\.source/);
  const data = record(db, files, DATA);
  assert.equal(data.ok, false);
  assert.match(data.reason, /not readable from the schema/);
  const untouched = record(db, files, UNTOUCHED);
  assert.equal(untouched.ok, false);
  assert.match(untouched.reason, /is unapplied/);
  assert.equal(record(db, files, 'nope.sql').ok, false);
  assert.deepEqual(ledger(db), before);
});

test('--record never rewrites a row that exists', () => {
  const { db, files } = interrupted();
  assert.equal(record(db, files, RAN).ok, true);
  const before = ledger(db);
  const again = record(db, files, RAN);
  assert.equal(again.ok, false);
  assert.match(again.reason, /already has a ledger row/);
  // Its statement is a plain INSERT: even run directly, it fails rather than replacing.
  assert.throws(() => db.exec(recordStatement(files.find((f) => f.name === RAN))), /UNIQUE|constraint/i);
  assert.match(recordStatement(files[0]), /^INSERT INTO /);
  assert.deepEqual(ledger(db), before);
});

test('--reconcile leaves the database file byte for byte unchanged', () => {
  const { db, dbPath, files } = interrupted();
  db.close();
  const before = fs.readFileSync(dbPath);
  const ro = new DatabaseSync(dbPath, { readOnly: true });
  const lines = reconcileLines({
    results: reconcilePending(files, appliedSet(ro), probes(ro)),
    database: 'local',
    generatedAt: '2026-12-15T00:00:00.000Z',
    flags: ['--local'],
  });
  ro.close();
  assert.ok(lines.length > 4);
  assert.ok(before.equals(fs.readFileSync(dbPath)));
});

test('the report is one marked record in the plan format, then prose naming the next step', () => {
  const { db, files } = interrupted();
  const results = reconcilePending(files, appliedSet(db), probes(db));
  const lines = reconcileLines({ results, database: 'production', generatedAt: '2026-12-15T00:00:00.000Z', candidate: 'abc1234', flags: ['--remote'] });
  const marked = lines.filter((l) => l.startsWith(RECONCILE_JSON_MARK));
  assert.equal(marked.length, 1);
  assert.equal(lines.indexOf(marked[0]), 0);
  const record = JSON.parse(marked[0].slice(RECONCILE_JSON_MARK.length));
  assert.deepEqual(record, reconcileRecord({ results, database: 'production', generatedAt: '2026-12-15T00:00:00.000Z', candidate: 'abc1234' }));
  assert.equal(record.version, 1);
  assert.equal(record.kind, 'reconcile');
  assert.equal(record.rowCount, 4);
  assert.deepEqual(record.rows.map((r: any) => r.state), [STATE.PRESENT, STATE.PARTIAL, STATE.UNREADABLE, STATE.UNAPPLIED]);
  const prose = lines.join('\n');
  assert.match(prose, /Read only; nothing was written/);
  assert.match(prose, /not that this file created them/);
  assert.ok(prose.includes(`node scripts/migrate-d1.mjs --remote --record ${RAN}`));
});

test('no output path suggests --baseline', () => {
  const { db, files } = interrupted();
  const results = reconcilePending(files, appliedSet(db), probes(db));
  const outputs = [
    ...reconcileLines({ results, database: 'production', generatedAt: 't', flags: ['--remote'] }),
    ...[RAN, PARTLY, DATA, UNTOUCHED, 'nope.sql'].map((n) => String(recordDecision(n, files, appliedSet(db), probes(db)).reason ?? '')),
  ].join('\n');
  assert.doesNotMatch(outputs, /--baseline/);
  // The CLI's reconcile and record paths, and the record-after-apply message.
  const paths = CLI.slice(CLI.indexOf('function schemaProbes'), CLI.indexOf('function main'));
  assert.ok(paths.length > 500);
  assert.doesNotMatch(paths, /--baseline/);
  const afterApply = CLI.slice(CLI.indexOf("if (phase === 'record-after-apply') {"), CLI.indexOf('migration(s) applied before the'));
  assert.match(afterApply, /--record \$\{file\.name\}/);
  assert.match(afterApply, /--reconcile/);
  assert.doesNotMatch(afterApply, /--baseline|INSERT OR REPLACE/);
});

test('the CLI keeps reconcile read only and records with the checked decision', () => {
  const run = CLI.slice(CLI.indexOf('function reconcileRun'), CLI.indexOf('function recordRun'));
  assert.doesNotMatch(run, /LEDGER_DDL|INSERT|DELETE|UPDATE|recordStatement/);
  const rec = CLI.slice(CLI.indexOf('function recordRun'), CLI.indexOf('function main'));
  assert.ok(rec.indexOf('recordDecision(') < rec.indexOf('recordStatement('), 'the re-check comes before the write');
  assert.match(rec, /if \(!decision\.ok\) fail\(/);
  // Reconcile and record return before the live run creates the ledger.
  const dispatch = CLI.indexOf('if (MODE_RECONCILE || RECORD_FILE != null)');
  assert.ok(dispatch > 0 && dispatch < CLI.indexOf('wrangler(target, { command: LEDGER_DDL })'));
});

test('a plain apply of the same files is unchanged by this task', () => {
  const { db, files } = interrupted();
  const exec = (f: { sql: string }) => db.exec(f.sql);
  const rec = (f: { name: string; checksum: string }) =>
    db.prepare(`INSERT OR REPLACE INTO ${LEDGER_TABLE} (filename, checksum, applied_at) VALUES (?, ?, datetime('now'))`).run(f.name, f.checksum);
  // RAN's table and index are IF NOT EXISTS but its ADD COLUMN is not: a plain apply fails on it, as on main.
  const result = applyPlan(planActions(files, appliedSet(db), { mode: 'apply' }), { exec, record: rec });
  assert.equal(result.failure?.file.name, RAN);
  assert.match(String(result.failure?.error?.message), /duplicate column name: stage/);
});

test('schemaEffects reads only statements whose effect the schema shows', () => {
  assert.deepEqual(schemaEffects('CREATE VIEW IF NOT EXISTS v_deals AS SELECT id FROM deals;'), {
    readable: true, tables: [], columns: [], indexes: [], triggers: [], views: ['v_deals'],
  });
  const trig = schemaEffects('CREATE TRIGGER IF NOT EXISTS trg_d AFTER INSERT ON deals BEGIN UPDATE deals SET name = name; END;');
  assert.equal(trig.readable, true);
  assert.deepEqual((trig as any).triggers, ['trg_d']);
  for (const sql of [
    'INSERT INTO deals (name) VALUES (1);',
    'DELETE FROM deals;',
    'DROP TABLE deals;',
    'DROP INDEX idx_x;',
    'ALTER TABLE deals RENAME TO deals_old;',
    'ALTER TABLE deals RENAME COLUMN name TO title;',
    'CREATE TEMP TABLE scratch (x);',
    'PRAGMA foreign_keys = ON;',
    'CREATE TABLE t2 (id INTEGER);\nINSERT INTO t2 VALUES (1);',
    '-- a comment only\n',
  ]) {
    assert.equal(schemaEffects(sql).readable, false, sql);
  }
  // A view or trigger the live schema lacks is missing, like a table.
  const db = new DatabaseSync(':memory:');
  db.exec(BASE);
  const r = reconcileFile({ name: 'v.sql', checksum: 'c', sql: 'CREATE VIEW v_deals AS SELECT id FROM deals;' }, probes(db));
  assert.equal(r.state, STATE.UNAPPLIED);
  db.exec('CREATE VIEW v_deals AS SELECT id FROM deals');
  assert.equal(reconcileFile({ name: 'v.sql', checksum: 'c', sql: 'CREATE VIEW v_deals AS SELECT id FROM deals;' }, probes(db)).state, STATE.PRESENT);
  const trigSql = 'CREATE TRIGGER trg_d AFTER INSERT ON deals BEGIN UPDATE deals SET name = name; END;';
  assert.equal(reconcileFile({ name: 't.sql', checksum: 'c', sql: trigSql }, probes(db)).state, STATE.UNAPPLIED);
  db.exec(trigSql);
  assert.equal(reconcileFile({ name: 't.sql', checksum: 'c', sql: trigSql }, probes(db)).state, STATE.PRESENT);
});

test('owner answer C: a plain apply warns about a partial pending file and still applies', () => {
  const { db, files } = interrupted();
  const results = reconcilePending(files, appliedSet(db), probes(db));
  const lines = partialWarningLines(results);
  // Only PARTLY is partial: RAN is present, DATA unreadable, UNTOUCHED unapplied.
  assert.equal(lines.filter((l) => /^  partial /.test(l)).length, 1);
  assert.match(lines.join('\n'), new RegExp(`partial ${PARTLY}`));
  assert.match(lines.join('\n'), /missing: column deals\.owner_id, column deals\.source/);
  assert.match(lines[0], /does not stop the run/);
  assert.doesNotMatch(lines.join('\n'), /--baseline/);
  assert.deepEqual(partialWarningLines(results.filter((r) => r.state !== STATE.PARTIAL)), []);
  // The CLI warns in apply mode only, before applying, and never fails on the check.
  const warn = CLI.slice(CLI.indexOf('function warnPartialPending'), CLI.indexOf('function main'));
  assert.match(warn, /try \{[\s\S]*partialWarningLines[\s\S]*\} catch/);
  assert.doesNotMatch(warn, /fail\(|process\.exit|throw /);
  const call = CLI.indexOf('else warnPartialPending(target, files, appliedSet);');
  assert.ok(call > CLI.indexOf('if (MODE_BASELINE) printAudit(files);'));
  assert.ok(call < CLI.indexOf('const result = applyPlan(actions, { exec, record });'));
});
