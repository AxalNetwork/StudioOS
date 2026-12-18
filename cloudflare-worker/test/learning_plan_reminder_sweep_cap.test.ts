/**
 * #10482 — the Learning reminder sweep: ended recurring plans cannot crowd out
 * a due reminder, and live candidates are read in keyset pages.
 *
 * Run:
 *   node --experimental-strip-types --no-warnings --import ./cloudflare-worker/test/_ts-loader.mjs \
 *     --test cloudflare-worker/test/learning_plan_reminder_sweep_cap.test.ts
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { sendPlanReminders } from '../src/services/learningPlan.ts';
import { d1Over } from './_d1_sqlite.mjs';
import { splitStatements } from './_baseline.mjs';
import { BASELINE_CUTOFF, migrationNumber, compareMigrations } from '../../scripts/lib/migrationPlan.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');
const MIGRATIONS = resolve(ROOT, 'cloudflare-worker/sql/migrations');
const MEMBER = 10;
const MIN = 60_000;
const NOW = Date.parse('2030-01-10T12:00:00.000Z');

function builtFromMigrations(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableDoubleQuotedStringLiterals: true });
  db.exec(readFileSync(resolve(ROOT, 'cloudflare-worker/sql/schema_baseline.sql'), 'utf8'));
  const files = readdirSync(MIGRATIONS).filter((x) => x.endsWith('.sql')).sort(compareMigrations);
  for (const f of files.filter((x) => migrationNumber(x) > BASELINE_CUTOFF && !(migrationNumber(x) >= 388 && /^\d+_learning_/.test(x)))) {
    for (const stmt of splitStatements(readFileSync(resolve(MIGRATIONS, f), 'utf8'))) {
      try { db.exec(stmt); } catch { /* already present on the baseline */ }
    }
  }
  for (const f of files.filter((x) => migrationNumber(x) >= 388 && /^\d+_learning_/.test(x))) {
    db.exec(readFileSync(resolve(MIGRATIONS, f), 'utf8'));
  }
  return db;
}

const BUILT = builtFromMigrations();

function seeded(): DatabaseSync {
  const db = new DatabaseSync(':memory:', { enableDoubleQuotedStringLiterals: true });
  const ddl = (BUILT.prepare(`SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%'
                               ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END`).all() as any[]).map((r) => r.sql);
  for (const s of ddl) { try { db.exec(s); } catch { /* views and triggers naming absent objects */ } }
  db.prepare('INSERT INTO users (id, uid, email, name, role, is_active) VALUES (?, ?, ?, ?, ?, 1)')
    .run(MEMBER, 'u-mia', 'u-mia@example.test', 'Mia Member', 'founder');
  return db;
}

const envOf = (db: DatabaseSync) => ({ JWT_SECRET: 'unit-test-jwt-secret-0123456789-abcdef', ENVIRONMENT: 'development', DB: d1Over(db) }) as any;
const count = (db: DatabaseSync, sql: string, ...args: any[]) => Number((db.prepare(sql).get(...args) as any).n);

function addPlan(db: DatabaseSync, { uid, startsAt, repeat = 'none', repeatUntil = null as string | null, title }: {
  uid: string; startsAt: string; repeat?: 'none' | 'daily' | 'weekly'; repeatUntil?: string | null; title: string;
}) {
  db.prepare(`INSERT INTO learning_plan_items
      (uid, user_id, item_kind, item_uid, title_override, starts_at, duration_min, repeat, repeat_weekdays, repeat_until, remind_min_before, status)
      VALUES (?, ?, 'study_block', NULL, ?, ?, 30, ?, NULL, ?, 30, 'planned')`)
    .run(uid, MEMBER, title, startsAt, repeat, repeatUntil);
}

test('a backlog of ended recurring plans cannot crowd out the one due reminder', async () => {
  // Fails where the sweep reads the first 1,000 reminder rows regardless of repeat_until: the due row is row 1,001.
  const db = seeded();
  for (let i = 1; i <= 1000; i += 1) {
    addPlan(db, { uid: `ended-${i}`, startsAt: '2020-01-01T09:00:00.000Z', repeat: 'daily', repeatUntil: '2020-01-02', title: `Ended ${i}` });
  }
  addPlan(db, { uid: 'due', startsAt: new Date(NOW + 30 * MIN).toISOString(), title: 'Due' });
  const env = envOf(db);
  assert.equal(await sendPlanReminders(env, NOW), 1);
  assert.equal(await sendPlanReminders(env, NOW + MIN), 0, 'the claim, not the page set, decides once-only');
  const sent = db.prepare(`SELECT user_id, title, link FROM notifications_inbox WHERE type = 'learning_plan_reminder'`).all() as any[];
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0].user_id, sent[0].title, sent[0].link], [MEMBER, 'Coming up: Due', '/learning/plan']);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM learning_plan_reminders'), 1);
});

test('a due row on the second keyset page is still swept', async () => {
  const db = seeded();
  for (let i = 1; i <= 600; i += 1) {
    addPlan(db, { uid: `live-${i}`, startsAt: '2020-01-01T00:00:00.000Z', repeat: 'daily', title: `Live ${i}` });
  }
  addPlan(db, { uid: 'due-page-2', startsAt: new Date(NOW + 30 * MIN).toISOString(), title: 'Page two' });
  const env = envOf(db);
  assert.equal(await sendPlanReminders(env, NOW), 1);
  const sent = db.prepare(`SELECT user_id, title, link FROM notifications_inbox WHERE type = 'learning_plan_reminder'`).all() as any[];
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0].user_id, sent[0].title, sent[0].link], [MEMBER, 'Coming up: Page two', '/learning/plan']);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM learning_plan_reminders'), 1);
});

test('ended recurring plans are not sweep candidates, even beyond the stated ceiling', async () => {
  // More ended rows than one run's 20 × 500 pages: if they were read as candidates, the due row could never be reached.
  const db = seeded();
  for (let i = 1; i <= 10_001; i += 1) {
    addPlan(db, { uid: `ended-cap-${i}`, startsAt: '2020-01-01T09:00:00.000Z', repeat: 'daily', repeatUntil: '2020-01-02', title: `Ended cap ${i}` });
  }
  addPlan(db, { uid: 'due-beyond-cap', startsAt: new Date(NOW + 30 * MIN).toISOString(), title: 'Beyond the cap' });
  const env = envOf(db);
  assert.equal(await sendPlanReminders(env, NOW), 1);
  const sent = db.prepare(`SELECT user_id, title, link FROM notifications_inbox WHERE type = 'learning_plan_reminder'`).all() as any[];
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0].user_id, sent[0].title, sent[0].link], [MEMBER, 'Coming up: Beyond the cap', '/learning/plan']);
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM learning_plan_reminders'), 1);
});
