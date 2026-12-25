-- D10636 part 2 (#10636): a project milestone (task_milestones, 763) names its
-- owner, outcome metric and acceptance condition, and keeps its history. The
-- deadline is 763's due_on.
--
-- owner_user_id, outcome_metric and acceptance_condition are null on every
--   existing milestone: nobody recorded them. `revision` starts at 1 and goes
--   up by one with each change.
-- task_milestone_revisions: one row per change, holding the whole milestone as
--   it stood after it, who changed it and when. `found` is the one row that is
--   not a change: a milestone older than this table, as it stood just before
--   its first recorded change, so it has no actor. `deleted` holds the last
--   values.
-- The rows name the milestone by uid with no foreign key, because they outlive
--   it. They go when the venture itself is deleted. No row is rewritten.
ALTER TABLE task_milestones ADD COLUMN owner_user_id INTEGER REFERENCES users(id);
ALTER TABLE task_milestones ADD COLUMN outcome_metric TEXT CHECK (outcome_metric IS NULL OR length(trim(outcome_metric)) BETWEEN 1 AND 300);
ALTER TABLE task_milestones ADD COLUMN acceptance_condition TEXT CHECK (acceptance_condition IS NULL OR length(trim(acceptance_condition)) BETWEEN 1 AND 2000);
ALTER TABLE task_milestones ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1);

CREATE TABLE IF NOT EXISTS task_milestone_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  milestone_uid TEXT NOT NULL,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  kind TEXT NOT NULL CHECK (kind IN ('found','created','changed','deleted')),
  title TEXT NOT NULL,
  description TEXT,
  due_on TEXT,
  owner_user_id INTEGER REFERENCES users(id),
  outcome_metric TEXT,
  acceptance_condition TEXT,
  state TEXT NOT NULL CHECK (state IN ('open','closed')),
  closed_at TEXT,
  actor_user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (milestone_uid, revision),
  CHECK ((kind = 'found') = (actor_user_id IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_task_milestone_revisions_project ON task_milestone_revisions(project_id);
CREATE TRIGGER IF NOT EXISTS task_milestone_revisions_append_only BEFORE UPDATE ON task_milestone_revisions
BEGIN SELECT RAISE(ABORT, 'task_milestone_revisions: append only'); END;
