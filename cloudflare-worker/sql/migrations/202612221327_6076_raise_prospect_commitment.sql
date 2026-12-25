-- D6076 (#6076): what a committed investor committed, and what backs it.
-- forward-fix: cloudflare-worker/sql/forward-fixes/202612221327_6076_raise_prospect_commitment.fix.sql
--
-- raise_prospects.amount, amount_cents and currency are the INDICATIVE CHECK and stay that (the owner's answer on
-- #10474, option A). The commitment gets columns of its own:
--   commitment_minor        whole minor units of commitment_currency; NULL is "Amount not recorded", never 0
--   commitment_currency     three-letter code, set whenever an amount is
--   commitment_file_id      the signed document, a data_room_files id. No foreign key on purpose: deleting the file must
--                           not be refused, and must not silently erase that a document was once attached
--   commitment_received_on  the day the money arrived, as the founder gave it
--   commitment_revision     0 until a commitment is first saved, then one more on every save
--
-- NO BACKFILL. A row at revision 0 has never been asked for its commitment, so nothing here guesses one from the check.
-- Readers keep counting such a row by the check, as before this file, and name it as the check.
--
-- THE TRIGGER. D752 (migration 490) withdraws a matched bank receipt when the amount it was matched to changes. The
-- figure a receipt is matched to is now the commitment once one is saved, so the same rule follows it here. Saving a
-- commitment equal to the figure that already counted, or changing the status, document or date alone, withdraws nothing.

ALTER TABLE raise_prospects ADD COLUMN commitment_minor INTEGER
  CHECK (commitment_minor IS NULL OR (typeof(commitment_minor) = 'integer' AND commitment_minor > 0));
ALTER TABLE raise_prospects ADD COLUMN commitment_currency TEXT
  CHECK (commitment_currency IS NULL OR (length(commitment_currency) = 3 AND commitment_currency GLOB '[A-Z][A-Z][A-Z]'));
ALTER TABLE raise_prospects ADD COLUMN commitment_file_id INTEGER;
ALTER TABLE raise_prospects ADD COLUMN commitment_received_on TEXT
  CHECK (commitment_received_on IS NULL OR commitment_received_on GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]');
ALTER TABLE raise_prospects ADD COLUMN commitment_revision INTEGER NOT NULL DEFAULT 0
  CHECK (commitment_revision >= 0 AND (commitment_minor IS NULL OR (commitment_currency IS NOT NULL AND commitment_revision > 0)));

CREATE TRIGGER IF NOT EXISTS trg_raise_receipt_commitment_changed
AFTER UPDATE OF commitment_minor, commitment_currency, commitment_revision ON raise_prospects
WHEN (CASE WHEN NEW.commitment_revision > 0 THEN NEW.commitment_minor ELSE NEW.amount_cents END)
     IS NOT (CASE WHEN OLD.commitment_revision > 0 THEN OLD.commitment_minor ELSE OLD.amount_cents END)
  OR (NEW.commitment_minor IS NOT NULL
      AND NEW.commitment_currency IS NOT (CASE WHEN OLD.commitment_revision > 0 THEN OLD.commitment_currency ELSE OLD.currency END))
BEGIN
  UPDATE mercury_personal_matches
     SET state = 'withdrawn', withdrawn_at = datetime('now'), updated_at = datetime('now'),
         withdraw_reason = 'The prospect''s commitment changed after the match (D6076).'
   WHERE target_kind = 'raise_prospect' AND target_id = NEW.id AND state = 'confirmed';
END;
