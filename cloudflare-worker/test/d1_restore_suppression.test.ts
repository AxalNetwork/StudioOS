/**
 * D10508 (#10508) — the erasure drill for a D1 restore, on synthetic data only: export, erase a subject, restore the
 * export, re-apply the suppression list (`scripts/d1-restore-suppression.mjs`), and check the subject is gone and
 * nobody else changed. The policy comes from the D9045 inventory, never from a hand list.
 *
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/d1_restore_suppression.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { SCHEMA_OPTIONS, loadSchema } from './_schema_once.mjs';
import { ACCOUNT_STORES, PERSON_EMAIL } from './_account_data_inventory_9045.ts';
// @ts-ignore — a plain .mjs script
import { LIST_FORMAT, applySuppression, emailDigest, parsePolicy, parseSuppressionList } from '../../scripts/d1-restore-suppression.mjs';

const SCRIPT = new URL('../../scripts/d1-restore-suppression.mjs', import.meta.url).pathname;

/** Columns whose row belongs to the person named in it; every other person column only mentions them. */
const OWNER_COLUMNS = new Set(['user_id', 'owner_user_id', 'email']);

/** The policy, from the inventory: removed → delete, changed → null, kept → keep, unspecified → `unspecified`. */
function policyFrom(unspecified: 'delete' | 'keep' = 'delete') {
  const tables: Record<string, unknown> = {};
  for (const s of ACCOUNT_STORES) {
    if (s.kind !== 'd1_table' || s.keyed_by.some((k) => k.startsWith('via '))) continue;
    const a = s.account_erasure;
    const action = a.is === 'removed' ? 'delete' : a.is === 'changed' ? 'null' : a.is === 'kept' ? 'keep' : unspecified;
    tables[s.name] = {
      action,
      columns: s.keyed_by.map((name) => ({
        name,
        role: OWNER_COLUMNS.has(name) || (s.name === 'users' && name === 'id') ? 'owner' : 'reference',
        kind: PERSON_EMAIL.test(name) ? 'email' : 'id',
      })),
    };
  }
  return { tables };
}

const A = 701, B = 702, C = 703; // A is erased after the export; B and C are not.
const mail = (id: number) => `person${id}@example.test`;

/** Insert a row with the given values, filling every other NOT NULL column that has no default (synthetic values). */
function insert(db: DatabaseSync, table: string, values: Record<string, unknown>) {
  const row: Record<string, unknown> = { ...values };
  let n = 0;
  for (const c of db.prepare(`PRAGMA table_info(${table})`).all() as any[]) {
    if (c.name in row || c.pk || !c.notnull || c.dflt_value !== null) continue;
    row[c.name] = /INT|REAL|NUM/i.test(c.type) ? 1 : `${c.name}-synthetic-${table}-${++n}`;
  }
  const keys = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...(Object.values(row) as any[]));
}

/** A synthetic live database: three people, rows they own and rows that only mention another person. */
function live() {
  const db = new DatabaseSync(':memory:', SCHEMA_OPTIONS);
  loadSchema(db);
  db.exec('PRAGMA foreign_keys = OFF');
  for (const id of [A, B, C]) insert(db, 'users', { id, email: mail(id), name: `Person ${id}`, role: 'founder', is_active: 1 });
  db.prepare('UPDATE users SET investor_seat_primary_user_id = ? WHERE id = ?').run(A, B); // B's row mentions A
  for (const id of [A, B, C]) insert(db, 'user_sessions', { user_id: id, jti: `jti-${id}`, factor: 'password' });
  insert(db, 'advisor_profiles', { email: mail(A) });
  insert(db, 'advisor_profiles', { email: mail(C) });
  return db;
}

/** Every row of every table, keyed by table, as JSON lines: what "unchanged" is compared on. */
function dump(db: DatabaseSync, except: (table: string, row: Record<string, unknown>) => boolean = () => false) {
  const out: Record<string, string[]> = {};
  for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as any[]) {
    out[name] = (db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all() as any[]).filter((r) => !except(name, r)).map((r) => JSON.stringify(r));
  }
  return out;
}
const namesA = (table: string, row: Record<string, unknown>) =>
  Object.entries(row).some(([k, v]) => (v === A && (/(^|_)user_id$|_by$|^id$/.test(k) ? (table === 'users' || k !== 'id') : false)) || v === mail(A));

