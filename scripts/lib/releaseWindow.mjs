// D8532 (#8532): rehearse the window between the release's two writes.
//
// The production release (`cloudflare-worker-deploy.yml`) applies the D1
// migrations and then publishes the Worker. If the publish fails, the OLD
// Worker keeps serving on the NEW schema until a retry or a forward fix lands.
// The rollback classifier (`rollbackClass.mjs`, D7151) reasons about that
// window; this module runs it, locally, over synthetic data:
//
//   1. the base commit's schema (its `schema_baseline.sql` plus its migrations
//      above the cutoff, every file in the `schema_migrations` ledger, as a
//      production that ran the base release holds it), seeded by the BASE
//      Worker: an account with an entitlement, an access grant, a project, a
//      TOTP sign-in, and a hashed asset in the ASSETS stub;
//   2. the candidate's pending migrations, applied the way `migrate-d1.mjs`
//      applies them: the same plan (`planActions`/`applyPlan`), each file as one
//      transaction (D1 rolls a `--file` back on its first error, DEPLOY.md §4c),
//      and a ledger row after each;
//   3. publication stops: the BASE Worker answers the fixed probes on the
//      migrated database, and each answer must equal its answer before the
//      migration. A difference makes the release need manual recovery;
//   4. the retry: the ledger-driven re-run must plan nothing; each pending file
//      is retried where a run killed between its execute and its ledger write
//      (`record-after-apply`) leaves it: the files before it recorded, its own
//      SQL committed, its row missing and no later file applied (D10471). The
//      retry is the runner's own, adoption included (D8936), and must converge,
//      adopt, or refuse and roll back; forward fixes run;
//      then the CANDIDATE Worker on that database must answer exactly as the
//      candidate Worker does on a clean build of the candidate schema, and both
//      ledgers must hold the same files and checksums;
//   5. a migration the classifier calls `manual`, or any release whose step 3
//      diverged, must name a forward fix (`-- forward-fix: <repo path>.sql` in
//      the migration) that step 4 ran;
//   6. (D10472) the rollback: the CANDIDATE Worker writes rows through its own
//      routes, then both Workers answer the probes on that database. The base
//      Worker must read those rows as the candidate does; a probe it misreads
//      makes the rollback manual, and a pending migration must say so
//      (`-- rollback: manual <reason>`), because the release's own class comes
//      from the migration's text and cannot see it;
//   7. the report names the base SHA, the candidate SHA and every pending file
//      with its checksum, so the release evidence can cite it.
//
// Durable Object migrations cannot run in this harness (node:sqlite and the
// Worker's fetch handler, no workerd): a new tag is reported "not rehearsed",
// with the reason, and does not fail the run.
//
// Why node:sqlite and the Worker tests' D1 adapter rather than `wrangler dev`:
// it is the database build every Worker test already trusts (D4133,
// `_d1_sqlite.mjs`), SQLite is D1's engine, it needs no Cloudflare account or
// network, and a probe costs seconds instead of a workerd boot per Worker and
// phase. What it does not model is recorded in D8532.md.

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import {
  BASELINE_CUTOFF, LEDGER_DDL, LEDGER_TABLE, applyPlan, checksum, compareMigrations,
  listMigrationFiles, migrationNumber, planActions,
} from './migrationPlan.mjs';
import { splitStatements } from '../dr-drill-split.mjs';
import { sameEvidence, tableEvidence } from './rowEvidence.mjs';
import { withPresentColumnAdoption } from './migrationAdopt.mjs';
import { classifyMigrations, planFromLog, previousVersion, productionConfig, tablesIn } from './rollbackClass.mjs';

export const DB_OPTIONS = Object.freeze({ enableForeignKeyConstraints: false, enableDoubleQuotedStringLiterals: true });
const PROBE_SCRIPT = fileURLToPath(new URL('../release-window-probe.mjs', import.meta.url));

/**
 * What each probe (release-window-probe.mjs) must answer, from the base Worker on its own schema and from the candidate
 * Worker on both of its databases. This is also the only list of the probes every answer set must hold (D10469): a new
 * probe adds its line here. A pull request that changes one of these answers on purpose changes its line. The base
 * Worker still gives the old answer, so the line accepts both for that release.
 */
export const HEALTHY = Object.freeze({
  'sign-in': (a) => a.status === 200,
  'sign-in:me': (a) => a.status === 200 && a.id != null,
  'entitlement:paid': (a) => a.status === 200 && a.passed_gate === true,
  'entitlement:free': (a) => a.status === 402,
  'grant:member': (a) => a.status === 200 && a.name != null,
  'grant:outsider': (a) => a.status === 403 || a.status === 404,
  'list:projects': (a) => a.status === 200 && Array.isArray(a.rows) && a.rows.length > 0,
  'asset:hashed': (a) => a.status === 200,
  'asset:missing': (a) => a.status === 404,
});

const open = (file) => new DatabaseSync(file, DB_OPTIONS);

/** Run one migration file the way D1 runs `--file`: all of it or none of it. */
export function execAsOneTransaction(db, sql) {
  db.exec('SAVEPOINT release_window_file');
  try {
    db.exec(sql);
    db.exec('RELEASE release_window_file');
  } catch (error) {
    db.exec('ROLLBACK TO release_window_file');
    db.exec('RELEASE release_window_file');
    throw error;
  }
}

function recordLedger(db, file) {
  db.prepare(`INSERT OR REPLACE INTO ${LEDGER_TABLE} (filename, checksum, applied_at) VALUES (?, ?, datetime('now'))`)
    .run(file.name, file.checksum);
}

export function readLedger(db) {
  return new Map(db.prepare(`SELECT filename, checksum FROM ${LEDGER_TABLE}`).all().map((r) => [r.filename, r.checksum]));
}

// ── the live interval (D10275) ──

const COMMIT = /^[0-9a-f]{40}$/;

