// D10468 (#10468) — after an interrupted migration run, say per pending file
// whether its schema objects are absent, all present, partly present, or not
// readable from the schema, and write a missing ledger row only for a file
// whose every object is present.
//
// Pure: the live schema is read through injected probes, so the CLI
// (scripts/migrate-d1.mjs --reconcile / --record) and the tests share one
// rule. Never guesses: a statement the reader does not understand makes the
// whole file `unreadable`, and an unreadable or partial file is never recorded.
//
// `present` means the objects exist, not that this file created them: the
// Worker creates some tables and columns at runtime (D8936), and a CREATE TABLE
// IF NOT EXISTS may name a table an earlier file made. A data-only file that
// ran without its ledger row leaves nothing in the schema, so it is
// `unreadable`, never `unapplied` (D10468 §Limit).

import { splitStatements } from '../dr-drill-split.mjs';
import { expectedEffects, LEDGER_TABLE, sqlQuote } from './migrationPlan.mjs';

export const RECONCILE_JSON_MARK = '[migrate-d1] reconcile-json ';
export const RECONCILE_JSON_VERSION = 1;

export const STATE = Object.freeze({
  UNAPPLIED: 'unapplied',
  PRESENT: 'present without a ledger row',
  PARTIAL: 'partial',
  UNREADABLE: 'not readable from the schema',
});

const NAME = String.raw`[\x60"[]?(\w+)[\x60"\]]?`;
const CREATE_TABLE = new RegExp(String.raw`^CREATE\s+(?:TEMP(?:ORARY)?\s+)?TABLE\b`, 'i');
const TEMP_TABLE = /^CREATE\s+TEMP(?:ORARY)?\s+TABLE\b/i;
const CREATE_INDEX = new RegExp(String.raw`^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?${NAME}`, 'i');
const CREATE_TRIGGER = new RegExp(String.raw`^CREATE\s+TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?${NAME}`, 'i');
const CREATE_VIEW = new RegExp(String.raw`^CREATE\s+VIEW\s+(?:IF\s+NOT\s+EXISTS\s+)?${NAME}`, 'i');
const ADD_COLUMN = /^ALTER\s+TABLE\b[\s\S]*?\bADD\b/i;

const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ');
const oneLine = (s) => s.replace(/\s+/g, ' ').trim().slice(0, 100);

/**
 * What a file leaves in the schema, or why that cannot be read.
 * Readable statements: CREATE TABLE, CREATE [UNIQUE] INDEX, CREATE TRIGGER,
 * CREATE VIEW and ALTER TABLE … ADD [COLUMN]. Anything else — INSERT, UPDATE,
 * DELETE, DROP, a rename, PRAGMA, a temporary table — makes the file
 * unreadable, because its effect is data, or removes something, or leaves a
 * name an earlier file already had.
 *
 * @returns {{ readable: true, tables: string[], columns: Array<[string,string]>, indexes: string[], triggers: string[], views: string[] }
 *          | { readable: false, reason: string }}
 */
export function schemaEffects(sql) {
  const { statements, error } = splitStatements(String(sql));
  if (error) return { readable: false, reason: `the file cannot be split into statements (${error.reason} at offset ${error.offset})` };
  const indexes = [];
  const triggers = [];
  const views = [];
  let checkable = 0;
  for (const raw of statements) {
    const s = stripComments(raw).trim().replace(/;\s*$/, '');
    if (!s) continue;
    let m;
    if (TEMP_TABLE.test(s)) return { readable: false, reason: `a temporary table leaves nothing to read: ${oneLine(s)}` };
    if (CREATE_TABLE.test(s)) { checkable++; continue; }
    if ((m = CREATE_INDEX.exec(s))) { indexes.push(m[1].toLowerCase()); checkable++; continue; }
    if ((m = CREATE_TRIGGER.exec(s))) { triggers.push(m[1].toLowerCase()); checkable++; continue; }
    if ((m = CREATE_VIEW.exec(s))) { views.push(m[1].toLowerCase()); checkable++; continue; }
    if (ADD_COLUMN.test(s)) { checkable++; continue; }
    return { readable: false, reason: `a statement the schema cannot show: ${oneLine(s)}` };
  }
  if (checkable === 0) return { readable: false, reason: 'no statement that creates a schema object' };
  const { tables, columns } = expectedEffects(sql);
  return { readable: true, tables, columns, indexes, triggers, views };
}

/**
 * One pending file against the live schema.
 * @param {{name:string, checksum:string, sql:string}} file
 * @param {{ objectExists:(type:'table'|'index'|'trigger'|'view', name:string)=>boolean, tableColumns:(t:string)=>Set<string> }} probes
 */
export function reconcileFile(file, probes) {
  const effects = schemaEffects(file.sql);
  if (!effects.readable) return { file: file.name, checksum: file.checksum, state: STATE.UNREADABLE, reason: effects.reason, present: [], missing: [] };
  const present = [];
  const missing = [];
  const check = (label, ok) => (ok ? present : missing).push(label);
  for (const t of effects.tables) check(`table ${t}`, probes.objectExists('table', t));
  for (const [t, c] of effects.columns) {
    check(`column ${t}.${c}`, probes.objectExists('table', t) && probes.tableColumns(t).has(c));
  }
  for (const i of effects.indexes) check(`index ${i}`, probes.objectExists('index', i));
  for (const g of effects.triggers) check(`trigger ${g}`, probes.objectExists('trigger', g));
  for (const v of effects.views) check(`view ${v}`, probes.objectExists('view', v));
  const state = missing.length === 0 ? STATE.PRESENT : present.length === 0 ? STATE.UNAPPLIED : STATE.PARTIAL;
  return { file: file.name, checksum: file.checksum, state, present, missing };
}

