-- Forward fix for 202612231647_10622_research_source_fields.sql (D10622 part 1, #10622).
--
-- That migration adds six new tables, two append-only triggers on the column rule versions and one trigger on
-- research_fund_sources that clears a withdrawn list's readings. The previous Worker names none of the tables and
-- writes nothing the triggers refuse, so a Worker rollback needs nothing. What a manual recovery can lose is the
-- triggers; this puts them back as the migration wrote them. Never weaken them.
--
-- Idempotent: every statement is IF NOT EXISTS.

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