/**
 * The interval a production release is about to cross, from the evidence its preflight recorded before any write:
 *
 *   deployments    previous-deployments.json, parsed (`wrangler deployments list --json`)
 *   planLog        migration-plan.log (`migrate-d1.mjs --remote --dry-run`)
 *   rollbackClass  rollback-class.json, parsed: it read the live version once already (D7151) and holds the commit
 *                  that version was deployed from
 *
 * Answers `{ status: 'known', version, commit, pending, notes }` with the pending files in the order the runner would
 * apply them, or `{ status: 'unknown', reasons }`. Any part that is missing, malformed or about another version is
 * unknown: nothing here is guessed from the checkout.
 */
export function liveInterval({ deployments = null, planLog = null, rollbackClass = null } = {}) {
  const reasons = [];
  const live = previousVersion(deployments);
  if (!live.id) reasons.push(live.split ? 'the live deployment splits traffic across versions' : 'the live Worker version was not recorded');
  const commit = rollbackClass?.deployedCommit ?? null;
  const seen = Array.isArray(rollbackClass?.liveDeploymentVersions) ? rollbackClass.liveDeploymentVersions.map((v) => v?.id) : [];
  if (live.id && !(seen.length === 1 && seen[0] === live.id)) reasons.push('the live version\'s commit was read for another version, or not at all');
  else if (live.id && !COMMIT.test(String(commit ?? ''))) reasons.push('the live version does not name the commit it was deployed from');
  const plan = planFromLog(planLog);
  // The prose plan is not enough: it cannot say what a live run would do to each file (D10467).
  if (plan.source !== 'json' || plan.pending == null) reasons.push('the migration plan was not recorded or could not be read');
  else if (plan.reasons.some((x) => x.rule === 'plan-mark')) reasons.push('the plan marks a file applied without running it, which the rehearsal cannot reproduce');
  if (reasons.length) return { status: 'unknown', reasons };
  const notes = [];
  const files = (rule) => plan.reasons.filter((x) => x.rule === rule).map((x) => x.file);
  for (const [rule, says] of [
    ['plan-adopt', 'production already has columns these files add, so the live run adopts them; the rehearsal runs the whole file'],
    ['plan-predicted-fail', 'the plan predicts these files fail in production'],
    ['plan-prediction-unknown', 'the plan could not predict these files\' outcome in production'],
  ]) if (files(rule).length) notes.push(`${says}: ${files(rule).join(', ')}`);
  return { status: 'known', version: live.id, commit, pending: plan.pending, notes };
}

/**
 * What is no longer as it was rehearsed, from the deployments and the plan read again before the write; empty when
 * nothing changed. A second read that cannot be understood is itself a change: the rehearsal no longer stands.
 */
export function intervalChanges(before, { deployments = null, planLog = null } = {}) {
  const out = [];
  const live = previousVersion(deployments).id;
  if (!live) out.push('the live Worker version could not be read again');
  else if (live !== before?.version) out.push('the live Worker version changed');
  const plan = planFromLog(planLog);
  if (plan.source !== 'json' || plan.pending == null) out.push('the migration plan could not be read again');
  else if (JSON.stringify(plan.pending) !== JSON.stringify(before?.pending)) out.push('the pending migrations changed');
  return out;
}

/**
 * The files production has applied when exactly `pending` are not: every file of the live commit and of the
 * candidate, less the pending ones, each in the live commit's version where it has one. Production can be ahead of
 * its Worker (a release that migrated and then failed to publish), and this is what says so.
 */
export function appliedInProduction(baseFiles, candidateFiles, pending) {
  const waiting = new Set(pending);
  const byName = new Map([...candidateFiles, ...baseFiles].map((f) => [f.name, f]));
  return [...byName.values()].filter((f) => !waiting.has(f.name)).sort((a, b) => compareMigrations(a.name, b.name));
}

/**
 * The base commit's database as production holds it after the base release:
 * the baseline, every migration above the cutoff, and a ledger naming every
 * file (the ones at or below the cutoff as a bootstrap marks them). `applied`,
 * when given, replaces the base commit's own list (`appliedInProduction`).
 */
export function buildBaseDatabase(file, sqlDir, applied = null) {
  const files = applied ?? listMigrationFiles(join(sqlDir, 'migrations'));
  // Built in memory and written out once: a file-backed build commits (and
  // syncs) after every statement, which is minutes instead of seconds.
  const db = new DatabaseSync(':memory:', DB_OPTIONS);
  try {
    db.exec(readFileSync(join(sqlDir, 'schema_baseline.sql'), 'utf8'));
    db.exec(LEDGER_DDL);
    for (const f of files) {
      if (migrationNumber(f.name) > BASELINE_CUTOFF) db.exec(f.sql);
      recordLedger(db, f);
    }
    db.prepare('VACUUM INTO ?').run(file);
  } finally { db.close(); }
  return files;
}

/** Step 2 (and the ledger-driven half of step 4): plan against the ledger, apply, record. */
export function applyPending(file, candidateFiles) {
  const db = open(file);
  try {
    db.exec(LEDGER_DDL);
    const ledger = readLedger(db);
    const actions = planActions(candidateFiles, ledger, { mode: 'apply' });
    const drift = actions.filter((a) => a.changed).map((a) => a.file.name);
    const result = applyPlan(actions, {
      exec: (f) => execAsOneTransaction(db, f.sql),
      record: (f) => recordLedger(db, f),
    });
    return {
      planned: actions.filter((a) => a.action === 'apply').map((a) => a.file.name),
      applied: result.applied.map((a) => a.file.name),
      drift,
      failure: result.failure ? { file: result.failure.file.name, phase: result.failure.phase, error: String(result.failure.error?.message ?? result.failure.error) } : null,
    };
  } finally { db.close(); }
}

