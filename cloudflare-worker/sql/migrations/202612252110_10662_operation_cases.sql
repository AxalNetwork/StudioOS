-- D10662 part 2 (#10662): reconciling an operation whose outcome is unknown, without repeating it. Orders only.
--
-- operation_cases           one case per unresolved operation, the kinds of `services/unresolvedOperations.ts`. UNIQUE
--                           (kind, source_id) makes it one settlement per operation. `revision` moves with each change
--                           and `save_uid` marks the last one, so a stale change writes nothing.
-- operation_case_receipts   what a source outside the record says: its id, what it shows and the day. Never a payload.
-- operation_case_events     the history. Append only. `revision` NULL = a change that was not applied.
-- operation_queue_cursors   where each operator is in a queue. It survives a reload.
--
-- `source_id` is not a foreign key: a case outlives a restore of the row it is about.
-- NO BACKFILL: a case starts when an operator opens it.
-- Grep first (D689 D-t): no `operation_case%` or `operation_queue_cursors` exists before this file.

CREATE TABLE IF NOT EXISTS operation_cases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('orders')),
  source_id TEXT NOT NULL,
  listed_reason TEXT NOT NULL,
  listed_age_at TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  save_uid TEXT NOT NULL UNIQUE,
  outcome TEXT CHECK (outcome IS NULL OR outcome IN ('granted_once', 'not_granted')),
  settled_at TEXT,
  escalated_at TEXT,
  opened_at TEXT NOT NULL,
  CHECK ((outcome IS NULL) = (settled_at IS NULL)),
  UNIQUE (kind, source_id)
);
CREATE INDEX IF NOT EXISTS idx_operation_cases_escalated ON operation_cases(kind, escalated_at) WHERE escalated_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS operation_case_receipts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id INTEGER NOT NULL REFERENCES operation_cases(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN ('provider', 'independent')),
  receipt_ref TEXT NOT NULL,
  shows TEXT NOT NULL CHECK (shows IN ('granted', 'not_granted')),
  dated TEXT NOT NULL CHECK (length(dated) = 10),
  recorded_by INTEGER NOT NULL REFERENCES users(id),
  recorded_at TEXT NOT NULL,
  UNIQUE (case_id, source, receipt_ref)
);

CREATE TABLE IF NOT EXISTS operation_case_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  case_id INTEGER NOT NULL REFERENCES operation_cases(id) ON DELETE CASCADE,
  revision INTEGER,
  based_on INTEGER,
  action TEXT NOT NULL CHECK (action IN ('opened', 'evidence_requested', 'receipt_recorded', 'outcome_recorded', 'escalated')),
  detail TEXT,
  reason_code TEXT,
  reference TEXT,
  dated TEXT,
  actor_user_id INTEGER NOT NULL REFERENCES users(id),
  at TEXT NOT NULL,
  UNIQUE (case_id, revision)
);
CREATE TRIGGER IF NOT EXISTS trg_operation_case_event_immutable BEFORE UPDATE ON operation_case_events
BEGIN SELECT RAISE(ABORT, 'operation_case_event_immutable'); END;
CREATE TRIGGER IF NOT EXISTS trg_operation_case_receipt_immutable BEFORE UPDATE ON operation_case_receipts
BEGIN SELECT RAISE(ABORT, 'operation_case_receipt_immutable'); END;

CREATE TABLE IF NOT EXISTS operation_queue_cursors (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('orders')),
  cursor TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, kind)
);
