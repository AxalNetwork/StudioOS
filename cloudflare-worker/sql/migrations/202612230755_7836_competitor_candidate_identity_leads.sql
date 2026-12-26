-- D7836 (#7836): what a competitor candidate is stored as, and the names a run could not resolve.
--
-- competitor_candidates gains three nullable columns. All three NULL is a row stored before this change: its
-- directory link is still worked out on each read (D593) and its site's origin is not recorded.
--   directory_uid         research_company_directory.uid. No foreign key: a record that leaves the directory leaves the
--                         uid behind, and the read says "no longer available" from it.
--   directory_resolution  how that uid was resolved, or 'unresolved' for a row that was checked and matched no record
--                         or more than one.
--   site_origin           where domain and url came from: the resolved record's website, a reviewed domain of that
--                         record, or the member who typed it.
--
-- competitor_leads holds a name a run returned that is not a competitor: no record or more than one matched it, or one
-- did and nothing of its site could be read. It holds no finding, summary or score. The site a model suggested is kept
-- as a suggestion and is never fetched. A lead that becomes a candidate keeps its id.
ALTER TABLE competitor_candidates ADD COLUMN directory_uid TEXT;
ALTER TABLE competitor_candidates ADD COLUMN directory_resolution TEXT;
ALTER TABLE competitor_candidates ADD COLUMN site_origin TEXT;

CREATE TABLE IF NOT EXISTS competitor_leads (
  id TEXT PRIMARY KEY,
  analysis_id TEXT NOT NULL REFERENCES competitor_analyses(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('unresolved','nothing_read')),
  directory_uid TEXT,
  directory_resolution TEXT,
  needs TEXT NOT NULL CHECK (needs IN ('record_or_site','one_record','site','readable_page','run_again')),
  suggested_domain TEXT,
  category TEXT NOT NULL DEFAULT 'direct',
  origin TEXT NOT NULL DEFAULT 'discovered',
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_competitor_leads_analysis ON competitor_leads (analysis_id, position);
