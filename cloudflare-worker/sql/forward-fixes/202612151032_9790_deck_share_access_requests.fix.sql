-- Forward fix for 202612151032_9790_deck_share_access_requests.sql (D9790, #9790).
--
-- That migration rebuilds `data_room_access_requests` (copy aside, drop, recreate under its own name, copy back) to
-- add 'deck_share' to its source CHECK and a nullable `share_token_id`. D1 applies the file as one transaction, so it
-- lands whole or not at all. The wider CHECK accepts every row the previous Worker writes (only 'round_call' and
-- 'deal_page'), and the previous Worker never names `share_token_id`, so a Worker rollback needs nothing. What a manual
-- recovery can lose is the table's guards. This fix puts them back, as the migration wrote them:
--   - one open request per investor and venture (`uq_dr_requests_open`);
--   - the founder's queue index (`idx_dr_requests_project`);
--   - and it drops the side copy, if a hand recovery left it behind.
-- Never weaken them.
--
-- Idempotent: IF NOT EXISTS / IF EXISTS on every statement, and it deletes no row of the queue. The release-window
-- rehearsal runs it on the migrated database and on a clean build (D8532, step 5).

CREATE UNIQUE INDEX IF NOT EXISTS uq_dr_requests_open
  ON data_room_access_requests(project_id, investor_user_id) WHERE state = 'open';

CREATE INDEX IF NOT EXISTS idx_dr_requests_project
  ON data_room_access_requests(project_id, state, created_at);

DROP TABLE IF EXISTS data_room_access_requests_copy_9790;
