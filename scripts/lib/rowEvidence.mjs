// D10470 (#10470): what a table holds, as evidence two databases can be compared by.
//
// One rule for both rehearsals: the release window (`releaseWindow.mjs`) and the restore comparison
// (`schemaRehearsal.mjs`). SQLite itself writes each value down with its storage class, so nothing is lost on the
// way through a driver that turns every number into a JavaScript one:
//
//   integer 1 and real 1.0 are two values; so are the integers 9007199254740992 and 9007199254740993
//   text is compared by its bytes, and so is a blob, and the two are never each other
//
// Only a row count and a digest leave this module, never a value. A table that could not be read has no digest:
// its result is `unreadable`, and that is never equal to anything, another unreadable table included.
import { createHash } from 'node:crypto';

const quoted = (name) => `"${String(name).replace(/"/g, '""')}"`;

/** The columns a `SELECT *` returns, generated ones included. A table name is bound, never written into the text. */
export const COLUMNS_QUERY = 'SELECT name FROM pragma_table_xinfo(?) WHERE hidden <> 1 ORDER BY cid';

/**
 * One table's rows, each value as text that names its storage class. With `limit`, one page of them: the rows are put in
 * order first, so the pages neither miss a row nor read one twice.
 */
export function evidenceQuery(table, columns, { limit = null, page = 0 } = {}) {
  if (!columns?.length) throw new Error(`no columns to read in ${JSON.stringify(table)}`);
  if ((limit !== null && !Number.isSafeInteger(limit)) || !Number.isSafeInteger(page)) throw new Error('a row limit is a whole number');
  const value = (c) => `typeof(${c}) || ':' || CASE typeof(${c}) WHEN 'null' THEN '' WHEN 'integer' THEN CAST(${c} AS TEXT) WHEN 'real' THEN printf('%!.17g', ${c}) ELSE hex(${c}) END`;
  return `SELECT ${columns.map((c) => `${value(quoted(c))} AS ${quoted(c)}`).join(', ')} FROM ${quoted(table)}${limit === null ? '' : ` ORDER BY ${columns.map((_, i) => i + 1).join(', ')} LIMIT ${limit} OFFSET ${page * limit}`}`;
}

/**
 * The rows `evidenceQuery` returned, as a count and one digest. Rows and columns are sorted first, so the same rows in
 * another order (an import does not keep rowid order) give the same digest.
 */
export function evidenceDigest(rows) {
  const lines = rows.map((r) => JSON.stringify(Object.keys(r).sort().map((k) => {
    if (typeof r[k] !== 'string' || !/^(null|integer|real|text|blob):/.test(r[k])) throw new Error('a value was read without its storage class');
    return [k, r[k]];
  }))).sort();
  return { rows: lines.length, digest: createHash('sha256').update(lines.join('\n')).digest('hex') };
}

/** One table of a local database: `{ rows, digest }`, or `{ unreadable: true }` when any part of the read fails. */
export function tableEvidence(db, table) {
  try {
    const columns = db.prepare(COLUMNS_QUERY).all(table).map((c) => c.name);
    return evidenceDigest(db.prepare(evidenceQuery(table, columns)).all());
  } catch { return { unreadable: true }; }
}

/** Whether two tables were both read and hold the same rows. */
export const sameEvidence = (a, b) => !!a?.digest && !!b?.digest && a.digest === b.digest && a.rows === b.rows;
