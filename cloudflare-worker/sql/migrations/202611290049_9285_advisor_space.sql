-- D9285 (#9285): a Studio interview conversation records its space, the company or project its last answer was
-- written in, with D9277's shape (services/eadwynSpace.ts): `scope_kind` 'company' with `company_id` set and
-- `project_id` NULL, or 'project' with `project_id` set and `company_id` NULL. routes/advisor.ts POST /answer writes
-- them through `spaceColumns`, after re-checking the member's access.
--
-- advisor_conversations.scope_kind / company_id / project_id
--
-- No backfill: a conversation started before this records its space on its next answer. No foreign key: a
-- conversation is the member's whole interview, so a deleted project must not take its history with it; a space
-- that no longer resolves refuses the next answer (`space_access_lost`) until the member opens another.
--
-- Additive: ADD COLUMN, nullable, no default. No BEGIN/COMMIT. The Worker one version back never reads them.
ALTER TABLE advisor_conversations ADD COLUMN scope_kind TEXT;
ALTER TABLE advisor_conversations ADD COLUMN company_id INTEGER;
ALTER TABLE advisor_conversations ADD COLUMN project_id INTEGER;
