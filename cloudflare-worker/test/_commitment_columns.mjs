// D6076 (#6076): the commitment columns for a fixture that builds `raise_prospects` by hand, from the migration's own
// ALTER statements. A fixture that loads the whole schema has them already.
import { readFileSync } from 'node:fs';

const SQL = readFileSync(new URL('../sql/migrations/202612221327_6076_raise_prospect_commitment.sql', import.meta.url), 'utf8');

export function addCommitmentColumns(db) {
  const have = new Set(db.prepare("SELECT name FROM pragma_table_info('raise_prospects')").all().map((r) => r.name));
  if (have.has('commitment_revision')) return;
  for (const statement of SQL.replace(/^\s*--.*$/gm, '').match(/ALTER TABLE raise_prospects ADD COLUMN[\s\S]*?;/g)) db.exec(statement);
}
