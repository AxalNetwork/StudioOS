-- Forward fix for 202612302031_10656_ticket_support_reference.sql (D10656 part 5, #10656).
--
-- That migration adds one nullable column and a partial unique index on tickets(support_reference) for rows with one.
-- A Worker one version back never names the column, so every ticket it files has no reference, which the partial index
-- never compares. What a manual recovery can lose is the index, and with it the rule that one support request is one
-- ticket however often it is sent. This fix puts it back as the migration wrote it. It never deletes, moves or
-- rewrites a row.
--
-- Idempotent (IF NOT EXISTS). If two tickets came to hold one reference while the index was missing, the CREATE fails
-- and changes nothing. The release-window rehearsal runs it on the migrated database and on a clean build (D8532, step 5).

CREATE UNIQUE INDEX IF NOT EXISTS idx_tickets_support_reference ON tickets (support_reference) WHERE support_reference IS NOT NULL;
