-- D10104 (#10104): in-app notices for introduction requests (D7673), delivered once from the event log.
--
-- network_intro_notice_switch: one row, seeded off (owner's answer 2A of 2026-12-25). `from_event_id` is the newest
-- event at the moment a Super Admin switched it on, so events from before that are never delivered.
-- network_intro_notice_deliveries: who was told of which event, as which audience. Its primary key is the "exactly
-- once": the row and the inbox notice are written in one batch, so a retry or a second writer adds neither.
--
-- Additive and idempotent.
CREATE TABLE IF NOT EXISTS network_intro_notice_switch (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  from_event_id INTEGER NOT NULL DEFAULT 0 CHECK (from_event_id >= 0),
  updated_by INTEGER REFERENCES users(id),
  updated_at TEXT
);
INSERT OR IGNORE INTO network_intro_notice_switch (id, enabled) VALUES (1, 0);

CREATE TABLE IF NOT EXISTS network_intro_notice_deliveries (
  event_id INTEGER NOT NULL REFERENCES network_intro_events(id),
  audience TEXT NOT NULL CHECK (audience IN ('requester', 'operator')),
  user_id INTEGER NOT NULL REFERENCES users(id),
  delivered_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (event_id, audience, user_id)
);
