#!/usr/bin/env node
/**
 * D10508 (#10508) — research prototype: re-apply data-subject erasures to a SQLite file restored from a D1 export,
 * so a person erased after the export does not come back with the restore.
 *
 *   node scripts/d1-restore-suppression.mjs --db <restored.sqlite> --list <suppression.json> --policy <policy.json> [--apply]
 *
 * Without --apply it is a dry run: it opens the database read-only and reports what it would change. With --apply it
 * changes everything in one transaction, or nothing: any failure rolls back and is reported as a failure.
 *
 * THE SUPPRESSION LIST is written at erasure time and kept OUTSIDE the database a restore rewinds (D10508 says
 * where). It names each erased subject by user id and, for stores keyed only by an email address, by the SHA-256 of
 * the normalised address. It carries its own count, so a truncated list is refused, not applied in part:
 *   { "format": "studioos-d1-suppression", "version": 1, "count": 1,
 *     "subjects": [{ "erasure_id": "dsr_…", "user_id": 42, "email_sha256": "<hex>", "erased_at": "<ISO time>" }] }
 *
 * THE POLICY says, per table, which columns name a person and what the erasure does there. It is built from the
 * D9045 account data inventory (`cloudflare-worker/test/_account_data_inventory_9045.ts`), not written by hand:
 *   { "tables": { "<table>": { "action": "delete" | "null" | "keep",
 *       "columns": [{ "name": "user_id", "role": "owner", "kind": "id" }, { "name": "granted_by", "role": "reference", "kind": "id" }] } } }
 * An OWNER column says the row is the subject's: `delete` removes it, `null` blanks the owner columns and keeps the
 * row, `keep` leaves it (a legal hold, or an owner question answered "keep") and reports it. A REFERENCE column is
 * another row that only mentions the subject (who granted, who acted): the row is someone else's and is never deleted;
 * the column is set to NULL, or, when the column is NOT NULL, left as a bare id and reported (`pseudonymous`), since
 * the subject's own `users` row is gone. `kind` is `id` (a user id) or `email` (matched by digest).
 *
 * Exit codes: 0 done (or nothing to do); 1 refused before any change (unreadable list or policy, bad arguments);
 * 2 failed part-way and rolled back. Output is one JSON report on stdout: table names and counts, never a row.
 *
 * Research only: no production database, no real export, no real person. Wiring this into scripts/restore-d1.sh is a
 * follow-up the decision names.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';

export const LIST_FORMAT = 'studioos-d1-suppression';
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HEX64 = /^[0-9a-f]{64}$/;
const ACTIONS = new Set(['delete', 'null', 'keep']);

export class Refused extends Error {
  constructor(code, sentence) { super(sentence); this.code = code; }
}

/** The SHA-256 of a normalised email address, as the list carries it. */
export const emailDigest = (email) => createHash('sha256').update(String(email).trim().toLowerCase()).digest('hex');

/** Read and check the suppression list. Throws Refused for anything it cannot trust whole. */
export function parseSuppressionList(text) {
  let list;
  try { list = JSON.parse(text); } catch { throw new Refused('list_unreadable', 'The suppression list is not valid JSON.'); }
  if (!list || list.format !== LIST_FORMAT || list.version !== 1) throw new Refused('list_format', `The suppression list is not ${LIST_FORMAT} version 1.`);
  if (!Array.isArray(list.subjects)) throw new Refused('list_format', 'The suppression list has no subjects array.');
  if (list.count !== list.subjects.length) throw new Refused('list_truncated', 'The suppression list\'s count does not match its subjects: it may be truncated.');
  const userIds = new Set();
  const emails = new Set();
  for (const s of list.subjects) {
    const id = s?.user_id;
    const mail = s?.email_sha256;
    if (id != null && !(Number.isInteger(id) && id > 0)) throw new Refused('list_subject', 'A subject\'s user_id is not a positive whole number.');
    if (mail != null && !(typeof mail === 'string' && HEX64.test(mail))) throw new Refused('list_subject', 'A subject\'s email_sha256 is not 64 lower-case hex characters.');
    if (id == null && mail == null) throw new Refused('list_subject', 'A subject names neither a user_id nor an email_sha256.');
    if (id != null) userIds.add(id);
    if (mail != null) emails.add(mail);
  }
  return { userIds, emails, count: list.subjects.length };
}

