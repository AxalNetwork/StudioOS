-- D10656 part 5 (#10656): the safe reference a billing or access support request carries (EAX-04).
-- NULL on every other ticket, and on every ticket filed before this file. A ticket that has one is copied to the
-- public tracker as its reference only, never with the member's words (`mirrorIssueBody`).
-- The unique index on an existing table makes this a manual recovery (D8532); its rehearsed fix puts the index back:
-- forward-fix: cloudflare-worker/sql/forward-fixes/202612302031_10656_ticket_support_reference.fix.sql
-- rollback: manual the previous Worker would copy a support request's own words to the public tracker if it retried a failed mirror
-- No BEGIN/COMMIT: D1 applies a migration file as one batch.
ALTER TABLE tickets ADD COLUMN support_reference TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_tickets_support_reference ON tickets (support_reference) WHERE support_reference IS NOT NULL;
