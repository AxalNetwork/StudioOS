-- #9283 (D9283 part 2) — a person in a team room asks one of the team's agents for something. Additive: one new table.
--
-- One row per message that asks an agent. It says who asked, which agent, and the one person who may decide the
-- agent's proposal (the owner's answer to Q1). `task_uid` is the scope task the request makes (Q3); it is written
-- here before the task exists, so a run of that task is known as a room run from its first step.
--
--   request_key       the asker's own key for this send: the same message sent twice is one row and one task.
--   refusal_code/message   why nothing was started (a paused agent, the engine off), in the refusal's own words.
--   reads_json        every read a run of this request put in its prompt; left_out_json what the last run left out,
--                     because not everyone in the room may open it (Q2).
--   reply_message_id  the agent's reply in the room, posted once its proposal is approved.
--
-- Kept while the room is: a message's row goes with its room, and this one with its message. A person who is deleted
-- leaves no id here (SET NULL).

CREATE TABLE IF NOT EXISTS team_room_agent_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id INTEGER NOT NULL REFERENCES team_rooms(id) ON DELETE CASCADE,
  message_id INTEGER NOT NULL UNIQUE REFERENCES team_room_messages(id) ON DELETE CASCADE,
  request_key TEXT NOT NULL CHECK (length(request_key) BETWEEN 8 AND 64),
  requested_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  approver_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  agent_id INTEGER REFERENCES team_agents(id) ON DELETE SET NULL,
  module TEXT NOT NULL,
  option TEXT NOT NULL,
  task_uid TEXT NOT NULL UNIQUE,
  refusal_code TEXT,
  refusal_message TEXT,
  reads_json TEXT NOT NULL DEFAULT '[]',
  left_out_json TEXT NOT NULL DEFAULT '[]',
  reply_message_id INTEGER REFERENCES team_room_messages(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_team_room_agent_requests_key
  ON team_room_agent_requests (room_id, requested_by_user_id, request_key);
CREATE INDEX IF NOT EXISTS idx_team_room_agent_requests_reply ON team_room_agent_requests (reply_message_id);