/** Read and check the policy. */
export function parsePolicy(text) {
  let policy;
  try { policy = JSON.parse(text); } catch { throw new Refused('policy_unreadable', 'The policy is not valid JSON.'); }
  if (!policy || typeof policy.tables !== 'object' || Array.isArray(policy.tables)) throw new Refused('policy_format', 'The policy has no tables object.');
  for (const [table, rule] of Object.entries(policy.tables)) {
    if (!IDENT.test(table)) throw new Refused('policy_format', 'The policy names a table that is not a plain identifier.');
    if (!ACTIONS.has(rule?.action)) throw new Refused('policy_format', `The policy gives table ${table} an action other than delete, null or keep.`);
    if (!Array.isArray(rule.columns) || rule.columns.length === 0) throw new Refused('policy_format', `The policy gives table ${table} no columns.`);
    for (const c of rule.columns) {
      if (!IDENT.test(c?.name ?? '') || !['owner', 'reference'].includes(c.role) || !['id', 'email'].includes(c.kind)) {
        throw new Refused('policy_format', `The policy gives table ${table} a column without a plain name, an owner or reference role, and an id or email kind.`);
      }
    }
  }
  return policy;
}

const quote = (name) => `"${name}"`;

/** Whether a stored value names a suppressed subject, for a column of this kind. */
function names(list, kind, value) {
  if (value == null) return false;
  return kind === 'id' ? list.userIds.has(Number(value)) : list.emails.has(emailDigest(value));
}

/** The rowids whose column names a suppressed subject. Ids are matched in SQL; emails by digest (SQLite has no SHA-256). */
function matching(db, table, col, list) {
  if (col.kind === 'id') {
    const ids = [...list.userIds];
    if (ids.length === 0) return [];
    return db.prepare(`SELECT rowid AS r FROM ${quote(table)} WHERE ${quote(col.name)} IN (${ids.map(() => '?').join(', ')})`).all(...ids).map((r) => r.r);
  }
  if (list.emails.size === 0) return [];
  return db.prepare(`SELECT rowid AS r, ${quote(col.name)} AS v FROM ${quote(table)} WHERE ${quote(col.name)} IS NOT NULL`).all()
    .filter((r) => list.emails.has(emailDigest(r.v))).map((r) => r.r);
}

/**
 * Find and (with apply) change every row that names a suppressed subject. `db` is an open node:sqlite database.
 * Returns the report; throws Refused only for bad input. A failure while applying rolls everything back and is
 * returned as { ok: false, stage: 'apply', rolled_back: true }: a partial result is never reported as success.
 */