/** Every object's SQL and the evidence of every table's rows (`rowEvidence.mjs`). */
export function fingerprint(db) {
  const out = new Map();
  const objects = db.prepare("SELECT type, name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all();
  for (const o of objects) out.set(`${o.type} ${o.name}`, { sql: String(o.sql ?? ''), rows: o.type === 'table' ? tableEvidence(db, o.name) : null });
  return out;
}

/** The objects not shown to be the same. A table neither side could read is one of them (`unreadableIn`). */
export function fingerprintDiff(a, b) {
  const same = (x, y) => !!x && !!y && x.sql === y.sql && (x.rows === null ? y.rows === null : sameEvidence(x.rows, y.rows));
  return [...new Set([...a.keys(), ...b.keys()])].filter((k) => !same(a.get(k), b.get(k))).sort();
}

/** The tables at least one of two fingerprints could not read: nothing is known about their rows. */
export function unreadableIn(a, b) {
  return [...new Set([...a, ...b].filter(([, o]) => o.rows?.unreadable).map(([k]) => k.replace(/^table /, '')))].sort();
}

// ── relationships (D10470) ──

const named = (db, pragma, table) => db.prepare(`PRAGMA ${pragma}("${String(table).replace(/"/g, '""')}")`).all();

/**
 * The relationships a database holds and the rows that break them, as names and counts only. `keys` is each table's
 * declared foreign keys; `broken` counts, for each `child -> parent`, the rows with no parent. A relationship SQLite
 * cannot check at all is counted once, as `(mismatch)` when the parent has no matching key and `(no such table)` when
 * there is no parent table: D1 refuses writes to it even while it holds no row.
 */
export function relationships(db) {
  const keys = new Map(); const broken = new Map();
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
  const known = new Set(tables.map((t) => t.toLowerCase()));
  for (const t of tables) {
    const list = named(db, 'foreign_key_list', t);
    if (!list.length) continue;
    // Without `id`: SQLite numbers the keys by their place in the table's text, which a rebuild may change.
    keys.set(t, JSON.stringify(list.map(({ table, from, to, on_update, on_delete, match, seq }) => [table, seq, from, to, on_update, on_delete, match].join(' ')).sort()));
    const count = (parent, n = 1) => { const k = `${t} -> ${parent}`; broken.set(k, (broken.get(k) ?? 0) + n); };
    for (const parent of new Set(list.map((k) => k.table))) if (!known.has(parent.toLowerCase())) count(`${parent} (no such table)`);
    try { for (const r of named(db, 'foreign_key_check', t)) count(r.parent); } catch (e) {
      count(`${/referencing "([^"]+)"/.exec(String(e?.message))?.[1] ?? 'unknown'} (mismatch)`);
    }
  }
  return { keys, broken };
}

const asRows = (map) => [...map].map(([relationship, count]) => ({ relationship, count }));

/** What the pending files did to the relationships: rows broken before them, rows broken by them, and the tables whose keys changed. */
export function relationshipChanges(before, after) {
  const added = new Map([...after.broken].map(([k, n]) => [k, n - (before.broken.get(k) ?? 0)]).filter(([, n]) => n > 0));
  return {
    pre_existing: asRows(before.broken), introduced: asRows(added),
    changed_tables: [...new Set([...before.keys.keys(), ...after.keys.keys()])].filter((t) => before.keys.get(t) !== after.keys.get(t)).sort(),
  };
}

const oneLine = (sql) => String(sql).replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);

/** The first of `statements` the database refuses, run in order and rolled back; null when none does. */
function refusedStatement(db, statements) {
  db.exec('SAVEPOINT release_window_name');
  try {
    for (const sql of statements) {
      try { db.exec(sql); } catch { return oneLine(sql); }
    }
    return null;
  } finally {
    db.exec('ROLLBACK TO release_window_name');
    db.exec('RELEASE release_window_name');
  }
}

/** `PRAGMA table_info` as `migrate-d1.mjs` hands it to the adoption rule: rows by lower-cased column name. */
const tableColumnsOf = (db) => (table) => new Map(db.prepare(`PRAGMA table_info("${String(table).replace(/"/g, '""')}")`).all().map((r) => [String(r.name).toLowerCase(), r]));

/**
 * One retry of the plain apply run, stopped after `file`: the runner's plan from the ledger, its apply loop and its
 * adoption rule. The database is left as the retry leaves it.
 */
function retryOnce(db, file, candidateFiles) {
  const next = planActions(candidateFiles, readLedger(db), { mode: 'apply' }).find((a) => a.action === 'apply');
  if (next?.file.name !== file.name) throw new Error(`the runner would retry ${next?.file.name ?? 'nothing'} here, not ${file.name}`);
  const before = fingerprint(db);
  // What the last batch the runner sent holds, so a refusal can name the statement in it.
  let batch = [];
  const send = (sql, statements) => { batch = statements; execAsOneTransaction(db, sql); };
  const exec = withPresentColumnAdoption((f) => send(f.sql, splitStatements(f.sql).statements ?? []), {
    tableColumns: tableColumnsOf(db),
    execStatements: (statements) => send(statements.map((x) => (/;\s*$/.test(x) ? x : `${x};`)).join('\n'), statements),
  });
  const { failure } = applyPlan([next], { exec, record: (f) => recordLedger(db, f) });
  // The ledger row the retry writes is the point of it, not a change.
  const after = fingerprint(db);
  const unreadable = unreadableIn(before, after);
  const changed = fingerprintDiff(before, after).filter((k) => k !== `table ${LEDGER_TABLE}` && !unreadable.includes(k.replace(/^table /, '')));
  const columns = exec.adopted.flatMap((a) => a.columns);
  const row = { file: file.name, outcome: columns.length ? 'adopted' : 'converges' };
  if (columns.length) row.columns = columns;
  if (failure) Object.assign(row, { outcome: 'refused', statement: refusedStatement(db, batch), error: String(failure.error?.message ?? failure.error) });
  if (unreadable.length) Object.assign(row, { outcome: 'inconclusive', unreadable });
  if (changed.length) Object.assign(row, { outcome: 'changed', changed });
  return row;
}

/**
 * Step 4, the lost ledger row (D10471): what a retry does to each pending file, in the state it would really be
 * retried in. `dbFile` is the database BEFORE any pending file; it is migrated file by file, and at each one, with
 * its SQL committed and its ledger row not yet written, the runner's retry runs once and is rolled back. A run that
 * died after file n never applied file n+1, so a replay on the fully migrated database is not one of these states:
 * a later file can make an earlier retry look safe, or look unsafe.
 *
 *   converges  the SQL ran again and changed nothing; the row is written
 *   adopted    the runner adopted the file's present columns (D8936), changing nothing; the row is written
 *   refused    the retry failed and rolled back; the runner stops here (DEPLOY.md §4)
 *   changed    the second application altered schema or rows. It fails the step
 *   inconclusive  a table could not be read, so nothing shows the retry left its rows alone (D10470). It fails the step
 */
