-- Forward fix for 202612010140_9602_run_context_project.sql (D9602 part 2a, #9602).
--
-- That migration adds `agent_task_runs.context_project_id`, a trigger that stamps it from the task when a run is
-- inserted, and a backfill of the runs already there. A Worker one version back needs nothing: it never names the
-- column, its run inserts are unchanged, and the trigger keeps stamping the runs it writes, so they stay readable by
-- the D9602 Worker when it returns. What a hand recovery can lose is the trigger. This fix puts it back exactly as
-- the migration wrote it.
--
-- It does not re-run the backfill: a run with no project may have been admitted about none, and stamping it with
-- its task's project as it stands now would record a project the run never read. It never deletes or moves a row.
--
-- Idempotent (IF NOT EXISTS). The release-window rehearsal runs it on the migrated database and on a clean build
-- (D8532, step 5).

CREATE TRIGGER IF NOT EXISTS agent_task_runs_context_project
AFTER INSERT ON agent_task_runs
WHEN NEW.context_project_id IS NULL
BEGIN
  UPDATE agent_task_runs
     SET context_project_id = (SELECT t.context_project_id FROM scope_tasks t WHERE t.id = NEW.task_id)
   WHERE id = NEW.id;
END;
