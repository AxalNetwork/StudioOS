-- D7721 (#7721): the forward fix for 202611291210_7721_research_study_refs.sql.
-- That migration adds the research_study_refs table, its two indexes and its live-limit trigger, and adds
-- research_study_links.ref_id, whose CHECK names target_kind and the finding columns (the classifier's
-- cross-column-check). A Worker from before it never writes ref_id and only ever writes target_kind 'finding', and for
-- that row the CHECK reduces to `ref_id IS NULL`, which holds; it never reads the new table. So a rolled-back Worker
-- keeps working on the migrated database and recovery needs no schema change. This fix only puts back the new
-- table's indexes, its trigger and the link index if a hand recovery dropped any of them. The column itself cannot be
-- re-added idempotently and is never dropped. Idempotent (IF NOT EXISTS), and it deletes no row.

CREATE INDEX IF NOT EXISTS idx_research_study_refs_project
  ON research_study_refs(project_id, removed_at, id);

CREATE INDEX IF NOT EXISTS idx_research_study_refs_segment
  ON research_study_refs(segment_id) WHERE segment_id IS NOT NULL;

CREATE TRIGGER IF NOT EXISTS research_study_refs_limit BEFORE INSERT ON research_study_refs
WHEN (SELECT count(*) FROM research_study_refs WHERE project_id = NEW.project_id AND removed_at IS NULL) >= 500
BEGIN SELECT RAISE(ABORT, 'study_ref_limit'); END;

CREATE INDEX IF NOT EXISTS idx_research_study_links_ref ON research_study_links(ref_id) WHERE ref_id IS NOT NULL;
