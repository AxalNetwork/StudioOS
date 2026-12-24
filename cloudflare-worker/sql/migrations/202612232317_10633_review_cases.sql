-- D10633 part 2 (#10633): review cases. A sender asks one named person to review a Research Project's shortlist or the
-- answer to one diligence request; that person accepts it, returns it or hands it to someone else.
--
-- A REVISION is what was sent: its items, title, due time and the file it proposes are frozen when it is sent.
-- An ASSIGNMENT names the reviewer. Every one is kept with the time it ended, and at most one is live per case.
-- A DECISION belongs to one revision and is append-only. UNIQUE (case_id, revision) allows one.
-- An EVENT is one thing that happened: assigned, delivered, read, decided, effect. UNIQUE (case_id, event_key) allows
-- one reminder per window, so the event row is also the delivery ledger. `detail` holds a code, never evidence.
-- A RESULT is what the sender's own page shows for the case. The effect step writes it, never the decision.
--
-- Stamps are 'YYYY-MM-DD HH:MM:SS' in UTC. No DELETE trigger: deleting a venture, a research project, a request or a
-- person removes these rows through the cascade. Only services/reviewCases.ts and services/reviewCaseNotices.ts read
-- or write these tables.
CREATE TABLE IF NOT EXISTS review_cases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE CHECK (length(uid) = 32),
  kind TEXT NOT NULL CHECK (kind IN ('shortlist', 'diligence')),
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  research_project_id INTEGER REFERENCES research_projects(id) ON DELETE CASCADE,
  dd_request_id INTEGER REFERENCES dd_requests(id) ON DELETE CASCADE,
  sender_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  correlation_id TEXT NOT NULL UNIQUE CHECK (length(correlation_id) BETWEEN 8 AND 64),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK ((kind = 'shortlist' AND research_project_id IS NOT NULL AND dd_request_id IS NULL)
      OR (kind = 'diligence' AND dd_request_id IS NOT NULL AND research_project_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_review_cases_shortlist ON review_cases(research_project_id, project_id) WHERE research_project_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_review_cases_diligence ON review_cases(dd_request_id) WHERE dd_request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_review_cases_sender ON review_cases(sender_user_id, id);
CREATE INDEX IF NOT EXISTS idx_review_cases_project ON review_cases(project_id, id);

CREATE TABLE IF NOT EXISTS review_case_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id INTEGER NOT NULL REFERENCES review_cases(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  items_json TEXT NOT NULL CHECK (json_valid(items_json)),
  items_sha256 TEXT NOT NULL CHECK (length(items_sha256) = 64),
  file_id INTEGER REFERENCES data_room_files(id) ON DELETE SET NULL,
  file_r2_key TEXT,
  due_at TEXT CHECK (due_at IS NULL OR datetime(due_at) = due_at),
  reminder_policy TEXT NOT NULL CHECK (reminder_policy IN ('daily', 'none')),
  origin_action_item_id INTEGER REFERENCES partner_booking_action_items(id) ON DELETE SET NULL,
  request_id TEXT NOT NULL CHECK (length(request_id) BETWEEN 8 AND 64),
  request_sha256 TEXT NOT NULL CHECK (length(request_sha256) = 64),
  sender_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sent_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK ((due_at IS NULL) = (reminder_policy = 'none')),
  UNIQUE (case_id, revision),
  UNIQUE (sender_user_id, request_id)
);
CREATE INDEX IF NOT EXISTS idx_review_case_revisions_item ON review_case_revisions(origin_action_item_id) WHERE origin_action_item_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_review_case_revisions_due ON review_case_revisions(due_at) WHERE due_at IS NOT NULL;
CREATE TRIGGER IF NOT EXISTS review_case_revisions_frozen BEFORE UPDATE ON review_case_revisions
WHEN (NEW.file_id IS NOT OLD.file_id AND NEW.file_id IS NOT NULL)
  OR (NEW.origin_action_item_id IS NOT OLD.origin_action_item_id AND NEW.origin_action_item_id IS NOT NULL)
  OR NEW.id IS NOT OLD.id OR NEW.case_id IS NOT OLD.case_id OR NEW.revision IS NOT OLD.revision OR NEW.title IS NOT OLD.title
  OR NEW.items_json IS NOT OLD.items_json OR NEW.items_sha256 IS NOT OLD.items_sha256 OR NEW.file_r2_key IS NOT OLD.file_r2_key OR NEW.due_at IS NOT OLD.due_at
  OR NEW.reminder_policy IS NOT OLD.reminder_policy OR NEW.request_id IS NOT OLD.request_id OR NEW.request_sha256 IS NOT OLD.request_sha256
  OR NEW.sender_user_id IS NOT OLD.sender_user_id OR NEW.sent_at IS NOT OLD.sent_at
BEGIN SELECT RAISE(ABORT, 'review_case_revision_frozen'); END;

CREATE TABLE IF NOT EXISTS review_case_assignments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE CHECK (length(uid) = 32),
  case_id INTEGER NOT NULL REFERENCES review_cases(id) ON DELETE CASCADE,
  reviewer_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  assigned_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  assigned_at TEXT NOT NULL DEFAULT (datetime('now')),
  ended_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_review_case_assignments_live ON review_case_assignments(case_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_review_case_assignments_person ON review_case_assignments(reviewer_user_id, case_id);

CREATE TABLE IF NOT EXISTS review_case_decisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE CHECK (length(uid) = 32),
  case_id INTEGER NOT NULL,
  revision INTEGER NOT NULL,
  assignment_id INTEGER NOT NULL REFERENCES review_case_assignments(id) ON DELETE CASCADE,
  reviewer_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('accept', 'return')),
  reason TEXT CHECK (reason IS NULL OR length(reason) BETWEEN 1 AND 2000),
  request_id TEXT NOT NULL CHECK (length(request_id) BETWEEN 8 AND 64),
  request_sha256 TEXT NOT NULL CHECK (length(request_sha256) = 64),
  decided_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK (kind = 'accept' OR reason IS NOT NULL),
  FOREIGN KEY (case_id, revision) REFERENCES review_case_revisions(case_id, revision) ON DELETE CASCADE,
  UNIQUE (case_id, revision),
  UNIQUE (reviewer_user_id, request_id)
);
CREATE TRIGGER IF NOT EXISTS review_case_decisions_append_only BEFORE UPDATE ON review_case_decisions
BEGIN SELECT RAISE(ABORT, 'review_case_decision_append_only'); END;

CREATE TABLE IF NOT EXISTS review_case_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE CHECK (length(uid) = 32),
  case_id INTEGER NOT NULL REFERENCES review_cases(id) ON DELETE CASCADE,
  assignment_id INTEGER REFERENCES review_case_assignments(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('assigned', 'delivered', 'delivery_repeated', 'delivery_failed', 'read', 'decided', 'effect_confirmed', 'effect_failed')),
  event_key TEXT NOT NULL CHECK (length(event_key) BETWEEN 1 AND 160),
  actor_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  recipient_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  correlation_id TEXT NOT NULL,
  detail TEXT CHECK (detail IS NULL OR length(detail) <= 200),
  occurred_at TEXT NOT NULL,
  UNIQUE (case_id, event_key)
);
CREATE INDEX IF NOT EXISTS idx_review_case_events_case ON review_case_events(case_id, kind, id);
CREATE TRIGGER IF NOT EXISTS review_case_events_append_only BEFORE UPDATE ON review_case_events
WHEN NEW.id IS NOT OLD.id OR NEW.uid IS NOT OLD.uid OR NEW.case_id IS NOT OLD.case_id OR NEW.assignment_id IS NOT OLD.assignment_id OR NEW.revision IS NOT OLD.revision
  OR NEW.kind IS NOT OLD.kind OR NEW.event_key IS NOT OLD.event_key OR NEW.correlation_id IS NOT OLD.correlation_id OR NEW.detail IS NOT OLD.detail
  OR NEW.occurred_at IS NOT OLD.occurred_at OR (NEW.actor_user_id IS NOT OLD.actor_user_id AND NEW.actor_user_id IS NOT NULL)
  OR (NEW.recipient_user_id IS NOT OLD.recipient_user_id AND NEW.recipient_user_id IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'review_case_event_append_only'); END;

CREATE TABLE IF NOT EXISTS review_case_results (
  case_id INTEGER PRIMARY KEY REFERENCES review_cases(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  outcome TEXT NOT NULL CHECK (outcome IN ('accepted', 'returned')),
  decision_id INTEGER NOT NULL UNIQUE REFERENCES review_case_decisions(id) ON DELETE CASCADE,
  recorded_at TEXT NOT NULL
);