export function replayAtPrefix(dbFile, candidateFiles) {
  const db = open(dbFile);
  try {
    db.exec(LEDGER_DDL);
    const pending = planActions(candidateFiles, readLedger(db), { mode: 'apply' }).filter((a) => a.action === 'apply').map((a) => a.file);
    return pending.map((file) => {
      execAsOneTransaction(db, file.sql);
      db.exec('SAVEPOINT release_window_retry');
      let row;
      try { row = retryOnce(db, file, candidateFiles); } finally {
        db.exec('ROLLBACK TO release_window_retry');
        db.exec('RELEASE release_window_retry');
      }
      recordLedger(db, file);
      return row;
    });
  } finally { db.close(); }
}

/** `-- forward-fix: <repo path>` lines in a migration's text. */
export function forwardFixesOf(sql) {
  return [...String(sql).matchAll(/^\s*--\s*forward-fix:\s*(\S+)\s*$/gim)].map((m) => m[1]);
}

/** Durable Object migration tags the candidate adds over the base: not rehearsed here. */
export function durableObjectTags(baseToml, candidateToml) {
  const base = new Set(baseToml ? productionConfig(baseToml).migrationTags : []);
  const cand = candidateToml ? productionConfig(candidateToml).migrationTags : [];
  return cand.filter((t) => !base.has(t)).map((tag) => ({
    tag,
    status: 'not rehearsed',
    reason: 'a Durable Object migration runs only in workerd with Durable Objects bound; this harness runs the Worker\'s fetch handler on node:sqlite, and Cloudflare refuses a rollback across the tag (rollbackClass do-migration)',
  }));
}

/**
 * D10469: the probes an answer set gets wrong, `[{ probe, reason, answer }]`: `missing` when the set has no
 * answer, `unhealthy` when the answer is not the expected one, `unlisted` when `HEALTHY` does not say what is expected.
 */
export function unhealthyAnswers(answers) {
  const unlisted = Object.keys(answers ?? {}).filter((probe) => !Object.hasOwn(HEALTHY, probe))
    .map((probe) => ({ probe, reason: 'unlisted', answer: answers[probe] }));
  return Object.entries(HEALTHY).flatMap(([probe, ok]) => {
    const answer = answers?.[probe] ?? null;
    if (answer === null) return [{ probe, reason: 'missing', answer }];
    return ok(answer) ? [] : [{ probe, reason: 'unhealthy', answer }];
  }).concat(unlisted);
}
const namesOf = (rows) => rows.map((u) => (u.reason === 'unhealthy' ? u.probe : `${u.probe} ${u.reason}`)).join(', ');

/** Probe answers that differ, `[{ probe, before, after }]`. */
export function compareAnswers(before, after) {
  const names = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  return [...names].sort().filter((n) => JSON.stringify(before?.[n] ?? null) !== JSON.stringify(after?.[n] ?? null))
    .map((n) => ({ probe: n, before: before?.[n] ?? null, after: after?.[n] ?? null }));
}

/**
 * D10472: the probes the base Worker misreads once the candidate has written.
 * `before` and `after` are `{ base, candidate }` answers on the migrated
 * database, before and after the candidate's writes.
 *
 * The candidate's answer is the reference, not the base Worker's earlier one:
 * a row the candidate retired was listed before and still is, so only the
 * candidate's answer shows the misread. The two versions may also answer a
 * probe differently by design, whoever wrote the rows. Such a difference is
 * already there before the write and is unchanged by it, so it is returned
 * under `versions` and is not a misread. Anything the write changed is one. A
 * base answer that fails its health predicate is always one.
 */
export function rollbackMisreads(before, after) {
  const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
  const misread = [];
  const versions = [];
  for (const d of compareAnswers(after.candidate, after.base)) {
    const row = { probe: d.probe, candidate: d.before, base: d.after };
    const untouched = same(before.base?.[d.probe], after.base?.[d.probe]) && same(before.candidate?.[d.probe], after.candidate?.[d.probe]);
    (untouched ? versions : misread).push(row);
  }
  for (const [probe, ok] of Object.entries(HEALTHY)) {
    const base = after.base?.[probe] ?? null;
    if ((!base || !ok(base)) && !misread.some((m) => m.probe === probe)) misread.push({ probe, candidate: after.candidate?.[probe] ?? null, base });
  }
  return { misread, versions };
}

/** Rules that speak of a rollback only: they ask for no forward fix (step 5), whose window has no candidate-written row. */
const MARKER_RULES = new Set(['declared-manual', 'marker-malformed']);

/**
 * Run the probe script against one Worker tree and one database file. The
 * Worker is loaded with its own tree's TypeScript loader when it has one.
 */
export function runProbe({ worker, db, mode, sql = null, loader = null, timeoutMs = 300_000 }) {
  const own = join(worker, 'test', '_ts-loader.mjs');
  const hook = loader ?? (existsSync(own) ? own : fileURLToPath(new URL('../../cloudflare-worker/test/_ts-loader.mjs', import.meta.url)));
  const r = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--import', hook, PROBE_SCRIPT,
    '--worker', worker, '--db', db, '--mode', mode, ...(sql ? ['--sql', sql] : [])], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs });
  const marked = (mark) => String(r.stdout ?? '').split('\n').find((l) => l.startsWith(mark))?.slice(mark.length);
  const line = marked('@@probe ');
  // The tables whose write the foreign keys refused, whether or not the Worker said so (D10470).
  const refused = JSON.parse(marked('@@refused ') ?? '[]');
  if (r.status !== 0 || !line) {
    const said = `${r.error?.message ?? ''}\n${r.stderr ?? ''}`.trim().split('\n').slice(-12).join('\n');
    return { ok: false, refused, error: `probe ${mode} exited ${r.status}: ${said}` };
  }
  return { ok: true, refused, result: JSON.parse(line) };
}

