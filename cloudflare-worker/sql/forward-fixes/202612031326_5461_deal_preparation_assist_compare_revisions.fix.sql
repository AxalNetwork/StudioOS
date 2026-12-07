-- Forward fix for 202612031326_5461_deal_preparation_assist_compare_revisions.sql (D5461-p2, #5461).
--
-- That migration rebuilds `deal_preparation_assist_requests` (create under a new name, copy, drop, rename) to add
-- 'compare_revisions' to its task CHECK, and recreates its index and two triggers. D1 applies the file as one
-- transaction, so it lands whole or not at all. The wider CHECK accepts every row the previous Worker writes (only the
-- three older tasks) and the columns are unchanged, so a Worker rollback needs nothing. What a manual recovery can
-- lose is the table's guards. This fix puts them back, as 202612021837_5461_deal_preparation_assist_requests.sql
-- wrote them:
--   - the preparation index;
--   - the trigger that lets an outcome be written once;
--   - the trigger refusing DELETE.
-- Never weaken them.
--
-- Idempotent: every statement is IF NOT EXISTS, and it deletes no row. The release-window rehearsal runs it on the
-- migrated database and on a clean build (D8532, step 5).

CREATE INDEX IF NOT EXISTS idx_deal_preparation_assist_requests_prep
  ON deal_preparation_assist_requests(preparation_uid, id DESC);

CREATE TRIGGER IF NOT EXISTS deal_preparation_assist_requests_settle_once
BEFORE UPDATE ON deal_preparation_assist_requests
WHEN OLD.state <> 'running'
  OR NEW.op_key IS NOT OLD.op_key OR NEW.request_sha256 IS NOT OLD.request_sha256
  OR NEW.preparation_uid IS NOT OLD.preparation_uid OR NEW.base_revision IS NOT OLD.base_revision
  OR NEW.actor_user_id IS NOT OLD.actor_user_id OR NEW.execution_id IS NOT OLD.execution_id
BEGIN
  SELECT RAISE(ABORT, 'deal_preparation_assist_requests settle once');
END;

CREATE TRIGGER IF NOT EXISTS deal_preparation_assist_requests_no_delete
BEFORE DELETE ON deal_preparation_assist_requests
BEGIN
  SELECT RAISE(ABORT, 'deal_preparation_assist_requests are append-only');
END;
