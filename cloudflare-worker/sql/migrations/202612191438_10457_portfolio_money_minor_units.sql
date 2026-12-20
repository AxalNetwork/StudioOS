-- D10457 (#10457): portfolio marks, distributions and positions carry money as
-- integer minor units with a currency code, and a correction supersedes a mark
-- or a distribution instead of rewriting it.
--
-- WHAT CHANGES. Migrations 126 and 168 store `portfolio_positions.invested_amount`,
-- `portfolio_marks.fmv`, `portfolio_marks.post_money` and
-- `portfolio_distributions.amount` as REAL dollars with no currency. This file adds
-- beside each an INTEGER `<column>_minor` (cents) and a `currency` column, and a
-- supersedes pointer on marks and distributions. The REAL columns stay, and the
-- Worker keeps writing them (derived from the integer) until a later migration
-- drops them once nothing reads them (D10457 says when).
--
-- THE BACKFILL. Each integer is the REAL value times 100, rounded half away from
-- zero after washing binary float noise at the sixth decimal place of a cent:
-- `CAST(ROUND(ROUND(x * 100, 6)) AS INTEGER)`. So 0.1 + 0.2 stored as
-- 0.30000000000000004 becomes 30, and 1.005 (stored as 1.00499999999999989...)
-- becomes 101, not 100. A NULL, or a value that is not a number, stays NULL; it
-- never becomes 0. Every existing row's currency is USD: migration 168's header
-- says these amounts are dollars, and no column on the three tables records
-- another currency.
--
-- SUPERSESSION. A correction is a new row whose `supersedes_*_id` names the row it
-- replaces. A row is superseded at most once (the partial unique indexes below),
-- and a recorded mark's or distribution's money is never changed in place (the
-- `*_money_immutable` triggers).
--
-- THE BRIDGE. A Worker one version back (a rollback) writes the REAL column
-- only. The `*_minor_bridge` triggers fill the integer and the currency from it
-- with the same rule, so such a row is never read as unpriced. They never
-- overwrite an integer the writer supplied.
--
-- forward-fix: cloudflare-worker/sql/forward-fixes/202612191438_10457_portfolio_money_minor_units.fix.sql

ALTER TABLE portfolio_marks ADD COLUMN fmv_minor INTEGER;
ALTER TABLE portfolio_marks ADD COLUMN post_money_minor INTEGER;
ALTER TABLE portfolio_marks ADD COLUMN currency TEXT;
ALTER TABLE portfolio_marks ADD COLUMN supersedes_mark_id INTEGER REFERENCES portfolio_marks(id);

ALTER TABLE portfolio_distributions ADD COLUMN amount_minor INTEGER;
ALTER TABLE portfolio_distributions ADD COLUMN currency TEXT;
ALTER TABLE portfolio_distributions ADD COLUMN supersedes_distribution_id INTEGER REFERENCES portfolio_distributions(id);

ALTER TABLE portfolio_positions ADD COLUMN invested_amount_minor INTEGER;
ALTER TABLE portfolio_positions ADD COLUMN currency TEXT;

-- Backfill. Only rows not yet converted, and only numeric sources.
UPDATE portfolio_marks
   SET fmv_minor = CASE WHEN typeof(fmv) IN ('integer', 'real') THEN CAST(ROUND(ROUND(fmv * 100, 6)) AS INTEGER) END
 WHERE fmv_minor IS NULL;
UPDATE portfolio_marks
   SET post_money_minor = CASE WHEN typeof(post_money) IN ('integer', 'real') THEN CAST(ROUND(ROUND(post_money * 100, 6)) AS INTEGER) END
 WHERE post_money_minor IS NULL;
UPDATE portfolio_marks SET currency = 'USD' WHERE currency IS NULL;

UPDATE portfolio_distributions
   SET amount_minor = CASE WHEN typeof(amount) IN ('integer', 'real') THEN CAST(ROUND(ROUND(amount * 100, 6)) AS INTEGER) END
 WHERE amount_minor IS NULL;
UPDATE portfolio_distributions SET currency = 'USD' WHERE currency IS NULL;

UPDATE portfolio_positions
   SET invested_amount_minor = CASE WHEN typeof(invested_amount) IN ('integer', 'real') THEN CAST(ROUND(ROUND(invested_amount * 100, 6)) AS INTEGER) END
 WHERE invested_amount_minor IS NULL;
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
