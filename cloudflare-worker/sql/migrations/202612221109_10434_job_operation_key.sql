-- D10434 (#10434): a job's operation key and payload digest, so the same key runs once on
-- either transport and a changed payload under a used key is a conflict.
-- Both columns are nullable: a row without a key, or without a digest, behaves as before.
ALTER TABLE queue_jobs ADD COLUMN idempotency_key TEXT;
ALTER TABLE queue_jobs ADD COLUMN payload_digest TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_queue_jobs_idempotency_key
  ON queue_jobs(idempotency_key) WHERE idempotency_key IS NOT NULL;
ALTER TABLE job_idempotency ADD COLUMN payload_digest TEXT;
