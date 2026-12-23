-- D10622 part 1 (#10622) — Research imports: one row per staged field (record version and column) with its reading,
-- state and reason; dated column reading rules; each source's four separate rights; who may read a restricted source's
-- raw values; and a revision per source. Named research_source_* so #7742's table-name check covers them.
-- Public DDL. No raw value is copied here: the captured cell stays in research_source_records.body_json.
-- The one INSERT marks sources already publishing under a list whose review says 'not allowed' as restricted.
-- forward-fix: cloudflare-worker/sql/forward-fixes/202612231647_10622_research_source_fields.fix.sql

-- A held or excluded field carries no reading at all, and an accepted one names when it was reviewed. The row goes with
-- its record version (ON DELETE CASCADE), so a removal leaves none. value_json holds amounts in hundredths, stage terms
-- or geography terms; a text field has no value here. rule_dependent marks a reading that needed the column rule or had
-- no unit in the source. recheck_due marks a held row whose reason to be held has changed since it was last read.
CREATE TABLE IF NOT EXISTS research_source_field_rows (
  record_id           INTEGER NOT NULL REFERENCES research_source_records(id) ON DELETE CASCADE,
  column_name         TEXT NOT NULL CHECK (length(column_name) BETWEEN 1 AND 200),
  source_key          TEXT NOT NULL CHECK (length(source_key) BETWEEN 1 AND 100),
  read_as             TEXT NOT NULL,
  kind                TEXT NOT NULL CHECK (kind IN ('amount', 'stage', 'geography', 'text', 'contact')),
  state               TEXT NOT NULL CHECK (state IN ('not_reviewed', 'accepted', 'held', 'excluded')),
  reason_code         TEXT CHECK (reason_code IS NULL OR length(reason_code) BETWEEN 1 AND 40),
  value_json          TEXT CHECK (value_json IS NULL OR json_valid(value_json)),
  unit                TEXT CHECK (unit IS NULL OR unit = 'hundredths'),
  currency            TEXT CHECK (currency IS NULL OR length(currency) = 3),
  missing_reason      TEXT CHECK (missing_reason IS NULL OR missing_reason IN ('blank_in_source', 'column_absent')),
  observed_on         TEXT,
  rule_version        INTEGER NOT NULL DEFAULT 1 CHECK (rule_version >= 1),
  rule_dependent      INTEGER NOT NULL DEFAULT 0 CHECK (rule_dependent IN (0, 1)),
  parser_version      TEXT NOT NULL,
  recheck_due         INTEGER NOT NULL DEFAULT 0 CHECK (recheck_due IN (0, 1)),
  parsed_at           TEXT NOT NULL,
  reviewed_at         TEXT,
  reviewed_by_user_id INTEGER,
  PRIMARY KEY (record_id, column_name),
  CHECK ((state IN ('held', 'excluded')) = (reason_code IS NOT NULL)),
  CHECK (reason_code IS NULL OR (value_json IS NULL AND unit IS NULL AND currency IS NULL AND missing_reason IS NULL)),
  CHECK (missing_reason IS NULL OR value_json IS NULL),
  CHECK (state <> 'accepted' OR reviewed_at IS NOT NULL),
  CHECK (state <> 'not_reviewed' OR reviewed_at IS NULL)
);
CREATE INDEX IF NOT EXISTS idx_research_source_field_rows_column
  ON research_source_field_rows (source_key, column_name, state, reason_code);

-- How a money column is read when the source leaves the currency or the unit out. Version 1 is the unwritten default
-- (nothing assumed); each correction is a new row, never an edit.
CREATE TABLE IF NOT EXISTS research_source_column_rule_versions (
  source_key     TEXT NOT NULL,
  column_name    TEXT NOT NULL,
  version        INTEGER NOT NULL CHECK (version >= 2),
  currency       TEXT CHECK (currency IS NULL OR length(currency) = 3),
  unit           TEXT CHECK (unit IS NULL OR unit IN ('one', 'thousand', 'million')),
  set_by_user_id INTEGER,
  set_at         TEXT NOT NULL,
  PRIMARY KEY (source_key, column_name, version)
);
CREATE TRIGGER IF NOT EXISTS research_source_column_rule_versions_no_update
BEFORE UPDATE ON research_source_column_rule_versions
BEGIN
  SELECT RAISE(ABORT, 'research_source_column_rule_versions is append-only');
END;
CREATE TRIGGER IF NOT EXISTS research_source_column_rule_versions_no_delete
BEFORE DELETE ON research_source_column_rule_versions
BEGIN
  SELECT RAISE(ABORT, 'research_source_column_rule_versions is append-only');
END;

-- Four separate rights. No row means not allowed. The audit log keeps each earlier answer.
CREATE TABLE IF NOT EXISTS research_source_rights (
  source_key     TEXT NOT NULL CHECK (length(source_key) BETWEEN 1 AND 100),
  destination    TEXT NOT NULL CHECK (destination IN ('store', 'display', 'model_use', 'export')),
  allowed        INTEGER NOT NULL CHECK (allowed IN (0, 1)),
  terms_date     TEXT,
  set_by_user_id INTEGER NOT NULL,
  set_at         TEXT NOT NULL,
  PRIMARY KEY (source_key, destination),
  CHECK (allowed = 0 OR terms_date IS NOT NULL)
);

-- A source whose raw values need a live reader row. One way: nothing in the Worker lifts it.
CREATE TABLE IF NOT EXISTS research_source_restrictions (
  source_key     TEXT PRIMARY KEY NOT NULL CHECK (length(source_key) BETWEEN 1 AND 100),
  basis          TEXT NOT NULL CHECK (basis IN ('marked', 'terms')),
  set_by_user_id INTEGER,
  set_at         TEXT NOT NULL
);
INSERT INTO research_source_restrictions (source_key, basis, set_at)
  SELECT p.source_key, 'terms', strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM research_source_publication p
  JOIN research_fund_sources s ON s.source_name = p.source_name WHERE s.verdict = 'not allowed'
    AND NOT EXISTS (SELECT 1 FROM research_source_restrictions x WHERE x.source_key = p.source_key);

-- Raw-value access to a restricted source, one live row per reader. Never granted to oneself.
CREATE TABLE IF NOT EXISTS research_source_raw_readers (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  source_key         TEXT NOT NULL CHECK (length(source_key) BETWEEN 1 AND 100),
  user_id            INTEGER NOT NULL,
  granted_by_user_id INTEGER NOT NULL,
  granted_at         TEXT NOT NULL,
  revoked_by_user_id INTEGER,
  revoked_at         TEXT,
  CHECK (user_id <> granted_by_user_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_research_source_raw_readers_live
  ON research_source_raw_readers (source_key, user_id) WHERE revoked_at IS NULL;

-- One number per source, raised by every field, rule and right write. A write's first statement puts NULL here when the
-- revision it was read at has moved, which aborts the whole batch.
CREATE TABLE IF NOT EXISTS research_source_field_revisions (
  source_key TEXT PRIMARY KEY NOT NULL CHECK (length(source_key) BETWEEN 1 AND 100),
  revision   INTEGER NOT NULL CHECK (revision >= 1),
  changed_at TEXT NOT NULL
);

-- A list whose review becomes 'not allowed' (#7751's withdrawal, or a later review) leaves no reading behind, whoever
-- writes the verdict: every field of its sources is excluded without its value, live raw access ends, and the source
-- stays restricted.
CREATE TRIGGER IF NOT EXISTS research_source_field_rows_terms_withdrawn
AFTER UPDATE OF verdict ON research_fund_sources
WHEN NEW.verdict = 'not allowed' AND OLD.verdict <> 'not allowed'
BEGIN
  UPDATE research_source_field_rows SET state = 'excluded', reason_code = 'terms_not_allowed', value_json = NULL, unit = NULL,
      currency = NULL, missing_reason = NULL, recheck_due = 0, reviewed_at = NULL, reviewed_by_user_id = NULL
    WHERE source_key IN (SELECT source_key FROM research_source_publication WHERE source_name = NEW.source_name)
      AND kind <> 'contact' AND reason_code IS NOT 'excluded_by_reviewer';
  UPDATE research_source_raw_readers SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE revoked_at IS NULL
    AND source_key IN (SELECT source_key FROM research_source_publication WHERE source_name = NEW.source_name);
  INSERT INTO research_source_restrictions (source_key, basis, set_at)
    SELECT p.source_key, 'terms', strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM research_source_publication p
    WHERE p.source_name = NEW.source_name
      AND NOT EXISTS (SELECT 1 FROM research_source_restrictions x WHERE x.source_key = p.source_key);
  UPDATE research_source_field_revisions SET revision = revision + 1, changed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE source_key IN (SELECT source_key FROM research_source_publication WHERE source_name = NEW.source_name);
END;