/**
 * Step 1 on its own: build the base database, let the base Worker seed it, and
 * record the base Worker's answers on it. Returns the unseeded and seeded
 * files (both kept unchanged) and the answers, or `{ ok: false, error }`. Tests
 * prepare it once and pass it to every `rehearse` as `preparedBase`.
 */
export function prepareBase({ workDir, baseSqlDir, baseWorker, applied = null }) {
  const unseeded = join(workDir, 'base-unseeded.sqlite');
  const seeded = join(workDir, 'base-seeded.sqlite');
  const probeCopy = join(workDir, 'base-probed.sqlite');
  const files = buildBaseDatabase(unseeded, baseSqlDir, applied);
  copyFileSync(unseeded, seeded);
  const seed = runProbe({ worker: baseWorker, db: seeded, mode: 'seed' });
  if (!seed.ok) return { ok: false, error: `the base Worker could not seed the base schema: ${seed.error}` };
  // The probes write (a sign-in records a session); they run on a copy so the seeded file stays as seeded.
  copyFileSync(seeded, probeCopy);
  const answers = runProbe({ worker: baseWorker, db: probeCopy, mode: 'probe' });
  rmSync(probeCopy, { force: true });
  if (!answers.ok) return { ok: false, error: answers.error };
  const unhealthy = unhealthyAnswers(answers.result);
  if (unhealthy.length) {
    return { ok: false, answers: answers.result, error: `the base Worker on the base schema does not answer as expected (${namesOf(unhealthy)}), so nothing after it can be compared` };
  }
  return { ok: true, files, unseeded, seeded, answers: answers.result, refused: [...new Set([...seed.refused, ...answers.refused])].sort() };
}

/**
 * The whole rehearsal. Every path is absolute. `workDir` is an empty
 * directory the caller removes. `preparedBase`, when given, is a
 * `prepareBase` result to start from instead of building one.
 *
 *   baseSqlDir, baseWorker, baseToml       the base commit's sql/, cloudflare-worker/, wrangler.toml text
 *   candidateFiles                         `listMigrationFiles` of the candidate's migrations
 *   candidateRoot, candidateWorker, candidateToml
 *   baseSha, candidateSha                  for the report
 *   probe                                  tests only: stands in for `runProbe` in step 4
 *   pending                                the exact files production has not applied, in order (D10275). Without it they are
 *                                          the candidate's files the base commit lacks
 *   candidateFixture                       tests only, where one tree plays both Workers: `sql` that the candidate
 *                                          "wrote", and `answers(real)`, what a candidate that knows that state says
 */
