/**
 * D10622 part 1 (#10622) — Research imports: one row per staged field, with where it came from, how it reads, why it is
 * held, and what it may be used for. Routes: `routes/research_source_fields.ts`.
 *
 *   · `parseFields` reads a bounded page of a run's records into fields. A clean field is `not_reviewed`: no machine
 *     step accepts one. The same import again finds its rows already there; an amended record is a new stored version
 *     with its own rows, so no earlier acceptance reaches it.
 *   · `listFields` counts a run's fields by state against the cells the store counted at import, and pages them.
 *   · `decideFields` is the only way a field becomes `accepted`.
 *   · `previewColumn` and `applyColumn` correct how one money column is read. The preview writes nothing, the audit log
 *     included; the apply names its digest and adds a rule version. Neither accepts a field.
 *   · `recheckFields` reads again only held fields whose reason to be held may have changed, a bounded page at a time.
 *     A page is one batch and marks what it read, so a stopped recheck continues where it stopped.
 *   · `readRights`, `setRight`, `setReader`, `restrictSource`: the four rights, and who may see raw values.
 *
 * THE FENCE. Each write names the source revision it was read at. Its first statement raises the revision, or puts NULL
 * in a NOT NULL column when the revision or a named record moved, and the whole batch aborts.
 *
 * RIGHTS. store, display, model_use and export are four rows; no row is No. None is inferred from another. A
 * 'not allowed' review overrides all four, and display also needs the verdict #7747 needs to serve the column's class.
 *
 * NOT HERE. #7751's promotion does not read these states: a held or excluded field can still be promoted until part 2.
 *
 * No refusal, audit row or log carries a value. A raw value leaves only `listFields` and `readField`, after
 * `mayReadRaw`, with one audit row.
 */
import type { Env } from '../types';
import { adminAuditStatement } from './adminAudit';
import { currencyCode } from './currencies';
import {
  DEFAULT_RULE, EXCLUDED_REASONS, HOLD_REASONS, PARSER_VERSION, RULE_UNITS, kindOf, moneyFactOf, readRecordFields, useOf,
  type ColumnReadingRule, type FieldReading, type SourceColumn, type StoreRight,
} from './researchSourceFieldReading';
import { mayReadRaw } from './researchSourceFieldAccess';
import { NO_SOURCE_RIGHTS } from './researchSourceMapping';
import { sha256Hex, type Manifest } from './researchSourceRecords';
import { CURRENT_ID, serveBlocker } from './researchSourceRules';

export const STATES = Object.freeze(['not_reviewed', 'accepted', 'held', 'excluded'] as const);
export type FieldState = typeof STATES[number];
export const DESTINATIONS = Object.freeze(['store', 'display', 'model_use', 'export'] as const);
export type Destination = typeof DESTINATIONS[number];

export const FIELD_LIMITS = Object.freeze({
  MAX_BODY_BYTES: 40_000, PAGE: 100, PARSE_RECORDS: 25, RECHECK_FIELDS: 100, DECIDE_FIELDS: 100,
  /** Rows in one bound JSON value, so it stays far under D1's 2 MB value limit. */
  INSERT_ROWS: 500, PREVIEW_PAGE: 500, PREVIEW_BODIES: 50, PREVIEW_FIELDS: 20_000, SAMPLE: 5, VERSIONS: 50,
});

export const AUDIT_ACTIONS = Object.freeze({
  read: 'research_source.fields_read', parsed: 'research_source.fields_parsed', decided: 'research_source.fields_decided',
  column: 'research_source.column_reading_set', rechecked: 'research_source.fields_rechecked', right: 'research_source.right_set',
  reader: 'research_source.raw_reader_set', restricted: 'research_source.restricted',
});

type Status = 400 | 403 | 404 | 409 | 413 | 422 | 503;
export class FieldRefusal extends Error {
  status: Status;
  code: string;
  detail: Record<string, unknown>;
  constructor(status: Status, code: string, detail: Record<string, unknown> = {}) {
    super(code);
    this.status = status; this.code = code; this.detail = detail;
  }
}

/* ------------------------------------------------------------------ SQL */

// One run's records of one source, joined to the stored version each stated. Reaches everything through keys: the run
// record's primary key, the record's unique identity, the field's primary key.
const RUN_FIELDS = `FROM research_source_run_records rr
    JOIN research_source_records r ON r.source_key = rr.source_key AND r.provider_record_id = rr.provider_record_id
      AND r.stated_row_hash = rr.stated_row_hash
    JOIN research_source_field_rows f ON f.record_id = r.id
    WHERE rr.run_uid = ?1 AND rr.source_key = ?2 AND rr.outcome <> 'refused'`;
const IN_RUN_COLUMNS = `AND f.column_name IN (SELECT key FROM json_each(rr.cells_json))`;
const DUE = `f.state = 'held' AND (f.recheck_due = 1 OR f.parser_version <> ?3)`;
const FIELD = `f.record_id, f.column_name, f.source_key, r.provider_record_id, f.kind, f.state, f.reason_code, f.value_json, f.unit,
    f.currency, f.missing_reason, f.observed_on, f.rule_version, f.parsed_at, f.reviewed_at, f.reviewed_by_user_id`;
const FROM_JSON = `json_extract(value, '$.r'), json_extract(value, '$.c'), json_extract(value, '$.s'), json_extract(value, '$.u'),
    json_extract(value, '$.k'), json_extract(value, '$.st'), json_extract(value, '$.why'), json_extract(value, '$.v'),
    json_extract(value, '$.un'), json_extract(value, '$.cur'), json_extract(value, '$.m'), json_extract(value, '$.on'),
    json_extract(value, '$.rv'), json_extract(value, '$.d'), ?2, 0, ?3 FROM json_each(?1)`;
const INTO_FIELDS = `INTO research_source_field_rows (record_id, column_name, source_key, read_as, kind, state, reason_code, value_json,
    unit, currency, missing_reason, observed_on, rule_version, rule_dependent, parser_version, recheck_due, parsed_at)`;
const NAMED = `(record_id, column_name) IN (SELECT json_extract(value, '$.r'), json_extract(value, '$.c') FROM json_each(?1))`;
const CLEAR = `value_json = NULL, unit = NULL, currency = NULL, missing_reason = NULL`;

