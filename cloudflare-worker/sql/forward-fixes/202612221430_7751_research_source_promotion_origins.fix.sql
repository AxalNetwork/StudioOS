-- Forward fix for 202612221430_7751_research_source_promotion_origins.sql (D7751, #7751).
--
-- That migration adds two new, empty tables and two append-only triggers on the events table. The previous Worker
-- names neither table, so a Worker rollback needs nothing. What a manual recovery can lose is the trail's guards; this
-- puts them back as the migration wrote them. Never weaken them, and never delete an event row.
--
-- Idempotent: every statement is IF NOT EXISTS.

CREATE TRIGGER IF NOT EXISTS research_source_promotion_events_no_update
BEFORE UPDATE ON research_source_promotion_events
BEGIN
  SELECT RAISE(ABORT, 'research_source_promotion_events is append-only');
END;

CREATE TRIGGER IF NOT EXISTS research_source_promotion_events_no_delete
BEFORE DELETE ON research_source_promotion_events
BEGIN
  SELECT RAISE(ABORT, 'research_source_promotion_events is append-only');
END;