export function applySuppression(db, list, policy, { apply = false } = {}) {
  const report = { ok: true, apply, subjects: list.count, tables: {}, kept: {}, pseudonymous: {}, skipped: {} };
  const present = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
  const plan = [];
  for (const [table, rule] of Object.entries(policy.tables)) {
    if (!present.has(table)) { report.skipped[table] = 'table_absent'; continue; }
    const info = new Map(db.prepare(`PRAGMA table_info(${quote(table)})`).all().map((c) => [c.name, c]));
    const present_cols = rule.columns.filter((c) => info.has(c.name));
    // A table that names the person by user id is matched by id only: an email can come back on a later account (a
    // re-signup after the erasure), and an id never does (AUTOINCREMENT). Emails match only where nothing else can.
    const byId = present_cols.some((c) => c.kind === 'id');
    const cols = byId ? present_cols.filter((c) => c.kind === 'id') : present_cols;
    if (cols.length === 0) { report.skipped[table] = 'columns_absent'; continue; }
    const owned = new Set();
    const referenced = new Set();
    for (const col of cols) for (const r of matching(db, table, col, list)) (col.role === 'owner' ? owned : referenced).add(r);
    if (rule.action === 'keep') {
      const n = new Set([...owned, ...referenced]).size;
      if (n) report.kept[table] = n;
      continue;
    }
    const refs = cols.filter((c) => c.role === 'reference');
    const nullable = refs.filter((c) => !info.get(c.name).notnull && !info.get(c.name).pk);
    const fixed = refs.filter((c) => info.get(c.name).notnull || info.get(c.name).pk);
    const ownerCols = cols.filter((c) => c.role === 'owner');
    const step = { table, action: rule.action, owned: [...owned], referenced: [...referenced].filter((r) => !(rule.action === 'delete' && owned.has(r))), ownerCols, nullable, fixed };
    if (step.owned.length + step.referenced.length === 0) continue;
    plan.push(step);
    report.tables[table] = { action: rule.action, owned_rows: step.owned.length, referencing_rows: step.referenced.length };
  }
  if (!apply || plan.length === 0) return report;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const step of plan) {
      const t = quote(step.table);
      for (const rowid of step.owned) {
        if (step.action === 'delete') { db.prepare(`DELETE FROM ${t} WHERE rowid = ?`).run(rowid); continue; }
        const row = db.prepare(`SELECT * FROM ${t} WHERE rowid = ?`).get(rowid);
        const blank = step.ownerCols.filter((c) => names(list, c.kind, row[c.name])).map((c) => c.name);
        if (blank.length) db.prepare(`UPDATE ${t} SET ${blank.map((c) => `${quote(c)} = NULL`).join(', ')} WHERE rowid = ?`).run(rowid);
      }
      for (const rowid of step.referenced) {
        const row = db.prepare(`SELECT * FROM ${t} WHERE rowid = ?`).get(rowid);
        if (!row) continue; // removed above as an owned row
        const blank = step.nullable.filter((c) => names(list, c.kind, row[c.name])).map((c) => c.name);
        if (blank.length) db.prepare(`UPDATE ${t} SET ${blank.map((c) => `${quote(c)} = NULL`).join(', ')} WHERE rowid = ?`).run(rowid);
        const left = step.fixed.filter((c) => names(list, c.kind, row[c.name]));
        if (left.length) report.pseudonymous[step.table] = (report.pseudonymous[step.table] ?? 0) + 1;
      }
    }
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* the transaction may already be gone */ }
    return { ...report, ok: false, stage: 'apply', rolled_back: true, error: String(e?.code || 'apply_failed') };
  }
  return report;
}

function args(argv) {
  const out = { apply: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') out.apply = true;
    else if (['--db', '--list', '--policy'].includes(a)) out[a.slice(2)] = argv[++i];
    else throw new Refused('usage', `Unknown argument ${a}.`);
  }
  if (!out.db || !out.list || !out.policy) throw new Refused('usage', 'usage: --db <file> --list <suppression.json> --policy <policy.json> [--apply]');
  return out;
}

export function main(argv) {
  let opts, list, policy;
  try {
    opts = args(argv);
    let listText, policyText;
    try { listText = readFileSync(opts.list, 'utf8'); } catch { throw new Refused('list_unreadable', 'The suppression list cannot be read.'); }
    try { policyText = readFileSync(opts.policy, 'utf8'); } catch { throw new Refused('policy_unreadable', 'The policy cannot be read.'); }
    list = parseSuppressionList(listText);
    policy = parsePolicy(policyText);
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    process.stdout.write(`${JSON.stringify({ ok: false, stage: 'refused', code: e.code, message: e.message })}\n`);
    return 1;
  }
  const db = new DatabaseSync(opts.db, { readOnly: !opts.apply });
  try {
    const report = applySuppression(db, list, policy, { apply: opts.apply });
    process.stdout.write(`${JSON.stringify(report)}\n`);
    return report.ok ? 0 : 2;
  } finally { db.close(); }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) process.exitCode = main(process.argv.slice(2));
