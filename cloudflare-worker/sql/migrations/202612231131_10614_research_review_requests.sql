-- D10614 part 4 (#10614): a member's request that a reviewer look at one changed, withdrawn or unversioned source of an
-- Ask answer.
--
-- One row per request. It names the answer and the citation, and keeps the source reference and versions as they were
-- when the member asked, so the request still reads the same after the source moves again. It holds the member's own
-- note and never the source's title, its passage or the question. `dependent` and `independent` count the answer's
-- conclusions; NULL when the source has no version to compare, never 0.
--
-- One open request per citation (the partial unique index), so sending twice adds nothing. A reviewed one is kept, and
-- the member may ask again.
--
-- Grep first (D689 D-t): no `research_review_requests` table exists in schema_baseline.sql or any migration.
-- Additive and idempotent. No rows.

CREATE TABLE IF NOT EXISTS research_review_requests (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  uid                  TEXT NOT NULL UNIQUE,
  requested_by_user_id INTEGER NOT NULL REFERENCES users(id),
  answer_id            INTEGER NOT NULL REFERENCES research_ask_answers(id) ON DELETE CASCADE,
  citation_n           INTEGER NOT NULL CHECK (citation_n >= 1),
  document_uid         TEXT,
  subject              TEXT NOT NULL CHECK (subject IN ('correction', 'withdrawal', 'no_version')),
  withheld_reason      TEXT,
  cited_version        INTEGER,
  current_version      INTEGER,
  dependent            INTEGER,
  independent          INTEGER,
  note                 TEXT CHECK (note IS NULL OR length(note) <= 1000),
  created_at           TEXT NOT NULL DEFAULT (datetime('now')),
  reviewed_at          TEXT,
  reviewed_by_user_id  INTEGER REFERENCES users(id),
  CHECK ((reviewed_at IS NULL) = (reviewed_by_user_id IS NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_research_review_requests_open
  ON research_review_requests(answer_id, citation_n) WHERE reviewed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_research_review_requests_member
  ON research_review_requests(requested_by_user_id, answer_id);
