-- D10656 part 5 (#10656): the safe reference a billing or access support request carries (EAX-04).
-- NULL on every other ticket, and on every ticket filed before this file. A ticket that has one is copied to the
-- public tracker as its reference only, never with the member's words (`mirrorIssueBody`).
-- No BEGIN/COMMIT: D1 applies a migration file as one batch.
ALTER TABLE tickets ADD COLUMN support_reference TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_tickets_support_reference ON tickets (support_reference) WHERE support_reference IS NOT NULL;
