-- D10429 (#10429): every move of an LP application or a cohort application
-- kept as its own dated row, so the time from request to FIRST decision can
-- be measured for these two lanes as it already is for referrals
-- (`referral_submission_events`, migration 175).
--
-- `lp_applications.reviewed_at` is rewritten on every review write and
-- `cohort_applicants.decided_at` on every move; neither can say when the
-- first decision was. This table is written in the same D1 batch as each
-- status write (services/applicationDecisionEvents.ts), so a row and its event
-- cannot disagree, and it is never updated or deleted: the triggers below
-- refuse both.
--
--   lane          'lp_applications' | 'cohort_applications'
--   item_id       the application measured: lp_applications.id, or for a
--                 cohort application spinout_applications.id, which stays the
--                 same when the application is rolled to a later cohort
--   row_id        the row written: lp_applications.id or cohort_applicants.id
--   requested_at  the item's request time as it stood at this move
--   from_status   the status before (NULL for an admission with no application)
--   to_status     the status after
--   decided_by    'admin:<id>', 'user:<id>' or 'system'
--   created_at    the move's time, UTC, `YYYY-MM-DD HH:MM:SS`
--
-- No backfill: decisions made before this table existed are "not recorded
-- before" the day it landed (`APPLICATION_DECISION_SINCE`).
CREATE TABLE IF NOT EXISTS application_decision_events (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  lane          TEXT    NOT NULL CHECK (lane IN ('lp_applications', 'cohort_applications')),
  item_id       INTEGER NOT NULL,
  row_id        INTEGER NOT NULL,
  requested_at  TEXT,
  from_status   TEXT,
  to_status     TEXT    NOT NULL,
  decided_by    TEXT    NOT NULL,
  created_at    TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_application_decision_events_item
  ON application_decision_events(lane, item_id, id);
CREATE INDEX IF NOT EXISTS idx_application_decision_events_time
  ON application_decision_events(lane, created_at);

CREATE TRIGGER IF NOT EXISTS application_decision_events_block_update
BEFORE UPDATE ON application_decision_events
BEGIN
    SELECT RAISE(ABORT, 'application_decision_events is append-only (D10429). Record a new move; never rewrite one.');
END;

CREATE TRIGGER IF NOT EXISTS application_decision_events_block_delete
BEFORE DELETE ON application_decision_events
BEGIN
    SELECT RAISE(ABORT, 'application_decision_events is append-only (D10429). A move that happened stays recorded.');
END;
