-- Forward fix for 202701011201_11265_account_move_followup.sql (D11265, #11265).
--
-- A rolled-back Worker names neither new column, so it needs nothing. While it runs it stores an invitation without
-- its end, and stores a source that never answered as `source_refused`. This repeats the migration's two repairs for
-- those rows. Run it once the forward deploy is back.
--
-- Safe to run twice: each statement touches only rows that still need it, and nothing is deleted.
UPDATE hq_account_moves SET invite_expires_at = datetime(invited_at, '+14 days')
 WHERE invited_at IS NOT NULL AND invite_expires_at IS NULL;

UPDATE hq_account_moves SET status = 'started'
 WHERE status = 'source_refused' AND moved_out_at IS NULL AND last_error = 'the source could not be reached';
