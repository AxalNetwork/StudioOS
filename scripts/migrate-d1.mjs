#!/usr/bin/env node
// Task #9 — Auto-apply D1 migrations on deploy.
//
// A forward-only migration runner with a ledger, driven through
// `wrangler d1 execute`. It enumerates cloudflare-worker/sql/migrations/*.sql in
// numeric order, consults a `schema_migrations` ledger table for what has
// already been applied, applies only the pending files, and records each on
// success. A failure aborts loudly (non-zero exit) naming the offending file —
// the project's "explicit error handling over silent fallbacks" rule.
//
// Wired into `npm run deploy` via the `predeploy` hook so the new Worker never
// starts against an old schema.
//
// Usage:
//   node scripts/migrate-d1.mjs --local            # local dev D1 (miniflare)
//   node scripts/migrate-d1.mjs --remote           # prod D1 (studioos-db)
//   node scripts/migrate-d1.mjs --preview          # preview env D1
//   node scripts/migrate-d1.mjs --branch fr        # one subsidiary's D1 (studioos-fr)
//   node scripts/migrate-d1.mjs --branch fr --bootstrap  # build a freshly created branch DB
//   node scripts/migrate-d1.mjs --rehearsal <run>-src --bootstrap  # #4591: a throwaway DB
//                                                  # scripts/schema-rehearsal.mjs created
//   node scripts/migrate-d1.mjs --remote --baseline  # one-time adoption (see below)
//   node scripts/migrate-d1.mjs --local --bootstrap # build an empty DB from the baseline
//   node scripts/migrate-d1.mjs --local --bootstrap --persist-to /tmp/d1-check
//   node scripts/migrate-d1.mjs --audit            # idempotency audit only (no DB)
//   node scripts/migrate-d1.mjs --remote --dry-run # show the plan, touch nothing
//   node scripts/migrate-d1.mjs --remote --adopt-legacy-ledger --baseline
//                                                  # a schema_migrations of the WRONG
//                                                  # shape: rename it aside, then baseline
//   node scripts/migrate-d1.mjs --remote --verify-marked
//                                                  # un-mark baselined files whose effect
//                                                  # is absent from the live schema
//   node scripts/migrate-d1.mjs --remote --reconcile
//                                                  # D10468: read only. Per file without a
//                                                  # ledger row: unapplied, present, partial
//                                                  # or not readable from the schema
//   node scripts/migrate-d1.mjs --remote --record <file>
//                                                  # D10468: write the ledger row of ONE
//                                                  # file, after re-checking that every
//                                                  # object it creates is present
//
// A foreign ledger (found in production 2026-09-03): a `schema_migrations`
// with columns `name, applied_at` that nothing in this repo wrote. Against it
// the ledger DDL is a no-op and `SELECT filename, checksum` fails, so every
// mode died with "no such column" and the migrations behind it never landed.
// The runner now names that shape and refuses; `--adopt-legacy-ledger` renames
// the table to `schema_migrations_legacy` (rows kept) so a baseline can run.
//
// Present columns (D8936, #8936): a pending file that fails with `duplicate
// column name` because Worker runtime DDL already added EVERY column it adds
// (same name, type and NOT NULL-ness) is adopted in apply mode — its other
// statements run as one batch and it is recorded like any applied file, with
// the present columns printed. Partial state and every other error fail as
// before. scripts/lib/migrationAdopt.mjs holds the rule; DEPLOY.md §4(e).
//
// Baseline (one-time, for the existing hand-migrated prod DB):
//   Because prod already has ~124 migrations applied by hand with no ledger,
//   the first automated run must NOT blindly replay everything — the historical
//   `ALTER TABLE ... ADD COLUMN` deltas would fail with "duplicate column"
//   against the already-current schema. `--baseline` applies the idempotent
//   pending files (real apply for the genuinely-pending ones, harmless no-op for
//   the rest) and RECORDS the non-idempotent ones without executing them, while
//   printing exactly which were marked so they can be verified by hand. Run it
//   ONCE per environment; afterwards plain (non-baseline) runs apply only new
//   migrations.
//
// Wrangler needs Node 22+ (same as the manual `wrangler d1 execute` commands).

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LEDGER_TABLE,
  LEDGER_DDL,
  LEGACY_LEDGER_TABLE,
  ledgerShapeProblem,
  listMigrationFiles,
  auditMigrations,
  classifyIdempotency,
  planActions,
  applyPlan,
  needsBaseline,
  sqlQuote,
  verifyMarked,
  BASELINE_CUTOFF,
  bootstrapStateProblem,
  dryRunPlanLines,
} from './lib/migrationPlan.mjs';
import { resolveTarget, bootstrapRefusal, branchConfigPath } from './lib/migrationTargets.mjs';
import { withPresentColumnAdoption, predictAdoptions } from './lib/migrationAdopt.mjs';
import { reconcilePending, reconcileLines, recordDecision, recordStatement, partialWarningLines } from './lib/migrationReconcile.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORKER_DIR = path.join(ROOT, 'cloudflare-worker');
const MIGRATIONS_DIR = path.join(WORKER_DIR, 'sql', 'migrations');

