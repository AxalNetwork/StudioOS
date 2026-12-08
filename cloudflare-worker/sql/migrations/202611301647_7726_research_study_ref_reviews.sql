-- D7726 (#7726) — study completeness and needs-review. The routes are
-- `cloudflare-worker/src/routes/research_study_status.ts`; the reads are
-- `cloudflare-worker/src/services/studyStatus.ts`.
--
-- `research_study_ref_reviews`: one row per acknowledgement of a study
-- reference that needed review. A re-pin moves the reference to the version
-- its source holds now; the row keeps the earlier pin (source key and
-- version), so the earlier version stays readable through the reference's
-- resolver. `inputs_seen_json` is set only when a sizing version that is
-- still the newest is acknowledged because one of its inputs was superseded:
-- it names the superseded observations the owner saw, so they stop listing.
-- The note is the owner's own and is never copied into a receipt.
--
-- QUESTION TEXT REVISIONS. A finding linked to a question whose text changed
-- since it was linked is listed apart. A link row has no time, so the
-- question gains `text_revision` (bumped by a trigger only when its text
-- changes) and the link gains `question_text_revision` (copied from the
-- question by a trigger when the link is written). A link written before
-- this migration has NULL and is never listed: whether its question changed
-- is not known.
--
-- RELEASE WINDOW (D8532): the two triggers sit on existing tables, so the
-- rollback classifier calls this file manual. A Worker from before it never
-- reads either new column; both triggers only maintain those columns, and a
-- trigger's own writes are not counted by `changes()`, so the previous
-- Worker's `changes() > 0` guards read the same. The fix below only puts back
-- what a hand recovery might drop.
-- forward-fix: cloudflare-worker/sql/forward-fixes/202611301647_7726_research_study_ref_reviews.fix.sql
--
-- No transaction statements: D1 rejects them (scripts/check-sql-migrations.mjs).

CREATE TABLE IF NOT EXISTS research_study_ref_reviews (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  uid                TEXT NOT NULL UNIQUE CHECK (length(uid) BETWEEN 8 AND 64),
  project_id         INTEGER NOT NULL REFERENCES research_projects(id) ON DELETE CASCADE,
  ref_id             INTEGER NOT NULL REFERENCES research_study_refs(id) ON DELETE CASCADE,
  earlier_source_key TEXT NOT NULL CHECK (length(earlier_source_key) BETWEEN 1 AND 128),
  earlier_version    TEXT NOT NULL CHECK (length(earlier_version) BETWEEN 1 AND 64),
  new_source_key     TEXT NOT NULL CHECK (length(new_source_key) BETWEEN 1 AND 128),
  new_version        TEXT NOT NULL CHECK (length(new_version) BETWEEN 1 AND 64),
  inputs_seen_json   TEXT CHECK (inputs_seen_json IS NULL OR (json_valid(inputs_seen_json) AND json_type(inputs_seen_json) = 'array' AND length(inputs_seen_json) <= 4000)),
  note               TEXT NOT NULL CHECK (length(trim(note)) BETWEEN 1 AND 2000),
  reviewed_by        INTEGER NOT NULL REFERENCES users(id),
  reviewed_at        TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_research_study_ref_reviews_project
  ON research_study_ref_reviews(project_id, id);

CREATE INDEX IF NOT EXISTS idx_research_study_ref_reviews_ref
  ON research_study_ref_reviews(ref_id, id);

ALTER TABLE research_study_questions ADD COLUMN text_revision INTEGER NOT NULL DEFAULT 0;

ALTER TABLE research_study_links ADD COLUMN question_text_revision INTEGER;

CREATE TRIGGER IF NOT EXISTS research_study_questions_text_revision AFTER UPDATE OF text ON research_study_questions
WHEN NEW.text IS NOT OLD.text
BEGIN UPDATE research_study_questions SET text_revision = OLD.text_revision + 1 WHERE id = NEW.id; END;

CREATE TRIGGER IF NOT EXISTS research_study_links_question_text_revision AFTER INSERT ON research_study_links
WHEN NEW.question_id IS NOT NULL
BEGIN UPDATE research_study_links SET question_text_revision = (SELECT text_revision FROM research_study_questions WHERE id = NEW.question_id) WHERE id = NEW.id; END;
