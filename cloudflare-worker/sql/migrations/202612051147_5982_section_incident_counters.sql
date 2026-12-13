-- D5982 (#5982): count-only section outcomes and one counts-only digest per section per window.
-- A counter row holds a section slug, a fixed operation code, the window's start (UTC ms) and a
-- saturating count; nothing else about the event is stored. A digest row holds the delivery
-- state of one section's window, apart from the incident outbox so its retries never touch it.
CREATE TABLE IF NOT EXISTS section_incident_counters (
  section_slug TEXT NOT NULL,
  operation TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL DEFAULT 0 CHECK (count >= 0),
  PRIMARY KEY (section_slug, operation, window_start)
);
CREATE INDEX IF NOT EXISTS idx_section_incident_counters_window ON section_incident_counters(window_start);
CREATE TABLE IF NOT EXISTS section_incident_digests (
  section_slug TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'sending', 'delivered', 'uncertain', 'exhausted')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER,
  claim_token TEXT,
  channel_id TEXT,
  message_ts TEXT,
  last_reason TEXT,
  PRIMARY KEY (section_slug, window_start)
);
CREATE INDEX IF NOT EXISTS idx_section_incident_digests_due ON section_incident_digests(state, next_at);
