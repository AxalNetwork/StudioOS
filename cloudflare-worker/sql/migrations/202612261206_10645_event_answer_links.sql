-- D10645 part 4 (#10645): which frozen decision packet version (#10613) answers a question on an event brief.
--
--   event_answer_links   at most one per question. `question` is its place on the brief: 0 is the primary one. A link is
--                        made only once the decision is recorded, and from then on the questions stay as they are, so a
--                        place always means the same words. `item_key` names one piece of evidence in that version.
--
-- It stores no verdict: whether the answer is accepted is read from the packet's own standing decision each time, so
-- reopening a packet takes the acceptance back here too. Only services/eventDecisions.ts reads or writes this table.
-- A deleted packet, study or brief takes its links with it. Adds one table and changes no other.
CREATE TABLE IF NOT EXISTS event_answer_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  brief_id INTEGER NOT NULL REFERENCES event_briefs(id) ON DELETE CASCADE,
  question INTEGER NOT NULL CHECK (question IN (0, 1, 2)),
  packet_version_id INTEGER NOT NULL REFERENCES research_packet_versions(id) ON DELETE CASCADE,
  item_key TEXT CHECK (item_key IS NULL OR length(item_key) BETWEEN 1 AND 64),
  linked_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (brief_id, question)
);
CREATE INDEX IF NOT EXISTS idx_event_answer_links_version ON event_answer_links(packet_version_id);
