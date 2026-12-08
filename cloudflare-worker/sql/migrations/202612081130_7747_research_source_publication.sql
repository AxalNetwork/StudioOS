-- D7747 (#7747) — Research imports: per source, the reviewed list it publishes under and the record kinds it may
-- promote. One empty table, named research_source_* so #7742's table-name check covers it. Public DDL, no rows.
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
