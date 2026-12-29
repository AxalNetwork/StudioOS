/**
 * D10619 (#10619) — the tables every data-room download and search reads, for fixtures that build their own schema.
 *
 * `usableFiles` (services/dataRoomProcessing.ts) asks for a hold and for an erasure before a file is served, and refuses
 * when it cannot ask. A fixture assembled table by table applies both here. Production has them before the Worker ships.
 */
import { readFileSync } from 'node:fs';
import { SUPPRESSION_LEDGER_SQL } from './_suppression_ledger.mjs';

const SQL = readFileSync(new URL('../sql/migrations/202612230858_10619_data_room_file_processing.sql', import.meta.url), 'utf8');

/** Create the erasure ledger (unless the fixture has it) and the hold and clean-up tables; return the database. */
export function applyDataRoomHolds(db) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'record_suppression_ledger'").get()) db.exec(SUPPRESSION_LEDGER_SQL);
  for (const s of SQL.replace(/--.*$/gm, '').split(';').map((x) => x.trim())) if (/^CREATE /i.test(s)) db.exec(s);
  return db;
}