function workdir() { return mkdtempSync(join(tmpdir(), 'd10508-')); }
function listFor(ids: number[], emails: string[] = []) {
  const subjects = ids.map((id, i) => ({ erasure_id: `dsr_synthetic_${i}`, user_id: id, ...(emails[i] ? { email_sha256: emailDigest(emails[i]) } : {}), erased_at: '2026-12-15T10:00:00Z' }));
  return { format: LIST_FORMAT, version: 1, count: subjects.length, subjects };
}

/** Export the live database, erase A in it, then restore the export into a fresh file. */
function drill() {
  const dir = workdir();
  const db = live();
  const exportPath = join(dir, 'export.sqlite');
  db.exec(`VACUUM INTO '${exportPath}'`);
  // The erasure, after the export: A's own rows go, rows that mention A drop the mention.
  db.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(A);
  db.prepare('DELETE FROM advisor_profiles WHERE email = ?').run(mail(A));
  db.prepare('UPDATE users SET investor_seat_primary_user_id = NULL WHERE investor_seat_primary_user_id = ?').run(A);
  db.prepare('DELETE FROM users WHERE id = ?').run(A);
  const restoredPath = join(dir, 'restored.sqlite');
  copyFileSync(exportPath, restoredPath);
  return { dir, db, exportPath, restoredPath };
}

