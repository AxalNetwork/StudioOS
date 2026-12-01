-- D9602 part 2a (#9602) — a run keeps the project it was admitted about.
-- forward-fix: cloudflare-worker/sql/forward-fixes/202612010140_9602_run_context_project.fix.sql
--
--   agent_task_runs.context_project_id   the project a company task was about
--                                        when this run was admitted. NULL for a
--                                        project task and for a company task
--                                        about no project.
--   agent_task_runs_context_project      stamps it on insert, from the task, so
--                                        every path that admits a run records
--                                        it and no Worker statement changes.
--
-- Who may see a run is decided by the run's own project, not by the task's
-- project as it stands later: a task can be pointed elsewhere or lose its
-- project (a person clears it, the project leaves the company), and what the
-- run read does not change with it.
--
-- No foreign key: the column is a record of what the run read, and must not
-- hold a project row in place.
--
-- Order of deploy does not matter: a Worker from before this file inserts runs
-- as it always did and the trigger stamps them. The column is added once; the
-- trigger and the backfill can be re-run.

ALTER TABLE agent_task_runs ADD COLUMN context_project_id INTEGER;

CREATE TRIGGER IF NOT EXISTS agent_task_runs_context_project
AFTER INSERT ON agent_task_runs
WHEN NEW.context_project_id IS NULL
BEGIN
  UPDATE agent_task_runs
     SET context_project_id = (SELECT t.context_project_id FROM scope_tasks t WHERE t.id = NEW.task_id)
   WHERE id = NEW.id;
END;

-- Runs admitted before this file: the task's project as it stands is the best record there is.
UPDATE agent_task_runs
   SET context_project_id = (SELECT t.context_project_id FROM scope_tasks t WHERE t.id = agent_task_runs.task_id)
 WHERE context_project_id IS NULL;
