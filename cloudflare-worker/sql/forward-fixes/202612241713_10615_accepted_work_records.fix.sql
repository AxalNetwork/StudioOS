-- Forward fix for 202612241713_10615_accepted_work_records.sql (D10615 part 3, #10615).
--
-- That migration adds three tables, their triggers, and research_packet_decisions.review_minutes with a trigger that
-- keeps the minutes as they were written. A Worker one version back needs nothing: it names none of the three tables,
-- and it never writes review_minutes, so every decision it records leaves them NULL, which reads as not written.
--
-- What a manual recovery can lose is a trigger or the index, and with it the rule that a stored snapshot, a correction,
-- a follow-up answer and a reviewer's minutes are never edited. This fix puts them back as the migration wrote them.
-- It never deletes, moves or rewrites a row.
--
-- Idempotent (IF NOT EXISTS). The release-window rehearsal runs it on the migrated database and on a clean build
-- (D8532, step 5).

CREATE INDEX IF NOT EXISTS idx_hq_account_follow_ups_account ON hq_account_follow_ups(account_user_id, id);

CREATE TRIGGER IF NOT EXISTS hq_accepted_work_snapshots_no_update BEFORE UPDATE ON hq_accepted_work_snapshots
BEGIN SELECT RAISE(ABORT, 'accepted_work_snapshot_stored'); END;

CREATE TRIGGER IF NOT EXISTS hq_accepted_work_snapshots_no_delete BEFORE DELETE ON hq_accepted_work_snapshots
BEGIN SELECT RAISE(ABORT, 'accepted_work_snapshot_stored'); END;

CREATE TRIGGER IF NOT EXISTS hq_accepted_work_corrections_no_update BEFORE UPDATE ON hq_accepted_work_corrections
BEGIN SELECT RAISE(ABORT, 'accepted_work_correction_append_only'); END;

CREATE TRIGGER IF NOT EXISTS hq_accepted_work_corrections_no_delete BEFORE DELETE ON hq_accepted_work_corrections
BEGIN SELECT RAISE(ABORT, 'accepted_work_correction_append_only'); END;

CREATE TRIGGER IF NOT EXISTS hq_account_follow_ups_append_only BEFORE UPDATE ON hq_account_follow_ups
WHEN NEW.account_user_id IS NOT OLD.account_user_id OR NEW.answer IS NOT OLD.answer OR NEW.recorded_at IS NOT OLD.recorded_at
  OR (NEW.recorded_by IS NOT OLD.recorded_by AND NEW.recorded_by IS NOT NULL)
BEGIN SELECT RAISE(ABORT, 'account_follow_up_append_only'); END;

CREATE TRIGGER IF NOT EXISTS research_packet_decisions_minutes_frozen BEFORE UPDATE ON research_packet_decisions
WHEN NEW.review_minutes IS NOT OLD.review_minutes
BEGIN SELECT RAISE(ABORT, 'research_packet_decision_append_only'); END;
