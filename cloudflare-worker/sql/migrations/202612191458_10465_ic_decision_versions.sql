-- D10465 (#10465): a recorded investment-committee decision is never
-- overwritten, and it keeps the meeting it was taken in.
--
-- `PUT /api/ic/:uid` used to change `decision` and `outcome` in place with one
-- UPDATE and keep the first `decided_at`, so a reversal read as if it had
-- always been the decision. The commit room found a decision's meeting by the
-- deal's newest `ic_meetings` row, so scheduling a later meeting replaced the
-- roster and minutes shown for a decision already taken.
--
-- `ic_decision_versions` holds a decision's versions once it has been amended.
-- A decision with no row here has one version, the record itself. The first
-- amendment writes version 1 (closed) and version 2 (current); each later one
-- closes the current row and opens the next. A closed row keeps the decision,
-- outcome, decided date and meeting as they stood, and `ballots_json` is the
-- snapshot of the votes cast on it (the live `ic_votes` rows are cleared for
-- the new version). The current row carries who amended, when (`opened_at`)
-- and why; its decision, outcome and date are the live record's until it
-- closes. At most one current row per decision (the partial unique index).
--
-- `ic_decisions.meeting_id` is the meeting a decision was taken in, stored
-- when it is recorded. Rows recorded before this migration stay NULL and read
-- as not linked: no meeting is guessed for them.
--
-- Additive: a new table, its indexes and a nullable column.

CREATE TABLE IF NOT EXISTS ic_decision_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL UNIQUE,
  ic_decision_id INTEGER NOT NULL REFERENCES ic_decisions(id),
  version INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'current' CHECK (status IN ('current', 'closed')),
  decision TEXT,
  outcome TEXT,
  decided_at TEXT,
  meeting_id INTEGER REFERENCES ic_meetings(id),
  ballots_json TEXT,
  opened_at TEXT NOT NULL,
  amended_by INTEGER REFERENCES users(id),
  reason TEXT,
  closed_at TEXT,
  closed_by INTEGER REFERENCES users(id),
  UNIQUE (ic_decision_id, version)
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_ic_decision_versions_current
  ON ic_decision_versions(ic_decision_id) WHERE status = 'current';

ALTER TABLE ic_decisions ADD COLUMN meeting_id INTEGER REFERENCES ic_meetings(id);
