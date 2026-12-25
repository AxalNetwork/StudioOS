/**
 * D10635 part 2 (#10635): gives a test database built from chosen migrations what the hypothesis writers now need, by
 * running migration 202612251928_10635. A narrow fixture also gets the earlier columns and tables that migration refers to.
 */
import { readFileSync } from 'node:fs';

const SQL = readFileSync(new URL('../sql/migrations/202612251928_10635_hypothesis_versions.sql', import.meta.url), 'utf8');
const EARLIER = ['success_bar TEXT', 'disproof TEXT', 'deadline TEXT', 'owner_user_id INTEGER'];

export function addHypothesisVersions(db) {
  const has = () => new Set(db.prepare('PRAGMA table_info(hypotheses)').all().map((c) => c.name));
  for (const col of EARLIER) if (!has().has(col.split(' ')[0])) db.exec(`ALTER TABLE hypotheses ADD COLUMN ${col}`);
  db.exec(`CREATE TABLE IF NOT EXISTS customer_segments (id INTEGER PRIMARY KEY, project_id INTEGER, name TEXT, archived_at TEXT);
    CREATE TABLE IF NOT EXISTS hypothesis_experiments (id INTEGER PRIMARY KEY, hypothesis_id INTEGER, project_id INTEGER, status TEXT, result TEXT)`);
  // A fixture that replays every ADD COLUMN already has this migration's columns.
  db.exec(SQL.replace(/ALTER TABLE hypotheses ADD COLUMN (\w+)[^;]*;/g, (line, col) => (has().has(col) ? '' : line)));
}
