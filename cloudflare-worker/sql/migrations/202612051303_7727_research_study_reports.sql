-- D7727 (#7727): numbered, immutable versions of a study's report.
-- A version is one header row and one row per report part, each part under
-- the size cap studyReport.ts states (STUDY_REPORT_PART_BYTES_MAX). The number
-- is assigned inside the INSERT (MAX + 1 for the project), and project plus
-- version is unique, so two takes never share a number.
-- A part keeps what the report said when it was taken, with two exceptions
-- read again at every read and export (D7727): a quote is kept as a digest of
-- the interview and its words, never the words, and is printed only while the
-- interview still consents; and the customer-evidence and entry-plan parts are
-- served only while the reader still passes the venture's read check.
-- No DELETE trigger: deleting a project (or erasing its owner) removes its
-- versions through the cascade.
CREATE TABLE IF NOT EXISTS research_study_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE CHECK (length(uid) BETWEEN 8 AND 64),
  project_id INTEGER NOT NULL REFERENCES research_projects(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version >= 1),
  part_count INTEGER NOT NULL CHECK (part_count BETWEEN 1 AND 32),
  bytes INTEGER NOT NULL CHECK (bytes >= 0),
  taken_by INTEGER NOT NULL REFERENCES users(id),
  taken_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (project_id, version)
);
CREATE INDEX IF NOT EXISTS idx_research_study_reports_project ON research_study_reports(project_id, version DESC);

CREATE TABLE IF NOT EXISTS research_study_report_parts (
  report_id INTEGER NOT NULL REFERENCES research_study_reports(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 1),
  part TEXT NOT NULL CHECK (length(part) BETWEEN 1 AND 40),
  body_json TEXT NOT NULL CHECK (json_valid(body_json) AND length(CAST(body_json AS BLOB)) <= 262144),
  PRIMARY KEY (report_id, position),
  UNIQUE (report_id, part)
);

CREATE TRIGGER IF NOT EXISTS research_study_reports_immutable BEFORE UPDATE ON research_study_reports
BEGIN SELECT RAISE(ABORT, 'study_report_immutable'); END;
CREATE TRIGGER IF NOT EXISTS research_study_report_parts_immutable BEFORE UPDATE ON research_study_report_parts
BEGIN SELECT RAISE(ABORT, 'study_report_immutable'); END;
