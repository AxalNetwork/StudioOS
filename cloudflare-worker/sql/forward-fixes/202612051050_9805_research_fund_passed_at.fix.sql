-- D9805 (#9805): the forward fix for 202612051050_9805_research_fund_passed_at.sql.
-- That migration adds nullable `research_funds.passed_at` and three triggers that stamp it when an entry becomes
-- Passed and clear it when the entry leaves Passed. A Worker from before it never names the column: the triggers
-- keep stamping it, so a rolled-back Worker keeps working on the migrated database. Recovery needs no schema
-- change; this fix only puts the triggers back if a hand recovery dropped any of them. Idempotent (IF NOT EXISTS),
-- and it deletes no row.

CREATE TRIGGER IF NOT EXISTS research_funds_passed_at_insert
AFTER INSERT ON research_funds
WHEN NEW.status = 'passed' AND NEW.passed_at IS NULL
BEGIN
  UPDATE research_funds SET passed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS research_funds_passed_at_enter
AFTER UPDATE OF status ON research_funds
WHEN NEW.status = 'passed' AND OLD.status IS NOT 'passed'
BEGIN
  UPDATE research_funds SET passed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS research_funds_passed_at_leave
AFTER UPDATE OF status ON research_funds
WHEN NEW.status IS NOT 'passed' AND NEW.passed_at IS NOT NULL
BEGIN
  UPDATE research_funds SET passed_at = NULL WHERE id = NEW.id;
END;
