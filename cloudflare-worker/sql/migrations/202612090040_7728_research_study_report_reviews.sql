-- D7728 (#7728): the study owner names a venture teammate on ONE frozen report version, and the teammate records a
-- verdict on it. This is the first sharing of any research store (an amendment to D5157, recorded in D7728.md), and
-- it is limited to one version: a share never reaches the live project, its documents, its Ask sessions, another
-- version or either file.
--
-- SHARES follow #6862's decision shares (202611161140_6862_decision_shares.sql): one row per grant. A row is never
-- edited except to stamp its revocation once; naming the same person again after a removal writes a new row, so who
-- could read which version, and when, is kept. At most one live (unrevoked) share per version and reviewer.
--
-- REVIEWS are append-only: a verdict is never changed. A reviewer who changes their mind records a new verdict, and
-- the history keeps both. A verdict belongs to the share it was recorded under, and so to that one version.
--
-- No DELETE trigger on either table: deleting a research project (or erasing a person) removes its shares and
-- verdicts through the cascade, as D7727's versions are removed.
--
-- The read rules live in routes/research_study_reviews.ts, the only file that reads or writes these tables.
CREATE TABLE IF NOT EXISTS research_study_report_shares (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE CHECK (length(uid) BETWEEN 8 AND 64),
  project_id INTEGER NOT NULL REFERENCES research_projects(id) ON DELETE CASCADE,
  report_id INTEGER NOT NULL REFERENCES research_study_reports(id) ON DELETE CASCADE,
  reviewer_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  granted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  granted_at TEXT NOT NULL DEFAULT (datetime('now')),
  revoked_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  revoked_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_research_study_report_shares_live
  ON research_study_report_shares(report_id, reviewer_user_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_research_study_report_shares_reviewer
  ON research_study_report_shares(reviewer_user_id, report_id);
CREATE INDEX IF NOT EXISTS idx_research_study_report_shares_project
  ON research_study_report_shares(project_id, report_id);

-- The only change a share may take is its one revocation; the ON DELETE SET NULL of a departed person's id is allowed.
CREATE TRIGGER IF NOT EXISTS research_study_report_shares_revoke_only BEFORE UPDATE ON research_study_report_shares
WHEN OLD.revoked_at IS NOT NULL AND NEW.revoked_at IS NOT OLD.revoked_at
  OR NEW.uid IS NOT OLD.uid OR NEW.project_id IS NOT OLD.project_id OR NEW.report_id IS NOT OLD.report_id
  OR NEW.reviewer_user_id IS NOT OLD.reviewer_user_id OR NEW.granted_at IS NOT OLD.granted_at
  OR (NEW.granted_by IS NOT OLD.granted_by AND NEW.granted_by IS NOT NULL)
  OR (OLD.revoked_at IS NULL AND NEW.revoked_at IS NULL AND NEW.revoked_by IS NOT NULL)
  OR (OLD.revoked_at IS NOT NULL AND NEW.revoked_by IS NOT OLD.revoked_by AND NEW.revoked_by IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'study_report_share_immutable'); END;

CREATE TABLE IF NOT EXISTS research_study_report_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE CHECK (length(uid) BETWEEN 8 AND 64),
  share_id INTEGER NOT NULL REFERENCES research_study_report_shares(id) ON DELETE CASCADE,
  report_id INTEGER NOT NULL REFERENCES research_study_reports(id) ON DELETE CASCADE,
  reviewer_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  verdict TEXT NOT NULL CHECK (verdict IN ('approved', 'changes_requested')),
  note TEXT CHECK (note IS NULL OR length(note) BETWEEN 1 AND 2000),
  recorded_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_research_study_report_reviews_report
  ON research_study_report_reviews(report_id, id);
CREATE INDEX IF NOT EXISTS idx_research_study_report_reviews_share
  ON research_study_report_reviews(share_id, id);

CREATE TRIGGER IF NOT EXISTS research_study_report_reviews_append_only BEFORE UPDATE ON research_study_report_reviews
BEGIN SELECT RAISE(ABORT, 'study_report_review_append_only'); END;
