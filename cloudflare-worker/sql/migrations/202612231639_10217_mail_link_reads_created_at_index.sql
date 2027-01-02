-- D10217 (#10217). The daily purge of mail_link_reads reads rows by age. The
-- table (migration 517) had no index on created_at, so each run would scan it.
CREATE INDEX IF NOT EXISTS idx_mail_link_reads_created_at ON mail_link_reads(created_at);
