-- D7747 (#7747) — Research imports: per source, the reviewed list it publishes under and the record kinds it may
-- promote, and which record versions a flag pass has read. Two empty tables, named research_source_* so #7742's table-name check covers them. Public DDL, no rows.
-- `source_name` names a `research_fund_sources` row (checked by services/researchSourceRules.ts, not a foreign key,
-- so a terms row can be re-reviewed without a rebuild); NULL until a Super Admin sets it, and while it is NULL no
-- column of the source is served. `allowed_kinds_json` is a JSON array of the kinds researchSourceMapping.ts exports;
-- the default is manager and vehicle (#7740). Who set it and when; the audit row holds the rest.
CREATE TABLE IF NOT EXISTS research_source_publication (
  source_key         TEXT PRIMARY KEY NOT NULL CHECK (length(source_key) BETWEEN 1 AND 100),
  source_name        TEXT CHECK (source_name IS NULL OR length(source_name) BETWEEN 1 AND 200),
  allowed_kinds_json TEXT NOT NULL DEFAULT '["manager","vehicle"]'
                     CHECK (json_valid(allowed_kinds_json) AND json_type(allowed_kinds_json) = 'array'),
  set_by_user_id     INTEGER,
  set_at             TEXT NOT NULL
);

-- Which record versions a computed-flag pass has read, under which rule version (S07's finding 3; S08's revert case).
-- A source's current version with no row here under the current rule version has not been flagged yet, and the rules
-- read says so as `flags.stale_records`. A row is written only after the pass's flags are stored, never moves, and goes
-- with its version (ON DELETE CASCADE). Keyed by version rather than "the newest id read", so a source that states an
-- earlier version again reads that version as unchecked unless a pass has read it.
CREATE TABLE IF NOT EXISTS research_source_flag_checks (
  record_id    INTEGER NOT NULL REFERENCES research_source_records(id) ON DELETE CASCADE,
  rule_version TEXT NOT NULL CHECK (length(rule_version) BETWEEN 1 AND 100),
  checked_at   TEXT NOT NULL,
  PRIMARY KEY (record_id, rule_version)
);
