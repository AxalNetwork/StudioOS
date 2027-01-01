-- D11265 (#11265) — what HQ needs to finish a move after the invitation was stored.
--
--   invite_expires_at   when the destination says the invitation ends. Before
--                       this HQ kept only when it was stored, and dropped the
--                       move from its open list on that guess.
--   invite_accepted_at  when the destination said the invitation was used. NULL
--                       means HQ has not heard so, not that it was unused.
--
-- The two updates repair rows already written. An invitation lives 14 days
-- (`INVITATION_TTL_DAYS`). A source that never answered was stored as
-- `source_refused`, which says nothing happened; nobody knew that, so those
-- rows go back to `started` ("recorded; the source has not confirmed"), where
-- HQ can ask the source what it did. A refusal the source gave in its own
-- words keeps its status.
--
-- forward-fix: cloudflare-worker/sql/forward-fixes/202701011201_11265_account_move_followup.fix.sql

ALTER TABLE hq_account_moves ADD COLUMN invite_expires_at TEXT;
ALTER TABLE hq_account_moves ADD COLUMN invite_accepted_at TEXT;

UPDATE hq_account_moves SET invite_expires_at = datetime(invited_at, '+14 days')
 WHERE invited_at IS NOT NULL AND invite_expires_at IS NULL;

UPDATE hq_account_moves SET status = 'started'
 WHERE status = 'source_refused' AND moved_out_at IS NULL AND last_error = 'the source could not be reached';
