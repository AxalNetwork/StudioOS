-- D7829 (#7829): the company directory's stored summary, one row, and what it was computed from.
-- `body` is the summary as JSON (services/researchCompanySummary.ts writes and reads it); NULL until the first compute.
-- A read compares three markers, each one keyed read, with the ones stored beside `body`; any difference is stale:
--   review_marker     MAX(id) of research_company_review_history (every review placed or changed appends a row);
--   mapping_marker    '<revision>:<mapping_writes>': research_company_mapping_revision.revision (an override moves it)
--                     and `mapping_writes` below, which the triggers move on every stored mapping row a recompute
--                     inserts, changes or deletes (a recompute writes rows and leaves the revision as it was);
--   migration_marker  MAX(rowid) of schema_migrations (each applied migration adds a ledger row).
-- `computing_since` is the recompute lease: a stale summary is recomputed by the one read that takes it.
-- forward-fix: cloudflare-worker/sql/forward-fixes/202612091440_7829_research_company_directory_summary.fix.sql
CREATE TABLE IF NOT EXISTS research_company_directory_summary (
 id INTEGER PRIMARY KEY CHECK(id = 1),
 body TEXT CHECK(body IS NULL OR json_valid(body)),
 review_marker INTEGER,
 mapping_marker TEXT,
 migration_marker INTEGER,
 mapping_writes INTEGER NOT NULL DEFAULT 0 CHECK(mapping_writes >= 0),
 computed_at TEXT CHECK(computed_at IS NULL OR datetime(computed_at) IS NOT NULL),
 computing_since TEXT CHECK(computing_since IS NULL OR datetime(computing_since) IS NOT NULL)
);
INSERT OR IGNORE INTO research_company_directory_summary (id) VALUES (1);
CREATE TRIGGER IF NOT EXISTS research_company_mapping_summary_insert AFTER INSERT ON research_company_mapping BEGIN
 UPDATE research_company_directory_summary SET mapping_writes = mapping_writes + 1 WHERE id = 1;
END;
CREATE TRIGGER IF NOT EXISTS research_company_mapping_summary_update AFTER UPDATE ON research_company_mapping BEGIN
 UPDATE research_company_directory_summary SET mapping_writes = mapping_writes + 1 WHERE id = 1;
END;
CREATE TRIGGER IF NOT EXISTS research_company_mapping_summary_delete AFTER DELETE ON research_company_mapping BEGIN
 UPDATE research_company_directory_summary SET mapping_writes = mapping_writes + 1 WHERE id = 1;
END;
-- The migration runner's own ledger (scripts/lib/migrationPlan.mjs LEDGER_DDL), declared here because the summary's
-- migration marker reads it. Where the runner has made it (every deployed database) this is a no-op.
CREATE TABLE IF NOT EXISTS schema_migrations (
  filename   TEXT PRIMARY KEY,
  checksum   TEXT NOT NULL,
  applied_at TEXT NOT NULL DEFAULT (datetime('now'))
);
