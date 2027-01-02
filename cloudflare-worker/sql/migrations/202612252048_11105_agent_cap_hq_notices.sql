-- D11105 (#11105): which agent cap notices HQ has had. One row per agent, threshold and UTC month; the primary key is
-- the "once": the sweep that writes the row tells HQ, and any other sweep, at the same moment or later, does not.
-- The row is removed again when nobody at HQ received the notice, so the next sweep retries.
--
-- Additive and idempotent. It holds no person, amount or project.
CREATE TABLE IF NOT EXISTS agent_cap_hq_notices (
  agent_id INTEGER NOT NULL REFERENCES team_agents(id),
  threshold INTEGER NOT NULL CHECK (threshold IN (80, 100)),
  month TEXT NOT NULL CHECK (month GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]'),
  told_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (agent_id, threshold, month)
);
