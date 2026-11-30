-- D9281 (#9281) — team rooms: one shared room per company and one per project, where the space's people and agents
-- talk. Additive: CREATE TABLE / CREATE INDEX IF NOT EXISTS only. No existing row is changed.
--
--   team_rooms          the room of one space: company XOR project, the shape team_agents (712) and the Eadwyn
--                       conversations (D9277) use. One room per space (the owner's decision 2), held by the unique
--                       index. Membership is NOT stored here: every request derives it from the space's accepted
--                       members and its active agents (services/teamRooms.ts).
--   team_room_messages  one message: who wrote it (a person, an agent or the system), the author's name as it was
--                       when they wrote it (so history keeps its author after they leave, decision 5), the body and
--                       the records it cites. A member deletes their own message by clearing its body and stamping
--                       deleted_at; the row stays so the thread keeps its order.
--
-- Retention (decision 4): kept while the space exists. A project's hard delete removes its room by the cascade, and
-- the room's messages go with it.

CREATE TABLE IF NOT EXISTS team_rooms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('company', 'project')),
  company_id INTEGER REFERENCES company_profiles(id) ON DELETE CASCADE,
  project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  archived_at TEXT,
  CHECK ((scope_kind = 'company' AND company_id IS NOT NULL AND project_id IS NULL)
      OR (scope_kind = 'project' AND project_id IS NOT NULL AND company_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_team_rooms_space
  ON team_rooms (scope_kind, IFNULL(company_id, 0), IFNULL(project_id, 0));

CREATE TABLE IF NOT EXISTS team_room_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  room_id INTEGER NOT NULL REFERENCES team_rooms(id) ON DELETE CASCADE,
  author_kind TEXT NOT NULL CHECK (author_kind IN ('human', 'agent', 'system')),
  author_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  author_agent_id INTEGER REFERENCES team_agents(id) ON DELETE SET NULL,
  author_name TEXT CHECK (author_name IS NULL OR length(author_name) <= 120),
  body TEXT NOT NULL CHECK (length(body) <= 4000),
  cites_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT,
  CHECK ((author_kind = 'human' AND author_agent_id IS NULL)
      OR (author_kind = 'agent' AND author_user_id IS NULL)
      OR (author_kind = 'system' AND author_user_id IS NULL AND author_agent_id IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_team_room_messages_room ON team_room_messages (room_id, id);
CREATE INDEX IF NOT EXISTS idx_team_room_messages_author ON team_room_messages (author_user_id, created_at);