export function rehearse(opts) {
  const { workDir, baseSqlDir, baseWorker, candidateWorker, candidateRoot, candidateFiles } = opts;
  const report = {
    issue: 8532, base_sha: opts.baseSha ?? null, candidate_sha: opts.candidateSha ?? null,
    migrations: [], classifier: null, steps: {}, durable_objects: durableObjectTags(opts.baseToml, opts.candidateToml),
    forward_fixes: [], rollback: null, verdict: 'fail', first_failure: null, notes: [],
  };
  const fail = (step, reason) => {
    report.steps[step] = { ...(report.steps[step] ?? {}), ok: false, reason };
    report.first_failure ??= { step, reason };
  };
  const pass = (step, extra = {}) => { report.steps[step] = { ...(report.steps[step] ?? {}), ...extra, ok: true }; };
  const db = (name) => join(workDir, `${name}.sqlite`);
  const ask = opts.probe ?? runProbe;

  // Step 1: the base schema, its ledger, and the synthetic data.
  let applied0 = null;
  if (opts.pending) {
    const own = new Set(candidateFiles.map((f) => f.name));
    const strange = opts.pending.filter((n) => !own.has(n));
    if (strange.length) { fail('1', `the plan names a pending file this candidate does not hold: ${strange.join(', ')}`); return finish(report); }
    const baseFiles = listMigrationFiles(join(baseSqlDir, 'migrations'));
    applied0 = appliedInProduction(baseFiles, candidateFiles, opts.pending);
    const names = new Set(baseFiles.map((f) => f.name));
    const ahead = applied0.filter((f) => !names.has(f.name)).map((f) => f.name);
    if (ahead.length) report.notes.push(`production has applied ${ahead.length} file(s) newer than the live Worker's commit, so the base Worker is checked on that schema: ${ahead.join(', ')}`);
  }
  const base = opts.preparedBase ?? prepareBase({ workDir, baseSqlDir, baseWorker, applied: applied0 });
  if (!base.ok) { fail('1', base.error); if (base.answers) report.steps['1'].answers = base.answers; return finish(report); }
  // A base this call prepared is its own: its files are moved, not copied (a CI runner's disk is not large).
  const take = opts.preparedBase ? copyFileSync : renameSync;
  take(base.seeded, db('migrated'));
  take(base.unseeded, db('reference'));
  const before = { result: base.answers };
  const baseNames = new Set(base.files.map((f) => f.name));
  const pending = candidateFiles.filter((f) => !baseNames.has(f.name)).sort((a, b) => compareMigrations(a.name, b.name));
  report.migrations = pending.map((f) => ({ file: f.name, checksum: f.checksum }));
  // The tables the base already has: a pending `CREATE TABLE IF NOT EXISTS` on one of them creates nothing.
  let priorTables = null;
  try {
    priorTables = tablesIn(readFileSync(join(baseSqlDir, 'schema_baseline.sql'), 'utf8'));
    for (const f of base.files) for (const t of tablesIn(f.sql)) priorTables.add(t);
  } catch { priorTables = null; }
  const classified = classifyMigrations(pending.map((f) => ({ name: f.name, sql: f.sql })), { priorTables });
  report.classifier = { class: classified.reasons.length ? 'manual' : pending.length ? 'auto-additive' : 'auto', reasons: classified.reasons.map((r) => ({ rule: r.rule, file: r.file, line: r.line, ...(MARKER_RULES.has(r.rule) ? { text: r.text } : {}) })) };
  pass('1', { base_files: base.files.length, answers: base.answers });

  // Kept unmigrated for step 4, which migrates it file by file.
  copyFileSync(db('migrated'), db('prefix'));

  // Step 2: the candidate's pending migrations, with the ledger.
  const readRelationships = () => { const d = open(db('migrated')); try { return relationships(d); } finally { d.close(); } };
  const related = readRelationships();
  // Kept unseeded, for the seeded writes again when a relationship changes.
  copyFileSync(db('reference'), db('relations'));
  const applied = applyPending(db('migrated'), candidateFiles);
  if (applied.drift.length) report.notes.push(`checksum drift (edited after the base applied them; the runner will not re-run them): ${applied.drift.join(', ')}`);
  if (applied.failure) { fail('2', `migration ${applied.failure.file} failed (${applied.failure.phase}): ${applied.failure.error}`); return finish(report); }
  pass('2', { applied: applied.applied });

  // Step 2, continued: the rows and the relationships the pending files leave behind (D10470).
  const keys = relationshipChanges(related, readRelationships());
  report.steps['2'].foreign_keys = keys;
  if (base.refused?.length) report.notes.push(`foreign keys already refuse the base Worker's writes to ${base.refused.join(', ')} before this release`);
  const newly = (r) => r.refused.filter((t) => !(base.refused ?? []).includes(t));
  if (keys.introduced.length) fail('2', `the pending migrations leave rows that break a foreign key: ${keys.introduced.map((x) => `${x.relationship}: ${x.count}`).join(', ')}`);
  if (keys.changed_tables.length) {
    // The seeded writes again, by the Worker that is live, on the new relationships.
    applyPending(db('relations'), candidateFiles);
    const again = runProbe({ worker: baseWorker, db: db('relations'), mode: 'seed' });
    keys.seeded_writes = again.ok && !newly(again).length ? 'accepted' : 'refused';
    if (keys.seeded_writes === 'refused') {
      fail('2', `the seeded writes fail once ${keys.changed_tables.join(', ')} changes its foreign keys: ${newly(again).length ? `refused on ${newly(again).join(', ')}` : again.error}`);
    }
  }
  rmSync(db('relations'), { force: true });

  // Step 3: publication stopped; the base Worker on the migrated schema.
  const window = runProbe({ worker: baseWorker, db: db('migrated'), mode: 'probe' });
  const diverged = window.ok ? compareAnswers(before.result, window.result) : [{ probe: '*', before: null, after: window.error }];
  if (newly(window).length) diverged.push({ probe: 'foreign keys', before: base.refused ?? [], after: window.refused });
  if (diverged.length) fail('3', 'the base Worker answers differently on the migrated schema: the release needs manual recovery');
  else pass('3');
  report.steps['3'].differences = diverged;

  // Step 4: the retry.
  const retry = applyPending(db('migrated'), candidateFiles);
  const replay = replayAtPrefix(db('prefix'), candidateFiles);
  rmSync(db('prefix'), { force: true });
  report.steps['4'] = { ledger_retry_planned: retry.planned, replay };
  if (retry.planned.length || retry.failure) fail('4', `the ledger-driven retry was not a no-op: planned ${retry.planned.join(', ') || 'nothing'}${retry.failure ? `, failed on ${retry.failure.file}` : ''}`);
  const blind = replay.filter((r) => r.unreadable);
  if (blind.length) fail('4', `inconclusive: a retry of ${blind.map((r) => r.file).join(', ')} could not be compared, because ${[...new Set(blind.flatMap((r) => r.unreadable))].join(', ')} could not be read`);
  const changed = replay.filter((r) => r.outcome === 'changed');
  if (changed.length) fail('4', `not idempotent: a retry of ${changed.map((r) => r.file).join(', ')} with its ledger row lost changes ${changed.flatMap((r) => r.changed).slice(0, 6).join(', ')}`);

  // Step 5: manual recovery needs a forward fix, which runs here.
  const manualFiles = new Set(classified.reasons.filter((r) => !MARKER_RULES.has(r.rule)).map((r) => r.file));
  if (diverged.length) for (const f of pending) manualFiles.add(f.name);
  const pendingNames = new Set(pending.map((f) => f.name));
  const fixes = [];
  // Forward fixes that ran on the migrated database also run on the clean
  // reference build, so step 4 compares like with like.
  const fixSql = [];
  for (const f of pending.filter((p) => manualFiles.has(p.name))) {
    const named = forwardFixesOf(f.sql);
    if (!named.length) { fixes.push({ migration: f.name, fix: null, status: 'missing' }); continue; }
    for (const fix of named) {
      const base = fix.split('/').pop();
      if (pendingNames.has(base)) { fixes.push({ migration: f.name, fix, status: 'applied in step 2 as a pending migration' }); continue; }
      const full = resolve(candidateRoot, fix);
      if (!full.startsWith(resolve(candidateRoot) + '/') || !full.endsWith('.sql') || !existsSync(full)) { fixes.push({ migration: f.name, fix, status: 'unusable: a forward fix is a .sql file in the candidate tree' }); continue; }
      const sql = readFileSync(full, 'utf8');
      const target = open(db('migrated'));
      try { execAsOneTransaction(target, sql); fixes.push({ migration: f.name, fix, checksum: checksum(sql), status: 'ran' }); fixSql.push(sql); }
      catch (e) { fixes.push({ migration: f.name, fix, status: `failed: ${e.message}` }); }
      finally { target.close(); }
    }
  }
  report.forward_fixes = fixes;
  const missing = fixes.filter((x) => x.status !== 'ran' && !x.status.startsWith('applied'));
  if (missing.length) fail('5', `manual-recovery migration without a rehearsed forward fix: ${missing.map((x) => `${x.migration} (${x.fix ?? 'none named'}: ${x.status})`).join('; ')}`);
  else pass('5', { manual: [...manualFiles] });

  // Step 4, continued: the candidate Worker converges with a clean build of the candidate.
  const ref = applyPending(db('reference'), candidateFiles);
  if (ref.failure) fail('4', `the clean candidate build failed on ${ref.failure.file}: ${ref.failure.error}`);
  else {
    if (fixSql.length) { const r = open(db('reference')); try { for (const sql of fixSql) execAsOneTransaction(r, sql); } finally { r.close(); } }
    const refSeed = runProbe({ worker: candidateWorker, db: db('reference'), mode: 'seed' });
    const refAnswers = refSeed.ok ? ask({ worker: candidateWorker, db: db('reference'), mode: 'probe' }) : refSeed;
    const after = ask({ worker: candidateWorker, db: db('migrated'), mode: 'probe' });
    const ledgers = [db('migrated'), db('reference')].map((p) => { const d = open(p); try { return JSON.stringify([...readLedger(d)].sort()); } finally { d.close(); } });
    report.steps['4'].ledger_converges = ledgers[0] === ledgers[1];
    if (!refAnswers.ok || !after.ok) fail('4', `the candidate Worker could not be probed: ${refAnswers.error ?? after.error}`);
    else {
      // Judged before they are compared: two databases that give the same wrong answer, or none, compare equal.
      const unhealthy = [['clean candidate build', refAnswers], ['migrated database', after]]
        .flatMap(([database, answers]) => unhealthyAnswers(answers.result).map((u) => ({ database, ...u })));
      report.steps['4'].unhealthy = unhealthy;
      if (unhealthy.length) {
        const on = [...new Set(unhealthy.map((u) => u.database))].map((d) => `on the ${d}: ${namesOf(unhealthy.filter((u) => u.database === d))}`);
        fail('4', `the candidate Worker does not answer as expected ${on.join('; ')}`);
      }
      const apart = compareAnswers(refAnswers.result, after.result);
      report.steps['4'].differences = apart;
      report.steps['4'].answers = after.result;
      report.steps['4'].vs_base_before = compareAnswers(before.result, after.result);
      const kept = [...new Set([refSeed, refAnswers, after].flatMap((x) => newly({ refused: x.refused ?? [] })))].sort();
      report.steps['4'].refused_writes = kept;
      if (kept.length) fail('4', `foreign keys refuse the candidate Worker's writes to ${kept.join(', ')}`);
      if (window.ok) rehearseRollback({ base: window.result, candidate: after.result });
      if (apart.length) fail('4', `the candidate Worker on the migrated database does not converge with a clean candidate build: ${apart.map((d) => d.probe).join(', ')}`);
    }
    if (!report.steps['4'].ledger_converges) fail('4', 'the migration ledger does not converge with a clean candidate build');
  }
  if (report.steps['4'].ok !== false) report.steps['4'].ok = true;
  return finish(report);

  // Step 6: the candidate writes, then the previous Worker is put back on what it wrote.
  function rehearseRollback(beforeWrite) {
    if (!pending.length) { pass('6', { skipped: 'no pending migration' }); return; }
    const fixture = opts.candidateFixture ?? null;
    const sql = fixture?.sql ? join(workDir, 'candidate-write.sql') : null;
    if (sql) writeFileSync(sql, fixture.sql);
    const wrote = runProbe({ worker: candidateWorker, db: db('migrated'), mode: 'write', sql });
    if (!wrote.ok) { fail('6', `the candidate Worker could not write, so the rollback was not rehearsed: ${wrote.error}`); return; }
    if (newly(wrote).length) { fail('6', `foreign keys refuse the candidate Worker's writes to ${newly(wrote).join(', ')}, so the rollback was not rehearsed`); return; }
    // The probes write too (a sign-in), so each Worker reads its own copy.
    const ask = (worker, name) => {
      copyFileSync(db('migrated'), db(name));
      try { return runProbe({ worker, db: db(name), mode: 'probe' }); } finally { rmSync(db(name), { force: true }); }
    };
    const candidate = ask(candidateWorker, 'rollback-candidate');
    if (!candidate.ok) { fail('6', `the candidate Worker could not be probed after its writes: ${candidate.error}`); return; }
    if (fixture?.answers) candidate.result = fixture.answers(candidate.result);
    const previous = ask(baseWorker, 'rollback-base');
    const { misread, versions } = previous.ok
      ? rollbackMisreads(beforeWrite, { base: previous.result, candidate: candidate.result })
      : { misread: [{ probe: '*', candidate: null, base: previous.error }], versions: [] };
    const manual = misread.length > 0 || classified.reasons.length > 0;
    report.rollback = { class: manual ? 'manual' : 'auto-additive', wrote: wrote.result.wrote, misread, version_differences: versions };
    const probes = misread.map((m) => m.probe).join(', ');
    if (misread.length && !classified.reasons.length) {
      fail('6', `rollback is manual: the previous Worker misreads what the candidate wrote (${probes}), and no pending migration says so. Add \`-- rollback: manual <reason>\` to the migration that adds the state`);
    } else pass('6', misread.length ? { detail: `rollback is manual, as the migrations say; the previous Worker misreads: ${probes}` } : {});
  }

  function finish(r) {
    r.verdict = r.first_failure ? 'fail' : 'pass';
    return r;
  }
}
const cell = (v) => String(v ?? '').replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');

