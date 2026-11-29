-- D9281 (#9281): team rooms. One room per company and one per project, where the space's people and agents talk.
--
-- Membership is not stored per room: it is re-read on every request from the space's own records (the member's
-- `user_company_links` row, the project's owner and accepted `project_members`, and the space's active
-- `team_agents`). So these tables hold the room and its messages only.
--
-- A room is in exactly one company or one project (`scope_kind` with company XOR project, the shape `team_agents`
-- (712) and `eadwyn_conversations` (D9277) use). One live room per space (the partial unique index). A project's
-- room goes with the project on a hard delete (ON DELETE CASCADE), and its messages with the room. Retention is
-- "kept while the space exists" (owner, #9281 answer 4): nothing here expires.
--
-- A message keeps its author's name as it read when it was posted (`author_name`), so a removed person's or
-- agent's messages stay named (answer 5); whether the author is still on the team is read at request time. A
-- member deletes their own message by setting `deleted_at`; its body is cleared in the same write.
--
-- Additive only: two new tables and their indexes. Nothing is rebuilt or backfilled.

CREATE TABLE IF NOT EXISTS team_rooms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('company', 'project')),
  company_id INTEGER REFERENCES company_profiles(id),
  project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  archived_at TEXT,
  CHECK ((scope_kind = 'company' AND company_id IS NOT NULL AND project_id IS NULL)
      OR (scope_kind = 'project' AND project_id IS NOT NULL AND company_id IS NULL))
);

-- One live room per space (owner, #9281 answer 2).
CREATE UNIQUE INDEX IF NOT EXISTS idx_team_rooms_space
  ON team_rooms (scope_kind, IFNULL(company_id, 0), IFNULL(project_id, 0))
  WHERE archived_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_team_rooms_company ON team_rooms (company_id);
CREATE INDEX IF NOT EXISTS idx_team_rooms_project ON team_rooms (project_id);

CREATE TABLE IF NOT EXISTS team_room_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  room_id INTEGER NOT NULL REFERENCES team_rooms(id) ON DELETE CASCADE,
  author_kind TEXT NOT NULL CHECK (author_kind IN ('human', 'agent', 'system')),
  -- The person, for a human message. SET NULL if the account itself is deleted; the name below stays.
  author_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  -- The agent, for an agent message. A removed agent keeps its row (712), so this stays.
  author_agent_id INTEGER REFERENCES team_agents(id),
  -- The author's name when the message was posted. NULL for a system message.
  author_name TEXT CHECK (author_name IS NULL OR length(author_name) <= 120),
  body TEXT,
  -- The records the message cites, as [{ kind, id }]. Written by the platform (agents, #9283), never by a member.
  cites_json TEXT NOT NULL DEFAULT '[]',
  -- The agents the message @mentions, as [agent uid]. A mention selects an identity in the room and grants nothing.
  mentions_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT,
  CHECK ((author_kind = 'human' AND author_agent_id IS NULL)
      OR (author_kind = 'agent' AND author_agent_id IS NOT NULL AND author_user_id IS NULL)
      OR (author_kind = 'system' AND author_agent_id IS NULL AND author_user_id IS NULL)),
  CHECK ((deleted_at IS NULL AND body IS NOT NULL AND length(body) BETWEEN 1 AND 4000)
      OR (deleted_at IS NOT NULL AND body IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_team_room_messages_room ON team_room_messages (room_id, id);
CREATE INDEX IF NOT EXISTS idx_team_room_messages_author ON team_room_messages (author_user_id, created_at);
