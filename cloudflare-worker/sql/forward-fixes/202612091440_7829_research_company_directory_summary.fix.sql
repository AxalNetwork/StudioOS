-- Forward fix for 202612091440_7829_research_company_directory_summary.sql (D7829, #7829).
--
-- That migration adds the one-row table research_company_directory_summary and three triggers on
-- research_company_mapping that count every stored mapping write into its `mapping_writes`. A Worker one version back
-- never reads the table; the triggers only bump a counter it never sees, so its writes behave as before. What a manual
-- recovery can lose is the table's seed row or the triggers. Without a trigger a recompute's mapping writes no longer
-- move the marker and a stale summary could read as current. This fix puts back the seed row and the three triggers as
-- the migration wrote them. It never deletes or rewrites a row; a summary computed while a trigger was missing is
-- recomputed on the next admin recompute (POST /api/research/company-summary/recompute).
--
-- Idempotent: INSERT OR IGNORE and CREATE ... IF NOT EXISTS. The release-window rehearsal runs it on the migrated
-- database and on a clean build (D8532, step 5).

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
