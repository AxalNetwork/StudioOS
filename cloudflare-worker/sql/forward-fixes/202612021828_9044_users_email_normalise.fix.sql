-- D9044 (#9044): the forward fix for 202612021828_9044_users_email_normalise.sql. That migration lowercases and
-- trims users.email and adds a unique index on lower(email). The backfill cannot and need not be undone: the Worker
-- one version back already normalises every write and matches LOWER(email) on every lookup (D9043), so it reads
-- the rewritten rows as before. Recovery only re-creates the index if a hand recovery dropped it. Idempotent, and
-- it deletes no row.
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower ON users(lower(email));
