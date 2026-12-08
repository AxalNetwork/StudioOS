-- D7726 (#7726): the forward fix for 202611301647_7726_research_study_ref_reviews.sql.
-- That migration adds the research_study_ref_reviews table and its two indexes, adds
-- research_study_questions.text_revision (NOT NULL, default 0) and research_study_links.question_text_revision
-- (nullable), and adds two triggers on those existing tables (the classifier's trigger rule). A Worker from before it
-- never reads the new table or columns; the triggers only maintain the two columns, and a trigger's writes are not
-- counted by changes(), so the previous Worker's guarded batches read the same. A rolled-back Worker keeps working on
-- the migrated database and recovery needs no schema change. This fix only puts back the indexes and triggers if a
-- hand recovery dropped any of them. The columns cannot be re-added idempotently and are never dropped. Idempotent
-- (IF NOT EXISTS), and it deletes no row.

CREATE INDEX IF NOT EXISTS idx_research_study_ref_reviews_project
  ON research_study_ref_reviews(project_id, id);

CREATE INDEX IF NOT EXISTS idx_research_study_ref_reviews_ref
  ON research_study_ref_reviews(ref_id, id);

CREATE TRIGGER IF NOT EXISTS research_study_questions_text_revision AFTER UPDATE OF text ON research_study_questions
WHEN NEW.text IS NOT OLD.text
BEGIN UPDATE research_study_questions SET text_revision = OLD.text_revision + 1 WHERE id = NEW.id; END;

CREATE TRIGGER IF NOT EXISTS research_study_links_question_text_revision AFTER INSERT ON research_study_links
WHEN NEW.question_id IS NOT NULL
BEGIN UPDATE research_study_links SET question_text_revision = (SELECT text_revision FROM research_study_questions WHERE id = NEW.question_id) WHERE id = NEW.id; END;
