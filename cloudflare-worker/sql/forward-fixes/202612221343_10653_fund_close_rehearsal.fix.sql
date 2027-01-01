-- D8532 forward fix for migrations/202612221343_10653_fund_close_rehearsal.sql (#10653).
--
-- That migration adds two triggers on fund_report_periods, a table the earlier
-- Worker writes. They refuse to issue a rehearsal fund's period outside its
-- close checklist, and never fire for any other fund. They must outlive a
-- rollback: the earlier Worker does not know a rehearsal, so without them it
-- would issue one and send its notices.
--
-- This puts both back exactly as the migration wrote them, in case a recovery
-- dropped or changed one. The other new triggers are on tables the earlier
-- Worker never names. Safe to run any number of times; it writes no row.
DROP TRIGGER IF EXISTS fund_report_periods_rehearsal_issue_insert;
CREATE TRIGGER IF NOT EXISTS fund_report_periods_rehearsal_issue_insert
BEFORE INSERT ON fund_report_periods
WHEN NEW.status = 'issued' AND EXISTS (SELECT 1 FROM fund_close_rehearsals r WHERE r.fund_id = NEW.fund_id AND r.undone_at IS NULL)
BEGIN
    SELECT RAISE(ABORT, 'fund_close_rehearsal: a rehearsal period is issued from its close checklist (D10653).');
END;
DROP TRIGGER IF EXISTS fund_report_periods_rehearsal_issue_update;
CREATE TRIGGER IF NOT EXISTS fund_report_periods_rehearsal_issue_update
BEFORE UPDATE OF status ON fund_report_periods
WHEN NEW.status = 'issued' AND OLD.status <> 'issued'
  AND EXISTS (SELECT 1 FROM fund_close_rehearsals r WHERE r.fund_id = NEW.fund_id AND r.undone_at IS NULL)
  AND NOT EXISTS (SELECT 1 FROM fund_period_closes c WHERE c.report_period_id = NEW.id AND c.status = 'issued')
BEGIN
    SELECT RAISE(ABORT, 'fund_close_rehearsal: a rehearsal period is issued from its close checklist (D10653).');
END;
