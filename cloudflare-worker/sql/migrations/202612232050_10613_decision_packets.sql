-- D10613 part 2 (#10613): a decision packet. The owner of a Market study names one reviewer and one recipient, freezes
-- numbered versions, and the reviewer records one decision on the version in front of them.
--
-- A VERSION is frozen: its question, purpose, recipient, rubric, items and summary are copied in when it is taken and
-- never change. The recipient's summary is a private object in R2; the row keeps its key and its SHA-256.
-- A DECISION belongs to one version and one reviewer and is append-only. A version holds one standing decision: another
-- needs a REOPENING, which names the decision it reopened and leaves it in place.
-- REVIEWERS keep every naming, so a replaced reviewer can be told so. At most one is live per packet.
-- The DESK is the producer's alone: the draft and the notes. No reviewer or recipient query reads that table.
--
-- No DELETE trigger: deleting a research project or a person removes these rows through the cascade, as D7727 and D7728 do.
-- Only services/researchPackets.ts reads or writes these tables.
CREATE TABLE IF NOT EXISTS research_packets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE CHECK (length(uid) BETWEEN 8 AND 64),
  project_id INTEGER NOT NULL REFERENCES research_projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  purpose TEXT NOT NULL CHECK (length(purpose) BETWEEN 1 AND 500),
  recipient_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  rubric_json TEXT NOT NULL CHECK (json_valid(rubric_json)),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_research_packets_project ON research_packets(project_id, id);
CREATE INDEX IF NOT EXISTS idx_research_packets_recipient ON research_packets(recipient_user_id, id);

CREATE TABLE IF NOT EXISTS research_packet_reviewers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  packet_id INTEGER NOT NULL REFERENCES research_packets(id) ON DELETE CASCADE,
  reviewer_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  named_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  named_at TEXT NOT NULL DEFAULT (datetime('now')),
  ended_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_research_packet_reviewers_live ON research_packet_reviewers(packet_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_research_packet_reviewers_person ON research_packet_reviewers(reviewer_user_id, packet_id);

CREATE TABLE IF NOT EXISTS research_packet_desk (
  packet_id INTEGER PRIMARY KEY REFERENCES research_packets(id) ON DELETE CASCADE,
  draft_json TEXT CHECK (draft_json IS NULL OR json_valid(draft_json)),
  notes TEXT CHECK (notes IS NULL OR length(notes) BETWEEN 1 AND 8000),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS research_packet_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE CHECK (length(uid) BETWEEN 8 AND 64),
  packet_id INTEGER NOT NULL REFERENCES research_packets(id) ON DELETE CASCADE,
  version INTEGER NOT NULL CHECK (version >= 1),
  report_id INTEGER NOT NULL REFERENCES research_study_reports(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  purpose TEXT NOT NULL,
  question TEXT,
  recipient_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  rubric_json TEXT NOT NULL CHECK (json_valid(rubric_json)),
  rendition_key TEXT NOT NULL,
  rendition_sha256 TEXT NOT NULL CHECK (length(rendition_sha256) = 64),
  work_minutes INTEGER CHECK (work_minutes IS NULL OR work_minutes BETWEEN 0 AND 100000),
  frozen_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  frozen_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (packet_id, version)
);

-- The ON DELETE SET NULL of a departed person's id is the one change a frozen version takes.
CREATE TRIGGER IF NOT EXISTS research_packet_versions_frozen BEFORE UPDATE ON research_packet_versions
WHEN NEW.uid IS NOT OLD.uid OR NEW.packet_id IS NOT OLD.packet_id OR NEW.version IS NOT OLD.version OR NEW.report_id IS NOT OLD.report_id
  OR NEW.title IS NOT OLD.title OR NEW.purpose IS NOT OLD.purpose OR NEW.question IS NOT OLD.question OR NEW.rubric_json IS NOT OLD.rubric_json
  OR NEW.rendition_key IS NOT OLD.rendition_key OR NEW.rendition_sha256 IS NOT OLD.rendition_sha256
  OR NEW.work_minutes IS NOT OLD.work_minutes OR NEW.frozen_at IS NOT OLD.frozen_at
  OR (NEW.recipient_user_id IS NOT OLD.recipient_user_id AND NEW.recipient_user_id IS NOT NULL)
  OR (NEW.frozen_by IS NOT OLD.frozen_by AND NEW.frozen_by IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'research_packet_version_frozen'); END;

CREATE TABLE IF NOT EXISTS research_packet_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  version_id INTEGER NOT NULL REFERENCES research_packet_versions(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 1),
  item_key TEXT NOT NULL CHECK (length(item_key) BETWEEN 1 AND 64),
  kind TEXT NOT NULL CHECK (kind IN ('evidence', 'assumption', 'question')),
  title TEXT,
  body TEXT,
  source_label TEXT,
  source_date TEXT,
  gap TEXT,
  owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  due_on TEXT,
  UNIQUE (version_id, item_key)
);

CREATE TABLE IF NOT EXISTS research_packet_decisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE CHECK (length(uid) BETWEEN 8 AND 64),
  packet_id INTEGER NOT NULL REFERENCES research_packets(id) ON DELETE CASCADE,
  version_id INTEGER NOT NULL REFERENCES research_packet_versions(id) ON DELETE CASCADE,
  reviewer_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('accept', 'return', 'decline')),
  item_key TEXT,
  reason TEXT CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 2000),
  next_owner_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  rubric_met_json TEXT NOT NULL CHECK (json_valid(rubric_met_json)),
  request_id TEXT NOT NULL CHECK (length(request_id) BETWEEN 8 AND 64),
  request_sha256 TEXT NOT NULL CHECK (length(request_sha256) = 64),
  recorded_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK ((kind = 'return') = (item_key IS NOT NULL)),
  CHECK (kind = 'accept' OR reason IS NOT NULL),
  UNIQUE (reviewer_user_id, request_id)
);
CREATE INDEX IF NOT EXISTS idx_research_packet_decisions_version ON research_packet_decisions(version_id, id);
CREATE INDEX IF NOT EXISTS idx_research_packet_decisions_packet ON research_packet_decisions(packet_id, id);

CREATE TRIGGER IF NOT EXISTS research_packet_decisions_append_only BEFORE UPDATE ON research_packet_decisions
WHEN NEW.next_owner_user_id IS NOT NULL OR NEW.uid IS NOT OLD.uid OR NEW.packet_id IS NOT OLD.packet_id OR NEW.version_id IS NOT OLD.version_id
  OR NEW.reviewer_user_id IS NOT OLD.reviewer_user_id OR NEW.kind IS NOT OLD.kind OR NEW.item_key IS NOT OLD.item_key
  OR NEW.reason IS NOT OLD.reason OR NEW.rubric_met_json IS NOT OLD.rubric_met_json OR NEW.request_id IS NOT OLD.request_id
  OR NEW.request_sha256 IS NOT OLD.request_sha256 OR NEW.recorded_at IS NOT OLD.recorded_at
BEGIN SELECT RAISE(ABORT, 'research_packet_decision_append_only'); END;

CREATE TABLE IF NOT EXISTS research_packet_reopenings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  packet_id INTEGER NOT NULL REFERENCES research_packets(id) ON DELETE CASCADE,
  decision_id INTEGER NOT NULL UNIQUE REFERENCES research_packet_decisions(id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 2000),
  reopened_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reopened_at TEXT NOT NULL DEFAULT (datetime('now'))
);
