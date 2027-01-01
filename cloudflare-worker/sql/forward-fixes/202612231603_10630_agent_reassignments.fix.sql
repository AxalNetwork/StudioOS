-- D10630 part 2 (#10630): the forward fix for 202612231603_10630_agent_reassignments.sql.
--
-- That migration adds `team_agents.assignment_revision` with a default, a trigger that raises it, and a table of its
-- own. A Worker one version back names none of them, and the trigger only raises a number that Worker never reads, so a
-- rolled-back Worker keeps working on the migrated database. What a manual recovery can lose is the trigger, and with
-- it the rule that a request is accepted only against the revision it was made for, or the index that holds one open
-- request per agent. This fix puts them back as the migration wrote them.
--
-- Idempotent (IF NOT EXISTS), and it deletes, moves or rewrites no row. If an agent came to hold two open requests while
-- the index was missing, the CREATE fails and changes nothing. The release-window rehearsal runs it on the migrated
-- database and on a clean build (D8532, step 5).

CREATE TRIGGER IF NOT EXISTS team_agents_assignment_revision
AFTER UPDATE OF sponsor_user_id, status ON team_agents
WHEN NEW.sponsor_user_id IS NOT OLD.sponsor_user_id OR (NEW.status = 'removed' AND OLD.status <> 'removed')
BEGIN
  UPDATE team_agents SET assignment_revision = OLD.assignment_revision + 1 WHERE id = NEW.id;
END;

CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_reassignments_open ON agent_reassignments(agent_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_agent_reassignments_agent ON agent_reassignments(agent_id, id);
CREATE INDEX IF NOT EXISTS idx_agent_reassignments_to ON agent_reassignments(to_user_id, status);
