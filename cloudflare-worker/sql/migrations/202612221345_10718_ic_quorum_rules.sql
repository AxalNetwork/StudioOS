-- D10718 (#10718): the investment committee's quorum rule (the owner's rule,
-- D10400) and the copy each decision keeps of it.
--
-- `ic_quorum_rules` is one firm's rule. A firm with no row has the default:
-- more than half (1/2) of the decision's roster present. Quorum is met when
-- present * threshold_den > roster * threshold_num, so the threshold itself is
-- never enough.
--
-- `ic_decision_quorum_rules` is the rule in force when a decision's voting
-- opened, written once when its status first leaves `draft`. `is_default` says
-- the firm had set none. A later change to the firm's rule never changes it:
-- the trigger refuses any update. A decision whose voting opened before this
-- migration has no row and reads 'no quorum rule recorded'; none is backfilled.
--
-- Additive: two new tables and a trigger.

CREATE TABLE IF NOT EXISTS ic_quorum_rules (
  company_id INTEGER PRIMARY KEY,
  threshold_num INTEGER NOT NULL,
  threshold_den INTEGER NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (threshold_num >= 0 AND threshold_den > 0 AND threshold_num < threshold_den)
);

CREATE TABLE IF NOT EXISTS ic_decision_quorum_rules (
  ic_decision_id INTEGER PRIMARY KEY REFERENCES ic_decisions(id),
  threshold_num INTEGER NOT NULL,
  threshold_den INTEGER NOT NULL,
  is_default INTEGER NOT NULL CHECK (is_default IN (0, 1)),
  copied_at TEXT NOT NULL,
  CHECK (threshold_num >= 0 AND threshold_den > 0 AND threshold_num < threshold_den)
);

CREATE TRIGGER IF NOT EXISTS trg_ic_decision_quorum_rules_immutable
BEFORE UPDATE ON ic_decision_quorum_rules
BEGIN
  SELECT RAISE(ABORT, 'ic_decision_quorum_rules: a copied quorum rule is never changed');
END;
