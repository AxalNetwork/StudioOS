-- D10501 (#10501): the forward fix for 202612151019_10501_agent_authz_rev_company_role.sql.
-- That migration adds three triggers that advance `agent_authz_revisions` when a company role, a primary admin, a
-- project's owner or a project's company changes. A Worker from before it never reads a revision those triggers
-- write any differently: a higher revision only refuses an older agent grant (D5567-p3), so a rolled-back Worker
-- keeps working on the migrated database. Recovery needs no schema change; this fix only puts the triggers back if
-- a hand recovery dropped any of them. Idempotent (IF NOT EXISTS), and it deletes no row.

CREATE TRIGGER IF NOT EXISTS agent_authz_rev_company_link_role
AFTER UPDATE OF role_in_company, is_primary_admin ON user_company_links
WHEN (NEW.role_in_company IS NOT OLD.role_in_company OR NEW.is_primary_admin IS NOT OLD.is_primary_admin)
  AND NEW.user_id IS OLD.user_id AND NEW.company_id IS OLD.company_id
BEGIN
  INSERT INTO agent_authz_revisions (member_id) VALUES (OLD.user_id)
    ON CONFLICT(member_id) DO UPDATE SET revision = revision + 1, updated_at = CURRENT_TIMESTAMP;
END;

CREATE TRIGGER IF NOT EXISTS agent_authz_rev_project_owner
AFTER UPDATE OF founder_id ON projects
WHEN NEW.founder_id IS NOT OLD.founder_id
BEGIN
  INSERT INTO agent_authz_revisions (member_id) SELECT id FROM users WHERE founder_id = OLD.founder_id
    ON CONFLICT(member_id) DO UPDATE SET revision = revision + 1, updated_at = CURRENT_TIMESTAMP;
END;

CREATE TRIGGER IF NOT EXISTS agent_authz_rev_project_company
AFTER UPDATE OF company_id ON projects
WHEN NEW.company_id IS NOT OLD.company_id
BEGIN
  INSERT INTO agent_authz_revisions (member_id) SELECT DISTINCT user_id FROM user_company_links WHERE company_id = OLD.company_id
    ON CONFLICT(member_id) DO UPDATE SET revision = revision + 1, updated_at = CURRENT_TIMESTAMP;
END;