const replayDetail = (x) => (x.unreadable && !x.changed ? `could not read ${x.unreadable.join(', ')}` : x.changed ? `${x.changed.slice(0, 6).join(', ')}${x.columns ? ` (columns adopted: ${x.columns.join(', ')})` : ''}`
  : x.outcome === 'refused' ? `${x.statement ? `at \`${x.statement}\`: ` : ''}${String(x.error).split('\n')[0].slice(0, 160)}`
    : x.columns ? `columns already present: ${x.columns.join(', ')}` : '');

/** The report as the job summary shows it. */
export function renderReport(r) {
  const lines = [
    '## Release window rehearsal (D8532)', '',
    `**${r.verdict === 'pass' ? 'PASS' : 'FAIL'}**${r.first_failure ? ` at step ${r.first_failure.step}: ${cell(r.first_failure.reason)}` : ''}`, '',
    `| Base | Candidate | Classifier |`, '| --- | --- | --- |',
    `| \`${r.base_sha ?? 'unknown'}\` | \`${r.candidate_sha ?? 'unknown'}\` | ${r.classifier?.class ?? 'not reached'} |`, '',
    '### Pending migrations', '',
    ...(r.migrations.length ? r.migrations.map((m) => `- \`${m.file}\` sha256 \`${m.checksum.slice(0, 16)}\``) : ['None.']), '',
    '### Steps', '', '| Step | Result | Detail |', '| --- | --- | --- |',
  ];
  const names = { 1: 'base schema, seeded, base Worker answers', 2: 'apply pending migrations with the ledger', 3: 'publish stopped: base Worker on the migrated schema', 4: 'retry: ledger no-op, each lost row, candidate converges', 5: 'manual recovery has a rehearsed forward fix', 6: 'rollback: base Worker on rows the candidate wrote' };
  for (const k of ['1', '2', '3', '4', '5', '6']) {
    const s = r.steps[k];
    lines.push(`| ${k}. ${names[k]} | ${s ? (s.ok ? 'pass' : 'FAIL') : 'not reached'} | ${cell(s?.reason ?? s?.detail ?? s?.skipped ?? '')} |`);
  }
  const keys = r.steps['2']?.foreign_keys;
  if (keys) {
    const rows = [...keys.introduced.map((x) => [x, 'broken by this release']), ...keys.pre_existing.map((x) => [x, 'broken before this release'])];
    lines.push('', '### Foreign keys, before and after the pending migrations (step 2)', '', ...(rows.length ? ['| Relationship | Rows | Found |', '| --- | --- | --- |', ...rows.map(([x, says]) => `| ${cell(x.relationship)} | ${x.count} | ${says} |`)] : ['No row breaks a foreign key.']));
    if (keys.changed_tables.length) lines.push('', `Tables whose foreign keys change: ${keys.changed_tables.join(', ')}. The seeded writes, run again: ${keys.seeded_writes}.`);
  }
  const replay = r.steps['4']?.replay ?? [];
  if (replay.length) lines.push('', '### Retry with the ledger row lost, at each file\'s own point in the run', '', '| File | Outcome | Detail |', '| --- | --- | --- |', ...replay.map((x) => `| \`${x.file}\` | ${x.outcome} | ${cell(replayDetail(x))} |`));
  if (replay.some((x) => x.outcome === 'refused')) lines.push('', 'A `refused` file stops the retry, with nothing changed. Follow DEPLOY.md §4 (g).');
  const diffs = r.steps['3']?.differences ?? [];
  if (diffs.length) lines.push('', '### Step 3 differences', '', ...diffs.map((d) => `- ${d.probe}: before \`${cell(JSON.stringify(d.before))}\`, after \`${cell(JSON.stringify(d.after))}\``));
  const wrong = r.steps['4']?.unhealthy ?? [];
  if (wrong.length) lines.push('', '### Wrong answers from the candidate Worker', '', '| Database | Probe | Answer |', '| --- | --- | --- |', ...wrong.map((u) => `| ${u.database} | ${u.probe} | ${u.reason === 'missing' ? 'missing' : `\`${cell(JSON.stringify(u.answer))}\``} |`));
  const answers = (d) => `- ${d.probe}: candidate \`${cell(JSON.stringify(d.candidate))}\`, previous Worker \`${cell(JSON.stringify(d.base))}\``;
  if (r.rollback?.misread.length) lines.push('', '### Rollback is manual: the previous Worker misreads', '', ...r.rollback.misread.map(answers));
  if (r.rollback?.version_differences.length) lines.push('', '### The two versions differ here with or without the candidate\'s rows', '', ...r.rollback.version_differences.map(answers));
  const reasons = r.classifier?.reasons ?? [];
  if (reasons.length) lines.push('', '### Rollback classifier: manual', '', ...reasons.map((x) => `- \`${x.file}\` line ${x.line ?? '?'}: ${x.rule}${x.text ? ` (${cell(x.text)})` : ''}`));
  if (r.forward_fixes.length) lines.push('', '### Forward fixes', '', ...r.forward_fixes.map((f) => `- \`${f.migration}\`: ${f.fix ? `\`${f.fix}\`` : 'none named'} (${f.status})`));
  lines.push('', '### Durable Object migrations', '', ...(r.durable_objects.length ? r.durable_objects.map((d) => `- \`${d.tag}\`: ${d.status}: ${d.reason}`) : ['None in this release.']));
  if (r.notes.length) lines.push('', '### Notes', '', ...r.notes.map((n) => `- ${cell(n)}`));
  return `${lines.join('\n')}\n`;
}

