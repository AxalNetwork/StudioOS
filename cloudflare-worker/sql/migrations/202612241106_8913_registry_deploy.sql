-- D8913 (#8913): deploy an entry of the agent registry (D8080) as a team agent.
--
--   agent_registry.limits_json      the manifest's `limits` (D8079): { runtime, tokens, parallel_tasks, child_agents, prs },
--                                   each a whole number, or null when the manifest says `none`. NULL for a version synced
--                                   before this column: its limits are not recorded, so it cannot be offered.
--   agent_registry_offers           what HQ lets teams deploy: one exact manifest version, with the most a team may
--                                   spend on a copy in a month (a manifest has no monthly figure). One live offer per
--                                   name. Nothing is offered until a Super Admin offers it. A withdrawn offer keeps its row.
--   team_agents.registry_name,      the manifest version a deployed copy is held to. Both set, or neither: an agent added
--     registry_version              the ordinary way has none.
--
-- Additive only. Rollback: revert the Worker; the columns and the table can stay, since nothing else reads them.

ALTER TABLE agent_registry ADD COLUMN limits_json TEXT CHECK (limits_json IS NULL OR (json_valid(limits_json) AND json_type(limits_json) = 'object'));

CREATE TABLE IF NOT EXISTS agent_registry_offers (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  name                 TEXT NOT NULL,
  version              TEXT NOT NULL,
  max_cap_microusd     INTEGER NOT NULL CHECK (max_cap_microusd > 0),
  offered_by_user_id   INTEGER NOT NULL REFERENCES users(id),
  offered_at           TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reason               TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 200),
  withdrawn_by_user_id INTEGER REFERENCES users(id),
  withdrawn_at         TEXT,
  FOREIGN KEY (name, version) REFERENCES agent_registry (name, version),
  CHECK ((withdrawn_at IS NULL) = (withdrawn_by_user_id IS NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_registry_offers_live ON agent_registry_offers (name) WHERE withdrawn_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_agent_registry_offers_version ON agent_registry_offers (name, version, id);

ALTER TABLE team_agents ADD COLUMN registry_name TEXT;
ALTER TABLE team_agents ADD COLUMN registry_version TEXT CHECK ((registry_version IS NULL) = (registry_name IS NULL));

CREATE INDEX IF NOT EXISTS idx_team_agents_registry ON team_agents (registry_name, registry_version) WHERE registry_name IS NOT NULL;
