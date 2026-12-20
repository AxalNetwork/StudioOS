-- Forward fix for 202612191438_10457_portfolio_money_minor_units.sql (D10457, #10457).
--
-- That migration adds integer minor-unit, currency and supersedes columns beside the REAL money columns of
-- portfolio_marks, portfolio_distributions and portfolio_positions, backfills them, and adds two partial unique
-- indexes and six triggers. A rolled-back Worker writes only the REAL columns; the bridge triggers fill the new ones,
-- so it needs nothing else. What a hand recovery can lose is the backfill of rows written while the triggers were
-- missing, and the guards themselves. This fix puts both back:
--   - fills any integer still NULL whose REAL source is a number, and any NULL currency as USD;
--   - re-creates the two supersedes indexes, the four bridge triggers and the two immutability triggers.
-- It never overwrites an integer already set and never deletes a row.
--
-- Idempotent: the backfill touches only NULLs it can fill, and every index and trigger is IF NOT EXISTS. The
-- release-window rehearsal runs it on the migrated database and on a clean build (D8532, step 5).

-- Backfill. Only rows not yet converted, and only numeric sources.
UPDATE portfolio_marks
   SET fmv_minor = CASE WHEN typeof(fmv) IN ('integer', 'real') THEN CAST(ROUND(ROUND(fmv * 100, 6)) AS INTEGER) END
 WHERE fmv_minor IS NULL AND typeof(fmv) IN ('integer', 'real');
UPDATE portfolio_marks
   SET post_money_minor = CASE WHEN typeof(post_money) IN ('integer', 'real') THEN CAST(ROUND(ROUND(post_money * 100, 6)) AS INTEGER) END
 WHERE post_money_minor IS NULL AND typeof(post_money) IN ('integer', 'real');
UPDATE portfolio_marks SET currency = 'USD' WHERE currency IS NULL;

UPDATE portfolio_distributions
   SET amount_minor = CASE WHEN typeof(amount) IN ('integer', 'real') THEN CAST(ROUND(ROUND(amount * 100, 6)) AS INTEGER) END
 WHERE amount_minor IS NULL AND typeof(amount) IN ('integer', 'real');
UPDATE portfolio_distributions SET currency = 'USD' WHERE currency IS NULL;

UPDATE portfolio_positions
   SET invested_amount_minor = CASE WHEN typeof(invested_amount) IN ('integer', 'real') THEN CAST(ROUND(ROUND(invested_amount * 100, 6)) AS INTEGER) END
 WHERE invested_amount_minor IS NULL AND typeof(invested_amount) IN ('integer', 'real');
UPDATE portfolio_positions SET currency = 'USD' WHERE currency IS NULL;

-- A row is superseded at most once: two corrections of one row cannot both land.
CREATE UNIQUE INDEX IF NOT EXISTS idx_marks_supersedes ON portfolio_marks(supersedes_mark_id) WHERE supersedes_mark_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_distributions_supersedes ON portfolio_distributions(supersedes_distribution_id) WHERE supersedes_distribution_id IS NOT NULL;

-- The bridge: a row written with the REAL column only gets its integer and currency.
CREATE TRIGGER IF NOT EXISTS portfolio_marks_minor_bridge
AFTER INSERT ON portfolio_marks
WHEN NEW.fmv_minor IS NULL OR NEW.currency IS NULL OR (NEW.post_money_minor IS NULL AND NEW.post_money IS NOT NULL)
BEGIN
  UPDATE portfolio_marks SET
    fmv_minor = COALESCE(NEW.fmv_minor, CASE WHEN typeof(NEW.fmv) IN ('integer', 'real') THEN CAST(ROUND(ROUND(NEW.fmv * 100, 6)) AS INTEGER) END),
    post_money_minor = COALESCE(NEW.post_money_minor, CASE WHEN typeof(NEW.post_money) IN ('integer', 'real') THEN CAST(ROUND(ROUND(NEW.post_money * 100, 6)) AS INTEGER) END),
    currency = COALESCE(NEW.currency, 'USD')
  WHERE id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS portfolio_distributions_minor_bridge
AFTER INSERT ON portfolio_distributions
WHEN NEW.amount_minor IS NULL OR NEW.currency IS NULL
BEGIN
  UPDATE portfolio_distributions SET
    amount_minor = COALESCE(NEW.amount_minor, CASE WHEN typeof(NEW.amount) IN ('integer', 'real') THEN CAST(ROUND(ROUND(NEW.amount * 100, 6)) AS INTEGER) END),
    currency = COALESCE(NEW.currency, 'USD')
  WHERE id = NEW.id;
END;

CREATE TRIGGER IF NOT EXISTS portfolio_positions_minor_bridge
AFTER INSERT ON portfolio_positions
WHEN NEW.invested_amount_minor IS NULL OR NEW.currency IS NULL
BEGIN
  UPDATE portfolio_positions SET
    invested_amount_minor = COALESCE(NEW.invested_amount_minor, CASE WHEN typeof(NEW.invested_amount) IN ('integer', 'real') THEN CAST(ROUND(ROUND(NEW.invested_amount * 100, 6)) AS INTEGER) END),
    currency = COALESCE(NEW.currency, 'USD')
  WHERE id = NEW.id;
END;

-- A position's invested amount may be edited (PUT /api/positions/:uid). An edit
-- that changes the REAL column and leaves the integer as it was came from a
-- writer that knows only the REAL column, so the integer follows it.
CREATE TRIGGER IF NOT EXISTS portfolio_positions_minor_bridge_update
AFTER UPDATE OF invested_amount ON portfolio_positions
WHEN NEW.invested_amount IS NOT OLD.invested_amount AND NEW.invested_amount_minor IS OLD.invested_amount_minor
BEGIN
  UPDATE portfolio_positions SET
    invested_amount_minor = CASE WHEN typeof(NEW.invested_amount) IN ('integer', 'real') THEN CAST(ROUND(ROUND(NEW.invested_amount * 100, 6)) AS INTEGER) END
  WHERE id = NEW.id;
END;

-- A recorded mark or distribution is corrected by a new row, never in place. A
-- column may still be filled once from NULL (the bridge does that).
CREATE TRIGGER IF NOT EXISTS portfolio_marks_money_immutable
BEFORE UPDATE OF fmv, fmv_minor, post_money, post_money_minor, currency, supersedes_mark_id ON portfolio_marks
WHEN NEW.fmv IS NOT OLD.fmv
  OR (OLD.fmv_minor IS NOT NULL AND NEW.fmv_minor IS NOT OLD.fmv_minor)
  OR (OLD.post_money IS NOT NULL AND NEW.post_money IS NOT OLD.post_money)
  OR (OLD.post_money_minor IS NOT NULL AND NEW.post_money_minor IS NOT OLD.post_money_minor)
  OR (OLD.currency IS NOT NULL AND NEW.currency IS NOT OLD.currency)
  OR (OLD.supersedes_mark_id IS NOT NULL AND NEW.supersedes_mark_id IS NOT OLD.supersedes_mark_id)
BEGIN
  SELECT RAISE(ABORT, 'portfolio_marks: a recorded mark is corrected by a new row that supersedes it, never in place');
END;

CREATE TRIGGER IF NOT EXISTS portfolio_distributions_money_immutable
BEFORE UPDATE OF amount, amount_minor, currency, supersedes_distribution_id ON portfolio_distributions
WHEN NEW.amount IS NOT OLD.amount
  OR (OLD.amount_minor IS NOT NULL AND NEW.amount_minor IS NOT OLD.amount_minor)
  OR (OLD.currency IS NOT NULL AND NEW.currency IS NOT OLD.currency)
  OR (OLD.supersedes_distribution_id IS NOT NULL AND NEW.supersedes_distribution_id IS NOT OLD.supersedes_distribution_id)
BEGIN
  SELECT RAISE(ABORT, 'portfolio_distributions: a recorded distribution is corrected by a new row that supersedes it, never in place');
END;