/** Every file with no ledger row, in the runner's order, against the live schema. */
export function reconcilePending(files, appliedSet, probes) {
  return files.filter((f) => !appliedSet.has(f.name)).map((f) => reconcileFile(f, probes));
}

/** The report as one record, in the shape of the dry run's plan record (D10467). */
export function reconcileRecord({ results, database, generatedAt, candidate = null }) {
  return {
    version: RECONCILE_JSON_VERSION,
    kind: 'reconcile',
    candidate: candidate ?? null,
    database: String(database),
    generatedAt,
    rowCount: results.length,
    rows: results.map((r) => {
      const row = { file: r.file, checksum: r.checksum, state: r.state };
      if (r.reason) row.reason = r.reason;
      if (r.present.length) row.present = [...r.present];
      if (r.missing.length) row.missing = [...r.missing];
      return row;
    }),
  };
}

const NEXT_STEP = {
  [STATE.UNAPPLIED]: 'a plain run applies it',
  [STATE.PRESENT]: 'record it with --record after reviewing why the row is missing',
  [STATE.PARTIAL]: 'reviewed human step: finish or undo the missing objects, then reconcile again',
  [STATE.UNREADABLE]: 'reviewed human step: check its effect by hand; --record refuses it',
};

/** Every line `--reconcile` prints: the marked record, then the prose report. */
export function reconcileLines({ results, database, generatedAt, candidate = null, flags = [] }) {
  const lines = [RECONCILE_JSON_MARK + JSON.stringify(reconcileRecord({ results, database, generatedAt, candidate }))];
  lines.push('', `[migrate-d1] Reconcile on ${database}: ${results.length} file(s) without a ledger row. Read only; nothing was written.`);
  for (const r of results) {
    lines.push(`  ${r.state.padEnd(29)} ${r.file}`);
    if (r.reason) lines.push(`      ${r.reason}`);
    if (r.state === STATE.PARTIAL) lines.push(`      present: ${r.present.join(', ')}`, `      missing: ${r.missing.join(', ')}`);
    lines.push(`      next: ${NEXT_STEP[r.state]}`);
  }
  if (results.some((r) => r.state === STATE.PRESENT)) {
    const one = results.find((r) => r.state === STATE.PRESENT);
    lines.push(
      '',
      '  "present" means the objects exist, not that this file created them: the Worker creates some at runtime',
      '  (D8936), and an earlier file may have made a table this one creates IF NOT EXISTS.',
      `  To record one: node scripts/migrate-d1.mjs ${[...flags, '--record', one.file].join(' ')}`,
    );
  }
  return lines;
}

/**
 * Whether `--record <name>` may write the ledger row, re-checked now.
 * Refuses an unknown file, one already in the ledger, and any state but present.
 * @returns {{ ok: true, file: object, result: object } | { ok: false, reason: string, result?: object }}
 */
export function recordDecision(name, files, appliedSet, probes) {
  const file = files.find((f) => f.name === name);
  if (!file) return { ok: false, reason: `no migration file named ${name}` };
  if (appliedSet.has(name)) return { ok: false, reason: `${name} already has a ledger row; an existing row is never rewritten` };
  const result = reconcileFile(file, probes);
  if (result.state !== STATE.PRESENT) {
    const why = result.reason ? `: ${result.reason}` : result.missing.length ? `; missing ${result.missing.join(', ')}` : '';
    return { ok: false, reason: `${name} is ${result.state}${why}. Only a file whose every object is present is recorded.`, result };
  }
  return { ok: true, file, result };
}

/** The one INSERT `--record` runs: plain INSERT, so an existing row fails instead of being replaced. */
export function recordStatement(file) {
  return `INSERT INTO ${LEDGER_TABLE} (filename, checksum, applied_at) VALUES (${sqlQuote(file.name)}, ${sqlQuote(file.checksum)}, datetime('now'))`;
}

/**
 * D10468 owner answer C: before a plain apply, the warning for each pending
 * file already partly in the schema. It never stops the run; the owner's next
 * step (A) is to make it refuse once a warning has fired in a real deploy.
 * @returns {string[]} no lines when no pending file is partial
 */
export function partialWarningLines(results) {
  const partial = results.filter((r) => r.state === STATE.PARTIAL);
  if (partial.length === 0) return [];
  const lines = [`⚠ [migrate-d1] ${partial.length} pending file(s) are already partly in the schema (D10468). Applying as before; this warning does not stop the run.`];
  for (const r of partial) {
    lines.push(`  partial ${r.file}`, `      present: ${r.present.join(', ')}`, `      missing: ${r.missing.join(', ')}`);
  }
  lines.push('  If one fails, run --reconcile and see documentation/operations/DEPLOY.md §4 (f). Report this warning on #10468.');
  return lines;
}