/** The live interval's verdict as the job summary shows it (D10275). */
export function renderLiveWindow(r) {
  const words = { pass: 'PASS', fail: 'FAIL', unknown: 'UNKNOWN', stale: 'STALE' };
  const lines = [
    '## Live release window (D10275)', '',
    `**${words[r.verdict] ?? 'UNKNOWN'}**${r.verdict === 'stale' ? ` (was ${words[r.rehearsed_verdict]} when rehearsed)` : ''}. Recorded only; it does not hold the release.`, '',
  ];
  if (r.interval?.status === 'known') {
    lines.push('| Live Worker commit | Candidate | Pending migrations |', '| --- | --- | --- |',
      `| \`${cell(r.interval.commit)}\` | \`${cell(r.candidate ?? 'unknown')}\` | ${r.interval.pending.length} |`, '',
      ...r.interval.pending.map((f) => `- \`${cell(f)}\``), '');
  }
  if (r.reasons?.length) lines.push('### Why', '', ...r.reasons.map((x) => `- ${cell(x)}`), '');
  const notes = [...(r.interval?.notes ?? []), ...(r.notes ?? [])];
  if (notes.length) lines.push('### Notes', '', ...notes.map((x) => `- ${cell(x)}`), '');
  lines.push(r.rechecked ? 'Read again at the final admission.' : 'Not yet read again at the final admission.');
  return `${lines.join('\n')}\n`;
}
