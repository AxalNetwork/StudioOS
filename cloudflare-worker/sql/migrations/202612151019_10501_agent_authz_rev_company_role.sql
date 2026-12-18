-- D10501 (#10501): advance the agent authorization revision when a change narrows what a member may do through
-- their company role, the company's primary admin, or a project's owner or company.
--
-- 202611161330_5567_agent_authz_revisions.sql watches `user_company_links` only for a delete or a change of
-- `user_id` / `company_id`. `services/companyAccess.ts` decides company edit rights from `role_in_company` and
-- `is_primary_admin`, so a demotion or a primary-admin change on an existing link must advance the revision the way
-- a `project_members.role` change already does. An owner transfer (`routes/project_lifecycle.ts`) or a project move
-- (`services/projectMove.ts`) narrows the previous owner's access, so it advances the revision of every user of the
-- previous founder and, for a company change, every member linked to the previous company.
--
-- Each trigger has a null-safe WHEN, so a same-value write or an edit of any other column changes nothing. The link
-- trigger skips a row whose `user_id` or `company_id` also changed: `agent_authz_rev_company_link_update` already
-- bumps that member once for the same statement. Over-counting would only refuse a grant early (D5567-p3).
--
-- Additive only: three triggers. Rollback: drop the three triggers; the revisions already raised stay (a higher
-- revision only refuses older grants).
-- forward-fix: cloudflare-worker/sql/forward-fixes/202612151019_10501_agent_authz_rev_company_role.fix.sql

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