export const SQL = Object.freeze({
  run: `SELECT uid, status, manifest_json, counts_json FROM research_source_runs WHERE uid = ?1`,
  revision: `SELECT revision FROM research_source_field_revisions WHERE source_key = ?1`,
  // ?4 names records that must exist, belong to the source and be its current version; ?5 is how many.
  fence: `INSERT INTO research_source_field_revisions (source_key, revision, changed_at)
    VALUES (?1, CASE WHEN COALESCE((SELECT revision FROM research_source_field_revisions WHERE source_key = ?1), 0) = ?2
      AND (SELECT COUNT(*) FROM research_source_records r WHERE r.id IN (SELECT value FROM json_each(?4)) AND r.source_key = ?1
        AND r.id = ${CURRENT_ID}) = ?5 THEN ?2 + 1 END, ?3)
    ON CONFLICT (source_key) DO UPDATE SET revision = excluded.revision, changed_at = excluded.changed_at`,
  columns: `SELECT column_name, class, role, destination FROM research_source_column_rules WHERE source_key = ?1 ORDER BY column_order`,
  latestRules: `SELECT v.column_name, v.version, v.currency, v.unit, v.set_by_user_id, v.set_at FROM research_source_column_rule_versions v
    WHERE v.source_key = ?1 AND v.version = (SELECT MAX(w.version) FROM research_source_column_rule_versions w
      WHERE w.source_key = v.source_key AND w.column_name = v.column_name)`,
  ruleHistory: `SELECT column_name, version, currency, unit, set_by_user_id, set_at FROM research_source_column_rule_versions
    WHERE source_key = ?1 ORDER BY column_name, version DESC LIMIT 500`,
  rights: `SELECT destination, allowed, terms_date, set_by_user_id, set_at FROM research_source_rights WHERE source_key = ?1`,
  terms: `SELECT p.source_name, s.verdict, s.reviewed_on FROM research_source_publication p
    LEFT JOIN research_fund_sources s ON s.source_name = p.source_name WHERE p.source_key = ?1`,
  // Every cell of the run's records, by what stands for it now. `unaccounted`: a parsed record with no row for the cell.
  counts: `SELECT CASE WHEN r.id IS NULL THEN 'removed' WHEN f.state IS NOT NULL THEN f.state
      WHEN EXISTS (SELECT 1 FROM research_source_field_rows x WHERE x.record_id = r.id) THEN 'unaccounted' ELSE 'not_parsed' END AS state,
      f.reason_code AS reason, COUNT(*) AS n
    FROM research_source_run_records rr JOIN json_each(rr.cells_json) je
    LEFT JOIN research_source_records r ON r.source_key = rr.source_key AND r.provider_record_id = rr.provider_record_id
      AND r.stated_row_hash = rr.stated_row_hash
    LEFT JOIN research_source_field_rows f ON f.record_id = r.id AND f.column_name = je.key
    WHERE rr.run_uid = ?1 AND rr.source_key = ?2 AND rr.outcome <> 'refused' GROUP BY 1, 2`,
  list: `SELECT ${FIELD}, (r.id = ${CURRENT_ID}) AS is_current ${RUN_FIELDS} ${IN_RUN_COLUMNS}
    AND (?3 IS NULL OR f.state = ?3) AND (?4 IS NULL OR f.reason_code = ?4) AND (?5 IS NULL OR f.column_name = ?5)
    ORDER BY rr.provider_record_id, f.column_name LIMIT ?6 OFFSET ?7`,
  one: `SELECT ${FIELD}, r.first_run_uid, (r.id = ${CURRENT_ID}) AS is_current
    FROM research_source_field_rows f JOIN research_source_records r ON r.id = f.record_id WHERE f.record_id = ?1 AND f.column_name = ?2`,
  versions: `SELECT ${FIELD}, r.first_run_uid, (r.id = ${CURRENT_ID}) AS is_current
    FROM research_source_records r JOIN research_source_field_rows f ON f.record_id = r.id AND f.column_name = ?3
    WHERE r.source_key = ?1 AND r.provider_record_id = ?2 ORDER BY r.id DESC LIMIT ?4`,
  bodies: `SELECT id, body_json FROM research_source_records WHERE id IN (SELECT value FROM json_each(?1))`,
  unparsed: `SELECT r.id, r.captured_at, r.body_json FROM research_source_run_records rr
    JOIN research_source_records r ON r.source_key = rr.source_key AND r.provider_record_id = rr.provider_record_id
      AND r.stated_row_hash = rr.stated_row_hash
    WHERE rr.run_uid = ?1 AND rr.source_key = ?2 AND rr.outcome <> 'refused'
      AND NOT EXISTS (SELECT 1 FROM research_source_field_rows f WHERE f.record_id = r.id)
    ORDER BY rr.provider_record_id LIMIT ?3`,
  unparsedCount: `SELECT COUNT(*) AS n FROM research_source_run_records rr
    JOIN research_source_records r ON r.source_key = rr.source_key AND r.provider_record_id = rr.provider_record_id
      AND r.stated_row_hash = rr.stated_row_hash
    WHERE rr.run_uid = ?1 AND rr.source_key = ?2 AND rr.outcome <> 'refused'
      AND NOT EXISTS (SELECT 1 FROM research_source_field_rows f WHERE f.record_id = r.id)`,
  insertFields: `INSERT ${INTO_FIELDS} SELECT ${FROM_JSON}`,
  named: `SELECT f.record_id, f.column_name, f.source_key, f.state, f.reason_code FROM research_source_field_rows f WHERE ${NAMED}`,
  accept: `UPDATE research_source_field_rows SET state = 'accepted', reviewed_at = ?2, reviewed_by_user_id = ?3
    WHERE ${NAMED} AND state = 'not_reviewed'`,
  exclude: `UPDATE research_source_field_rows SET state = 'excluded', reason_code = 'excluded_by_reviewer', ${CLEAR}, recheck_due = 0,
    reviewed_at = ?2, reviewed_by_user_id = ?3 WHERE ${NAMED} AND state <> 'excluded'`,
  reopen: `UPDATE research_source_field_rows SET state = 'held', reason_code = 'awaiting_recheck', recheck_due = 1, reviewed_at = NULL,
    reviewed_by_user_id = NULL WHERE ${NAMED} AND reason_code = 'excluded_by_reviewer'`,
  due: `SELECT f.record_id, f.column_name, r.captured_at ${RUN_FIELDS} AND ${DUE}
    ORDER BY rr.provider_record_id, f.column_name LIMIT ?4`,
  dueCount: `SELECT COUNT(*) AS n ${RUN_FIELDS} AND ${DUE}`,
  // A recheck's page. Only a row still held is written: an accepted or excluded one is never touched.
  rewriteHeld: `INSERT ${INTO_FIELDS} SELECT ${FROM_JSON} WHERE 1
    ON CONFLICT (record_id, column_name) DO UPDATE SET read_as = excluded.read_as, kind = excluded.kind, state = excluded.state,
      reason_code = excluded.reason_code, value_json = excluded.value_json, unit = excluded.unit, currency = excluded.currency,
      missing_reason = excluded.missing_reason, rule_version = excluded.rule_version, rule_dependent = excluded.rule_dependent,
      parser_version = excluded.parser_version, recheck_due = 0, parsed_at = excluded.parsed_at
    WHERE research_source_field_rows.state = 'held'`,
  // A corrected column's fields, and those of any column feeding the same fact, for each record's current version.
  columnFields: `SELECT f.record_id, f.column_name, f.state, f.reason_code, f.rule_dependent
    FROM research_source_field_rows f JOIN research_source_records r ON r.id = f.record_id
    WHERE f.source_key = ?1 AND f.column_name = ?2 AND f.record_id > ?3 AND f.state <> 'excluded' AND r.id = ${CURRENT_ID}
    ORDER BY f.record_id LIMIT ?4`,
  columnExcluded: `SELECT COUNT(*) AS n FROM research_source_field_rows f JOIN research_source_records r ON r.id = f.record_id
    WHERE f.source_key = ?1 AND f.column_name = ?2 AND f.state = 'excluded' AND r.id = ${CURRENT_ID}`,
  insertRule: `INSERT INTO research_source_column_rule_versions (source_key, column_name, version, currency, unit, set_by_user_id, set_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
  // Every held field of the column is due again; one read with the old rule's help loses that reading.
  columnDue: `UPDATE research_source_field_rows SET recheck_due = 1 WHERE source_key = ?1 AND state = 'held'
    AND column_name IN (SELECT value FROM json_each(?2))`,
  columnReset: `UPDATE research_source_field_rows SET state = 'held', reason_code = 'awaiting_recheck', ${CLEAR}, recheck_due = 1,
    reviewed_at = NULL, reviewed_by_user_id = NULL WHERE source_key = ?1 AND column_name IN (SELECT value FROM json_each(?2))
    AND state IN ('not_reviewed', 'accepted') AND missing_reason IS NULL AND (?3 = 1 OR rule_dependent = 1)`,
  setRight: `INSERT INTO research_source_rights (source_key, destination, allowed, terms_date, set_by_user_id, set_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6)
    ON CONFLICT (source_key, destination) DO UPDATE SET allowed = excluded.allowed, terms_date = excluded.terms_date,
      set_by_user_id = excluded.set_by_user_id, set_at = excluded.set_at`,
  storeOff: `UPDATE research_source_field_rows SET state = 'excluded', reason_code = 'store_not_allowed', ${CLEAR}, recheck_due = 0,
    reviewed_at = NULL, reviewed_by_user_id = NULL WHERE source_key = ?1 AND kind <> 'contact'
    AND reason_code IS NOT 'excluded_by_reviewer'`,
  storeOn: `UPDATE research_source_field_rows SET state = 'held', reason_code = 'awaiting_recheck', recheck_due = 1
    WHERE source_key = ?1 AND reason_code IN ('store_right_not_recorded', 'store_not_allowed', 'terms_not_allowed')`,
  restriction: `SELECT basis, set_by_user_id, set_at FROM research_source_restrictions WHERE source_key = ?1`,
  restrict: `INSERT INTO research_source_restrictions (source_key, basis, set_by_user_id, set_at) VALUES (?1, 'marked', ?2, ?3)`,
  readers: `SELECT rd.user_id, u.name, rd.granted_by_user_id, rd.granted_at FROM research_source_raw_readers rd
    LEFT JOIN users u ON u.id = rd.user_id WHERE rd.source_key = ?1 AND rd.revoked_at IS NULL ORDER BY rd.id`,
  superAdmins: `SELECT u.id AS user_id, u.name FROM super_admins sa JOIN users u ON u.id = sa.user_id
    WHERE LOWER(u.role) = 'admin' ORDER BY u.id LIMIT 200`,
  grant: `INSERT INTO research_source_raw_readers (source_key, user_id, granted_by_user_id, granted_at) VALUES (?1, ?2, ?3, ?4)`,
  revoke: `UPDATE research_source_raw_readers SET revoked_by_user_id = ?3, revoked_at = ?4
    WHERE source_key = ?1 AND user_id = ?2 AND revoked_at IS NULL`,
});

/* ------------------------------------------------------------------ input */

const SOURCE_KEY = /^[a-z][a-z0-9_.-]{0,99}$/;
const UID = /^[0-9a-f-]{36}$/;
type Body = Record<string, unknown>;

function sourceOf(v: unknown): string {
  if (typeof v !== 'string' || !SOURCE_KEY.test(v)) throw new FieldRefusal(400, 'source_key_invalid');
  return v;
}
function revisionOf(v: unknown): number {
  if (!Number.isSafeInteger(v) || (v as number) < 0) throw new FieldRefusal(400, 'revision_required');
  return v as number;
}
function columnOf(v: unknown): string {
  if (typeof v !== 'string' || v.length < 1 || v.length > 200) throw new FieldRefusal(400, 'column_required');
  return v;
}
function recordOf(v: unknown): number {
  if (!Number.isSafeInteger(v) || (v as number) < 1) throw new FieldRefusal(400, 'record_id_required');
  return v as number;
}
function pastDay(v: unknown, now: Date): string {
  const day = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : '';
  const at = new Date(`${day}T00:00:00Z`);
  if (!day || Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== day || at > now) throw new FieldRefusal(400, 'terms_date_required');
  return day;
}
/** The date a record states it was captured, or null: never today, never the import's date. */
function observedOn(v: string | null): string | null {
  const day = /^\d{4}-\d{2}-\d{2}(?=$|[T ])/.exec(v ?? '')?.[0];
  const at = new Date(`${day}T00:00:00Z`);
  return day && !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === day ? day : null;
}

/* ------------------------------------------------------------------ what a source allows and how it is read */

interface RuleRow { column_name: string; version: number; currency: string | null; unit: string | null; set_by_user_id: number | null; set_at: string }
interface RightRow { destination: Destination; allowed: number; terms_date: string | null; set_by_user_id: number; set_at: string }
interface Source {
  key: string; revision: number; columns: SourceColumn[]; rules: Map<string, RuleRow>; rights: Map<Destination, RightRow>;
  list: string | null; verdict: string | null; reviewedOn: string | null; store: StoreRight;
}

const rowsOf = async <T>(st: D1PreparedStatement): Promise<T[]> => (await st.all<T>()).results ?? [];

async function revisionNow(db: D1Database, source: string): Promise<number> {
  return Number((await db.prepare(SQL.revision).bind(source).first<{ revision: number }>())?.revision ?? 0);
}

async function loadSource(db: D1Database, key: string): Promise<Source> {
  // The revision first: what is read after it can only be newer, and the fence then refuses.
  const revision = await revisionNow(db, key);
  const [columns, rules, rights, terms] = await Promise.all([
    rowsOf<SourceColumn>(db.prepare(SQL.columns).bind(key)), rowsOf<RuleRow>(db.prepare(SQL.latestRules).bind(key)),
    rowsOf<RightRow>(db.prepare(SQL.rights).bind(key)),
    db.prepare(SQL.terms).bind(key).first<{ source_name: string | null; verdict: string | null; reviewed_on: string | null }>(),
  ]);
  if (!columns.length) throw new FieldRefusal(404, 'unknown_source', { source: key });
  const byDestination = new Map(rights.map((r) => [r.destination, r]));
  const store = byDestination.get('store');
  const verdict = terms?.verdict ?? null;
  return {
    key, revision, columns, rules: new Map(rules.map((r) => [r.column_name, r])), rights: byDestination,
    list: terms?.source_name ?? null, verdict, reviewedOn: terms?.reviewed_on ?? null,
    store: verdict === 'not allowed' ? 'terms_not_allowed' : !store ? 'not_recorded' : store.allowed ? 'allowed' : 'not_allowed',
  };
}

const versionOf = (s: Source, column: string) => Number(s.rules.get(column)?.version ?? 1);
const ruleOf = (r: RuleRow | undefined): ColumnReadingRule => (r ? { currency: r.currency, unit: r.unit as ColumnReadingRule['unit'] } : DEFAULT_RULE);
const readingRules = (s: Source, override?: { column: string; rule: ColumnReadingRule }) => {
  const m = new Map(s.columns.map((c) => [c.column_name, ruleOf(s.rules.get(c.column_name))]));
  if (override) m.set(override.column, override.rule);
  return m;
};

/** Why a destination is closed for a column class, or null when it is open. No row is closed. */
function closedBy(s: Source, destination: Destination, cls: string): string | null {
  if (cls === 'contact') return 'contact_column';
  if (s.verdict === 'not allowed') return 'terms_not_allowed';
  const right = s.rights.get(destination);
  if (!right) return 'right_not_recorded';
  if (!right.allowed) return 'right_not_allowed';
  return destination === 'display' ? serveBlocker(cls as 'fact' | 'prose', { source_name: s.list, verdict: s.verdict }) : null;
}

/** One field's four destinations: yes, no, or what it waits for (`held`, `not_reviewed`). A held field is still stored. */
function rightsFor(s: Source, column: string, state: FieldState): Record<Destination, string> {
  const cls = s.columns.find((c) => c.column_name === column)?.class ?? 'contact';
  return Object.fromEntries(DESTINATIONS.map((d) => {
    if (state === 'excluded' || closedBy(s, d, cls)) return [d, 'no'];
    return [d, state === 'accepted' || d === 'store' ? 'yes' : state];
  })) as Record<Destination, string>;
}

function parsedCells(body: string): Map<string, unknown> {
  const v = JSON.parse(body) as unknown;
  if (!Array.isArray(v)) throw new Error('stored body is not a list');
  return new Map(v as Array<[string, unknown]>);
}

/** Bound rows for `insertFields` and `rewriteHeld`, in values small enough for one parameter each. */
function fieldRows(s: Source, recordId: number, capturedAt: string | null, read: Map<string, FieldReading>, only?: ReadonlySet<string>) {
  return s.columns.filter((c) => !only || only.has(c.column_name)).map((c) => {
    const f = read.get(c.column_name)!;
    return { r: recordId, c: c.column_name, s: s.key, u: useOf(c), k: f.kind, st: f.state, why: f.reason,
      v: f.value ? JSON.stringify(f.value) : null, un: f.unit, cur: f.currency, m: f.missing, on: observedOn(capturedAt),
      rv: versionOf(s, c.column_name), d: f.dependent ? 1 : 0 };
  });
}
function writeRows(db: D1Database, sql: string, rows: unknown[], at: string): D1PreparedStatement[] {
  const out: D1PreparedStatement[] = [];
  for (let i = 0; i < rows.length; i += FIELD_LIMITS.INSERT_ROWS) {
    out.push(db.prepare(sql).bind(JSON.stringify(rows.slice(i, i + FIELD_LIMITS.INSERT_ROWS)), PARSER_VERSION, at));
  }
  return out;
}

/* ------------------------------------------------------------------ the fence */

/** Run a batch behind the fence. A stale revision, or a named record that is no longer current, writes nothing. */
async function fenced(db: D1Database, s: { key: string; revision: number }, at: string, statements: D1PreparedStatement[], current: number[] = []): Promise<number> {
  const ids = [...new Set(current)];
  try {
    await db.batch([db.prepare(SQL.fence).bind(s.key, s.revision, at, JSON.stringify(ids), ids.length), ...statements]);
  } catch (e) {
    // Only a constraint says the batch was refused. After any other failure it may have been written.
    if (!/constraint/i.test(String((e as Error)?.message))) throw new FieldRefusal(503, 'outcome_unknown', { source: s.key });
    const revision = await revisionNow(db, s.key);
    if (revision !== s.revision) throw new FieldRefusal(409, 'field_revision_stale', { source: s.key, revision });
    throw new FieldRefusal(409, 'field_superseded', { source: s.key });
  }
  return s.revision + 1;
}
/** The source, refused at once when the caller's view of it is stale. */
async function sourceAt(db: D1Database, body: Body): Promise<Source> {
  const key = sourceOf(body.source_key);
  const revision = revisionOf(body.revision);
  const s = await loadSource(db, key);
  if (s.revision !== revision) throw new FieldRefusal(409, 'field_revision_stale', { source: key, revision: s.revision });
  return s;
}

/* ------------------------------------------------------------------ a run */

async function runOf(db: D1Database, uid: unknown) {
  if (typeof uid !== 'string' || !UID.test(uid)) throw new FieldRefusal(400, 'run_required');
  const run = await db.prepare(SQL.run).bind(uid).first<{ uid: string; status: string; manifest_json: string; counts_json: string }>();
  if (!run) throw new FieldRefusal(404, 'run_not_found');
  const manifest = JSON.parse(run.manifest_json) as Manifest;
  const cells = (JSON.parse(run.counts_json) as { cells?: Record<string, Record<string, { stored: number; withheld: number; blank: number }>> }).cells ?? {};
  return { uid: run.uid, status: run.status, sources: manifest.sources, cells };
}
function sourceInRun(run: Awaited<ReturnType<typeof runOf>>, given: unknown) {
  if (given === undefined && run.sources.length === 1) return run.sources[0];
  if (given === undefined) throw new FieldRefusal(400, 'source_required', { sources: run.sources.map((s) => s.source_key) });
  const found = run.sources.find((s) => s.source_key === sourceOf(given));
  if (!found) throw new FieldRefusal(404, 'unknown_source', { source: String(given) });
  return found;
}

interface FieldRow {
  record_id: number; column_name: string; source_key: string; provider_record_id: string; kind: string; state: FieldState;
  reason_code: string | null; value_json: string | null; unit: string | null; currency: string | null; missing_reason: string | null;
  observed_on: string | null; rule_version: number; parsed_at: string; reviewed_at: string | null; reviewed_by_user_id: number | null;
  is_current: number;
}
function itemOf(s: Source, f: FieldRow, runUid: string) {
  return {
    record_id: Number(f.record_id), source_key: f.source_key, provider_record_id: f.provider_record_id, column: f.column_name,
    locator: { run_uid: runUid, record_id: Number(f.record_id), column: f.column_name },
    kind: f.kind, state: f.state, reason: f.reason_code, value: f.value_json ? JSON.parse(f.value_json) as unknown : null,
    unit: f.unit, currency: f.currency, missing_reason: f.missing_reason, observed_on: f.observed_on, parsed_at: f.parsed_at,
    reviewed_at: f.reviewed_at, reviewed_by_user_id: f.reviewed_by_user_id, rule_version: Number(f.rule_version),
    current: Number(f.is_current) === 1, rights: rightsFor(s, f.column_name, f.state),
  };
}
type Item = ReturnType<typeof itemOf>;

/**
 * The captured cells, added to items for a reader who may see them; the bodies are not read for one who may not. One
 * audit row, by ids and counts, before anything is returned.
 */
async function withRaw(env: Env, actorId: number, s: Source, items: Item[], audit: Record<string, unknown>) {
  const stored = items.filter((i) => i.kind !== 'contact');
  const allowed = await mayReadRaw(env.DB, actorId, s.key);
  const bodies = new Map<number, Map<string, unknown>>();
  if (allowed && stored.length) {
    await adminAuditStatement(env, actorId, AUDIT_ACTIONS.read, { source: s.key, ...audit, fields: stored.length }).run();
    const ids = JSON.stringify([...new Set(stored.map((i) => i.record_id))]);
    for (const b of await rowsOf<{ id: number; body_json: string }>(env.DB.prepare(SQL.bodies).bind(ids))) bodies.set(Number(b.id), parsedCells(b.body_json));
  }
  return items.map((i) => {
    if (i.kind === 'contact') return { ...i, raw_withheld: 'contact_withheld' };
    if (!allowed) return { ...i, raw_withheld: NO_SOURCE_RIGHTS };
    return { ...i, raw: bodies.get(i.record_id)?.get(i.column) ?? null };
  });
}

const FILTERS = Object.freeze({
  state: STATES as readonly string[], reason: [...HOLD_REASONS, ...EXCLUDED_REASONS] as readonly string[],
});

/** One run and source: the reconciled counts, then a page of fields. */
export async function listFields(env: Env, actorId: number, q: Record<string, string | undefined>) {
  const db = env.DB;
  for (const k of ['state', 'reason'] as const) {
    if (q[k] !== undefined && !FILTERS[k].includes(q[k]!)) throw new FieldRefusal(400, 'filter_invalid', { filter: k });
  }
  const offset = q.offset === undefined ? 0 : Number(q.offset);
  if (!Number.isSafeInteger(offset) || offset < 0) throw new FieldRefusal(400, 'filter_invalid', { filter: 'offset' });
  const run = await runOf(db, q.run);
  const m = sourceInRun(run, q.source);
  const s = await loadSource(db, m.source_key);
  if (q.column !== undefined && !s.columns.some((c) => c.column_name === q.column)) throw new FieldRefusal(400, 'filter_invalid', { filter: 'column' });

  const [tally, page] = await Promise.all([
    rowsOf<{ state: string; reason: string | null; n: number }>(db.prepare(SQL.counts).bind(run.uid, s.key)),
    rowsOf<FieldRow>(db.prepare(SQL.list).bind(run.uid, s.key, q.state ?? null, q.reason ?? null, q.column ?? null, FIELD_LIMITS.PAGE + 1, offset)),
  ]);
  const n = (state: string) => tally.filter((t) => t.state === state).reduce((sum, t) => sum + Number(t.n), 0);
  const reasons = (state: string) => Object.fromEntries(tally.filter((t) => t.state === state).map((t) => [t.reason, Number(t.n)]).sort());
  const counts = { input: Object.values(run.cells[s.key] ?? {}).reduce((sum, c) => sum + c.stored + c.withheld + c.blank, 0),
    accepted: n('accepted'), held: n('held'), excluded: n('excluded'), not_reviewed: n('not_reviewed'), not_parsed: n('not_parsed'), removed: n('removed') };
  const unaccounted = n('unaccounted');
  const accounted = counts.accepted + counts.held + counts.excluded + counts.not_reviewed + counts.not_parsed + counts.removed;
  const items = await withRaw(env, actorId, s, page.slice(0, FIELD_LIMITS.PAGE).map((f) => itemOf(s, f, run.uid)), { run: run.uid, offset });
  return {
    run: { uid: run.uid, status: run.status }, source_key: s.key, revision: s.revision, counts, unaccounted,
    reconciled: unaccounted === 0 && accounted === counts.input,
    /** The cells the run's manifest declares, and those no chunk has written yet. */
    manifest: { cells: m.expected_cells, not_written: m.expected_cells - counts.input },
    held_by_reason: reasons('held'), excluded_by_reason: reasons('excluded'),
    items, offset, next_offset: page.length > FIELD_LIMITS.PAGE ? offset + FIELD_LIMITS.PAGE : null,
  };
}

/** One field with every stored version of it, newest first. */
export async function readField(env: Env, actorId: number, body: Body) {
  const recordId = recordOf(body.record_id); const column = columnOf(body.column);
  const row = await env.DB.prepare(SQL.one).bind(recordId, column).first<FieldRow & { first_run_uid: string }>();
  if (!row) throw new FieldRefusal(404, 'unknown_field');
  const s = await loadSource(env.DB, row.source_key);
  const versions = await rowsOf<FieldRow & { first_run_uid: string }>(env.DB.prepare(SQL.versions).bind(s.key, row.provider_record_id, column, FIELD_LIMITS.VERSIONS));
  const [field] = await withRaw(env, actorId, s, [itemOf(s, row, row.first_run_uid)], { record_id: recordId, column });
  return {
    field, revision: s.revision,
    versions: versions.map((v) => {
      const { rights: _rights, ...rest } = itemOf(s, v, v.first_run_uid);
      return rest;
    }),
  };
}

/* ------------------------------------------------------------------ writes */

/** Read the next page of a run's unread records into fields. Nothing left to read writes nothing. */
export async function parseFields(env: Env, actorId: number, body: Body, now: Date) {
  const db = env.DB;
  const run = await runOf(db, body.run_uid);
  sourceInRun(run, sourceOf(body.source_key));
  const s = await sourceAt(db, body);
  const page = await rowsOf<{ id: number; captured_at: string | null; body_json: string }>(db.prepare(SQL.unparsed).bind(run.uid, s.key, FIELD_LIMITS.PARSE_RECORDS));
  if (!page.length) return { records: 0, fields: 0, remaining_records: 0, revision: s.revision };
  const rules = readingRules(s);
  const rows = page.flatMap((r) => fieldRows(s, Number(r.id), r.captured_at, readRecordFields(parsedCells(r.body_json), s.columns, rules, s.store)));
  const at = now.toISOString();
  const revision = await fenced(db, s, at, [...writeRows(db, SQL.insertFields, rows, at),
    adminAuditStatement(env, actorId, AUDIT_ACTIONS.parsed, { run: run.uid, source: s.key, records: page.length, fields: rows.length })]);
  const left = await db.prepare(SQL.unparsedCount).bind(run.uid, s.key).first<{ n: number }>();
  return { records: page.length, fields: rows.length, remaining_records: Number(left?.n ?? 0), revision };
}

/** Accept, exclude or reopen up to 100 named fields of one source, all or none. */
export async function decideFields(env: Env, actorId: number, body: Body, now: Date) {
  const db = env.DB;
  const decision = body.decision;
  if (decision !== 'accept' && decision !== 'exclude' && decision !== 'reopen') throw new FieldRefusal(400, 'decision_invalid');
  if (!Array.isArray(body.fields) || !body.fields.length) throw new FieldRefusal(400, 'fields_required');
  if (body.fields.length > FIELD_LIMITS.DECIDE_FIELDS) throw new FieldRefusal(413, 'too_many_fields', { max: FIELD_LIMITS.DECIDE_FIELDS });
  const named = body.fields.map((f) => ({ r: recordOf((f as Body | null)?.record_id), c: columnOf((f as Body | null)?.column) }));
  if (new Set(named.map((f) => `${f.r}\u001f${f.c}`)).size !== named.length) throw new FieldRefusal(400, 'duplicate_field');
  const s = await sourceAt(db, body);
  const list = JSON.stringify(named);
  const rows = (await rowsOf<{ record_id: number; column_name: string; source_key: string; state: FieldState; reason_code: string | null }>(db.prepare(SQL.named).bind(list)))
    .filter((r) => r.source_key === s.key);
  if (rows.length !== named.length) throw new FieldRefusal(404, 'unknown_field');

  const done = { accept: 'accepted', exclude: 'excluded', reopen: 'held' }[decision];
  const changing = rows.filter((r) => r.state !== done);
  for (const r of changing) {
    const names = { record_id: Number(r.record_id), column: r.column_name, reason: r.reason_code };
    const closed = r.reason_code === 'store_right_not_recorded' || r.reason_code === 'store_not_allowed' || r.reason_code === 'terms_not_allowed' || r.reason_code === 'contact_withheld';
    if (decision !== 'exclude' && closed) throw new FieldRefusal(422, 'right_not_granted', names);
    if (decision === 'accept' && r.state === 'held') throw new FieldRefusal(422, 'field_held_needs_column', names);
    if (decision === 'accept' && r.state === 'excluded') throw new FieldRefusal(422, 'field_excluded', names);
    if (decision === 'reopen' && r.state !== 'excluded') throw new FieldRefusal(422, 'field_not_excluded', names);
  }
  if (!changing.length) return { decision, changed: 0, unchanged: rows.length, revision: s.revision };
  const at = now.toISOString();
  const ids = [...new Set(changing.map((r) => Number(r.record_id)))];
  const statement = decision === 'reopen' ? db.prepare(SQL.reopen).bind(list) : db.prepare(SQL[decision]).bind(list, at, actorId);
  const revision = await fenced(db, s, at, [statement,
    adminAuditStatement(env, actorId, AUDIT_ACTIONS.decided, { source: s.key, decision, fields: changing.length, record_ids: ids })], ids);
  return { decision, changed: changing.length, unchanged: rows.length - changing.length, revision };
}

/** Read again, for one run, a page of held fields that are due. Accepted and excluded fields are never read. */
export async function recheckFields(env: Env, actorId: number, body: Body, now: Date) {
  const db = env.DB;
  const run = await runOf(db, body.run_uid);
  sourceInRun(run, sourceOf(body.source_key));
  const s = await sourceAt(db, body);
  const due = await rowsOf<{ record_id: number; column_name: string; captured_at: string | null }>(db.prepare(SQL.due).bind(run.uid, s.key, PARSER_VERSION, FIELD_LIMITS.RECHECK_FIELDS));
  if (!due.length) return { rechecked: 0, released: 0, still_held: 0, excluded: 0, remaining: 0, revision: s.revision };
  const byRecord = new Map<number, { captured_at: string | null; columns: Set<string> }>();
  for (const d of due) {
    const id = Number(d.record_id);
    if (!byRecord.has(id)) byRecord.set(id, { captured_at: d.captured_at, columns: new Set() });
    byRecord.get(id)!.columns.add(d.column_name);
  }
  const rules = readingRules(s);
  const rows = (await rowsOf<{ id: number; body_json: string }>(db.prepare(SQL.bodies).bind(JSON.stringify([...byRecord.keys()])))).flatMap((b) => {
    const r = byRecord.get(Number(b.id))!;
    return fieldRows(s, Number(b.id), r.captured_at, readRecordFields(parsedCells(b.body_json), s.columns, rules, s.store), r.columns);
  });
  const n = (state: string) => rows.filter((r) => r.st === state).length;
  const out = { rechecked: rows.length, released: n('not_reviewed'), still_held: n('held'), excluded: n('excluded') };
  const at = now.toISOString();
  const revision = await fenced(db, s, at, [...writeRows(db, SQL.rewriteHeld, rows, at),
    adminAuditStatement(env, actorId, AUDIT_ACTIONS.rechecked, { run: run.uid, source: s.key, ...out })]);
  const left = await db.prepare(SQL.dueCount).bind(run.uid, s.key, PARSER_VERSION).first<{ n: number }>();
  return { ...out, remaining: Number(left?.n ?? 0), revision };
}

/* ------------------------------------------------------------------ correcting one column */

function ruleFrom(body: Body): ColumnReadingRule {
  const v = body.rule as Body | null | undefined;
  if (!v || typeof v !== 'object' || Array.isArray(v) || Object.keys(v).some((k) => k !== 'currency' && k !== 'unit')) throw new FieldRefusal(400, 'rule_invalid');
  const currency = v.currency ?? null; const unit = v.unit ?? null;
  if (currency !== null && !currencyCode(currency)) throw new FieldRefusal(400, 'rule_invalid', { field: 'currency' });
  if (unit !== null && !(RULE_UNITS as readonly unknown[]).includes(unit)) throw new FieldRefusal(400, 'rule_invalid', { field: 'unit' });
  return { currency: currency as string | null, unit: unit as ColumnReadingRule['unit'] };
}

/** The effect of a rule on a column, computed in full and written nowhere. */
async function columnEffect(db: D1Database, s: Source, column: string, rule: ColumnReadingRule) {
  const c = s.columns.find((x) => x.column_name === column);
  if (!c) throw new FieldRefusal(404, 'unknown_column', { source: s.key, column });
  if (kindOf(c) !== 'amount') throw new FieldRefusal(422, 'column_not_money', { column });
  const was = ruleOf(s.rules.get(column));
  if (was.currency === rule.currency && was.unit === rule.unit) throw new FieldRefusal(422, 'rule_unchanged', { column });
  const fact = moneyFactOf(c);
  const columns = [column, ...(fact ? s.columns.filter((x) => x.column_name !== column && x.class !== 'contact' && moneyFactOf(x) === fact).map((x) => x.column_name) : [])];
  const rules = readingRules(s, { column, rule });
  const before = { not_reviewed: 0, accepted: 0, held: 0, excluded: 0 };
  const after = { ...before };
  const changes = { released: 0, still_held: 0, newly_held: 0, needs_review_again: 0 };
  const sample: Array<Record<string, unknown>> = [];
  const lines: string[] = [];
  for (const col of columns) {
    const excluded = Number((await db.prepare(SQL.columnExcluded).bind(s.key, col).first<{ n: number }>())?.n ?? 0);
    before.excluded += excluded; after.excluded += excluded;
    for (let from = 0; ;) {
      const page = await rowsOf<{ record_id: number; column_name: string; state: 'not_reviewed' | 'accepted' | 'held'; reason_code: string | null; rule_dependent: number }>(
        db.prepare(SQL.columnFields).bind(s.key, col, from, FIELD_LIMITS.PREVIEW_PAGE));
      if (lines.length + page.length > FIELD_LIMITS.PREVIEW_FIELDS) throw new FieldRefusal(422, 'preview_too_large', { max: FIELD_LIMITS.PREVIEW_FIELDS });
      for (let i = 0; i < page.length; i += FIELD_LIMITS.PREVIEW_BODIES) {
        const slice = page.slice(i, i + FIELD_LIMITS.PREVIEW_BODIES);
        const bodies = new Map((await rowsOf<{ id: number; body_json: string }>(db.prepare(SQL.bodies).bind(JSON.stringify(slice.map((f) => f.record_id)))))
          .map((b) => [Number(b.id), b.body_json]));
        for (const f of slice) {
          const id = Number(f.record_id);
          const read = readRecordFields(parsedCells(bodies.get(id)!), s.columns, rules, s.store).get(col)!;
          // What the apply will do to this row, then what a recheck will read. A blank has nothing to read again.
          const reread = f.state === 'held' || (read.missing === null && (columns.length > 1 || Number(f.rule_dependent) === 1));
          const to = reread ? read.state : f.state;
          before[f.state]++; after[to]++;
          if (f.state === 'held') changes[to === 'held' ? 'still_held' : 'released']++;
          else if (to === 'held') changes.newly_held++;
          else if (f.state === 'accepted' && reread) changes.needs_review_again++;
          lines.push(`${id}|${col}|${f.state}|${to}|${read.reason ?? ''}`);
          if (reread && sample.length < FIELD_LIMITS.SAMPLE) {
            sample.push({ record_id: id, column: col, from: f.state, from_reason: f.reason_code, to, to_reason: read.reason,
              value: read.value, unit: read.unit, currency: read.currency, missing_reason: read.missing });
          }
        }
      }
      if (page.length < FIELD_LIMITS.PREVIEW_PAGE) break;
      from = Number(page[page.length - 1].record_id);
    }
  }
  const version = versionOf(s, column);
  const digest = await sha256Hex(JSON.stringify([s.key, column, rule, version, s.revision, lines]));
  return { columns, version, was, before, after, changes, sample, digest };
}

/** What a correction would change, once applied and rechecked. Writes nothing and carries no captured cell. */
export async function previewColumn(env: Env, body: Body) {
  const s = await loadSource(env.DB, sourceOf(body.source_key));
  const column = columnOf(body.column); const rule = ruleFrom(body);
  const e = await columnEffect(env.DB, s, column, rule);
  return {
    writes: 'none', source_key: s.key, column, revision: s.revision, current: { version: e.version, rule: e.was }, proposed: { version: e.version + 1, rule },
    also_reads: e.columns.slice(1), before: e.before, after: e.after, changes: e.changes, sample: e.sample, preview_digest: e.digest,
  };
}

export async function applyColumn(env: Env, actorId: number, body: Body, now: Date) {
  const db = env.DB;
  const column = columnOf(body.column); const rule = ruleFrom(body);
  if (typeof body.preview_digest !== 'string' || !/^[0-9a-f]{64}$/.test(body.preview_digest)) throw new FieldRefusal(400, 'preview_digest_required');
  const s = await sourceAt(db, body);
  const e = await columnEffect(db, s, column, rule);
  if (e.digest !== body.preview_digest) throw new FieldRefusal(409, 'preview_stale', { source: s.key, column });
  const at = now.toISOString(); const version = e.version + 1; const columns = JSON.stringify(e.columns);
  const revision = await fenced(db, s, at, [
    db.prepare(SQL.insertRule).bind(s.key, column, version, rule.currency, rule.unit, actorId, at),
    db.prepare(SQL.columnDue).bind(s.key, columns),
    db.prepare(SQL.columnReset).bind(s.key, columns, e.columns.length > 1 ? 1 : 0),
    adminAuditStatement(env, actorId, AUDIT_ACTIONS.column, { source: s.key, column, version, currency: rule.currency, unit: rule.unit, ...e.changes }),
  ]);
  return { source_key: s.key, column, version, rule, recheck_needed: true, revision };
}

/* ------------------------------------------------------------------ rights, readers, restriction */

export async function readRights(env: Env, actorId: number, sourceKey: unknown) {
  const db = env.DB;
  const s = await loadSource(db, sourceOf(sourceKey));
  const [marked, readers, admins, raw, history] = await Promise.all([
    db.prepare(SQL.restriction).bind(s.key).first<{ basis: string; set_by_user_id: number | null; set_at: string }>(),
    rowsOf<{ user_id: number; name: string | null; granted_by_user_id: number; granted_at: string }>(db.prepare(SQL.readers).bind(s.key)),
    rowsOf<{ user_id: number; name: string | null }>(db.prepare(SQL.superAdmins)),
    mayReadRaw(db, actorId, s.key), rowsOf<RuleRow>(db.prepare(SQL.ruleHistory).bind(s.key)),
  ]);
  const byTerms = s.verdict === 'not allowed';
  const live = new Set(readers.map((r) => Number(r.user_id)));
  return {
    source_key: s.key, revision: s.revision,
    terms: { list_name: s.list, verdict: s.verdict, reviewed_on: s.reviewedOn },
    rights: Object.fromEntries(DESTINATIONS.map((d) => {
      const row = s.rights.get(d);
      const facts = closedBy(s, d, 'fact');
      return [d, { recorded: !!row, allowed: row ? row.allowed === 1 : false, effective: facts === null, closed_by: facts, closed_by_for_prose: closedBy(s, d, 'prose'),
        terms_date: row?.terms_date ?? null, set_by_user_id: row?.set_by_user_id ?? null, set_at: row?.set_at ?? null }];
    })),
    restricted: !!marked || byTerms, restricted_basis: marked?.basis ?? (byTerms ? 'terms' : null), restricted_at: marked?.set_at ?? null,
    you_may_read_raw: raw, readers,
    /** Super Admins the caller could grant: never the caller, never one who already holds a grant. */
    grantable: marked && !byTerms ? admins.filter((a) => Number(a.user_id) !== actorId && !live.has(Number(a.user_id))) : [],
    columns: s.columns.map((c) => ({ column: c.column_name, class: c.class, kind: kindOf(c), version: versionOf(s, c.column_name), rule: ruleOf(s.rules.get(c.column_name)),
      history: history.filter((h) => h.column_name === c.column_name).map(({ column_name: _c, ...h }) => h) })),
  };
}

/** Record one right. Turning `store` off removes every reading; turning it on holds the fields until a recheck. */
export async function setRight(env: Env, actorId: number, body: Body, now: Date) {
  const db = env.DB;
  const destination = body.destination as Destination;
  if (!DESTINATIONS.includes(destination)) throw new FieldRefusal(400, 'destination_invalid');
  if (typeof body.allowed !== 'boolean') throw new FieldRefusal(400, 'allowed_invalid');
  const date = body.allowed ? pastDay(body.terms_date, now) : null;
  const s = await sourceAt(db, body);
  if (body.allowed) {
    const blocker = s.verdict === 'not allowed' ? 'verdict_not_allowed'
      : destination === 'display' ? serveBlocker('fact', { source_name: s.list, verdict: s.verdict }) : null;
    if (blocker) throw new FieldRefusal(422, 'right_not_in_terms', { destination, reason: blocker });
  }
  const at = now.toISOString();
  const revision = await fenced(db, s, at, [
    db.prepare(SQL.setRight).bind(s.key, destination, body.allowed ? 1 : 0, date, actorId, at),
    ...(destination === 'store' ? [db.prepare(body.allowed ? SQL.storeOn : SQL.storeOff).bind(s.key)] : []),
    adminAuditStatement(env, actorId, AUDIT_ACTIONS.right, { source: s.key, destination, allowed: body.allowed, terms_date: date }),
  ]);
  return { source_key: s.key, destination, allowed: body.allowed, terms_date: date, recheck_needed: destination === 'store' && body.allowed, revision };
}

/** Grant or end one Super Admin's raw-value access to a restricted source. Nobody grants their own. */
export async function setReader(env: Env, actorId: number, body: Body, now: Date) {
  const db = env.DB;
  const action = body.action;
  if (action !== 'grant' && action !== 'revoke') throw new FieldRefusal(400, 'reader_action_invalid');
  if (!Number.isSafeInteger(body.reader_id) || (body.reader_id as number) < 1) throw new FieldRefusal(400, 'reader_required');
  const reader = body.reader_id as number;
  if (action === 'grant' && reader === actorId) throw new FieldRefusal(403, 'self_grant_refused');
  const s = await sourceAt(db, body);
  const live = (await rowsOf<{ user_id: number }>(db.prepare(SQL.readers).bind(s.key))).some((r) => Number(r.user_id) === reader);
  if (live === (action === 'grant')) return { source_key: s.key, reader_id: reader, granted: live, changed: false, revision: s.revision };
  if (action === 'grant') {
    if (s.verdict === 'not allowed') throw new FieldRefusal(422, 'right_not_in_terms', { reason: 'verdict_not_allowed' });
    if (!await db.prepare(SQL.restriction).bind(s.key).first()) throw new FieldRefusal(422, 'source_not_restricted', { source: s.key });
    if (!(await rowsOf<{ user_id: number }>(db.prepare(SQL.superAdmins))).some((a) => Number(a.user_id) === reader)) throw new FieldRefusal(422, 'reader_not_super_admin');
  }
  const at = now.toISOString();
  const revision = await fenced(db, s, at, [
    action === 'grant' ? db.prepare(SQL.grant).bind(s.key, reader, actorId, at) : db.prepare(SQL.revoke).bind(s.key, reader, actorId, at),
    adminAuditStatement(env, actorId, AUDIT_ACTIONS.reader, { source: s.key, action, target_user_id: reader }),
  ]);
  return { source_key: s.key, reader_id: reader, granted: action === 'grant', changed: true, revision };
}

/** Mark a source restricted. There is no way back here: a reader grant is the way in. */
export async function restrictSource(env: Env, actorId: number, body: Body, now: Date) {
  const db = env.DB;
  const s = await sourceAt(db, body);
  if (await db.prepare(SQL.restriction).bind(s.key).first()) return { source_key: s.key, restricted: true, changed: false, revision: s.revision };
  const at = now.toISOString();
  const revision = await fenced(db, s, at, [db.prepare(SQL.restrict).bind(s.key, actorId, at),
    adminAuditStatement(env, actorId, AUDIT_ACTIONS.restricted, { source: s.key })]);
  return { source_key: s.key, restricted: true, changed: true, revision };
}

/** The codes a client offers and explains. */
export const FIELD_VOCABULARY = Object.freeze({
  states: STATES, hold_reasons: HOLD_REASONS, excluded_reasons: EXCLUDED_REASONS, missing_reasons: ['blank_in_source', 'column_absent'],
  destinations: DESTINATIONS, units: RULE_UNITS, decisions: ['accept', 'exclude', 'reopen'], limits: FIELD_LIMITS, parser_version: PARSER_VERSION,
});
