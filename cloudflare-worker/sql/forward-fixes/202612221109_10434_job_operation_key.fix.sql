-- Forward fix for 202612221109_10434_job_operation_key.sql (D10434, #10434).
--
-- That migration adds nullable columns and a partial unique index on queue_jobs(idempotency_key) for rows with a key.
-- A Worker one version back needs nothing: it never names the columns, so every job it writes has no key, which the
-- partial index never compares. What a manual recovery can lose is the index, and with it the rule that one operation
-- key is one job; the D10434 Worker's keyed insert also fails without it. This fix puts it back as the migration wrote
-- it. It never deletes, moves or rewrites a row.
--
-- Idempotent (IF NOT EXISTS). If two rows came to hold one key while the index was missing, the CREATE fails and
-- changes nothing. The release-window rehearsal runs it on the migrated database and on a clean build (D8532, step 5).

CREATE UNIQUE INDEX IF NOT EXISTS idx_queue_jobs_idempotency_key
  ON queue_jobs(idempotency_key) WHERE idempotency_key IS NOT NULL;