const argv = process.argv.slice(2);
const has = (flag) => argv.includes(flag);
const persistToIndex = argv.indexOf('--persist-to');
const PERSIST_TO = persistToIndex === -1 ? null : argv[persistToIndex + 1];

const MODE_AUDIT = has('--audit');
const MODE_DRY_RUN = has('--dry-run');
const MODE_BASELINE = has('--baseline');
const MODE_BOOTSTRAP = has('--bootstrap');
const MODE_VERIFY_MARKED = has('--verify-marked');
const ADOPT_LEGACY = has('--adopt-legacy-ledger');
const MODE_RECONCILE = has('--reconcile');
const recordIndex = argv.indexOf('--record');
const RECORD_FILE = recordIndex === -1 ? null : argv[recordIndex + 1] ?? '';

// Target selection lives in lib/migrationTargets.mjs — local, preview,
// production, and one branch database per subsidiary.

function fail(msg) {
  console.error(`\u2716 [migrate-d1] ${msg}`);
  process.exit(1);
}

// Run a wrangler d1 execute. `opts.command` runs inline SQL; `opts.file` runs a
// .sql file. Returns parsed JSON results when `opts.json` is set. Throws (with
// wrangler's stderr) on a non-zero exit so callers can surface, not swallow it.
function wrangler(target, opts) {
  const args = [
    'wrangler',
    'd1',
    'execute',
    target.dbName,
    // The config that DECLARES this database: the repo's own for HQ, the
    // generated `wrangler.branch.<code>.toml` for a branch. Naming HQ's while
    // asking for a branch's database would make wrangler resolve a name its
    // config has never seen.
    '--config',
    target.config,
    ...target.flags,
  ];
  if (opts.json) args.push('--json');
  if (opts.command != null) args.push('--command', opts.command);
  if (opts.file != null) args.push('--file', opts.file);
  if (PERSIST_TO != null) args.push('--persist-to', PERSIST_TO);

  const res = spawnSync('npx', args, {
    cwd: WORKER_DIR,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    const err = new Error(
      `wrangler exited ${res.status}\n${(res.stderr || res.stdout || '').trim()}`,
    );
    err.stderr = res.stderr;
    throw err;
  }
  if (opts.json) {
    // wrangler prints `[{ results: [...], success, meta }]`.
    const parsed = JSON.parse(res.stdout);
    const first = Array.isArray(parsed) ? parsed[0] : parsed;
    return first?.results ?? [];
  }
  return res.stdout;
}

function printAudit(files) {
  const { report, unsafe, total, safe } = auditMigrations(files);
  console.log(`[migrate-d1] Idempotency audit of ${total} migration(s):`);
  console.log(`  safe to replay (idempotent): ${safe}`);
  console.log(`  NOT safe to replay:          ${unsafe.length}`);
  if (unsafe.length) {
    console.log(
      '\n  The following files are NOT safely re-runnable. On a baseline run\n' +
        '  they are RECORDED WITHOUT EXECUTING (their effect is assumed already\n' +
        '  present). Verify each is truly applied to the target DB:',
    );
    for (const r of unsafe) {
      console.log(`    - ${r.name}: ${r.reasons.join('; ')}`);
    }
  }
  return { report, unsafe };
}

// D8936 — the live `PRAGMA table_info(<t>)`, keyed by lower-cased column name
// (an empty map when the table is absent). `t` is checked against a plain-name
// pattern by migrationAdopt.mjs before it gets here; PRAGMA takes no bind
// parameter, so that check is the whole of the escaping.
function liveTableColumns(target, t) {
  const rows = wrangler(target, { json: true, command: `PRAGMA table_info(${t})` });
  return new Map(rows.map((r) => [String(r.name).toLowerCase(), r]));
}

// D8936 — run the statements of a file being adopted as ONE `--file` batch,
// so D1 applies them all or none, exactly as the `--file` apply they replace.
function execStatementsAsFile(target, statements, file) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'migrate-d1-adopt-'));
  const tmp = path.join(dir, file.name);
  try {
    writeFileSync(tmp, statements.map((s) => (/;\s*$/.test(s) ? s : `${s};`)).join('\n') + '\n');
    wrangler(target, { file: tmp });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Column names of the ledger table on the target, [] when it does not exist.
function ledgerColumns(target) {
  const rows = wrangler(target, { json: true, command: `PRAGMA table_info(${LEDGER_TABLE})` });
  return rows.map((r) => String(r.name));
}

// A ledger of the wrong shape is refused unless the operator adopts it. The
// rename keeps its rows: they are the only record of whatever wrote them.
function adoptOrRefuseForeignLedger(target) {
  const cols = ledgerColumns(target);
  const problem = ledgerShapeProblem(cols);
  if (!problem) {
    if (ADOPT_LEGACY) console.log('[migrate-d1] --adopt-legacy-ledger: nothing to adopt, the ledger already has the runner shape.');
    return;
  }
  if (!ADOPT_LEGACY) {
    fail(
      `${problem}\n  To adopt this database, rename that table aside and baseline in one run:\n` +
        `    node scripts/migrate-d1.mjs ${target.flags.join(' ')} --adopt-legacy-ledger --baseline\n` +
        `  (the old table becomes ${LEGACY_LEDGER_TABLE}; nothing in it is deleted).`,
    );
  }
  console.log(`[migrate-d1] adopting: renaming ${LEDGER_TABLE} (${cols.join(', ')}) to ${LEGACY_LEDGER_TABLE}.`);
  wrangler(target, { command: `ALTER TABLE ${LEDGER_TABLE} RENAME TO ${LEGACY_LEDGER_TABLE}` });
}

function recordMigrations(target, files, { marked = false } = {}) {
  if (files.length === 0) return;
  wrangler(target, {
    command:
      `INSERT OR REPLACE INTO ${LEDGER_TABLE} (filename, checksum, applied_at) ` +
      files
        .map(
          (file) =>
            `VALUES (${sqlQuote(file.name)}, ${sqlQuote(file.checksum)}, datetime('now'))`,
        )
        .join(`; INSERT OR REPLACE INTO ${LEDGER_TABLE} (filename, checksum, applied_at) `),
  });
  for (const file of files) {
    console.log(`[migrate-d1]   ${marked ? 'marked (not executed)' : 'applied'}: ${file.name}`);
  }
}

function recordMigration(target, file, options) {
  recordMigrations(target, [file], options);
}

// --verify-marked: check every ledgered file's tables and columns against the
// live schema and un-mark the ones whose effect is absent, so the next plain
// run applies them for real. GOTCHAS §Migrations is the procedure this
// automates; DEPLOY.md's "never delete a ledger row" is about files that
// EXECUTED, and a row a baseline wrote without executing is the one exception
// that document's own §4(b) creates.
function verifyMarkedRun(target, files, appliedSet) {
  if (appliedSet.size === 0) {
    console.log('[migrate-d1] --verify-marked: the ledger is empty, nothing is marked.');
    return;
  }
  const existsCache = new Map();
  const columnsCache = new Map();
  const tableExists = (t) => {
    if (!existsCache.has(t)) {
      const rows = wrangler(target, {
        json: true,
        command: `SELECT name FROM sqlite_master WHERE type='table' AND name=${sqlQuote(t)}`,
      });
      existsCache.set(t, rows.length > 0);
    }
    return existsCache.get(t);
  };
  const tableColumns = (t) => {
    if (!columnsCache.has(t)) {
      // `t` came out of a \w+ capture over repo-controlled SQL; PRAGMA takes no
      // bind parameter, so that character class is the whole of the escaping.
      const rows = wrangler(target, { json: true, command: `PRAGMA table_info(${t})` });
      columnsCache.set(t, new Set(rows.map((r) => String(r.name).toLowerCase())));
    }
    return columnsCache.get(t);
  };

  const { verified, missing, unverifiable } = verifyMarked(files, appliedSet, { tableExists, tableColumns });
  console.log(
    `[migrate-d1] --verify-marked on ${target.label}: ${verified.length} verified, ` +
      `${missing.length} missing, ${unverifiable.length} unverifiable.`,
  );
  for (const u of unverifiable) console.log(`  ?  ${u.file.name}: ${u.reason}`);
  for (const m of missing) {
    console.log(`  ✖  ${m.file.name}: ${m.gaps.join('; ')}`);
    wrangler(target, { command: `DELETE FROM ${LEDGER_TABLE} WHERE filename = ${sqlQuote(m.file.name)}` });
    console.log(`     un-marked — the next plain run will apply it.`);
  }
  if (missing.length) {
    console.log('\n[migrate-d1] Review the plan before applying:');
    console.log(`  node scripts/migrate-d1.mjs ${target.flags.join(' ')} --dry-run`);
  }
}

// D10468 — live-schema probes for the reconcile report. Names come out of
// \w+ captures over repo-controlled SQL; sqlite_master takes them quoted, and
// PRAGMA takes no bind parameter, so that character class is its escaping.
function schemaProbes(target) {
  const objects = new Map();
  const columns = new Map();
  return {
    objectExists(type, name) {
      const key = `${type}:${name}`;
      if (!objects.has(key)) {
        const rows = wrangler(target, {
          json: true,
          command: `SELECT name FROM sqlite_master WHERE type=${sqlQuote(type)} AND name=${sqlQuote(name)}`,
        });
        objects.set(key, rows.length > 0);
      }
      return objects.get(key);
    },
    tableColumns(t) {
      if (!columns.has(t)) {
        const rows = wrangler(target, { json: true, command: `PRAGMA table_info(${t})` });
        columns.set(t, new Set(rows.map((r) => String(r.name).toLowerCase())));
      }
      return columns.get(t);
    },
  };
}

// D10468 — the ledger as it is, read only. A missing ledger table is null,
// which --reconcile reports as "every file lacks a row" and --record refuses.
// Any other failure is thrown: a read error is never "nothing applied".
function readLedgerReadOnly(target) {
  const problem = ledgerShapeProblem(ledgerColumns(target));
  if (problem) fail(`${problem}\n  Reconcile reads a ledger of the runner's shape only; see documentation/operations/DEPLOY.md §4.`);
  try {
    const rows = wrangler(target, { json: true, command: `SELECT filename, checksum FROM ${LEDGER_TABLE}` });
    return new Map(rows.map((r) => [r.filename, r.checksum]));
  } catch (e) {
    if (/no such table/i.test(String(e?.message ?? ''))) return null;
    throw e;
  }
}

function reconcileRun(target, files) {
  const ledger = readLedgerReadOnly(target);
  if (ledger == null) console.log(`[migrate-d1] NOTE: ${LEDGER_TABLE} does not exist on ${target.label}; every file is reported.`);
  const results = reconcilePending(files, ledger ?? new Map(), schemaProbes(target));
  for (const line of reconcileLines({
    results,
    database: target.label,
    generatedAt: new Date().toISOString(),
    candidate: process.env.GITHUB_SHA || null,
    flags: target.flags,
  })) console.log(line);
}

function recordRun(target, files, name) {
  const ledger = readLedgerReadOnly(target);
  if (ledger == null) fail(`--record: ${LEDGER_TABLE} does not exist on ${target.label}. A plain run creates it; nothing was written.`);
  const decision = recordDecision(name, files, ledger, schemaProbes(target));
  if (!decision.ok) fail(`--record refused, nothing was written: ${decision.reason}`);
  wrangler(target, { command: recordStatement(decision.file) });
  console.log(
    `[migrate-d1] recorded ${decision.file.name} (checksum ${decision.file.checksum}) on ${target.label}: ` +
      `every object it creates is present (${decision.result.present.join(', ')}).`,
  );
}

// D10468 owner answer C: a plain apply warns about pending files already
// partly in the schema, then applies exactly as before. A failed check is a
// warning too: this read never decides whether a deploy runs. It reads
// sqlite_master once and a table's columns only for a table that exists, so
// a fresh database with every file pending costs one query, not one per file.
function warnPartialPending(target, files, appliedSet) {
  try {
    const objects = new Set(
      wrangler(target, { json: true, command: 'SELECT type, name FROM sqlite_master' })
        .map((r) => `${r.type}:${String(r.name).toLowerCase()}`),
    );
    const probes = { ...schemaProbes(target), objectExists: (type, name) => objects.has(`${type}:${name}`) };
    const results = reconcilePending(files, appliedSet, probes);
    for (const line of partialWarningLines(results)) console.warn(line);
  } catch (e) {
    console.warn(`\u26a0 [migrate-d1] the partial-file check could not read the schema (${e?.message ?? e}); applying as before.`);
  }
}

function main() {
  const files = listMigrationFiles(MIGRATIONS_DIR);
  if (files.length === 0) fail(`no migrations found in ${MIGRATIONS_DIR}`);

  // --audit: report only, no DB access. Always exits 0 (it is a report, not a
  // gate); the unsafe list is informational for baseline planning.
  if (MODE_AUDIT) {
    printAudit(files);
    return;
  }

  let target;
  try {
    target = resolveTarget(argv);
  } catch (error) {
    fail(error.message);
  }
  if (!target) {
    fail(
      'no target selected. Pass one of --local | --remote | --preview | --branch <code> | --rehearsal <id> ' +
        '(or --audit for an idempotency report).',
    );
  }
  if (target.kind === 'branch' && !existsSync(path.join(ROOT, `wrangler.branch.${target.branch}.toml`))) {
    fail(
      `no generated config for branch ${target.branch}.\n` +
      `  Run: node scripts/gen-branch-wrangler.mjs ${target.branch}\n` +
      `  (${branchConfigPath(target.branch)} declares the database this would migrate.)`,
    );
  }

  if (target.kind === 'rehearsal' && !existsSync(path.join(ROOT, `wrangler.rehearsal.${target.rehearsal}.toml`))) {
    fail(
      `no generated config for rehearsal ${target.rehearsal}.\n` +
      '  scripts/schema-rehearsal.mjs writes it after creating the database it declares.',
    );
  }

  if (MODE_RECONCILE || RECORD_FILE != null) {
    if (MODE_RECONCILE && RECORD_FILE != null) fail('--reconcile and --record are separate steps: report first, then record one file.');
    if (MODE_BOOTSTRAP || MODE_BASELINE || MODE_DRY_RUN || MODE_VERIFY_MARKED || ADOPT_LEGACY) {
      fail('--reconcile and --record cannot be combined with --bootstrap, --baseline, --dry-run, --verify-marked or --adopt-legacy-ledger.');
    }
    if (RECORD_FILE != null) {
      if (!RECORD_FILE || RECORD_FILE.startsWith('--')) fail('--record needs one migration file name, e.g. --record 202612150000_10468_example.sql');
      recordRun(target, files, RECORD_FILE);
    } else {
      reconcileRun(target, files);
    }
    return;
  }

  if (MODE_BOOTSTRAP) {
    const refusal = bootstrapRefusal(target);
    if (refusal) fail(`cannot bootstrap ${target.label}: ${refusal}.`);
    if (MODE_BASELINE || MODE_DRY_RUN || MODE_VERIFY_MARKED || ADOPT_LEGACY) {
      fail('--bootstrap cannot be combined with --baseline, --dry-run, --verify-marked, or --adopt-legacy-ledger.');
    }

    const bootstrapAppTableRows = wrangler(target, {
      json: true,
      command:
        "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' " +
        `AND name NOT LIKE 'sqlite_%' AND name <> ${sqlQuote(LEDGER_TABLE)} ` +
        "AND name NOT IN ('_cf_KV', '_cf_METADATA')",
    });
    const bootstrapAppTableCount = Number(bootstrapAppTableRows[0]?.n ?? 0);
    const bootstrapLedgerTableRows = wrangler(target, {
      json: true,
      command:
        `SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name = ${sqlQuote(LEDGER_TABLE)}`,
    });
    const bootstrapLedgerExists = Number(bootstrapLedgerTableRows[0]?.n ?? 0) > 0;
    let bootstrapLedgerCount = 0;
    if (bootstrapLedgerExists) {
      const rows = wrangler(target, {
        json: true,
        command: `SELECT COUNT(*) AS n FROM ${LEDGER_TABLE}`,
      });
      bootstrapLedgerCount = Number(rows[0]?.n ?? -1);
      const shapeProblem = ledgerShapeProblem(ledgerColumns(target));
      if (shapeProblem) fail(shapeProblem);
    }

    const stateProblem = bootstrapStateProblem({
      ledgerExists: bootstrapLedgerExists,
      ledgerCount: bootstrapLedgerCount,
      appTableCount: bootstrapAppTableCount,
    });
    if (stateProblem) {
      fail(
        `cannot bootstrap ${target.label}: ${stateProblem}. ` +
        'Bootstrap is only for an empty target.',
      );
    }

    console.log(`[migrate-d1] bootstrapping ${target.label} from sql/schema_baseline.sql ...`);
    wrangler(target, { file: 'sql/schema_baseline.sql' });

    const actions = planActions(files, new Map(), { mode: 'bootstrap' });
    const markedFiles = [];
    const result = applyPlan(actions, {
      exec: () => {
        throw new Error('bootstrap planner produced an executable migration');
      },
      record: (file) => markedFiles.push(file),
    });
    if (result.failure) {
      const { file, error } = result.failure;
      fail(`bootstrap ledger write failed for ${file.name}: ${(error && error.message) || error}`);
    }
    try {
      recordMigrations(target, markedFiles, { marked: true });
    } catch (error) {
      fail(`bootstrap ledger write failed: ${(error && error.message) || error}`);
    }
    console.log(
      `[migrate-d1] ✓ Bootstrap complete. baseline cutoff=${BASELINE_CUTOFF}, ` +
      `marked=${result.marked.length}, pending=${files.length - result.marked.length}.`,
    );
    return;
  }

  if (MODE_DRY_RUN) {
    // READS the live ledger. This used to plan against `new Map()` and print
    // "assuming an empty ledger", which listed every migration ever written no
    // matter what the target had applied — useless as the pre-deploy gate the
    // runbook points operators at, and alarming enough that one correctly
    // refused to deploy on it.
    //
    // Read-only on purpose: the live run creates the ledger before reading it,
    // and a dry run must not write. So a missing ledger table is reported as an
    // empty ledger rather than created. Every OTHER wrangler failure is
    // rethrown — a connection or auth error must never be reported as
    // "nothing has been applied", which is the one lie that would send someone
    // into an unnecessary --baseline.
    console.log(`[migrate-d1] DRY RUN against ${target.label} — reads only, nothing written.`);
    printAudit(files);

    const dryTableRows = wrangler(target, {
      json: true,
      command:
        "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' " +
        `AND name NOT LIKE 'sqlite_%' AND name <> ${sqlQuote(LEDGER_TABLE)} ` +
        "AND name NOT IN ('_cf_KV', '_cf_METADATA')",
    });
    const dryTableCount = Number(dryTableRows[0]?.n ?? 0);

    // A ledger of the wrong shape cannot be planned against. Say so and stop
    // — a dry run writes nothing, so it cannot adopt either.
    const dryShapeProblem = ledgerShapeProblem(ledgerColumns(target));
    if (dryShapeProblem) {
      console.log(
        `\n⚠ ${dryShapeProblem}\n  No plan can be made until it is adopted:\n` +
          `    node scripts/migrate-d1.mjs ${target.flags.join(' ')} --adopt-legacy-ledger --baseline`,
      );
      return;
    }

    let dryApplied = new Map();
    let ledgerMissing = false;
    try {
      const rows = wrangler(target, {
        json: true,
        command: `SELECT filename, checksum FROM ${LEDGER_TABLE}`,
      });
      dryApplied = new Map(rows.map((r) => [r.filename, r.checksum]));
    } catch (e) {
      if (/no such table/i.test(String(e?.message ?? ''))) ledgerMissing = true;
      else throw e;
    }

    const dryMode = MODE_BASELINE ? 'baseline' : 'apply';
    const dryActions = planActions(files, dryApplied, { mode: dryMode });
    const dryPending = dryActions.filter((a) => a.action !== 'skip');

    console.log(
      `\n[migrate-d1] ${target.label}: ${files.length} migration(s), ` +
        `${dryApplied.size} already applied, ${dryPending.length} pending ` +
        `(mode=${dryMode}).`,
    );
    if (ledgerMissing) {
      console.log(
        `  NOTE: ${LEDGER_TABLE} does not exist on this target yet. The live ` +
          'run creates it; a dry run will not.',
      );
    }
    if (needsBaseline({ mode: dryMode, appliedCount: dryApplied.size, appTableCount: dryTableCount })) {
      console.log(
        `\n\u26a0 ${target.label} has ${dryTableCount} table(s) but an empty ledger.\n` +
          '  A live run in apply mode would REFUSE rather than replay history.\n' +
          '  The one-time fix is a single --baseline run; see documentation/operations/DEPLOY.md.',
      );
    }

    // D8936 — a pending file whose columns the Worker already added at
    // runtime is ADOPTED by a live apply run, and one with only some of them
    // FAILS. Read the live schema so the plan says which, rather than "apply".
    // `null` when it was not read: the record then says each pending file's
    // outcome is unknown (D10467).
    let predictions = null;
    if (dryMode === 'apply') {
      try {
        predictions = predictAdoptions(dryActions, (t) => liveTableColumns(target, t));
      } catch (e) {
        console.log(
          `\n  NOTE: could not read the live schema (${String(e?.message ?? e).split('\n')[0]}), so this plan ` +
            'does not say which pending files a live run would adopt (D8936) or fail on.',
        );
      }
    }

    // D10467 — the plan as one marked JSON record, then the same prose as
    // before. The release's rollback classifier reads the record.
    console.log('');
    for (const line of dryRunPlanLines({
      actions: dryActions,
      predictions,
      candidate: process.env.GITHUB_SHA || null,
      database: target.label,
      generatedAt: new Date().toISOString(),
    })) console.log(line);
    return;
  }

  // --- Live run: ensure ledger, read applied set, plan, execute. ---

  // Does the DB already hold application tables (i.e. it is NOT a fresh DB)?
  const appTableRows = wrangler(target, {
    json: true,
    command:
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' " +
      `AND name NOT LIKE 'sqlite_%' AND name <> ${sqlQuote(LEDGER_TABLE)} ` +
      "AND name NOT IN ('_cf_KV', '_cf_METADATA')",
  });
  const appTableCount = Number(appTableRows[0]?.n ?? 0);

  // A `schema_migrations` this runner did not write is refused, or renamed
  // aside on request, BEFORE the DDL below turns into a silent no-op on it.
  adoptOrRefuseForeignLedger(target);

  // Create the ledger (idempotent). Safe to do before the guard because the
  // guard keys on ledger EMPTINESS, not on whether it pre-existed — so an empty
  // ledger left behind by an earlier aborted run still trips the guard below.
  wrangler(target, { command: LEDGER_DDL });

  // Read the applied ledger into a name->checksum map.
  const applied = wrangler(target, {
    json: true,
    command: `SELECT filename, checksum FROM ${LEDGER_TABLE}`,
  });
  const appliedSet = new Map(applied.map((r) => [r.filename, r.checksum]));

  // --verify-marked is a correction of the ledger, not an apply; it runs
  // before the empty-ledger guard because an empty ledger is simply "nothing
  // to verify", not a reason to demand a baseline.
  if (MODE_VERIFY_MARKED) {
    verifyMarkedRun(target, files, appliedSet);
    return;
  }

  // Safety guard: an existing DB with an EMPTY ledger means migrations were
  // applied by hand and we must not auto-replay historical (non-idempotent)
  // deltas. Refuse in normal apply mode and point the operator at --baseline.
  if (needsBaseline({ mode: MODE_BASELINE ? 'baseline' : 'apply', appliedCount: appliedSet.size, appTableCount })) {
    fail(
      `target ${target.label} has ${appTableCount} existing table(s) but an ` +
        `empty migration ledger.\n` +
        '  This database was migrated by hand. Replaying historical migrations ' +
        'would fail\n' +
        '  on non-idempotent deltas (e.g. ALTER TABLE ADD COLUMN). Run the ' +
        'one-time baseline\n' +
        `  first:  node scripts/migrate-d1.mjs ${argv.filter((a) => a.startsWith('--')).join(' ')} --baseline\n` +
        '  (Baseline applies pending idempotent files and records the rest. See ' +
        'the header of this script.)',
    );
  }

  // Warn (do not auto-fix) if a previously-applied file changed on disk.
  for (const f of files) {
    const known = appliedSet.get(f.name);
    if (known != null && known !== f.checksum) {
      console.warn(
        `\u26a0 [migrate-d1] ${f.name} was modified after it was applied ` +
          '(checksum drift). Forward-only runner will NOT re-run it.',
      );
    }
  }

  const mode = MODE_BASELINE ? 'baseline' : 'apply';
  const actions = planActions(files, appliedSet, { mode });
  const pending = actions.filter((a) => a.action !== 'skip');

  console.log(
    `[migrate-d1] ${target.label}: ${files.length} migration(s), ` +
      `${appliedSet.size} already applied, ${pending.length} pending ` +
      `(mode=${mode}).`,
  );

  if (pending.length === 0) {
    console.log('[migrate-d1] \u2713 Nothing to do — schema is up to date.');
    return;
  }

  if (MODE_BASELINE) printAudit(files);
  else warnPartialPending(target, files, appliedSet);

  const applyFile = (file) => {
    console.log(`[migrate-d1]   applying ${file.name} ...`);
    wrangler(target, { file: `sql/migrations/${file.name}` });
  };
  // D8936 — in apply mode a file that fails ONLY because the Worker's runtime
  // DDL already added every column it adds is adopted: its other statements
  // run as one batch and it is recorded like any applied file. Every other
  // failure, and any partial state, fails exactly as before.
  const exec =
    mode === 'apply'
      ? withPresentColumnAdoption(applyFile, {
          tableColumns: (t) => liveTableColumns(target, t),
          execStatements: (statements, file) => execStatementsAsFile(target, statements, file),
          log: (line) => console.log(line),
        })
      : applyFile;
  const record = (file) => {
    recordMigration(target, file, {
      marked: MODE_BASELINE && !classifyIdempotency(file.sql).idempotent,
    });
  };

  const result = applyPlan(actions, { exec, record });

  if (result.failure) {
    const { file, error, phase } = result.failure;
    const what =
      phase === 'record-after-apply'
        ? `applied OK but FAILED to record in the ledger: ${file.name}`
        : phase === 'record'
          ? `failed to record (baseline mark): ${file.name}`
          : `migration FAILED: ${file.name}`;
    console.error(`\u2716 [migrate-d1] ${what}\n${(error && error.message) || error}`);
    if (phase === 'record-after-apply') {
      // D10468 — a checked command, not a hand-written INSERT.
      console.error(
        `[migrate-d1] The SQL ran but the ledger row was not written. Check, then record it:\n` +
          `  node scripts/migrate-d1.mjs ${target.flags.join(' ')} --reconcile\n` +
          `  node scripts/migrate-d1.mjs ${target.flags.join(' ')} --record ${file.name}\n` +
          '  --record writes the row only if every object the file creates is present. ' +
          'See documentation/operations/DEPLOY.md §4.',
      );
    }
    console.error(
      `[migrate-d1] ${result.applied.length} migration(s) applied before the ` +
        'failure are recorded in the ledger and will not be retried. Fix the ' +
        'issue and re-run.',
    );
    process.exit(1);
  }

  const adopted = exec.adopted ?? [];
  console.log(
    `[migrate-d1] \u2713 Done. applied=${result.applied.length} ` +
      `marked=${result.marked.length} skipped=${result.skipped.length}` +
      (adopted.length ? ` (of the applied, ${adopted.length} adopted present columns)` : '') +
      '.',
  );
  if (adopted.length) {
    console.log(
      '[migrate-d1] The following files found their columns already present (Worker runtime DDL, D8936); ' +
        'the columns were not added again, the rest of each file ran, and each is recorded as applied:',
    );
    for (const a of adopted) console.log(`    - ${a.file.name}: ${a.columns.join(', ')}`);
  }
  if (result.marked.length) {
    console.log(
      '[migrate-d1] \u26a0 The following non-idempotent files were RECORDED ' +
        'WITHOUT EXECUTING (baseline). Verify each is truly applied:',
    );
    for (const a of result.marked) console.log(`    - ${a.file.name}`);
  }
}

main();
