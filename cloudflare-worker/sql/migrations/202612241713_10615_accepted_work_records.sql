-- D10615 part 3 (#10615): what Accepted work could not read before.
--
-- A SNAPSHOT is one Monday's counts (00:00 UTC), stored once. It holds cohort weeks, counts and reasons: no account id.
-- A CORRECTION names the snapshot it corrects and leaves it as it was. Neither table takes an update or a delete.
-- A FOLLOW-UP is one answer from a founder's account about coming back. The newest one counts; the earlier ones stay.
-- Deleting the account removes its follow-ups; the counts already stored keep the total.
-- REVIEW_MINUTES is the reviewer's own time on a decision. NULL means they wrote none, which is never read as zero.
-- Only services/acceptedWorkRecords.ts (and researchPackets.ts for the minutes) reads or writes these.
-- forward-fix: cloudflare-worker/sql/forward-fixes/202612241713_10615_accepted_work_records.fix.sql
CREATE TABLE IF NOT EXISTS hq_accepted_work_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cutoff TEXT NOT NULL CHECK (length(cutoff) = 10),
  rules_version INTEGER NOT NULL CHECK (rules_version >= 1),
  cohorts_json TEXT NOT NULL CHECK (json_valid(cohorts_json)),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  stored_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (cutoff, rules_version)
);
CREATE TRIGGER IF NOT EXISTS hq_accepted_work_snapshots_no_update BEFORE UPDATE ON hq_accepted_work_snapshots
BEGIN SELECT RAISE(ABORT, 'accepted_work_snapshot_stored'); END;
CREATE TRIGGER IF NOT EXISTS hq_accepted_work_snapshots_no_delete BEFORE DELETE ON hq_accepted_work_snapshots
BEGIN SELECT RAISE(ABORT, 'accepted_work_snapshot_stored'); END;

CREATE TABLE IF NOT EXISTS hq_accepted_work_corrections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  snapshot_id INTEGER NOT NULL REFERENCES hq_accepted_work_snapshots(id),
  cohort TEXT NOT NULL CHECK (length(cohort) = 10),
  measure TEXT NOT NULL CHECK (length(measure) BETWEEN 1 AND 64),
  was_value INTEGER,
  was_of INTEGER,
  now_value INTEGER,
  now_of INTEGER,
  why TEXT NOT NULL CHECK (why IN ('reopened', 'follow_up', 'accounts', 'both', 'restored')),
  recorded_on TEXT NOT NULL CHECK (length(recorded_on) = 10),
  UNIQUE (snapshot_id, cohort, measure, recorded_on)
);
CREATE TRIGGER IF NOT EXISTS hq_accepted_work_corrections_no_update BEFORE UPDATE ON hq_accepted_work_corrections
BEGIN SELECT RAISE(ABORT, 'accepted_work_correction_append_only'); END;
CREATE TRIGGER IF NOT EXISTS hq_accepted_work_corrections_no_delete BEFORE DELETE ON hq_accepted_work_corrections
BEGIN SELECT RAISE(ABORT, 'accepted_work_correction_append_only'); END;

CREATE TABLE IF NOT EXISTS hq_account_follow_ups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  answer TEXT NOT NULL CHECK (answer IN ('yes', 'no', 'unknown')),
  recorded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  recorded_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_hq_account_follow_ups_account ON hq_account_follow_ups(account_user_id, id);
CREATE TRIGGER IF NOT EXISTS hq_account_follow_ups_append_only BEFORE UPDATE ON hq_account_follow_ups
WHEN NEW.account_user_id IS NOT OLD.account_user_id OR NEW.answer IS NOT OLD.answer OR NEW.recorded_at IS NOT OLD.recorded_at
  OR (NEW.recorded_by IS NOT OLD.recorded_by AND NEW.recorded_by IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'account_follow_up_append_only'); END;

ALTER TABLE research_packet_decisions ADD COLUMN review_minutes INTEGER CHECK (review_minutes IS NULL OR review_minutes BETWEEN 0 AND 100000);
CREATE TRIGGER IF NOT EXISTS research_packet_decisions_minutes_frozen BEFORE UPDATE ON research_packet_decisions
WHEN NEW.review_minutes IS NOT OLD.review_minutes
BEGIN SELECT RAISE(ABORT, 'research_packet_decision_append_only'); END;
