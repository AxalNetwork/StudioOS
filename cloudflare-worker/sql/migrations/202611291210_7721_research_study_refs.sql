-- D7721 (#7721) — study references: a Research Project's pointer at a record
-- another module keeps (a shared observation, a sizing version, a market
-- figure, a comparable-price reading, a directory market), pinned to the
-- version the study relied on. The routes are
-- `cloudflare-worker/src/routes/research_study_refs.ts`; the kinds and their
-- resolvers are `cloudflare-worker/src/services/studyRefs/`.
--
-- A POINTER, NOT A COPY. `source_key` is the record's identity as its resolver
-- defines it and `pinned_version` the version relied on. What that version
-- says is read from the source on every read, through the source module's own
-- access rule. `label` is the short display name kept at add time, as
-- `research_project_subjects.name` is.
--
-- NO CHECK LISTS THE KINDS. The Worker's registry decides which kinds exist,
-- so a later resolver adds its kind with no migration (#7722, #7724).
--
-- `pinned_summary` is written only by a resolver, only for a kind whose
-- source keeps no history of its own, from the fields that resolver declares.
-- None of the kinds D7721 builds writes one; the client never sends one.
--
-- THE VENTURE CARRIES NO FOREIGN KEY. `venture_project_id` is read from the
-- record at add time, never from the request. A cascade would delete the
-- study's reference with the venture and a plain REFERENCES (no action) would
-- block the venture's purge; a bare id leaves the reference in place to read
-- as gone.
--
-- REMOVED, NEVER DELETED: `removed_at` marks it; the row stays, so a question
-- link that named it still names it.
--
-- RELEASE WINDOW (D8532): the link CHECK names existing columns, so the rollback
-- classifier calls this file manual. A Worker from before it writes only
-- target_kind 'finding' with no ref_id, which the CHECK accepts; the fix below
-- only puts back what a hand recovery might drop.
-- forward-fix: cloudflare-worker/sql/forward-fixes/202611291210_7721_research_study_refs.fix.sql
--
-- No transaction statements: D1 rejects them (scripts/check-sql-migrations.mjs).

CREATE TABLE IF NOT EXISTS research_study_refs (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  uid                TEXT NOT NULL UNIQUE CHECK (length(uid) BETWEEN 8 AND 64),
  project_id         INTEGER NOT NULL REFERENCES research_projects(id) ON DELETE CASCADE,
  owner_user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  segment_id         INTEGER REFERENCES research_study_segments(id) ON DELETE SET NULL,
  topic              TEXT NOT NULL CHECK (topic IN ('customer_definition','demand','size','competition','pricing','channels','risks')),
  kind               TEXT NOT NULL CHECK (length(kind) BETWEEN 1 AND 40),
  source_key         TEXT NOT NULL CHECK (length(source_key) BETWEEN 1 AND 128),
  venture_project_id INTEGER,
  pinned_version     TEXT NOT NULL CHECK (length(pinned_version) BETWEEN 1 AND 64),
  label              TEXT NOT NULL CHECK (length(trim(label)) BETWEEN 1 AND 200),
  pinned_summary     TEXT CHECK (pinned_summary IS NULL OR (json_valid(pinned_summary) AND json_type(pinned_summary) = 'object' AND length(pinned_summary) <= 2000)),
  note               TEXT CHECK (note IS NULL OR length(trim(note)) BETWEEN 1 AND 2000),
  quality_rationale  TEXT CHECK (quality_rationale IS NULL OR length(trim(quality_rationale)) BETWEEN 1 AND 2000),
  added_by           INTEGER NOT NULL REFERENCES users(id),
  added_at           TEXT NOT NULL DEFAULT (datetime('now')),
  removed_at         TEXT
);

CREATE INDEX IF NOT EXISTS idx_research_study_refs_project
  ON research_study_refs(project_id, removed_at, id);

CREATE INDEX IF NOT EXISTS idx_research_study_refs_segment
  ON research_study_refs(segment_id) WHERE segment_id IS NOT NULL;

-- At most 500 live references per project, inside the write so two requests
-- cannot pass it together.
CREATE TRIGGER IF NOT EXISTS research_study_refs_limit BEFORE INSERT ON research_study_refs
WHEN (SELECT count(*) FROM research_study_refs WHERE project_id = NEW.project_id AND removed_at IS NULL) >= 500
BEGIN SELECT RAISE(ABORT, 'study_ref_limit'); END;

-- #7720's link table names a finding; a link may now name one of the same
-- project's references instead. A link names exactly one target: a reference
-- link has `ref_id` and no finding columns; every other link has no `ref_id`.
-- The reference row is never deleted (only removed), so the link keeps it.
ALTER TABLE research_study_links ADD COLUMN ref_id INTEGER REFERENCES research_study_refs(id) ON DELETE CASCADE
  CHECK (CASE WHEN target_kind = 'reference' THEN ref_id IS NOT NULL AND finding_id IS NULL AND finding_uid IS NULL ELSE ref_id IS NULL END);

CREATE INDEX IF NOT EXISTS idx_research_study_links_ref ON research_study_links(ref_id) WHERE ref_id IS NOT NULL;
