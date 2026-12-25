-- D10630 part 3 (#10630) — a project task offered to a person, who has it only once they accept.
--
-- One row per offer, kept for good: who offered it, to whom, whose task it was then, and how it ended. One open offer
-- per task (the partial index). `base_event_id` is the task's newest event when it was offered: an offer can only be
-- accepted while its holder is the one recorded here and nobody has been assigned since.
--
-- Nothing is backfilled: a task given to someone before this has no offer. No BEGIN/COMMIT: D1 applies a file as one batch.

CREATE TABLE IF NOT EXISTS task_offers (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    uid            TEXT NOT NULL UNIQUE,
    task_id        INTEGER NOT NULL REFERENCES scope_tasks(id) ON DELETE CASCADE,
    to_user_id     INTEGER NOT NULL REFERENCES users(id),
    offered_by     INTEGER NOT NULL REFERENCES users(id),
    from_kind      TEXT NOT NULL CHECK (from_kind IN ('person', 'agent', 'none')),
    from_user_id   INTEGER REFERENCES users(id),
    from_agent_id  INTEGER REFERENCES team_agents(id),
    base_event_id  INTEGER NOT NULL DEFAULT 0,
    note           TEXT CHECK (note IS NULL OR length(note) BETWEEN 1 AND 500),
    status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled', 'superseded')),
    -- The task version the person read when they accepted.
    accepted_version INTEGER,
    decline_reason TEXT CHECK (decline_reason IS NULL OR length(decline_reason) BETWEEN 1 AND 500),
    -- One value per attempt to decide, so the rest of that attempt's batch follows its own write and no other's.
    decision_uid   TEXT,
    decided_at     TEXT,
    created_at     TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK ((status = 'pending') = (decided_at IS NULL)),
    CHECK ((status = 'accepted') = (accepted_version IS NOT NULL)),
    CHECK (decline_reason IS NULL OR status = 'declined'),
    CHECK ((from_kind = 'person') = (from_user_id IS NOT NULL)),
    CHECK ((from_kind = 'agent') = (from_agent_id IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_task_offers_open ON task_offers(task_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_task_offers_task ON task_offers(task_id, id);
CREATE INDEX IF NOT EXISTS idx_task_offers_to ON task_offers(to_user_id, status);
