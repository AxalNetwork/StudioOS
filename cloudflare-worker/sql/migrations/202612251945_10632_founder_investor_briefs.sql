-- D10632 part 2 (#10632): the investor brief a founder writes for one venture:
-- first cheque, stage, geography, sector, lead or follow, and exclusions
-- (board TRR-01). It is what the founder is looking for. What a fund says it
-- does stays in research_fund_observations (D7743), which nothing here writes.
--
-- Append only: an edit is the next version. The number is taken inside the
-- INSERT and UNIQUE refuses a second taker.
CREATE TABLE IF NOT EXISTS founder_investor_briefs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version >= 1),
  -- { cheque, stage, invests_in, focus, role, exclusions }; null or [] is not recorded.
  body_json TEXT NOT NULL CHECK (json_valid(body_json)),
  saved_by INTEGER NOT NULL REFERENCES users(id),
  saved_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (project_id, version)
);
CREATE TRIGGER IF NOT EXISTS trg_founder_investor_brief_immutable BEFORE UPDATE ON founder_investor_briefs
BEGIN SELECT RAISE(ABORT, 'founder_investor_brief_immutable'); END;
