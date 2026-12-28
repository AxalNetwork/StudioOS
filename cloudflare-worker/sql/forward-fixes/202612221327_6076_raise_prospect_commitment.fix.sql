-- Forward fix for 202612221327_6076_raise_prospect_commitment (D6076, #6076).
-- Re-creates the trigger that withdraws a matched bank receipt when a saved commitment changes. A rolled-back Worker
-- names none of the new columns: it counts and shows the check, as it did before, and the saved commitments stay in D1
-- for the next forward deploy. It needs nothing else. Safe to run twice; deletes no row.
DROP TRIGGER IF EXISTS trg_raise_receipt_commitment_changed;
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
