/**
 * D10622 part 1 (#10622) — Research imports: who may see a restricted source's raw values, and the statements that
 * clear a source's field readings when its terms or a column's use change.
 *
 * A source is restricted when a Super Admin marked it so, or when the list it publishes under is reviewed
 * 'not allowed'. Its raw values then need a live `research_source_raw_readers` row for the asking user; another Super
 * Admin grants it and nobody grants their own. A source that is not restricted stays readable by every Super Admin
 * (#7739 Q2 A). The answer is read before any record body is.
 *
 * A leaf: `researchSourceMapping.ts`, `researchSourceRules.ts` and `researchSourceFields.ts` import it, never the
 * other way round.
 */

/** Every restricted source ?1 (a user id, or NULL for nobody) holds no live grant for. */
export const HIDDEN_SOURCES = `SELECT x.source_key FROM (SELECT source_key FROM research_source_restrictions
      UNION SELECT p.source_key FROM research_source_publication p JOIN research_fund_sources s ON s.source_name = p.source_name
        WHERE s.verdict = 'not allowed') x
    WHERE NOT EXISTS (SELECT 1 FROM research_source_raw_readers rd WHERE rd.source_key = x.source_key AND rd.user_id = ?1
      AND rd.revoked_at IS NULL)`;

/** The state a write leaves a field in when it may not keep a reading: no value, no unit, no currency. */
const CLEARED = `reason_code = 'awaiting_recheck', state = 'held', value_json = NULL, unit = NULL, currency = NULL,
    missing_reason = NULL, recheck_due = 1, reviewed_at = NULL, reviewed_by_user_id = NULL`;

const NOT_ALLOWED = `EXISTS (SELECT 1 FROM research_source_publication p JOIN research_fund_sources s ON s.source_name = p.source_name
    WHERE p.source_key = ?1 AND s.verdict = 'not allowed')`;
const NOW_USE = `(SELECT COALESCE(cr.role, '') || '>' || cr.destination FROM research_source_column_rules cr
    WHERE cr.source_key = ?1 AND cr.column_name = ?2)`;

export const ACCESS_SQL = Object.freeze({
  isHidden: `SELECT 1 AS hidden WHERE ?2 IN (${HIDDEN_SOURCES})`,
  bumpIfChanged: `UPDATE research_source_field_revisions SET revision = revision + 1, changed_at = ?2 WHERE source_key = ?1 AND changes() > 0`,
  bump: `UPDATE research_source_field_revisions SET revision = revision + 1, changed_at = ?2 WHERE source_key = ?1`,
  // A column whose role or destination changed is read again: its readings, and those of any column feeding the same
  // fact in the same record, were made under the old use. Excluded fields stay excluded.
  siblingsReread: `UPDATE research_source_field_rows SET ${CLEARED} WHERE source_key = ?1 AND state <> 'excluded' AND column_name <> ?2
    AND column_name IN (SELECT b.column_name FROM research_source_column_rules a JOIN research_source_column_rules b
      ON b.source_key = a.source_key AND b.destination = a.destination WHERE a.source_key = ?1 AND a.column_name = ?2 AND a.destination <> 'none')
    AND EXISTS (SELECT 1 FROM research_source_field_rows o WHERE o.record_id = research_source_field_rows.record_id AND o.column_name = ?2
      AND o.read_as <> ${NOW_USE})`,
  columnReread: `UPDATE research_source_field_rows SET ${CLEARED}, read_as = ${NOW_USE}
    WHERE source_key = ?1 AND column_name = ?2 AND state <> 'excluded' AND read_as <> ${NOW_USE}`,
  restrictByTerms: `INSERT OR IGNORE INTO research_source_restrictions (source_key, basis, set_at) SELECT ?1, 'terms', ?2 WHERE ${NOT_ALLOWED}`,
  clearByTerms: `UPDATE research_source_field_rows SET state = 'excluded', reason_code = 'terms_not_allowed', value_json = NULL, unit = NULL,
    currency = NULL, missing_reason = NULL, recheck_due = 0, reviewed_at = NULL, reviewed_by_user_id = NULL
    WHERE source_key = ?1 AND kind <> 'contact' AND reason_code IS NOT 'excluded_by_reviewer' AND ${NOT_ALLOWED}`,
  endReaders: `UPDATE research_source_raw_readers SET revoked_at = ?2 WHERE source_key = ?1 AND revoked_at IS NULL AND ${NOT_ALLOWED}`,
});

/** True only when this user may be sent the source's raw values. Asked before a body is read. */
export async function mayReadRaw(db: D1Database, userId: number, sourceKey: string): Promise<boolean> {
  return (await db.prepare(ACCESS_SQL.isHidden).bind(userId, sourceKey).first()) === null;
}

/** For the batch that changes a column's role or destination, after that change. No-ops when neither changed. */
export const columnUseStatements = (db: D1Database, sourceKey: string, column: string, at: string): D1PreparedStatement[] => [
  db.prepare(ACCESS_SQL.siblingsReread).bind(sourceKey, column),
  db.prepare(ACCESS_SQL.columnReread).bind(sourceKey, column),
  db.prepare(ACCESS_SQL.bumpIfChanged).bind(sourceKey, at),
];

/** Before a source's list name changes: a source leaving a 'not allowed' list stays restricted. */
export const keepRestriction = (db: D1Database, sourceKey: string, at: string): D1PreparedStatement =>
  db.prepare(ACCESS_SQL.restrictByTerms).bind(sourceKey, at);

/** After a source's list name changes: under a 'not allowed' list it keeps no reading and no reader. */
export const termsStatements = (db: D1Database, sourceKey: string, at: string): D1PreparedStatement[] => [
  keepRestriction(db, sourceKey, at),
  db.prepare(ACCESS_SQL.clearByTerms).bind(sourceKey),
  db.prepare(ACCESS_SQL.endReaders).bind(sourceKey, at),
  db.prepare(ACCESS_SQL.bump).bind(sourceKey, at),
];
