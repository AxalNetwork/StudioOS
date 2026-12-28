-- D10630 part 2 (#10630) — an agent's sponsor changes only when the new sponsor accepts, against one revision.
--
-- `team_agents.assignment_revision` goes up by one whenever the sponsor changes or the agent is removed, whichever
-- code does it (the trigger). Every agent starts at 1; nothing is backfilled or guessed.
--
-- `agent_reassignments` holds one row per request. `base_revision` is the revision it was asked against: it can only
-- be accepted while the agent is still at it. One open request per agent (the partial index). `was_active` is whether
-- the request paused the agent, so a cancelled one resumes only what it paused. The caps are micro-USD a month.
--
-- No BEGIN/COMMIT: D1 applies a migration file as one batch.
--
-- The trigger on an existing table makes this a manual recovery (D8532); its rehearsed fix puts the trigger back:
-- forward-fix: cloudflare-worker/sql/forward-fixes/202612231603_10630_agent_reassignments.fix.sql

ALTER TABLE team_agents ADD COLUMN assignment_revision INTEGER NOT NULL DEFAULT 1 CHECK (assignment_revision >= 1);

CREATE TRIGGER IF NOT EXISTS team_agents_assignment_revision
AFTER UPDATE OF sponsor_user_id, status ON team_agents
WHEN NEW.sponsor_user_id IS NOT OLD.sponsor_user_id OR (NEW.status = 'removed' AND OLD.status <> 'removed')
BEGIN
  UPDATE team_agents SET assignment_revision = OLD.assignment_revision + 1 WHERE id = NEW.id;
END;

CREATE TABLE IF NOT EXISTS agent_reassignments (
    id                    INTEGER PRIMARY KEY AUTOINCREMENT,
    uid                   TEXT NOT NULL UNIQUE,
    agent_id              INTEGER NOT NULL REFERENCES team_agents(id) ON DELETE CASCADE,
    base_revision         INTEGER NOT NULL CHECK (base_revision >= 1),
    from_user_id          INTEGER NOT NULL REFERENCES users(id),
    to_user_id            INTEGER NOT NULL REFERENCES users(id),
    requested_by          INTEGER NOT NULL REFERENCES users(id),
    reason                TEXT NOT NULL CHECK (length(reason) BETWEEN 10 AND 500),
    tools_dropped         INTEGER NOT NULL DEFAULT 0 CHECK (tools_dropped >= 0),
    was_active            INTEGER NOT NULL CHECK (was_active IN (0, 1)),
    status                TEXT NOT NULL DEFAULT 'pending'
                          CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled', 'superseded')),
    accepted_cap_microusd INTEGER CHECK (accepted_cap_microusd IS NULL OR accepted_cap_microusd > 0),
    decline_reason        TEXT CHECK (decline_reason IS NULL OR length(decline_reason) BETWEEN 1 AND 500),
    -- One value per attempt to decide, so the rest of that attempt's batch follows its own write and no other's.
    decision_uid          TEXT,
    decided_at            TEXT,
    created_at            TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (from_user_id <> to_user_id),
    CHECK ((status = 'pending') = (decided_at IS NULL)),
    CHECK ((status = 'accepted') = (accepted_cap_microusd IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_reassignments_open ON agent_reassignments(agent_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_agent_reassignments_agent ON agent_reassignments(agent_id, id);
CREATE INDEX IF NOT EXISTS idx_agent_reassignments_to ON agent_reassignments(to_user_id, status);
