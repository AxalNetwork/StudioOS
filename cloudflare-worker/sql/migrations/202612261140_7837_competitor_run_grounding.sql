-- D7837 part 2 (#7837): a competitor's class with the evidence it rests on, and a lead for a company that has none.
--
-- competitor_candidates.classification_json  who set the class ('evidence' or 'member'), each reason with the
--                                            competitor_sources ids it cites, and each criterion as supported (with
--                                            ids) or unknown. NULL is a row stored before this change, or added by hand.
-- competitor_sources.content_hash            the fingerprint of the page text as last read, so a read can say when a
--                                            page a class rests on has changed. NULL is not known.
--
-- competitor_leads is rebuilt, because SQLite cannot widen a CHECK: it gains the state 'unclassified' and the need
-- 'class' (its site was read and no class was reached), and its category may be NULL. Every row is kept. No table
-- refers to it.
ALTER TABLE competitor_candidates ADD COLUMN classification_json TEXT;
ALTER TABLE competitor_sources ADD COLUMN content_hash TEXT;

CREATE TABLE competitor_leads_7837 (
  id TEXT PRIMARY KEY,
  analysis_id TEXT NOT NULL REFERENCES competitor_analyses(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('unresolved','nothing_read','unclassified')),
  directory_uid TEXT,
  directory_resolution TEXT,
  needs TEXT NOT NULL CHECK (needs IN ('record_or_site','one_record','site','readable_page','run_again','class')),
  suggested_domain TEXT,
  category TEXT,
  origin TEXT NOT NULL DEFAULT 'discovered',
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
INSERT INTO competitor_leads_7837 (id, analysis_id, name, state, directory_uid, directory_resolution, needs, suggested_domain, category, origin, position, created_at)
  SELECT id, analysis_id, name, state, directory_uid, directory_resolution, needs, suggested_domain, category, origin, position, created_at FROM competitor_leads;
DROP TABLE competitor_leads;
ALTER TABLE competitor_leads_7837 RENAME TO competitor_leads;
CREATE INDEX IF NOT EXISTS idx_competitor_leads_analysis ON competitor_leads (analysis_id, position);
