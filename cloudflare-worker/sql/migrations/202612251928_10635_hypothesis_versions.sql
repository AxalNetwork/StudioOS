-- D10635 part 2 (#10635): what a hypothesis said each time it was saved, and whether a result had already arrived.
ALTER TABLE hypotheses ADD COLUMN target_segment_id INTEGER REFERENCES customer_segments(id) ON DELETE SET NULL;
ALTER TABLE hypotheses ADD COLUMN window_start TEXT;
-- Stays 1 once an experiment of this hypothesis has had a result, so clearing the result does not reopen the hypothesis.
ALTER TABLE hypotheses ADD COLUMN has_had_result INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS hypothesis_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    hypothesis_id INTEGER NOT NULL REFERENCES hypotheses(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    claim TEXT NOT NULL,
    target_segment_id INTEGER REFERENCES customer_segments(id) ON DELETE SET NULL,
    -- The segment's name when this version was saved: a later rename does not change it.
    target_segment_name TEXT,
    success_bar TEXT,
    disproof TEXT,
    owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    window_start TEXT,
    deadline TEXT,
    -- All three are NULL (Not recorded) for text saved without a version.
    saved_at TEXT,
    saved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    after_results INTEGER CHECK (after_results IN (0, 1)),
    UNIQUE (hypothesis_id, version)
);

-- A version's words never change. Its people and segment links may be cleared when they are deleted.
CREATE TRIGGER IF NOT EXISTS trg_hypothesis_versions_fixed
BEFORE UPDATE OF hypothesis_id, version, claim, target_segment_name, success_bar, disproof, window_start, deadline, saved_at, after_results
ON hypothesis_versions
BEGIN
    SELECT RAISE(ABORT, 'hypothesis_versions: a saved version cannot be changed');
END;
