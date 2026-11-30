-- D7930 (#7930): the scheduled refresh's plans. One row is one bounded importer request (an importer and its
-- validated parameters) that an HQ Super Admin asked the existing Worker tick to repeat at its source's pace. The
-- table lands empty: nothing refreshes until an operator registers a plan, and a plan of a disabled source never
-- runs (the shared writer refuses it too). The row also carries what operators read about the refresh: its last
-- outcome, the classed failure, the consecutive failures and when the last complete pass finished, so a failed or
-- stale plan is visible without a provider body being stored. Observations, run receipts and source rows are
-- untouched; a failed refresh writes no observation, so the last good value stays.
CREATE TABLE IF NOT EXISTS research_market_refresh_plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_id TEXT NOT NULL REFERENCES research_market_sources(id),
  importer TEXT NOT NULL,
  params_json TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  reason TEXT NOT NULL,
  created_by INTEGER,
  created_at TEXT NOT NULL,
  stopped_by INTEGER,
  stopped_at TEXT,
  due_at TEXT NOT NULL,
  lease_expires_at TEXT,
  cursor TEXT,
  last_run_id INTEGER,
  last_attempt_at TEXT,
  last_outcome TEXT CHECK (last_outcome IS NULL OR last_outcome IN ('succeeded','partial','failed','refused')),
  last_error TEXT,
  last_complete_at TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  UNIQUE(importer, params_json)
);
CREATE INDEX IF NOT EXISTS idx_market_refresh_plans_due
  ON research_market_refresh_plans(active, due_at);
CREATE INDEX IF NOT EXISTS idx_market_refresh_plans_source
  ON research_market_refresh_plans(source_id, id);
