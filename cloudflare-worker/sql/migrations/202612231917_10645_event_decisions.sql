-- D10645 part 2 (#10645): a member's private decision about an event, their field notes, and the follow-ups.
--
--   event_briefs      one member's decision brief. `event_id` names a StudioOS event, whose own date, zone and
--                     cancellation are read live; without one, the date is what the member recorded and where they
--                     read it. A date is confirmed only by an official source.
--   event_notes       what was seen, what was agreed, what happened, or a badge scan. Private to its author unless
--                     shared with one venture's team, and the share can be taken back. A badge scan holds the
--                     organisation and the time and nothing else.
--   event_followups   one per organisation and brief: owner, purpose and permitted use are all required.
--
-- `org_key` is the organisation's name without case, punctuation or legal form, so its spellings are one organisation.
-- `aliases_json` on a brief keeps which key was merged into which, so a merged name does not become a second one.
-- Deleting the venture a note was shared with ends the share and keeps the author's note.
CREATE TABLE IF NOT EXISTS event_briefs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_id INTEGER REFERENCES events(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  place TEXT,
  starts_at TEXT,
  ends_at TEXT,
  timezone TEXT,
  announced_for TEXT,
  date_source_kind TEXT CHECK (date_source_kind IN ('official', 'announcement')),
  date_source_url TEXT,
  date_read_on TEXT,
  cancelled_at TEXT,
  primary_question TEXT,
  secondary_1 TEXT,
  secondary_2 TEXT,
  access_confidence TEXT CHECK (access_confidence IN ('low', 'medium', 'high')),
  access_reason TEXT,
  rights TEXT,
  rights_source TEXT,
  alternative TEXT,
  currency TEXT,
  options_json TEXT NOT NULL DEFAULT '{}',
  aliases_json TEXT NOT NULL DEFAULT '{}',
  choice TEXT CHECK (choice IN ('in_person', 'remote', 'host', 'decline')),
  decided_at TEXT,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK ((choice IS NULL) = (decided_at IS NULL)),
  CHECK (secondary_1 IS NOT NULL OR secondary_2 IS NULL)
);
CREATE INDEX IF NOT EXISTS idx_event_briefs_user ON event_briefs(user_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_event_briefs_user_event ON event_briefs(user_id, event_id) WHERE event_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS event_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  brief_id INTEGER NOT NULL REFERENCES event_briefs(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('observation', 'next_step', 'outcome', 'badge_scan')),
  body TEXT,
  organisation TEXT,
  org_key TEXT,
  question INTEGER CHECK (question IN (0, 1, 2)),
  happened_at TEXT NOT NULL,
  timezone TEXT NOT NULL,
  permitted_how TEXT,
  permitted_for TEXT,
  shared_with_project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  shared_at TEXT,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (kind <> 'badge_scan' OR (body IS NULL AND question IS NULL AND permitted_how IS NULL AND permitted_for IS NULL AND organisation IS NOT NULL)),
  CHECK (kind = 'badge_scan' OR body IS NOT NULL),
  CHECK (kind <> 'next_step' OR (organisation IS NOT NULL AND permitted_how IS NOT NULL AND permitted_for IS NOT NULL)),
  CHECK (kind <> 'outcome' OR organisation IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_event_notes_brief ON event_notes(brief_id, happened_at);
CREATE INDEX IF NOT EXISTS idx_event_notes_shared ON event_notes(shared_with_project_id, happened_at) WHERE shared_with_project_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS event_followups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  brief_id INTEGER NOT NULL REFERENCES event_briefs(id) ON DELETE CASCADE,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  owner_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  team_project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  organisation TEXT NOT NULL,
  org_key TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (length(trim(purpose)) > 0),
  permitted_use TEXT NOT NULL CHECK (length(trim(permitted_use)) > 0),
  due_at TEXT NOT NULL,
  timezone TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'outcome', 'no_outcome', 'missed', 'merged')),
  outcome TEXT,
  closed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (status <> 'outcome' OR outcome IS NOT NULL),
  CHECK ((status = 'open') = (closed_at IS NULL))
);
-- One follow-up, so one reminder, per organisation.
CREATE UNIQUE INDEX IF NOT EXISTS idx_event_followups_org ON event_followups(brief_id, org_key) WHERE status <> 'merged';
CREATE INDEX IF NOT EXISTS idx_event_followups_owner ON event_followups(owner_user_id, status, due_at);