test('the restore brings an erased subject back; the mechanism removes them and changes nobody else', () => {
  const { dir, restoredPath, exportPath } = drill();
  try {
    const restored = new DatabaseSync(restoredPath);
    assert.equal((restored.prepare('SELECT COUNT(*) AS n FROM users WHERE id = ?').get(A) as any).n, 1, 'control: the export still holds A');
    // The exact expected state: the export, minus A's own rows, with the one mention of A on B's row cleared.
    const expected = dump(restored);
    const drop = (table: string, pred: (r: any) => boolean) => { expected[table] = expected[table].filter((line) => !pred(JSON.parse(line))); };
    drop('users', (r) => r.id === A);
    drop('user_sessions', (r) => r.user_id === A);
    drop('advisor_profiles', (r) => r.email === mail(A));
    expected.users = expected.users.map((line) => line.replace(`"investor_seat_primary_user_id":${A}`, '"investor_seat_primary_user_id":null'));
    const report = applySuppression(restored, parseSuppressionList(JSON.stringify(listFor([A], [mail(A)]))), parsePolicy(JSON.stringify(policyFrom())), { apply: true });
    assert.equal(report.ok, true, JSON.stringify(report));
    assert.equal((restored.prepare('SELECT COUNT(*) AS n FROM users WHERE id = ?').get(A) as any).n, 0, 'A\'s account is gone');
    assert.equal((restored.prepare('SELECT COUNT(*) AS n FROM advisor_profiles WHERE email = ?').get(mail(A)) as any).n, 0, 'matched by email digest');
    assert.equal((restored.prepare('SELECT investor_seat_primary_user_id AS v FROM users WHERE id = ?').get(B) as any).v, null,
      'B\'s row only mentioned A: it stays, and the mention is cleared');
    // Nobody else changed: every table is exactly the expected state, row for row.
    const after = dump(restored);
    for (const table of Object.keys(expected)) assert.deepEqual(after[table], expected[table], `table ${table}`);
    for (const [table, rows] of Object.entries(dump(restored))) {
      for (const r of rows) assert.ok(!namesA(table, JSON.parse(r)), `A still named in ${table}`);
    }
    restored.close();
    assert.ok(readFileSync(exportPath).length > 0, 'the export itself is untouched');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a second run changes nothing, and a dry run writes nothing', () => {
  const { dir, restoredPath } = drill();
  try {
    const db = new DatabaseSync(restoredPath);
    const list = parseSuppressionList(JSON.stringify(listFor([A], [mail(A)])));
    const policy = parsePolicy(JSON.stringify(policyFrom()));
    const before = dump(db);
    const dry = applySuppression(db, list, policy, { apply: false });
    assert.ok(Object.keys(dry.tables).length >= 3, JSON.stringify(dry));
    assert.deepEqual(dump(db), before, 'the dry run wrote nothing');
    applySuppression(db, list, policy, { apply: true });
    const once = dump(db);
    const second = applySuppression(db, list, policy, { apply: true });
    assert.deepEqual(second.tables, {}, 'nothing left to do');
    assert.deepEqual(dump(db), once);
    db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('an owner question answered "keep" leaves the rows and reports them; it never reads as erased', () => {
  const { dir, restoredPath } = drill();
  try {
    const db = new DatabaseSync(restoredPath);
    const report = applySuppression(db, parseSuppressionList(JSON.stringify(listFor([A]))), parsePolicy(JSON.stringify(policyFrom('keep'))), { apply: true });
    assert.equal(report.ok, true);
    assert.ok(report.kept.users >= 1 && report.kept.user_sessions === 1, JSON.stringify(report.kept));
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM users WHERE id = ?').get(A) as any).n, 1);
    db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('an email that came back on a later account is not matched where the table names people by id', () => {
  const { dir, restoredPath } = drill();
  try {
    const db = new DatabaseSync(restoredPath);
    // An export taken after the erasure and after A re-signed up with the same address, as a new account (a new id).
    db.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(A);
    db.prepare('DELETE FROM users WHERE id = ?').run(A);
    insert(db, 'users', { id: 900, email: mail(A), name: 'Person 900', role: 'founder', is_active: 1 });
    applySuppression(db, parseSuppressionList(JSON.stringify(listFor([A], [mail(A)]))), parsePolicy(JSON.stringify(policyFrom())), { apply: true });
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM users WHERE id = 900').get() as any).n, 1, 'the new account stays');
    assert.equal((db.prepare('SELECT COUNT(*) AS n FROM users WHERE id = ?').get(A) as any).n, 0);
    db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a failure part-way rolls everything back and is reported as a failure, never success', () => {
  const { dir, restoredPath } = drill();
  try {
    const db = new DatabaseSync(restoredPath);
    db.exec("CREATE TRIGGER d10508_fail BEFORE DELETE ON user_sessions BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END");
    const before = dump(db);
    const report = applySuppression(db, parseSuppressionList(JSON.stringify(listFor([A], [mail(A)]))), parsePolicy(JSON.stringify(policyFrom())), { apply: true });
    assert.deepEqual([report.ok, report.stage, report.rolled_back], [false, 'apply', true]);
    assert.deepEqual(dump(db), before, 'nothing kept from the partial run');
    db.close();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

function cli(dir: string, db: string, listText: string | null, apply = true) {
  const list = join(dir, 'list.json');
  const policy = join(dir, 'policy.json');
  if (listText !== null) writeFileSync(list, listText);
  writeFileSync(policy, JSON.stringify(policyFrom()));
  const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, [SCRIPT, '--db', db, '--list', list, '--policy', policy, ...(apply ? ['--apply'] : [])], { encoding: 'utf8', env });
  return { code: r.status, report: JSON.parse(r.stdout.trim().split('\n').pop() || '{}') };
}

test('an unreadable or untrustworthy list is refused before any change, with a failing exit code', () => {
  const { dir, restoredPath } = drill();
  try {
    const before = readFileSync(restoredPath);
    const good = listFor([A], [mail(A)]);
    const cases: Array<[string, string | null, string]> = [
      ['missing file', null, 'list_unreadable'],
      ['not JSON', '{"format":', 'list_unreadable'],
      ['wrong format', JSON.stringify({ ...good, format: 'other' }), 'list_format'],
      ['truncated (count mismatch)', JSON.stringify({ ...good, count: 2 }), 'list_truncated'],
      ['bad subject', JSON.stringify({ ...good, subjects: [{ user_id: -1 }], count: 1 }), 'list_subject'],
      ['empty subject', JSON.stringify({ ...good, subjects: [{}], count: 1 }), 'list_subject'],
    ];
    for (const [label, text, code] of cases) {
      const r = cli(dir, restoredPath, text);
      assert.equal(r.code, 1, label);
      assert.deepEqual([r.report.ok, r.report.stage, r.report.code], [false, 'refused', code], label);
      assert.ok(readFileSync(restoredPath).equals(before), `${label}: the database is unchanged`);
    }
    const ok = cli(dir, restoredPath, JSON.stringify(good));
    assert.equal(ok.code, 0, JSON.stringify(ok.report));
    assert.equal(ok.report.ok, true);
    assert.doesNotMatch(JSON.stringify(ok.report), /example\.test|Person 70/, 'the report holds table names and counts, never a row');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
