-- D9029 (#9029): the forward fix for 202611291230_9029_research_company_facts_first.sql. That migration only inserts
-- reviewed rows into #7828's research_company_facts (ON CONFLICT DO NOTHING) and marks a replaced fact outdated; it
-- changes no schema. A Worker from before it already reads that table (#7828) and serves the rows as ordinary facts,
-- so a rolled-back Worker needs nothing. The migration's idempotence and the facts' never-edited rule rest on the
-- index and trigger below: if a hand recovery dropped one, this puts it back, so a replay still adds nothing and no
-- fact is edited in place. (The UNIQUE (company_uid, fact_key) the inserts rely on is part of the table itself.)
-- Idempotent (IF NOT EXISTS), and it deletes no row.
CREATE INDEX IF NOT EXISTS idx_research_company_facts_company
  ON research_company_facts(company_uid, attribute);

CREATE TRIGGER IF NOT EXISTS research_company_facts_kept
BEFORE UPDATE ON research_company_facts
WHEN NOT (
  NEW.id IS OLD.id AND NEW.company_uid IS OLD.company_uid AND NEW.fact_key IS OLD.fact_key
  AND NEW.attribute IS OLD.attribute AND NEW.value IS OLD.value AND NEW.statement_type IS OLD.statement_type
  AND NEW.source_url IS OLD.source_url AND NEW.publisher IS OLD.publisher AND NEW.passage IS OLD.passage
  AND NEW.source_field IS OLD.source_field AND NEW.market_country IS OLD.market_country
  AND NEW.published_at IS OLD.published_at AND NEW.retrieved_at IS OLD.retrieved_at
  AND NEW.reviewed_at IS OLD.reviewed_at AND NEW.reviewed_by IS OLD.reviewed_by
  AND NEW.conflicts_with_key IS OLD.conflicts_with_key AND NEW.replaces_key IS OLD.replaces_key
  AND NEW.manifest_name IS OLD.manifest_name
  AND (NEW.state IS OLD.state OR NEW.state = 'outdated')
  AND (NEW.replaced_by_key IS OLD.replaced_by_key OR OLD.replaced_by_key IS NULL)
)
BEGIN
  SELECT RAISE(ABORT, 'research_company_facts: value, passage and source are never edited; a correction is a new fact');
END;
